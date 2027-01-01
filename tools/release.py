"""BJUT releases. Only committed, checked source goes to CI. Signing stays local."""
import argparse
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
APP = "apps/grade-archive/"
ENROLLMENT = APP + "backend/src/academic/enrollment/"
COURSE_SDK = "crates/bjut-sdk/src/jwglxt/enrollment/"
COURSE_FILES = {
    ENROLLMENT: ("mod.rs", "progress.rs", "tests.rs"),
    COURSE_SDK: ("mod.rs", "model.rs", "portal.rs"),
}
SURFACE = "tools/public-surface.json"
POLICY = json.loads((ROOT / SURFACE).read_text(encoding="utf-8"))
COURSE_READS = frozenset(POLICY["courseReads"])
COURSE_ROUTES = frozenset(POLICY["courseRoutes"])
PRIVATE_MARKERS = tuple("".join(parts) for parts in POLICY["excluded"])
REPO = "kerryNie-user/bjut"
WORKFLOW = "native-release.yml"
MANIFEST = "BJUT-release.json"
TARGETS = json.loads((ROOT / "tools/platforms.json").read_text(encoding="utf-8"))
PLATFORMS = {entry["os"]: entry["suffix"] for entry in TARGETS}
SIGNING_INPUTS = [SURFACE, "tools/check-payload.mjs", "tools/release.py", "tools/publish.py", "tools/platforms.json", APP + "scripts/sign-release.mjs",
                  APP + "package.json", APP + "backend/src/updates/public.pem", APP + "src/domain/release-notes.json"]
NOTES = APP + "src/domain/release-notes.json"
VERSION_FILES = [APP + "package.json", APP + "backend/Cargo.toml", "Cargo.lock", "README.md", NOTES]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def read_remote(*args):
    # A lost response to a write must be reconciled, never blindly repeated.
    for delay in (2, 5):
        try:
            return output(*args)
        except subprocess.CalledProcessError:
            time.sleep(delay)
    return output(*args)


def api(path):
    return json.loads(read_remote("gh", "api", f"repos/{REPO}/{path}"))


def version_tuple(version):
    require(re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version), "请输入三段式版本号")
    return tuple(map(int, version.split(".")))


def package_names(version):
    return [f"BJUT-{version}-{suffix}" for suffix in PLATFORMS.values()]


def validate_versions(files):
    package, cargo, lock, readme, notes = [files[name] for name in VERSION_FILES]
    version = json.loads(package)["version"]
    version_tuple(version)
    entries = json.loads(notes)
    require(isinstance(entries, dict) and version in entries and all(
        version_tuple(v) <= version_tuple(version) and isinstance(text, str) and len(text) <= 320
        for v, text in entries.items()), "版本记录或更新简介无效")
    marker = f'name = "bjut-server"\nversion = "{version}"'
    require(all(text.count(marker) == 1 for text in (cargo, lock)), "Rust 和前端版本不一致")
    base = f"https://github.com/{REPO}/releases"
    require(f"[v{version}]({base}/tag/v{version})" in readme and all(
        f"({base}/download/v{version}/{name})" in readme for name in package_names(version)
    ), "README 的版本或下载地址不完整")
    return version


def version_files(files, target, summary):
    files = dict(files)
    old = validate_versions(files)
    require(version_tuple(target) > version_tuple(old), "版本号必须递增")
    package, cargo, lock, readme, notes = VERSION_FILES
    previous = json.loads(files[notes])
    files[notes] = json.dumps({target: summary.strip(), **previous}, indent=2, ensure_ascii=False) + "\n"
    files[package] = files[package].replace(f'"version": "{old}"', f'"version": "{target}"', 1)
    for name in (cargo, lock):
        marker = 'name = "bjut-server"\nversion = '
        files[name] = files[name].replace(marker + f'"{old}"', marker + f'"{target}"')
    files[readme] = files[readme].replace(f"v{old}", f"v{target}").replace(f"BJUT-{old}-", f"BJUT-{target}-")
    require(validate_versions(files) == target, "未更新所有版本号")
    return files


def prepare(target, summary=""):
    current = {name: (ROOT / name).read_text(encoding="utf-8") for name in VERSION_FILES}
    old = validate_versions(current)
    for name, text in version_files(current, target, summary).items():
        (ROOT / name).write_text(text, encoding="utf-8")
    print("版本和下载地址已更新，文件未暂存", old, "→", target)


