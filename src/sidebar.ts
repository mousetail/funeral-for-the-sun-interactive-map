// The person sidebar: clicking a person on the tree opens a panel with a
// simplified diagram of that person's relationships and a list of facts.
//
// The diagram echoes the tree's own style: each person is a portrait over a
// name plate, and the connections are straight lines that turn through rounded
// 90-degree corners. The selected person sits in the middle; everyone connected
// to them is laid out two to a row above and below.
//
// Each connection leaves the centre of the selected person's name plate, runs
// straight up (or down) its own parallel lane, then turns out to its person.
// The lanes form one centred, evenly spaced set, so no two ever overlap: the row
// nearest the selected person takes the outermost lane and the farthest row the
// innermost, so a line never crosses another.
//
// Which side a person lands on follows the tree's own logic: parents, killers
// (people who killed the selected person) and partners go above; children and
// victims (people the selected person killed) go below. The links are not
// labelled. "killed" only ever appears here, never on the tree.
//
// People are grouped by kind of relationship, and two different kinds never
// share a row. Read from the top of the diagram down, the groups are:
// parents/ancestors, a killer, partners, then children/adoptees/descendants and
// finally victims. A person can hold several roles at once (someone's mother and
// their victim, say), so the same person may appear more than once.
//
// The panel shows a person's *whole* profile: every relationship and every fact,
// regardless of the act slider, so it reads as a character reference rather than
// a spoiler-safe view of the tree. Portraits, however, follow the act slider, so
// the picture matches what the tree currently shows.
//
// Every person in the diagram is itself a link: clicking one opens their own
// panel, so the sidebar doubles as a way to walk the family. The person being
// viewed is reported through `onPersonChange`, which the page mirrors into the
// URL hash so a profile can be linked to and survives a reload.

import { esc, COLORS, polylinePath } from "./render.js";
import {
  PHOTO_D,
  PHOTO_OVERLAP,
  PHOTO_PAD,
  PLATE_H,
  NODE_W,
  NODE_H,
  NAME_TAG_DY,
  CORNER_RADIUS,
} from "./geometry.js";
import { DIRECTIONAL_TYPES } from "./relationship-types.js";
import type { RelationshipTypeId } from "./relationship-types.js";
import { visiblePhotos } from "./visibility.js";
import { bridgeChainEnds } from "./bridges.js";
import type { Present } from "./bridges.js";
import { submitFactSuggestion } from "./feedback.js";
import type { FactSuggestion } from "./feedback.js";
import { photoKey } from "./photos.js";
import type { Sprite, SpriteCell } from "./render.js";
import type { Family, Person, Relationship } from "./parse.js";

export interface Sidebar {
  open: (personId: string) => void;
  close: () => void;
  refresh: () => void;
}

export interface SidebarOptions {
  family: Family;
  body: HTMLElement;
  panel: HTMLElement;
  closeButton: HTMLElement;
  // The portrait sheet and the current act, read lazily so the panel can be
  // re-rendered once the sheet loads or the act changes.
  getSprite: () => Sprite | null;
  getAct: () => number;
  // Called whenever the person being viewed changes: with their id when the
  // panel opens or navigates, and with null when it closes. The page uses this
  // to shift other fixed UI (legend, controls) clear of the panel and to mirror
  // the current person into the URL hash.
  onPersonChange: (personId: string | null) => void;
}

// Diagram geometry. Rows are spaced more tightly than the tree's, since the
// sidebar is a compact reference rather than the full diagram.
//
// The columns sit at a fixed distance from the centre line, so the diagram is
// always the same width and the same scale whatever a person's connections are;
// only its height grows with the number of rows.
//
// Each person shows up to MAX_PHOTOS of their portraits side by side, like a
// compact version of the tree's row of portraits. The plate is wide enough to
// hold that many, so the diagram width does not depend on how many a given
// person happens to have.
const MAX_PHOTOS = 3;
const SIDE = {
  rowH: 170,
  pad: 16,
  colOffset: 190, // fixed distance from the centre line to each column
  laneMargin: 20, // clearance between the outermost lane and the column's plate
  maxPhotos: MAX_PHOTOS,
  nodeW: Math.max(NODE_W, MAX_PHOTOS * PHOTO_D + PHOTO_PAD),
};

