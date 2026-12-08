import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { DeviceRequestOptions } from "./hotspot-control";
import "./PanelScreenCard.css";

type Props = {
  language: "zh" | "en";
  origin: string;
  request: (path: string, options: DeviceRequestOptions, origin: string) => Promise<unknown>;
  fetchFrame: (origin: string, signal: AbortSignal) => Promise<Blob>;
};

export default function PanelScreenCard({ language, origin, request, fetchFrame }: Props) {
  const zh = language === "zh";
  const [visible, setVisible] = useState(false);
  const [frameUrl, setFrameUrl] = useState("");
  const [message, setMessage] = useState("");
  const lastTouchSent = useRef(0);
  const touchQueue = useRef(Promise.resolve());
  const fetchFrameRef = useRef(fetchFrame);
  fetchFrameRef.current = fetchFrame;

  useEffect(() => {
    if (!visible) return;
    let stopped = false;
    let timer = 0;
    let currentUrl = "";
    let nextPollMs = 200;
    const controller = new AbortController();

    const readFrame = async () => {
      try {
        const blob = await fetchFrameRef.current(origin, controller.signal);
        if (stopped) return;
        if (currentUrl) URL.revokeObjectURL(currentUrl);
        currentUrl = URL.createObjectURL(blob);
        setFrameUrl(currentUrl);
        setMessage("");
        nextPollMs = 200;
      } catch (error) {
        if (stopped || controller.signal.aborted) return;
        setMessage(error instanceof Error ? error.message : (zh ? "读取设备画面失败" : "Could not read panel screen"));
        nextPollMs = 1000;
      }
      if (!stopped) timer = window.setTimeout(() => void readFrame(), nextPollMs);
    };

    setFrameUrl("");
    setMessage(zh ? "正在连接设备画面…" : "Connecting to panel screen…");
    void readFrame();
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
      if (currentUrl) URL.revokeObjectURL(currentUrl);
    };
  }, [visible, origin, zh]);

  const sendTouch = (event: PointerEvent<HTMLImageElement>, pressed: boolean, cancel = false) => {
    const now = performance.now();
    if (pressed && now - lastTouchSent.current < 35) return;
    lastTouchSent.current = now;
    const bounds = event.currentTarget.getBoundingClientRect();
    const width = event.currentTarget.naturalWidth;
    const height = event.currentTarget.naturalHeight;
    if (!bounds.width || !bounds.height || !width || !height) return;
    const scale = Math.min(bounds.width / width, bounds.height / height);
    const displayedWidth = width * scale;
    const displayedHeight = height * scale;
    const left = bounds.left + (bounds.width - displayedWidth) / 2;
    const top = bounds.top + (bounds.height - displayedHeight) / 2;
    const x = Math.round(Math.max(0, Math.min(width - 1, (event.clientX - left) / scale)));
    const y = Math.round(Math.max(0, Math.min(height - 1, (event.clientY - top) / scale)));
    const pending = touchQueue.current.catch(() => undefined).then(() => request("/api/screen/touch", {
      method: "POST",
      body: JSON.stringify({ x, y, pressed: pressed && !cancel }),
      retryLocalAddress: false,
    }, origin));
    touchQueue.current = pending.then(() => undefined, error => {
      setMessage(error instanceof Error ? error.message : (zh ? "触控控制失败" : "Panel touch failed"));
    });
  };

  const toggle = () => {
    setVisible(value => !value);
    if (visible) {
      setFrameUrl("");
      setMessage("");
    }
  };

  return <article className={`card panel-screen-card${visible ? " expanded" : ""}`}>
    <div className="panel-screen-heading">
      <div><h2>{zh ? "设备屏幕" : "Panel screen"}</h2><p>{zh ? "实时查看并触控控制" : "View and control the panel"}</p></div>
      <button className="panel-screen-toggle quiet" type="button" aria-label={visible ? (zh ? "隐藏屏幕画面" : "Hide panel screen") : (zh ? "显示屏幕画面" : "Show panel screen")} aria-expanded={visible} onClick={toggle}>
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {visible ? <><path d="M3 3l18 18" /><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A11 11 0 0 1 12 5c5 0 9 5 9 7a9.7 9.7 0 0 1-2.1 3.1M6.2 6.2C3.9 7.7 3 10 3 12c0 2 4 7 9 7 1.3 0 2.5-.4 3.6-1" /></> : <><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></>}
        </svg>
      </button>
    </div>
    {visible && <div className="panel-screen-view" aria-live="polite">
      {frameUrl ? <img src={frameUrl} alt={zh ? "ESP32 实时屏幕画面" : "Live ESP32 panel screen"} draggable={false}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); sendTouch(event, true); }}
        onPointerMove={event => { if (event.buttons === 1) sendTouch(event, true); }}
        onPointerUp={event => sendTouch(event, false)}
        onPointerCancel={event => sendTouch(event, false, true)} /> : <div className="panel-screen-placeholder">{message}</div>}
      {message && frameUrl && <span className="panel-screen-status" role="status">{message}</span>}
    </div>}
  </article>;
}
