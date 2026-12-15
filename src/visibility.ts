// Acts and visibility: which people, portraits, names and trees are on stage at
// a given act. This module has no Node or DOM dependencies.

import type { Family, Name, Person, Photo, Relationship } from "./parse.js";

// The portraits of `person` that have been revealed by `act`. A portrait is
// revealed once the slider reaches its act (its "first seen" act), so moving
// the slider right reveals more of the story.
//
// A person-level `act` does NOT affect this: it only decides when the character
// themself appears (see isVisible), so a character can be on stage with no
// pictures yet while their portraits are still unrevealed.
export function visiblePhotos(person: Person, act: number): Photo[] {
  return person.photos.filter((photo) => photo.act <= act);
}

// The entries of a list of { name, act, until } that are in use at `act`. A
// name is used from its `act` through its `until`, inclusive. Works for a
// person's names or a tree's labels.
export function visibleNames(entries: Name[], act: number): Name[] {
  return entries.filter((name) => name.act <= act && name.until >= act);
}

// Whether `person` belongs to `treeId` at `act`.
export function inTreeAt(person: Person, treeId: string, act: number): boolean {
  const entry = person.trees.find((t) => t.id === treeId);
  return entry !== undefined && entry.act <= act;
}

// Whether `person` is on stage at `act`. Bridges (nameless people) are never
// drawn and never count.
//
// `person.act` is the act the character appears on stage (resolved in parse.ts
// to their explicit act, else their earliest portrait, else Infinity for a
// person with neither).
export function isVisible(person: Person, act: number): boolean {
  return !person.fake && person.act <= act;
}

// The real people reachable from `startId` by walking out through bridges only,
// following relationships active at `act` and never returning to `excludeId`.
// Used to tell whether a bridge is actually needed at this act, and by the
// sidebar to collapse a bridge chain back to the real people it connects.
export function realEndsThroughBridges(
  family: Family,
  startId: string,
  excludeId: string,
  act: number
): string[] {
  const ends = new Set<string>();
  const seen = new Set<string>([startId, excludeId]);
  const stack: string[] = [startId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined) continue;
    for (const rel of family.relationships) {
      if (!relationshipActive(rel, act)) continue;
      const other = rel.from === cur ? rel.to : rel.to === cur ? rel.from : null;
      if (other === null || seen.has(other)) continue;
      seen.add(other);
      const person = family.personById.get(other);
      if (person !== undefined && person.fake) stack.push(other);
      else ends.add(other);
    }
  }
  return [...ends];
}

// The real people a bridge's chain connects to, walking out through bridges
// only.
function bridgeRealEnds(family: Family, bridgeId: string, act: number): Set<string> {
  return new Set(realEndsThroughBridges(family, bridgeId, bridgeId, act));
}

// A bridge only deserves a column (and a row) in `treeId` when it routes a line
// between two visible characters that both belong to that tree. Otherwise it
// would reserve an empty row for a line that is not drawn.
export function bridgeUsedInTree(
  family: Family,
  bridgeId: string,
  treeId: string,
  act: number
): boolean {
  const bridge = family.personById.get(bridgeId);
  if (bridge === undefined || !inTreeAt(bridge, treeId, act)) return false;
  let visibleEnds = 0;
  for (const id of bridgeRealEnds(family, bridgeId, act)) {
    const person = family.personById.get(id);
    if (person !== undefined && isVisible(person, act) && inTreeAt(person, treeId, act)) {
      visibleEnds += 1;
    }
  }
  return visibleEnds >= 2;
}

// A relationship is on stage from its `act` onward.
export function relationshipActive(rel: Relationship, act: number): boolean {
  return rel.act <= act;
}

// The set of tree ids shown at `act`. A tree is shown only when it contributes
// at least one visible character that no higher-priority tree already accounts
// for; a character shared with a higher-priority tree does not, by itself,
// justify showing the tree. 1 is the highest priority.
export function shownTreeIds(family: Family, act: number): Set<string> {
  const ordered = [...family.trees].sort(
    (a, b) => a.priority - b.priority || a.index - b.index
  );
  const covered = new Set<string>();
  const shown = new Set<string>();
  for (const tree of ordered) {
    const members = family.people.filter(
      (p) => inTreeAt(p, tree.id, act) && isVisible(p, act)
    );
    if (members.some((p) => !covered.has(p.id))) {
      shown.add(tree.id);
      for (const p of members) covered.add(p.id);
    }
  }
  return shown;
}
