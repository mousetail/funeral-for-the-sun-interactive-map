// Pan / zoom viewer: owns the camera and wires the pointer, wheel, keyboard,
// button and resize events that drive it. The camera is read only through the
// transitions in camera.ts and replaced wholesale on every event.

import {
  MARGIN,
  reset as resetCamera,
  fit as fitCamera,
  zoomAt as zoomAtCamera,
  panBy as panByCamera,
  clearFit,
  resize as resizeCamera,
} from "./camera.js";
import type { Camera } from "./camera.js";
import type { Point } from "./geometry.js";

export interface Viewer {
  resize: (width: number, height: number) => void;
}

function requireElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error("missing element: " + selector);
  }
  return element;
}

// A tap (a press and release with no meaningful movement) on a node calls
// `onNodeClick` with that person's id; a tap on empty space calls it with null,
// so the caller can close an open panel. A drag never counts as a tap.
export function setupViewer(
  contentW: number,
  contentH: number,
  onNodeClick: ((personId: string | null) => void) | null = null
): Viewer {
  const viewport = requireElement<HTMLElement>("#viewport");
  const canvas = requireElement<HTMLElement>("#canvas");
  const readout = requireElement<HTMLElement>("#readout");
  const hint = requireElement<HTMLElement>("#hint");

  let CONTENT_W = contentW;
  let CONTENT_H = contentH;

  let camera: Camera = resetCamera(
    CONTENT_W,
    CONTENT_H,
    viewport.clientWidth,
    viewport.clientHeight
  );

  function apply(): void {
    canvas.style.transform =
      "translate(" + camera.tx + "px, " + camera.ty + "px) scale(" + camera.scale + ")";
    readout.textContent = Math.round(camera.scale * 100) + "%";
  }

  // Vertical space at the bottom taken up by the act slider (plus a margin), so
  // a fitted tree never hides behind it.
  function bottomInset(): number {
    const control = document.querySelector<HTMLElement>("#act-control");
    if (!control) return 0;
    const rect = control.getBoundingClientRect();
    if (rect.height === 0) return 0;
    const gap = parseFloat(getComputedStyle(control).bottom) || 0;
    return rect.height + gap + MARGIN;
  }

  function reset(): void {
    camera = resetCamera(CONTENT_W, CONTENT_H, viewport.clientWidth, viewport.clientHeight);
    apply();
  }

  function fit(): void {
    camera = fitCamera(
      CONTENT_W,
      CONTENT_H,
      viewport.clientWidth,
      viewport.clientHeight,
      bottomInset()
    );
    apply();
  }

  function zoomCenter(factor: number): void {
    camera = zoomAtCamera(
      camera,
      viewport.clientWidth / 2,
      viewport.clientHeight / 2,
      factor
    );
    apply();
  }

  // --- Pointer panning and pinch zooming ---
  const pointers = new Map<number, Point>();
  let pinchDist = 0;
  let lastMid: Point | null = null;
  // Tap detection: where the gesture started and whether it has moved enough to
  // count as a drag rather than a click.
  const TAP_SLOP = 5;
  let downX = 0;
  let downY = 0;
  let moved = false;

  function pointerList(): Point[] {
    return Array.from(pointers.values());
  }

  function distanceBetween(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function midpointOf(a: Point, b: Point): Point {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  viewport.addEventListener("pointerdown", function (event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    viewport.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) {
      viewport.classList.add("dragging");
      downX = event.clientX;
      downY = event.clientY;
      moved = false;
    } else if (pointers.size === 2) {
      const pair = pointerList();
      const a = pair[0];
      const b = pair[1];
      if (a !== undefined && b !== undefined) {
        pinchDist = distanceBetween(a, b);
        lastMid = midpointOf(a, b);
      }
    }
    hideHint();
  });

  viewport.addEventListener("pointermove", function (event) {
    const previous = pointers.get(event.pointerId);
    if (previous === undefined) return;
    // Any pointer movement leaves fit mode, even a pinch that does not pan.
    camera = clearFit(camera);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (Math.hypot(event.clientX - downX, event.clientY - downY) > TAP_SLOP) {
      moved = true;
    }

    if (pointers.size === 1) {
      camera = panByCamera(camera, event.clientX - previous.x, event.clientY - previous.y);
      apply();
    } else if (pointers.size === 2) {
      const pair = pointerList();
      const a = pair[0];
      const b = pair[1];
      if (a === undefined || b === undefined) return;
      const mid = midpointOf(a, b);
      const dist = distanceBetween(a, b);
      if (pinchDist > 0) {
        const rect = viewport.getBoundingClientRect();
        camera = zoomAtCamera(camera, mid.x - rect.left, mid.y - rect.top, dist / pinchDist);
      }
      if (lastMid) {
        camera = panByCamera(camera, mid.x - lastMid.x, mid.y - lastMid.y);
      }
      pinchDist = dist;
      lastMid = mid;
      apply();
    }
  });

  function endPointer(event: PointerEvent): void {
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

  viewport.addEventListener("pointerup", function (event) {
    const isTap = !moved && pointers.size === 1;
    endPointer(event);
    if (!isTap || onNodeClick === null) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const node = target?.closest("[data-person-id]") ?? null;
    onNodeClick(node?.getAttribute("data-person-id") ?? null);
  });
  viewport.addEventListener("pointercancel", endPointer);

  // A focused node opens its sidebar on Enter or Space, matching the click.
  viewport.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (onNodeClick === null) return;
    const active = document.activeElement;
    const id = active instanceof Element ? active.getAttribute("data-person-id") : null;
    if (id === null) return;
    event.preventDefault();
    onNodeClick(id);
  });

  // --- Wheel zoom, anchored at the cursor ---
  viewport.addEventListener("wheel", function (event) {
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.0015;
    const factor = Math.exp(-event.deltaY * unit);
    camera = zoomAtCamera(camera, event.clientX - rect.left, event.clientY - rect.top, factor);
    apply();
    hideHint();
  }, { passive: false });

  // --- Keyboard ---
  viewport.addEventListener("keydown", function (event) {
    const step = 60;
    switch (event.key) {
      case "ArrowLeft": camera = panByCamera(camera, step, 0); break;
      case "ArrowRight": camera = panByCamera(camera, -step, 0); break;
      case "ArrowUp": camera = panByCamera(camera, 0, step); break;
      case "ArrowDown": camera = panByCamera(camera, 0, -step); break;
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
  requireElement<HTMLElement>("#zoom-in").addEventListener("click", function () {
    zoomCenter(1.25);
  });
  requireElement<HTMLElement>("#zoom-out").addEventListener("click", function () {
    zoomCenter(1 / 1.25);
  });
  requireElement<HTMLElement>("#zoom-fit").addEventListener("click", fit);
  requireElement<HTMLElement>("#zoom-reset").addEventListener("click", reset);

  // --- Hint ---
  const hintTimer = window.setTimeout(hideHint, 7000);
  function hideHint(): void {
    if (hint.classList.contains("hidden")) return;
    hint.classList.add("hidden");
    window.clearTimeout(hintTimer);
  }

  window.addEventListener("resize", function () {
    if (camera.fit) fit();
    else apply();
  });

  reset();

  return {
    // The content box grows and shrinks as acts are revealed. When the view is
    // fitted, re-fit the new tree; otherwise keep the camera anchored on the
    // content's centre (rather than its top-left corner) so the tree grows and
    // shrinks around the middle of the screen.
    resize: function (width: number, height: number): void {
      const oldW = CONTENT_W;
      const oldH = CONTENT_H;
      CONTENT_W = width;
      CONTENT_H = height;
      if (camera.fit) {
        fit();
      } else {
        camera = resizeCamera(camera, oldW, oldH, width, height);
        apply();
      }
    },
  };
}
