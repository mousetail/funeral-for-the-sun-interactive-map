#!/usr/bin/env node
// Build a portrait sprite sheet + manifest from a directory of imported PNGs.
//
// Every PNG in the photo directory is packed into one sheet, so adding or
// removing a `photos:` reference in family.yaml never needs a rebuild — only
// adding or removing an image file does.
//
// Usage:
//   node scripts/build-sprites.mjs [--photos <dir>] [--out <dir>] [--cell <px>] [--yaml <file>]
//
// Each portrait is centre-cropped to a square (matching the old
// `preserveAspectRatio="slice"` crop) and scaled to `--cell` pixels, then laid
// out on a fixed grid. The manifest maps each normalised photo key to its cell.

import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { load as parseYaml } from "js-yaml";
import { baseNameOf, photoKey } from "../src/photos.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");

// Default photo directory: the Godot imported-assets folder next to the repo.
const DEFAULT_PHOTO_DIR =
  "/home/mousetail/GodotPCKExplorer_1.6.0_native-console-linux-64/data/.godot/imported/portraits";
const DEFAULT_OUT = path.join(ROOT, "public", "sprites");
const DEFAULT_YAML = path.join(ROOT, "family.yaml");
const DEFAULT_CELL = 256;
const MAX_SHEET_W = 4096; // widest sheet we will lay out

function parseArgs(argv) {
  const options = {
    photos: DEFAULT_PHOTO_DIR,
    out: DEFAULT_OUT,
    yaml: DEFAULT_YAML,
    cell: DEFAULT_CELL,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--photos") options.photos = argv[++i];
    else if (arg === "--out") options.out = argv[++i];
    else if (arg === "--yaml") options.yaml = argv[++i];
    else if (arg === "--cell") {
      options.cell = Number(argv[++i]);
      if (!Number.isFinite(options.cell) || options.cell <= 0) {
        throw new Error("--cell expects a positive number");
      }
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return options;
}

// Centre-crop an image to a square and scale it to `cell` x `cell`.
async function cellBuffer(file, cell) {
  const meta = await sharp(file).metadata();
  const side = Math.min(meta.width, meta.height);
  const left = Math.floor((meta.width - side) / 2);
  const top = Math.floor((meta.height - side) / 2);
  return sharp(file)
    .extract({ left, top, width: side, height: side })
    .resize(cell, cell)
    .png()
    .toBuffer();
}

// Warn about any portrait referenced by the YAML that the sheet does not have.
async function checkReferences(yamlPath, cells) {
  let raw;
  try {
    raw = parseYaml(await readFile(yamlPath, "utf8"));
  } catch {
    return; // no YAML to check against
  }
  const referenced = new Set();
  for (const person of raw?.people ?? []) {
    for (const photo of person.photos ?? []) {
      const name = typeof photo === "string" ? photo : photo?.name;
      if (name) referenced.add(photoKey(name));
    }
  }
  const missing = [...referenced].filter((key) => !cells[key]);
  if (missing.length > 0) {
    console.warn(
      `  warning: ${missing.length} referenced portrait(s) not found: ${missing.join(", ")}`
    );
  }
}

async function main() {
  const { photos, out, yaml, cell } = parseArgs(process.argv.slice(2));

  let entries;
  try {
    entries = await readdir(photos);
  } catch {
    console.warn(`No photos found in ${photos}`);
    return;
  }

  const files = entries.filter((f) => /\.png$/i.test(f)).sort();
  if (files.length === 0) {
    console.warn(`No PNG files in ${photos}`);
    return;
  }

  const items = [];
  const seen = new Set();
  for (const file of files) {
    const key = photoKey(baseNameOf(file));
    if (!key) continue;
    if (seen.has(key)) {
      console.warn(`  warning: duplicate portrait key "${key}" (${file}); keeping the first`);
      continue;
    }
    seen.add(key);
    items.push({ key, buffer: await cellBuffer(path.join(photos, file), cell) });
  }

  const cols = Math.max(1, Math.floor(MAX_SHEET_W / cell));
  const rows = Math.ceil(items.length / cols);
  const width = cols * cell;
  const height = rows * cell;

  const composites = items.map((item, i) => ({
    input: item.buffer,
    left: (i % cols) * cell,
    top: Math.floor(i / cols) * cell,
  }));

  await mkdir(out, { recursive: true });
  await sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(composites)
    .png()
    .toFile(path.join(out, "sprite.png"));

  const cells = {};
  items.forEach((item, i) => {
    cells[item.key] = {
      x: (i % cols) * cell,
      y: Math.floor(i / cols) * cell,
      w: cell,
      h: cell,
    };
  });

  const manifest = { image: "sprite.png", cell, width, height, cells };
  await writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 1));

  console.log(`Packed ${items.length} portraits from ${photos}`);
  console.log(`  sheet:    ${width} x ${height} (${cols} x ${rows} cells of ${cell}px)`);
  console.log(`  sprite:   ${path.join(out, "sprite.png")}`);
  console.log(`  manifest: ${path.join(out, "manifest.json")}`);
  await checkReferences(yaml, cells);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