def audit_courses(paths, routes, portal):
    for base, names in COURSE_FILES.items():
        require({p[len(base):] for p in paths if p.startswith(base)} == set(names),
                "请核对教学班查询模块文件")
    endpoints = re.findall(r'\.route\(\s*"/api/enrollment([^"]*)"\s*,\s*(\w+)\(', routes)
    expected = {("", "get"), ("/events", "get"), ("/search", "post"), ("/more", "post"), ("/timetable", "post")}
    require(len(endpoints) == len(expected) and set(endpoints) == expected, "请核对教学班查询接口")
    urls = re.findall(r'"/xsxk/([^"?]+)', portal)
    require(len(urls) == len(COURSE_READS) and set(urls) == COURSE_READS, "请核对教务查询路径")


def audit(tree):
    # Read the exact Git tree, including new staged files. Never stage any files here.
    paths = output("git", "ls-tree", "-r", "--name-only", "-z", tree).rstrip("\0").split("\0")
    for p in paths:
        require(not re.search(r"(^|/)(outputs/|\.env($|\.)|signing\.pem$)|\.(sqlite3?|dmg|exe|deb|p12|key|7z|log)$", p, re.I),
                "不允许发布本机数据或安装包 " + p)
    def read(name):
        return output("git", "show", tree + ":" + name)
    version = validate_versions({name: read(name) for name in VERSION_FILES})
    require(json.loads(read(NOTES))[version].strip(), f"请在 {NOTES} 填写 v{version} 的更新简介")
    require(json.loads(read(SURFACE)) == POLICY, "请核对公开接口清单")
    audit_courses(paths, read(ENROLLMENT + "mod.rs"), read(COURSE_SDK + "portal.rs"))
    # Scan the exact candidate across all workspaces, tools, examples and docs.
    used = output("git", "grep", "-haEo", "/api/enrollment/[[:alnum:]_./-]+|/xsxk/[[:alnum:]_./-]+", tree, "--")
    allowed = {"/api/enrollment/" + item for item in COURSE_ROUTES} | {"/xsxk/" + item for item in COURSE_READS}
    require(set(used.splitlines()) <= allowed, "请检查课程查询以外的接口")
    terms = [arg for item in PRIVATE_MARKERS for arg in ("-e", item)]
    private = subprocess.run(["git", "grep", "-aqiF", *terms, tree, "--"], cwd=ROOT)
    require(private.returncode == 1 and not any(term.lower() in path.lower() for term in PRIVATE_MARKERS
                                                for path in paths), "请移除查询以外的选课逻辑")
    scan = subprocess.run(["git", "grep", "-IlE", "-e", "-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----", tree, "--"], cwd=ROOT)
    require(scan.returncode == 1, "请检查暂存内容中的私钥")
    print(f"v{version} 版本及公开文件检查通过", flush=True)
    return version


def sha(data):
    return hashlib.sha256(data).hexdigest()


def matches(path, metadata):
    return (path.is_file() and path.stat().st_size == metadata["size_in_bytes"]
            and "sha256:" + sha(path.read_bytes()) == metadata["digest"])


def unpack(path, name, dest):
    with ZipFile(path) as archive:
        require(sorted(archive.namelist()) == [name, name + ".sha256"], "构建包文件不匹配 " + name)
        require(0 < archive.getinfo(name).file_size < 128_000_000 and
                archive.getinfo(name + ".sha256").file_size < 512, "安装包大小异常")
        data = archive.read(name)
        require(archive.read(name + ".sha256").decode().strip() == sha(data) + "  " + name,
                "安装包校验失败 " + name)
    (dest / name).write_bytes(data)


