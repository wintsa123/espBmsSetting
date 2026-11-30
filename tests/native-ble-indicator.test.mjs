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
const loadApp = compileFunction(outputText, ["require", "exports", "window", "document", "Date", "getComputedStyle"]);
function HomeDashboard() { return null; }
function DeviceControls() { return null; }
function WebCast() { return null; }
function Stub() { return null; }

function findNode(node, match) {
  if (Array.isArray(node)) return node.map(child => findNode(child, match)).find(Boolean);
  if (!node?.props) return undefined;
  return match(node) ? node : findNode(node.props.children, match);
}

const status = { version: "test", setup_ap_enabled: true };
const WIFI_AP = "http://192.168.4.1";

function mountDashboard({ native = true, bleConnected = false, storage = new Map(), pathname = "/", search = "", systemSettings = false, rememberedWifiHost, requestError, requestPayload, interceptReply, instrumentMarket = false } = {}) {
  const calls = [];
  const settingsOpened = [];
  const marketOpened = [];
  let connectBleCalls = 0;
  let now = Date.now();
  const Clock = class extends Date { static now() { return now; } };
  const slots = [];
  const effects = [];
  const intervals = new Map();
  const document = Object.assign(new EventTarget(), { hidden: false, documentElement: { dataset: { theme: "dark" } } });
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
      openInstrumentMarket: instrumentMarket ? (...args) => marketOpened.push(args) : undefined,
      getRememberedWifiHost: rememberedWifiHost === undefined ? undefined : () => rememberedWifiHost,
      request(id, method, path, body, host) {
        const call = { method, path, host };
        calls.push(call);
        const error = requestError?.(call);
        const payload = requestPayload?.(call) ?? (path === "/api/status" ? status
          : path === "/api/settings/manifest" ? { protocol_version: 1, sections: [] } : {});
        const reply = error ? { ok: false, error } : { ok: true, body: payload };
        const send = () => window.__bmsNativeReply?.(id, JSON.stringify(reply));
        if (!interceptReply?.(call, send)) queueMicrotask(send);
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
  const getComputedStyle = () => ({ getPropertyValue: token => token === "--md-sys-color-primary" ? "#123456" : "" });
  loadApp(id => modules[id] ?? Stub, exports, window, document, Clock, getComputedStyle);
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
    marketOpened,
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

async function settle(dashboard) {
  await setImmediate();
  dashboard.render();
  dashboard.poll();
  await setImmediate();
  dashboard.render();
}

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
  const reloaded = mountDashboard({ storage, requestError: call => call.path === "/api/status" && call.host === "ble" && !ready ? "Not ready" : undefined });
  const blePolls = () => statusCalls(reloaded).filter(call => call.host === "ble").length;
  assert.equal(controls(reloaded.firstRender).http, false);
  assert.equal(controls(reloaded.firstRender).connected, false);
  assert.equal(blePolls(), 0);
  reloaded.setBleConnected(true);
  reloaded.poll();
  await settle(reloaded);
  assertIndicator(reloaded.render(), bluetooth, true);
  assertIndicator(reloaded.render(), "Wi-Fi", true);
  assert.equal(controls(reloaded.render()).connected, false);
  assert.equal(blePolls(), 1);
  ready = true;
  reloaded.poll();
  assert.equal(blePolls(), 1);
  reloaded.advance(5000);
  await settle(reloaded);
  assert.equal(controls(reloaded.render()).connected, true);
  assert.equal(blePolls(), 2);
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

  const cast = mountDashboard({ storage, bleConnected: true, pathname: "/cast", search: "?cast=1&host=192.168.10.23%3A8080&lang=en" });
  await setImmediate();
  const feature = findNode(cast.render(), node => node.type === WebCast);
  assert.equal(feature.props.zh, false);
  assert.equal(feature.props.origin, "http://192.168.10.23:8080");
  assert.equal(new URL(feature.props.appLink).searchParams.get("host"), "192.168.10.23:8080");
  assert.deepEqual(cast.calls, []);
  await feature.props.request("/api/cast/info");
  assert.deepEqual(cast.calls, [{ method: "GET", path: "/api/cast/info", host: "http://192.168.10.23:8080" }]);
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


test("remembered native LAN address lights both indicators without changing preferred BLE", async () => {
  const dashboard = mountDashboard({ bleConnected: true, rememberedWifiHost: "192.168.10.23:8080" });
  await settle(dashboard);
  const tree = dashboard.render();
  assertIndicator(tree, bluetooth, true);
  assertIndicator(tree, "Wi-Fi", true);
  assert.equal(controls(tree).http, false);
  assert.equal(controls(tree).connected, true);
  assert.deepEqual(statusCalls(dashboard).map(call => call.host), ["ble", "http://192.168.10.23:8080"]);
  await controls(tree).request("/api/controls", { method: "POST" });
  assert.equal(dashboard.calls.at(-1).host, "ble");
  dashboard.unmount();
});

test("connected phone Wi-Fi needs a panel status response and reconnects without disturbing BLE", async () => {
  let wifi = "foreign";
  const dashboard = mountDashboard({
    bleConnected: true,
    requestPayload: call => call.path === "/api/status" && call.host === WIFI_AP && wifi === "foreign" ? { version: "router" } : undefined,
    requestError: call => call.host === WIFI_AP && wifi === "offline" ? "unreachable" : undefined,
  });
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", false);
  wifi = "online";
  dashboard.setVisible(false);
  dashboard.setVisible(true);
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", true);
  wifi = "offline";
  dashboard.advance(5000);
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", false);
  assertIndicator(dashboard.render(), bluetooth, true);
  assert.equal(controls(dashboard.render()).connected, true);
  wifi = "online";
  dashboard.advance(9999);
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", false);
  dashboard.advance(1);
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", true);
  assert.equal(controls(dashboard.render()).http, false);
  dashboard.unmount();
});

test("ready links can be selected directly and the LAN address survives a switch to BLE", async () => {
  const storage = new Map();
  const dashboard = mountDashboard({ storage, bleConnected: true, systemSettings: true, rememberedWifiHost: "192.168.10.23" });
  await settle(dashboard);
  connectionForm(dashboard.render()).props.onSubmit({ preventDefault() {} });
  await settle(dashboard);
  let tree = dashboard.render();
  assert.equal(controls(tree).http, true);
  dashboard.setBleConnected(false);
  await settle(dashboard);
  assertIndicator(dashboard.render(), bluetooth, false);
  assertIndicator(dashboard.render(), "Wi-Fi", true);
  assert.equal(controls(dashboard.render()).http, true);
  assert.equal(controls(dashboard.render()).connected, true);
  dashboard.setBleConnected(true);
  await settle(dashboard);
  findNode(connectionForm(dashboard.render()), node => node.type === "button" && node.props.type === "button").props.onClick();
  await settle(dashboard);
  tree = dashboard.render();
  assert.equal(controls(tree).http, false);
  assert.equal(dashboard.connectBleCalls, 0);
  assert.deepEqual(dashboard.settingsOpened, []);
  dashboard.unmount();

  const reloaded = mountDashboard({ storage, bleConnected: true, rememberedWifiHost: "192.168.10.99" });
  await settle(reloaded);
  assert.equal(controls(reloaded.render()).http, false);
  assertIndicator(reloaded.render(), "Wi-Fi", true);
  assert.deepEqual(statusCalls(reloaded).map(call => call.host), ["ble", "http://192.168.10.23"]);
  reloaded.unmount();
});

test("an old pending Wi-Fi probe cannot clear a newly selected address", async () => {
  let oldReply;
  const dashboard = mountDashboard({ bleConnected: true,
    requestError: call => call.host === WIFI_AP ? "unreachable" : undefined,
    interceptReply(call, send) {
      if (call.host !== WIFI_AP) return false;
      oldReply = send;
      return true;
    },
  });
  await settle(dashboard);
  assert.ok(oldReply);
  findNode(connectionForm(dashboard.render()), node => node.type === "input").props.onChange({ target: { value: "http://192.168.10.23" } });
  connectionForm(dashboard.render()).props.onSubmit({ preventDefault() {} });
  await settle(dashboard);
  oldReply();
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", true);
  assertIndicator(dashboard.render(), bluetooth, true);
  assert.equal(controls(dashboard.render()).http, true);
  assert.equal(controls(dashboard.render()).connected, true);
  dashboard.unmount();
});

test("cast without a deep-link host uses the remembered Wi-Fi address even when BLE is preferred", async () => {
  const dashboard = mountDashboard({ bleConnected: true, rememberedWifiHost: "192.168.10.23", pathname: "/cast" });
  const feature = findNode(dashboard.render(), node => node.type === WebCast);
  assert.equal(feature.props.origin, "http://192.168.10.23");
  assert.equal(new URL(feature.props.appLink).searchParams.get("host"), "192.168.10.23");
  await feature.props.request("/api/cast/info");
  assert.deepEqual(dashboard.calls, [{ method: "GET", path: "/api/cast/info", host: "http://192.168.10.23" }]);
  dashboard.unmount();
});


test("preferred Wi-Fi waits for the panel after a disconnect even when BLE is available", async () => {
  const lan = "http://192.168.10.23";
  const storage = new Map([["bms-native-panel-transport", JSON.stringify({ transport: "http", address: lan })]]);
  let wifi = true;
  const dashboard = mountDashboard({ storage, bleConnected: true, requestError: call => call.host === lan && !wifi ? "unreachable" : undefined });
  await settle(dashboard);
  assert.equal(controls(dashboard.render()).connected, true);
  wifi = false;
  dashboard.setVisible(false);
  dashboard.setVisible(true);
  await settle(dashboard);
  let tree = dashboard.render();
  assertIndicator(tree, bluetooth, true);
  assertIndicator(tree, "Wi-Fi", false);
  assert.equal(controls(tree).http, true);
  assert.equal(controls(tree).connected, false);
  wifi = true;
  dashboard.advance(10000);
  await settle(dashboard);
  tree = dashboard.render();
  assertIndicator(tree, "Wi-Fi", true);
  assert.equal(controls(tree).http, true);
  assert.equal(controls(tree).connected, true);
  assert.ok(dashboard.calls.every(call => call.host === lan));
  dashboard.unmount();
});


test("a blank address from 0.4.9 reuses the native Wi-Fi address", async () => {
  const lan = "http://192.168.10.23";
  const storage = new Map([["bms-native-panel-transport", JSON.stringify({ transport: "http", address: "" })]]);
  const dashboard = mountDashboard({ storage, rememberedWifiHost: "192.168.10.23" });
  await settle(dashboard);
  assertIndicator(dashboard.render(), "Wi-Fi", true);
  assert.equal(controls(dashboard.render()).http, true);
  assert.ok(dashboard.calls.length > 0 && dashboard.calls.every(call => call.host === lan));
  dashboard.unmount();
});


const vehicleSettings = tree => findNode(tree, node => node.type === DeviceControls)?.props.children;
const shortcutCards = tree => (vehicleSettings(tree)?.props.children || []).filter(Boolean);
const marketCard = tree => shortcutCards(tree).find(card => card.type?.name === "VehicleSettingCard" && card.props.id === "instrument-market");
const openMarket = tree => marketCard(tree).props.onClick();

test("vehicle settings put casting, navigation, music and instrument themes first", () => {
  const dashboard = mountDashboard({ instrumentMarket: true });
  const cards = shortcutCards(dashboard.firstRender);
  assert.deepEqual(cards.map(card => card.props.id), ["cast", "navigation", "music", "instrument-market"]);
  assert.ok(findNode(dashboard.firstRender, node => node.props.id === "settings-companion-title"));
  assert.ok(findNode(dashboard.firstRender, node => node.props.id === "feature-search"));
  dashboard.unmount();
});

test("instrument vehicle card is visible only with the native market bridge", () => {
  const browser = mountDashboard({ native: false });
  const oldApp = mountDashboard();
  const newApp = mountDashboard({ instrumentMarket: true });
  assert.equal(marketCard(browser.firstRender), undefined);
  assert.equal(marketCard(oldApp.firstRender), undefined);
  assert.ok(marketCard(newApp.firstRender));
  for (const dashboard of [browser, oldApp, newApp]) dashboard.unmount();
});

test("feature search finds the instrument theme card by its Chinese title", () => {
  const dashboard = mountDashboard({ instrumentMarket: true });
  findNode(dashboard.firstRender, node => node.props.id === "feature-search").props.onChange({ target: { value: "仪表主题" } });
  const filtered = dashboard.render();
  assert.deepEqual(shortcutCards(filtered).map(card => card.props.id), ["instrument-market"]);
  const controls = findNode(filtered, node => node.type === DeviceControls).props;
  assert.equal(controls.searchQuery, "仪表主题");
  assert.equal(controls.hasSearchMatch, true);
  dashboard.unmount();
});

test("instrument market receives only the currently selected and verified Wi-Fi address", async () => {
  const address = "http://192.168.4.1:8080";
  let wifiOffline = false;
  const dashboard = mountDashboard({
    instrumentMarket: true,
    bleConnected: true,
    rememberedWifiHost: address,
    requestError: ({ path, host }) => wifiOffline && path === "/api/status" && host === address ? "offline" : undefined,
  });
  await settle(dashboard);
  assert.ok(statusCalls(dashboard).some(call => call.host === address));
  const bleTree = dashboard.render();
  assertIndicator(bleTree, bluetooth, true);
  openMarket(bleTree);
  dashboard.setVisible(false);
  dashboard.setVisible(true);
  connectionForm(dashboard.render()).props.onSubmit({ preventDefault() {} });
  await settle(dashboard);
  const wifiTree = dashboard.render();
  assertIndicator(wifiTree, "Wi-Fi", true);
  openMarket(wifiTree);
  wifiOffline = true;
  dashboard.setVisible(false);
  dashboard.setVisible(true);
  await settle(dashboard);
  const offlineTree = dashboard.render();
  assertIndicator(offlineTree, "Wi-Fi", false);
  openMarket(offlineTree);
  assert.deepEqual(dashboard.marketOpened.map(([host, language, dark, colors]) => [host, language, dark, JSON.parse(colors).primary]), [
    ["", "zh", true, "#123456"],
    ["192.168.4.1:8080", "zh", true, "#123456"],
    ["", "zh", true, "#123456"],
  ]);
  dashboard.unmount();
});
