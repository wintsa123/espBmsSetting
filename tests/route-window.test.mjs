import assert from "node:assert/strict";
import { test } from "node:test";
import { routeWindowPoints } from "../src/route-window.ts";

const london = {
  points: [[-0.1276, 51.5074], [-0.115606923, 51.5074]],
  cumulative: [0, 830],
};
const bends = {
  points: [[0, 0], [0, 1], [1, 1], [2, 1]],
  cumulative: [0, 100, 300, 500],
};

function londonPoint(meters) {
  const [[startLon, lat], [endLon]] = london.points;
  return [startLon + (endLon - startLon) * (meters / 830), lat];
}

test("shows the first 630 meters of an 830-meter single segment at route start", () => {
  assert.deepEqual(routeWindowPoints(london, -70, 630), [london.points[0], londonPoint(630)]);
});

test("draws a segment with neither original endpoint in the 700-meter window", () => {
  assert.deepEqual(routeWindowPoints(london, 30, 730), [londonPoint(30), londonPoint(730)]);
});

test("keeps the endpoint when the window extends beyond the destination", () => {
  assert.deepEqual(routeWindowPoints(london, 760, 1460), [londonPoint(760), london.points[1]]);
});

test("preserves the bends between clipped edges", () => {
  assert.deepEqual(routeWindowPoints(bends, 50, 400), [[0, 0.5], [0, 1], [1, 1], [1.5, 1]]);
});

test("uses exact boundary vertices once and preserves a route shorter than the window", () => {
  assert.deepEqual(routeWindowPoints(bends, 100, 300), bends.points.slice(1, 3));
  assert.deepEqual(routeWindowPoints(bends, -70, 630), bends.points);
});

test("returns no drawable line for disjoint or zero-length windows", () => {
  assert.deepEqual(routeWindowPoints(london, -100, 0), []);
  assert.deepEqual(routeWindowPoints(london, 830, 1530), []);
  assert.deepEqual(routeWindowPoints(london, 100, 100), []);
});
