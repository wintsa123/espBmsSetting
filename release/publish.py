"""Prepare and publish a single immutable Cloudflare/GitHub distribution snapshot."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from urllib.request import Request, urlopen

CF = "https://fuckbms.com"
MIRROR = "https://raw.githubusercontent.com/wintsa123/espBmsSetting/updates"
ANDROID_REPO = "wintsa123/esp32BMSGPS"
ANDROID = f"https://github.com/{ANDROID_REPO}/releases/download"
ANDROID_ASSETS = {"apk-latest.json": 65536, "two-wheel-control.apk": 25 * 1024 * 1024}
UPDATES = "refs/heads/updates"
STAGING = "refs/heads/production-staging"
METADATA = ".publication.json"
PRODUCTION_APK_CERT = "3a50bbafda188f7ff10afcf132f532c558e2a4af7b38443dfb18d73c22bcd1e9"
APPLICATION_ID = "com.fuckingbms.cast.v2"
APK_CHANNEL = "apk/v2"
LEGACY_APK_CERT = "37434561c3217e5ff43ae6a705dd17679cbd8918a3795dc05d41229ae369d05e"
LEGACY_APPLICATION_ID = "com.fuckingbms.cast"
LEGACY_APK_CHANNEL = "apk"
WEB_CHANNEL = "web/v2"
MIN_APP_CODE = 17
APK_CHANNELS = {
    "v1": {"application_id": LEGACY_APPLICATION_ID, "certificate": LEGACY_APK_CERT,
           "path": LEGACY_APK_CHANNEL, "minimum_code": 1},
    "v2": {"application_id": APPLICATION_ID, "certificate": PRODUCTION_APK_CERT,
           "path": APK_CHANNEL, "minimum_code": MIN_APP_CODE},
}
MIRRORS = {"cf": CF, "github": MIRROR}
VERSION = r"(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})"
SHA = r"[0-9a-f]{40}"
MAX_INTEGER = (1 << 53) - 1
PUBLISH_TOKEN = os.environ.pop("PUBLISH_TOKEN", "")
RELEASE_INDEX_TOKEN = os.environ.pop("RELEASE_INDEX_TOKEN", "")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def version_tuple(version):
    match = re.fullmatch(VERSION, version)
    require(match, "Expected a numeric X.Y.Z version")
    return tuple(map(int, match.groups()))


def tag_version(tag, kind):
    require(isinstance(tag, str) and tag.startswith(f"{kind}-v"), f"Expected {kind}-vX.Y.Z")
    version = tag.removeprefix(f"{kind}-v")
    version_tuple(version)
    return version


def positive_integer(value):
    return type(value) is int and 0 < value <= MAX_INTEGER


def apk_identity(manifest):
    code = manifest["versionCode"]
    require(positive_integer(code), "Invalid APK versionCode")
    return code, version_tuple(manifest["versionName"])


def verify_apk_signature(asset, channel):
    tool = Path(os.environ["ANDROID_HOME"]) / "build-tools/35.0.0/apksigner"
    result = subprocess.run([str(tool), "verify", "--print-certs", str(asset)], text=True, capture_output=True, check=False)
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$", result.stdout, re.MULTILINE)
    expected = APK_CHANNELS[channel]["certificate"]
    require(result.returncode == 0 and signers == [expected], f"APK signer does not match the {channel} production certificate")


def verify_apk_identity(asset, manifest):
    analyzer = Path(os.environ["ANDROID_HOME"]) / "cmdline-tools/latest/bin/apkanalyzer"
    result = subprocess.run([str(analyzer), "apk", "summary", str(asset)], text=True, capture_output=True, check=False)
    identity = result.stdout.split()
    require(result.returncode == 0 and len(identity) == 3 and
            identity[1:] == [str(manifest["versionCode"]), manifest["versionName"]],
            "APK package name or embedded version does not match its manifest")
    channels = {config["application_id"]: name for name, config in APK_CHANNELS.items()}
    channel = channels.get(identity[0])
    require(channel is not None, "APK package name is not supported for distribution")
    return channel


def validate_apk(dist, download, tag):
    manifest = read_json(download / "apk-latest.json")
    code, version = apk_identity(manifest)
    require(manifest["versionName"] == tag_version(tag, "android"), "APK manifest version does not match its release tag")
    asset = download / "two-wheel-control.apk"
    size = manifest["size"]
    require(positive_integer(size) and size == asset.stat().st_size <= ANDROID_ASSETS[asset.name],
            "APK size does not match the manifest or Workers limit")
    with asset.open("rb") as binary:
        digest = hashlib.file_digest(binary, "sha256").hexdigest()
    require(manifest["sha256"] == digest, "APK SHA-256 does not match the manifest")
    channel = verify_apk_identity(asset, manifest)
    config = APK_CHANNELS[channel]
    require(code >= config["minimum_code"], f"APK versionCode must be at least {config['minimum_code']}")
    latest = dist / config["path"] / "latest.json"
    if latest.exists():
        old_code, old_version = apk_identity(read_json(latest))
        require(code > old_code and version > old_version, "APK release must advance both versionCode and versionName")
    filename = f"two-wheel-control-{code}.apk"
    require(manifest["url"] == f"/{config['path']}/{filename}",
            f"APK manifest must use the canonical {channel} path")
    require(not (latest.parent / filename).exists(), "Versioned APK path already exists")
    verify_apk_signature(asset, channel)
    return manifest, asset, filename, channel


def install_apk(dist, download, tag):
    manifest, asset, filename, channel = validate_apk(dist, download, tag)
    destination = dist / APK_CHANNELS[channel]["path"]
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(asset, destination / filename)
    write_json(destination / "latest.json", manifest)
    return channel


def public_android_releases():
    page = 1
    while True:
        url = f"https://api.github.com/repos/{ANDROID_REPO}/releases?per_page=100&page={page}"
        request = Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "espBmsSetting-production"})
        if RELEASE_INDEX_TOKEN:
            request.add_unredirected_header("Authorization", f"Bearer {RELEASE_INDEX_TOKEN}")
        with urlopen(request, timeout=30) as response:
            releases = json.load(response)
        require(isinstance(releases, list), "Invalid public Android Release index")
        yield from releases
        if len(releases) < 100:
            return
        page += 1


def select_android_release(root, current):
    old_versions = []
    for config in APK_CHANNELS.values():
        latest = current / config["path"] / "latest.json"
        if latest.exists():
            old_versions.append(apk_identity(read_json(latest))[1])
    candidates = []
    for release in public_android_releases():
        tag = release.get("tag_name", "")
        if (not isinstance(tag, str) or release.get("draft") or release.get("prerelease") or not release.get("published_at")
                or not re.fullmatch(f"android-v{VERSION}", tag)):
            continue
        uploaded = {asset["name"] for asset in release["assets"] if asset.get("state") == "uploaded"}
        if not ANDROID_ASSETS.keys() <= uploaded:
            continue
        version = version_tuple(tag_version(tag, "android"))
        if len(old_versions) < len(APK_CHANNELS) or version > min(old_versions):
            candidates.append((version, tag))
    for _, tag in sorted(candidates, reverse=True):
        download = download_android(root, tag)
        try:
            _, _, _, channel = validate_apk(current, download, tag)
        except (KeyError, ValueError, TypeError) as error:
            print(f"Skipping {tag}: {error}")
        else:
            return tag, channel
    return None


def source_for_release(kind, tag, target, metadata):
    if kind == "android":
        require(metadata is not None, "No published Web source commit. Publish a web-vX.Y.Z tag first.")
        return metadata["webSource"]
    if metadata:
        require(version_tuple(tag_version(tag, "web")) > version_tuple(tag_version(metadata["webTag"], "web")),
                "Web release tag must advance the published version")
    return target


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def push(commit, ref):
    env = os.environ.copy()
    if PUBLISH_TOKEN:
        # Restrict the authorization header to this Git process and the fixed GitHub origin.
        auth = base64.b64encode(f"x-access-token:{PUBLISH_TOKEN}".encode()).decode()
        env.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.https://github.com/.extraheader",
                   GIT_CONFIG_VALUE_0=f"AUTHORIZATION: basic {auth}")
    subprocess.run(["git", "push", "origin", f"{commit}:{ref}"], env=env, check=True)


def ancestor(older, newer):
    return subprocess.run(["git", "merge-base", "--is-ancestor", older, newer], check=False).returncode == 0


def remote_ref(ref):
    result = git("ls-remote", "--refs", "origin", ref)
    return result.split()[0] if result else None


def export_commit(commit, directory):
    directory.mkdir()
    with tempfile.TemporaryFile() as archive:
        subprocess.run(["git", "-c", "core.autocrlf=false", "archive", "--format=zip", commit], stdout=archive, check=True)
        with zipfile.ZipFile(archive) as files:
            files.extractall(directory)


def read_state(root):
    return read_json(root / "state.json")


def publication(directory):
    path = directory / METADATA
    return read_json(path) if path.exists() else None


def release_request():
    event_name = os.environ["GITHUB_EVENT_NAME"]
    if event_name in ("schedule", "workflow_dispatch"):
        return "android", None, None
    event = read_json(Path(os.environ["GITHUB_EVENT_PATH"]))
    if event_name == "repository_dispatch":
        tag = event["client_payload"]["tag"]
        tag_version(tag, "android")
        return "android", tag, None
    run = event["workflow_run"]
    require(run["head_repository"]["full_name"] == "wintsa123/espBmsSetting", "Web release tag originated in another repository")
    title = run["display_title"]
    require(title.startswith("Publish "), "Invalid Web release tag workflow run")
    tag = title.removeprefix("Publish ")
    tag_version(tag, "web")
    ref = f"refs/tags/{tag}"
    # Fetch exactly the remote tag. The run must still point to the same object/commit.
    git("fetch", "--no-tags", "origin", ref)
    target = git("rev-parse", "FETCH_HEAD^{commit}")
    require(run["head_sha"] in (target, git("rev-parse", "FETCH_HEAD")), "Web tag changed after the trigger")
    return "web", tag, target


def plan(root):
    root.mkdir()
    kind, tag, target = release_request()
    git("fetch", "--no-tags", "origin", "refs/heads/main", UPDATES)
    main = remote_ref("refs/heads/main")
    base = remote_ref(UPDATES)
    require(main and base, "Production source and updates branches are required")
    if target:
        require(ancestor(target, main), "The Web tag must point to a trusted main commit")
    staged = remote_ref(STAGING)
    current_dir = root / "current"
    export_commit(base, current_dir)
    metadata = publication(current_dir)
    scheduled = kind == "android" and tag is None
    android_channel = None
    if staged and staged != base:
        git("fetch", "--no-tags", "origin", STAGING)
    # A firmware-only publication can advance updates after the staged commit was published.
    pending = bool(staged and not ancestor(staged, base))
    if pending:
        require(git("rev-parse", f"{staged}^") == base, "Production staging does not descend from current updates")
        export_commit(staged, root / "candidate")
        staged_metadata = publication(root / "candidate") or {}
        request = staged_metadata.get("request", {})
        if scheduled:
            if request.get("channel") not in APK_CHANNELS:
                print("An earlier release is pending; rerun its production workflow.")
                return
            kind, tag = request["kind"], request["tag"]
            require(kind in ("android", "web"), "Unknown staged release kind")
            tag_version(tag, kind)
        if kind == "android":
            android_channel = request.get("channel")
            require(android_channel in APK_CHANNELS, "Pending Android release has an invalid channel")
        expected_tag = "webTag" if kind == "web" else f"android{android_channel.upper()}Tag"
        expected_channel = "v2" if kind == "web" else android_channel
        expected_request = {"kind": kind, "tag": tag}
        require(request in (expected_request, {**expected_request, "channel": expected_channel}),
                "An earlier release is pending. Rerun its production workflow before publishing another version.")
        source = staged_metadata["webSource"]
        require(not target or target == source, "Pending Web tag does not match its staged source")
    else:
        if scheduled:
            if not metadata:
                print("No Web release source recorded; APK polling will start after the first Web publication.")
                return
            selection = select_android_release(root, current_dir)
            if selection is None:
                print("No newer verified Android release")
                return
            tag, android_channel = selection
        elif kind == "android":
            _, _, _, android_channel = validate_apk(current_dir, download_android(root, tag), tag)
        expected_tag = "webTag" if kind == "web" else f"android{android_channel.upper()}Tag"
        if metadata and metadata.get(expected_tag) == tag:
            require(not target or target == metadata["webSource"], "Published Web tag moved")
            print(f"{tag} is already published on both mirrors")
            return
        source = source_for_release(kind, tag, target, metadata)
        if kind == "web" and not metadata:
            require(target == main, "The first Web release must tag the current main commit")
        if kind == "web" and metadata:
            require(ancestor(metadata["webSource"], source), "Web release source predates the published source")
    require(re.fullmatch(SHA, source) and ancestor(source, main), "Published Web source is outside trusted main")
    export_commit(source, root / "worker")
    state = {"kind": kind, "tag": tag, "base": base, "staged": staged,
             "source": source, "pending": bool(pending)}
    if kind == "android":
        state["channel"] = android_channel
    write_json(root / "state.json", state)
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"deploy=true\nbuild_web={'true' if kind == 'web' and not pending else 'false'}\n")


def esp_source():
    return Path(".release-esp-source").resolve()


def trust_config():
    return read_json(esp_source() / "android-cast/app/src/main/assets/dashboard-update.json")


def v2_web_envelopes(dist):
    paths = {name: dist / WEB_CHANNEL / f"manifest-{name}.json" for name in MIRRORS}
    if not any(path.exists() for path in paths.values()):
        return {}
    require(all(path.is_file() for path in paths.values()), "Existing v2 Web OTA manifest pair is incomplete")
    return {name: read_json(path) for name, path in paths.items()}


def published_web(dist):
    update = read_json(dist / "web-update.json")
    envelopes = v2_web_envelopes(dist)
    sequences = [update["sequence"], *(json.loads(envelope["payload"])["sequence"] for envelope in envelopes.values())]
    require(all(positive_integer(item) for item in sequences), "Invalid previously published Web update sequence")
    return max(sequences)


def build(root):
    state = read_state(root)
    config = trust_config()
    require(positive_integer(config["bundledSequence"]), "Invalid ESP main bundled Web sequence")
    sequence = max(time.time_ns() // 1_000_000, 1 + published_web(root / "current"), 1 + config["bundledSequence"])
    require(positive_integer(sequence), "Web update sequence exceeds the supported range")
    state["sequence"] = sequence
    write_json(root / "state.json", state)
    env = {**os.environ, "WEB_UPDATE_SEQUENCE": str(sequence)}
    for command in (["npm", "ci"], ["npm", "run", "build"]):
        subprocess.run(command, cwd=root / "worker", env=env, check=True)


def sign_web(root, state, dist):
    update = read_json(dist / "web-update.json")
    version, sequence = update["version"], state["sequence"]
    require(sequence == update["sequence"], "Built Web update sequence differs from the signing sequence")
    config = trust_config()
    key_material = os.environ.pop("WEB_SIGNING_KEY", "")
    require(key_material.strip(), "Configure WEB_SIGNING_KEY in the production environment")
    with tempfile.TemporaryDirectory(dir=root) as temporary:
        scratch = Path(temporary)
        key = scratch / "signing.pem"
        with os.fdopen(os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as private:
            private.write(key_material.strip() + "\n")
        public = subprocess.check_output(["openssl", "pkey", "-in", str(key), "-pubout", "-outform", "DER"],
                                         stdin=subprocess.DEVNULL)
        require(base64.b64encode(public).decode() == config["publicKey"],
                "Web signing key does not match the public key trusted by the Android app on ESP main")
        public_pem = scratch / "public.pem"
        with public_pem.open("wb") as pem:
            subprocess.run(["openssl", "pkey", "-pubin", "-inform", "DER"], input=public, stdout=pem, check=True)
        for name, previous in v2_web_envelopes(root / "current").items():
            signature = scratch / "previous.sig"
            signature.write_bytes(base64.b64decode(previous["signature"], validate=True))
            verified = subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(public_pem), "-signature", str(signature)],
                                      input=previous["payload"].encode("utf-8"), capture_output=True, check=False)
            require(verified.returncode == 0, f"Existing {name} v2 OTA manifest uses a different signing key")
            payload = json.loads(previous["payload"])
            require(payload["minAppVersionCode"] == MIN_APP_CODE and sequence > payload["sequence"],
                    f"Existing {name} v2 OTA compatibility or sequence is invalid")
        signed_input = scratch / "dashboard"
        shutil.copytree(dist, signed_input, ignore=shutil.ignore_patterns("apk", "firmware", "web", "instrument-themes"))
        destination = dist / WEB_CHANNEL
        destination.mkdir(parents=True, exist_ok=True)
        for name, base in MIRRORS.items():
            require(config["manifestUrls"][name] == f"{base}/{WEB_CHANNEL}/manifest-{name}.json",
                    "ESP main trusts a different v2 Web OTA mirror")
            output = scratch / name
            subprocess.run([sys.executable, str(esp_source() / "scripts/package-web-update.py"),
                            "--dist", str(signed_input), "--output", str(output), "--base-url", f"{base}/{WEB_CHANNEL}",
                            "--key", str(key), "--version", version, "--sequence", str(sequence),
                            "--min-app-version-code", str(MIN_APP_CODE), "--bundled-sequence", str(config["bundledSequence"])],
                           check=True)
            shutil.copyfile(output / "manifest.json", destination / f"manifest-{name}.json")
            if name == "cf":
                shutil.copytree(output / f"web-{sequence}", destination / f"web-{sequence}")


def download_android(root, tag):
    destination = root / "android" / tag
    if destination.is_dir():
        return destination
    destination.mkdir(parents=True)
    for name, limit in ANDROID_ASSETS.items():
        subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
                        "--proto-redir", "=https", "--max-time", "90", "--retry", "2", "--max-filesize", str(limit),
                        "--output", str(destination / name), f"{ANDROID}/{tag}/{name}"], check=True)
    return destination


def record_candidate(root, candidate, state):
    env = {**os.environ, "GIT_INDEX_FILE": str(root / "publication-index"),
           "GIT_AUTHOR_NAME": "github-actions[bot]", "GIT_COMMITTER_NAME": "github-actions[bot]",
           "GIT_AUTHOR_EMAIL": "41898282+github-actions[bot]@users.noreply.github.com",
           "GIT_COMMITTER_EMAIL": "41898282+github-actions[bot]@users.noreply.github.com"}
    command = ["git", "-c", "core.autocrlf=false", "--git-dir", git("rev-parse", "--absolute-git-dir"), "--work-tree", str(candidate)]
    subprocess.run([*command, "add", "--all", "--force", "--", "."], cwd=candidate, env=env, check=True)
    tree = subprocess.check_output([*command, "write-tree"], env=env, text=True).strip()
    return subprocess.check_output([*command, "commit-tree", tree, "-p", state["base"], "-m", f"Publish {state['tag']}"],
                                   env=env, text=True).strip()


def stage(root):
    state = read_state(root)
    candidate = root / "candidate"
    current = root / "current"
    dist = root / "worker/dist"
    require(remote_ref(UPDATES) == state["base"] and remote_ref(STAGING) == state["staged"],
            "Production refs changed while this job was preparing")
    if state["pending"]:
        commit = state["staged"]
    else:
        kind, tag = state["kind"], state["tag"]
        metadata = publication(current) or {}
        if kind == "web":
            dist.rename(candidate)
            for name in ("apk", "firmware", "web"):
                staged_dir = candidate / name
                if staged_dir.exists():
                    shutil.rmtree(staged_dir)
                shutil.copytree(current / name, staged_dir)
            sign_web(root, state, candidate)
            metadata.update(webTag=tag, webSource=state["source"])
        else:
            shutil.copytree(current, candidate)
            channel = install_apk(candidate, download_android(root, tag), tag)
            require(channel == state.get("channel", "v2"), "APK channel changed after the release was planned")
            metadata[f"android{channel.upper()}Tag"] = tag
        metadata["request"] = {"kind": kind, "tag": tag, "channel": state.get("channel") or "v2"}
        write_json(candidate / METADATA, metadata)
        commit = record_candidate(root, candidate, state)
        push(commit, STAGING)
    export_commit(commit, dist)
    (dist / METADATA).unlink()
    state["commit"] = commit
    write_json(root / "state.json", state)


def publish(root):
    state = read_state(root)
    commit = state["commit"]
    require(remote_ref(UPDATES) == state["base"] and remote_ref(STAGING) == commit,
            "Cloudflare deployed but GitHub refs changed. Restore the expected refs and rerun the same release.")
    push(commit, UPDATES)
    print(f"GitHub updates advanced to Cloudflare publication for {state['tag']}")


if __name__ == "__main__":
    try:
        command = {"plan": plan, "build": build, "stage": stage, "publish": publish}[sys.argv[1]]
        command(Path(os.environ["RUNNER_TEMP"]) / "web-production")
    except (KeyError, OSError, ValueError, TypeError, subprocess.CalledProcessError) as error:
        sys.exit(f"Production release failed: {error}")
