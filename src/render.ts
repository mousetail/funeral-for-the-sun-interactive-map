// Rendering: turn a laid-out family into an SVG string, plus the legend HTML.
//
// Portraits are not embedded here. The SVG references a single sprite sheet
// built by `scripts/build-sprites.mjs`; `renderSvg` is handed a `sprite` object
// describing that sheet (see `renderSvg` for its shape).

import { PHOTO_D, PHOTO_OVERLAP, PLATE_H, CORNER_RADIUS } from "./geometry.js";
import type { Point } from "./geometry.js";
import { visiblePhotos, visibleNames, isVisible } from "./visibility.js";
import { photoKey } from "./photos.js";
import { buildStrokes } from "./strokes.js";
import type { Stroke } from "./strokes.js";
import { applyBridges } from "./crossings.js";
import { RELATIONSHIP_TYPES, isTreeRelationshipType } from "./relationship-types.js";
import type { Family } from "./parse.js";
import type { Instance, Layout } from "./layout.js";

export const COLORS = {
  page: "#f6efe1",
  ink: "#3a2417",
  plate: "#4a2f1d",
  plateEdge: "#2a1a0f",
  plateText: "#f6efe1",
  band: "#ffffff",
};

// One portrait's rectangle within the shared sprite sheet.
export interface SpriteCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

// The sprite sheet a `renderSvg` call draws portraits from.
export interface Sprite {
  url: string;
  width: number;
  height: number;
  cells: Map<string, SpriteCell>;
}

// The JSON form of a sprite sheet, as written by `scripts/build-sprites.mjs` and
// loaded by the page. It mirrors `Sprite` but stores the sheet as an image path
// and the cells as a plain object keyed by `photoKey`.
export type SpriteManifest = Omit<Sprite, "url" | "cells"> & {
  image: string;
  cells: Record<string, SpriteCell>;
};

export function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Draw one person's portraits and name plate. Each portrait is a nested <svg>
// whose viewBox is the portrait's cell of the shared sprite sheet and which is
// scaled with `preserveAspectRatio="slice"`, so the cell fills the square and is
// centre-cropped if its aspect ratio differs.
function renderNode(
  inst: Instance,
  cells: SpriteCell[],
  sprite: Sprite | null,
  act: number
): string {
  const person = inst.person;
  const cx = inst.x;
  const plateTop = inst.y + PHOTO_D - PHOTO_OVERLAP;
  const plateX = cx - inst.width / 2;
  const parts: string[] = [];

  const names = visibleNames(person.names, act);
  const primary = names[0]?.name ?? person.id;
  const aka = names.slice(1).map((n) => n.name);
  const hasAka = aka.length > 0;

  // A transparent hit area covering the whole node, so a click anywhere on the
  // portraits or the plate opens the person's sidebar. It sits behind the
  // visible parts, which capture their own clicks but belong to the same group.
  parts.push(
    `<rect class="node-hit" x="${plateX}" y="${inst.y}" width="${inst.width}" ` +
      `height="${PHOTO_D - PHOTO_OVERLAP + PLATE_H}" fill="transparent"/>`
  );

  let x = cx - (cells.length * PHOTO_D) / 2;

  if (sprite !== null) {
    for (const cell of cells) {
      parts.push(
        `<svg x="${x}" y="${inst.y}" width="${PHOTO_D}" height="${PHOTO_D}" ` +
          `viewBox="${cell.x} ${cell.y} ${cell.w} ${cell.h}" preserveAspectRatio="xMidYMid slice">` +
          `<image x="0" y="0" width="${sprite.width}" height="${sprite.height}" xlink:href="${sprite.url}"/>` +
          `</svg>`
      );
      x += PHOTO_D;
    }
  }

  parts.push(
    `<rect class="node-plate" x="${plateX}" y="${plateTop}" width="${inst.width}" height="${PLATE_H}" rx="9" ` +
      `fill="${COLORS.plate}" stroke="${COLORS.plateEdge}" stroke-width="1.5"/>`
  );

  const primaryY = plateTop + (hasAka ? 24 : 34);
  parts.push(
    `<text class="node-name" x="${cx}" y="${primaryY}" text-anchor="middle" ` +
      `font-size="15" fill="${COLORS.plateText}">${esc(primary)}</text>`
  );
  if (hasAka) {
    parts.push(
      `<text class="node-aka" x="${cx}" y="${plateTop + 43}" text-anchor="middle" ` +
        `font-style="italic" font-size="11" fill="#c9b79c">a.k.a. ${esc(aka.join(", "))}</text>`
    );
  }

  return (
    `<g class="node" data-person-id="${esc(person.id)}" role="button" tabindex="0" ` +
      `aria-label="${esc(primary)}">\n${parts.join("\n")}\n</g>`
  );
}

