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
// name with an `act` is not used before it, and one with an `until` is dropped
// after it. Works for a person's names or a tree's labels.
export function visibleNames(entries: Name[], act: number): Name[] {
  return entries.filter(
    (name) =>
      (name.act === null || name.act <= act) &&
      (name.until === null || name.until >= act)
  );
}

// Whether `person` belongs to `treeId` at `act`. A membership without an `act`
// holds from the start.
export function inTreeAt(person: Person, treeId: string, act: number): boolean {
  const entry = person.trees.find((t) => t.id === treeId);
  return entry !== undefined && (entry.act === null || entry.act <= act);
}

// Whether `person` is on stage at `act`. Bridges (nameless people) are never
// drawn and never count.
//
// A person-level `act` brings the character on stage at that act on its own,
// even before any of their portraits are revealed (they then show with no
// pictures). Without it, a person appears as soon as one of their portraits
// does; a person with neither portraits nor an act stays hidden.
export function isVisible(person: Person, act: number): boolean {
  if (person.fake) return false;
  if (person.act !== null) return person.act <= act;
  return person.photos.some((photo) => photo.act <= act);
}

// The real people a bridge's chain connects to, walking out through bridges
// only. Used to tell whether a bridge is actually needed at this act.
function bridgeRealEnds(family: Family, bridgeId: string, act: number): Set<string> {
  const ends = new Set<string>();
  const seen = new Set<string>([bridgeId]);
  const stack: string[] = [bridgeId];
  while (stack.length > 0) {
    const cur = stack.pop();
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
  return ends;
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

// A relationship without an `act` is on stage as soon as both of its people are
// (the line is simply absent while an endpoint is hidden). With an `act`, the
// line stays hidden until the slider reaches it, even if both people are already
// visible.
export function relationshipActive(rel: Relationship, act: number): boolean {
  return rel.act === null || rel.act <= act;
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
