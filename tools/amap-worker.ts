type Env = { ASSETS: { fetch: typeof fetch }; AMAP_JS_KEY?: string; AMAP_SECURITY_JS_CODE?: string; TIANDITU_PROXY_TK?: string };

const prefix = "/_AMapService";
const tilePrefix = "/_NavigationTiles/";
const paths = new Set(["/v3/assistant/inputtips", "/v3/geocode/geo", "/v4/direction/bicycling", "/v3/log/init"]);
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

async function navigationTile(url: URL, key: string | undefined): Promise<Response> {
  const coords = /^(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/.exec(url.pathname.slice(tilePrefix.length));
  if (!coords || url.search) return new Response(null, { status: 404, headers });
  const [zoom, x, y] = coords.slice(1).map(Number);
  if (zoom < 1 || zoom > 18 || x >= 2 ** zoom || y >= 2 ** zoom) {
    return new Response(null, { status: 404, headers });
  }
  if (!key) return new Response(null, { status: 503, headers });

  const target = new URL("/DataServer", `https://t${(x + y) % 8}.tianditu.gov.cn`);
  target.search = new URLSearchParams({ T: "vec_w", x: String(x), y: String(y), l: String(zoom), tk: key }).toString();
  try {
    const upstream = await fetch(target, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { "User-Agent": "BMSNavigation/1.0" },
    });
    if (upstream.ok && /^image\/png(?:\s*;|$)/i.test(upstream.headers.get("Content-Type") ?? "")) {
      return new Response(upstream.body, { headers: { ...headers, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
    }
    await upstream.body?.cancel();
  } catch {
    // 错误响应不转发上游地址或凭据。
  }
  return new Response(null, { status: 502, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // Native updates verify the exact signed URL and reject redirects.
    if (/^\/web\/(?:v2\/)?web-\d+\/index\.html$/.test(url.pathname)) {
      url.pathname = url.pathname.slice(0, -"index.html".length);
      const asset = await env.ASSETS.fetch(new Request(url, request));
      const response = new Response(asset.body, asset);
      response.headers.append("Cache-Control", "no-transform");
      return response;
    }
    if (url.pathname.startsWith(tilePrefix)) {
      if (request.method !== "GET") return new Response(null, { status: 405, headers });
      return navigationTile(url, env.TIANDITU_PROXY_TK);
    }
    if (!url.pathname.startsWith(`${prefix}/`)) return env.ASSETS.fetch(request);
    const path = url.pathname.slice(prefix.length);
    if (request.method !== "GET") return new Response(null, { status: 405 });
    if (!env.AMAP_JS_KEY || !env.AMAP_SECURITY_JS_CODE) return new Response(null, { status: 503, headers });
    if (path === "/config") return Response.json({ key: env.AMAP_JS_KEY }, { headers });
    if (!paths.has(path)) return new Response(null, { status: 404 });

    const { searchParams } = url;
    const callback = searchParams.get("callback");
    const keys = searchParams.getAll("key");
    if (url.search.length > 2048 || !keys.length || keys.some(key => key !== env.AMAP_JS_KEY) ||
      (callback !== null && !/^[$A-Z_a-z][\w$]{0,99}$/.test(callback))) return new Response(null, { status: 400 });
    searchParams.delete("jscode");
    searchParams.set("jscode", env.AMAP_SECURITY_JS_CODE);
    const target = new URL(path, "https://restapi.amap.com");
    target.search = searchParams.toString();
    try {
      const response = await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(10000), headers: { Referer: `${url.origin}/` } });
      if (!response.ok) return new Response(null, { status: 502, headers });
      return new Response(response.body, { headers: { ...headers, "Content-Type": callback ? "text/javascript; charset=utf-8" : "application/json; charset=utf-8" } });
    } catch {
      return new Response(null, { status: 502, headers });
    }
  },
};