// Trees get no background band: they are packed tightly enough that their
// bounding boxes overlap, so a band would be misleading. Only the section label
// is drawn, centred above each tree's top row.
function renderTreeLabels(layout: Layout): string {
  const parts: string[] = [];
  for (const panel of layout.panels) {
    const { tree, center, y } = panel;
    const label = visibleNames(tree.labels, panel.act)[0]?.name ?? tree.id;
    parts.push(
      `<text class="tree-label" x="${center}" y="${y - 14}" text-anchor="middle" ` +
        `font-size="18" font-style="italic" fill="#6b563c">${esc(label)}</text>`
    );
  }
  return parts.join("\n");
}

// Render a polyline as a path whose interior corners are rounded with circular
// arcs of the given radius (clamped to half the shorter adjacent segment).
export function polylinePath(points: Point[], radius: number): string {
  const first = points[0];
  if (first === undefined || points.length < 2) return "";
  let d = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    if (prev === undefined || cur === undefined || next === undefined) continue;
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
  if (last !== undefined) {
    d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  }
  return d;
}

function renderLines(strokes: Stroke[]): string {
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
export function renderLegendHtml(family: Family): string {
  // Only the types drawn on the tree appear in the legend; sidebar-only types
  // (e.g. "killed") are described in the sidebar itself.
  const rows = RELATIONSHIP_TYPES.filter(isTreeRelationshipType).map((id) => {
    const style = family.relationshipTypes[id];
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

function renderTitle(family: Family): string {
  const x = 40;
  const y = 40;
  const w = 430;
  const h = family.subtitle ? 96 : 76;
  const parts = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${COLORS.plate}" stroke="${COLORS.plateEdge}" stroke-width="2"/>`,
    `<text class="tree-title" x="${x + 24}" y="${y + 44}" font-size="26" ` +
      `fill="${COLORS.plateText}">${esc(family.title)}</text>`,
  ];
  if (family.subtitle) {
    parts.push(
      `<text class="tree-subtitle" x="${x + 24}" y="${y + 74}" font-style="italic" ` +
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
export function renderSvg(
  family: Family,
  layout: Layout,
  sprite: Sprite | null
): string {
  const act = layout.act;
  const strokes = applyBridges(buildStrokes(family, layout));
  const nodes: string[] = [];
  const missing = new Set<string>();
  for (const panel of layout.panels) {
    for (const inst of panel.instances) {
      if (inst.person.fake) continue;
      const cells: SpriteCell[] = [];
      if (sprite !== null) {
        for (const photo of visiblePhotos(inst.person, act)) {
          const cell = sprite.cells.get(photoKey(photo.name));
          if (cell !== undefined) cells.push(cell);
          else missing.add(photo.name);
        }
      }
      nodes.push(renderNode(inst, cells, sprite, act));
    }
  }
  // Only warn when a sprite sheet was supplied but a specific portrait is
  // absent; a null sprite just means the sheet has not loaded yet.
  if (sprite !== null && missing.size > 0) {
    console.warn(
      "Missing portraits (run `npm run sprites`): " + [...missing].join(", ")
    );
  }

  const realPeople = family.people.filter((p) => !p.fake && isVisible(p, act)).length;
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
