import { useEffect, useRef, useState } from "react";
import { startPanelStream, streamError, type DeviceRequest } from "./panel-stream";
import { fetchApkRelease } from "./update-source";

type CastSettings = { resolution: "auto" | "native" | "reduced"; fps: number; bitrateKbps: number };
type CastCapabilities = {
  maxFps: number;
  maxFrameBytes: number;
  maxBitrateKbps: number;
  orientations: { width: number; height: number; reducedWidth?: number; reducedHeight?: number }[];
};
const CAST_SETTINGS_KEY = "bms-cast-settings-v1";
const DEFAULT_CAST_SETTINGS: CastSettings = { resolution: "auto", fps: 0, bitrateKbps: 0 };
const CAST_CAPABILITIES_EVENT = "bms-cast-capabilities";

function loadCastSettings(): CastSettings {
  try {
    const data = JSON.parse(localStorage.getItem(CAST_SETTINGS_KEY) || "null");
    if (data) return {
      resolution: data.resolution === "native" || data.resolution === "reduced" ? data.resolution : "auto",
      fps: Number.isInteger(data.fps) && data.fps > 0 ? data.fps : 0,
      bitrateKbps: Number.isInteger(data.bitrateKbps) && data.bitrateKbps > 0 ? data.bitrateKbps : 0,
    };
  } catch { /* Storage can be unavailable in some WebViews. */ }
  return DEFAULT_CAST_SETTINGS;
}

function availableLevels(levels: number[], max: number, saved: number) {
  const effective = Math.min(max, saved);
  return Array.from(new Set([...levels.filter(level => level <= max), effective, max]))
    .filter(level => level > 0).sort((a, b) => a - b);
}

