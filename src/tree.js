// Pure family-tree logic: parse a YAML document, lay it out, and render it to
// an SVG string. This module has no Node or DOM dependencies, so it runs both
// in the browser (bundled by Vite) and under `node --test`.
//
// Portraits are not embedded here. The SVG references a single sprite sheet
// built by `scripts/build-sprites.mjs`; `renderSvg` is handed a `sprite` object
// describing that sheet (see `renderSvg` for its shape).

import { load as parseYaml } from "js-yaml";

// ---------------------------------------------------------------------------
// Parsing / normalisation
// ---------------------------------------------------------------------------

// Turn a `names` value into a list. Accepts a list, or a single string that
// may contain "A.K.A." separators.
export function normalizeNames(names) {
  if (Array.isArray(names)) {
    return names.map((n) => String(n).trim()).filter(Boolean);
  }
  if (typeof names === "string") {
    return names
      .split(/\s+a\.?k\.?a\.?\s+/i)
      .map((n) => n.trim())
      .filter(Boolean);
  }
  return [];
}

// Validate and fill in defaults for a parsed YAML document.
export function normalizeFamily(raw) {
  if (!raw || typeof raw !== "object") {
    throw new Error("family file must contain a YAML mapping");
  }

  const relationshipTypes = raw.relationshipTypes ?? {};
  for (const [key, value] of Object.entries(relationshipTypes)) {
    if (!value || !value.color) {
      throw new Error(`relationship type "${key}" is missing a color`);
    }
  }

  const trees = (raw.trees ?? []).map((tree, index) => {
    if (!tree.id) throw new Error(`tree #${index + 1} is missing an id`);
    return {
      id: tree.id,
      label: tree.label ?? tree.id,
      color: tree.color ?? "#eeeeee",
      index,
    };
  });
  const treeById = new Map(trees.map((t) => [t.id, t]));

  const people = (raw.people ?? []).map((person, index) => {
    if (!person.id) throw new Error(`person #${index + 1} is missing an id`);
    const personTrees = person.trees ?? [];
    for (const treeId of personTrees) {
      if (!treeById.has(treeId)) {
        throw new Error(`person "${person.id}" references unknown tree "${treeId}"`);
      }
    }
    const names = normalizeNames(person.names);
    return {
      id: person.id,
      names,
      // A person with no name is "fake": they are never drawn, but they still
      // reserve a column in their row so a line routed through them crosses the
      // generation in clear space (see buildStrokes).
      fake: names.length === 0,
      generation: Number.isFinite(person.generation) ? person.generation : 0,
      order: Number.isFinite(person.order) ? person.order : index,
      trees: personTrees,
      photos: person.photos ?? []
    };
  });
  const personById = new Map(people.map((p) => [p.id, p]));

  const relationships = (raw.relationships ?? []).map((rel, index) => {
    if (!relationshipTypes[rel.type]) {
      throw new Error(`relationship #${index + 1} has unknown type "${rel.type}"`);
    }
    if (!personById.has(rel.from)) {
      throw new Error(`relationship #${index + 1} references unknown person "${rel.from}"`);
    }
    if (!personById.has(rel.to)) {
      throw new Error(`relationship #${index + 1} references unknown person "${rel.to}"`);
    }
    return { type: rel.type, from: rel.from, to: rel.to };
  });

  return {
    title: raw.title ?? "Family Tree",
    subtitle: raw.subtitle ?? "",
    treeMargin: Number.isFinite(raw.treeMargin) ? raw.treeMargin : DEFAULT_TREE_MARGIN,
    relationshipTypes,
    trees,
    treeById,
    people,
    personById,
    relationships,
  };
}

// Parse a YAML string into a normalised family. Shared by the browser entry
// point and the Node-side helpers.
export function parseFamily(text) {
  return normalizeFamily(parseYaml(text));
}

// ---------------------------------------------------------------------------
// Photo resolution
// ---------------------------------------------------------------------------

