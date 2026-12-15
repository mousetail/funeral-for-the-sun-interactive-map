// Pure camera state for the pan/zoom viewer: the scale, the translation and
// whether the view is currently fitted to the content. Every transition returns
// a fresh camera value; nothing here touches the DOM.

export interface Camera {
  scale: number;
  tx: number;
  ty: number;
  fit: boolean;
}

export const MIN_SCALE = 0.05;
export const MAX_SCALE = 8;

// Breathing room left around a fitted tree, and the gap the act slider reserves
// at the bottom of the viewport.
export const MARGIN = 24;

export function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

// Centre the content in the viewport at 100%, so the tree opens on its middle
// rather than its top-left corner.
export function reset(
  contentW: number,
  contentH: number,
  vw: number,
  vh: number
): Camera {
  const scale = 1;
  return {
    scale,
    tx: (vw - contentW * scale) / 2,
    ty: (vh - contentH * scale) / 2,
    fit: false,
  };
}

// Fit the whole content into the viewport, leaving MARGIN around it and `inset`
// free at the bottom for the act slider.
export function fit(
  contentW: number,
  contentH: number,
  vw: number,
  vh: number,
  inset: number
): Camera {
  const s = Math.min(
    (vw - MARGIN * 2) / contentW,
    (vh - MARGIN * 2 - inset) / contentH
  );
  const scale = clampScale(s);
  return {
    scale,
    // Centre the tree in the area above the slider rather than the whole window.
    tx: (vw - contentW * scale) / 2,
    ty: (vh - inset - contentH * scale) / 2,
    fit: true,
  };
}

// Zoom by a factor keeping the point (cx, cy) in viewport coordinates fixed.
export function zoomAt(
  camera: Camera,
  cx: number,
  cy: number,
  factor: number
): Camera {
  const next = clampScale(camera.scale * factor);
  if (next === camera.scale) return camera;
  const k = next / camera.scale;
  return {
    scale: next,
    tx: cx - k * (cx - camera.tx),
    ty: cy - k * (cy - camera.ty),
    fit: false,
  };
}

// Leave fit mode without moving the camera. Any manual gesture does this, so a
// later resize keeps the camera where the user put it instead of re-fitting.
export function clearFit(camera: Camera): Camera {
  return { ...camera, fit: false };
}

// Translate the camera by a viewport-space delta.
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return {
    scale: camera.scale,
    tx: camera.tx + dx,
    ty: camera.ty + dy,
    fit: false,
  };
}

// The content box grows and shrinks as acts are revealed. Keep the camera
// anchored on the content's centre (rather than its top-left corner) so the tree
// grows and shrinks around the middle of the screen. `fit` is preserved: the
// caller re-fits instead when the view is fitted.
export function resize(
  camera: Camera,
  oldW: number,
  oldH: number,
  newW: number,
  newH: number
): Camera {
  return {
    scale: camera.scale,
    tx: camera.tx + ((oldW - newW) * camera.scale) / 2,
    ty: camera.ty + ((oldH - newH) * camera.scale) / 2,
    fit: camera.fit,
  };
}
