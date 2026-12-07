import base64
from contextlib import contextmanager
import hashlib
import json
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
        self.legacy_alias = self.apk_dir / "\u4e24\u8f6e\u667a\u63a7.apk"
        self.legacy_alias.write_bytes(b"published APK")
        publish.write_json(self.apk_dir / "latest.json", {"versionCode": 16, "versionName": "0.4.12"})
        self.new_data = b"incoming APK"
        (self.download / "two-wheel-control.apk").write_bytes(self.new_data)
        self.manifest = {"versionCode": 17, "versionName": "0.4.13", "url": "/apk/v2/two-wheel-control-17.apk",
                         "size": len(self.new_data), "sha256": hashlib.sha256(self.new_data).hexdigest()}

    def download_manifest(self, **changes):
        publish.write_json(self.download / "apk-latest.json", {**self.manifest, **changes})

    @patch.object(publish, "verify_apk_identity")
    @patch.object(publish, "verify_apk_signature")
    def test_new_apk_changes_only_v2_paths(self, verify_signature, verify_identity):
        verify_identity.return_value = "v2"
        self.download_manifest()
        old_files = {path: path.read_bytes() for path in self.apk_dir.iterdir()}
        publish.install_apk(self.dist, self.download, "android-v0.4.13")
        asset = self.download / "two-wheel-control.apk"
        verify_signature.assert_called_once_with(asset, "v2")
        verify_identity.assert_called_once_with(asset, self.manifest)
        self.assertTrue(all(path.read_bytes() == data for path, data in old_files.items()))
        self.assertEqual((self.apk_dir / "v2/two-wheel-control-17.apk").read_bytes(), self.new_data)
        self.assertEqual(publish.read_json(self.apk_dir / "v2/latest.json"), self.manifest)

    @patch.object(publish, "verify_apk_identity", return_value="v2")
    def test_refuses_rollback_by_code_or_version(self, _verify_identity):
        latest = self.apk_dir / "v2/latest.json"
        latest.parent.mkdir()
        publish.write_json(latest, {"versionCode": 19, "versionName": "0.4.15"})
        for changes, tag in (({"versionCode": 15}, "android-v0.4.13"),
                             ({"versionCode": 19, "versionName": "0.4.16"}, "android-v0.4.16"),
                             ({"versionCode": 20, "versionName": "0.4.14"}, "android-v0.4.14")):
            with self.subTest(changes=changes):
                self.download_manifest(**changes)
                with self.assertRaisesRegex(ValueError, "advance both|at least 17"):
                    publish.install_apk(self.dist, self.download, tag)
        self.assertEqual(publish.read_json(latest)["versionCode"], 19)

    @patch.object(publish, "verify_apk_identity", return_value="v2")
    def test_rejects_tag_mismatch_noncanonical_url_and_wrong_binary(self, _verify_identity):
        fixture = (({"versionName": "0.4.14"}, "tag"), ({"url": "/apk/two-wheel-control-17.apk"}, "canonical"),
                   ({"size": 0}, "size"), ({"sha256": "0" * 64}, "SHA-256"))
        for change, message in fixture:
            with self.subTest(change=change):
                self.download_manifest(**change)
                with self.assertRaisesRegex(ValueError, message):
                    publish.install_apk(self.dist, self.download, "android-v0.4.13")
        self.assertFalse((self.apk_dir / "v2").exists())

    @patch.object(publish, "verify_apk_identity", return_value="v1")
    @patch.object(publish, "verify_apk_signature")
    def test_legacy_apk_updates_only_v1_paths(self, verify_signature, _verify_identity):
        self.download_manifest(versionCode=22, versionName="0.4.18", url="/apk/two-wheel-control-22.apk")
        v2 = self.apk_dir / "v2"
        v2.mkdir()
        v2_apk = v2 / "two-wheel-control-18.apk"
        v2_apk.write_bytes(b"existing v2 APK")
        v2_manifest = {"versionCode": 18, "versionName": "0.4.14"}
        publish.write_json(v2 / "latest.json", v2_manifest)
        old_alias = self.legacy_alias.read_bytes()

        channel = publish.install_apk(self.dist, self.download, "android-v0.4.18")

        asset = self.download / "two-wheel-control.apk"
        self.assertEqual(channel, "v1")
        verify_signature.assert_called_once_with(asset, "v1")
        self.assertEqual((self.apk_dir / "two-wheel-control-22.apk").read_bytes(), self.new_data)
        self.assertEqual(publish.read_json(self.apk_dir / "latest.json")["versionCode"], 22)
        self.assertEqual(v2_apk.read_bytes(), b"existing v2 APK")
        self.assertEqual(publish.read_json(v2 / "latest.json"), v2_manifest)
        self.assertEqual(self.legacy_alias.read_bytes(), old_alias)

    @patch.object(publish.subprocess, "run")
    def test_verifies_pinned_apk_signer_and_binary_package(self, run):
        asset = self.download / "two-wheel-control.apk"
        cert = "3a50bbafda188f7ff10afcf132f532c558e2a4af7b38443dfb18d73c22bcd1e9"
        with patch.dict(os.environ, {"ANDROID_HOME": str(self.root)}):
            run.return_value = subprocess.CompletedProcess([], 0, f"Signer #1 certificate SHA-256 digest: {cert}\n")
            publish.verify_apk_signature(asset, "v2")
            self.assertEqual(run.call_args.args[0][1:], ["verify", "--print-certs", str(asset)])
            run.return_value = subprocess.CompletedProcess([], 0, f"Signer #1 certificate SHA-256 digest: {'1' * 64}\n")
            with self.assertRaisesRegex(ValueError, "signer"):
                publish.verify_apk_signature(asset, "v2")
            run.return_value = subprocess.CompletedProcess([], 0, "com.fuckingbms.cast.v2 17 0.4.13\n")
            self.assertEqual(publish.verify_apk_identity(asset, self.manifest), "v2")
            self.assertEqual(run.call_args.args[0][1:], ["apk", "summary", str(asset)])
            legacy_manifest = {"versionCode": 22, "versionName": "0.4.18"}
            run.return_value = subprocess.CompletedProcess([], 0, "com.fuckingbms.cast 22 0.4.18\n")
            self.assertEqual(publish.verify_apk_identity(asset, legacy_manifest), "v1")
            run.return_value = subprocess.CompletedProcess([], 0, "com.example.other 17 0.4.13\n")
            with self.assertRaisesRegex(ValueError, "package name"):
                publish.verify_apk_identity(asset, self.manifest)
            run.return_value = subprocess.CompletedProcess([], 0, f"Signer #1 certificate SHA-256 digest: {publish.LEGACY_APK_CERT}\n")
            publish.verify_apk_signature(asset, "v1")

    @patch.object(publish, "verify_apk_identity")
    @patch.object(publish, "verify_apk_signature")
    def test_schedule_picks_highest_eligible_verified_public_release(self, verify_signature, _verify_identity):
        _verify_identity.return_value = "v2"
        latest = self.apk_dir / "v2/latest.json"
        latest.parent.mkdir()
        publish.write_json(latest, {"versionCode": 17, "versionName": "0.4.13"})

        def release(version, **fields):
            return {"tag_name": f"android-v{version}", "published_at": "2026-11-30T12:00:00Z",
                    "draft": False, "prerelease": False,
                    "assets": [{"name": name, "state": "uploaded"} for name in publish.ANDROID_ASSETS], **fields}

        def download(_root, tag):
            version = tag.removeprefix("android-v")
            code = {"0.4.14": 18, "0.4.15": 19, "0.4.16": 17}[version]
            self.download_manifest(versionCode=code, versionName=version, url=f"/apk/v2/two-wheel-control-{code}.apk")
            return self.download

        verify_signature.side_effect = [ValueError("bad signer"), None]
        releases = [release("0.4.14"), release("0.4.20", prerelease=True), release("0.4.21", draft=True),
                    release("0.4.22", assets=[]), release("0.4.16"), release("0.4.15"), release("0.4.12")]
        with patch.object(publish, "public_android_releases", return_value=releases), \
                patch.object(publish, "download_android", side_effect=download) as download_mock:
            self.assertEqual(publish.select_android_release(self.root, self.dist), ("android-v0.4.14", "v2"))
            self.assertEqual([call.args[1] for call in download_mock.call_args_list],
                             ["android-v0.4.16", "android-v0.4.15", "android-v0.4.14"])

    @patch.object(publish, "verify_apk_identity", return_value="v1")
    @patch.object(publish, "verify_apk_signature")
    def test_schedule_selects_new_legacy_release_for_its_own_channel(self, verify_signature, _verify_identity):
        release = {"tag_name": "android-v0.4.18", "published_at": "2026-12-02T12:00:00Z",
                   "draft": False, "prerelease": False,
                   "assets": [{"name": name, "state": "uploaded"} for name in publish.ANDROID_ASSETS]}

        def download(_root, _tag):
            self.download_manifest(versionCode=22, versionName="0.4.18", url="/apk/two-wheel-control-22.apk")
            return self.download

        with patch.object(publish, "public_android_releases", return_value=[release]), \
                patch.object(publish, "download_android", side_effect=download):
            self.assertEqual(publish.select_android_release(self.root, self.dist), ("android-v0.4.18", "v1"))
        verify_signature.assert_called_once_with(self.download / "two-wheel-control.apk", "v1")

    def test_plan_records_the_selected_android_channel(self):
        work = self.root / "v1-plan"
        output = self.root / "github-output"
        main = "1" * 40
        updates = "2" * 40
        source = "3" * 40
        with patch.object(publish, "release_request", return_value=("android", "android-v0.4.18", None)), \
                patch.object(publish, "git"), \
                patch.object(publish, "remote_ref", side_effect=[main, updates, None]), \
                patch.object(publish, "export_commit"), \
                patch.object(publish, "download_android", return_value=self.download), \
                patch.object(publish, "validate_apk", return_value=(self.manifest, self.download / "two-wheel-control.apk",
                                                                       "two-wheel-control-22.apk", "v1")) as validate, \
                patch.object(publish, "source_for_release", return_value=source), \
                patch.object(publish, "ancestor", return_value=True), \
                patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}):
            publish.plan(work)

        self.assertEqual(publish.read_state(work)["channel"], "v1")
        self.assertEqual(output.read_text().splitlines(), ["deploy=true", "build_web=false"])
        validate.assert_called_once_with(work / "current", self.download, "android-v0.4.18")

    def test_web_source_is_required_for_apk_and_web_versions_advance(self):
        with self.assertRaisesRegex(ValueError, "Publish a web-vX.Y.Z tag first"):
            publish.source_for_release("android", "android-v0.4.13", None, None)
        published_source = "1" * 40
        metadata = {"webTag": "web-v1.2.3", "webSource": published_source}
        self.assertEqual(publish.source_for_release("android", "android-v0.4.13", None, metadata), published_source)
        with self.assertRaisesRegex(ValueError, "advance"):
            publish.source_for_release("web", "web-v1.2.2", "2" * 40, metadata)
        self.assertEqual(publish.source_for_release("web", "web-v1.3.0", "2" * 40, metadata), "2" * 40)

    @unittest.skipUnless(shutil.which("openssl"), "OpenSSL is required for signing fixtures")
    def test_first_v2_ota_preserves_legacy_and_next_verifies_both_v2_signatures(self):
        previous = self.dist / "web"
        previous.mkdir()
        legacy_paths = [previous / f"manifest-{name}.json" for name in publish.MIRRORS]
        for path in legacy_paths:
            path.write_bytes(b"legacy signed envelope")
        publish.write_json(self.dist / "web-update.json", {"sequence": 18})
        (self.dist / "index.html").write_bytes(b"old website")
        candidate = self.root / "candidate"
        shutil.copytree(self.dist, candidate)
        (candidate / "instrument-themes").mkdir()
        (candidate / "instrument-themes/catalog.json").write_bytes(b"published separately")
        publish.write_json(candidate / "web-update.json", {"sequence": 19, "version": "first-v2"})
        key = self.root / "fixture.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-out", str(key)], capture_output=True, check=True)
        public = subprocess.check_output(["openssl", "pkey", "-in", str(key), "-pubout", "-outform", "DER"])
        config = {"manifestUrls": {name: f"{base}/web/v2/manifest-{name}.json" for name, base in publish.MIRRORS.items()},
                  "publicKey": base64.b64encode(public).decode(), "bundledSequence": 17}
        real_run = subprocess.run
        calls = []

        def run_packaging(command, **kwargs):
            if not command[1].endswith("package-web-update.py"):
                return real_run(command, **kwargs)
            options = dict(zip(command[2::2], command[3::2]))
            calls.append(options)
            signed_dist = Path(options["--dist"])
            self.assertFalse((signed_dist / "web").exists())
            self.assertFalse((signed_dist / "instrument-themes").exists())
            self.assertTrue((signed_dist / "index.html").exists())
            sequence = int(options["--sequence"])
            payload = json.dumps({"sequence": sequence, "minAppVersionCode": int(options["--min-app-version-code"]),
                                  "files": [{"url": f'{options["--base-url"]}/web-{sequence}/index.html'}]})
            signed = real_run(["openssl", "dgst", "-sha256", "-sign", options["--key"]], input=payload.encode(),
                              capture_output=True, check=True)
            output = Path(options["--output"])
            resource = output / f"web-{sequence}/index.html"
            resource.parent.mkdir(parents=True)
            shutil.copyfile(signed_dist / "index.html", resource)
            publish.write_json(output / "manifest.json", {"payload": payload, "signature": base64.b64encode(signed.stdout).decode()})

        def sign(sequence, destination):
            with patch.object(publish, "trust_config", return_value=config), \
                    patch.object(publish.subprocess, "run", side_effect=run_packaging), \
                    patch.dict(os.environ, {"WEB_SIGNING_KEY": key.read_text()}):
                publish.sign_web(self.root, {"sequence": sequence}, destination)

        sign(19, candidate)
        self.assertEqual([call["--min-app-version-code"] for call in calls], ["17", "17"])
        self.assertEqual({call["--base-url"] for call in calls}, {f"{base}/web/v2" for base in publish.MIRRORS.values()})
        for path in legacy_paths:
            self.assertEqual((candidate / "web" / path.name).read_bytes(), path.read_bytes())
        self.assertEqual((candidate / "web/v2/web-19/index.html").read_bytes(), b"old website")
        shutil.copytree(candidate, self.dist, dirs_exist_ok=True)
        self.assertEqual(publish.published_web(self.dist), 19)
        publish.write_json(candidate / "web-update.json", {"sequence": 20, "version": "next-v2"})
        sign(20, candidate)
        self.assertTrue((candidate / "web/v2/web-19/index.html").exists())
        wrong = self.dist / "web/v2/manifest-github.json"
        envelope = publish.read_json(wrong)
        publish.write_json(wrong, {**envelope, "signature": "YmFk"})
        with self.assertRaisesRegex(ValueError, "Existing github v2 OTA"):
            sign(20, candidate)
        wrong.unlink()
        with self.assertRaisesRegex(ValueError, "pair is incomplete"):
            sign(20, candidate)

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

    @patch.object(publish, "verify_apk_identity")
    @patch.object(publish, "verify_apk_signature")
    def test_apk_stage_reuses_dist_and_resumes_same_commit_after_cloudflare_failure(self, verify_signature, _verify_identity):
        _verify_identity.return_value = "v2"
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
            publish.git("push", "origin", f"{base}:{publish.UPDATES}", f"{source}:refs/heads/main")
            state = {"kind": "android", "tag": "android-v0.4.13", "base": base, "staged": None,
                     "source": source, "pending": False}
            publish.write_json(self.root / "state.json", state)
            with patch.object(publish, "download_android", return_value=self.download) as download:
                publish.stage(self.root)
            download.assert_called_once_with(self.root, "android-v0.4.13")
            verify_signature.assert_called_once_with(self.download / "two-wheel-control.apk", "v2")
            initial = publish.read_json(self.root / "state.json")
            self.assertEqual(publish.remote_ref(publish.UPDATES), base)
            self.assertEqual(publish.remote_ref(publish.STAGING), initial["commit"])
            dist = worker / "dist"
            before = {path.relative_to(dist): path.read_bytes() for path in dist.rglob("*") if path.is_file()}
            for name in ("web-update.json", "index.html", "assets/index.js", "assets/index.css",
                         "firmware/firmware.json", "web/manifest-cf.json", "web/manifest-github.json",
                         "apk/latest.json", "apk/two-wheel-control-16.apk"):
                self.assertEqual(before[Path(name)], (self.dist / name).read_bytes())
            self.assertFalse((dist / publish.METADATA).exists())
            resumed = self.root / "resumed"
            with patch.dict(os.environ, {"GITHUB_EVENT_NAME": "schedule", "GITHUB_OUTPUT": str(self.root / "schedule-output")}), \
                    patch.object(publish, "select_android_release") as select, \
                    patch.object(publish, "download_android") as download:
                publish.plan(resumed)
                self.assertTrue(publish.read_state(resumed)["pending"])
                publish.stage(resumed)
                select.assert_not_called()
                download.assert_not_called()
            resumed_dist = resumed / "worker/dist"
            self.assertEqual({path.relative_to(resumed_dist): path.read_bytes() for path in resumed_dist.rglob("*") if path.is_file()}, before)
            publish.publish(resumed)
            self.assertEqual(publish.remote_ref(publish.UPDATES), initial["commit"])

            external = self.root / "external-snapshot"
            publish.export_commit(initial["commit"], external)
            (external / "firmware/firmware.json").write_bytes(b"new firmware published independently")
            advanced = publish.record_candidate(resumed, external, {"base": initial["commit"], "tag": "firmware"})
            publish.git("push", "origin", f"{advanced}:{publish.UPDATES}")

            self.download_manifest(versionCode=18, versionName="0.4.14", url="/apk/v2/two-wheel-control-18.apk")
            next_release = self.root / "next-release"
            with patch.dict(os.environ, {"GITHUB_EVENT_NAME": "schedule", "GITHUB_OUTPUT": str(self.root / "schedule-output")}), \
                    patch.object(publish, "select_android_release", return_value=("android-v0.4.14", "v2")), \
                    patch.object(publish, "download_android", return_value=self.download):
                publish.plan(next_release)
                self.assertFalse(publish.read_state(next_release)["pending"])
                publish.stage(next_release)
                publish.publish(next_release)
            self.assertEqual(publish.git("rev-parse", f'{publish.remote_ref(publish.UPDATES)}^'), advanced)
            new_dist = next_release / "worker/dist"
            self.assertEqual((new_dist / "firmware/firmware.json").read_bytes(), b"new firmware published independently")
            self.assertEqual(publish.read_json(new_dist / "apk/v2/latest.json")["versionCode"], 18)


@contextmanager
def working_directory(path):
    previous = Path.cwd()
    os.chdir(path)
    try:
        yield
    finally:
        os.chdir(previous)
