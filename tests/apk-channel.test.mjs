import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/update-source.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replace("import.meta.env", "{}"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
});
const load = compileFunction(outputText, ["exports", "fetch", "window", "document"]);
const install = { versionCode: 17, versionName: "0.4.13", url: "/apk/v2/two-wheel-control-17.apk" };
const legacy = { versionCode: 16, versionName: "0.4.12", url: "/apk/two-wheel-control-16.apk" };
const v2 = "com.fuckingbms.cast.v2";
const repo = "https://raw.githubusercontent.com/wintsa123/espBmsSetting/updates/";

function fixture(embedded, available = true) {
  const calls = [];
  const exports = {};
  load(exports, async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Accept, "application/json");
    if (url.endsWith("/apk/v2/latest.json")) return available ? Response.json(install) : new Response(null, { status: 404 });
    assert.ok(url.endsWith("/apk/latest.json"));
    return Response.json(legacy);
  }, embedded ? { BmsNative: {} } : {}, { baseURI: "https://fuckbms.com/" });
  return { ...exports, calls };
}

test("both embedded signing channels read their own manifests", async () => {
  for (const id of [undefined, "com.fuckingbms.cast", "com.fuckingbms.cast.v2.debug", v2]) {
    const { calls, fetchApkRelease } = fixture(true);
    const channel = id === v2 ? "v2/" : "";
    const expected = id === v2 ? install : legacy;
    const release = await fetchApkRelease("cf", true, id);
    assert.deepEqual(calls, [`https://fuckbms.com/apk/${channel}latest.json`]);
    assert.equal(release.url, `https://fuckbms.com${expected.url}`);
  }
});

test("public browsers read v2 on GitHub and fall back to legacy only on a 404", async () => {
  const published = fixture(false);
  assert.equal((await published.fetchApkRelease("github", false)).url, `${repo}apk/v2/two-wheel-control-17.apk`);
  assert.deepEqual(published.calls, [`${repo}apk/v2/latest.json`]);
  const first = fixture(false, false);
  assert.equal((await first.fetchApkRelease("github", false)).url, `${repo}apk/two-wheel-control-16.apk`);
  assert.deepEqual(first.calls, [`${repo}apk/v2/latest.json`, `${repo}apk/latest.json`]);
  const app = fixture(true, false);
  await assert.rejects(app.fetchApkRelease("github", true, v2), /404/);
  assert.deepEqual(app.calls, [`${repo}apk/v2/latest.json`]);
});

test("v2 manifest points to its canonical relative file and rejects other channels", () => {
  const { parseApkRelease } = fixture(false);
  const url = `${repo}apk/v2/latest.json`;
  assert.throws(() => parseApkRelease({ ...install, url: legacy.url }, url, true), /Invalid v2/);
  assert.throws(() => parseApkRelease({ ...install, url: "https://other.example/app.apk" }, url, true), /Invalid v2/);
  assert.equal(parseApkRelease(install, url, true).url, `${repo}apk/v2/two-wheel-control-17.apk`);
});
