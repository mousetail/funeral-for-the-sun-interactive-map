// Parsing and normalisation: turn a YAML document into a validated `family`
// object (trees, people, relationships and acts). This module has no Node or
// DOM dependencies, so it runs both in the browser (bundled by Vite) and under
// `node --test`.
//
// `unknown` is confined to this module: the raw YAML document is narrowed here
// and everything that leaves the module is fully typed. In particular every
// optional act is resolved to a concrete number here, so no `number | null`
// ever reaches the rest of the code.

import { load as parseYaml } from "js-yaml";
import { DEFAULT_TREE_MARGIN } from "./geometry.js";
import {
  RELATIONSHIP_TYPES,
  defaultRelationshipStyle,
  isRelationshipTypeId,
} from "./relationship-types.js";
import type { RelationshipStyle, RelationshipTypeId } from "./relationship-types.js";

export interface Name {
  name: string;
  // The first act the name is used in (1 when the YAML omits it).
  act: number;
  // The last act the name is used in (the final act when the YAML omits it).
  until: number;
}

export interface TreeMembership {
  id: string;
  // The act the person joins the tree (1 when the YAML omits it).
  act: number;
}

export interface Photo {
  name: string;
  // The act the portrait is first seen in.
  act: number;
}

export interface Tree {
  id: string;
  label: string;
  labels: Name[];
  color: string;
  priority: number;
  index: number;
}

export interface Person {
  id: string;
  names: Name[];
  fake: boolean;
  generation: number;
  order: number;
  trees: TreeMembership[];
  photos: Photo[];
  // Free-form trivia shown in the person's sidebar. Order is preserved.
  facts: string[];
  // The act the person appears on stage: their explicit `act`, else the act of
  // their earliest portrait, else Infinity (a person with neither is never
  // drawn).
  act: number;
}

export interface Relationship {
  type: RelationshipTypeId;
  from: string;
  to: string;
  // The act the connection is first revealed in (1 when the YAML omits it).
  act: number;
}

export interface Family {
  title: string;
  subtitle: string;
  treeMargin: number;
  relationshipTypes: Record<RelationshipTypeId, RelationshipStyle>;
  trees: Tree[];
  treeById: Map<string, Tree>;
  people: Person[];
  personById: Map<string, Person>;
  relationships: Relationship[];
  actNames: Map<number, string>;
  maxAct: number;
}

// Narrowing helpers for the untyped YAML document.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return isArray(value) ? value : [];
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// A name before its act window is resolved. `act`/`until` are still nullable
// here; they are filled in once the final act is known.
interface RawName {
  name: string;
  act: number | null;
  until: number | null;
}

// A tree membership before its act is resolved.
interface RawTreeMembership {
  id: string;
  act: number | null;
}

// Turn a `names` value into a list of { name, act, until } objects. Accepts a
// list, or a single string that may contain "A.K.A." separators. A bare string
// has no act window, so it is always shown.
//
// `act` is the first act the name is used in and `until` is the last; either may
// be omitted. A name can therefore change partway through (e.g. a character is
// only named "Franco Solanor" until act 4, then "Franco Solanor XVI").
function normalizeNames(names: unknown): RawName[] {
  const list: unknown[] = typeof names === "string" ? [names] : asArray(names);
  const out: RawName[] = [];
  for (const entry of list) {
    if (isRecord(entry)) {
      const name = String(entry.name ?? "").trim();
      if (!name) continue;
      out.push({
        name,
        act: asFiniteNumber(entry.act),
        until: asFiniteNumber(entry.until),
      });
      continue;
    }
    if (typeof entry !== "string") continue;
    for (const part of entry.split(/\s+a\.?k\.?a\.?\s+/i)) {
      const name = part.trim();
      if (name) out.push({ name, act: null, until: null });
    }
  }
  return out;
}

// Turn a `trees` value into a list of { id, act } memberships. A bare string
// means "in this tree from the start"; an object may add `act` so a person only
// joins the tree once that act is reached (e.g. Nate is in the False Solanors
// tree only from act 2).
function normalizeTrees(trees: unknown): RawTreeMembership[] {
  if (!isArray(trees)) return [];
  const out: RawTreeMembership[] = [];
  for (const entry of trees) {
    if (isRecord(entry)) {
      const id = String(entry.id ?? "").trim();
      if (id) out.push({ id, act: asFiniteNumber(entry.act) });
    } else if (typeof entry === "string" && entry.trim()) {
      out.push({ id: entry.trim(), act: null });
    }
  }
  return out;
}