def collect(version, head, run_id, cache, dest, *, branch=None, sign=True):
    artifacts = api(f"actions/runs/{run_id}/artifacts")["artifacts"]
    require(len(artifacts) == len(PLATFORMS) and {a["name"] for a in artifacts} ==
            {"BJUT-" + os for os in PLATFORMS}, "安装包数量或平台与发布清单不一致")
    branch = branch or "build/bjut-" + version
    for artifact in artifacts:
        source = artifact["workflow_run"]
        require(not artifact["expired"] and source["head_sha"] == head and source["id"] == run_id
                and source["head_branch"] == branch, "构建包来源不符或已过期")
        require(0 < artifact["size_in_bytes"] <= 140_000_000, "构建压缩包大小异常")

    def download(artifact):
        path = cache / (artifact["name"] + ".zip")
        for delay in (0, 2, 5):
            if matches(path, artifact):
                break
            if delay:
                time.sleep(delay)
            with path.open("wb") as sink:
                try:
                    subprocess.run(["gh", "api", f"repos/{REPO}/actions/artifacts/{artifact['id']}/zip"],
                                   stdout=sink, cwd=ROOT, timeout=600)
                except subprocess.TimeoutExpired:
                    continue
        require(matches(path, artifact), "构建包摘要不匹配，请重试 " + path.name)
        unpack(path, "BJUT-" + version + "-" + PLATFORMS[artifact["name"][5:]], dest)
    # Downloads are independent. Writes to the GitHub draft stay serial and resumable.
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(download, artifacts))
    packages = [dest / name for name in package_names(version)]
    if not sign:
        return packages
    run("node", APP + "scripts/sign-release.mjs", *packages)
    return packages + [dest / (p.name + ".sha256") for p in packages] + [dest / MANIFEST]


def remote(ref):
    line = read_remote("git", "ls-remote", "--refs", "origin", "refs/" + ref)
    return line.split()[0] if line else ""


def check_run(build, head, branch):
    require(build.get("head_sha") == head and build.get("head_branch") == branch
            and build.get("path") == ".github/workflows/" + WORKFLOW
            and (build.get("head_repository") or {}).get("full_name") == REPO
            and build.get("event") in ("push", "workflow_dispatch"), "构建来源与当前提交不符")


# The shared tests run once on the Mac that also builds the installer.
SHARED_CHECKS = {
    "Release tooling, types, UI components and unit tests",
    "Packaging and network tests",
    "Compare APIs against the reference server",
}


def check_jobs(jobs):
    names = {"Public source"} | {f"Native ({os})" for os in PLATFORMS}
    require(len(jobs) == len(names) and {job["name"] for job in jobs} == names
            and all(job["conclusion"] == "success" for job in jobs), "构建任务缺失、跳过或未通过")
    mac = next(job for job in jobs if job["name"].startswith("Native (macos-"))
    passed = {s["name"] for s in mac.get("steps", []) if s.get("conclusion") == "success"}
    require(SHARED_CHECKS <= passed, "网页、工具、网络或接口检查缺失或未通过")


def verified_build(build, head, branch):
    check_run(build, head, branch)
    require(build["status"] == "completed" and build["conclusion"] == "success",
            f"构建未通过，请检查 https://github.com/{REPO}/actions/runs/{build['id']}")
    check_jobs(api(f"actions/runs/{build['id']}/jobs")["jobs"])
    return build["id"]


def ensure_build(head, branch, wait):
    existing = remote("heads/" + branch)
    require(existing in ("", head), "该版本的构建分支已指向其他提交")
    if not existing:
        run("git", "push", "origin", head + ":refs/heads/" + branch)
    query = f"actions/workflows/{WORKFLOW}/runs?branch={branch}&head_sha={head}"
    for _ in range(12):
        runs = api(query)["workflow_runs"]
        if runs:
            break
        time.sleep(3)
    require(runs, "尚未找到构建任务，请稍后重新执行")
    build = runs[0]
    check_run(build, head, branch)
    print(build["html_url"], flush=True)
    if not wait:
        return
    run_id = build["id"]
    if build["status"] != "completed":
        run("gh", "run", "watch", str(run_id), "-R", REPO, "--compact", "--exit-status", "--interval", "20")
    result = api(f"actions/runs/{run_id}")
    return verified_build(result, head, branch)


def release_for(tag):
    return next((r for r in api("releases?per_page=100") if r["tag_name"] == tag), None)


def wait_visible(fetch):
    # The lists of drafts and latest releases may lag behind a successful write.
    for delay in (0, 1, 3, 6, 10):
        if delay:
            time.sleep(delay)
        release = fetch()
        if release:
            return release
    return None