// The gap between neighbouring lanes of a bus. The lanes form a centred, evenly
// spaced set, so a person with one parent and two partners gets a lane straight
// up the middle (the parent, always the topmost row) and one LANE_MARGIN either
// side (the partners); with two parents the two innermost lanes sit LANE_MARGIN/2
// either side of the centre. The spacing is only tightened when so many lanes
// would otherwise reach the plates.
const LANE_MARGIN = 20;

// One person connected to the selected person, and the side they sit on.
interface SideEdge {
  person: Person;
  above: boolean;
  color: string;
  dashed: boolean;
  // Which row group the edge belongs to, counted outward from the selected
  // person (0 is the row nearest them). Different kinds of relationship never
  // share a row, so each group starts on a fresh row.
  group: number;
}

// A node placed in the diagram, with the lane its connection runs along.
interface SideNode {
  person: Person;
  x: number;
  y: number;
  laneX: number;
  color: string;
  dashed: boolean;
}

function primaryName(person: Person): string {
  return person.names[0]?.name ?? person.id;
}

// The sidebar is a character reference, so it shows everyone regardless of act.
const everyone: Present = () => true;

// Whether a relationship puts the other person above the selected person.
// Partners are symmetric and go above; a directional type puts the other person
// above when the selected person is its target (a parent above a child, a killer
// above a victim) and below when the selected person is its source.
function relIsAbove(rel: Relationship, centerId: string): boolean {
  if (!DIRECTIONAL_TYPES.has(rel.type)) return true;
  return rel.to === centerId;
}

// The row group a relationship belongs to, counted outward from the selected
// person (0 is the row nearest them). Read from the top of the diagram down,
// the order is: parents/ancestors, a killer, partners, then children/adoptees/
// descendants and finally victims. So above, parents sit farthest out and
// partners nearest; below, children sit nearest and victims farthest.
function rowGroup(type: RelationshipTypeId, above: boolean): number {
  if (above) {
    if (type === "lovers" || type === "marriage") return 0;
    if (type === "killed") return 1;
    return 2; // parent, adoption, ancestors
  }
  if (type === "killed") return 1;
  return 0; // parent, adoption, ancestors
}

// Group the relationships that touch `person` into the people shown above and
// below, collapsing any bridge chains back to the real people they connect.
//
// A person can hold several roles at once — someone's mother and their victim,
// say — so each distinct relationship type gets its own entry rather than being
// merged into one. The same person can therefore appear more than once.
function classify(family: Family, person: Person): { above: SideEdge[]; below: SideEdge[] } {
  const byRole = new Map<string, SideEdge>();
  family.relationships.forEach((rel, relIndex) => {
    const otherId =
      rel.from === person.id ? rel.to : rel.to === person.id ? rel.from : null;
    if (otherId === null) return;
    const other = family.personById.get(otherId);
    if (other === undefined) return;
    const above = relIsAbove(rel, person.id);
    const style = family.relationshipTypes[rel.type];
    // A bridge is never drawn; collapse its chain to the real people it links,
    // walking away from the selected person so a co-parent is not mistaken for a
    // descendant.
    const ends = other.fake
      ? bridgeChainEnds(family, relIndex, person.id, everyone, family.maxAct)
      : [otherId];
    for (const endId of ends) {
      const endPerson = family.personById.get(endId);
      if (endPerson === undefined) continue;
      const roleKey = endId + "|" + rel.type + "|" + (above ? "a" : "b");
      if (byRole.has(roleKey)) continue;
      byRole.set(roleKey, {
        person: endPerson,
        above,
        color: style.color,
        dashed: style.dashed,
        group: rowGroup(rel.type, above),
      });
    }
  });

  const above: SideEdge[] = [];
  const below: SideEdge[] = [];
  for (const edge of byRole.values()) {
    if (edge.above) above.push(edge);
    else below.push(edge);
  }
  // Stable order, so the diagram does not reshuffle between renders: by row
  // group first, then by the tree's own generation/order.
  const cmp = (a: SideEdge, b: SideEdge): number =>
    a.group - b.group ||
    a.person.generation - b.person.generation ||
    a.person.order - b.person.order;
  above.sort(cmp);
  below.sort(cmp);
  return { above, below };
}

