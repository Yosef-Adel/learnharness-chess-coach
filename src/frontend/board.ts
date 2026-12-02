/**
 * Thin, disposable wrapper around cm-chessboard (MIT) with chess.js legality.
 * Every board belongs to one mount and is destroyed with it.
 */
import { Chessboard, COLOR, INPUT_EVENT_TYPE, BORDER_TYPE } from "cm-chessboard/src/Chessboard.js";
import { Arrows, ARROW_TYPE } from "cm-chessboard/src/extensions/arrows/Arrows.js";
import { Markers, MARKER_TYPE } from "cm-chessboard/src/extensions/markers/Markers.js";
import { PromotionDialog } from "cm-chessboard/src/extensions/promotion-dialog/PromotionDialog.js";
import { Accessibility } from "cm-chessboard/src/extensions/accessibility/Accessibility.js";
import { Chess, type Move } from "chess.js";
import { describeScore, formatScore, winPercent, type Score } from "../shared/chess-core.ts";

const ASSETS_URL = new URL("./assets/", import.meta.url).href;

export type ArrowColour = "green" | "red" | "blue" | "yellow" | "grey";
export interface ArrowSpec { from: string; to: string; colour?: ArrowColour }

const ARROWS: Record<ArrowColour, unknown> = {
  green: ARROW_TYPE.success,
  red: ARROW_TYPE.danger,
  blue: ARROW_TYPE.info,
  yellow: ARROW_TYPE.warning,
  grey: ARROW_TYPE.secondary,
};

export interface BoardOptions {
  fen: string;
  orientation?: "white" | "black";
  arrows?: ArrowSpec[];
  highlights?: string[];
  /** Allow the given colour (or whichever side is to move, with "both") to move pieces; omit for a view-only board. */
  interactive?: "w" | "b" | "both";
  onMove?: (move: Move) => void;
  size?: "small" | "medium" | "large";
  label?: string;
}

export interface BoardHandle {
  readonly element: HTMLElement;
  setPosition(fen: string, animate?: boolean): void;
  setArrows(arrows: ArrowSpec[]): void;
  setHighlights(squares: string[]): void;
  setInteractive(colour: "w" | "b" | "both" | null): void;
  setOrientation(orientation: "white" | "black"): void;
  fen(): string;
  /** Focus the board for keyboard move input (a no-op for view-only boards). */
  focus(): void;
  dispose(): void;
}

type CmBoard = InstanceType<typeof Chessboard> & {
  addArrow(type: unknown, from: string, to: string): void;
  removeArrows(): void;
  addMarker(type: unknown, square: string): void;
  removeMarkers(type?: unknown): void;
  showPromotionDialog(square: string, colour: string, callback: (result: { type: string; piece?: string }) => void): void;
};

