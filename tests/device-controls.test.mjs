import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";

const source = new URL("../src/DeviceControls.tsx", import.meta.url);
const require = createRequire(source);
const { outputText } = ts.transpileModule(
  readFileSync(source, "utf8").replace("import.meta.env.MODE", '"test"'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } },
);
const loadComponent = compileFunction(outputText, ["require", "exports", "window"]);
const catalog = require("./preview-controls.json").flatMap(group => group.controls);
const control = id => catalog.find(item => item.id === id);
const removedControls = [
  { id: "dashboard_style", zh: "仪表样式", en: "Dashboard style", value: 0, min: 0, max: 2, step: 1 },
  { id: "boot_style", zh: "开机动画", en: "Boot animation", value: 1, min: 0, max: 2, step: 1 },
];
const tireIds = ["tire_rim", "tire_width", "tire_aspect"];

async function loadSettings(vehicle, http = false, searchQuery = "") {
  const slots = [];
  const effects = [];
  const calls = [];
  const notices = [];
  let visibleControls;
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
    useRef(initial) {
      return hooks.useState({ current: initial })[0];
    },
    useEffect(effect) {
      effects.push(effect);
    },
  };
  const exports = {};
  loadComponent(id => {
    if (id === "react") return hooks;
    if (id === "./vendor/dashboard-parts") return { dashboardIcon: () => "" };
    if (id === "react/jsx-runtime" || id.endsWith(".json")) return require(id);
    return { default: () => null };
  }, exports, { BmsNative: {} });
  const responses = {
    "/api/config": { setup_ap_ssid: "test_device" },
    "/api/settings/manifest": { protocol_version: 1, sections: [] },
    "/api/controls?group=display": { controls: removedControls },
    "/api/controls?group=vehicle": { controls: vehicle },
    "/api/controls?group=connection": { controls: [control("wifi")] },
    "/api/controls?group=system": { controls: [] },
  };
  function render() {
    cursor = 0;
    return exports.DeviceControls({
      language: "en", connected: true, http, searchQuery, status: {}, onBusy() {}, onHotspotState() {},
      onNotify: message => notices.push(message),
      onCatalog: controls => { visibleControls = controls; },
      async request(path, options) {
        calls.push({ path, method: options?.method ?? "GET" });
        return responses[path];
      },
    });
  }
  render();
  effects.splice(0).forEach(effect => effect());
  await setImmediate();
  return { render, calls, notices, visibleControls };
}

function findInTree(node, match) {
  if (Array.isArray(node)) return node.map(child => findInTree(child, match)).find(Boolean);
  if (!node?.props) return undefined;
  return match(node.props) ? node.props : findInTree(node.props.children, match);
}

for (const http of [false, true]) {
  test(`${http ? "Wi-Fi" : "BLE"} settings load with unset tires and keep hotspot available`, async () => {
    const tires = tireIds.map(id => ({ ...control(id), value: 0 }));
    const { render, calls, notices, visibleControls } = await loadSettings([...tires, { ...control("range"), value: 0 }], http);
    assert.deepEqual(notices, []);
    const page = render();
    assert.ok(findInTree(page, props => props.id === "control-wifi"));
    for (const { id } of removedControls) {
      assert.equal(findInTree(page, props => props.id === `control-${id}`), undefined);
      assert.ok(!visibleControls.some(control => control.id === id));
    }
    for (const { id, min, max, step } of tires) {
      const row = findInTree(page, props => props.id === `control-${id}`);
      assert.equal(findInTree(row.children, props => props.className === "feature-value").children, "Not set");
      row.onClick();
      const input = findInTree(render(), props => props.type === "number");
      assert.deepEqual([input.value, input.min, input.max, input.step, input.required], ["", min, max, step, true]);
    }
    const range = findInTree(page, props => props.id === "control-range");
    assert.equal(findInTree(range.children, props => props.className === "feature-value").children, 0);
    assert.equal(calls.length, 6);
    assert.ok(calls.every(call => call.method === "GET"));
  });
}

test("configured tires keep their numeric editor values", async () => {
  const tire = control("tire_rim");
  const { render } = await loadSettings([tire]);
  findInTree(render(), props => props.id === "control-tire_rim").onClick();
  assert.equal(findInTree(render(), props => props.type === "number").value, String(tire.value));
});

test("feature search filters controls and matches localized group names", async () => {
  const { render } = await loadSettings([
    { ...control("range"), value: 120 },
    { ...control("tire_rim"), value: 12 },
  ], true, "rim");
  const filtered = render();
  assert.ok(findInTree(filtered, props => props.id === "control-tire_rim"));
  assert.equal(findInTree(filtered, props => props.id === "control-range"), undefined);

  const { render: groupSearch } = await loadSettings([
    { ...control("range"), value: 120 },
    { ...control("tire_rim"), value: 12 },
  ], true, "dashboard");
  assert.ok(findInTree(groupSearch(), props => props.id === "control-range"));
  assert.equal(findInTree(groupSearch(), props => props.id === "control-tire_rim"), undefined);
});

test("zero for another out-of-range control and invalid tire metadata still fail validation", async () => {
  for (const invalid of [
    { ...control("ratio"), value: 0 },
    { ...control("tire_width"), value: 0, step: 0 },
    { ...control("tire_aspect"), value: 0, max: 20 },
    { ...control("tire_rim"), value: 7 },
  ]) {
    const { notices } = await loadSettings([invalid]);
    assert.deepEqual(notices, ["Error: Invalid controls"]);
  }
});