// Lay a group of people out two to a row, starting at the row nearest the
// selected person and moving outward. `dir` is -1 for above, +1 for below.
//
// A fresh row starts whenever the relationship group changes, so two different
// kinds of relationship never share a row, and every two people within a group.
//
// The lanes form one centred, evenly spaced set of `LANE_MARGIN`-wide steps: the
// nearest row takes the outermost lane on its side and the farthest row the
// innermost, so a line to a nearer person runs outside the lane of every person
// beyond it and the horizontal run out to a node never crosses another line's
// vertical run. Because the set is centred, the two innermost lanes are always
// the same distance from the centre line, whether or not the left and right
// sides hold the same number of people.
function place(edges: SideEdge[], dir: -1 | 1): SideNode[] {
  const rows: { edge: SideEdge; row: number; left: boolean }[] = [];
  let row = 0;
  let slot = 0;
  let lastGroup = -1;
  for (const edge of edges) {
    if (edge.group !== lastGroup || slot === 2) {
      row += 1;
      slot = 0;
      lastGroup = edge.group;
    }
    rows.push({ edge, row, left: slot === 0 });
    slot += 1;
  }

  // The lanes share the fixed gap between the centre line and the plates. Keep
  // the full LANE_MARGIN spacing while it fits, tightening it only for a person
  // with so many connections that the outermost lane would reach the plates.
  const n = rows.length;
  const laneSpan = SIDE.colOffset - SIDE.nodeW / 2 - SIDE.laneMargin;
  const spacing = n > 1 ? Math.min(LANE_MARGIN, (2 * laneSpan) / (n - 1)) : LANE_MARGIN;
  // Lane j of n, centred on the middle of the set.
  const laneAt = (j: number): number => (j - (n - 1) / 2) * spacing;

  let leftIndex = 0;
  let rightIndex = 0;
  return rows.map(({ edge, row, left }) => {
    // Left people take the lanes from the left end of the set, right people from
    // the right end; the nearest row is first, so it gets the outermost lane.
    const laneX = left ? laneAt(leftIndex++) : laneAt(n - 1 - rightIndex++);
    return {
      person: edge.person,
      x: left ? -SIDE.colOffset : SIDE.colOffset,
      y: dir * row * SIDE.rowH,
      laneX,
      color: edge.color,
      dashed: edge.dashed,
    };
  });
}

// A person's portraits over a name plate, matching the tree's node style. Up to
// `SIDE.maxPhotos` of the portraits revealed by `act` are shown side by side,
// centred on the plate; the oldest ones are kept when there are more. When
// `interactive` is set the node is wrapped in a link to the person's own panel.
function renderPersonNode(
  person: Person,
  x: number,
  y: number,
  sprite: Sprite | null,
  act: number,
  interactive: boolean
): string {
  const top = y - NODE_H / 2;
  const plateTop = top + PHOTO_D - PHOTO_OVERLAP;
  const parts: string[] = [];

  if (sprite !== null) {
    const cells: SpriteCell[] = [];
    for (const photo of visiblePhotos(person, act).slice(0, SIDE.maxPhotos)) {
      const cell = sprite.cells.get(photoKey(photo.name));
      if (cell !== undefined) cells.push(cell);
    }
    let px = x - (cells.length * PHOTO_D) / 2;
    for (const cell of cells) {
      parts.push(
        `<svg x="${px.toFixed(1)}" y="${top.toFixed(1)}" width="${PHOTO_D}" ` +
          `height="${PHOTO_D}" viewBox="${cell.x} ${cell.y} ${cell.w} ${cell.h}" ` +
          `preserveAspectRatio="xMidYMid slice">` +
          `<image x="0" y="0" width="${sprite.width}" height="${sprite.height}" ` +
          `xlink:href="${sprite.url}"/></svg>`
      );
      px += PHOTO_D;
    }
  }

  parts.push(
    `<rect class="person-diagram-plate" x="${(x - SIDE.nodeW / 2).toFixed(1)}" ` +
      `y="${plateTop.toFixed(1)}" width="${SIDE.nodeW}" height="${PLATE_H}" rx="9" ` +
      `fill="${COLORS.plate}" stroke="${COLORS.plateEdge}" stroke-width="1.5"/>`
  );
  parts.push(
    `<text x="${x.toFixed(1)}" y="${(plateTop + 34).toFixed(1)}" text-anchor="middle" ` +
      `font-size="15" fill="${COLORS.plateText}">${esc(primaryName(person))}</text>`
  );
  const body = parts.join("");
  if (!interactive) return body;
  return (
    `<g class="person-diagram-node" data-person-id="${esc(person.id)}" ` +
    `role="button" tabindex="0" aria-label="${esc(primaryName(person))}">` +
    `${body}</g>`
  );
}