// Turn a `photos` value into a list of { name, act } objects. A bare string is
// accepted as shorthand for act 1, so hand-written files stay terse and older
// files keep working. `act` is the act in which the portrait is first seen.
function normalizePhotos(photos: unknown): Photo[] {
  if (!isArray(photos)) return [];
  const out: Photo[] = [];
  for (const photo of photos) {
    if (typeof photo === "string") {
      const name = photo.trim();
      if (name) out.push({ name, act: 1 });
    } else if (isRecord(photo)) {
      const name = String(photo.name ?? "").trim();
      if (name) out.push({ name, act: asFiniteNumber(photo.act) ?? 1 });
    }
  }
  return out;
}

// Turn a `facts` value into a list of non-empty strings. A bare string is
// accepted as a single fact, so a one-line entry stays terse.
function normalizeFacts(facts: unknown): string[] {
  const list: unknown[] = typeof facts === "string" ? [facts] : asArray(facts);
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    const text = entry.trim();
    if (text) out.push(text);
  }
  return out;
}

// Turn an `acts` value into a Map of act number -> name. Accepts either a list
// of { act, name } objects or a plain mapping { 1: "Prologue", ... }. Acts with
// no name fall back to "Act N" in the UI.
function normalizeActs(acts: unknown): Map<number, string> {
  const out = new Map<number, string>();
  const add = (act: unknown, name: unknown): void => {
    const n = Number(act);
    const label = String(name ?? "").trim();
    if (Number.isFinite(n) && label) out.set(n, label);
  };
  if (isArray(acts)) {
    for (const entry of acts) {
      if (isRecord(entry)) add(entry.act, entry.name);
    }
  } else if (isRecord(acts)) {
    for (const [key, value] of Object.entries(acts)) add(key, value);
  }
  return out;
}

// Build the styling for every known relationship type. The YAML may override
// the display name and formatting of any type; a type it does not mention keeps
// its default styling, and a type it does not recognise is an error.
function normalizeRelationshipStyles(
  raw: unknown
): Record<RelationshipTypeId, RelationshipStyle> {
  const styles = {} as Record<RelationshipTypeId, RelationshipStyle>;
  for (const id of RELATIONSHIP_TYPES) styles[id] = defaultRelationshipStyle(id);
  if (!isRecord(raw)) return styles;
  for (const [key, value] of Object.entries(raw)) {
    if (!isRelationshipTypeId(key)) {
      throw new Error(`unknown relationship type "${key}"`);
    }
    if (!isRecord(value) || typeof value.color !== "string" || value.color === "") {
      throw new Error(`relationship type "${key}" is missing a color`);
    }
    styles[key] = {
      color: value.color,
      label: typeof value.label === "string" ? value.label : key,
      dashed: value.dashed === true,
    };
  }
  return styles;
}

// The earliest act any of `photos` is first seen in, or null when there are
// none.
function earliestPhotoAct(photos: Photo[]): number | null {
  let earliest: number | null = null;
  for (const photo of photos) {
    if (earliest === null || photo.act < earliest) earliest = photo.act;
  }
  return earliest;
}