export default function WebCast({ zh, origin, request, appLink, applicationId }: {
  zh: boolean; origin: string; request: DeviceRequest; appLink: string; applicationId?: string;
}) {
  const [state, setState] = useState<"idle" | "starting" | "active">("idle");
  const [message, setMessage] = useState("");
  const [findingApk, setFindingApk] = useState(false);
  const [settings, setSettings] = useState(loadCastSettings);
  const [capabilities, setCapabilities] = useState<CastCapabilities | null>(null);
  const [capabilityState, setCapabilityState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [capabilityRequest, refreshCapabilities] = useState(0);
  const session = useRef<AbortController | undefined>(undefined);
  const preview = useRef<HTMLVideoElement>(null);
  const native = window.BmsNative;
  const nativeCast = !!(native?.startCast && native.stopCast && native.getCastState);
  const supported = nativeCast || typeof navigator.mediaDevices?.getDisplayMedia === "function";
  const downloadApk = async () => {
    setFindingApk(true);
    setMessage("");
    try {
      const release = await fetchApkRelease("cf", !!native, applicationId);
      window.location.assign(release.url);
    } catch {
      setMessage(zh ? "无法读取 Android 下载地址，请重试。" : "Could not find the Android installer. Retry.");
    } finally {
      setFindingApk(false);
    }
  };
  const configurable = nativeCast && !!(native?.getCastCapabilities && native.startCastConfigured);
  const resizeSupported = !!capabilities?.orientations.length && capabilities.orientations.every(item => item.reducedWidth && item.reducedHeight);
  const resolution = capabilities && settings.resolution === "reduced" && !resizeSupported ? "auto" : settings.resolution;
  const maxFps = capabilities?.maxFps || 0;
  const fps = Math.min(settings.fps, maxFps);
  const maxBitrateKbps = capabilities ? Math.min(capabilities.maxBitrateKbps,
    Math.floor(capabilities.maxFrameBytes * (fps || maxFps) * 8 / 1000)) : 0;
  const bitrate = Math.min(settings.bitrateKbps, maxBitrateKbps);
  const fpsLevels = availableLevels([10, 15, 20, 24, 25, 30, 35], maxFps, settings.fps);
  const bitrateLevels = availableLevels([250, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000], maxBitrateKbps, settings.bitrateKbps);
  const nativeSizes = capabilities?.orientations.map(size => `${size.width}×${size.height}`).join(" / ");
  const reducedSizes = resizeSupported ? capabilities?.orientations.map(size => `${size.reducedWidth}×${size.reducedHeight}`).join(" / ") : undefined;
  function updateSettings(change: Partial<CastSettings>) {
    const next = { ...settings, ...change };
    setSettings(next);
    try { localStorage.setItem(CAST_SETTINGS_KEY, JSON.stringify(next)); } catch { /* Optional persistence. */ }
  }

  useEffect(() => {
    if (!configurable) return;
    const id = `${Date.now()}-${Math.random()}`;
    setCapabilities(null);
    setCapabilityState("loading");
    const timer = window.setTimeout(() => setCapabilityState("unavailable"), 9_000);
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; info: CastCapabilities | null }>).detail;
      if (detail?.id !== id) return;
      window.clearTimeout(timer);
      setCapabilities(detail.info);
      setCapabilityState(detail.info ? "ready" : "unavailable");
    };
    window.addEventListener(CAST_CAPABILITIES_EVENT, receive);
    try { native!.getCastCapabilities!(origin, id); }
    catch { window.clearTimeout(timer); setCapabilityState("unavailable"); }
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(CAST_CAPABILITIES_EVENT, receive);
    };
  }, [native, configurable, origin, capabilityRequest]);
  useEffect(() => {
    if (!nativeCast) return () => session.current?.abort();
    const update = () => {
      try {
        const value = JSON.parse(native!.getCastState!());
        const next = value.state === "streaming" ? "active" : ["starting", "connecting", "retrying"].includes(value.state) ? "starting" : "idle";
        setState(next);
        setMessage(value.detail || (value.state === "failed" ? (zh ? "投屏失败，请检查面板连接后重试。" : "Casting failed. Check the panel connection and retry.") : ""));
        if (next !== "starting") session.current = undefined;
      } catch { setState("idle"); setMessage(zh ? "无法读取投屏状态，请重试。" : "Cannot read casting status. Retry."); }
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => { window.clearInterval(timer); if (session.current) native!.stopCast!(); };
  }, [native, nativeCast, zh]);

  function stop(text = "") {
    if (nativeCast) native!.stopCast!();
    session.current?.abort();
    session.current = undefined;
    setState("idle");
    setMessage(text);
  }

  async function start() {
    if (!supported || session.current) return;
    const controller = new AbortController();
    session.current = controller;
    setState("starting");
    setMessage("");
    if (nativeCast) {
      try {
        if (configurable) native!.startCastConfigured!(origin, JSON.stringify(settings));
        else native!.startCast!(origin);
      }
      catch (error) { stop(error instanceof Error ? error.message : String(error)); }
      return;
    }
    try {
      const media = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 10, max: 20 } }, audio: false });
      const release = () => {
        for (const track of media.getTracks()) track.stop();
        if (preview.current?.srcObject === media) preview.current.srcObject = null;
      };
      if (controller.signal.aborted) { release(); return; }
      controller.signal.addEventListener("abort", release, { once: true });
      const video = preview.current!;
      const track = media.getVideoTracks()[0];
      if (!track) throw new Error("No video track");
      track.addEventListener("ended", () => stop(zh ? "屏幕共享已结束。" : "Screen sharing ended."), { once: true, signal: controller.signal });
      video.srcObject = media;
      await video.play();
      if (controller.signal.aborted) return;
      startPanelStream({ origin, request, signal: controller.signal, interval: 80, highQuality: true, landscape: video.videoWidth >= video.videoHeight,
        draw(context) {
          const { width, height } = context.canvas;
          if (video.readyState < 2 || !video.videoWidth) return false;
          const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
          const w = video.videoWidth * scale, h = video.videoHeight * scale;
          context.fillStyle = "#000";
          context.fillRect(0, 0, width, height);
          context.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
          return true;
        },
        onActive: () => setState("active"),
        onEnd: error => stop(error ? streamError(error, zh) : (zh ? "面板已结束投屏。" : "The panel ended casting.")),
      });
    } catch {
      if (!controller.signal.aborted) stop(zh ? "屏幕共享已取消或无法开启。" : "Screen sharing was cancelled or could not start.");
    }
  }

  return <section className="card stack web-feature">
    <p className="card-sub">{nativeCast ? (zh ? "连接面板热点后，开始投屏并授予屏幕录制权限，再切换到需要共享的应用。" : "Join the panel hotspot, allow screen capture, then switch to the app you want to share.") : (zh ? "连接面板热点后，选择要共享的屏幕、窗口或浏览器标签页。" : "Join the panel hotspot and choose a screen, window, or browser tab to share.")}</p>
    {!supported && <p className="empty" role="status">{zh ? "当前浏览器没有屏幕共享功能。可使用桌面版 Chrome 或 Edge 的 HTTPS 页面，或打开 Android App 投屏。" : "Screen sharing is unavailable here. Use desktop Chrome or Edge over HTTPS, or cast with the Android app."}</p>}
    {configurable && capabilities && <div className="stack">
      <label className="field"><span>{zh ? "分辨率" : "Resolution"}</span>
        <select value={resolution} onChange={event => updateSettings({ resolution: event.target.value as CastSettings["resolution"] })}
          disabled={state !== "idle"} aria-describedby="cast-resolution-help">
          <option value="auto">{zh ? "自动" : "Auto"}</option>
          <option value="native">{zh ? "原生" : "Native"} · {nativeSizes}</option>
          {reducedSizes && <option value="reduced">{zh ? "流畅" : "Smooth"} · {reducedSizes}</option>}
        </select>
      </label>
      <p className="card-sub" id="cast-resolution-help">{zh ? "自动优先使用面板支持的流畅分辨率。" : "Auto prefers the panel’s smooth resolution when available."}</p>
      <label className="field"><span>{zh ? "帧率" : "Frame rate"}</span>
        <select value={fps} onChange={event => updateSettings({ fps: Number(event.target.value) })}
          disabled={state !== "idle"} aria-describedby="cast-fps-help">
          <option value={0}>{zh ? `自动（最高 ${maxFps} FPS）` : `Auto (up to ${maxFps} FPS)`}</option>
          {fpsLevels.map(rate => <option key={rate} value={rate}>{rate} FPS</option>)}
        </select>
      </label>
      <p className="card-sub" id="cast-fps-help">{zh ? "这是采样目标。实际帧率取决于热点、原生分辨率和面板处理速度。" : "This is the capture target. Actual frame rate depends on Wi-Fi, resolution, and panel speed."}</p>
      <label className="field"><span>{zh ? "码率" : "Bitrate"}</span>
        <select value={bitrate} onChange={event => updateSettings({ bitrateKbps: Number(event.target.value) })}
          disabled={state !== "idle"} aria-describedby="cast-bitrate-help">
          <option value={0}>{zh ? "自动画质" : "Auto quality"}</option>
          {bitrateLevels.map(rate => <option key={rate} value={rate}>{rate / 1000} Mbit/s</option>)}
        </select>
      </label>
      <p className="card-sub" id="cast-bitrate-help">{zh ? "自动优先保证流畅。手动码率通过调整 JPEG 画质接近平均目标，实际码率随画面变化。" : "Auto favors smooth motion. JPEG quality adapts toward the manual average target, and actual bitrate varies with the picture."}</p>
    </div>}
    {configurable && !capabilities && <>
      <p className="card-sub" role="status">{capabilityState === "loading" ? (zh ? "正在读取面板支持的投屏选项…" : "Checking the panel’s casting options…")
        : (zh ? "连接面板热点后可选择分辨率、帧率和码率。" : "Join the panel hotspot to choose resolution, frame rate, and bitrate.")}</p>
      {capabilityState === "unavailable" && state === "idle" && <button type="button" className="btn tonal"
        onClick={() => refreshCapabilities(value => value + 1)}>{zh ? "重新读取投屏选项" : "Retry casting options"}</button>}
    </>}
    <video ref={preview} muted playsInline hidden={nativeCast || state !== "active"} />
    {state === "idle" ? <button type="button" className="btn" onClick={() => void start()} disabled={!supported}>{nativeCast ? (zh ? "开始投屏" : "Start casting") : (zh ? "开始网页投屏" : "Start browser casting")}</button>
      : <button type="button" className="btn tonal" onClick={() => stop()}>{zh ? "结束投屏" : "Stop casting"}</button>}
    <p className="card-sub" role="status" hidden={state === "idle" && !message}>{state === "starting" ? (zh ? "等待屏幕授权和面板连接…" : "Waiting for screen permission and the panel…") : state === "active" ? (zh ? "正在向面板投屏" : "Casting to the panel") : message}</p>
    {!native && state === "idle" && <a className="btn tonal web-feature-app" href={appLink}>{zh ? "打开 Android 投屏" : "Open Android casting"}</a>}
    {!supported && <button type="button" className="btn tonal web-feature-app" disabled={findingApk} onClick={() => void downloadApk()}>{zh ? "下载 Android App" : "Download the Android app"}</button>}
  </section>;
}
