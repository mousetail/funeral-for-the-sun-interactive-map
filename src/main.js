// Browser entry point. Vite bundles this module and serves the page; the YAML
// is imported as raw text (so editing it reloads the page with no build step)
// and the portrait sprite sheet is fetched at runtime.

import yamlText from "../family.yaml?raw";
import { parseFamily, computeLayout, renderSvg, renderLegendHtml } from "./tree.js";
import "./style.css";

const family = parseFamily(yamlText);
document.title = family.title;

const layout = computeLayout(family, { treeMargin: family.treeMargin });

// Start fetching the portrait sprite sheet immediately, in the background,
// while the spoiler gate is still up.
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

function render(sprite) {
  document.getElementById("canvas").innerHTML = renderSvg(family, layout, sprite);
  document.getElementById("legend-slot").innerHTML = renderLegendHtml(family);
}

// ---------------------------------------------------------------------------
// Pan / zoom viewer
// ---------------------------------------------------------------------------

function setupViewer() {
  "use strict";

  const CONTENT_W = layout.width;
  const CONTENT_H = layout.height;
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
    centerView();
    apply();
  }

  function fit() {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const s = Math.min(
      (vw - MARGIN * 2) / CONTENT_W,
      (vh - MARGIN * 2) / CONTENT_H
    );
    scale = clampScale(s);
    centerView();
    apply();
  }

  // Zoom by a factor keeping the point (cx, cy) in viewport coordinates fixed.
  function zoomAt(cx, cy, factor) {
    const next = clampScale(scale * factor);
    if (next === scale) return;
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
      case "ArrowLeft": tx += step; break;
      case "ArrowRight": tx -= step; break;
      case "ArrowUp": ty += step; break;
      case "ArrowDown": ty -= step; break;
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

  window.addEventListener("resize", apply);

  reset();
}

// ---------------------------------------------------------------------------
// Spoiler gate
// ---------------------------------------------------------------------------

const ACK_KEY = "family-tree:spoiler-acknowledged";

// Draw the tree straight away (without portraits), then swap the portraits in
// once the sprite sheet has finished loading.
function start() {
  render(null);
  setupViewer();
  spritePromise.then(function (sprite) {
    if (sprite) render(sprite);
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
