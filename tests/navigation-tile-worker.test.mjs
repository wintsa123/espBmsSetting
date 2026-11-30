import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";

const { outputText } = ts.transpileModule(readFileSync(new URL("../tools/amap-worker.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
});
const loadWorker = compileFunction(outputText, ["exports", "fetch"]);
const png = Uint8Array.from([137, 80, 78, 71]);
const tile = "/_NavigationTiles/16/53955/24846.png";
const request = (path, init) => new Request(`https://example.test${path}`, init);

function fixture({ secret = "server-only", upstream } = {}) {
  const requests = [];
  const exports = {};
  const env = { ASSETS: { fetch: async () => new Response("asset") }, TIANDITU_PROXY_TK: secret };
  loadWorker(exports, async (url, init) => {
    requests.push({ url, init });
    return upstream ?? new Response(png, { headers: { "Content-Type": "image/png", "X-Upstream": secret } });
  });
  return { requests, send: (path, init) => exports.default.fetch(request(path, init), env) };
}

test("navigation tile proxies fixed coordinates while holding the provider key server-side", async () => {
  const { requests, send } = fixture();
  const result = await send(tile, { headers: { "User-Agent": "Mozilla/5.0" } });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("Content-Type"), "image/png");
  assert.equal(result.headers.get("Cache-Control"), "public, max-age=86400");
  assert.equal(result.headers.get("X-Upstream"), null);
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), png);
  const [{ url, init }] = requests;
  assert.equal(url.origin, "https://t1.tianditu.gov.cn");
  assert.equal(url.pathname, "/DataServer");
  assert.deepEqual(Object.fromEntries(url.searchParams), { T: "vec_w", x: "53955", y: "24846", l: "16", tk: "server-only" });
  assert.equal(init.redirect, "manual");
  assert.equal(new Headers(init.headers).get("User-Agent"), "BMSNavigation/1.0");
});

test("invalid tile requests and missing configuration never reach the provider", async () => {
  const { requests, send } = fixture({ secret: "" });
  assert.equal((await send(tile)).status, 503);
  assert.equal((await send(tile, { method: "POST" })).status, 405);
  for (const path of [`${tile}?tk=client`, "/_NavigationTiles/16/65536/1.png", "/_NavigationTiles/19/1/1.png", "/_NavigationTiles/16/-1/1.png", "/_NavigationTiles/16/1/1.json"]) {
    assert.equal((await send(path)).status, 404, path);
  }
  assert.equal(await (await send("/")).text(), "asset");
  assert.equal(requests.length, 0);
});

test("proxy does not expose redirects or provider error bodies", async () => {
  for (const upstream of [new Response("server-only", {status: 302, headers: { Location: "https://example.test/?server-only" }}),
    new Response("server-only", { headers: { "Content-Type": "application/json" } })]) {
    const { send } = fixture({ upstream });
    const response = await send(tile);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("Location"), null);
    assert.equal(await response.text(), "");
  }
});


test("legacy and v2 signed OTA indexes bypass the asset server's HTML redirects", async () => {
  const exports = {};
  const paths = [];
  loadWorker(exports, async () => { throw new Error("unexpected upstream request"); });
  const env = { ASSETS: { fetch: async request => {
    const { pathname } = new URL(request.url);
    paths.push(pathname);
    return pathname.endsWith("/") ? new Response("signed bytes") : Response.redirect("https://example.test/", 308);
  } } };
  for (const base of ["/web/web-19/", "/web/v2/web-19/"]) {
    const response = await exports.default.fetch(request(`${base}index.html`), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-transform");
    assert.equal(await response.text(), "signed bytes");
  }
  assert.deepEqual(paths, ["/web/web-19/", "/web/v2/web-19/"]);
});
