// Stroke building: turn the routed waypoints of every relationship into the
// polylines the renderer draws.
//
// Each line is one polyline from person to person, routed through any bridges
// in between. A same-generation step is a horizontal link at name-plate height;
// a generation-crossing step drops to a shared horizontal rail (a "bus") and
// back down. Buses that would otherwise share a rail are pushed onto separate
// lanes so two families never merge into one ambiguous line. Because the whole
// line is a single polyline, the corners where it bends at a bridge are rounded
// into arcs by the renderer.

import {
  ADOPTION_DX,
  ADOPTION_DY,
  NAME_TAG_DY,
  BUS_STAGGER,
} from "./geometry.js";
import type { Point } from "./geometry.js";
import { RELATIONSHIP_PRIORITY, isTreeRelationshipType } from "./relationship-types.js";
import type { RelationshipTypeId } from "./relationship-types.js";
import type { Family, Relationship } from "./parse.js";
import type { Layout } from "./layout.js";
import { getWaypoints, stopPoint } from "./waypoints.js";
import type { Stop } from "./waypoints.js";

export interface Stroke {
  points: Point[];
  type: RelationshipTypeId;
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
  type: RelationshipTypeId;
  dx: number;
  dy: number;
  up: Point;
  down: Point;
  downGen: number;
  railY: number;
}

// A bus segment before its rail's y is known.
type RawBusSegment = Omit<BusSegment, "railY">;

type PathSegment = FlatSegment | BusSegment;
type RawPathSegment = FlatSegment | RawBusSegment;

interface Path {
  rel: Relationship;
  stops: Stop[];
  segments: RawPathSegment[];
}

// Bus segments that share one rail, before the rail is measured.
interface RawBusGroup {
  up: Point;
  downs: Point[];
  type: RelationshipTypeId;
}

// A rail measured from its segments: its horizontal extent and the y it sits at
// before lanes are assigned.
interface MeasuredRail extends RawBusGroup {
  key: string;
  railMin: number;
  railMax: number;
  baseY: number;
}

// A rail with its final lane and y.
interface BusGroup extends RawBusGroup {
  railMin: number;
  railMax: number;
  baseY: number;
  lane: number;
  busY: number;
}

// Append a point to a polyline, skipping a point that repeats the previous one
// and folding away a point that lies on the straight line between its
// neighbours (a collinear vertex would otherwise be rounded into a bulge).
function appendPoint(points: Point[], p: Point): void {
  const n = points.length;
  if (n > 0) {
    const last = points[n - 1];
    if (last !== undefined) {
      if (Math.abs(last.x - p.x) < 1e-6 && Math.abs(last.y - p.y) < 1e-6) return;
      if (n > 1) {
        const prev = points[n - 2];
        if (prev !== undefined) {
          const cross =
            (last.x - prev.x) * (p.y - prev.y) - (last.y - prev.y) * (p.x - prev.x);
          const dot =
            (last.x - prev.x) * (p.x - last.x) + (last.y - prev.y) * (p.y - last.y);
          if (Math.abs(cross) < 1e-6 && dot > 0) {
            points[n - 1] = p;
            return;
          }
        }
      }
    }
  }
  points.push(p);
}

// The key that groups bus segments sharing one rail.
function busKey(seg: RawBusSegment): string {
  return `${seg.up.x.toFixed(1)}|${seg.up.y.toFixed(1)}|${seg.downGen}|${seg.type}`;
}

// The half-width of a stop's plate: a real person reserves half their plate
// width on each side; bridges and co-parent midpoints reserve none.
function stopHalfWidth(stop: Stop): number {
  return stop.kind === "person" ? stop.width / 2 : 0;
}

