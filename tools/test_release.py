import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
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
                release.prepare(target)
                with self.assertRaises(ValueError):
                    release.prepare(old)
            self.assertTrue(lock.read_text().endswith(other))
            files = {name: (root / name).read_text() for name in release.VERSION_FILES}
            self.assertEqual(release.validate_versions(files), target)
            files["README.md"] = files["README.md"].replace("macOS-arm64.dmg", "missing.dmg")
            with self.assertRaises(ValueError):
                release.validate_versions(files)

    def test_rejects_unexpected_course_routes_files_and_actions(self):
        paths = [release.ENROLLMENT + p + ".rs" for p in ("mod", "model", "portal", "progress", "tests")]
        routes = "".join(f'.route("/api/enrollment{suffix}", {verb}(search))'
                         for suffix, verb in [("", "get"), ("/events", "get"), ("/more", "post"),
                                              ("/search", "post"), ("/timetable", "post")])
        portal = "".join(f'"/xsxk/test_cx{n}?"' for n in range(5))
        release.audit_courses(paths, routes, portal)
        for values in [
            (paths + [release.ENROLLMENT + "extra.rs"], routes, portal),
            (paths, routes.replace("post(search)", "put(search)"), portal),
            (paths, routes, portal.replace("_cx", "_other", 1)),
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


if __name__ == "__main__":
    unittest.main()
