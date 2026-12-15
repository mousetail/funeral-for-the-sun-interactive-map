// The bottom act slider: wires the range input, keeps the act label in sync and
// shows a tooltip above the thumb while it is being dragged.

export interface ActSliderOptions {
  slider: HTMLInputElement;
  value: HTMLOutputElement | null;
  nameEl: HTMLElement | null;
  tip: HTMLElement | null;
  maxAct: number;
  actNameFor: (act: number) => string;
  initialAct: number;
  onActChange: (act: number) => void;
}

export interface ActSlider {
  setAct: (act: number) => void;
}

export function setupActSlider(options: ActSliderOptions): ActSlider {
  const { slider, value, nameEl, tip, maxAct, actNameFor, onActChange } = options;
  let act = options.initialAct;

  function updateLabel(): void {
    if (value) value.textContent = String(act);
    if (nameEl) nameEl.textContent = actNameFor(act);
  }

  // Reflect a new act on the slider and the label, then hand it to the caller.
  function setAct(next: number): void {
    act = next;
    slider.value = String(act);
    updateLabel();
    onActChange(act);
  }

  slider.min = "1";
  slider.max = String(maxAct);
  slider.value = String(act);
  slider.disabled = maxAct <= 1;
  updateLabel();

  // Tooltip that rides above the thumb while the slider is being moved.
  let tipTimer: ReturnType<typeof setTimeout> | null = null;
  function positionTip(): void {
    if (!tip) return;
    const min = Number(slider.min);
    const max = Number(slider.max);
    const frac = max > min ? (act - min) / (max - min) : 0;
    const thumb = 22; // approximate native thumb width
    tip.style.left = thumb / 2 + frac * Math.max(0, slider.clientWidth - thumb) + "px";
  }
  function showTip(): void {
    if (!tip) return;
    tip.textContent = actNameFor(act) || "Act " + act;
    positionTip();
    tip.hidden = false;
  }
  function hideTip(): void {
    if (!tip) return;
    tip.hidden = true;
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
  }

  slider.addEventListener("input", function () {
    setAct(Number(slider.value));
    showTip();
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(hideTip, 1100);
  });
  slider.addEventListener("pointerdown", showTip);
  slider.addEventListener("pointerup", hideTip);
  slider.addEventListener("pointercancel", hideTip);
  slider.addEventListener("blur", hideTip);
  window.addEventListener("resize", positionTip);

  return { setAct };
}
