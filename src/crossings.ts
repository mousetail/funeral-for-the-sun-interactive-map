// Crossings: pure geometry that cuts line strokes wherever another stroke
// crosses them, so a crossing reads as one line passing over another. Nothing
// here knows about families, trees or layout; it only works on the points of
// finished strokes.

import type { Point } from "./geometry.js";
import type { Stroke } from "./strokes.js";

interface LineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Intersection {
  x: number;
  y: number;
  t: number;
  u: number;
}

interface Cut {
  segIndex: number;
  t: number;
}

// Intersection of two segments, only when they cross in their interiors
// (shared endpoints / T-junctions are not crossings).
function segIntersect(a: LineSegment, b: LineSegment): Intersection | null {
  const d1x = a.x2 - a.x1;
  const d1y = a.y2 - a.y1;
  const d2x = b.x2 - b.x1;
  const d2y = b.y2 - b.y1;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return null; // parallel or collinear
  const t = ((b.x1 - a.x1) * d2y - (b.y1 - a.y1) * d2x) / denom;
  const u = ((b.x1 - a.x1) * d1y - (b.y1 - a.y1) * d1x) / denom;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null;
  return { x: a.x1 + t * d1x, y: a.y1 + t * d1y, t, u };
}

// Split a stroke into sub-strokes, leaving a small gap around each cut so that
// crossings read as "passing over" rather than "joining". `cuts` are
// { segIndex, t } pairs into the stroke's polyline.
function splitStroke(stroke: Stroke, cuts: Cut[], gapPx: number = 6): Stroke[] {
  const points = stroke.points;
  if (points.length < 2) return [];
  const cum: number[] = [0];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    if (p0 === undefined || p1 === undefined) break;
    total += Math.hypot(p1.x - p0.x, p1.y - p0.y);
    cum.push(total);
  }
  if (total < 0.5) return [];

  const positions: number[] = [];
  for (const c of cuts) {
    const lo = cum[c.segIndex];
    const hi = cum[c.segIndex + 1];
    if (lo === undefined || hi === undefined) continue;
    positions.push(lo + c.t * (hi - lo));
  }
  positions.sort((a, b) => a - b);

  const ranges: [number, number][] = [];
  let start = 0;
  for (const p of positions) {
    const lo = p - gapPx;
    const hi = p + gapPx;
    if (lo > start) ranges.push([start, lo]);
    start = Math.max(start, hi);
  }
  if (start < total) ranges.push([start, total]);

  return ranges.map(([a, b]) => ({
    points: sliceStroke(points, cum, a, b),
    color: stroke.color,
    dash: stroke.dash,
    type: stroke.type,
    priority: stroke.priority,
  }));
}

// The point at arc-length `s` along a polyline.
function pointAtLength(points: Point[], cum: number[], s: number): Point {
  const total = cum[cum.length - 1] ?? 0;
  const clamped = Math.max(0, Math.min(total, s));
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const c0 = cum[i];
    const c1 = cum[i + 1];
    if (p0 === undefined || p1 === undefined || c0 === undefined || c1 === undefined) {
      continue;
    }
    if (clamped <= c1 + 1e-9) {
      const segLen = c1 - c0;
      const t = segLen > 1e-9 ? (clamped - c0) / segLen : 0;
      return {
        x: p0.x + (p1.x - p0.x) * t,
        y: p0.y + (p1.y - p0.y) * t,
      };
    }
  }
  const last = points[points.length - 1];
  if (last === undefined) {
    throw new Error("pointAtLength requires a non-empty polyline");
  }
  return { ...last };
}

// The sub-polyline between arc-lengths `a` and `b`, keeping every vertex in
// between so corners survive the cut.
function sliceStroke(points: Point[], cum: number[], a: number, b: number): Point[] {
  const out = [pointAtLength(points, cum, a)];
  for (let i = 1; i + 1 < points.length; i++) {
    const p = points[i];
    const c = cum[i];
    if (p === undefined || c === undefined) continue;
    if (c > a + 1e-6 && c < b - 1e-6) out.push({ ...p });
  }
  out.push(pointAtLength(points, cum, b));
  return out;
}

// Every { segIndex, t } where stroke `a` crosses stroke `b`.
function strokeIntersections(a: Stroke, b: Stroke): Cut[] {
  const cuts: Cut[] = [];
  for (let i = 0; i + 1 < a.points.length; i++) {
    const a0 = a.points[i];
    const a1 = a.points[i + 1];
    if (a0 === undefined || a1 === undefined) continue;
    for (let j = 0; j + 1 < b.points.length; j++) {
      const b0 = b.points[j];
      const b1 = b.points[j + 1];
      if (b0 === undefined || b1 === undefined) continue;
      const hit = segIntersect(
        { x1: a0.x, y1: a0.y, x2: a1.x, y2: a1.y },
        { x1: b0.x, y1: b0.y, x2: b1.x, y2: b1.y }
      );
      if (hit) cuts.push({ segIndex: i, t: hit.t });
    }
  }
  return cuts;
}

// Apply line-jump gaps: every stroke is cut wherever another stroke crosses
// it. When the two strokes differ in priority the lower-priority one is cut,
// so the more important line stays continuous; equal-priority crossings cut
// the later stroke so no two lines ever merge into an ambiguous crossing.
export function applyBridges(strokes: Stroke[]): Stroke[] {
  const cutsPerStroke: Cut[][] = strokes.map(() => []);
  for (let i = 0; i < strokes.length; i++) {
    for (let j = i + 1; j < strokes.length; j++) {
      const a = strokes[i];
      const b = strokes[j];
      if (a === undefined || b === undefined) continue;
      const target = a.priority < b.priority ? i : j;
      const other = target === i ? j : i;
      const targetStroke = strokes[target];
      const otherStroke = strokes[other];
      const cuts = cutsPerStroke[target];
      if (targetStroke === undefined || otherStroke === undefined || cuts === undefined) {
        continue;
      }
      cuts.push(...strokeIntersections(targetStroke, otherStroke));
    }
  }
  const out: Stroke[] = [];
  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    const cuts = cutsPerStroke[i];
    if (stroke === undefined || cuts === undefined) continue;
    out.push(...splitStroke(stroke, cuts));
  }
  return out;
}
