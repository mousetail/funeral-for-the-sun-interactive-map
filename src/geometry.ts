// Node geometry (in SVG user units), shared by the layout, relationship and
// rendering modules.

// A point in SVG user units. Shared by the layout, relationship and rendering
// modules so they all speak the same coordinate type.
export interface Point {
  x: number;
  y: number;
}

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
const FAKE_W = 0; // a fake person reserves no width; it only contributes a row

// Vertical offset from a node's top to the middle of its name plate. A bridge
// has no plate, but it still connects at this height so a horizontal segment
// and a vertical one meet at a single point and can be joined with an arc.
const NAME_TAG_DY = PHOTO_D - PHOTO_OVERLAP + PLATE_H / 2;

// How far above the name plate a line from the top stops when the person has no
// portrait: with no photo the top of the node is empty, so the line reaches down
// to just short of the plate instead of ending in mid-air.
const NO_PHOTO_GAP = 4;

export {
  NODE_W,
  PLATE_H,
  PHOTO_D,
  PHOTO_OVERLAP,
  PHOTO_PAD,
  NODE_H,
  COL_GAP,
  ROW_H,
  PAD_X,
  PAD_TOP,
  PAD_BOTTOM,
  DEFAULT_TREE_MARGIN,
  BUS_STAGGER,
  CORNER_RADIUS,
  ADOPTION_DX,
  ADOPTION_DY,
  FAKE_W,
  NAME_TAG_DY,
  NO_PHOTO_GAP,
};