// One side's connections. Each line leaves the centre of the selected person's
// name plate, runs up (or down) its own lane, then turns out to its person. The
// first segment is hidden behind the plate, so the lines read as coming
// straight out of the tag rather than off a shared rail.
function renderBus(nodes: SideNode[]): string {
  if (nodes.length === 0) return "";
  const tagY = NAME_TAG_DY - NODE_H / 2;

  const parts: string[] = [];
  for (const n of nodes) {
    const innerX = n.x - Math.sign(n.x) * (SIDE.nodeW / 2);
    // Meet the node at its name plate, like the tree's own lines.
    const midY = n.y - NODE_H / 2 + NAME_TAG_DY;
    const points = [
      { x: 0, y: tagY },
      { x: n.laneX, y: tagY },
      { x: n.laneX, y: midY },
      { x: innerX, y: midY },
    ];
    parts.push(
      `<path d="${polylinePath(points, CORNER_RADIUS)}" fill="none" stroke="${n.color}" ` +
        `stroke-width="3" stroke-linecap="round" stroke-linejoin="round"` +
        `${n.dashed ? ` stroke-dasharray="2 7"` : ""}/>`
    );
  }
  return parts.join("");
}

// The whole relationship diagram for `person`, as an SVG string.
function renderDiagram(
  family: Family,
  person: Person,
  sprite: Sprite | null,
  act: number
): string {
  const { above, below } = classify(family, person);
  if (above.length === 0 && below.length === 0) {
    return `<p class="person-panel-empty">No known relationships.</p>`;
  }

  const aboveNodes = place(above, -1);
  const belowNodes = place(below, 1);
  const all = [...aboveNodes, ...belowNodes];

  // The width is fixed, so the diagram is always the same size and scale; only
  // the height grows to fit the rows. The viewBox stays centred on the selected
  // person, so the diagram never shifts sideways either.
  const halfW = SIDE.colOffset + SIDE.nodeW / 2 + SIDE.pad;
  let minY = -NODE_H / 2;
  let maxY = NODE_H / 2;
  for (const n of all) {
    minY = Math.min(minY, n.y - NODE_H / 2);
    maxY = Math.max(maxY, n.y + NODE_H / 2);
  }
  const vbX = -halfW;
  const vbY = minY - SIDE.pad;
  const vbW = halfW * 2;
  const vbH = maxY - minY + SIDE.pad * 2;

  const parts: string[] = [];
  // Lines first, so the nodes cover their ends.
  parts.push(renderBus(aboveNodes));
  parts.push(renderBus(belowNodes));
  for (const n of all) parts.push(renderPersonNode(n.person, n.x, n.y, sprite, act, true));
  parts.push(renderPersonNode(person, 0, 0, sprite, act, false));

  return (
    `<svg class="person-diagram" xmlns="http://www.w3.org/2000/svg" ` +
    `xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" ` +
    `role="img" aria-label="Relationships of ${esc(primaryName(person))}">` +
    `${parts.join("")}</svg>`
  );
}

function renderContent(
  family: Family,
  person: Person,
  sprite: Sprite | null,
  act: number
): string {
  const names = person.names.map((n) => n.name);
  const heading = names[0] ?? person.id;
  const aka = names.slice(1);
  const parts: string[] = [];
  parts.push(`<h2 class="person-panel-name">${esc(heading)}</h2>`);
  if (aka.length > 0) {
    parts.push(`<p class="person-panel-aka">a.k.a. ${esc(aka.join(", "))}</p>`);
  }
  parts.push(
    `<section class="person-panel-section person-panel-relationships"><h3>Relationships</h3>` +
      `<div class="person-panel-diagram">${renderDiagram(family, person, sprite, act)}</div></section>`
  );
  parts.push(renderFacts(person));
  return parts.join("");
}

