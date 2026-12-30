use super::{layout::Layout, library::Item, session::Session};
use crate::{
    Error, Result, Value, digest, json,
    platform::{self, atomic_write},
};
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
};
use unicode_normalization::UnicodeNormalization;

pub(super) fn safe_name(value: &str) -> String {
    let cleaned = re!(r#"[<>:"/\\|?*\x00-\x1f]"#)
        .replace_all(&value.nfc().collect::<String>(), "_")
        .trim_end_matches(['.', ' '])
        .chars()
        .take(120)
        .collect::<String>();
    // Leave space for the collision suffix on filesystems with a byte limit.
    let mut name = cleaned[..cleaned.floor_char_boundary(236)]
        .trim_end_matches(['.', ' '])
        .to_owned();
    if name.is_empty() {
        return "_file".to_string();
    }
    if re!(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)(\.|$)").is_match(&name) {
        name.insert(0, '_')
    }
    name
}
async fn hash(path: &Path) -> std::io::Result<String> {
    let mut file = fs::File::open(path).await?;
    let mut h = Sha256::new();
    let mut buf = vec![0; 65536];
    loop {
        let count = file.read(&mut buf).await?;
        if count == 0 {
            break;
        }
        h.update(&buf[..count]);
    }
    Ok(hex::encode(h.finalize()))
}
async fn read(path: &Path) -> Result<Option<Value>> {
    match fs::read(path).await {
        Ok(raw) => Ok(serde_json::from_slice(&raw).ok()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
#[derive(Clone)]
pub struct Inspection {
    pub state: &'static str,
    pub path: Option<PathBuf>,
    pub reason: Option<&'static str>,
}
impl Inspection {
    fn verified(path: PathBuf, linked: bool) -> Self {
        Self {
            state: if linked { "linked" } else { "downloaded" },
            path: Some(path),
            reason: None,
        }
    }
    pub fn pending(reason: Option<&'static str>) -> Self {
        Self {
            state: "pending",
            path: None,
            reason,
        }
    }
    pub fn local_name(&self) -> Option<String> {
        self.path
            .as_ref()?
            .file_name()?
            .to_str()
            .map(str::to_string)
    }
}

#[derive(Clone)]
pub struct Store {
    root: PathBuf,
    account: PathBuf,
    records: PathBuf,
    layout: Layout,
}
impl Store {
    pub fn new(base: &Path, root: &Path, phone: &str) -> Self {
        let account = base.join("receipts").join(&digest(phone)[..20]);
        let root = std::path::absolute(root).unwrap_or_else(|_| root.to_owned());
        let records = account.join(digest(
            root.to_string_lossy()
                .trim_end_matches(std::path::MAIN_SEPARATOR),
        ));
        Self {
            root,
            account,
            records,
            layout: Layout::default(),
        }
    }
    pub fn with_layout(mut self, layout: Layout) -> Self {
        self.layout = layout;
        self
    }
    pub fn course_name(&self, id: &str, original: &str) -> String {
        self.layout.name(id, original).to_owned()
    }
    fn folder(&self, item: &Item) -> PathBuf {
        let (course, category) = self.layout.folders(item);
        self.destination(item, &course, &category)
    }
    fn destination(&self, item: &Item, course: &str, category: &str) -> PathBuf {
        let mut path = self.root.join(safe_name(course)).join(safe_name(category));
        path.extend(item.subfolders().iter().map(|name| safe_name(name)));
        path
    }
    fn matches_folder(&self, item: &Item, path: &Path, receipt: &Value) -> bool {
        // The key is independent of labels. Reconstruct the path for the
        // original download, even after an alias or a directory name changes.
        let folder = match (
            receipt["courseFolder"].as_str(),
            receipt["categoryFolder"].as_str(),
        ) {
            (Some(course), Some(category)) => self.destination(item, course, category),
            (None, None) => {
                let mut dir = self.root.join(safe_name(&item.course_name));
                dir.extend(item.folders.iter().map(|name| safe_name(name)));
                dir
            }
            _ => return false,
        };
        if path.parent() == Some(&folder) {
            return true;
        }
        // Accept a pre-0.4 receipt only for that card's original page directory.
        let Some(page) = re!(r"^chapter:\d+:(\d+):")
            .captures(&item.id)
            .and_then(|m| m[1].parse::<usize>().ok())
            .and_then(|i| i.checked_add(1))
        else {
            return false;
        };
        path.parent().is_some_and(|dir| {
            dir.parent() == Some(&folder)
                && dir
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.split(' ').next() == Some(&format!("第{page}页")))
        })
    }
    fn manual(&self, item: &Item) -> PathBuf {
        self.records
            .join("manual")
            .join(format!("{}.json", item.key()))
    }
    async fn receipt(&self, item: &Item) -> Result<Value> {
        let key = format!("{}.json", item.key());
        if let Some(record) = read(&self.records.join(&key)).await? {
            Ok(record)
        } else {
            Ok(read(&self.account.join(&key)).await?.unwrap_or_default())
        }
    }

    // Only a user-requested reorganization may relocate a verified download.
    // No directory enumeration, no overwrite, and no fallback to a linked file.
    pub async fn organize(&self, item: &Item) -> Result<bool> {
        if read(&self.manual(item)).await?.is_some() {
            return Ok(false);
        }
        let mut receipt = self.receipt(item).await?;
        if receipt.is_null() {
            return Ok(false);
        }
        let original = PathBuf::from(receipt["path"].as_str().unwrap_or_default());
        let changed = || Error::conflict("本地文件已变化，保留原位置");
        if !self.matches_folder(item, &original, &receipt) {
            return Err(changed());
        }
        if original.parent() == Some(&self.folder(item)) {
            return Ok(false);
        }
        let mut current = self.root.clone();
        for part in original.strip_prefix(&self.root).map_err(|_| changed())? {
            current.push(part);
            let meta = fs::symlink_metadata(&current).await?;
            if current == original {
                if !meta.is_file() || receipt["bytes"] != meta.len() {
                    return Err(changed());
                }
            } else if !meta.is_dir() {
                return Err(changed());
            }
        }
        if receipt["sha256"] != hash(&original).await? {
            return Err(changed());
        }
        let folder = self.ensure_folder(item).await?;
        let target = folder.join(original.file_name().ok_or_else(changed)?);
        let (course, category) = self.layout.folders(item);
        receipt["path"] = json!(&target);
        receipt["courseFolder"] = course.into();
        receipt["categoryFolder"] = category.into();
        let bytes = serde_json::to_vec(&receipt)?;
        // Link before updating the receipt; on unsupported filesystems the
        // operation fails closed. Never unlink a source without a durable target.
        std::fs::hard_link(&original, &target)?;
        if let Err(err) = atomic_write(&self.records.join(format!("{}.json", item.key())), &bytes) {
            let _ = std::fs::remove_file(&target);
            return Err(err);
        }
        std::fs::remove_file(original)?;
        Ok(true)
    }
    pub async fn inspect(&self, item: &Item) -> Result<Inspection> {
        let manual = read(&self.manual(item)).await?.unwrap_or_default();
        if manual["state"] == "marked" {
            return Ok(Inspection {
                state: "marked",
                path: None,
                reason: None,
            });
        }
        let linked = manual["state"] == "linked";
        let receipt = if linked {
            manual
        } else {
            self.receipt(item).await?
        };
        let path = PathBuf::from(receipt["path"].as_str().unwrap_or_default());
        if !path.is_absolute() || (!linked && !self.matches_folder(item, &path, &receipt)) {
            return Ok(Inspection::pending(None));
        }
        let verify = async {
            let info = fs::metadata(&path).await?;
            if !info.is_file() {
                return Ok(Inspection::pending(Some("missing")));
            }
            if receipt["bytes"] == info.len() && receipt["sha256"] == hash(&path).await? {
                return Ok(Inspection::verified(path, linked));
            }
            Ok::<_, std::io::Error>(Inspection::pending(Some("modified")))
        }
        .await;
        Ok(verify.unwrap_or_else(|e| {
            Inspection::pending(Some(
                if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) {
                    "missing"
                } else {
                    "unreadable"
                },
            ))
        }))
    }
    pub fn mark(&self, item: &Item) -> Result<()> {
        atomic_write(&self.manual(item), br#"{"state":"marked"}"#)
    }
    pub async fn link(&self, item: &Item, path: &Path) -> Result<()> {
        let invalid = || Error::invalid("请选择可读取且非空的文件");
        let file = fs::metadata(path).await.map_err(|_| invalid())?;
        if !path.is_absolute() || !file.is_file() || file.len() == 0 {
            return Err(invalid());
        }
        let sha = hash(path).await.map_err(|_| invalid())?;
        let record = json!({"state":"linked","path":path,"bytes":file.len(),"sha256":sha});
        atomic_write(&self.manual(item), &serde_json::to_vec(&record)?)
    }
    pub fn reset(&self, item: &Item) -> Result<()> {
        match std::fs::remove_file(self.manual(item)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
    async fn ensure_folder(&self, item: &Item) -> Result<PathBuf> {
        fs::create_dir_all(&self.root).await?;
        let mut current = self.root.clone();
        let folder = self.folder(item);
        for component in folder
            .strip_prefix(&self.root)
            .map_err(|_| Error::internal())?
        {
            current.push(component);
            match fs::create_dir(&current).await {
                Err(err) if err.kind() != ErrorKind::AlreadyExists => return Err(err.into()),
                _ => (),
            }
            if !fs::symlink_metadata(&current).await?.is_dir() {
                return Err(Error::invalid("下载目录不可用，请检查路径"));
            }
        }
        Ok(current)
    }
    pub async fn download(&self, item: &Item, session: &Session) -> Result<(bool, Inspection)> {
        let before = self.inspect(item).await?;
        if before.state != "pending" {
            return Ok((false, before));
        }
        let folder = self.ensure_folder(item).await?;
        let tmp = tempfile::Builder::new()
            .suffix(".part")
            .tempfile_in(&folder)?;
        let mut file = fs::File::from_std(tmp.as_file().try_clone()?);
        let mut h = Sha256::new();
        let mut bytes = 0_u64;
        let mut expected = None;
        if let Some(text) = &item.text {
            file.write_all(text.as_bytes()).await?;
            h.update(text);
            bytes = text.len() as u64;
        } else {
            let url = item
                .url
                .as_ref()
                .ok_or_else(|| Error::invalid("请重新查询下载地址"))?;
            let mut response = session.download(url).await?;
            let content_type = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if re!(r"(?i)text/html|application/json").is_match(content_type)
                && !re!(r"(?i)\.(html?|json)$").is_match(&item.name)
            {
                return Err(Error::invalid("下载返回了登录页或错误信息，未保存为课件"));
            }
            if !response.headers().contains_key("content-encoding") {
                expected = response.content_length();
            }
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| Error::invalid("文件传输中断，请重新下载"))?
            {
                bytes += chunk.len() as u64;
                h.update(&chunk);
                file.write_all(&chunk).await?;
            }
        }
        if bytes == 0 || expected.is_some_and(|size| size != bytes) {
            return Err(Error::invalid("文件不完整，请重新下载"));
        }
        file.flush().await?;
        file.sync_all().await?;
        drop(file);
        if session.control.stop.is_cancelled() {
            return Err(Error::conflict("任务已取消"));
        }
        // Publication and the receipt are one non-yielding commit. Cancellation
        // can only leave a complete file, never a successful partial receipt.
        let path = publish(tmp, &folder.join(safe_name(&item.name)))?;
        let (course, category) = self.layout.folders(item);
        let record = json!({"path":path,"bytes":bytes,"sha256":hex::encode(h.finalize()),"courseFolder":course,"categoryFolder":category});
        atomic_write(
            &self.records.join(format!("{}.json", item.key())),
            &serde_json::to_vec(&record)?,
        )?;
        self.reset(item)?;
        Ok((true, Inspection::verified(path, false)))
    }
}

fn publish(mut tmp: tempfile::NamedTempFile, target: &Path) -> Result<PathBuf> {
    let stem = target.file_stem().unwrap_or_default().to_string_lossy();
    let ext = target
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    let mut count = 1_u64;
    loop {
        let path = if count == 1 {
            target.to_owned()
        } else {
            target.with_file_name(format!("{stem} ({count}){ext}"))
        };
        match tmp.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => {
                tmp = e.file;
                count += 1
            }
            Err(e) => return Err(e.error.into()),
        }
    }
}
pub async fn choose() -> Result<Option<PathBuf>> {
    let mut cmd = platform::file_dialog();
    let failed = || Error::invalid("无法打开文件选择窗口，请检查本机桌面权限");
    let result = platform::output(&mut cmd, 180)
        .await
        .map_err(|_| failed())?;
    if platform::dialog_cancelled(result.status) {
        return Ok(None);
    }
    if !result.status.success() {
        return Err(failed());
    }
    let path = String::from_utf8(result.stdout).map_err(|_| failed())?;
    let path = path.trim_end_matches(['\n', '\r']);
    if path.is_empty() {
        return Ok(None);
    }
    if !Path::new(path).is_absolute() {
        return Err(failed());
    }
    Ok(Some(path.into()))
}
pub async fn reveal(path: &Path) -> Result<()> {
    if !path.is_absolute() {
        return Err(Error::invalid("本地文件路径无效"));
    }
    let result = platform::reveal(path).await;
    result
        .map(|_| ())
        .map_err(|_| Error::invalid("无法在文件夹中显示该文件，请重新查询课程资料"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::learning::tests::item;
    #[test]
    fn names_cannot_escape_a_course_folder() {
        for name in [
            "..",
            "../x",
            "a:b/c",
            "con.txt",
            "LPT7",
            "file?*",
            "…/..\\a",
            "   ",
        ] {
            let path = safe_name(name);
            assert!(!path.is_empty());
            assert_ne!(path, "..");
            assert!(!path.contains(['/', '\\', ':']));
        }
        assert_eq!(safe_name("con.txt"), "_con.txt");
        assert_eq!(safe_name(".."), "_file");
        assert_eq!(safe_name("e\u{301}.txt"), "é.txt");
    }
    #[tokio::test]
    async fn chapter_receipts_support_the_old_page_folder_without_moving_the_file() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path(), &tmp.path().join("root"), "demo");
        let mut attachment = item();
        attachment.id = "chapter:17:1:slides".into();
        attachment.folders = vec!["章节".into(), "1.1 课程简介".into(), "第2页 说明".into()];
        let session = Session::new(Default::default()).unwrap();
        let (_, first) = store.download(&attachment, &session).await.unwrap();
        let path = first.path.unwrap();
        attachment.folders.pop();
        assert_eq!(
            store.inspect(&attachment).await.unwrap().state,
            "downloaded"
        );
        assert!(!store.download(&attachment, &session).await.unwrap().0);
        assert!(path.is_file());
        let folder = store.folder(&attachment);
        let receipt = json!({"courseFolder":attachment.course_name,"categoryFolder":"章节"});
        assert!(!store.matches_folder(&attachment, &folder.join("第1页/other.txt"), &receipt));
        assert!(!store.matches_folder(
            &attachment,
            &folder.join("第2页/extra/other.txt"),
            &receipt
        ));
        assert!(!store.matches_folder(
            &attachment,
            &folder.join("other/第2页/other.txt"),
            &receipt
        ));
    }
    #[tokio::test]
    async fn flat_material_is_not_downloaded_twice_and_moves_only_on_request() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("root");
        let new = || Store::new(tmp.path(), &root, "demo");
        let store = new();
        let mut file = item();
        file.folders.clear();
        let path = root.join("示例课/题面.txt");
        let target = root.join("示例课/资料/题面.txt");
        fs::create_dir_all(path.parent().unwrap()).await.unwrap();
        fs::write(&path, b"legacy").await.unwrap();
        let receipt = json!({"path": path, "bytes": 6, "sha256": hash(&path).await.unwrap()});
        atomic_write(
            &store.records.join(format!("{}.json", file.key())),
            &serde_json::to_vec(&receipt).unwrap(),
        )
        .unwrap();
        let session = Session::new(Default::default()).unwrap();
        assert!(!store.download(&file, &session).await.unwrap().0);
        assert!(path.is_file() && !target.exists());
        store.mark(&file).unwrap();
        assert!(!store.organize(&file).await.unwrap());
        store.link(&file, &path).await.unwrap();
        assert!(!store.organize(&file).await.unwrap());
        store.reset(&file).unwrap();
        #[cfg(unix)]
        {
            let outside = tmp.path().join("outside");
            fs::create_dir(&outside).await.unwrap();
            let other = target.parent().unwrap();
            std::os::unix::fs::symlink(&outside, other).unwrap();
            assert!(store.organize(&file).await.is_err());
            assert!(path.is_file() && !target.exists());
            fs::remove_file(other).await.unwrap();
        }
        assert!(store.organize(&file).await.unwrap());
        assert!(!path.exists());
        assert_eq!(fs::read(&target).await.unwrap(), b"legacy");
        assert_eq!(new().inspect(&file).await.unwrap().path, Some(target));
        assert!(!new().organize(&file).await.unwrap());
        assert!(!new().download(&file, &session).await.unwrap().0);
    }
    #[tokio::test]
    async fn checksums_survive_restart_and_modified_files_are_never_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let new = || Store::new(tmp.path(), &tmp.path().join("root"), "demo");
        let store = new();
        let example = item();
        let session = Session::new(Default::default()).unwrap();
        let (save, first) = store.download(&example, &session).await.unwrap();
        let path = first.path.unwrap();
        assert!(save);
        assert!(path.is_file());
        assert!(!new().download(&example, &session).await.unwrap().0);
        fs::write(&path, b"test material!").await.unwrap();
        assert_eq!(
            store.inspect(&example).await.unwrap().reason,
            Some("modified")
        );
        let (saved, next) = store.download(&example, &session).await.unwrap();
        assert!(saved);
        assert_eq!(next.local_name().as_deref(), Some("题面 (2).txt"));
        assert_eq!(fs::read(&path).await.unwrap(), b"test material!");
        fs::remove_file(next.path.unwrap()).await.unwrap();
        assert_eq!(
            store.inspect(&example).await.unwrap().reason,
            Some("missing")
        );
        store.mark(&example).unwrap();
        assert_eq!(store.inspect(&example).await.unwrap().state, "marked");
        store.link(&example, &path).await.unwrap();
        assert_eq!(store.inspect(&example).await.unwrap().state, "linked");
        store.reset(&example).unwrap();
        assert_eq!(store.inspect(&example).await.unwrap().state, "pending");
        let other = Store::new(tmp.path(), &tmp.path().join("root"), "another");
        assert_eq!(other.inspect(&example).await.unwrap().reason, None);
    }
    #[tokio::test]
    async fn empty_files_are_not_published() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path(), &tmp.path().join("root"), "demo");
        let mut example = item();
        example.text = Some(String::new());
        let session = Session::new(Default::default()).unwrap();
        assert!(store.download(&example, &session).await.is_err());
        assert!(
            std::fs::read_dir(store.folder(&example))
                .unwrap()
                .next()
                .is_none()
        );
        assert_eq!(store.inspect(&example).await.unwrap().state, "pending");
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn symlink_below_download_root_cannot_redirect_new_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("root");
        let other = tmp.path().join("other");
        fs::create_dir(&root).await.unwrap();
        fs::create_dir(&other).await.unwrap();
        let example = item();
        std::os::unix::fs::symlink(&other, root.join(&example.course_name)).unwrap();
        let store = Store::new(tmp.path(), &root, "demo");
        assert!(store.ensure_folder(&example).await.is_err());
        assert!(std::fs::read_dir(other).unwrap().next().is_none());
    }
}
