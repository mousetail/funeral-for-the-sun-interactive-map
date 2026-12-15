// Layout: place every tree on one shared generation grid and pack them left to
// right.

import {
  NODE_W,
  PHOTO_D,
  PHOTO_PAD,
  NODE_H,
  COL_GAP,
  ROW_H,
  PAD_X,
  PAD_TOP,
  PAD_BOTTOM,
  FAKE_W,
} from "./geometry.js";
import {
  visiblePhotos,
  isVisible,
  inTreeAt,
  bridgeUsedInTree,
  shownTreeIds,
} from "./visibility.js";
import type { Family, Person, Tree } from "./parse.js";

export interface Instance {
  person: Person;
  tree: Tree;
  x: number;
  y: number;
  width: number;
  photoCount: number;
}

export interface Panel {
  tree: Tree;
  instances: Instance[];
  byPerson: Map<string, Instance>;
  center: number;
  act: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  width: number;
  height: number;
  panels: Panel[];
  act: number;
}

export interface LayoutOptions {
  act: number;
  treeMargin: number;
}

function defaultLayoutOptions(family: Family): LayoutOptions {
  return { act: family.maxAct, treeMargin: family.treeMargin };
}

// A person's plate is at least NODE_W wide, but grows to fit their portraits.
// A fake person is invisible, so it reserves no width at all.
function nodeWidth(person: Person, act: number): number {
  if (person.fake) return FAKE_W;
  return Math.max(NODE_W, visiblePhotos(person, act).length * PHOTO_D + PHOTO_PAD);
}

// One person and the width of their plate, kept together so the row never has
// to index two parallel arrays.
interface RowEntry {
  person: Person;
  width: number;
}

// One generation's worth of a tree: its people (in order) and the total width
// of the row.
interface Row {
  entries: RowEntry[];
  total: number;
}

// A tree measured but not yet positioned. `rows` is keyed by the shared row
// index (see `rowOf`), so a tree that skips generations simply has no entry for
// them.
interface Measured {
  tree: Tree;
  rows: Map<number, Row>;
  treeWidth: number;
}

// A tree that has been given a centre line.
interface Placed {
  center: number;
  rows: Map<number, Row>;
}

