// Relationship geometry: turn relationships into line strokes, routed through
// bridges and shared rails, then cut where lines cross.
//
// A "bridge" is a nameless (fake) person: it is never drawn, but it reserves a
// column so a line can be routed through it. Every bridge has exactly one
// incoming and one outgoing edge, so a chain of bridges is a single line from
// one real person to another that bends at each bridge.
//
// `getWaypoints` walks that chain: given a relationship it returns the real
// people at either end plus the bridges in between, as a list of stops at most
// one generation apart. It returns null for a relationship that starts at a
// bridge, and for a co-parent relationship that is not the first of its parent
// set, so calling it on every relationship draws each real line exactly once.

import {
  NODE_H,
  PHOTO_D,
  PHOTO_OVERLAP,
  BUS_STAGGER,
  ADOPTION_DX,
  ADOPTION_DY,
  NAME_TAG_DY,
  NO_PHOTO_GAP,
} from "./geometry.js";
import { relationshipActive } from "./visibility.js";
import type { Family, Relationship } from "./parse.js";
import type { Instance, Layout, Panel } from "./layout.js";

export interface Point {
  x: number;
  y: number;
}

// Draw order: higher priority is drawn on top and stays continuous, while
// lower-priority lines get a gap where they cross it.
const PRIORITY: Record<string, number> = {
  parent: 0,
  adoption: 1,
  ancestors: 2,
  lovers: 3,
  marriage: 4,
};

type StopKind = "person" | "bridge" | "coparent";
type StopDir = "down" | "up" | "flat";

// One point along a path: a real person, a bridge, or the midpoint between two
// co-parents where a parent line originates.
interface Stop {
  x: number;
  y: number;
  gen: number;
  width: number;
  kind: StopKind;
  photo: boolean;
}

interface Waypoints {
  start: Stop;
  waypoints: Stop[];
  end: Stop;
}

export interface Stroke {
  points: Point[];
  type: string;
  color: string;
  dash: boolean;
  priority: number;
}

interface FlatSegment {
  kind: "flat";
  a: Stop;
  b: Stop;
}

interface BusSegment {
  kind: "bus";
  a: Stop;
  b: Stop;
  type: string;
  dx: number;
  dy: number;
  up: Point;
  down: Point;
  downGen: number;
  railY: number;
}

type PathSegment = FlatSegment | BusSegment;

interface Path {
  rel: Relationship;
  stops: Stop[];
  segments: PathSegment[];
}

interface BusGroup {
  up: Point;
  downs: Point[];
  type: string;
  railMin: number;
  railMax: number;
  baseY: number;
  lane: number;
  busY: number;
}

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

// One point along a path: a real person, a bridge, or the midpoint between two
// co-parents where a parent line originates.
function stopOf(inst: Instance): Stop {
  return {
    x: inst.x,
    y: inst.y,
    gen: inst.person.generation,
    width: inst.person.fake ? 0 : inst.width,
    kind: inst.person.fake ? "bridge" : "person",
    photo: !inst.person.fake && inst.photoCount > 0,
  };
}

// Where a line meets a stop. `dir` is "down" (the line leaves the bottom of the
// node), "up" (it leaves the top) or "flat" (a same-generation link, which runs
// at name-plate height). Bridges always connect at name-plate height.
function stopPoint(stop: Stop, dir: StopDir): Point {
  if (stop.kind === "bridge" || dir === "flat") {
    return { x: stop.x, y: stop.y + NAME_TAG_DY };
  }
  if (dir === "down") return { x: stop.x, y: stop.y + NODE_H };
  // A person with no portrait has empty space above the plate, so a line from
  // the top reaches down to just above the name tag.
  if (!stop.photo) {
    return { x: stop.x, y: stop.y + PHOTO_D - PHOTO_OVERLAP - NO_PHOTO_GAP };
  }
  return { x: stop.x, y: stop.y };
}

// The parents of `childId` present in this panel, sorted.
function parentSetOf(family: Family, panel: Panel, childId: string): string[] {
  const act = panel.act;
  const parents = family.relationships
    .filter(
      (r) =>
        r.type === "parent" &&
        r.to === childId &&
        panel.byPerson.has(r.from) &&
        relationshipActive(r, act)
    )
    .map((r) => r.from);
  return [...new Set(parents)].sort();
}

