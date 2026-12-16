// Bridge chains. A "bridge" is a nameless (fake) person: it is never drawn, but
// it reserves a column so a line can be routed through it. Every bridge has
// exactly one incoming and one outgoing edge, so a chain of bridges is a single
// path from one real person to another.
//
// These helpers identify a bridge's edges and walk its chain. They are shared by
// the tree's waypoint routing (which passes the panel's membership) and the
// sidebar's relationship collapsing (which sees everyone), so they take a
// `present` predicate rather than a panel.

import { relationshipActive } from "./visibility.js";
import type { Family } from "./parse.js";

// Whether a person takes part in the current view. The tree passes the panel's
// membership (a person hidden at this act is absent); the sidebar, which shows
// everyone, always returns true.
export type Present = (id: string) => boolean;

// The parents of `childId` that are present and active, sorted.
export function parentSetOf(
  family: Family,
  childId: string,
  present: Present,
  act: number
): string[] {
  const parents = family.relationships
    .filter(
      (r) =>
        r.type === "parent" &&
        r.to === childId &&
        present(r.from) &&
        relationshipActive(r, act)
    )
    .map((r) => r.from);
  return [...new Set(parents)].sort();
}

// The key that groups the relationships forming one edge. Parent links from a
// whole parent set to one child are one edge (a co-parent pair is drawn as a
// single line from between the parents), so they are keyed by the child and its
// parent set; every other relationship is its own edge.
export function edgeKey(
  family: Family,
  relIndex: number,
  present: Present,
  act: number
): string {
  const rel = family.relationships[relIndex];
  if (rel !== undefined && rel.type === "parent") {
    return `parent:${rel.to}:${parentSetOf(family, rel.to, present, act).join("|")}`;
  }
  return `rel:${relIndex}`;
}

// The next edge of the chain leaving `bridgeId`, given the edge we arrived on.
export function nextEdge(
  family: Family,
  bridgeId: string,
  incomingKey: string,
  present: Present,
  act: number
): number | null {
  const groups = new Map<string, number[]>();
  family.relationships.forEach((rel, i) => {
    if (rel.from !== bridgeId && rel.to !== bridgeId) return;
    const key = edgeKey(family, i, present, act);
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

// The real people at the far end of the bridge chain that `relIndex` leads into,
// walking away from `fromId` (the real person the relationship starts from).
//
// Every edge at a bridge is directional, so the chain enters the bridge on one
// side and leaves on the other. The continuing edges are the ones that leave on
// the far side; a co-parent ("the other partner") enters on the same side as the
// incoming edge, so it is skipped. When no edge leaves on the far side — a chain
// whose direction is broken — the remaining edges carry the chain on.
export function bridgeChainEnds(
  family: Family,
  relIndex: number,
  fromId: string,
  present: Present,
  act: number
): string[] {
  const rel = family.relationships[relIndex];
  if (rel === undefined) return [];
  const start = rel.from === fromId ? rel.to : rel.from;
  const ends = new Set<string>();
  const seen = new Set<string>([fromId, start]);
  const stack: { id: string; incomingKey: string; incomingIsFrom: boolean }[] = [
    {
      id: start,
      incomingKey: edgeKey(family, relIndex, present, act),
      incomingIsFrom: rel.from === start,
    },
  ];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined) continue;
    const person = family.personById.get(cur.id);
    if (person === undefined) continue;
    if (!person.fake) {
      ends.add(cur.id);
      continue;
    }
    // Every edge at this bridge except the one we arrived on. A co-parent shares
    // the incoming edge, so it is already gone.
    const edges: { other: string; key: string; bridgeIsFrom: boolean }[] = [];
    family.relationships.forEach((r, i) => {
      if (r.from !== cur.id && r.to !== cur.id) return;
      if (!relationshipActive(r, act)) return;
      const key = edgeKey(family, i, present, act);
      if (key === cur.incomingKey) return;
      edges.push({
        other: r.from === cur.id ? r.to : r.from,
        key,
        bridgeIsFrom: r.from === cur.id,
      });
    });
    const far = edges.filter((e) => e.bridgeIsFrom !== cur.incomingIsFrom);
    const continuing = far.length > 0 ? far : edges;
    for (const e of continuing) {
      if (seen.has(e.other)) continue;
      seen.add(e.other);
      stack.push({ id: e.other, incomingKey: e.key, incomingIsFrom: !e.bridgeIsFrom });
    }
  }
  return [...ends];
}
