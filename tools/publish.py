"""Release the reviewed Git index. A second invocation resumes the same release."""
import argparse
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile

import release as r


def plan(version, summary):
    r.version_tuple(version)
    r.require(0 < len(summary) <= 320, "更新简介须为 1 到 320 个字符")
    tree = r.output("git", "write-tree")
    old = r.audit(tree)
    files = {name: r.output("git", "show", tree + ":" + name) for name in r.VERSION_FILES}
    if old == version:
        r.require(json.loads(files[r.NOTES])[old] == summary, "已有版本的简介不同，请核对版本号与原命令")
    else:
        r.version_files(files, version, summary)
    print(f"v{old} → v{version}，{len(r.PLATFORMS)} 个安装包，{len(r.PLATFORMS) * 2 + 1} 个发布附件")
    print("更新简介", summary)
    print("暂存的更改")
    print(r.output("git", "diff", "--cached", "--stat") or "无，使用当前提交")
    print("自动更新的版本文件", *r.VERSION_FILES, sep="\n  ")
    pending = r.output("git", "status", "--porcelain", "-uall").splitlines()
    if pending:
        print("未暂存的内容不会发布。")
    return tree, old


def publish(version, summary, notes, *, dry_run=False):
    summary = summary.strip()
    tree, old = plan(version, summary)
    body = notes.read_text(encoding="utf-8").strip() if notes else summary
    r.require(body, "发布说明不能为空")
    if dry_run:
        print("仅预览。没有修改版本、提交、推送或签名。")
        return
    r.assert_origin()
    r.require(not r.output("git", "diff", "--name-only", "--", *r.VERSION_FILES, *r.SIGNING_INPUTS,
                           "tools/publish.py"), "版本或签名文件有未暂存改动，请先在干净的公开工作区发布")
    r.require(not r.output("git", "ls-files", "--unmerged"), "请先解决合并冲突")
    head = r.output("git", "rev-parse", "HEAD")
    start_tree = r.output("git", "rev-parse", "HEAD^{tree}")
    commit = old != version or tree != start_tree
    # Fail before writing files, committing or starting a billed build.
    r.run("node", r.APP + "scripts/sign-release.mjs", "--check-key")
    r.require(r.output("gh", "api", "repos/" + r.REPO, "--jq", ".permissions.push") == "true",
              "请使用有仓库写入权限的 GitHub 账号")
    if commit:
        r.require(r.remote("heads/main") == head, "请先同步远端 main，再准备新版本")
        r.require(not r.remote("tags/v" + version) and not r.remote("heads/build/bjut-" + version)
                  and not r.release_for("v" + version), "该版本已有标签、草稿或构建分支，请核对后继续")
    r.require(r.output("git", "write-tree") == tree and r.output("git", "rev-parse", "HEAD") == head,
              "准备期间暂存区或提交发生变化，请重新执行")
    if old != version:
        r.prepare(version, summary)
        r.run("git", "add", "--", *r.VERSION_FILES)
    with TemporaryDirectory(prefix="bjut-publish-") as work:
        path = Path(work) / "notes.md"
        path.write_text(body + "\n", encoding="utf-8")
        r.ship(argparse.Namespace(commit=f"Release BJUT {version}" if commit else None,
                                  build=False, title=None, draft=None, publish=path),
               publish_now=True)


def main():
    parser = argparse.ArgumentParser(description="发布指定版本。只包含已暂存的更改和自动生成的版本文件。")
    parser.add_argument("version", help="三段式版本号，例如 0.9.0")
    parser.add_argument("--summary", required=True, help="应用内的更新简介，默认也用作发布说明")
    parser.add_argument("--notes", type=Path, help="可选的 GitHub 发布说明文件")
    parser.add_argument("--dry-run", action="store_true", help="预览范围，不提交、不推送")
    args = parser.parse_args()
    publish(args.version, args.summary, args.notes, dry_run=args.dry_run)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, BadZipFile, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
