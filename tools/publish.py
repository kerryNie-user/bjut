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
    print("发布到", r.REPO, "·", r.output("git", "log", "-1", "--format=%h %s"))
    print(f"v{old} → v{version}，{len(r.PLATFORMS)} 个安装包，{len(r.PLATFORMS) * 2 + 1} 个发布附件")
    print("更新简介", summary)
    print("暂存的更改")
    print(r.output("git", "diff", "--cached", "--stat") or "无，使用当前提交")
    if old != version:
        print("自动更新的版本文件", *r.VERSION_FILES, sep="\n  ")
    if r.output("git", "diff", "--name-only") or r.output("git", "ls-files", "--others", "--exclude-standard"):
        print("未暂存的内容不会发布。")
    return tree, old


def check_workspace():
    pending = r.output("git", "diff", "--name-only", "--", *r.VERSION_FILES, *r.SIGNING_INPUTS)
    r.require(not pending, "以下发布文件有未暂存改动，请在干净的公开工作区发布\n" + pending)
    r.require(not r.output("git", "ls-files", "--unmerged"), "请先解决合并冲突")


def publish(version, summary, notes, *, dry_run=False, interactive=False, build_only=False):
    head = r.output("git", "rev-parse", "HEAD")
    summary = summary.strip()
    tree, old = plan(version, summary)
    body = notes.read_text(encoding="utf-8").strip() if notes else summary
    r.require(body, "发布说明不能为空")
    if dry_run:
        print("仅预览。没有修改版本、提交、推送或签名。")
        return
    r.assert_origin()
    check_workspace()
    if interactive:
        if notes:
            print("GitHub 发布说明\n" + body)
        print("输入 build，只公开构建分支并启动检查。直接回车退出。")
        if not build_only:
            print(f"输入 v{version}，构建通过后直接发布正式版，用户将收到更新。")
        answer = input("选择操作 ▶ ").strip()
        if answer == "build":
            build_only = True
        elif build_only or answer != "v" + version:
            print("已取消。")
            return
    start_tree = r.output("git", "rev-parse", "HEAD^{tree}")
    commit = old != version or tree != start_tree
    # Fail before writing files, committing or starting a billed build.
    if not build_only:
        r.run("node", r.APP + "scripts/sign-release.mjs", "--check-key")
    r.require(r.output("gh", "api", "repos/" + r.REPO, "--jq", ".permissions.push") == "true",
              "请使用有仓库写入权限的 GitHub 账号")
    if commit:
        r.require(r.remote("heads/main") == head, "请先同步远端 main，再准备新版本")
        r.require(not r.remote("tags/v" + version) and not r.remote("heads/build/bjut-" + version)
                  and not r.release_for("v" + version), "该版本已有标签、草稿或构建分支，请核对后继续")
    check_workspace()
    r.require(r.output("git", "write-tree") == tree and r.output("git", "rev-parse", "HEAD") == head,
              "准备期间暂存区或提交发生变化，请重新执行")
    if old != version:
        r.prepare(version, summary)
        r.run("git", "add", "--", *r.VERSION_FILES)
    message = f"Release BJUT {version}" if commit else None
    if build_only:
        r.ship(argparse.Namespace(commit=message, build=True, title=None, draft=None, publish=None))
        print(f"本次仅请求构建。通过后仍在这里选择 {version} 发布，不需要重新打包。")
        return
    with TemporaryDirectory(prefix="bjut-publish-") as work:
        path = Path(work) / "notes.md"
        path.write_text(body + "\n", encoding="utf-8")
        r.ship(argparse.Namespace(commit=message, build=False, title=None, draft=None, publish=path),
               publish_now=True)


def main():
    parser = argparse.ArgumentParser(description="发布指定版本。只包含已暂存的更改和自动生成的版本文件。")
    parser.add_argument("version", nargs="?", help="三段式版本号，例如 0.9.0")
    parser.add_argument("--summary", help="应用内的更新简介，默认也用作发布说明")
    parser.add_argument("--interactive", action="store_true", help="逐项填写，并在公开前确认版本号")
    parser.add_argument("--notes", type=Path, help="可选的 GitHub 发布说明文件")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="只预览，不提交、不推送")
    mode.add_argument("--build-only", action="store_true", help="提交到公开构建分支，不签名、不发布")
    args = parser.parse_args()
    if args.interactive:
        current = json.loads(r.output("git", "show", ":" + r.VERSION_FILES[0]))["version"]
        print("当前版本", current, "· 仅发布已提交和已暂存的内容")
        args.version = args.version or input("本次版本号（不带 v） ▶ ").strip()
        if not args.version:
            return
        r.version_tuple(args.version)
        if not args.summary and args.version == current:
            args.summary = json.loads(r.output("git", "show", ":" + r.NOTES))[current]
        args.summary = args.summary or input("更新简介 ▶ ")
    if not args.version or not args.summary:
        parser.error("请提供版本号和 --summary，或使用 --interactive")
    publish(args.version, args.summary, args.notes, dry_run=args.dry_run, interactive=args.interactive,
            build_only=args.build_only)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        sys.exit("已停止。若构建已经开始，可用相同版本和说明继续。")
    except (ValueError, OSError, BadZipFile, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
