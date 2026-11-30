from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from release import publish


class PublicationTest(unittest.TestCase):
    def setUp(self):
        self.scratch = TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.dist = self.root / "current"
        self.apk_dir = self.dist / "apk"
        self.apk_dir.mkdir(parents=True)
        self.download = self.root / "android"
        self.download.mkdir()
        self.old_apk = self.apk_dir / "two-wheel-control-16.apk"
        self.old_apk.write_bytes(b"published APK")
        (self.apk_dir / publish.LEGACY_APK).write_bytes(b"published APK")
        publish.write_json(self.apk_dir / "latest.json", {"versionCode": 16, "versionName": "0.4.12"})
        self.new_data = b"incoming APK"
        (self.download / "two-wheel-control.apk").write_bytes(self.new_data)
        self.manifest = {"versionCode": 17, "versionName": "0.4.13", "url": "/apk/two-wheel-control-17.apk",
                         "size": len(self.new_data), "sha256": hashlib.sha256(self.new_data).hexdigest()}

    def download_manifest(self, **changes):
        publish.write_json(self.download / "apk-latest.json", {**self.manifest, **changes})

    @patch.object(publish, "verify_apk_signature")
    def test_new_apk_keeps_previous_version_and_refreshes_legacy_alias(self, verify_signature):
        self.download_manifest()
        publish.install_apk(self.dist, self.download, "android-v0.4.13")
        verify_signature.assert_called_once_with(self.download / "two-wheel-control.apk")
        self.assertEqual(self.old_apk.read_bytes(), b"published APK")
        self.assertEqual((self.apk_dir / "two-wheel-control-17.apk").read_bytes(), self.new_data)
        self.assertEqual((self.apk_dir / publish.LEGACY_APK).read_bytes(), self.new_data)
        self.assertEqual(publish.read_json(self.apk_dir / "latest.json"), self.manifest)

    def test_refuses_rollback_by_code_or_version(self):
        for changes, tag in (({"versionCode": 15}, "android-v0.4.13"),
                             ({"versionCode": 16}, "android-v0.4.13"),
                             ({"versionName": "0.4.11"}, "android-v0.4.11")):
            with self.subTest(changes=changes):
                self.download_manifest(**changes)
                with self.assertRaisesRegex(ValueError, "advance both"):
                    publish.install_apk(self.dist, self.download, tag)
        self.assertEqual((self.apk_dir / publish.LEGACY_APK).read_bytes(), b"published APK")

    def test_rejects_tag_mismatch_noncanonical_url_and_wrong_binary(self):
        fixture = (({"versionName": "0.4.14"}, "tag"), ({"url": "https://example.com/app.apk"}, "canonical"),
                   ({"size": 0}, "size"), ({"sha256": "0" * 64}, "SHA-256"))
        for change, message in fixture:
            with self.subTest(change=change):
                self.download_manifest(**change)
                with self.assertRaisesRegex(ValueError, message):
                    publish.install_apk(self.dist, self.download, "android-v0.4.13")
        self.assertFalse((self.apk_dir / "two-wheel-control-17.apk").exists())

    @patch.object(publish.subprocess, "check_output")
    def test_verifies_pinned_apk_signer(self, apksigner):
        asset = self.download / "two-wheel-control.apk"
        with patch.dict(os.environ, {"ANDROID_HOME": str(self.root)}):
            apksigner.return_value = f"Signer #1 certificate SHA-256 digest: {publish.PRODUCTION_APK_CERT}\n"
            publish.verify_apk_signature(asset)
            self.assertEqual(apksigner.call_args.args[0][1:], ["verify", "--print-certs", str(asset)])
            apksigner.return_value = f"Signer #1 certificate SHA-256 digest: {'1' * 64}\n"
            with self.assertRaisesRegex(ValueError, "signer"):
                publish.verify_apk_signature(asset)

    def test_web_source_is_required_for_apk_and_web_versions_advance(self):
        with self.assertRaisesRegex(ValueError, "Publish a web-vX.Y.Z tag first"):
            publish.source_for_release("android", "android-v0.4.13", None, None)
        published_source = "1" * 40
        metadata = {"webTag": "web-v1.2.3", "webSource": published_source}
        self.assertEqual(publish.source_for_release("android", "android-v0.4.13", None, metadata), published_source)
        with self.assertRaisesRegex(ValueError, "advance"):
            publish.source_for_release("web", "web-v1.2.2", "2" * 40, metadata)
        self.assertEqual(publish.source_for_release("web", "web-v1.3.0", "2" * 40, metadata), "2" * 40)

    def test_web_ota_keeps_published_compatibility_by_default(self):
        previous = {name: {"minAppVersionCode": 8} for name in ("cf", "github")}
        self.assertEqual(publish.ota_min_app_code(previous, 16, ""), 8)
        self.assertEqual(publish.ota_min_app_code(previous, 16, "12"), 12)
        with self.assertRaisesRegex(ValueError, "cannot exceed"):
            publish.ota_min_app_code(previous, 16, "17")
        with self.assertRaisesRegex(ValueError, "disagree"):
            publish.ota_min_app_code({**previous, "github": {"minAppVersionCode": 16}}, 16, "")

    def test_web_trigger_checks_the_annotated_tag_and_exports_its_trusted_main_source(self):
        control = self.root / "control"
        remote = self.root / "remote.git"
        output = self.root / "github-output"
        event = self.root / "event.json"
        tag = "web-v1.0.0"
        subprocess.run(["git", "init", "--bare", "-q", str(remote)], check=True)
        subprocess.run(["git", "init", "-q", "-b", "main", str(control)], check=True)
        with working_directory(control):
            publish.git("config", "user.name", "Test")
            publish.git("config", "user.email", "test@example.invalid")
            (control / "wrangler.jsonc").write_bytes(b"first Worker config")
            publish.git("add", "wrangler.jsonc")
            publish.git("commit", "-qm", "First")
            older = publish.git("rev-parse", "HEAD")
            (control / "wrangler.jsonc").write_bytes(b"latest Worker config")
            publish.git("commit", "-qam", "Second")
            source = publish.git("rev-parse", "HEAD")
            publish.git("tag", "-am", "Release", tag, source)
            publish.git("tag", "web-v0.1.0", older)
            publish.git("remote", "add", "origin", str(remote))
            publish.git("push", "origin", "refs/heads/main", f"{older}:{publish.UPDATES}", "--tags")
            with patch.dict(os.environ, {"GITHUB_EVENT_NAME": "workflow_run", "GITHUB_EVENT_PATH": str(event),
                                             "GITHUB_OUTPUT": str(output)}):
                run = {"head_repository": {"full_name": "wintsa123/espBmsSetting"}}
                publish.write_json(event, {"workflow_run": {**run, "display_title": "Publish web-v0.1.0", "head_sha": older}})
                with self.assertRaisesRegex(ValueError, "current main commit"):
                    publish.plan(self.root / "old-plan")
                publish.write_json(event, {"workflow_run": {**run, "display_title": f"Publish {tag}", "head_sha": older}})
                with self.assertRaisesRegex(ValueError, "tag changed"):
                    publish.plan(self.root / "moved-tag")
                publish.write_json(event, {"workflow_run": {**run, "display_title": f"Publish {tag}", "head_sha": source}})
                work = self.root / "valid-plan"
                publish.plan(work)
                self.assertEqual((work / "worker/wrangler.jsonc").read_bytes(), b"latest Worker config")
                self.assertEqual(publish.read_state(work)["source"], source)
                self.assertEqual(output.read_text().splitlines(), ["deploy=true", "build_web=true"])

    @patch.object(publish, "verify_apk_signature")
    def test_apk_stage_reuses_dist_and_resumes_same_commit_after_cloudflare_failure(self, verify_signature):
        self.download_manifest()
        control = self.root / "control"
        remote = self.root / "remote.git"
        worker = self.root / "worker"
        worker.mkdir()
        (self.dist / "firmware").mkdir()
        (self.dist / "firmware/firmware.json").write_bytes(b"existing firmware")
        (self.dist / "web").mkdir()
        (self.dist / "web/manifest-cf.json").write_bytes(b"existing Cloudflare OTA")
        (self.dist / "web/manifest-github.json").write_bytes(b"existing GitHub OTA")
        (self.dist / "web-update.json").write_bytes(b'{"sequence":123}')
        (self.dist / "index.html").write_bytes(b"released HTML")
        (self.dist / "assets").mkdir()
        (self.dist / "assets/index.js").write_bytes(b"first\nsecond\n")
        (self.dist / "assets/index.css").write_bytes(b"first\r\nsecond\r\n")
        (worker / "wrangler.jsonc").write_bytes(b"released Worker config")
        git_command = ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid"]
        subprocess.run([*git_command, "init", "--bare", "-q", str(remote)], check=True)
        subprocess.run([*git_command, "init", "-q", str(control)], check=True)
        with working_directory(control):
            subprocess.run([*git_command, "commit", "--quiet", "--allow-empty", "-m", "main"], check=True)
            publish.git("config", "core.autocrlf", "true")
            source = publish.git("rev-parse", "HEAD")
            metadata = {"webTag": "web-v1.0.0", "webSource": source}
            publish.write_json(self.dist / publish.METADATA, metadata)
            base = publish.record_candidate(self.root, self.dist, {"base": source, "tag": "web-v1.0.0"})
            (self.root / "publication-index").unlink()
            publish.git("remote", "add", "origin", str(remote))
            publish.git("push", "origin", f"{base}:{publish.UPDATES}")
            state = {"kind": "android", "tag": "android-v0.4.13", "base": base, "staged": None,
                     "source": source, "pending": False}
            publish.write_json(self.root / "state.json", state)
            with patch.object(publish, "download_android", return_value=self.download) as download:
                publish.stage(self.root)
            download.assert_called_once_with(self.root, "android-v0.4.13")
            verify_signature.assert_called_once_with(self.download / "two-wheel-control.apk")
            initial = publish.read_json(self.root / "state.json")
            self.assertEqual(publish.remote_ref(publish.UPDATES), base)
            self.assertEqual(publish.remote_ref(publish.STAGING), initial["commit"])
            dist = worker / "dist"
            before = {path.relative_to(dist): path.read_bytes() for path in dist.rglob("*") if path.is_file()}
            for name in ("web-update.json", "index.html", "assets/index.js", "assets/index.css",
                         "firmware/firmware.json", "web/manifest-cf.json", "web/manifest-github.json"):
                self.assertEqual(before[Path(name)], (self.dist / name).read_bytes())
            self.assertFalse((dist / publish.METADATA).exists())
            shutil.rmtree(dist)
            publish.write_json(self.root / "state.json", {**state, "pending": True, "staged": initial["commit"]})
            with patch.object(publish, "download_android") as download:
                publish.stage(self.root)
            download.assert_not_called()
            self.assertEqual({path.relative_to(dist): path.read_bytes() for path in dist.rglob("*") if path.is_file()}, before)
            publish.publish(self.root)
            self.assertEqual(publish.remote_ref(publish.UPDATES), initial["commit"])


@contextmanager
def working_directory(path):
    previous = Path.cwd()
    os.chdir(path)
    try:
        yield
    finally:
        os.chdir(previous)