def check_assets(release, files):
    remaining = {path.name: path for path in files}
    for asset in release["assets"]:
        path = remaining.pop(asset["name"], None)
        require(path and asset["state"] == "uploaded" and path.stat().st_size == asset["size"]
                and "sha256:" + sha(path.read_bytes()) == asset["digest"], "附件不一致 " + asset["name"])
    return list(remaining.values())


def draft_files(release, tag, head, body, files):
    require(release and release["tag_name"] == tag and release["target_commitish"] == head
            and release["draft"] and not release["prerelease"]
            and (release["body"] or "").strip().replace("\r\n", "\n") == body, "请核对已有草稿的提交和说明")
    return check_assets(release, files)


def upload_draft(release, tag, head, body, files):
    # Parallel uploads can stall on a slow uplink. Recheck the draft after
    # each attempt, including when GitHub accepted a file but the client timed out.
    def refresh():
        current = api(f"releases/{release['id']}")
        require(current["id"] == release["id"], "草稿已变更")
        return draft_files(current, tag, head, body, files)

    missing = draft_files(release, tag, head, body, files)
    for path in files:
        if path not in missing:
            continue
        for delay in (0, 3, 10):
            if delay:
                time.sleep(delay)
                missing = refresh()
                if path not in missing:
                    break
            print("上传", path.name, flush=True)
            try:
                run("gh", "release", "upload", tag, "-R", REPO, path)
            except subprocess.CalledProcessError:
                print("上传响应异常，正在核对草稿", flush=True)
            missing = refresh()
            if path not in missing:
                break
        require(path not in missing, f"{path.name} 尚未上传，请用相同版本和说明重试（分步发布使用 --draft）")
    return missing


def latest_release(release_id, files):
    latest = api("releases/latest")
    if latest["id"] == release_id and not check_assets(latest, files):
        return latest
    return None


def assert_origin():
    for mode in ([], ["--push"]):
        url = output("git", "remote", "get-url", *mode, "--all", "origin").removesuffix(".git")
        require(url in ("https://github.com/" + REPO, "git@github.com:" + REPO), "请核对发布仓库")


def verify_artifacts(run_id):
    """Inspect an existing build without creating a tag, reading the signing key or uploading."""
    assert_origin()
    head = output("git", "rev-parse", "HEAD")
    version = audit(head)
    build = api(f"actions/runs/{run_id}")
    branch = build["head_branch"]
    require(branch == "main" or branch.startswith("build/bjut-"), "请选择主分支或构建分支的任务")
    require(verified_build(build, head, branch) == run_id, "任务编号不匹配")
    cache = ROOT / "outputs" / "builds" / str(run_id)
    dest = cache / "verified"
    dest.mkdir(exist_ok=True, parents=True)
    files = collect(version, head, run_id, cache, dest, branch=branch, sign=False)
    print(f"已验证 {len(files)} 个安装包，未签名、未发布", dest)


def check_candidate(main, head, branch, version):
    if main == head or output("git", "show", "-s", "--format=%P", head) == main:
        return
    # A failed build may need a follow-up commit. Only accept a linear series
    # already pushed to this exact version branch, checking each public tree.
    require(remote("heads/" + branch) == head, "请先核对并推送本版构建分支的修复")
    require(output("git", "merge-base", main, head) == main
            and not output("git", "rev-list", "--merges", main + ".." + head),
            "本版构建分支须从当前 main 直接延续，不能混入合并提交")
    for prior in output("git", "rev-list", main + ".." + head + "^").splitlines():
        require(audit(prior) == version, "构建分支包含其他版本")


