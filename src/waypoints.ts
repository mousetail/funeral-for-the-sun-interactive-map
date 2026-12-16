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
import { parentSetOf, edgeKey, nextEdge } from "./bridges.js";
import type { Present } from "./bridges.js";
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
  const present: Present = (id) => panel.byPerson.has(id);
  if (!relationshipActive(rel, act)) return null; // not revealed yet
  const fromInst = inst(rel.from);
  const toInst = inst(rel.to);
  if (fromInst === undefined || toInst === undefined) return null;
  if (fromInst.person.fake) return null; // a bridge never starts a line

  // Walk the chain of bridges from `rel.to` to the next real person.
  const bridges: Instance[] = [];
  const firstKey = edgeKey(family, relIndex, present, act);
  const keys = [firstKey];
  let current = rel.to;
  let prevKey = firstKey;
  const seen = new Set<string>([rel.from, rel.to]);
  for (;;) {
    const currentInst = inst(current);
    // A hidden person is not in the panel, so the line simply stops there.
    if (currentInst === undefined || !currentInst.person.fake) break;
    bridges.push(currentInst);
    const next = nextEdge(family, current, prevKey, present, act);
    if (next === null) return null;
    const nextRel = family.relationships[next];
    if (nextRel === undefined) return null;
    if (!relationshipActive(nextRel, act)) return null; // chain crosses a hidden link
    const other = nextRel.from === current ? nextRel.to : nextRel.from;
    if (seen.has(other)) return null;
    seen.add(other);
    const key = edgeKey(family, next, present, act);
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
    if (keySet.has(edgeKey(family, i, present, act)) && !rInst.person.fake) {
      owner = Math.min(owner, i);
    }
  });
  if (relIndex !== owner) return null;

  // A parent line with a co-parent starts between the two parents.
  let start: Stop;
  if (rel.type === "parent") {
    const parents = parentSetOf(family, rel.to, present, act);
    if (parents.length > 1) {
      const insts = parents.map((id) => requireInstance(panel, id));
      const first = insts[0];
      if (first === undefined) return null;
      const sorted = [...insts].sort((a, b) => a.x - b.x);
      const left = sorted[0];
      const right = sorted[sorted.length - 1];
      if (left === undefined || right === undefined) return null;
      start = {
        kind: "coparent",
        x: (left.x + left.width / 2 + (right.x - right.width / 2)) / 2,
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