// Build the raw line strokes for every relationship, panel by panel. A
// relationship is only drawn inside a tree when *both* of its people belong
// to that tree; anything crossing trees is simply absent (the people would
// have to be duplicated into both trees for it to appear).
export function buildStrokes(family: Family, layout: Layout): Stroke[] {
  const strokes: Stroke[] = [];
  const push = (points: Point[], type: RelationshipTypeId): void => {
    const style = family.relationshipTypes[type];
    strokes.push({
      points,
      type,
      color: style.color,
      dash: style.dashed,
      priority: RELATIONSHIP_PRIORITY[type],
    });
  };

  for (const panel of layout.panels) {
    // 1. Every relationship that owns a line, as a list of stops.
    const paths: Path[] = [];
    family.relationships.forEach((rel, i) => {
      // Sidebar-only types (e.g. "killed") are never drawn on the tree.
      if (!isTreeRelationshipType(rel.type)) return;
      const wp = getWaypoints(family, panel, i);
      if (wp) paths.push({ rel, stops: [wp.start, ...wp.waypoints, wp.end], segments: [] });
    });

    // 2. Split each path into segments; collect the generation-crossing ones so
    //    they can share rails.
    const busSegments: RawBusSegment[] = [];
    for (const path of paths) {
      const dx = path.rel.type === "adoption" ? ADOPTION_DX : 0;
      const dy = path.rel.type === "adoption" ? ADOPTION_DY : 0;
      for (let i = 0; i + 1 < path.stops.length; i++) {
        const a = path.stops[i];
        const b = path.stops[i + 1];
        if (a === undefined || b === undefined) continue;
        if (a.gen === b.gen) {
          path.segments.push({ kind: "flat", a, b });
        } else {
          const up = a.gen < b.gen ? stopPoint(a, "down") : stopPoint(b, "down");
          const down = a.gen < b.gen ? stopPoint(b, "up") : stopPoint(a, "up");
          const seg: RawBusSegment = {
            kind: "bus",
            a,
            b,
            type: path.rel.type,
            dx,
            dy,
            up,
            down,
            downGen: Math.max(a.gen, b.gen),
          };
          path.segments.push(seg);
          busSegments.push(seg);
        }
      }
    }

    // 3. Group segments that share a rail, then push overlapping rails onto
    //    separate lanes so two families never merge into one ambiguous line.
    const rawGroups = new Map<string, RawBusGroup>();
    for (const seg of busSegments) {
      const key = busKey(seg);
      const existing = rawGroups.get(key);
      if (existing) {
        existing.downs.push(seg.down);
      } else {
        rawGroups.set(key, { up: seg.up, downs: [seg.down], type: seg.type });
      }
    }
    const measured: MeasuredRail[] = [];
    for (const [key, g] of rawGroups) {
      const xs = [g.up.x, ...g.downs.map((d) => d.x)];
      measured.push({
        key,
        up: g.up,
        downs: g.downs,
        type: g.type,
        railMin: Math.min(...xs),
        railMax: Math.max(...xs),
        baseY: (g.up.y + Math.min(...g.downs.map((d) => d.y))) / 2,
      });
    }
    const byBase = new Map<number, MeasuredRail[]>();
    for (const m of measured) {
      const key = Math.round(m.baseY);
      const list = byBase.get(key);
      if (list) list.push(m);
      else byBase.set(key, [m]);
    }
    const groups = new Map<string, BusGroup>();
    for (const list of byBase.values()) {
      list.sort((a, b) => a.railMin - b.railMin);
      const laneEnds: number[] = [];
      const laneOf = new Map<string, number>();
      for (const m of list) {
        let lane = laneEnds.findIndex((end) => end < m.railMin);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(m.railMax);
        } else {
          laneEnds[lane] = m.railMax;
        }
        laneOf.set(m.key, lane);
      }
      const n = laneEnds.length;
      for (const m of list) {
        const lane = laneOf.get(m.key);
        if (lane === undefined) continue;
        groups.set(m.key, {
          up: m.up,
          downs: m.downs,
          type: m.type,
          railMin: m.railMin,
          railMax: m.railMax,
          baseY: m.baseY,
          lane,
          busY: m.baseY + (lane - (n - 1) / 2) * BUS_STAGGER,
        });
      }
    }
    const railYOf = new Map<RawBusSegment, number>();
    for (const seg of busSegments) {
      const group = groups.get(busKey(seg));
      if (group) railYOf.set(seg, group.busY + seg.dy);
    }

    // 4. Turn each path into one polyline, so the corners at its bridges are
    //    rounded and the line reads as a single connection.
    for (const path of paths) {
      const points: Point[] = [];
      for (const raw of path.segments) {
        if (raw.kind === "flat") {
          const dir = Math.sign(raw.b.x - raw.a.x) || 1;
          const y = raw.a.y + NAME_TAG_DY;
          appendPoint(points, { x: raw.a.x + dir * stopHalfWidth(raw.a), y });
          appendPoint(points, { x: raw.b.x - dir * stopHalfWidth(raw.b), y });
        } else {
          const railY = railYOf.get(raw);
          if (railY === undefined) continue;
          const seg: PathSegment = { ...raw, railY };
          const aPt = stopPoint(seg.a, seg.a.gen < seg.b.gen ? "down" : "up");
          const bPt = stopPoint(seg.b, seg.b.gen < seg.a.gen ? "down" : "up");
          appendPoint(points, { x: aPt.x + seg.dx, y: aPt.y });
          appendPoint(points, { x: seg.a.x + seg.dx, y: railY });
          appendPoint(points, { x: seg.b.x + seg.dx, y: railY });
          appendPoint(points, { x: bPt.x + seg.dx, y: bPt.y });
        }
      }
      if (points.length >= 2) push(points, path.rel.type);
    }
  }

  return strokes;
}