// Two relationships share an "edge" when they are the same link between the
// same stops. Parent links from a whole parent set to one child are one edge (a
// co-parent pair is drawn as a single line from between the parents), so they
// are keyed by the child and its parent set; every other relationship is its
// own edge.
function edgeKey(family: Family, panel: Panel, relIndex: number): string {
  const rel = family.relationships[relIndex];
  if (rel.type === "parent") {
    return `parent:${rel.to}:${parentSetOf(family, panel, rel.to).join("|")}`;
  }
  return `rel:${relIndex}`;
}

// The next edge of the chain leaving `bridgeId`, given the edge we arrived on.
function nextEdge(
  family: Family,
  panel: Panel,
  bridgeId: string,
  incomingKey: string
): number | null {
  const groups = new Map<string, number[]>();
  family.relationships.forEach((rel, i) => {
    if (rel.from !== bridgeId && rel.to !== bridgeId) return;
    const key = edgeKey(family, panel, i);
    const group = groups.get(key);
    if (group) group.push(i);
    else groups.set(key, [i]);
  });
  const others = [...groups.keys()].filter((k) => k !== incomingKey);
  if (others.length !== 1) return null;
  const group = groups.get(others[0]);
  if (group === undefined) return null;
  return group[0];
}

// The layout instance for `id`, which callers have already checked is present.
function requireInstance(panel: Panel, id: string): Instance {
  const instance = panel.byPerson.get(id);
  if (instance === undefined) {
    throw new Error(`no layout instance for person "${id}"`);
  }
  return instance;
}

// The stops of the line owned by relationship `relIndex` in `panel`, or null if
// this relationship does not own a line (it starts at a bridge, or a co-parent
// already owns the same line). The result is { start, waypoints, end }, each a
// stop, with consecutive stops at most one generation apart.
export function getWaypoints(
  family: Family,
  panel: Panel,
  relIndex: number
): Waypoints | null {
  const rel = family.relationships[relIndex];
  const inst = (id: string): Instance | undefined => panel.byPerson.get(id);
  const act = panel.act;
  if (!relationshipActive(rel, act)) return null; // not revealed yet
  const fromInst = inst(rel.from);
  const toInst = inst(rel.to);
  if (fromInst === undefined || toInst === undefined) return null;
  if (fromInst.person.fake) return null; // a bridge never starts a line

  // Walk the chain of bridges from `rel.to` to the next real person.
  const bridges: Instance[] = [];
  const keys = [edgeKey(family, panel, relIndex)];
  let current = rel.to;
  let prevKey = keys[0];
  const seen = new Set<string>([rel.from, rel.to]);
  for (;;) {
    const currentInst = inst(current);
    // A hidden person is not in the panel, so the line simply stops there.
    if (currentInst === undefined || !currentInst.person.fake) break;
    bridges.push(currentInst);
    const next = nextEdge(family, panel, current, prevKey);
    if (next === null) return null;
    const nextRel = family.relationships[next];
    if (!relationshipActive(nextRel, act)) return null; // chain crosses a hidden link
    const other = nextRel.from === current ? nextRel.to : nextRel.from;
    if (seen.has(other)) return null;
    seen.add(other);
    const key = edgeKey(family, panel, next);
    keys.push(key);
    prevKey = key;
    current = other;
  }
  const endInst = inst(current);
  if (endInst === undefined) return null;

  // The chain is owned by its lowest-numbered relationship that starts at a
  // real person, so a chain written in either direction is drawn once.
  const keySet = new Set(keys);
  let owner = Infinity;
  family.relationships.forEach((r, i) => {
    const rInst = inst(r.from);
    if (rInst === undefined) return;
    if (!relationshipActive(r, act)) return;
    if (keySet.has(edgeKey(family, panel, i)) && !rInst.person.fake) {
      owner = Math.min(owner, i);
    }
  });
  if (relIndex !== owner) return null;

  // A parent line with a co-parent starts between the two parents.
  let start: Stop;
  if (rel.type === "parent") {
    const parents = parentSetOf(family, panel, rel.to);
    if (parents.length > 1) {
      const insts = parents.map((id) => requireInstance(panel, id));
      start = {
        x: insts.reduce((s, p) => s + p.x, 0) / insts.length,
        y: Math.max(...insts.map((p) => p.y)),
        gen: insts[0].person.generation,
        width: 0,
        kind: "coparent",
        photo: true,
      };
    } else {
      start = stopOf(fromInst);
    }
  } else {
    start = stopOf(fromInst);
  }

  return {
    start,
    waypoints: bridges.map(stopOf),
    end: stopOf(endInst),
  };
}