// The Facts section: the list of facts plus a small form for proposing a new
// one. Each fact carries an "Edit" button that re-points that same form at the
// fact, so a correction is submitted through the same channel as a new fact.
function renderFacts(person: Person): string {
  const list =
    person.facts.length === 0
      ? `<p class="person-panel-empty">No facts yet.</p>`
      : `<ul class="person-panel-facts">` +
        person.facts
          .map(
            (fact, index) =>
              `<li class="person-panel-fact">` +
              `<span class="person-panel-fact-text">${esc(fact)}</span>` +
              `<button type="button" class="person-panel-fact-edit" data-edit-fact="${index}"` +
              ` aria-label="Suggest an edit to this fact">Edit</button>` +
              `</li>`
          )
          .join("") +
        `</ul>`;
  return (
    `<section class="person-panel-section person-panel-facts-section">` +
    `<h3>Facts</h3>${list}${renderFactForm()}</section>`
  );
}

// The suggestion form. It carries its own mode as hidden fields (a new fact by
// default, or an edit to a specific fact), which the panel's delegated handlers
// switch between; nothing is submitted until the reader presses Submit.
function renderFactForm(): string {
  return (
    `<form class="fact-form" novalidate>` +
    `<input type="hidden" name="kind" value="new">` +
    `<input type="hidden" name="original_fact" value="">` +
    `<p class="fact-form-lead" hidden></p>` +
    `<label class="fact-form-field">` +
    `<span class="fact-form-label">Add a fact</span>` +
    `<textarea class="fact-form-text" name="fact" rows="3" maxlength="2000"` +
    ` placeholder="Something the game confirmed about this person, ideally mention where this information comes from"></textarea>` +
    `</label>` +
    `<label class="fact-form-field">` +
    `<span>Your name (optional)</span>` +
    `<input class="fact-form-name" name="submitter" type="text" maxlength="100"` +
    ` autocomplete="name">` +
    `</label>` +
    `<div class="fact-form-actions">` +
    `<button type="submit" class="fact-form-submit">Submit</button>` +
    `<button type="button" class="fact-form-cancel" hidden>Cancel edit</button>` +
    `</div>` +
    `<p class="fact-form-status" role="status" aria-live="polite"></p>` +
    `<input type="text" name="_gotcha" class="fact-form-gotcha" tabindex="-1"` +
    ` autocomplete="off" aria-hidden="true">` +
    `</form>`
  );
}

