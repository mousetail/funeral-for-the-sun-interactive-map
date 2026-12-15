// Portrait resolution: reduce a portrait name or an imported filename to the
// lookup key used by the sprite sheet.

// Reduce a name to a comparison key: lowercase, accent-stripped.
export function photoKey(name: string): string {
  return name.toLowerCase().normalize("NFD");
}

// Recover the original asset name from an imported filename such as
// "panfilovasconcelos.png-<hash>.s3tc.png" -> "panfilovasconcelos".
export function baseNameOf(file: string): string {
  const match = file.match(/^(.*)\.png-[0-9a-f]+(?:\.s3tc)?\.png$/i);
  if (match) return match[1];
  return file.replace(/\.(png|ctex)$/i, "");
}
