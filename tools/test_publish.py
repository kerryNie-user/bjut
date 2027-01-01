"""A temporary Git remote and disposable signing key exercise publishing without GitHub writes."""
import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import ci
import publish
import release as r


def completed(head, branch):
    return dict(id=42, status="completed", conclusion="success", event="push", html_url="https://example.invalid/42",
                head_branch=branch, head_sha=head, head_repository={"full_name": r.REPO},
                path=".github/workflows/" + r.WORKFLOW)


def jobs():
    result = [{"name": "Public source", "conclusion": "success"}]
    for label in r.PLATFORMS:
        steps = [{"name": name, "conclusion": "success"} for name in r.SHARED_CHECKS] if label.startswith("macos-") else []
        result.append({"name": f"Native ({label})", "conclusion": "success", "steps": steps})
    return result


class GateTests(unittest.TestCase):
    def test_source_and_full_matrix_are_required(self):
        self.assertEqual(len(r.TARGETS), 2)
        self.assertEqual({t["target"]: t["suffix"] for t in r.TARGETS},
                         {"mac": "macOS-arm64.dmg", "windows": "Windows-x64.exe"})
        head, branch = "a" * 40, "build/bjut-1.0.0"
        build = completed(head, branch)
        for override in ({"event": "pull_request"}, {"head_branch": "main"}, {"head_sha": "other"},
                         {"head_repository": {"full_name": "fork/bjut"}}, {"path": "another.yml"},
                         {"status": "in_progress"}, {"conclusion": "failure"}):
            with self.subTest(override=override), self.assertRaises(ValueError):
                r.verified_build(dict(build, **override), head, branch)
        incomplete = jobs()
        next(job for job in incomplete if job.get("steps"))["steps"][0]["conclusion"] = "skipped"
        with self.assertRaisesRegex(ValueError, "网页"):
            r.check_jobs(incomplete)
        matrix = jobs()
        for wrong in (matrix[:-1], matrix + [matrix[0]], matrix[:-1] + [matrix[0]],
                      [dict(matrix[0], conclusion="skipped"), *matrix[1:]],
                      [matrix[0], dict(matrix[1], conclusion="failure"), *matrix[2:]]):
            with self.assertRaises(ValueError):
                r.check_jobs(wrong)
        with patch.object(r, "api", side_effect=[{"workflow_runs": [build]}, {"jobs": matrix}]):
            self.assertEqual(ci.previous_run(head, "1.0.0"), 42)
        with patch.object(r, "api", side_effect=[{"workflow_runs": [build]}, {"jobs": matrix[:-1]}]):
            self.assertIsNone(ci.previous_run(head, "1.0.0"))

    def test_reuse_only_on_main_after_a_matching_release_push(self):
        sha = "c" * 40
        with TemporaryDirectory() as tmp:
            out, summary = Path(tmp) / "out", Path(tmp) / "summary"
            for event, ref, repo, reuse in [
                ("push", "refs/heads/main", r.REPO, True),
                ("workflow_dispatch", "refs/heads/main", r.REPO, False),
                ("pull_request", "refs/pull/1/merge", r.REPO, False),
                ("push", "refs/heads/build/bjut-1.0.0", r.REPO, False),
                ("push", "refs/heads/main", "fork/bjut", False),
            ]:
                out.write_text("")
                summary.write_text("")
                env = dict(GITHUB_EVENT_NAME=event, GITHUB_REF=ref, GITHUB_REPOSITORY=repo,
                           GITHUB_OUTPUT=str(out), GITHUB_STEP_SUMMARY=str(summary))
                with self.subTest(event=event, ref=ref, repo=repo), patch.dict(os.environ, env), \
                        patch.object(r, "output", return_value=sha), patch.object(r, "audit", return_value="1.0.0"), \
                        patch.object(ci, "previous_run", return_value=42) as prior:
                    ci.plan()
                    self.assertEqual(prior.called, reuse)
                    self.assertEqual("reuse=true" in out.read_text(), reuse)
                    self.assertEqual("/runs/42" in summary.read_text(), reuse)
                    self.assertEqual(json.loads(out.read_text().splitlines()[0][7:])["include"], r.TARGETS)

    def test_source_mismatch_stops_before_download_or_signing(self):
        artifacts = [dict(name="BJUT-" + name, expired=False, size_in_bytes=100,
                          workflow_run=dict(id=1, head_sha="wrong", head_branch="build/bjut-1.0.0"))
                     for name in r.PLATFORMS]
        with patch.object(r, "api", return_value={"artifacts": artifacts}), patch.object(r, "run") as run:
            with self.assertRaises(ValueError):
                r.collect("1.0.0", "head", 1, Path("."), Path("."))
            run.assert_not_called()


