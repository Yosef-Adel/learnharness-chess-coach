/** Tiny DOM helpers. All text goes in via textContent; no HTML strings from data. */

export function el<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  options: { className?: string; text?: string; attrs?: Record<string, string> } = {},
  ...children: (Node | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  for (const [key, value] of Object.entries(options.attrs ?? {})) node.setAttribute(key, value);
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Collects cleanups and runs them once, in reverse order, tolerating failures. */
export class Disposer {
  private readonly fns: (() => void)[] = [];
  private done = false;

  constructor(signal?: AbortSignal) {
    signal?.addEventListener("abort", () => this.dispose(), { once: true });
  }

  get disposed(): boolean {
    return this.done;
  }

  add(fn: (() => void) | { dispose(): void } | undefined | null): void {
    if (!fn) return;
    const call = typeof fn === "function" ? fn : () => fn.dispose();
    if (this.done) { try { call(); } catch { /* ignore */ } return; }
    this.fns.push(call);
  }

  dispose = (): void => {
    if (this.done) return;
    this.done = true;
    for (const fn of this.fns.splice(0).reverse()) { try { fn(); } catch { /* keep going */ } }
  };
}

export const CLASSIFICATION_LABEL: Record<string, string> = {
  best: "Best",
  good: "Good",
  inaccuracy: "Inaccuracy",
  mistake: "Mistake",
  blunder: "Blunder",
  illegal: "Illegal",
};

export const CLASSIFICATION_COLOUR: Record<string, string> = {
  best: "var(--lhcc-best)",
  good: "var(--lhcc-good)",
  inaccuracy: "var(--lhcc-inaccuracy)",
  mistake: "var(--lhcc-mistake)",
  blunder: "var(--lhcc-blunder)",
  illegal: "var(--lhcc-blunder)",
};

export const CLASSIFICATION_GLYPH: Record<string, string> = {
  best: "★",
  good: "✓",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
};

export function formatDate(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export const ENGINE_INSTALL_HINT = "Install Stockfish: brew install stockfish (macOS) or apt install stockfish (Linux), then set its path in Chess Coach settings if it is not found automatically.";

/** True when an error message means the engine itself is missing or dead, rather than a bad input. */
export function isEngineUnavailable(message: string | undefined | null): boolean {
  return /stockfish (was )?not found|no executable stockfish|engine (is )?(not running|unavailable|has been shut down)|could not run stockfish|stockfish exited|stockfish is unavailable/i.test(message ?? "");
}

/** A friendly, action-oriented message for engine failures; other errors pass through with the given prefix. */
export function engineErrorText(prefix: string, message: string | undefined | null): string {
  return isEngineUnavailable(message) ? `Stockfish is not available, so ${prefix}. ${ENGINE_INSTALL_HINT}` : `${prefix[0]!.toUpperCase()}${prefix.slice(1)}: ${message ?? "unknown error"}`;
}
