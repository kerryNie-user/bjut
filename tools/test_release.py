import json
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import call, patch
from zipfile import ZipFile

import release


class ReleaseTests(unittest.TestCase):
    def test_bump_keeps_other_rust_packages_and_validates_all_links(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            for name in release.VERSION_FILES:
                (root / name).parent.mkdir(exist_ok=True, parents=True)
                (root / name).write_bytes((release.ROOT / name).read_bytes())
            old = json.loads((root / release.VERSION_FILES[0]).read_text())["version"]
            lock = root / release.VERSION_FILES[2]
            other = f'name = "other"\nversion = "{old}"\n'
            lock.write_text(lock.read_text() + other)
            target = str(release.version_tuple(old)[0] + 1) + ".0.0"
            with patch.object(release, "ROOT", root):
                release.prepare(target, "可查看版本记录")
                with self.assertRaises(ValueError):
                    release.prepare(old)
            self.assertTrue(lock.read_text().endswith(other))
            files = {name: (root / name).read_text() for name in release.VERSION_FILES}
            self.assertEqual(release.validate_versions(files), target)
            summaries = json.loads(files[release.NOTES])
            self.assertEqual(summaries[target], "可查看版本记录")
            self.assertIn(old, summaries)
            files["README.md"] = files["README.md"].replace("macOS-arm64.dmg", "missing.dmg")
            with self.assertRaises(ValueError):
                release.validate_versions(files)

    def test_rejects_unexpected_course_routes_files_and_actions(self):
        paths = [base + p for base, files in release.COURSE_FILES.items() for p in files]
        routes = "".join(f'.route("/api/enrollment{suffix}", {verb}(search))'
                         for suffix, verb in [("", "get"), ("/events", "get"), ("/more", "post"),
                                              ("/search", "post"), ("/timetable", "post")])
        portal = "".join(f'"/xsxk/{name}?"' for name in release.COURSE_READS)
        release.audit_courses(paths, routes, portal)
        for values in [
            (paths + [release.ENROLLMENT + "extra.rs"], routes, portal),
            (paths + [release.COURSE_SDK + "extra.rs"], routes, portal),
            (paths, routes.replace("post(search)", "put(search)"), portal),
            (paths, routes, portal.replace("_cx", "_other", 1)),
            (paths, routes, portal.replace("_cx", "_cxUnapproved", 1)),
        ]:
            with self.assertRaises(ValueError):
                release.audit_courses(*values)

    def test_checks_both_zip_contents_and_digests(self):
        with TemporaryDirectory() as temp:
            root, name = Path(temp), "installer.dmg"
            path = root / "artifact.zip"
            data = b"test"
            def archive(body):
                with ZipFile(path, "w") as z:
                    z.writestr(name, body)
                    z.writestr(name + ".sha256", release.sha(data) + "  " + name)
            archive(data)
            metadata = {"digest": "sha256:" + release.sha(path.read_bytes()), "size_in_bytes": path.stat().st_size}
            self.assertTrue(release.matches(path, metadata))
            release.unpack(path, name, root)
            self.assertEqual((root / name).read_bytes(), data)
            archive(b"fake")
            self.assertFalse(release.matches(path, metadata))
            with self.assertRaises(ValueError):
                release.unpack(path, name, root)
            archive(data)
            with ZipFile(path, "a") as z:
                z.writestr("../unexpected", "x")
            with self.assertRaises(ValueError):
                release.unpack(path, name, root)

    def test_resume_only_missing_files_and_never_replace_a_different_asset(self):
        files = [release.ROOT / name for name in release.VERSION_FILES[:2]]
        info = {"name": files[0].name, "state": "uploaded", "size": files[0].stat().st_size,
                "digest": "sha256:" + release.sha(files[0].read_bytes())}
        self.assertEqual(release.check_assets({"assets": [info]}, files), files[1:])
        for change in [{"name": "unexpected"}, {"state": "starter"}, {"digest": "sha256:0"}]:
            with self.assertRaises(ValueError):
                release.check_assets({"assets": [{**info, **change}]}, files)


class DraftTests(unittest.TestCase):
    def setUp(self):
        self.files = [release.ROOT / name for name in release.VERSION_FILES[:2]]
        self.draft = dict(id=5, tag_name="v1.0.0", target_commitish="head", body="notes\r\n",
                          draft=True, prerelease=False, assets=[])
        self.assets = [dict(name=p.name, size=p.stat().st_size, state="uploaded",
                            digest="sha256:" + release.sha(p.read_bytes())) for p in self.files]
        self.args = (self.draft["tag_name"], "head", "notes", self.files)
        self.timeout = subprocess.CalledProcessError(1, "gh")
        timer = patch.object(release.time, "sleep")
        self.sleep = timer.start()
        self.addCleanup(timer.stop)
        messages = patch("builtins.print")
        messages.start()
        self.addCleanup(messages.stop)

    def test_read_recovers_and_new_draft_can_appear_late(self):
        with patch.object(release, "output", side_effect=[self.timeout, "[]", json.dumps([self.draft])]) as read:
            self.assertEqual(release.wait_visible(lambda: release.release_for("v1.0.0")), self.draft)
            self.assertEqual(read.call_count, 3)
        with patch.object(release, "output", side_effect=self.timeout) as read:
            with self.assertRaises(subprocess.CalledProcessError):
                release.release_for("v1.0.0")
            self.assertEqual(read.call_count, 3)

    def test_latest_needs_the_same_release_and_complete_assets(self):
        complete = dict(self.draft, draft=False, assets=self.assets)
        responses = [dict(complete, id=4), dict(complete, assets=self.assets[:1]), complete]
        with patch.object(release, "api", side_effect=responses) as read:
            self.assertEqual(release.wait_visible(lambda: release.latest_release(5, self.files)), complete)
            self.assertEqual(read.call_count, 3)
        with patch.object(release, "api", return_value=dict(complete, id=4)) as read:
            self.assertIsNone(release.wait_visible(lambda: release.latest_release(5, self.files)))
            self.assertEqual(read.call_count, 5)

    def test_timeout_rechecks_before_retrying_only_missing_file(self):
        partial = dict(self.draft, assets=self.assets[:1])
        complete = dict(self.draft, assets=self.assets)
        responses = [self.draft, self.draft, partial, complete]
        with patch.object(release, "api", side_effect=responses), \
                patch.object(release, "run", side_effect=[self.timeout, None, self.timeout]) as upload:
            self.assertEqual(release.upload_draft(self.draft, *self.args), [])
            self.assertEqual(upload.call_args_list, [
                call("gh", "release", "upload", self.args[0], "-R", release.REPO, path)
                for path in [self.files[0], *self.files]
            ])

    def test_completed_upload_after_timeout_is_not_repeated(self):
        partial = dict(self.draft, assets=self.assets[:1])
        complete = dict(self.draft, assets=self.assets)
        with patch.object(release, "api", side_effect=[partial, complete]), \
                patch.object(release, "run", side_effect=self.timeout) as upload:
            self.assertEqual(release.upload_draft(partial, *self.args), [])
            upload.assert_called_once_with("gh", "release", "upload", self.args[0], "-R",
                                           release.REPO, self.files[1])

    def test_changed_draft_or_digest_aborts_without_replacement(self):
        for change in [dict(id=7), dict(draft=False), dict(prerelease=True), dict(body="other"),
                       dict(tag_name="v2.0.0"), dict(target_commitish="other"),
                       dict(assets=[dict(self.assets[0], digest="sha256:0")])]:
            with self.subTest(change=change), patch.object(release, "run") as upload, \
                    patch.object(release, "api", return_value=dict(self.draft, **change)):
                with self.assertRaises(ValueError):
                    release.upload_draft(self.draft, *self.args)
                self.assertEqual(upload.call_count, 1)

    def test_stalled_upload_stops_after_three_attempts(self):
        with patch.object(release, "api", return_value=self.draft), \
                patch.object(release, "run", side_effect=self.timeout) as upload:
            with self.assertRaisesRegex(ValueError, "--draft"):
                release.upload_draft(self.draft, *self.args)
            self.assertEqual(upload.call_count, 3)


if __name__ == "__main__":
    unittest.main()
