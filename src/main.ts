/// <reference types="vite/client" />

// Browser entry point. Vite bundles this module and serves the page; the YAML
// is imported as raw text (so editing it reloads the page with no build step)
// and the portrait sprite sheet is fetched at runtime.

import yamlText from "../family.yaml?raw";
import { parseFamily } from "./parse.js";
import { computeLayout } from "./layout.js";
import { renderSvg, renderLegendHtml } from "./render.js";
import type { Sprite, SpriteManifest } from "./render.js";
import type { Layout } from "./layout.js";
import { setupViewer } from "./viewer.js";
import type { Viewer } from "./viewer.js";
import { setupActSlider } from "./actSlider.js";
import type { ActSlider } from "./actSlider.js";
import { setupGate } from "./gate.js";
import { setupSidebar } from "./sidebar.js";
import "./style.css";

function requireElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error("missing element: " + selector);
  }
  return element;
}

const family = parseFamily(yamlText);
document.title = family.title;

// The person sidebar. It shows a person's whole profile (every relationship and
// fact), but its portraits follow the act slider, so it is refreshed when the
// act changes or the portrait sheet finishes loading.
const sidebar = setupSidebar({
  family,
  panel: requireElement<HTMLElement>("#person-panel"),
  body: requireElement<HTMLElement>("#person-panel-body"),
  closeButton: requireElement<HTMLElement>("#person-panel-close"),
  getSprite: function () { return sprite; },
  getAct: function () { return act; },
  onPersonChange: function (personId) {
    currentPerson = personId;
    document.body.classList.toggle("panel-open", personId !== null);
    writeHash();
  },
});

const actSliderEl = requireElement<HTMLInputElement>("#act-slider");
const actValue = requireElement<HTMLOutputElement>("#act-value");
const actNameEl = requireElement<HTMLElement>("#act-name");
const actTip = requireElement<HTMLElement>("#act-tip");

// The name of an act, if one is defined for it.
function actNameFor(value: number): string {
  return family.actNames.get(value)!;
}

// The act is mirrored into the URL hash (e.g. "#act=2") so a point in the story
// can be linked to and survives a reload.
function actFromHash(): number | null {
  const raw = new URLSearchParams(location.hash.replace(/^#/, "")).get("act");
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > family.maxAct) return null;
  return value;
}

// The open person's profile is mirrored into the same hash (e.g.
// "#act=2&person=oscar-solanor"), so a profile can be linked to and survives a
// reload. An unknown id is ignored.
function personFromHash(): string | null {
  const raw = new URLSearchParams(location.hash.replace(/^#/, "")).get("person");
  if (raw === null || raw === "") return null;
  return family.personById.has(raw) ? raw : null;
}

// Write the current act and open person into the URL hash, dropping either when
// it has nothing to say (a single-act story, or no open panel).
function writeHash(): void {
  const params = new URLSearchParams();
  if (family.maxAct > 1) params.set("act", String(act));
  if (currentPerson !== null) params.set("person", currentPerson);
  const query = params.toString();
  try {
    history.replaceState(
      null,
      "",
      query === "" ? location.pathname + location.search : "#" + query
    );
  } catch { /* history unavailable */ }
}

// Current act on the slider. Act 1 shows only characters and portraits tagged
// with act 1; dragging right reveals later acts.
let act = actFromHash() ?? 1;
// The person whose profile is open, or null when the panel is closed. Seeded
// from the hash so a linked profile opens on load.
let currentPerson: string | null = personFromHash();
let sprite: Sprite | null = null;
let viewer: Viewer | null = null;
let slider: ActSlider | null = null;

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
// people already on stage, so the packing changes. Returns the new layout so the
// caller can hand its size to the viewer.
function renderTree(): Layout {
  const layout = computeLayout(family, { act, treeMargin: family.treeMargin });
  requireElement<HTMLElement>("#canvas").innerHTML = renderSvg(family, layout, sprite);
  if (viewer) viewer.resize(layout.width, layout.height);
  return layout;
}

// Apply a new act everywhere it is shown: the tree, the slider, the URL hash.
function setAct(next: number): void {
  act = next;
  if (slider) slider.setAct(act);
  writeHash();
  renderTree();
  sidebar.refresh();
}

// Draw the tree straight away (without portraits), then swap the portraits in
// once the sprite sheet has finished loading.
function start(): void {
  requireElement<HTMLElement>("#legend-slot").innerHTML = renderLegendHtml(family);
  const layout = renderTree();
  viewer = setupViewer(layout.width, layout.height, function (personId) {
    if (personId === null) sidebar.close();
    else sidebar.open(personId);
  });
  if (actSliderEl) {
    slider = setupActSlider({
      slider: actSliderEl,
      value: actValue,
      nameEl: actNameEl,
      tip: actTip,
      maxAct: family.maxAct,
      actNameFor,
      initialAct: act,
      onActChange: setAct,
    });
    writeHash();
  }
  // Open a profile linked in the URL, so a shared link lands on the person.
  if (currentPerson !== null) sidebar.open(currentPerson);
  // Keep the view in sync when the hash changes (back/forward, edited URL).
  window.addEventListener("hashchange", function () {
    const nextAct = actFromHash();
    if (nextAct !== null && nextAct !== act) setAct(nextAct);
    const nextPerson = personFromHash();
    if (nextPerson !== currentPerson) {
      if (nextPerson === null) sidebar.close();
      else sidebar.open(nextPerson);
    }
  });
  spritePromise.then(function (loaded) {
    if (loaded) {
      sprite = loaded;
      renderTree();
      sidebar.refresh();
    }
  });
}

// ---------------------------------------------------------------------------
// Spoiler gate
// ---------------------------------------------------------------------------

const ACK_KEY = "family-tree:spoiler-acknowledged";

const gate = requireElement<HTMLElement>("#spoiler-gate");
const gateCheck = requireElement<HTMLInputElement>("#spoiler-check");
const gateContinue = requireElement<HTMLButtonElement>("#spoiler-continue");

setupGate({
  gate,
  check: gateCheck,
  continueButton: gateContinue,
  ackKey: ACK_KEY,
  onContinue: start,
});

// The inline script in index.html already hid the gate for returning readers.
if (document.documentElement.classList.contains("spoiler-acknowledged")) {
  start();
} else {
  gateCheck.focus();
}
