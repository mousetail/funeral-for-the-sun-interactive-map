/// <reference types="vite/client" />

// Browser entry point. Vite bundles this module and serves the page; the YAML
// is imported as raw text (so editing it reloads the page with no build step)
// and the portrait sprite sheet is fetched at runtime.

import yamlText from "../family.yaml?raw";
import { parseFamily } from "./parse.js";
import { computeLayout } from "./layout.js";
import { renderSvg, renderLegendHtml } from "./render.js";
import type { Sprite, SpriteCell } from "./render.js";
import type { Layout } from "./layout.js";
import "./style.css";

interface Point {
  x: number;
  y: number;
}

interface Viewer {
  resize: (width: number, height: number) => void;
  reset: () => void;
  fit: () => void;
}

interface SpriteManifest {
  image: string;
  width: number;
  height: number;
  cells: Record<string, SpriteCell>;
}

function requireElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error("missing element: " + selector);
  }
  return element;
}

const family = parseFamily(yamlText);
document.title = family.title;

const actSlider = document.querySelector<HTMLInputElement>("#act-slider");
const actValue = document.querySelector<HTMLOutputElement>("#act-value");
const actNameEl = document.querySelector<HTMLElement>("#act-name");
const actTip = document.querySelector<HTMLElement>("#act-tip");

// The name of an act, if one is defined for it.
function actNameFor(value: number): string {
  return family.actNames.get(value) ?? "";
}

function updateActLabel(): void {
  if (actValue) actValue.textContent = String(act);
  if (actNameEl) actNameEl.textContent = actNameFor(act);
}

