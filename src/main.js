// Browser entry point. Vite bundles this module and serves the page; the YAML
// is imported as raw text (so editing it reloads the page with no build step)
// and the portrait sprite sheet is fetched at runtime.

import yamlText from "../family.yaml?raw";
import { parseFamily, computeLayout, renderSvg, renderLegendHtml } from "./tree.js";
import "./style.css";

const family = parseFamily(yamlText);
document.title = family.title;

const actSlider = document.getElementById("act-slider");
const actValue = document.getElementById("act-value");
const actNameEl = document.getElementById("act-name");
const actTip = document.getElementById("act-tip");

// The name of an act, if one is defined for it.
function actNameFor(value) {
  return family.actNames?.get(value) ?? "";
}

function updateActLabel() {
  if (actValue) actValue.textContent = String(act);
  if (actNameEl) actNameEl.textContent = actNameFor(act);
}

// The act is mirrored into the URL hash (e.g. "#act=2") so a point in the story
// can be linked to and survives a reload.
function actFromHash() {
  const raw = new URLSearchParams(location.hash.replace(/^#/, "")).get("act");
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > family.maxAct) return null;
  return value;
}

function writeActToHash() {
  if (family.maxAct <= 1) return;
  try {
    history.replaceState(null, "", "#act=" + act);
  } catch (error) { /* history unavailable */ }
}

// Current act on the slider. Act 1 shows only characters and portraits tagged
// with act 1; dragging right reveals later acts.
let act = actFromHash() ?? 1;
let sprite = null;
let layout = computeLayout(family, { act, treeMargin: family.treeMargin });
let viewer = null;

const spritePromise = loadSprite();

// Load the sprite sheet manifest if it has been built. When it is missing the
// tree still renders, just without portraits.
async function loadSprite() {
  try {
    const manifestUrl = new URL("sprites/manifest.json", document.baseURI);
    const response = await fetch(manifestUrl);
    if (!response.ok) {
      console.warn("No sprite manifest found; run `npm run sprites` to build portraits.");
      return null;
    }
    const manifest = await response.json();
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
function renderTree() {
  layout = computeLayout(family, { act, treeMargin: family.treeMargin });
  document.getElementById("canvas").innerHTML = renderSvg(family, layout, sprite);
  if (viewer) viewer.resize(layout.width, layout.height);
}

// ---------------------------------------------------------------------------
// Pan / zoom viewer
// ---------------------------------------------------------------------------

function setupViewer() {
  "use strict";

  let CONTENT_W = layout.width;
  let CONTENT_H = layout.height;
  const MIN_SCALE = 0.05;
  const MAX_SCALE = 8;
  const MARGIN = 24;

  const viewport = document.getElementById("viewport");
  const canvas = document.getElementById("canvas");
  const readout = document.getElementById("readout");
  const hint = document.getElementById("hint");

  let scale = 1;
  let tx = 0;
  let ty = 0;
  // Whether the view is currently fitted to the content (the last view command
  // was Fit). While it is, changing the act re-fits the new tree; otherwise the
  // camera keeps its position relative to the content's centre.
  let fitMode = false;

  function clampScale(value) {
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
  }

  function apply() {
    canvas.style.transform =
      "translate(" + tx + "px, " + ty + "px) scale(" + scale + ")";
    readout.textContent = Math.round(scale * 100) + "%";
  }

  // Centre the content in the viewport, so the tree opens on its middle rather
  // than its top-left corner.
  function centerView() {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    tx = (vw - CONTENT_W * scale) / 2;
    ty = (vh - CONTENT_H * scale) / 2;
  }

  function reset() {
    scale = 1;
    fitMode = false;
    centerView();
    apply();
  }

  // Vertical space at the bottom taken up by the act slider (plus a margin), so
  // a fitted tree never hides behind it.
  function bottomInset() {
    const control = document.getElementById("act-control");
    if (!control) return 0;
    const rect = control.getBoundingClientRect();
    if (rect.height === 0) return 0;
    const gap = parseFloat(getComputedStyle(control).bottom) || 0;
    return rect.height + gap + MARGIN;
  }

  function fit() {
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
  function zoomAt(cx, cy, factor) {
    const next = clampScale(scale * factor);
    if (next === scale) return;
    fitMode = false;
    const k = next / scale;
    tx = cx - k * (cx - tx);
    ty = cy - k * (cy - ty);
    scale = next;
    apply();
  }

  function zoomCenter(factor) {
    zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, factor);
  }

  // --- Pointer panning and pinch zooming ---
  const pointers = new Map();
  let pinchDist = 0;
  let lastMid = null;

  function pointerList() {
    return Array.from(pointers.values());
  }

  function distanceBetween(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function midpointOf(a, b) {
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
    if (!pointers.has(event.pointerId)) return;
    fitMode = false;
    const previous = pointers.get(event.pointerId);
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

  function endPointer(event) {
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
  document.getElementById("zoom-in").addEventListener("click", function () {
    zoomCenter(1.25);
  });
  document.getElementById("zoom-out").addEventListener("click", function () {
    zoomCenter(1 / 1.25);
  });
  document.getElementById("zoom-fit").addEventListener("click", fit);
  document.getElementById("zoom-reset").addEventListener("click", reset);

  // --- Hint ---
  const hintTimer = window.setTimeout(hideHint, 7000);
  function hideHint() {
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
    resize: function (width, height) {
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
function setupActSlider() {
  if (!actSlider) return;
  actSlider.min = "1";
  actSlider.max = String(family.maxAct);
  actSlider.value = String(act);
  actSlider.disabled = family.maxAct <= 1;
  updateActLabel();
  writeActToHash();

  // Tooltip that rides above the thumb while the slider is being moved.
  let tipTimer = null;
  function positionTip() {
    if (!actTip) return;
    const min = Number(actSlider.min);
    const max = Number(actSlider.max);
    const frac = max > min ? (act - min) / (max - min) : 0;
    const thumb = 22; // approximate native thumb width
    actTip.style.left = thumb / 2 + frac * Math.max(0, actSlider.clientWidth - thumb) + "px";
  }
  function showTip() {
    if (!actTip) return;
    actTip.textContent = actNameFor(act) || "Act " + act;
    positionTip();
    actTip.hidden = false;
  }
  function hideTip() {
    if (!actTip) return;
    actTip.hidden = true;
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
  }

  actSlider.addEventListener("input", function () {
    setAct(Number(actSlider.value));
    showTip();
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(hideTip, 1100);
  });
  actSlider.addEventListener("pointerdown", showTip);
  actSlider.addEventListener("pointerup", hideTip);
  actSlider.addEventListener("pointercancel", hideTip);
  actSlider.addEventListener("blur", hideTip);
  window.addEventListener("resize", positionTip);
}

// Apply a new act everywhere it is shown: the tree, the slider, the URL hash.
function setAct(next) {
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
function start() {
  document.getElementById("legend-slot").innerHTML = renderLegendHtml(family);
  renderTree();
  viewer = setupViewer();
  setupActSlider();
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

const gate = document.getElementById("spoiler-gate");
const gateCheck = document.getElementById("spoiler-check");
const gateContinue = document.getElementById("spoiler-continue");

gateCheck.addEventListener("change", function () {
  gateContinue.disabled = !gateCheck.checked;
});

gateContinue.addEventListener("click", function () {
  try {
    localStorage.setItem(ACK_KEY, "1");
  } catch (error) { /* storage unavailable */ }
  gate.hidden = true;
  start();
});

// The inline script in index.html already hid the gate for returning readers.
if (document.documentElement.classList.contains("spoiler-acknowledged")) {
  start();
} else {
  gateCheck.focus();
}
