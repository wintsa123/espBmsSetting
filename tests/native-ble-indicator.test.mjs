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
const loadApp = compileFunction(outputText, ["require", "exports", "window", "document", "Date"]);
function HomeDashboard() { return null; }
function DeviceControls() { return null; }
function WebCast() { return null; }
function Stub() { return null; }

function findNode(node, match) {
  if (Array.isArray(node)) return node.map(child => findNode(child, match)).find(Boolean);
  if (!node?.props) return undefined;
  return match(node) ? node : findNode(node.props.children, match);
}

function mountDashboard({ native = true, bleConnected = false, storage = new Map(), pathname = "/", search = "", systemSettings = false, requestError } = {}) {
  const calls = [];
  const settingsOpened = [];
  let connectBleCalls = 0;
  let now = Date.now();
  const Clock = class extends Date { static now() { return now; } };
  const slots = [];
  const effects = [];
  const intervals = new Map();
  const document = Object.assign(new EventTarget(), { hidden: false, documentElement: {} });
  let cursor = 0;
  const hooks = {
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (previous && deps && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: effect() };
      });
    },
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
    location: { pathname, search, hash: "" },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    setInterval(callback, delay) {
      intervals.set(callback, delay);
      return callback;
    },
    clearInterval(callback) { intervals.delete(callback); },
    setTimeout,
    clearTimeout,
    BmsNative: native ? {
      bleConnected: () => bleConnected,
      connectBle: () => { connectBleCalls++; },
      openConnectionSettings: systemSettings ? kind => settingsOpened.push(kind) : undefined,
      request(id, method, path, body, host) {
        const call = { method, path, host };
        calls.push(call);
        const error = requestError?.(call);
        const payload = path === "/api/settings/manifest" ? { protocol_version: 1, sections: [] } : {};
        const reply = error ? { ok: false, error } : { ok: true, body: payload };
        queueMicrotask(() => window.__bmsNativeReply(id, JSON.stringify(reply)));
      },
    } : undefined,
  });
  const modules = {
    react: hooks,
    "react/jsx-runtime": jsxRuntime,
    "./DeviceControls": { DeviceControls },
    "./HomeDashboard": HomeDashboard,
    "./WebCast": { __esModule: true, default: WebCast },
    "./DashboardTheme": { ThemeButton: Stub },
    "./UpdateCards": { __esModule: true, default: Stub, UpdateCard: Stub },
    "./vendor/dashboard-parts": { socBar: () => "" },
    "./ride-data": { useRideData: () => ({}) },
  };
  const exports = {};
  loadApp(id => modules[id] ?? Stub, exports, window, document, Clock);
  function render() {
    cursor = 0;
    effects.length = 0;
    const tree = exports.default();
    effects.forEach(effect => effect());
    return tree;
  }
  const firstRender = render();
  return {
    calls,
    settingsOpened,
    closeConnectionSettings() { window.bmsConnectionSettingsClosed(); },
    firstRender,
    render,
    get connectBleCalls() { return connectBleCalls; },
    advance(ms) { now += ms; },
    setBleConnected(value) { bleConnected = value; },
    setVisible(visible) {
      document.hidden = !visible;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    poll() {
      for (const [callback, delay] of [...intervals]) if (delay === 1000) callback();
    },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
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

const statusCalls = dashboard => dashboard.calls.filter(call => call.path === "/api/status");
const controls = tree => findNode(tree, node => node.type === DeviceControls).props;
const connectionForm = tree => findNode(tree, node => node.props["aria-labelledby"] === "settings-connection-title").props.children[2];

test("a legacy APK page reuses a ready native GATT session and verifies its API", async () => {
  const storage = new Map();
  const dashboard = mountDashboard({ bleConnected: true, storage });
  assertIndicator(dashboard.firstRender, bluetooth, true);
  assertIndicator(dashboard.firstRender, "Wi-Fi", false);
  assert.equal(controls(dashboard.firstRender).connected, false);
  await setImmediate();
  assert.deepEqual(statusCalls(dashboard), [{ method: "GET", path: "/api/status", host: "ble" }]);
  assert.equal(dashboard.connectBleCalls, 0);
  assert.equal(storage.size, 0);
  assert.equal(controls(dashboard.render()).connected, true);
  assert.equal(controls(dashboard.render()).http, false);
  assert.ok(dashboard.calls.some(call => call.path === "/api/settings/manifest" && call.host === "ble"));
  dashboard.unmount();
});

test("an explicit Wi-Fi selection survives reload and native BLE readiness", async () => {
  const storage = new Map();
  const dashboard = mountDashboard({ storage });
  const form = connectionForm(dashboard.render());
  findNode(form, node => node.type === "input").props.onChange({ target: { value: "http://192.168.10.23" } });
  connectionForm(dashboard.render()).props.onSubmit({ preventDefault() {} });
  await setImmediate();
  dashboard.unmount();

  const reloaded = mountDashboard({ storage });
  await setImmediate();
  reloaded.render();
  reloaded.setBleConnected(true);
  reloaded.poll();
  await setImmediate();
  assertIndicator(reloaded.render(), bluetooth, true);
  assertIndicator(reloaded.render(), "Wi-Fi", true);
  assert.equal(controls(reloaded.render()).http, true);
  assert.deepEqual(statusCalls(reloaded), [{ method: "GET", path: "/api/status", host: "http://192.168.10.23" }]);
  assert.equal(reloaded.connectBleCalls, 0);
  reloaded.unmount();
});

test("Wi-Fi selection waits for Android settings to close and wins over an existing BLE session", async () => {
  const storage = new Map();
  const dashboard = mountDashboard({ bleConnected: true, storage, systemSettings: true });
  await setImmediate();
  assert.equal(statusCalls(dashboard)[0].host, "ble");
  connectionForm(dashboard.render()).props.onSubmit({ preventDefault() {} });
  dashboard.setVisible(false);
  dashboard.setVisible(true);
  dashboard.poll();
  assert.deepEqual(dashboard.settingsOpened, ["http"]);
  assert.equal(statusCalls(dashboard).length, 1);
  dashboard.closeConnectionSettings();
  await setImmediate();
  assert.equal(controls(dashboard.render()).http, true);
  assert.deepEqual(statusCalls(dashboard).map(call => call.host), ["ble", "http://192.168.4.1"]);
  dashboard.unmount();
});

test("an explicit BLE selection waits for the native session and retries an API still starting", async () => {
  const storage = new Map();
  const dashboard = mountDashboard({ bleConnected: true, storage });
  await setImmediate();
  const form = connectionForm(dashboard.render());
  findNode(form, node => node.type === "button" && node.props.type === "button").props.onClick();
  await setImmediate();
  dashboard.unmount();

  let ready = false;
  const reloaded = mountDashboard({ storage, requestError: call => call.path === "/api/status" && !ready ? "Not ready" : undefined });
  assert.equal(controls(reloaded.firstRender).http, false);
  assert.equal(controls(reloaded.firstRender).connected, false);
  assert.deepEqual(reloaded.calls, []);
  reloaded.setBleConnected(true);
  reloaded.poll();
  await setImmediate();
  assertIndicator(reloaded.render(), bluetooth, true);
  assert.equal(controls(reloaded.render()).connected, false);
  assert.equal(statusCalls(reloaded).length, 1);
  ready = true;
  reloaded.poll();
  assert.equal(statusCalls(reloaded).length, 1);
  reloaded.advance(5000);
  reloaded.poll();
  await setImmediate();
  assert.equal(controls(reloaded.render()).connected, true);
  assert.deepEqual(statusCalls(reloaded).map(call => call.host), ["ble", "ble"]);
  assert.equal(reloaded.connectBleCalls, 0);
  reloaded.unmount();
});

test("a cast deep link uses its HTTP endpoint without restoring the dashboard connection", async () => {
  const storage = new Map();
  const dashboard = mountDashboard({ storage });
  connectionForm(dashboard.render()).props.onSubmit({ preventDefault() {} });
  await setImmediate();
  dashboard.unmount();
  const saved = [...storage];

  const cast = mountDashboard({ storage, bleConnected: true, pathname: "/cast", search: "?cast=1&host=http%3A%2F%2F192.168.10.23&lang=en" });
  await setImmediate();
  const feature = findNode(cast.render(), node => node.type === WebCast);
  assert.equal(feature.props.zh, false);
  assert.equal(feature.props.origin, "http://192.168.10.23");
  assert.deepEqual(cast.calls, []);
  await feature.props.request("/api/cast/info");
  assert.deepEqual(cast.calls, [{ method: "GET", path: "/api/cast/info", host: "http://192.168.10.23" }]);
  assert.deepEqual([...storage], saved);
  cast.unmount();
});

test("foreground visibility refreshes Bluetooth and starts dashboard verification", async () => {
  const dashboard = mountDashboard();
  dashboard.setVisible(false);
  dashboard.setBleConnected(true);
  dashboard.poll();
  assertIndicator(dashboard.render(), bluetooth, false);
  assert.deepEqual(dashboard.calls, []);
  dashboard.setVisible(true);
  await setImmediate();
  assertIndicator(dashboard.render(), bluetooth, true);
  assert.equal(controls(dashboard.render()).connected, true);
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