export function setupSidebar(options: SidebarOptions): Sidebar {
  const { family, body, panel, closeButton, getSprite, getAct, onPersonChange } = options;
  let currentId: string | null = null;

  function render(): void {
    if (currentId === null) return;
    const person = family.personById.get(currentId);
    if (person === undefined) return;
    body.innerHTML = renderContent(family, person, getSprite(), getAct());
  }

  function close(): void {
    if (panel.hidden) return;
    panel.hidden = true;
    body.innerHTML = "";
    currentId = null;
    onPersonChange(null);
  }

  function open(personId: string): void {
    if (family.personById.get(personId) === undefined) return;
    if (personId === currentId && !panel.hidden) return;
    currentId = personId;
    render();
    panel.hidden = false;
    panel.scrollTop = 0;
    onPersonChange(personId);
  }

  // Re-render just the relationship diagram, e.g. after the portrait sheet
  // loads or the act slider moves. The facts and the suggestion form are left
  // alone, so anything the reader has typed into the form survives.
  function refresh(): void {
    if (panel.hidden || currentId === null) return;
    const person = family.personById.get(currentId);
    if (person === undefined) return;
    const diagram = body.querySelector(".person-panel-diagram");
    if (diagram === null) {
      render();
      return;
    }
    diagram.innerHTML = renderDiagram(family, person, getSprite(), getAct());
  }

  // The person a diagram node points at, if the event landed on one.
  function personIdFromEvent(event: Event): string | null {
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const node = target.closest("[data-person-id]");
    return node?.getAttribute("data-person-id") ?? null;
  }

  // Every person in the diagram is a link to their own panel, so the sidebar
  // doubles as a way to walk the family.
  body.addEventListener("click", function (event) {
    const id = personIdFromEvent(event);
    if (id !== null) open(id);
  });
  body.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const id = personIdFromEvent(event);
    if (id === null) return;
    event.preventDefault();
    open(id);
  });

  // The suggestion form lives inside the panel body, which is re-rendered
  // wholesale when the person changes, so its handlers are delegated from the
  // body like the diagram's links.

  function factForm(): HTMLFormElement | null {
    return body.querySelector<HTMLFormElement>(".fact-form");
  }

  // Point the form at a specific fact (an edit) or back at a blank new fact.
  function setFormMode(form: HTMLFormElement, editing: string | null): void {
    const kind = form.querySelector<HTMLInputElement>('[name="kind"]');
    const original = form.querySelector<HTMLInputElement>('[name="original_fact"]');
    const lead = form.querySelector<HTMLElement>(".fact-form-lead");
    const label = form.querySelector<HTMLElement>(".fact-form-label");
    const cancel = form.querySelector<HTMLElement>(".fact-form-cancel");
    const text = form.querySelector<HTMLTextAreaElement>(".fact-form-text");
    if (kind !== null) kind.value = editing === null ? "new" : "edit";
    if (original !== null) original.value = editing ?? "";
    if (lead !== null) {
      lead.hidden = editing === null;
      lead.textContent = editing === null ? "" : `Suggesting an edit to: ${editing}`;
    }
    if (label !== null) {
      label.textContent = editing === null ? "Add a fact" : "Your suggested change";
    }
    if (cancel !== null) cancel.hidden = editing === null;
    if (text !== null) text.value = editing ?? "";
    setFormStatus(form, "", null);
  }

  function setFormStatus(
    form: HTMLFormElement,
    message: string,
    state: "pending" | "success" | "error" | null
  ): void {
    const status = form.querySelector<HTMLElement>(".fact-form-status");
    if (status === null) return;
    status.textContent = message;
    if (state === null) status.removeAttribute("data-state");
    else status.setAttribute("data-state", state);
  }

  async function submitFactForm(form: HTMLFormElement): Promise<void> {
    if (currentId === null) return;
    const person = family.personById.get(currentId);
    if (person === undefined) return;
    const text = form.querySelector<HTMLTextAreaElement>(".fact-form-text");
    const nameField = form.querySelector<HTMLInputElement>(".fact-form-name");
    const kindField = form.querySelector<HTMLInputElement>('[name="kind"]');
    const originalField = form.querySelector<HTMLInputElement>('[name="original_fact"]');
    const button = form.querySelector<HTMLButtonElement>(".fact-form-submit");
    const fact = text?.value.trim() ?? "";
    if (fact === "") {
      setFormStatus(form, "Please write something before submitting.", "error");
      text?.focus();
      return;
    }
    const kind = kindField?.value === "edit" ? "edit" : "new";
    const suggestion: FactSuggestion = {
      kind,
      personId: person.id,
      personName: primaryName(person),
      fact,
      submitter: nameField?.value.trim() ?? "",
    };
    if (kind === "edit") suggestion.originalFact = originalField?.value ?? "";
    if (button !== null) button.disabled = true;
    setFormStatus(form, "Sending…", "pending");
    try {
      await submitFactSuggestion(suggestion);
      // Reset to a blank new-fact form, but keep the name so several facts can
      // be sent in a row.
      setFormMode(form, null);
      setFormStatus(form, "Thanks! Your suggestion has been sent for review.", "success");
    } catch (error) {
      console.warn("Fact suggestion failed:", error);
      setFormStatus(form, "Sorry, that didn't send. Please try again.", "error");
    } finally {
      if (button !== null) button.disabled = false;
    }
  }

  // "Edit" re-points the form at one fact; the form is reused rather than
  // duplicated per fact.
  body.addEventListener("click", function (event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const edit = target.closest("[data-edit-fact]");
    if (edit !== null) {
      const form = factForm();
      const index = Number(edit.getAttribute("data-edit-fact"));
      const fact = currentId === null ? undefined : family.personById.get(currentId)?.facts[index];
      if (form === null || fact === undefined) return;
      setFormMode(form, fact);
      form.querySelector<HTMLTextAreaElement>(".fact-form-text")?.focus();
      return;
    }
    if (target.closest(".fact-form-cancel") !== null) {
      const form = factForm();
      if (form !== null) setFormMode(form, null);
    }
  });

  body.addEventListener("submit", function (event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.classList.contains("fact-form")) return;
    event.preventDefault();
    void submitFactForm(form);
  });

  closeButton.addEventListener("click", close);
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !panel.hidden) close();
  });

  return { open, close, refresh };
}