class PublishTests(unittest.TestCase):
    """Keep real Git, packaging and signing. Mock only the remote service."""
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        top = Path(tmp.name)
        src = top / "work"
        src.mkdir()
        source = r.ROOT
        paths = [*r.VERSION_FILES, r.SURFACE, "tools/check-payload.mjs", "tools/platforms.json", r.APP + "scripts/sign-release.mjs"]
        for name in paths:
            (src / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / name, src / name)
        for base, files in r.COURSE_FILES.items():
            for name in files:
                dest = src / base / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source / base / name, dest)
        private = top / "test.pem"
        public = src / r.APP / "backend/src/updates/public.pem"
        public.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["node", "-e", """
            const {privateKey,publicKey} = require("node:crypto").generateKeyPairSync("rsa",{modulusLength:2048});
            const write = require("node:fs").writeFileSync;
            write(process.argv[1], privateKey.export({type:"pkcs8",format:"pem"}), {mode:0o600});
            write(process.argv[2], publicKey.export({type:"spki",format:"pem"}));
        """, private, public], check=True)
        # No network protocol is allowed in the test repository.
        for mock in [patch.object(r, "ROOT", src), patch.dict(os.environ, {"BJUT_RELEASE_KEY": str(private),
                     "GIT_ALLOW_PROTOCOL": "file", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}),
                     patch.object(r, "assert_origin"), patch("builtins.print")]:
            mock.start()
            self.addCleanup(mock.stop)
        self.version = f'{int(json.loads((src / r.VERSION_FILES[0]).read_text())["version"].split(".")[0])+1}.0.0'
        self.branch = "build/bjut-" + self.version
        self.tag = "v" + self.version
        self.repo = top / "remote.git"
        self.git("init", "-q", "-b", "main")
        self.git("init", "-q", "--bare", str(self.repo))
        self.git("config", "user.email", "ci@example.invalid")
        self.git("config", "user.name", "BJUT test")
        self.git("remote", "add", "origin", str(self.repo))
        self.git("add", "--", r.APP, "README.md", "Cargo.lock", "tools", "crates")
        self.git("commit", "-qm", "Initial")
        self.git("push", "-q", "origin", "main")
        self.initial = self.git("rev-parse", "HEAD")
        self.draft = None
        self.uploads = []
        self.job_list = jobs()
        self.original_output = r.output
        self.original_run = r.run
        for mock in [patch.object(r, "output", self.output), patch.object(r, "run", self.run_command),
                     patch.object(r, "api", self.api)]:
            mock.start()
            self.addCleanup(mock.stop)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=r.ROOT, text=True).strip()

    def output(self, *args):
        if args[0] == "gh":
            self.assertEqual(args[1:], ("api", "repos/" + r.REPO, "--jq", ".permissions.push"))
            return "true"
        return self.original_output(*args)

    def run_command(self, *args):
        if args[0] != "gh":
            return self.original_run(*args)
        if args[1:3] == ("release", "create"):
            self.assertIsNone(self.draft)
            self.draft = dict(id=11, tag_name=args[3], draft=True, prerelease=False,
                              target_commitish=args[args.index("--target") + 1], assets=[],
                              body=Path(args[args.index("--notes-file") + 1]).read_text(), html_url="fixture")
        elif args[1:3] == ("release", "upload"):
            path = args[-1]
            self.uploads.append(path.name)
            self.draft["assets"].append(dict(name=path.name, state="uploaded", size=path.stat().st_size,
                                             digest="sha256:" + r.sha(path.read_bytes())))
        elif args[1:3] == ("release", "edit"):
            self.assertEqual(len(self.draft["assets"]), 5)
            self.assertEqual(self.draft["target_commitish"], r.remote("tags/" + self.tag))
            self.draft["draft"] = False
        else:
            self.fail(str(args))

    def api(self, path):
        if path.startswith("releases?"):
            return [self.draft] if self.draft else []
        if path in ("releases/11", "releases/latest"):
            return self.draft
        build = completed(self.git("rev-parse", "HEAD"), self.branch)
        if path.startswith("actions/workflows/"):
            return {"workflow_runs": [build]}
        if path == "actions/runs/42":
            return build
        if path == "actions/runs/42/jobs":
            return {"jobs": self.job_list}
        if path == "actions/runs/42/artifacts":
            return {"artifacts": self.artifacts(build)}
        self.fail(path)

    def artifacts(self, build):
        result = []
        for label, suffix in r.PLATFORMS.items():
            name = f"BJUT-{self.version}-{suffix}"
            archive = r.ROOT / "outputs/builds/42" / f"BJUT-{label}.zip"
            data = name.encode()
            with ZipFile(archive, "w") as z:
                z.writestr(name, data)
                z.writestr(name + ".sha256", r.sha(data) + "  " + name + "\r\n")
            result.append(dict(name="BJUT-" + label, expired=False, workflow_run=build,
                               size_in_bytes=archive.stat().st_size, digest="sha256:" + r.sha(archive.read_bytes())))
        return result

    def test_offline_preview_failed_build_resume_publish_and_repeat(self):
        (r.ROOT / "reviewed.txt").write_text("included")
        (r.ROOT / "local.txt").write_text("not selected")
        self.git("add", "--", "reviewed.txt")
        tree = self.git("write-tree")
        with patch.object(r, "run") as command, patch.object(r, "remote") as remote:
            publish.publish(self.version, "测试简介", None, dry_run=True)
            command.assert_not_called()
            remote.assert_not_called()
        self.assertEqual(self.git("write-tree"), tree)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.initial)
        self.job_list = jobs()[:-1]
        with self.assertRaisesRegex(ValueError, "构建任务"):
            publish.publish(self.version, "测试简介", None)
        head = self.git("rev-parse", "HEAD")
        self.assertNotEqual(head, self.initial)
        self.assertEqual(r.remote("heads/main"), self.initial)
        self.assertFalse(r.remote("tags/" + self.tag))
        self.assertIsNone(self.draft)
        self.job_list = jobs()
        for _ in range(2):
            publish.publish(self.version, "测试简介", None)
        self.assertEqual(r.remote("heads/main"), head)
        self.assertEqual(r.remote("tags/" + self.tag), head)
        self.assertFalse(r.remote("heads/" + self.branch))
        paths = self.git("ls-tree", "-r", "--name-only", "HEAD").splitlines()
        self.assertIn("reviewed.txt", paths)
        self.assertNotIn("local.txt", paths)
        self.assertEqual((r.ROOT / "local.txt").read_text(), "not selected")
        self.assertEqual(len(self.uploads), 5)
        self.assertIn(r.MANIFEST, self.uploads)
        self.assertFalse(self.draft["draft"])

    def test_interactive_cancel_cannot_contact_github_or_change_the_version(self):
        for answer in ("", "yes", "v0.0.1"):
            with patch("builtins.input", return_value=answer), patch.object(r, "run") as run, \
                    patch.object(r, "remote") as remote:
                publish.publish(self.version, "演练", None, interactive=True)
                run.assert_not_called()
                remote.assert_not_called()
        self.assertEqual(self.git("rev-parse", "HEAD"), self.initial)
        self.assertFalse(self.git("status", "--porcelain"))

    def test_manual_build_is_unsigned_and_release_reuses_its_commit(self):
        with patch("builtins.input", return_value="build"), patch.object(r, "collect") as collect:
            publish.publish(self.version, "两步演练", None, interactive=True)
            collect.assert_not_called()
        head = self.git("rev-parse", "HEAD")
        self.assertNotEqual(head, self.initial)
        self.assertEqual(r.remote("heads/main"), self.initial)
        self.assertEqual(r.remote("heads/" + self.branch), head)
        self.assertFalse(r.remote("tags/" + self.tag))
        self.assertIsNone(self.draft)
        self.assertFalse(self.uploads)
        with patch("builtins.input", return_value=self.tag):
            publish.publish(self.version, "两步演练", None, interactive=True)
        self.assertEqual(r.remote("heads/main"), head)
        self.assertEqual(r.remote("tags/" + self.tag), head)
        self.assertEqual(len(self.uploads), 5)

    def test_repaired_candidate_needs_the_exact_pushed_tip_and_a_fresh_success(self):
        publish.publish(self.version, "修复后继续", None, build_only=True)
        original = self.git("rev-parse", "HEAD")
        (r.ROOT / "fix.txt").write_text("fix")
        self.git("add", "fix.txt")
        self.git("commit", "-qm", "Fix")
        fixed = self.git("rev-parse", "HEAD")
        with self.assertRaisesRegex(ValueError, "推送"):
            publish.publish(self.version, "修复后继续", None)
        self.assertEqual(r.remote("heads/" + self.branch), original)
        self.git("push", "-q", "origin", "HEAD:refs/heads/" + self.branch)
        with self.assertRaisesRegex(ValueError, "其他版本"):
            r.check_candidate(self.initial, fixed, self.branch, "0.0.1")
        self.job_list = jobs()[:-1]
        with self.assertRaisesRegex(ValueError, "构建任务"):
            publish.publish(self.version, "修复后继续", None)
        self.assertIsNone(self.draft)
        self.assertEqual(r.remote("heads/main"), self.initial)
        self.job_list = jobs()
        publish.publish(self.version, "修复后继续", None)
        self.assertEqual(r.remote("tags/" + self.tag), fixed)
        self.assertEqual(r.remote("heads/main"), fixed)
        self.assertEqual(set(self.uploads), {r.MANIFEST, *r.package_names(self.version),
                         *(name + ".sha256" for name in r.package_names(self.version))})

    def test_edits_during_confirmation_do_not_enter_the_commit(self):
        def edit(_):
            (r.ROOT / "README.md").write_text("only on this machine")
            return self.tag
        with patch("builtins.input", side_effect=edit), self.assertRaisesRegex(ValueError, "未暂存"):
            publish.publish(self.version, "演练", None, interactive=True)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.initial)
        self.assertFalse(r.remote("heads/" + self.branch))

    def test_query_only_audit_checks_whole_words_in_byte_locales(self):
        path = r.APP + "labels.txt"
        with patch.dict(os.environ, {"LC_ALL": "C"}):
            (r.ROOT / path).write_text("上课时间，查询课表", encoding="utf-8")
            self.git("add", path)
            r.audit(self.git("write-tree"))
            for marker in r.PRIVATE_MARKERS:
                (r.ROOT / path).write_text(marker, encoding="utf-8")
                self.git("add", path)
                with self.subTest(marker=marker), self.assertRaisesRegex(ValueError, "查询以外"):
                    r.audit(self.git("write-tree"))
            self.assertEqual(self.git("rev-parse", "HEAD"), self.initial)
            self.assertIsNone(self.draft)

    def test_query_boundary_in_new_packages_tools_and_docs(self):
        for path in ("crates/example/src/lib.rs", "apps/cli/src/main.rs", "docs/guide.md", "tools/extra.py"):
            dest = r.ROOT / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            for text in (r.PRIVATE_MARKERS[1], "/xsxk/" + "other_cx.html", "/api/enrollment/" + "other"):
                with self.subTest(path=path):
                    dest.write_text(text)
                    self.git("add", path)
                    with self.assertRaisesRegex(ValueError, "查询以外"):
                        r.audit(self.git("write-tree"))
            self.git("rm", "-f", path)

    def test_unreviewed_changes_and_extra_routes_do_not_leave_the_machine(self):
        (r.ROOT / r.VERSION_FILES[1]).write_text("unreviewed")
        with self.assertRaisesRegex(ValueError, "未暂存"):
            publish.publish(self.version, "演练", None)
        (r.ROOT / r.ENROLLMENT / "extra.rs").write_text("new module")
        self.git("add", "--", r.ENROLLMENT)
        with self.assertRaisesRegex(ValueError, "查询模块"):
            publish.publish(self.version, "演练", None)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.initial)
        self.assertFalse(r.remote("heads/" + self.branch))