// Append a point to a polyline, skipping a point that repeats the previous one
// and folding away a point that lies on the straight line between its
// neighbours (a collinear vertex would otherwise be rounded into a bulge).
function appendPoint(points: Point[], p: Point): void {
  const n = points.length;
  if (n > 0) {
    const last = points[n - 1];
    if (Math.abs(last.x - p.x) < 1e-6 && Math.abs(last.y - p.y) < 1e-6) return;
    if (n > 1) {
      const prev = points[n - 2];
      const cross = (last.x - prev.x) * (p.y - prev.y) - (last.y - prev.y) * (p.x - prev.x);
      const dot = (last.x - prev.x) * (p.x - last.x) + (last.y - prev.y) * (p.y - last.y);
      if (Math.abs(cross) < 1e-6 && dot > 0) {
        points[n - 1] = p;
        return;
      }
    }
  }
  points.push(p);
}

// The key that groups bus segments sharing one rail.
function busKey(seg: BusSegment): string {
  return `${seg.up.x.toFixed(1)}|${seg.up.y.toFixed(1)}|${seg.downGen}|${seg.type}`;
}

// Build the raw line strokes for every relationship, panel by panel. A
// relationship is only drawn inside a tree when *both* of its people belong
// to that tree; anything crossing trees is simply absent (the people would
// have to be duplicated into both trees for it to appear).
//
// Each line is one polyline from person to person, routed through any bridges
// in between. A same-generation step is a horizontal link at name-plate height;
// a generation-crossing step drops to a shared horizontal rail (a "bus") and
// back down. Buses that would otherwise share a rail are pushed onto separate
// lanes so two families never merge into one ambiguous line. Because the whole
// line is a single polyline, the corners where it bends at a bridge are rounded
// into arcs by the renderer.
export function buildStrokes(family: Family, layout: Layout): Stroke[] {
  const strokes: Stroke[] = [];
  const push = (points: Point[], type: string): void => {
    const style = family.relationshipTypes[type];
    strokes.push({
      points,
      type,
      color: style.color,
      dash: style.dashed,
      priority: PRIORITY[type] ?? 0,
    });
  };

  for (const panel of layout.panels) {
    // 1. Every relationship that owns a line, as a list of stops.
    const paths: Path[] = [];
    family.relationships.forEach((rel, i) => {
      const wp = getWaypoints(family, panel, i);
      if (wp) paths.push({ rel, stops: [wp.start, ...wp.waypoints, wp.end], segments: [] });
    });

    // 2. Split each path into segments; collect the generation-crossing ones so
    //    they can share rails.
    const busSegments: BusSegment[] = [];
    for (const path of paths) {
      const dx = path.rel.type === "adoption" ? ADOPTION_DX : 0;
      const dy = path.rel.type === "adoption" ? ADOPTION_DY : 0;
      for (let i = 0; i < path.stops.length - 1; i++) {
        const a = path.stops[i];
        const b = path.stops[i + 1];
        if (a.gen === b.gen) {
          path.segments.push({ kind: "flat", a, b });
        } else {
          const up = a.gen < b.gen ? stopPoint(a, "down") : stopPoint(b, "down");
          const down = a.gen < b.gen ? stopPoint(b, "up") : stopPoint(a, "up");
          const seg: BusSegment = {
            kind: "bus",
            a,
            b,
            type: path.rel.type,
            dx,
            dy,
            up,
            down,
            downGen: Math.max(a.gen, b.gen),
            railY: 0,
          };
          path.segments.push(seg);
          busSegments.push(seg);
        }
      }
    }

    // 3. Group segments that share a rail, then push overlapping rails onto
    //    separate lanes so two families never merge into one ambiguous line.
    const groups = new Map<string, BusGroup>();
    for (const seg of busSegments) {
      const key = busKey(seg);
      const existing = groups.get(key);
      if (existing) {
        existing.downs.push(seg.down);
      } else {
        groups.set(key, {
          up: seg.up,
          downs: [seg.down],
          type: seg.type,
          railMin: 0,
          railMax: 0,
          baseY: 0,
          lane: 0,
          busY: 0,
        });
      }
    }
    const groupList = [...groups.values()];
    for (const g of groupList) {
      const xs = [g.up.x, ...g.downs.map((d) => d.x)];
      g.railMin = Math.min(...xs);
      g.railMax = Math.max(...xs);
      g.baseY = (g.up.y + Math.min(...g.downs.map((d) => d.y))) / 2;
    }
    const byBase = new Map<number, BusGroup[]>();
    for (const g of groupList) {
      const key = Math.round(g.baseY);
      const list = byBase.get(key);
      if (list) list.push(g);
      else byBase.set(key, [g]);
    }
    for (const list of byBase.values()) {
      list.sort((a, b) => a.railMin - b.railMin);
      const laneEnds: number[] = [];
      for (const g of list) {
        let lane = laneEnds.findIndex((end) => end < g.railMin);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(g.railMax);
        } else {
          laneEnds[lane] = g.railMax;
        }
        g.lane = lane;
      }
      const n = laneEnds.length;
      for (const g of list) {
        g.busY = g.baseY + (g.lane - (n - 1) / 2) * BUS_STAGGER;
      }
    }
    for (const seg of busSegments) {
      const group = groups.get(busKey(seg));
      if (group) seg.railY = group.busY + seg.dy;
    }

    // 4. Turn each path into one polyline, so the corners at its bridges are
    //    rounded and the line reads as a single connection.
    for (const path of paths) {
      const points: Point[] = [];
      for (const seg of path.segments) {
        if (seg.kind === "flat") {
          const dir = Math.sign(seg.b.x - seg.a.x) || 1;
          const y = seg.a.y + NAME_TAG_DY;
          appendPoint(points, { x: seg.a.x + (dir * seg.a.width) / 2, y });
          appendPoint(points, { x: seg.b.x - (dir * seg.b.width) / 2, y });
        } else {
          const aPt = stopPoint(seg.a, seg.a.gen < seg.b.gen ? "down" : "up");
          const bPt = stopPoint(seg.b, seg.b.gen < seg.a.gen ? "down" : "up");
          appendPoint(points, { x: aPt.x + seg.dx, y: aPt.y });
          appendPoint(points, { x: seg.a.x + seg.dx, y: seg.railY });
          appendPoint(points, { x: seg.b.x + seg.dx, y: seg.railY });
          appendPoint(points, { x: bPt.x + seg.dx, y: bPt.y });
        }
      }
      if (points.length >= 2) push(points, path.rel.type);
    }
  }

  return strokes;
}

