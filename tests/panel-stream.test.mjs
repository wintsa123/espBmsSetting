import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";

const { outputText } = ts.transpileModule(readFileSync(new URL("../src/panel-stream.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
});
const loadStream = compileFunction(outputText, ["exports", "document", "window", "WebSocket"]);

async function sendFrame({ baseline = 80, limit = 1000, highQuality = true } = {}) {
  const qualities = [];
  const frames = [];
  const sizes = { 90: 1100, 85: 1000, 80: 900, 75: 850, 70: 800, 55: 600 };
  const controller = new AbortController();
  const document = { createElement: () => ({
    getContext: () => ({}),
    toBlob(callback, type, quality) {
      const percent = Math.round(quality * 100);
      qualities.push(percent);
      callback(new Blob([new Uint8Array(sizes[percent])], { type }));
    },
  }) };
  class WebSocket {
    static CLOSING = 2;
    readyState = 1;
    constructor() { queueMicrotask(() => this.onopen()); }
    close() { this.readyState = WebSocket.CLOSING; }
    async send(packet) {
      const frame = new DataView(await packet.arrayBuffer());
      frames.push(frame.byteLength - 7);
      const response = new DataView(new ArrayBuffer(5));
      response.setUint8(0, 0x81);
      response.setUint32(1, frame.getUint32(2));
      this.onmessage({ data: response.buffer });
    }
  }
  const exports = {};
  loadStream(exports, document, { setTimeout }, WebSocket);
  const error = await new Promise(resolve => exports.startPanelStream({
    origin: "http://panel.test", signal: controller.signal, landscape: true, interval: 1, highQuality,
    request: async () => ({ protocol_version: 4, jpeg_quality: baseline, max_frame_bytes: limit, orientations: [{ rotation: 1, width: 480, height: 320 }] }),
    draw: () => true,
    onActive: () => { queueMicrotask(() => controller.abort()); resolve(); },
    onEnd: resolve,
  }));
  return { qualities, frames, error: error?.message };
}

test("browser cast prefers JPEG 90 when the advertised frame limit allows it", async () => {
  assert.deepEqual(await sendFrame({ limit: 1100 }), { qualities: [90], frames: [1100], error: undefined });
  assert.deepEqual(await sendFrame({ baseline: 75 }), { qualities: [85], frames: [1000], error: undefined });
});

test("browser cast falls back before sending when JPEG 90 exceeds the limit", async () => {
  assert.deepEqual(await sendFrame(), { qualities: [90, 80], frames: [900], error: undefined });
  assert.deepEqual(await sendFrame({ baseline: 100, limit: 800 }), { qualities: [90, 70], frames: [800], error: undefined });
});

test("browser cast rejects a frame if every encoding exceeds the limit", async () => {
  assert.deepEqual(await sendFrame({ limit: 500 }), { qualities: [90, 80, 70, 55], frames: [], error: "cast-encode" });
});

test("navigation keeps JPEG 80", async () => {
  assert.deepEqual(await sendFrame({ baseline: 100, highQuality: false }), { qualities: [80], frames: [900], error: undefined });
});