// Lay out every tree on one shared generation grid and pack them left to
// right. Trees never share a line: a person who belongs to several trees gets
// one node instance per tree, so each tree is fully self-contained.
//
// Rows are aligned across trees: a person's row is the position of their
// generation among all generations in the file, so two trees that share a
// generation share a row even when one of them skips the generations between.
//
// Each row is centred on its tree's centre line, so a row of width w reaches
// w/2 either side of that line. The trees are then packed tightly: each tree's
// centre is placed just far enough right that every row it *shares* with an
// already-placed tree (a row where both trees have members) clears that tree's
// row. A row held by only one of the two trees cannot collide, so it imposes no
// constraint at all, which lets trees with disjoint generations overlap freely.
// A configurable `treeMargin` of extra width is added when two trees do share a
// row, so trees that would otherwise touch stay visually distinguishable.
//
// Every already-placed tree is checked, not just the immediate neighbour: once
// disjoint trees are allowed to share a centre, a later tree can reach back
// past its neighbour and collide with a tree further left. Taking the rightmost
// requirement over all placed trees keeps the packing minimal while
// guaranteeing no two trees overlap.
//
// Returns { width, height, panels, act }, where each panel carries its own node
// instances (with absolute x/y) and its bounding box.
export function computeLayout(
  family: Family,
  options: LayoutOptions = defaultLayoutOptions(family)
): Layout {
  const act = options.act;
  const treeMargin = options.treeMargin;
  const shown = shownTreeIds(family, act);

  // Who takes part at this act: every visible character, plus the fake
  // "bridges", which are never drawn but still reserve a column so a line can
  // be routed through clear space.
  const shownIds = [...shown];

  // Generations that deserve a row: every generation with a visible character,
  // plus a generation that holds a bridge only while that bridge actually routes
  // a line between two visible characters. An unused bridge gets no row, so it
  // cannot leave an empty gap above the people.
  const gens = new Set<number>(
    family.people
      .filter(
        (p) =>
          !p.fake && isVisible(p, act) && shownIds.some((id) => inTreeAt(p, id, act))
      )
      .map((p) => p.generation)
  );
  for (const p of family.people) {
    if (!p.fake) continue;
    if (!shownIds.some((id) => inTreeAt(p, id, act))) continue;
    if (shownIds.some((id) => bridgeUsedInTree(family, p.id, id, act))) {
      gens.add(p.generation);
    }
  }
  const allGens = [...gens].sort((a, b) => a - b);
  const rowOf = new Map<number, number>(allGens.map((g, i): [number, number] => [g, i]));
  const rowCount = allGens.length;

  const membersOf = (tree: Tree): Person[] =>
    family.people.filter((p) => {
      if (!inTreeAt(p, tree.id, act)) return false;
      if (p.fake) return gens.has(p.generation);
      return isVisible(p, act);
    });

  // Measure every shown tree first: a per-row width (0 where the tree has
  // nobody in that generation) plus the people in each row.
  const measured: Measured[] = [];
  for (const tree of family.trees) {
    if (!shown.has(tree.id)) continue;
    const members = membersOf(tree);
    if (members.length === 0) continue;

    const byGen = new Map<number, Person[]>();
    for (const p of members) {
      const group = byGen.get(p.generation);
      if (group) group.push(p);
      else byGen.set(p.generation, [p]);
    }

    const rows = new Map<number, Row>();
    for (const [gen, group] of byGen) {
      const r = rowOf.get(gen);
      if (r === undefined) continue;
      const entries = group
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((person): RowEntry => ({ person, width: nodeWidth(person, act) }));
      const total =
        entries.reduce((sum, entry) => sum + entry.width, 0) +
        Math.max(0, entries.length - 1) * COL_GAP;
      rows.set(r, { entries, total });
    }
    const treeWidth = Math.max(0, ...[...rows.values()].map((row) => row.total));
    measured.push({ tree, rows, treeWidth });
  }

  // Place the trees left to right. The first tree's left edge sits at PAD_X;
  // each later tree is pushed right by the tightest offset that keeps every row
  // clear of the previous tree's matching row.
  const panels: Panel[] = [];
  const placed: Placed[] = []; // { center, rows } for every tree already positioned
  let rightEdge = PAD_X;

  for (const { tree, rows, treeWidth } of measured) {
    // The rightmost requirement over every already-placed tree, never so far
    // left that the tree reaches back past the page margin. A tree with no row
    // in common with another is only constrained by that tree's centre, so a
    // much wider tree could otherwise reach back off the edge of the SVG.
    const center = placed.reduce((acc, other) => {
      let offset = 0;
      for (const [r, row] of rows) {
        const otherRow = other.rows.get(r);
        if (otherRow) {
          offset = Math.max(offset, (otherRow.total + row.total) / 2 + treeMargin);
        }
      }
      return Math.max(acc, other.center + offset);
    }, PAD_X + treeWidth / 2);

    const instances: Instance[] = [];
    for (const [r, row] of rows) {
      let x = center - row.total / 2;
      for (const { person, width } of row.entries) {
        instances.push({
          person,
          tree,
          x: x + width / 2,
          y: PAD_TOP + r * ROW_H,
          width,
          photoCount: visiblePhotos(person, act).length,
        });
        x += width + COL_GAP;
      }
    }

    const rowIndices = [...rows.keys()];
    const topRow = Math.min(...rowIndices);
    const bottomRow = Math.max(...rowIndices);

    panels.push({
      tree,
      instances,
      byPerson: new Map<string, Instance>(
        instances.map((i): [string, Instance] => [i.person.id, i])
      ),
      center,
      act,
      x: center - treeWidth / 2,
      y: PAD_TOP + topRow * ROW_H - NODE_H / 2,
      width: treeWidth,
      height: (bottomRow - topRow) * ROW_H + NODE_H,
    });

    rightEdge = Math.max(rightEdge, center + treeWidth / 2);
    placed.push({ center, rows });
  }

  const width = panels.length ? rightEdge + PAD_X : PAD_X * 2;
  const height = panels.length
    ? PAD_TOP + (rowCount - 1) * ROW_H + NODE_H / 2 + PAD_BOTTOM
    : PAD_TOP + PAD_BOTTOM;
  return { width, height, panels, act };
}
