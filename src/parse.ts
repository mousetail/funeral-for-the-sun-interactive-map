// Parsing and normalisation: turn a YAML document into a validated `family`
// object (trees, people, relationships and acts). This module has no Node or
// DOM dependencies, so it runs both in the browser (bundled by Vite) and under
// `node --test`.
//
// `unknown` is confined to this module: the raw YAML document is narrowed here
// and everything that leaves the module is fully typed.

import { load as parseYaml } from "js-yaml";
import { DEFAULT_TREE_MARGIN } from "./geometry.js";

export interface Name {
  name: string;
  act: number | null;
  until: number | null;
}

export interface TreeMembership {
  id: string;
  act: number | null;
}

export interface Photo {
  name: string;
  act: number;
}

export interface RelationshipType {
  color: string;
  label: string;
  dashed: boolean;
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
  act: number | null;
}

export interface Relationship {
  type: string;
  from: string;
  to: string;
  act: number | null;
}

export interface Family {
  title: string;
  subtitle: string;
  treeMargin: number;
  relationshipTypes: Record<string, RelationshipType>;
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

// Turn a `names` value into a list of { name, act, until } objects. Accepts a
// list, or a single string that may contain "A.K.A." separators. A bare string
// has no act window, so it is always shown.
//
// `act` is the first act the name is used in and `until` is the last; either may
// be omitted. A name can therefore change partway through (e.g. a character is
// only named "Franco Solanor" until act 4, then "Franco Solanor XVI").
export function normalizeNames(names: unknown): Name[] {
  const list: unknown[] = typeof names === "string" ? [names] : asArray(names);
  const out: Name[] = [];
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
export function normalizeTrees(trees: unknown): TreeMembership[] {
  if (!isArray(trees)) return [];
  const out: TreeMembership[] = [];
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
export function normalizePhotos(photos: unknown): Photo[] {
  if (!isArray(photos)) return [];
  return photos
    .map((photo): Photo => {
      if (typeof photo === "string") return { name: photo.trim(), act: 1 };
      if (isRecord(photo)) {
        return {
          name: String(photo.name ?? "").trim(),
          act: asFiniteNumber(photo.act) ?? 1,
        };
      }
      return { name: "", act: 1 };
    })
    .filter((photo) => photo.name.length > 0);
}

// Turn an `acts` value into a Map of act number -> name. Accepts either a list
// of { act, name } objects or a plain mapping { 1: "Prologue", ... }. Acts with
// no name fall back to "Act N" in the UI.
export function normalizeActs(acts: unknown): Map<number, string> {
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

// Validate and fill in defaults for a parsed YAML document.
export function normalizeFamily(raw: unknown): Family {
  if (!isRecord(raw)) {
    throw new Error("family file must contain a YAML mapping");
  }

  const relationshipTypes: Record<string, RelationshipType> = {};
  if (isRecord(raw.relationshipTypes)) {
    for (const [key, value] of Object.entries(raw.relationshipTypes)) {
      if (!isRecord(value) || typeof value.color !== "string" || value.color === "") {
        throw new Error(`relationship type "${key}" is missing a color`);
      }
      relationshipTypes[key] = {
        color: value.color,
        label: typeof value.label === "string" ? value.label : "",
        dashed: value.dashed === true,
      };
    }
  }

  const trees: Tree[] = asArray(raw.trees).map((tree, index) => {
    if (!isRecord(tree) || typeof tree.id !== "string" || tree.id === "") {
      throw new Error(`tree #${index + 1} is missing an id`);
    }
    const id = tree.id;
    const label = typeof tree.label === "string" ? tree.label : id;
    return {
      id,
      label,
      // A tree's name can change over time, the same way a person's can: `labels`
      // holds { name, act, until } entries (a bare string is always shown).
      labels: normalizeNames(tree.label ?? id),
      color: typeof tree.color === "string" ? tree.color : "#eeeeee",
      // Reveal priority: a character shared by several trees is "claimed" by
      // the highest-priority tree (1 is highest). It only gates which trees are
      // shown, never their left-to-right placement. Defaults to list order.
      priority: asFiniteNumber(tree.priority) ?? index + 1,
      index,
    };
  });
  const treeById = new Map<string, Tree>(trees.map((t): [string, Tree] => [t.id, t]));
  const actNames = normalizeActs(raw.acts);

  const people: Person[] = asArray(raw.people).map((person, index) => {
    if (!isRecord(person) || typeof person.id !== "string" || person.id === "") {
      throw new Error(`person #${index + 1} is missing an id`);
    }
    const id = person.id;
    const personTrees = normalizeTrees(person.trees);
    for (const membership of personTrees) {
      if (!treeById.has(membership.id)) {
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
      trees: personTrees,
      photos: normalizePhotos(person.photos),
      // Optional per-person act: the act the character themself appears in. It
      // does not affect when their portraits are revealed, so a character can
      // be on stage with no pictures until those acts are reached.
      act: asFiniteNumber(person.act),
    };
  });
  const personById = new Map<string, Person>(people.map((p): [string, Person] => [p.id, p]));

  const relationships: Relationship[] = asArray(raw.relationships).map((rel, index) => {
    if (!isRecord(rel)) {
      throw new Error(`relationship #${index + 1} is not a mapping`);
    }
    const type = typeof rel.type === "string" ? rel.type : "";
    if (!(type in relationshipTypes)) {
      throw new Error(`relationship #${index + 1} has unknown type "${String(rel.type)}"`);
    }
    const from = typeof rel.from === "string" ? rel.from : "";
    const to = typeof rel.to === "string" ? rel.to : "";
    if (!personById.has(from)) {
      throw new Error(`relationship #${index + 1} references unknown person "${from}"`);
    }
    if (!personById.has(to)) {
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

  // The highest act any character or portrait is tagged with; the act slider
  // runs from 1 to this.
  let maxAct = 1;
  for (const person of people) {
    if (person.act !== null) maxAct = Math.max(maxAct, person.act);
    for (const photo of person.photos) maxAct = Math.max(maxAct, photo.act);
    for (const name of person.names) {
      if (name.act !== null) maxAct = Math.max(maxAct, name.act);
    }
    for (const membership of person.trees) {
      if (membership.act !== null) maxAct = Math.max(maxAct, membership.act);
    }
  }
  for (const rel of relationships) {
    if (rel.act !== null) maxAct = Math.max(maxAct, rel.act);
  }
  for (const act of actNames.keys()) maxAct = Math.max(maxAct, act);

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
