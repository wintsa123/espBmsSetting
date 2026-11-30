export type UpdateSource = "cf" | "github";
export const updateSources: UpdateSource[] = ["cf", "github"];
export const sourceLabel = (source: UpdateSource) => source === "cf" ? "Cloudflare" : "GitHub";
export const updateBases: Record<UpdateSource, string> = {
  cf: (window.BmsNative ? "https://fuckbms.com/" : import.meta.env.VITE_UPDATE_BASE_URL || new URL("./", document.baseURI).href).replace(/\/?$/, "/"),
  github: "https://raw.githubusercontent.com/wintsa123/espBmsSetting/updates/",
};
export const updateUrl = (path: string, source: UpdateSource = "cf") => new URL(path, updateBases[source]).href;

// Legacy catalog paths must stay inside the selected mirror's repository prefix.
export function releaseUrl(value: string, manifestUrl: string): string {
  const url = new URL(value.startsWith("/") && !value.startsWith("//") ? `..${value}` : value, manifestUrl);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("无效的下载地址 / Invalid download URL");
  return url.href;
}
export type AppInfo = { versionName?: string; versionCode?: number; applicationId?: string };
const V2_APPLICATION_ID = "com.fuckingbms.cast.v2";
const APK_PATH = "apk/latest.json";
const APK_V2_PATH = "apk/v2/latest.json";

export type ApkRelease = { versionCode: number; versionName: string; url: string; note?: string };
export function parseApkRelease(value: unknown, manifestUrl: string, v2 = false): ApkRelease {
  if (!value || typeof value !== "object") throw new Error("无效的 App 更新清单 / Invalid App manifest");
  const item = value as Record<string, unknown>;
  if (!Number.isSafeInteger(item.versionCode) || (item.versionCode as number) <= 0 || typeof item.versionName !== "string" || !item.versionName || typeof item.url !== "string" || !item.url) throw new Error("无效的 App 更新清单 / Invalid App manifest");
  const v2Filename = `two-wheel-control-${item.versionCode}.apk`;
  if (v2 && ((item.versionCode as number) < 17 || item.url !== `/apk/v2/${v2Filename}`)) {
    throw new Error("Invalid v2 App manifest");
  }
  const url = v2 ? new URL(v2Filename, manifestUrl).href : releaseUrl(item.url, manifestUrl);
  return { versionCode: item.versionCode as number, versionName: item.versionName, url, note: typeof item.note === "string" ? item.note : undefined };
}

export async function fetchApkRelease(source: UpdateSource, embedded: boolean, applicationId?: string): Promise<ApkRelease> {
  const options = { cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) } as const;
  let path = !embedded || applicationId === V2_APPLICATION_ID ? APK_V2_PATH : APK_PATH;
  let manifestUrl = updateUrl(path, source);
  let response = await fetch(manifestUrl, options);
  if (!embedded && path === APK_V2_PATH && response.status === 404) {
    path = APK_PATH;
    manifestUrl = updateUrl(path, source);
    response = await fetch(manifestUrl, options);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseApkRelease(await response.json(), manifestUrl, path === APK_V2_PATH);
}
