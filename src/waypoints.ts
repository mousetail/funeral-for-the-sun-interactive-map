// Waypoint routing: turn a relationship into the ordered stops of the line that
// draws it, walking through the nameless "bridges" that route it.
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
  NAME_TAG_DY,
  NO_PHOTO_GAP,
} from "./geometry.js";
import type { Point } from "./geometry.js";
import { relationshipActive } from "./visibility.js";
import type { Family } from "./parse.js";
import type { Instance, Panel } from "./layout.js";

// One point along a path: a real person, a bridge, or the midpoint between two
// co-parents where a parent line originates.
export type Stop =
  | { kind: "person"; x: number; y: number; gen: number; width: number; photo: boolean }
  | { kind: "bridge"; x: number; y: number; gen: number }
  | { kind: "coparent"; x: number; y: number; gen: number };

export interface Waypoints {
  start: Stop;
  waypoints: Stop[];
  end: Stop;
}

type StopDir = "down" | "up" | "flat";

// The stop for a layout instance: a real person carries their plate width and
// whether they have a portrait; a bridge carries neither.
function stopOf(inst: Instance): Stop {
  if (inst.person.fake) {
    return { kind: "bridge", x: inst.x, y: inst.y, gen: inst.person.generation };
  }
  return {
    kind: "person",
    x: inst.x,
    y: inst.y,
    gen: inst.person.generation,
    width: inst.width,
    photo: inst.photoCount > 0,
  };
}

// Where a line meets a stop. `dir` is "down" (the line leaves the bottom of the
// node), "up" (it leaves the top) or "flat" (a same-generation link, which runs
// at name-plate height). Bridges always connect at name-plate height; a
// co-parent midpoint connects like a person (it sits on the parents' row).
export function stopPoint(stop: Stop, dir: StopDir): Point {
  if (stop.kind === "bridge" || dir === "flat") {
    return { x: stop.x, y: stop.y + NAME_TAG_DY };
  }
  if (dir === "down") return { x: stop.x, y: stop.y + NODE_H };
  // A person with no portrait has empty space above the plate, so a line from
  // the top reaches down to just above the name tag.
  if (stop.kind === "person" && !stop.photo) {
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
  if (rel !== undefined && rel.type === "parent") {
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
  const otherKey = others[0];
  if (otherKey === undefined) return null;
  const group = groups.get(otherKey);
  if (group === undefined) return null;
  const first = group[0];
  if (first === undefined) return null;
  return first;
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
  if (rel === undefined) return null;
  const inst = (id: string): Instance | undefined => panel.byPerson.get(id);
  const act = panel.act;
  if (!relationshipActive(rel, act)) return null; // not revealed yet
  const fromInst = inst(rel.from);
  const toInst = inst(rel.to);
  if (fromInst === undefined || toInst === undefined) return null;
  if (fromInst.person.fake) return null; // a bridge never starts a line

  // Walk the chain of bridges from `rel.to` to the next real person.
  const bridges: Instance[] = [];
  const firstKey = edgeKey(family, panel, relIndex);
  const keys = [firstKey];
  let current = rel.to;
  let prevKey = firstKey;
  const seen = new Set<string>([rel.from, rel.to]);
  for (;;) {
    const currentInst = inst(current);
    // A hidden person is not in the panel, so the line simply stops there.
    if (currentInst === undefined || !currentInst.person.fake) break;
    bridges.push(currentInst);
    const next = nextEdge(family, panel, current, prevKey);
    if (next === null) return null;
    const nextRel = family.relationships[next];
    if (nextRel === undefined) return null;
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
      const first = insts[0];
      if (first === undefined) return null;
      start = {
        kind: "coparent",
        x: insts.reduce((s, p) => s + p.x, 0) / insts.length,
        y: Math.max(...insts.map((p) => p.y)),
        gen: first.person.generation,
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
