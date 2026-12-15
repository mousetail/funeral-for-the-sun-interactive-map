// The spoiler gate: a checkbox that unlocks the continue button, which records
// the acknowledgement and reveals the tree.

export interface GateOptions {
  gate: HTMLElement;
  check: HTMLInputElement;
  continueButton: HTMLButtonElement;
  ackKey: string;
  onContinue: () => void;
}

export function setupGate(options: GateOptions): void {
  const { gate, check, continueButton, ackKey, onContinue } = options;

  check.addEventListener("change", function () {
    continueButton.disabled = !check.checked;
  });

  continueButton.addEventListener("click", function () {
    try {
      localStorage.setItem(ackKey, "1");
    } catch { /* storage unavailable */ }
    gate.hidden = true;
    onContinue();
  });
}
