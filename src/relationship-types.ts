// The relationship types the app understands. The set is fixed here so the rest
// of the code can rely on a closed union; the YAML only supplies the display
// name and formatting for each type (see `normalizeRelationshipStyles` in
// parse.ts).

export const RELATIONSHIP_TYPES = [
  "parent",
  "adoption",
  "ancestors",
  "lovers",
  "marriage",
] as const;

export type RelationshipTypeId = (typeof RELATIONSHIP_TYPES)[number];

// How a relationship type is drawn: its colour, its legend label, and whether
// its lines are dashed.
export interface RelationshipStyle {
  color: string;
  label: string;
  dashed: boolean;
}

// Draw order: higher priority is drawn on top and stays continuous, while
// lower-priority lines get a gap where they cross it.
export const RELATIONSHIP_PRIORITY: Record<RelationshipTypeId, number> = {
  parent: 0,
  adoption: 1,
  ancestors: 2,
  lovers: 3,
  marriage: 4,
};

// Styling for a type the YAML does not describe: a neutral grey line labelled
// with the type id.
export function defaultRelationshipStyle(id: RelationshipTypeId): RelationshipStyle {
  return { color: "#888888", label: id, dashed: false };
}

export function isRelationshipTypeId(value: string): value is RelationshipTypeId {
  return (RELATIONSHIP_TYPES as readonly string[]).includes(value);
}
