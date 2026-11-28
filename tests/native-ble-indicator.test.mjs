import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const source = new URL("../src/App.tsx", import.meta.url);
const { outputText } = ts.transpileModule(
  readFileSync(source, "utf8").replace("import.meta.env.MODE", '"test"'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } },
);
const loadApp = compileFunction(outputText, ["require", "exports", "window", "document"]);
function HomeDashboard() { return null; }
function DeviceControls() { return null; }
function Stub() { return null; }

function findNode(node, match) {
  if (Array.isArray(node)) return node.map(child => findNode(child, match)).find(Boolean);
  if (!node?.props) return undefined;
  return match(node) ? node : findNode(node.props.children, match);
}

function mountDashboard({ native = true, bleConnected = false } = {}) {
  const calls = [];
  const slots = [];
  const effects = [];
  const intervals = new Map();
  const document = Object.assign(new EventTarget(), { hidden: false, documentElement: {} });
  let cursor = 0;
  const hooks = {
    useEffect(effect) { effects.push(effect); },
    useMemo(callback) { return callback(); },
    useRef(initial) { return hooks.useState({ current: initial })[0]; },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
  };
  const window = Object.assign(new EventTarget(), {
    location: { pathname: "/", search: "", hash: "" },
    setInterval(callback, delay) {
      intervals.set(callback, delay);
      return callback;
    },
    clearInterval(callback) { intervals.delete(callback); },
    setTimeout,
    clearTimeout,
    BmsNative: native ? {
      bleConnected: () => bleConnected,
      request(id, method, path, body, host) {
        calls.push({ method, path, host });
        const payload = path === "/api/settings/manifest" ? { protocol_version: 1, sections: [] } : {};
        queueMicrotask(() => window.__bmsNativeReply(id, JSON.stringify({ ok: true, body: payload })));
      },
    } : undefined,
  });
  const modules = {
    react: hooks,
    "react/jsx-runtime": jsxRuntime,
    "./DeviceControls": { DeviceControls },
    "./HomeDashboard": HomeDashboard,
    "./DashboardTheme": { ThemeButton: Stub },
    "./UpdateCards": { __esModule: true, default: Stub, UpdateCard: Stub },
    "./vendor/dashboard-parts": { socBar: () => "" },
    "./ride-data": { useRideData: () => ({}) },
  };
  const exports = {};
  loadApp(id => modules[id] ?? Stub, exports, window, document);
  function render() {
    cursor = 0;
    effects.length = 0;
    return exports.default();
  }
  render();
  const cleanups = effects.map(effect => effect()).filter(Boolean);
  return {
    calls,
    render,
    setBleConnected(value) { bleConnected = value; },
    setVisible(visible) {
      document.hidden = !visible;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    poll() {
      for (const [callback, delay] of intervals) if (delay === 1000) callback();
    },
    unmount() { cleanups.forEach(cleanup => cleanup()); },
  };
}

function assertIndicator(tree, link, connected) {
  const dashboard = findNode(tree, node => node.type === HomeDashboard);
  const vehicle = dashboard.props.cards.find(card => card.id === "vehicle").content;
  const indicator = findNode(vehicle, node => node.props.children?.[2] === link);
  assert.equal(indicator.props.className, connected ? "chip accent" : "chip");
  assert.equal(indicator.props.title, `手机与 ESP32 · ${link} · ${connected ? "已连接" : "已断开"}`);
  assert.equal(indicator.props["aria-label"], indicator.props.title);
}

const bluetooth = "蓝牙";

test("an existing native GATT session lights Bluetooth while API controls still require a verified transport", async () => {
  const dashboard = mountDashboard({ bleConnected: true });
  const panel = dashboard.render();
  assertIndicator(panel, bluetooth, true);
  assertIndicator(panel, "Wi-Fi", false);
  const controls = findNode(panel, node => node.type === DeviceControls).props;
  assert.equal(controls.connected, false);
  assert.equal(controls.http, true);
  assert.deepEqual(dashboard.calls, []);

  const topbar = findNode(panel, node => node.props.id === "topbar");
  findNode(topbar, node => node.type === "button").props.onClick();
  await setImmediate();
  assert.deepEqual(dashboard.calls.find(call => call.path === "/api/status"), {
    method: "GET", path: "/api/status", host: "http://192.168.4.1",
  });
  assertIndicator(dashboard.render(), "Wi-Fi", true);
  dashboard.unmount();
});

test("native Bluetooth reflects delayed connection, disconnect, and automatic reconnect", () => {
  const dashboard = mountDashboard();
  for (const connected of [false, true, false, true]) {
    dashboard.setBleConnected(connected);
    dashboard.poll();
    assertIndicator(dashboard.render(), bluetooth, connected);
  }
  assert.deepEqual(dashboard.calls, []);
  dashboard.unmount();
});

test("returning to the foreground updates Bluetooth and unmount removes both subscriptions", () => {
  const dashboard = mountDashboard();
  dashboard.setVisible(false);
  dashboard.setBleConnected(true);
  dashboard.poll();
  assertIndicator(dashboard.render(), bluetooth, false);
  dashboard.setVisible(true);
  assertIndicator(dashboard.render(), bluetooth, true);

  dashboard.unmount();
  dashboard.setBleConnected(false);
  dashboard.setVisible(true);
  dashboard.poll();
  assertIndicator(dashboard.render(), bluetooth, true);
});

test("a browser without a native bridge still renders disconnected indicators", () => {
  const dashboard = mountDashboard({ native: false });
  assertIndicator(dashboard.render(), bluetooth, false);
  assertIndicator(dashboard.render(), "Wi-Fi", false);
  dashboard.unmount();
});