// The act is mirrored into the URL hash (e.g. "#act=2") so a point in the story
// can be linked to and survives a reload.
function actFromHash(): number | null {
  const raw = new URLSearchParams(location.hash.replace(/^#/, "")).get("act");
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > family.maxAct) return null;
  return value;
}

function writeActToHash(): void {
  if (family.maxAct <= 1) return;
  try {
    history.replaceState(null, "", "#act=" + act);
  } catch { /* history unavailable */ }
}

// Current act on the slider. Act 1 shows only characters and portraits tagged
// with act 1; dragging right reveals later acts.
let act = actFromHash() ?? 1;
let sprite: Sprite | null = null;
let layout: Layout = computeLayout(family, { act, treeMargin: family.treeMargin });
let viewer: Viewer | null = null;

const spritePromise = loadSprite();

// Load the sprite sheet manifest if it has been built. When it is missing the
// tree still renders, just without portraits.
async function loadSprite(): Promise<Sprite | null> {
  try {
    const manifestUrl = new URL("sprites/manifest.json", document.baseURI);
    const response = await fetch(manifestUrl);
    if (!response.ok) {
      console.warn("No sprite manifest found; run `npm run sprites` to build portraits.");
      return null;
    }
    const manifest: SpriteManifest = await response.json();
    return {
      url: new URL(manifest.image, manifestUrl).href,
      width: manifest.width,
      height: manifest.height,
      cells: new Map(Object.entries(manifest.cells)),
    };
  } catch (error) {
    console.warn("Could not load the sprite manifest:", error);
    return null;
  }
}

// Recompute the layout for the current act and repaint. The whole tree is
// rebuilt because revealing an act both adds people and widens the portraits of
// people already on stage, so the packing changes.
function renderTree(): void {
  layout = computeLayout(family, { act, treeMargin: family.treeMargin });
  requireElement<HTMLElement>("#canvas").innerHTML = renderSvg(family, layout, sprite);
  if (viewer) viewer.resize(layout.width, layout.height);
}

// ---------------------------------------------------------------------------
// Pan / zoom viewer
// ---------------------------------------------------------------------------

function setupViewer(): Viewer {
  "use strict";

  let CONTENT_W = layout.width;
  let CONTENT_H = layout.height;
  const MIN_SCALE = 0.05;
  const MAX_SCALE = 8;
  const MARGIN = 24;

  const viewport = requireElement<HTMLElement>("#viewport");
  const canvas = requireElement<HTMLElement>("#canvas");
  const readout = requireElement<HTMLElement>("#readout");
  const hint = requireElement<HTMLElement>("#hint");

  let scale = 1;
  let tx = 0;
  let ty = 0;
  // Whether the view is currently fitted to the content (the last view command
  // was Fit). While it is, changing the act re-fits the new tree; otherwise the
  // camera keeps its position relative to the content's centre.
  let fitMode = false;

  function clampScale(value: number): number {
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
  }

  function apply(): void {
    canvas.style.transform =
      "translate(" + tx + "px, " + ty + "px) scale(" + scale + ")";
    readout.textContent = Math.round(scale * 100) + "%";
  }

  // Centre the content in the viewport, so the tree opens on its middle rather
  // than its top-left corner.
  function centerView(): void {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    tx = (vw - CONTENT_W * scale) / 2;
    ty = (vh - CONTENT_H * scale) / 2;
  }

  function reset(): void {
    scale = 1;
    fitMode = false;
    centerView();
    apply();
  }

  // Vertical space at the bottom taken up by the act slider (plus a margin), so
  // a fitted tree never hides behind it.
  function bottomInset(): number {
    const control = document.querySelector<HTMLElement>("#act-control");
    if (!control) return 0;
    const rect = control.getBoundingClientRect();
    if (rect.height === 0) return 0;
    const gap = parseFloat(getComputedStyle(control).bottom) || 0;
    return rect.height + gap + MARGIN;
  }

  function fit(): void {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const inset = bottomInset();
    const s = Math.min(
      (vw - MARGIN * 2) / CONTENT_W,
      (vh - MARGIN * 2 - inset) / CONTENT_H
    );
    scale = clampScale(s);
    fitMode = true;
    // Centre the tree in the area above the slider rather than the whole window.
    tx = (vw - CONTENT_W * scale) / 2;
    ty = (vh - inset - CONTENT_H * scale) / 2;
    apply();
  }

  // Zoom by a factor keeping the point (cx, cy) in viewport coordinates fixed.
  function zoomAt(cx: number, cy: number, factor: number): void {
    const next = clampScale(scale * factor);
    if (next === scale) return;
    fitMode = false;
    const k = next / scale;
    tx = cx - k * (cx - tx);
    ty = cy - k * (cy - ty);
    scale = next;
    apply();
  }

  function zoomCenter(factor: number): void {
    zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, factor);
  }

  // --- Pointer panning and pinch zooming ---
  const pointers = new Map<number, Point>();
  let pinchDist = 0;
  let lastMid: Point | null = null;

  function pointerList(): Point[] {
    return Array.from(pointers.values());
  }

  function distanceBetween(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function midpointOf(a: Point, b: Point): Point {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  viewport.addEventListener("pointerdown", function (event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    viewport.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) {
      viewport.classList.add("dragging");
    } else if (pointers.size === 2) {
      const pair = pointerList();
      pinchDist = distanceBetween(pair[0], pair[1]);
      lastMid = midpointOf(pair[0], pair[1]);
    }
    hideHint();
  });

  viewport.addEventListener("pointermove", function (event) {
    const previous = pointers.get(event.pointerId);
    if (previous === undefined) return;
    fitMode = false;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.size === 1) {
      tx += event.clientX - previous.x;
      ty += event.clientY - previous.y;
      apply();
    } else if (pointers.size === 2) {
      const pair = pointerList();
      const mid = midpointOf(pair[0], pair[1]);
      const dist = distanceBetween(pair[0], pair[1]);
      if (pinchDist > 0) {
        const rect = viewport.getBoundingClientRect();
        zoomAt(mid.x - rect.left, mid.y - rect.top, dist / pinchDist);
      }
      if (lastMid) {
        tx += mid.x - lastMid.x;
        ty += mid.y - lastMid.y;
        apply();
      }
      pinchDist = dist;
      lastMid = mid;
    }
  });

  function endPointer(event: PointerEvent): void {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (pointers.size < 2) {
      pinchDist = 0;
      lastMid = null;
    }
    if (pointers.size === 0) {
      viewport.classList.remove("dragging");
    }
  }

  viewport.addEventListener("pointerup", endPointer);
  viewport.addEventListener("pointercancel", endPointer);

  // --- Wheel zoom, anchored at the cursor ---
  viewport.addEventListener("wheel", function (event) {
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.0015;
    const factor = Math.exp(-event.deltaY * unit);
    zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
    hideHint();
  }, { passive: false });

  // --- Keyboard ---
  viewport.addEventListener("keydown", function (event) {
    const step = 60;
    switch (event.key) {
      case "ArrowLeft": fitMode = false; tx += step; break;
      case "ArrowRight": fitMode = false; tx -= step; break;
      case "ArrowUp": fitMode = false; ty += step; break;
      case "ArrowDown": fitMode = false; ty -= step; break;
      case "+":
      case "=": zoomCenter(1.2); break;
      case "-":
      case "_": zoomCenter(1 / 1.2); break;
      case "0": reset(); break;
      case "f":
      case "F": fit(); break;
      default: return;
    }
    event.preventDefault();
    apply();
    hideHint();
  });

  // --- Buttons ---
  requireElement<HTMLElement>("#zoom-in").addEventListener("click", function () {
    zoomCenter(1.25);
  });
  requireElement<HTMLElement>("#zoom-out").addEventListener("click", function () {
    zoomCenter(1 / 1.25);
  });
  requireElement<HTMLElement>("#zoom-fit").addEventListener("click", fit);
  requireElement<HTMLElement>("#zoom-reset").addEventListener("click", reset);

  // --- Hint ---
  const hintTimer = window.setTimeout(hideHint, 7000);
  function hideHint(): void {
    if (hint.classList.contains("hidden")) return;
    hint.classList.add("hidden");
    window.clearTimeout(hintTimer);
  }

  window.addEventListener("resize", function () {
    if (fitMode) fit();
    else apply();
  });

  reset();

  return {
    // The content box grows and shrinks as acts are revealed. When the view is
    // fitted, re-fit the new tree; otherwise keep the camera anchored on the
    // content's centre (rather than its top-left corner) so the tree grows and
    // shrinks around the middle of the screen.
    resize: function (width: number, height: number): void {
      const oldW = CONTENT_W;
      const oldH = CONTENT_H;
      CONTENT_W = width;
      CONTENT_H = height;
      if (fitMode) {
        fit();
      } else {
        tx += ((oldW - width) * scale) / 2;
        ty += ((oldH - height) * scale) / 2;
        apply();
      }
    },
    reset,
    fit,
  };
}