// Reduce a name to a comparison key: lowercase, accent-stripped.
export function photoKey(name) {
  return String(name)
    .toLowerCase()
    .normalize("NFD");
}

// Recover the original asset name from an imported filename such as
// "panfilovasconcelos.png-<hash>.s3tc.png" -> "panfilovasconcelos".
export function baseNameOf(file) {
  const match = file.match(/^(.*)\.png-[0-9a-f]+(?:\.s3tc)?\.png$/i);
  if (match) return match[1];
  return file.replace(/\.(png|ctex)$/i, "");
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

// Node geometry (in SVG user units).
const NODE_W = 190; // minimum plate width
const PLATE_H = 56; // plate height
const PHOTO_D = 70; // portrait diameter
const PHOTO_OVERLAP = 16; // how far the plate tucks under the portrait
const PHOTO_PAD = 24; // extra plate width beyond the portraits
const NODE_H = PHOTO_D - PHOTO_OVERLAP + PLATE_H;
const COL_GAP = 50; // horizontal gap between nodes in a row
const ROW_H = 200; // vertical spacing between generations
const PAD_X = 90;
const PAD_TOP = 280; // room for the title and legend above the trees
const PAD_BOTTOM = 90;
const DEFAULT_TREE_MARGIN = 75; // extra gap added between neighbouring trees
const BUS_STAGGER = 16; // vertical offset between buses sharing one rail
const CORNER_RADIUS = 16; // arc radius where a bus turns a corner
const ADOPTION_DX = 12; // adoption rails are nudged right ...
const ADOPTION_DY = 14; // ... and down so they clear the parent lines
const FAKE_W = 0; // a fake person reserves only a thin column for its line

// Draw order: higher priority is drawn on top and stays continuous, while
// lower-priority lines get a gap where they cross it.
const PRIORITY = { parent: 0, adoption: 1, ancestors: 2, lovers: 3, marriage: 4 };

// A person's plate is at least NODE_W wide, but grows to fit their portraits.
// A fake person is invisible, so it only reserves a thin column for the line
// that passes through it.
function nodeWidth(person) {
  if (person.fake) return FAKE_W;
  return Math.max(NODE_W, person.photos.length * PHOTO_D + PHOTO_PAD);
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
// Returns { width, height, panels }, where each panel carries its own node
// instances (with absolute x/y) and its bounding box.
export function computeLayout(family, options = {}) {
  const treeMargin = options.treeMargin ?? family.treeMargin ?? DEFAULT_TREE_MARGIN;
  // One global generation grid, shared by every tree.
  const allGens = [
    ...new Set(
      family.people.filter((p) => p.trees.length > 0).map((p) => p.generation)
    ),
  ].sort((a, b) => a - b);
  const rowOf = new Map(allGens.map((g, i) => [g, i]));
  const rowCount = allGens.length;

  // Measure every tree first: a per-row width (0 where the tree has nobody in
  // that generation) plus the people in each row.
  const measured = [];
  for (const tree of family.trees) {
    const members = family.people.filter((p) => p.trees.includes(tree.id));
    if (members.length === 0) continue;

    const byGen = new Map();
    for (const p of members) {
      if (!byGen.has(p.generation)) byGen.set(p.generation, []);
      byGen.get(p.generation).push(p);
    }

    const rows = new Array(rowCount).fill(null);
    const rowWidths = new Array(rowCount).fill(0);
    for (const [gen, group] of byGen) {
      const r = rowOf.get(gen);
      const people = group.slice().sort((a, b) => a.order - b.order);
      const widths = people.map(nodeWidth);
      const total =
        widths.reduce((s, w) => s + w, 0) + Math.max(0, people.length - 1) * COL_GAP;
      rows[r] = { people, widths, total };
      rowWidths[r] = total;
    }
    const treeWidth = Math.max(...rowWidths);
    measured.push({ tree, rows, rowWidths, treeWidth });
  }

  // Place the trees left to right. The first tree's left edge sits at PAD_X;
  // each later tree is pushed right by the tightest offset that keeps every row
  // clear of the previous tree's matching row.
  const panels = [];
  const placed = []; // { center, rowWidths } for every tree already positioned
  let rightEdge = PAD_X;

  for (const { tree, rows, rowWidths, treeWidth } of measured) {
    let center;
    if (placed.length === 0) {
      center = PAD_X + treeWidth / 2;
    } else {
      // A tree can collide with ANY tree already placed, not only the one
      // immediately to its left: trees with disjoint generations may share a
      // centre, so a later tree can reach back past its neighbour. Clear every
      // placed tree on the rows they share and take the rightmost requirement.
      center = -Infinity;
      for (const other of placed) {
        let offset = 0;
        for (let r = 0; r < rowWidths.length; r++) {
          if (other.rowWidths[r] > 0 && rowWidths[r] > 0) {
            offset = Math.max(
              offset,
              (other.rowWidths[r] + rowWidths[r]) / 2 + treeMargin
            );
          }
        }
        center = Math.max(center, other.center + offset);
      }
    }

    const instances = [];
    rows.forEach((row, r) => {
      if (!row) return;
      let x = center - row.total / 2;
      row.people.forEach((p, i) => {
        const width = row.widths[i];
        instances.push({
          person: p,
          tree,
          x: x + width / 2,
          y: PAD_TOP + r * ROW_H,
          width,
        });
        x += width + COL_GAP;
      });
    });

    const topRow = rowWidths.findIndex((w) => w > 0);
    const bottomRow =
      rowWidths.length - 1 - [...rowWidths].reverse().findIndex((w) => w > 0);

    panels.push({
      tree,
      instances,
      byPerson: new Map(instances.map((i) => [i.person.id, i])),
      center,
      x: center - treeWidth / 2,
      y: PAD_TOP + topRow * ROW_H - NODE_H / 2,
      width: treeWidth,
      height: (bottomRow - topRow) * ROW_H + NODE_H,
    });

    rightEdge = Math.max(rightEdge, center + treeWidth / 2);
    placed.push({ center, rowWidths });
  }

  const width = panels.length ? rightEdge + PAD_X : PAD_X * 2;
  const height = panels.length
    ? PAD_TOP + (rowCount - 1) * ROW_H + NODE_H / 2 + PAD_BOTTOM
    : PAD_TOP + PAD_BOTTOM;
  return { width, height, panels };
}

// ---------------------------------------------------------------------------
// Relationship geometry
// ---------------------------------------------------------------------------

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

// Vertical offset from a node's top to the middle of its name plate. A bridge
// has no plate, but it still connects at this height so a horizontal segment
// and a vertical one meet at a single point and can be joined with an arc.
const NAME_TAG_DY = PHOTO_D - PHOTO_OVERLAP + PLATE_H / 2;

// How far above the name plate a line from the top stops when the person has no
// portrait: with no photo the top of the node is empty, so the line reaches down
// to just short of the plate instead of ending in mid-air.
const NO_PHOTO_GAP = 4;

// One point along a path: a real person, a bridge, or the midpoint between two
// co-parents where a parent line originates.
function stopOf(inst) {
  return {
    x: inst.x,
    y: inst.y,
    gen: inst.person.generation,
    width: inst.person.fake ? 0 : inst.width,
    kind: inst.person.fake ? "bridge" : "person",
    photo: !inst.person.fake && inst.person.photos.length > 0,
  };
}

// Where a line meets a stop. `dir` is "down" (the line leaves the bottom of the
// node), "up" (it leaves the top) or "flat" (a same-generation link, which runs
// at name-plate height). Bridges always connect at name-plate height.
function stopPoint(stop, dir) {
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
function parentSetOf(family, panel, childId) {
  const parents = family.relationships
    .filter((r) => r.type === "parent" && r.to === childId && panel.byPerson.has(r.from))
    .map((r) => r.from);
  return [...new Set(parents)].sort();
}

// Two relationships share an "edge" when they are the same link between the
// same stops. Parent links from a whole parent set to one child are one edge (a
// co-parent pair is drawn as a single line from between the parents), so they
// are keyed by the child and its parent set; every other relationship is its
// own edge.
function edgeKey(family, panel, relIndex) {
  const rel = family.relationships[relIndex];
  if (rel.type === "parent") {
    return `parent:${rel.to}:${parentSetOf(family, panel, rel.to).join("|")}`;
  }
  return `rel:${relIndex}`;
}

// The next edge of the chain leaving `bridgeId`, given the edge we arrived on.
function nextEdge(family, panel, bridgeId, incomingKey) {
  const groups = new Map();
  family.relationships.forEach((rel, i) => {
    if (rel.from !== bridgeId && rel.to !== bridgeId) return;
    const key = edgeKey(family, panel, i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const others = [...groups.keys()].filter((k) => k !== incomingKey);
  if (others.length !== 1) return null;
  return groups.get(others[0])[0];
}

// The stops of the line owned by relationship `relIndex` in `panel`, or null if
// this relationship does not own a line (it starts at a bridge, or a co-parent
// already owns the same line). The result is { start, waypoints, end }, each a
// stop, with consecutive stops at most one generation apart.
export function getWaypoints(family, panel, relIndex) {
  const rel = family.relationships[relIndex];
  const inst = (id) => panel.byPerson.get(id);
  if (!inst(rel.from) || !inst(rel.to)) return null;
  if (inst(rel.from).person.fake) return null; // a bridge never starts a line

  // Walk the chain of bridges from `rel.to` to the next real person.
  const bridges = [];
  const keys = [edgeKey(family, panel, relIndex)];
  let current = rel.to;
  let prevKey = keys[0];
  const seen = new Set([rel.from, rel.to]);
  while (inst(current).person.fake) {
    bridges.push(inst(current));
    const next = nextEdge(family, panel, current, prevKey);
    if (next === null) return null;
    const nextRel = family.relationships[next];
    const other = nextRel.from === current ? nextRel.to : nextRel.from;
    if (seen.has(other)) return null;
    seen.add(other);
    const key = edgeKey(family, panel, next);
    keys.push(key);
    prevKey = key;
    current = other;
  }

  // The chain is owned by its lowest-numbered relationship that starts at a
  // real person, so a chain written in either direction is drawn once.
  const keySet = new Set(keys);
  let owner = Infinity;
  family.relationships.forEach((r, i) => {
    if (!inst(r.from)) return;
    if (keySet.has(edgeKey(family, panel, i)) && !inst(r.from).person.fake) {
      owner = Math.min(owner, i);
    }
  });
  if (relIndex !== owner) return null;

  // A parent line with a co-parent starts between the two parents.
  let start;
  if (rel.type === "parent") {
    const parents = parentSetOf(family, panel, rel.to);
    if (parents.length > 1) {
      const insts = parents.map(inst);
      start = {
        x: insts.reduce((s, p) => s + p.x, 0) / insts.length,
        y: Math.max(...insts.map((p) => p.y)),
        gen: insts[0].person.generation,
        width: 0,
        kind: "coparent",
        photo: true,
      };
    } else {
      start = stopOf(inst(rel.from));
    }
  } else {
    start = stopOf(inst(rel.from));
  }

  return {
    start,
    waypoints: bridges.map(stopOf),
    end: stopOf(inst(current)),
  };
}

// Append a point to a polyline, skipping a point that repeats the previous one
// and folding away a point that lies on the straight line between its
// neighbours (a collinear vertex would otherwise be rounded into a bulge).
function appendPoint(points, p) {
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
export function buildStrokes(family, layout) {
  const strokes = [];
  const push = (points, type) => {
    const style = family.relationshipTypes[type];
    strokes.push({
      points,
      type,
      color: style.color,
      dash: !!style.dashed,
      priority: PRIORITY[type] ?? 0,
    });
  };

  for (const panel of layout.panels) {
    // 1. Every relationship that owns a line, as a list of stops.
    const paths = [];
    family.relationships.forEach((rel, i) => {
      const wp = getWaypoints(family, panel, i);
      if (wp) paths.push({ rel, stops: [wp.start, ...wp.waypoints, wp.end] });
    });

    // 2. Split each path into segments; collect the generation-crossing ones so
    //    they can share rails.
    const busSegments = [];
    for (const path of paths) {
      const dx = path.rel.type === "adoption" ? ADOPTION_DX : 0;
      const dy = path.rel.type === "adoption" ? ADOPTION_DY : 0;
      path.segments = [];
      for (let i = 0; i < path.stops.length - 1; i++) {
        const a = path.stops[i];
        const b = path.stops[i + 1];
        if (a.gen === b.gen) {
          path.segments.push({ kind: "flat", a, b });
        } else {
          const seg = { kind: "bus", a, b, type: path.rel.type, dx, dy };
          if (a.gen < b.gen) {
            seg.up = stopPoint(a, "down");
            seg.down = stopPoint(b, "up");
          } else {
            seg.up = stopPoint(b, "down");
            seg.down = stopPoint(a, "up");
          }
          seg.downGen = Math.max(a.gen, b.gen);
          path.segments.push(seg);
          busSegments.push(seg);
        }
      }
    }

    // 3. Group segments that share a rail, then push overlapping rails onto
    //    separate lanes so two families never merge into one ambiguous line.
    const groups = new Map();
    for (const seg of busSegments) {
      const key = `${seg.up.x.toFixed(1)}|${seg.up.y.toFixed(1)}|${seg.downGen}|${seg.type}`;
      if (!groups.has(key)) groups.set(key, { up: seg.up, downs: [], type: seg.type });
      groups.get(key).downs.push(seg.down);
    }
    const groupList = [...groups.values()];
    for (const g of groupList) {
      const xs = [g.up.x, ...g.downs.map((d) => d.x)];
      g.railMin = Math.min(...xs);
      g.railMax = Math.max(...xs);
      g.baseY = (g.up.y + Math.min(...g.downs.map((d) => d.y))) / 2;
    }
    const byBase = new Map();
    for (const g of groupList) {
      const key = Math.round(g.baseY);
      if (!byBase.has(key)) byBase.set(key, []);
      byBase.get(key).push(g);
    }
    for (const list of byBase.values()) {
      list.sort((a, b) => a.railMin - b.railMin);
      const laneEnds = [];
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
      const key = `${seg.up.x.toFixed(1)}|${seg.up.y.toFixed(1)}|${seg.downGen}|${seg.type}`;
      seg.railY = groups.get(key).busY + seg.dy;
    }

    // 4. Turn each path into one polyline, so the corners at its bridges are
    //    rounded and the line reads as a single connection.
    for (const path of paths) {
      const points = [];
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
export function segIntersect(a, b) {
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
export function splitStroke(stroke, cuts, gapPx = 6) {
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

  const ranges = [];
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
function pointAtLength(points, cum, s) {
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
function sliceStroke(points, cum, a, b) {
  const out = [pointAtLength(points, cum, a)];
  for (let i = 1; i < points.length - 1; i++) {
    if (cum[i] > a + 1e-6 && cum[i] < b - 1e-6) out.push({ ...points[i] });
  }
  out.push(pointAtLength(points, cum, b));
  return out;
}

// Every { segIndex, t } where stroke `a` crosses stroke `b`.
function strokeIntersections(a, b) {
  const cuts = [];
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
export function applyBridges(strokes) {
  const cutsPerStroke = strokes.map(() => []);
  for (let i = 0; i < strokes.length; i++) {
    for (let j = i + 1; j < strokes.length; j++) {
      const a = strokes[i];
      const b = strokes[j];
      const target = a.priority < b.priority ? i : j;
      const other = target === i ? j : i;
      cutsPerStroke[target].push(...strokeIntersections(strokes[target], strokes[other]));
    }
  }
  const out = [];
  for (let i = 0; i < strokes.length; i++) {
    out.push(...splitStroke(strokes[i], cutsPerStroke[i]));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const COLORS = {
  page: "#f6efe1",
  ink: "#3a2417",
  plate: "#4a2f1d",
  plateEdge: "#2a1a0f",
  plateText: "#f6efe1",
  band: "#ffffff",
};

function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Draw one person's portraits and name plate. Each portrait is a nested <svg>
// that shows just its cell of the shared sprite sheet, cropped to a square the
// same way the old per-image `preserveAspectRatio="slice"` did.
function renderNode(inst, cells, sprite) {
  const person = inst.person;
  const cx = inst.x;
  const plateTop = inst.y + PHOTO_D - PHOTO_OVERLAP;
  const plateX = cx - inst.width / 2;
  const parts = [];

  let x = cx - (cells.length * PHOTO_D) / 2;

  for (const cell of cells) {
    parts.push(
      `<svg x="${x}" y="${inst.y}" width="${PHOTO_D}" height="${PHOTO_D}" ` +
        `viewBox="${cell.x} ${cell.y} ${cell.w} ${cell.h}" preserveAspectRatio="xMidYMid slice">` +
        `<image x="0" y="0" width="${sprite.width}" height="${sprite.height}" xlink:href="${sprite.url}"/>` +
        `</svg>`
    );
    x += PHOTO_D;
  }

  parts.push(
    `<rect x="${plateX}" y="${plateTop}" width="${inst.width}" height="${PLATE_H}" rx="9" ` +
      `fill="${COLORS.plate}" stroke="${COLORS.plateEdge}" stroke-width="1.5"/>`
  );

  const primary = person.names[0] ?? person.id;
  const aka = person.names.slice(1);
  const hasAka = aka.length > 0;
  const primaryY = plateTop + (hasAka ? 24 : 34);
  parts.push(
    `<text x="${cx}" y="${primaryY}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" ` +
      `font-size="15" fill="${COLORS.plateText}">${esc(primary)}</text>`
  );
  if (hasAka) {
    parts.push(
      `<text x="${cx}" y="${plateTop + 43}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" ` +
        `font-style="italic" font-size="11" fill="#c9b79c">a.k.a. ${esc(aka.join(", "))}</text>`
    );
  }

  return parts.join("\n");
}

// Trees no longer get a background band: once the trees are packed tightly
// their bounding boxes overlap, so a band would be misleading. Only the section
// label is drawn, centred above each tree's top row.
function renderTreeLabels(layout) {
  const parts = [];
  for (const panel of layout.panels) {
    const { tree, center, y } = panel;
    parts.push(
      `<text x="${center}" y="${y - 14}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" ` +
        `font-size="18" font-style="italic" fill="#6b563c">${esc(tree.label)}</text>`
    );
  }
  return parts.join("\n");
}

// Render a polyline as a path whose interior corners are rounded with circular
// arcs of the given radius (clamped to half the shorter adjacent segment).
function polylinePath(points, radius) {
  if (points.length < 2) return "";
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    const d1 = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const d2 = Math.hypot(next.x - cur.x, next.y - cur.y);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 0.5) {
      d += ` L ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
      continue;
    }
    const ux = (cur.x - prev.x) / d1;
    const uy = (cur.y - prev.y) / d1;
    const vx = (next.x - cur.x) / d2;
    const vy = (next.y - cur.y) / d2;
    const sweep = ux * vy - uy * vx > 0 ? 1 : 0;
    d += ` L ${(cur.x - ux * r).toFixed(1)} ${(cur.y - uy * r).toFixed(1)}`;
    d += ` A ${r.toFixed(1)} ${r.toFixed(1)} 0 0 ${sweep} ${(cur.x + vx * r).toFixed(1)} ${(cur.y + vy * r).toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

function renderLines(strokes) {
  return strokes
    .map((s) => {
      const dash = s.dash ? ` stroke-dasharray="2 7"` : "";
      return (
        `<path d="${polylinePath(s.points, CORNER_RADIUS)}" fill="none" ` +
        `stroke="${s.color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"${dash}/>`
      );
    })
    .join("\n");
}

// The legend is plain HTML, injected into the page by the browser entry point.
export function renderLegendHtml(family) {
  const entries = Object.entries(family.relationshipTypes);
  const rows = entries.map(([, style]) => {
    const dash = style.dashed ? ` stroke-dasharray="2 7" stroke-linecap="round"` : ` stroke-linecap="round"`;
    return `    <li class="legend-item">
` +
      `      <svg class="legend-swatch" width="42" height="12" viewBox="0 0 42 12" aria-hidden="true">` +
      `<line x1="1" y1="6" x2="41" y2="6" stroke="${style.color}" stroke-width="3"${dash}/></svg>
` +
      `      <span>${esc(style.label)}</span>
` +
      `    </li>`;
  }).join("\n");
  return `<aside class="legend" aria-label="Legend">
` +
    `  <h2>Legend</h2>
` +
    `  <ul>
${rows}
  </ul>
` +
    `</aside>`;
}

function renderTitle(family) {
  const x = 40;
  const y = 40;
  const w = 430;
  const h = family.subtitle ? 96 : 76;
  const parts = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${COLORS.plate}" stroke="${COLORS.plateEdge}" stroke-width="2"/>`,
    `<text x="${x + 24}" y="${y + 44}" font-family="Georgia, 'Times New Roman', serif" font-size="26" ` +
      `fill="${COLORS.plateText}">${esc(family.title)}</text>`,
  ];
  if (family.subtitle) {
    parts.push(
      `<text x="${x + 24}" y="${y + 74}" font-family="Georgia, 'Times New Roman', serif" font-style="italic" ` +
        `font-size="14" fill="#c9b79c">${esc(family.subtitle)}</text>`
    );
  }
  return parts.join("\n");
}

// Render the whole diagram to an SVG string.
//
// `sprite` describes the portrait sprite sheet built by
// `scripts/build-sprites.mjs`:
//   { url, width, height, cells: Map<photoKey, { x, y, w, h }> }
// It may be null (or have an empty `cells` map) when the sheet has not been
// built yet; the tree then renders without portraits.
export function renderSvg(family, layout, sprite) {
  const strokes = applyBridges(buildStrokes(family, layout));
  const nodes = [];
  const missing = new Set();
  for (const panel of layout.panels) {
    for (const inst of panel.instances) {
      if (inst.person.fake) continue;
      const cells = [];
      for (const name of inst.person.photos) {
        const cell = sprite?.cells?.get(photoKey(name));
        if (cell) cells.push(cell);
        else missing.add(name);
      }
      nodes.push(renderNode(inst, cells, sprite));
    }
  }
  // Only warn when a sprite sheet was supplied but a specific portrait is
  // absent; a null sprite just means the sheet has not loaded yet.
  if (sprite && missing.size > 0) {
    console.warn(
      "Missing portraits (run `npm run sprites`): " + [...missing].join(", ")
    );
  }

  const realPeople = family.people.filter((p) => !p.fake).length;
  const desc =
    (family.subtitle ? family.subtitle + ". " : "") +
    `Family tree diagram with ${realPeople} people.`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
      `width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" ` +
      `role="img" aria-labelledby="tree-title tree-desc">`,
    `<title id="tree-title">${esc(family.title)}</title>`,
    `<desc id="tree-desc">${esc(desc)}</desc>`,
    `<rect width="${layout.width}" height="${layout.height}" fill="${COLORS.page}"/>`,
    renderTreeLabels(layout),
    renderLines(strokes),
    nodes.join("\n"),
    renderTitle(family),
    `</svg>`,
  ].join("\n");
}
