import type { Point, Route } from "./web-navigation";

function firstDistanceAtLeast(cumulative: number[], meters: number) {
  let low = 0;
  let high = cumulative.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (cumulative[middle] < meters) low = middle + 1;
    else high = middle;
  }
  return low;
}

function pointAtDistance(points: Point[], cumulative: number[], index: number, meters: number): Point {
  if (cumulative[index] === meters) return points[index];
  const [fromLon, fromLat] = points[index - 1];
  const [toLon, toLat] = points[index];
  const fraction = (meters - cumulative[index - 1]) / (cumulative[index] - cumulative[index - 1]);
  return [fromLon + (toLon - fromLon) * fraction, fromLat + (toLat - fromLat) * fraction];
}

export function routeWindowPoints({ points, cumulative }: Pick<Route, "points" | "cumulative">, start: number, end: number): Point[] {
  if (points.length < 2) return [];
  start = Math.max(start, cumulative[0]);
  end = Math.min(end, cumulative[cumulative.length - 1]);
  if (start >= end) return [];

  const first = firstDistanceAtLeast(cumulative, start);
  const last = firstDistanceAtLeast(cumulative, end);
  // ???????????????????????????
  const visible = [pointAtDistance(points, cumulative, first, start)];
  for (let index = first; index < last; index++) {
    if (cumulative[index] > start) visible.push(points[index]);
  }
  visible.push(pointAtDistance(points, cumulative, last, end));
  return visible;
}
