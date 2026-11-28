import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toggleHotspot } from "../src/hotspot-control.ts";

function simulatedDevice(readings, postError) {
  let reads = 0;
  const calls = [];
  return {
    calls,
    async request(path, options) {
      calls.push({ path, ...options });
      if (options.method === "POST") {
        if (postError) throw postError;
        return "";
      }
      const value = readings[reads++];
      if (value instanceof Error) throw value;
      return { setup_ap_enabled: value };
    },
  };
}

function unconfirmed(acknowledged, enabled) {
  return { kind: "unconfirmed", acknowledged, enabled };
}

async function check(transport, readings, expected, postError) {
  const device = simulatedDevice(readings, postError);
  assert.deepEqual(await toggleHotspot(device.request, transport), expected);
  const posts = device.calls.filter(call => call.method === "POST");
  assert.deepEqual(posts, expected.kind === "not-sent" ? [] : [{
    path: "/api/controls", method: "POST", body: '{"action":"wifi"}', transport, retryLocalAddress: false,
  }]);
  for (const call of device.calls.filter(call => call.method !== "POST")) {
    assert.deepEqual(call, { path: "/api/status", transport });
  }
}

describe("hotspot control", { concurrency: true }, () => {
  test("opens over BLE after two matching device reads", () =>
    check("ble", [false, false, true, true], { kind: "confirmed", enabled: true }));
  test("closes over BLE while the control transport stays available", () =>
    check("ble", [true, false, false], { kind: "confirmed", enabled: false }));
  test("204 with a failed startup does not confirm an observed transient ON", () =>
    check("ble", [false, true, false, false], unconfirmed(true, false)));
  test("HTTP after 204 disappears without confirming a closure", () =>
    check("http", [true, new Error("HTTP disconnected")], unconfirmed(true, undefined)));
  test("a lost HTTP POST response does not cause another write", () =>
    check("http", [true, new Error("HTTP disconnected")], unconfirmed(false, undefined), new Error("Response lost")));
  test("BLE readback can confirm state after a lost acknowledgement", () =>
    check("ble", [true, false, false], { kind: "confirmed", enabled: false }, new Error("Response lost")));
  test("does not send a toggle without a valid baseline", () =>
    check("ble", ["disabled"], { kind: "not-sent" }));
});