// ---------------------------------------------------------------------------
// Act slider
// ---------------------------------------------------------------------------

// Wire up the bottom slider. When nothing is tagged with a later act there is
// nothing to reveal, so the slider is shown disabled.
function setupActSlider(slider: HTMLInputElement): void {
  slider.min = "1";
  slider.max = String(family.maxAct);
  slider.value = String(act);
  slider.disabled = family.maxAct <= 1;
  updateActLabel();
  writeActToHash();

  // Tooltip that rides above the thumb while the slider is being moved.
  let tipTimer: ReturnType<typeof setTimeout> | null = null;
  function positionTip(): void {
    if (!actTip) return;
    const min = Number(slider.min);
    const max = Number(slider.max);
    const frac = max > min ? (act - min) / (max - min) : 0;
    const thumb = 22; // approximate native thumb width
    actTip.style.left = thumb / 2 + frac * Math.max(0, slider.clientWidth - thumb) + "px";
  }
  function showTip(): void {
    if (!actTip) return;
    actTip.textContent = actNameFor(act) || "Act " + act;
    positionTip();
    actTip.hidden = false;
  }
  function hideTip(): void {
    if (!actTip) return;
    actTip.hidden = true;
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
  }

  slider.addEventListener("input", function () {
    setAct(Number(slider.value));
    showTip();
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(hideTip, 1100);
  });
  slider.addEventListener("pointerdown", showTip);
  slider.addEventListener("pointerup", hideTip);
  slider.addEventListener("pointercancel", hideTip);
  slider.addEventListener("blur", hideTip);
  window.addEventListener("resize", positionTip);
}

// Apply a new act everywhere it is shown: the tree, the slider, the URL hash.
function setAct(next: number): void {
  act = next;
  if (actSlider) actSlider.value = String(act);
  updateActLabel();
  writeActToHash();
  renderTree();
}

// ---------------------------------------------------------------------------
// Spoiler gate
// ---------------------------------------------------------------------------

const ACK_KEY = "family-tree:spoiler-acknowledged";

// Draw the tree straight away (without portraits), then swap the portraits in
// once the sprite sheet has finished loading.
function start(): void {
  requireElement<HTMLElement>("#legend-slot").innerHTML = renderLegendHtml(family);
  renderTree();
  viewer = setupViewer();
  if (actSlider) setupActSlider(actSlider);
  // Keep the view in sync when the hash changes (back/forward, edited URL).
  window.addEventListener("hashchange", function () {
    const next = actFromHash();
    if (next !== null && next !== act) setAct(next);
  });
  spritePromise.then(function (loaded) {
    if (loaded) {
      sprite = loaded;
      renderTree();
    }
  });
}

const gate = requireElement<HTMLElement>("#spoiler-gate");
const gateCheck = requireElement<HTMLInputElement>("#spoiler-check");
const gateContinue = requireElement<HTMLButtonElement>("#spoiler-continue");

gateCheck.addEventListener("change", function () {
  gateContinue.disabled = !gateCheck.checked;
});

gateContinue.addEventListener("click", function () {
  try {
    localStorage.setItem(ACK_KEY, "1");
  } catch { /* storage unavailable */ }
  gate.hidden = true;
  start();
});

// The inline script in index.html already hid the gate for returning readers.
if (document.documentElement.classList.contains("spoiler-acknowledged")) {
  start();
} else {
  gateCheck.focus();
}