def ship(args, *, publish_now=False):
    staged = output("git", "write-tree")
    version = audit(staged)
    if not args.build and not args.draft and not args.publish:
        require(not args.commit, "提交时请选择 --build 或 --draft")
        return
    notes = args.draft or args.publish
    if notes:
        body = notes.read_text(encoding="utf-8").strip()
        require(body, "请提供发布说明")
    assert_origin()
    tag, branch = "v" + version, "build/bjut-" + version
    start = output("git", "rev-parse", "HEAD")
    main = remote("heads/main")
    if args.commit:
        require((not args.publish or publish_now) and main == start and staged != output("git", "rev-parse", "HEAD^{tree}"),
                "请在最新 main 基础上暂存本次要发布的文件")
        require(not remote("tags/" + tag) and not remote("heads/" + branch), "该版本已有标签或构建分支")
        run("git", "commit", "-m", args.commit)
    head = output("git", "rev-parse", "HEAD")
    require(staged == output("git", "rev-parse", "HEAD^{tree}"), "暂存区与实际提交不同")
    check_candidate(main, head, branch, version)
    require(remote("tags/" + tag) in ("", head), "同名标签指向其他提交")
    release = release_for(tag)
    if release and not release["draft"]:
        require(main == head and remote("tags/" + tag) == head, "已发布的版本与本次提交不一致")
        print("已发布", release["html_url"])
        return
    if release:
        require(release["target_commitish"] == head and not release["prerelease"], "同名草稿与本提交不一致")
    if args.publish and not publish_now:
        require(release, "请先生成并核对草稿")
    run_id = ensure_build(head, branch, not args.build)
    if args.build:
        return
    require(not output("git", "diff", "--name-only", head, "--", *SIGNING_INPUTS),
            "签名脚本、版本、公钥或发布工具存在未提交的更改")
    cache = ROOT / "outputs" / "builds" / str(run_id)
    dest = ROOT / "outputs" / "release"
    for folder in (cache, dest):
        folder.mkdir(exist_ok=True, parents=True)
    files = collect(version, head, run_id, cache, dest)
    if not release:
        try:
            run("gh", "release", "create", tag, "-R", REPO, "--draft", "--target", head,
                "--title", args.title or ("BJUT " + tag), "--notes-file", notes)
        except subprocess.CalledProcessError:
            print("创建响应异常，正在查找对应草稿", flush=True)
        release = wait_visible(lambda: release_for(tag))
    require(release, "还未找到新草稿，请稍后用原命令重试")
    missing = (upload_draft if args.draft or publish_now else draft_files)(release, tag, head, body, files)
    require(not missing, "草稿缺少文件，请用原说明补传")
    print(f"已核对 {len(files)} 个附件", release["html_url"], flush=True)
    if args.publish:
        # Re-read after the last upload, even if it returned success.
        current = api(f"releases/{release['id']}")
        require(current["id"] == release["id"] and not draft_files(current, tag, head, body, files),
                "草稿已变更，请核对")
        require(remote("heads/main") == main, "main 已更新，请重新检查")
        require(remote("heads/" + branch) == head, "构建分支已变更，请重新检查")
        run("git", "push", "--atomic", "origin", head + ":refs/heads/main", head + ":refs/tags/" + tag)
        try:
            run("gh", "release", "edit", tag, "-R", REPO, "--draft=false", "--latest")
        except subprocess.CalledProcessError:
            print("发布响应异常，正在核对最新版本", flush=True)
        latest = wait_visible(lambda: latest_release(release["id"], files))
        require(latest, "请核对最新版本")
        print("已发布", latest["html_url"])
        if remote("heads/" + branch) == head:
            run("git", "push", "--force-with-lease=refs/heads/" + branch + ":" + head, "origin", "--delete", branch)


def main():
    parser = argparse.ArgumentParser(description="默认只检查暂存区，提交和发布均需明确指定。")
    parser.add_argument("--commit", metavar="MESSAGE", help="只提交已经暂存的文件")
    parser.add_argument("--title", help="新建 GitHub 草稿时使用的标题")
    parser.add_argument("--summary", default="", help="随 --prepare 写入应用内的更新简介")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--prepare", metavar="VERSION", help="仅更新版本号和下载链接")
    actions.add_argument("--verify-build", type=int, metavar="RUN_ID", help="只核对指定任务的测试结果和安装包")
    actions.add_argument("--build", action="store_true", help="推送构建分支并显示进度链接")
    actions.add_argument("--draft", type=Path, metavar="NOTES", help="等候构建，校验、签名并上传草稿")
    actions.add_argument("--publish", type=Path, metavar="NOTES", help="核对草稿后发布正式版")
    args = parser.parse_args()
    if args.prepare:
        prepare(args.prepare, args.summary)
    elif args.verify_build is not None:
        verify_artifacts(args.verify_build)
    else:
        ship(args)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, BadZipFile, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