// Validate and fill in defaults for a parsed YAML document. Exported so tests
// can build synthetic families from plain objects without going through YAML.
export function normalizeFamily(raw: unknown): Family {
  if (!isRecord(raw)) {
    throw new Error("family file must contain a YAML mapping");
  }

  const relationshipTypes = normalizeRelationshipStyles(raw.relationshipTypes);

  // --- Parse the raw document, leaving acts nullable for now. ---
  const rawTrees = asArray(raw.trees).map((tree, index) => {
    if (!isRecord(tree) || typeof tree.id !== "string" || tree.id === "") {
      throw new Error(`tree #${index + 1} is missing an id`);
    }
    const id = tree.id;
    const label = typeof tree.label === "string" ? tree.label : id;
    return {
      id,
      label,
      // A tree's name can change over time, the same way a person's can:
      // `labels` holds { name, act, until } entries (a bare string is always
      // shown).
      labels: normalizeNames(tree.label ?? id),
      color: typeof tree.color === "string" ? tree.color : "#eeeeee",
      // Reveal priority: a character shared by several trees is "claimed" by
      // the highest-priority tree (1 is highest). It only gates which trees are
      // shown, never their left-to-right placement. Defaults to list order.
      priority: asFiniteNumber(tree.priority) ?? index + 1,
      index,
    };
  });
  const treeIds = new Set(rawTrees.map((t) => t.id));

  const rawPeople = asArray(raw.people).map((person, index) => {
    if (!isRecord(person) || typeof person.id !== "string" || person.id === "") {
      throw new Error(`person #${index + 1} is missing an id`);
    }
    const id = person.id;
    const trees = normalizeTrees(person.trees);
    for (const membership of trees) {
      if (!treeIds.has(membership.id)) {
        throw new Error(`person "${id}" references unknown tree "${membership.id}"`);
      }
    }
    const names = normalizeNames(person.names);
    return {
      id,
      names,
      // A person with no name is "fake": they are never drawn, but they still
      // reserve a column in their row so a line routed through them crosses the
      // generation in clear space (see buildStrokes).
      fake: names.length === 0,
      generation: asFiniteNumber(person.generation) ?? 0,
      order: asFiniteNumber(person.order) ?? index,
      trees,
      photos: normalizePhotos(person.photos),
      facts: normalizeFacts(person.facts),
      // Optional per-person act: the act the character themself appears in. It
      // does not affect when their portraits are revealed, so a character can
      // be on stage with no pictures until those acts are reached.
      act: asFiniteNumber(person.act),
    };
  });
  const personIds = new Set(rawPeople.map((p) => p.id));

  const rawRelationships = asArray(raw.relationships).map((rel, index) => {
    if (!isRecord(rel)) {
      throw new Error(`relationship #${index + 1} is not a mapping`);
    }
    const type = typeof rel.type === "string" ? rel.type : "";
    if (!isRelationshipTypeId(type)) {
      throw new Error(`relationship #${index + 1} has unknown type "${String(rel.type)}"`);
    }
    const from = typeof rel.from === "string" ? rel.from : "";
    const to = typeof rel.to === "string" ? rel.to : "";
    if (!personIds.has(from)) {
      throw new Error(`relationship #${index + 1} references unknown person "${from}"`);
    }
    if (!personIds.has(to)) {
      throw new Error(`relationship #${index + 1} references unknown person "${to}"`);
    }
    return {
      type,
      from,
      to,
      // Optional: the act this connection is first revealed in. Without it the
      // line appears as soon as both of its people are on stage.
      act: asFiniteNumber(rel.act),
    };
  });

  const actNames = normalizeActs(raw.acts);

  // The highest act any field is tagged with; the act slider runs from 1 to
  // this. A name's `until` does not raise it: an `until` past the final act
  // simply means the name is never dropped.
  let maxAct = 1;
  const bump = (act: number | null): void => {
    if (act !== null) maxAct = Math.max(maxAct, act);
  };
  for (const tree of rawTrees) for (const label of tree.labels) bump(label.act);
  for (const person of rawPeople) {
    bump(person.act);
    for (const photo of person.photos) bump(photo.act);
    for (const name of person.names) bump(name.act);
    for (const membership of person.trees) bump(membership.act);
  }
  for (const rel of rawRelationships) bump(rel.act);
  for (const act of actNames.keys()) bump(act);

  // --- Resolve every optional act to a concrete number. ---
  const finalizeNames = (names: RawName[]): Name[] =>
    names.map((name) => ({
      name: name.name,
      act: name.act ?? 1,
      until: name.until ?? maxAct,
    }));

  const trees: Tree[] = rawTrees.map((tree) => ({
    id: tree.id,
    label: tree.label,
    labels: finalizeNames(tree.labels),
    color: tree.color,
    priority: tree.priority,
    index: tree.index,
  }));
  const treeById = new Map<string, Tree>(trees.map((t): [string, Tree] => [t.id, t]));

  const people: Person[] = rawPeople.map((person) => ({
    id: person.id,
    names: finalizeNames(person.names),
    fake: person.fake,
    generation: person.generation,
    order: person.order,
    trees: person.trees.map((m): TreeMembership => ({ id: m.id, act: m.act ?? 1 })),
    photos: person.photos,
    facts: person.facts,
    act: person.act ?? earliestPhotoAct(person.photos) ?? Infinity,
  }));
  const personById = new Map<string, Person>(people.map((p): [string, Person] => [p.id, p]));

  const relationships: Relationship[] = rawRelationships.map((rel) => ({
    type: rel.type,
    from: rel.from,
    to: rel.to,
    act: rel.act ?? 1,
  }));

  return {
    title: typeof raw.title === "string" ? raw.title : "Family Tree",
    subtitle: typeof raw.subtitle === "string" ? raw.subtitle : "",
    treeMargin: asFiniteNumber(raw.treeMargin) ?? DEFAULT_TREE_MARGIN,
    relationshipTypes,
    trees,
    treeById,
    people,
    personById,
    relationships,
    actNames,
    maxAct,
  };
}

// Parse a YAML string into a normalised family. Shared by the browser entry
// point and the Node-side helpers.
export function parseFamily(text: string): Family {
  return normalizeFamily(parseYaml(text));
}