// Intersection of two segments, only when they cross in their interiors
// (shared endpoints / T-junctions are not crossings).
export function segIntersect(a: LineSegment, b: LineSegment): Intersection | null {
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
export function splitStroke(stroke: Stroke, cuts: Cut[], gapPx: number = 6): Stroke[] {
  const points = stroke.points;
  if (points.length < 2) return [];
  const cum = [0];
  for (let i = 0; i < points.length - 1; i++) {
    cum.push(cum[i] + Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y));
  }
  const total = cum[cum.length - 1];
  if (total < 0.5) return [];

  const positions = cuts
    .map((c) => cum[c.segIndex] + c.t * (cum[c.segIndex + 1] - cum[c.segIndex]))
    .sort((a, b) => a - b);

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
  const total = cum[cum.length - 1];
  const clamped = Math.max(0, Math.min(total, s));
  for (let i = 0; i < points.length - 1; i++) {
    if (clamped <= cum[i + 1] + 1e-9) {
      const segLen = cum[i + 1] - cum[i];
      const t = segLen > 1e-9 ? (clamped - cum[i]) / segLen : 0;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t,
      };
    }
  }
  return { ...points[points.length - 1] };
}

// The sub-polyline between arc-lengths `a` and `b`, keeping every vertex in
// between so corners survive the cut.
function sliceStroke(points: Point[], cum: number[], a: number, b: number): Point[] {
  const out = [pointAtLength(points, cum, a)];
  for (let i = 1; i < points.length - 1; i++) {
    if (cum[i] > a + 1e-6 && cum[i] < b - 1e-6) out.push({ ...points[i] });
  }
  out.push(pointAtLength(points, cum, b));
  return out;
}

// Every { segIndex, t } where stroke `a` crosses stroke `b`.
function strokeIntersections(a: Stroke, b: Stroke): Cut[] {
  const cuts: Cut[] = [];
  for (let i = 0; i < a.points.length - 1; i++) {
    for (let j = 0; j < b.points.length - 1; j++) {
      const hit = segIntersect(
        { x1: a.points[i].x, y1: a.points[i].y, x2: a.points[i + 1].x, y2: a.points[i + 1].y },
        { x1: b.points[j].x, y1: b.points[j].y, x2: b.points[j + 1].x, y2: b.points[j + 1].y }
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
      const target = a.priority < b.priority ? i : j;
      const other = target === i ? j : i;
      cutsPerStroke[target].push(...strokeIntersections(strokes[target], strokes[other]));
    }
  }
  const out: Stroke[] = [];
  for (let i = 0; i < strokes.length; i++) {
    out.push(...splitStroke(strokes[i], cutsPerStroke[i]));
  }
  return out;
}