export function mountBoard(container: HTMLElement, options: BoardOptions): BoardHandle {
  const document = container.ownerDocument;
  const element = document.createElement("div");
  element.className = `lhcc-board lhcc-board--${options.size ?? "medium"}`;
  // Boards that can take moves are focusable "applications" (arrow keys + Enter via cm-chessboard); the rest are images.
  const keyboard = typeof options.onMove === "function";
  element.setAttribute("role", keyboard ? "group" : "img");
  container.append(element);

  let fen = options.fen;
  let interactive: "w" | "b" | "both" | null = options.interactive ?? null;
  let disposed = false;
  const describe = () => {
    const label = boardLabel(fen, options.label);
    element.setAttribute("aria-label", label);
    element.querySelector("svg")?.setAttribute("aria-label", keyboard ? `${label} Use the arrow keys to pick a square, Enter to select, Escape to cancel.` : label);
  };
  describe();
  const reducedMotion = typeof document.defaultView?.matchMedia === "function" && document.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const board = new Chessboard(element, {
    position: fen,
    orientation: options.orientation === "black" ? COLOR.black : COLOR.white,
    assetsUrl: ASSETS_URL,
    style: {
      cssClass: "lhcc",
      showCoordinates: true,
      borderType: BORDER_TYPE.none,
      pieces: { file: "pieces/standard.svg" },
      animationDuration: reducedMotion ? 0 : 180,
    },
    extensions: [
      { class: Markers, props: { autoMarkers: MARKER_TYPE.square } },
      { class: Arrows },
      { class: PromotionDialog },
      ...(keyboard ? [{ class: Accessibility, props: { keyboardMoveInput: true, movePieceForm: false, boardAsTable: false, piecesAsList: false, brailleNotationInAlt: false } }] : []),
    ],
  }) as CmBoard;
  describe();

  const drawAnnotations = (arrows: ArrowSpec[], highlights: string[]) => {
    board.removeArrows();
    board.removeMarkers(MARKER_TYPE.frame);
    for (const square of highlights) board.addMarker(MARKER_TYPE.frame, square);
    for (const arrow of arrows) board.addArrow(ARROWS[arrow.colour ?? "green"], arrow.from, arrow.to);
  };
  let arrows = options.arrows ?? [];
  let highlights = options.highlights ?? [];
  drawAnnotations(arrows, highlights);

  const enable = () => {
    board.disableMoveInput();
    if (!interactive) return;
    board.enableMoveInput((event: { type: string; squareFrom: string; squareTo?: string }) => {
      if (disposed) return false;
      const chess = new Chess(fen);
      switch (event.type) {
        case INPUT_EVENT_TYPE.moveInputStarted:
          return chess.moves({ square: event.squareFrom as never, verbose: true }).length > 0;
        case INPUT_EVENT_TYPE.validateMoveInput: {
          const candidates = chess.moves({ verbose: true }).filter(move => move.from === event.squareFrom && move.to === event.squareTo);
          if (candidates.length === 0) return false;
          if (candidates.some(move => move.promotion)) {
            board.showPromotionDialog(event.squareTo!, chess.turn() === "w" ? COLOR.white : COLOR.black, result => {
              if (disposed || result.type !== "pieceSelected" || !result.piece) { board.setPosition(fen, true); return; }
              commit(chess, { from: event.squareFrom, to: event.squareTo!, promotion: result.piece.charAt(1) });
            });
            return true;
          }
          commit(chess, { from: event.squareFrom, to: event.squareTo! });
          return true;
        }
        default:
          return true;
      }
    }, interactive === "both" ? undefined : interactive === "w" ? COLOR.white : COLOR.black);
  };

  const commit = (chess: Chess, move: { from: string; to: string; promotion?: string }) => {
    let played: Move;
    try { played = chess.move(move); }
    catch { void board.setPosition(fen, true); return; }
    fen = played.after;
    describe();
    // Castling, en passant and promotion move more than one piece: sync the full position.
    queueMicrotask(() => { if (!disposed) void board.setPosition(fen, false); });
    options.onMove?.(played);
  };

  enable();

  return {
    element,
    setPosition(next, animate = true) {
      if (disposed) return;
      fen = next;
      describe();
      void board.setPosition(next, animate && !reducedMotion);
    },
    setArrows(next) { if (!disposed) { arrows = next; drawAnnotations(arrows, highlights); } },
    setHighlights(next) { if (!disposed) { highlights = next; drawAnnotations(arrows, highlights); } },
    setInteractive(colour) { if (!disposed) { interactive = colour; enable(); } },
    setOrientation(orientation) { if (!disposed) void board.setOrientation(orientation === "black" ? COLOR.black : COLOR.white, false); },
    fen: () => fen,
    focus() { (element.querySelector("svg") as SVGElement | null)?.focus?.(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { board.destroy(); } finally { element.remove(); }
    },
  };
}

/** Accessible name for a board: the caller's label, the side to move and the FEN. */
export function boardLabel(fen: string, label?: string): string {
  const side = fen.split(/\s+/)[1] === "b" ? "Black" : "White";
  return `${label ?? "Chess board"}. ${side} to move. FEN: ${fen}`;
}

/** A small vertical evaluation bar (White at the bottom) with a readable number under it. */
export function mountEvalBar(container: HTMLElement, score: Score | null, orientation: "white" | "black" = "white"): { update(score: Score | null): void; dispose(): void } {
  const document = container.ownerDocument;
  const wrap = document.createElement("div");
  wrap.className = "lhcc-evalwrap";
  const bar = document.createElement("div");
  bar.className = "lhcc-evalbar";
  if (orientation === "black") bar.classList.add("lhcc-evalbar--flipped");
  const fill = document.createElement("div");
  fill.className = "lhcc-evalbar__white";
  bar.append(fill);
  const value = document.createElement("output");
  value.className = "lhcc-evalbar__value";
  wrap.append(bar, value);
  wrap.setAttribute("role", "img");
  container.append(wrap);
  const update = (next: Score | null) => {
    const pct = next ? winPercent(next) : 50;
    fill.style.height = `${pct}%`;
    value.textContent = next ? shortScore(next) : "–";
    value.classList.toggle("is-black", !!next && pct < 50);
    const text = next ? `Stockfish: ${formatScore(next)} (${describeScore(next)}; White win chance ${Math.round(pct)}%)` : "No evaluation yet";
    wrap.title = text;
    wrap.setAttribute("aria-label", text);
  };
  update(score);
  return { update, dispose: () => wrap.remove() };
}

/** "+1.2", "−0.4", "M3", "−M2" or "#": short enough to sit under a 14px bar. */
export function shortScore(score: Score): string {
  if (score.mated) return "#";
  if (score.mate !== undefined) return `${score.mate < 0 ? "−" : ""}M${Math.abs(score.mate)}`;
  const pawns = (score.cp ?? 0) / 100;
  if (Math.abs(pawns) >= 10) return `${pawns < 0 ? "−" : "+"}${Math.abs(pawns).toFixed(0)}`;
  return `${pawns < 0 ? "−" : pawns > 0 ? "+" : ""}${Math.abs(pawns).toFixed(1)}`;
}

/** Parse "e2e4" or "e2e4:red" style arrow tokens. */
export function parseArrowToken(token: string): ArrowSpec | null {
  const match = /^([a-h][1-8])-?([a-h][1-8])(?::(green|red|blue|yellow|grey))?$/i.exec(token.trim());
  if (!match) return null;
  return { from: match[1]!.toLowerCase(), to: match[2]!.toLowerCase(), ...(match[3] ? { colour: match[3].toLowerCase() as ArrowColour } : {}) };
}

export function uciArrow(uci: string | null | undefined, colour: ArrowColour): ArrowSpec[] {
  if (!uci || uci.length < 4) return [];
  return [{ from: uci.slice(0, 2), to: uci.slice(2, 4), colour }];
}
