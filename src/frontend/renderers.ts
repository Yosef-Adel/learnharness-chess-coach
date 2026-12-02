/** ```chess / ```pgn fences and board-based cards for the engine tools. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { describeScore, formatScore, numberLine, type Score } from "../shared/chess-core.ts";
import { parseChessFence, parsePgnFence } from "../shared/fence.ts";
import { mountBoard, mountEvalBar, parseArrowToken, uciArrow, type ArrowSpec } from "./board.ts";
import { CLASSIFICATION_COLOUR, CLASSIFICATION_LABEL, Disposer, el, engineErrorText } from "./dom.ts";
import { mountViewer } from "./viewer.ts";

function sourceFallback(container: HTMLElement, source: string, error: string): () => void {
  const document = container.ownerDocument;
  const box = el(document, "div", { className: "lhcc-fallback" },
    el(document, "div", { className: "lhcc-fallback__error", text: error }),
    el(document, "pre", { text: source }));
  container.append(box);
  return () => box.remove();
}

export function registerCodeBlocks(ctx: PluginFrontendContext): (() => void)[] {
  const unregister: (() => void)[] = [];
  const chessBlock = {
    mount(container: HTMLElement, block: { source: string; incomplete: boolean; signal: AbortSignal }) {
      if (block.incomplete) {
        const placeholder = el(container.ownerDocument, "div", { className: "lhcc-placeholder", text: "Setting up the board…" });
        container.append(placeholder);
        return () => placeholder.remove();
      }
      const parsed = parseChessFence(block.source);
      if (!parsed.ok) return sourceFallback(container, block.source, parsed.error);
      if (parsed.value.line.length) {
        // A line to step through: start before the first move so the learner watches it happen.
        const document = container.ownerDocument;
        const wrapper = el(document, "figure", { className: "lhcc-figure lhcc-figure--line" });
        container.append(wrapper);
        if (parsed.value.caption) wrapper.append(el(document, "figcaption", { className: "lhcc-figure__caption", text: parsed.value.caption }));
        const pgn = `[SetUp "1"]\n[FEN "${parsed.value.fen}"]\n\n${numberLine(parsed.value.fen, parsed.value.line)}`;
        try {
          const viewer = mountViewer(wrapper, { pgn, start: 0, ...(parsed.value.orientation ? { orientation: parsed.value.orientation } : { orientation: parsed.value.fen.split(/\s+/)[1] === "b" ? "black" : "white" }), size: "medium" }, block.signal);
          wrapper.append(el(document, "div", { className: "lhcc-muted", text: "Press ▶ or → to play the line." }));
          return () => { viewer.dispose(); wrapper.remove(); };
        } catch (error) {
          wrapper.remove();
          return sourceFallback(container, block.source, `Could not play this line: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      }
      const disposer = new Disposer(block.signal);
      const document = container.ownerDocument;
      const figure = el(document, "figure", { className: "lhcc-figure" });
      container.append(figure);
      disposer.add(() => figure.remove());
      const arrows = parsed.value.arrows.map(parseArrowToken).filter((arrow): arrow is ArrowSpec => arrow !== null);
      const sideToMove = parsed.value.fen.split(/\s+/)[1] === "b" ? "black" : "white";
      let exploreHandler: ((move: { san: string; after: string }) => void) | null = null;
      const board = mountBoard(figure, {
        onMove: move => exploreHandler?.(move),
        fen: parsed.value.fen,
        orientation: parsed.value.orientation ?? sideToMove,
        arrows,
        highlights: parsed.value.highlights,
        size: "medium",
        label: parsed.value.caption ?? `Chess position, ${sideToMove} to move`,
      });
      disposer.add(board);
      const meta = el(document, "figcaption", { className: "lhcc-figure__caption" });
      meta.append(el(document, "span", { className: `lhcc-turn lhcc-turn--${sideToMove}`, text: `${sideToMove === "white" ? "White" : "Black"} to move` }));
      if (parsed.value.caption) meta.append(el(document, "span", { text: parsed.value.caption }));
      const copy = el(document, "button", { className: "lhcc-linkbtn", text: "Copy FEN", attrs: { type: "button" } });
      copy.addEventListener("click", () => {
        void navigator.clipboard?.writeText(parsed.value.fen).then(() => { copy.textContent = "Copied"; setTimeout(() => { copy.textContent = "Copy FEN"; }, 1200); });
      });
      const tryMoves = el(document, "button", { className: "lhcc-chip", text: "▶ Try moves", attrs: { type: "button", "aria-pressed": "false" } });
      meta.append(tryMoves, copy);
      figure.append(meta);

      /* Explore mode: play moves for both sides from this position, step back, copy the line. */
      const explore = el(document, "div", { className: "lhcc-explore", attrs: { hidden: "" } });
      const lineText = el(document, "div", { className: "lhcc-line lhcc-explore__line", attrs: { "aria-live": "polite" } });
      const controls = el(document, "div", { className: "lhcc-explore__controls" });
      const undo = el(document, "button", { className: "lhcc-linkbtn", text: "Undo", attrs: { type: "button" } });
      const reset = el(document, "button", { className: "lhcc-linkbtn", text: "Reset", attrs: { type: "button" } });
      const copyLine = el(document, "button", { className: "lhcc-linkbtn", text: "Copy line", attrs: { type: "button" } });
      controls.append(undo, reset, copyLine);
      explore.append(lineText, controls);
      figure.append(explore);
      let exploring = false;
      let line: { san: string; after: string }[] = [];
      const renderExplore = () => {
        explore.hidden = !exploring;
        tryMoves.textContent = exploring ? "■ Stop trying" : "▶ Try moves";
        tryMoves.setAttribute("aria-pressed", String(exploring));
        const current = line.length ? line[line.length - 1]!.after : parsed.value.fen;
        lineText.textContent = line.length
          ? numberLine(parsed.value.fen, line.map(move => move.san))
          : `Move pieces for either side. ${sideToMove === "white" ? "White" : "Black"} starts.`;
        undo.hidden = reset.hidden = copyLine.hidden = line.length === 0;
        board.setPosition(current, true);
        board.setArrows(exploring && line.length ? [] : arrows);
        board.setHighlights(exploring && line.length ? [] : parsed.value.highlights);
        board.setInteractive(exploring ? "both" : null);
      };
      const boardMove = (move: { san: string; after: string }) => { line = [...line, { san: move.san, after: move.after }]; renderExplore(); };
      exploreHandler = boardMove;
      tryMoves.addEventListener("click", () => { exploring = !exploring; if (!exploring) line = []; renderExplore(); });
      undo.addEventListener("click", () => { line = line.slice(0, -1); renderExplore(); });
      reset.addEventListener("click", () => { line = []; renderExplore(); });
      copyLine.addEventListener("click", () => {
        void navigator.clipboard?.writeText(numberLine(parsed.value.fen, line.map(move => move.san))).then(() => {
          copyLine.textContent = "Copied — paste it into your answer";
          setTimeout(() => { copyLine.textContent = "Copy line"; }, 1800);
        });
      });
      return disposer.dispose;
    },
  };
  const pgnBlock = {
    mount(container: HTMLElement, block: { source: string; incomplete: boolean; signal: AbortSignal }) {
      if (block.incomplete) {
        const placeholder = el(container.ownerDocument, "div", { className: "lhcc-placeholder", text: "Loading the game…" });
        container.append(placeholder);
        return () => placeholder.remove();
      }
      const fence = parsePgnFence(block.source);
      try {
        const viewer = mountViewer(container, { pgn: fence.pgn, ...(fence.start !== undefined ? { start: fence.start } : {}), ...(fence.orientation ? { orientation: fence.orientation } : {}), size: "medium" }, block.signal);
        return viewer.dispose;
      } catch (error) {
        return sourceFallback(container, block.source, `Could not read this PGN: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    },
  };
  for (const language of ["chess", "fen"]) {
    try { unregister.push(ctx.registerCodeBlock({ language, mount: chessBlock.mount })); }
    catch (error) { console.warn(`[chess-coach] could not register \`${language}\` blocks`, error); }
  }
  try { unregister.push(ctx.registerCodeBlock({ language: "pgn", mount: pgnBlock.mount })); }
  catch (error) { console.warn("[chess-coach] could not register `pgn` blocks", error); }
  return unregister;
}

/* ---------------------------------------------------------------- tool cards */

interface EvalDetails { fen: string; score: Score; bestMoveUci: string | null; bestMoveSan: string | null; depth: number; engine: string; lines: { rank: number; score: Score; pvSan: string[]; pvUci: string[] }[]; terminal?: string }
interface CheckDetails { fen: string; legal: boolean; moveSan?: string; moveUci?: string; fenAfter?: string; bestMoveSan?: string | null; bestMoveUci?: string | null; bestLineSan?: string[]; classification?: string; winPctLoss?: number; evalAfter?: Score; evalBefore?: Score; error?: string }

function readDetails<T>(tool: { output?: unknown; result?: { details?: unknown } }): T | null {
  const value = tool.output ?? tool.result?.details;
  return value && typeof value === "object" ? value as T : null;
}

function cardShell(container: HTMLElement, title: string, signal: AbortSignal): { body: HTMLElement; disposer: Disposer } {
  const document = container.ownerDocument;
  const disposer = new Disposer(signal);
  const card = el(document, "div", { className: "lhcc-toolcard" });
  card.append(el(document, "div", { className: "lhcc-toolcard__title", text: title }));
  const body = el(document, "div", { className: "lhcc-toolcard__body" });
  card.append(body);
  container.append(card);
  disposer.add(() => card.remove());
  return { body, disposer };
}

function pending(container: HTMLElement, text: string): () => void {
  const node = el(container.ownerDocument, "div", { className: "lhcc-placeholder", text });
  container.append(node);
  return () => node.remove();
}

export function registerToolRenderers(ctx: PluginFrontendContext): (() => void)[] {
  const unregister: (() => void)[] = [];
  const safe = (toolName: string, mount: Parameters<PluginFrontendContext["registerToolRenderer"]>[0]["mount"]) => {
    try { unregister.push(ctx.registerToolRenderer({ toolName, mount })); }
    catch (error) { console.warn(`[chess-coach] could not register renderer for ${toolName}`, error); }
  };

  safe("chess_engine_eval", (container, tool) => {
    if (tool.state === "input-streaming" || tool.state === "input-available") return pending(container, "Stockfish is thinking…");
    if (tool.state === "output-error") return pending(container, engineErrorText("this position could not be evaluated", tool.errorText));
    const details = readDetails<EvalDetails>(tool);
    if (!details?.fen) return pending(container, "No evaluation available.");
    const { body, disposer } = cardShell(container, `Stockfish · ${formatScore(details.score)}`, tool.signal);
    const document = container.ownerDocument;
    const row = el(document, "div", { className: "lhcc-toolcard__row" });
    body.append(row);
    const orientation = details.fen.split(/\s+/)[1] === "b" ? "black" : "white";
    disposer.add(mountEvalBar(row, details.score, orientation));
    const arrows: ArrowSpec[] = [];
    details.lines.slice(0, 3).forEach((line, index) => arrows.push(...uciArrow(line.pvUci[0], index === 0 ? "green" : index === 1 ? "blue" : "grey")));
    disposer.add(mountBoard(row, { fen: details.fen, orientation, arrows, size: "small", label: "Evaluated position" }));
    const info = el(document, "div", { className: "lhcc-toolcard__info" });
    info.append(el(document, "div", { className: "lhcc-strong", text: details.terminal ? `Game over: ${details.terminal}` : describeScore(details.score) }));
    const list = el(document, "ol", { className: "lhcc-lines" });
    for (const line of details.lines.slice(0, 5)) {
      list.append(el(document, "li", {}, el(document, "span", { className: "lhcc-score", text: formatScore(line.score) }), document.createTextNode(` ${numberLine(details.fen, line.pvSan.slice(0, 6))}`)));
    }
    info.append(list);
    info.append(el(document, "div", { className: "lhcc-muted", text: `${details.engine} · depth ${details.depth}` }));
    row.append(info);
    return disposer.dispose;
  });

  safe("chess_check_move", (container, tool) => {
    if (tool.state === "input-streaming" || tool.state === "input-available") return pending(container, "Checking the move…");
    if (tool.state === "output-error") return pending(container, engineErrorText("this move could not be checked", tool.errorText));
    const details = readDetails<CheckDetails>(tool);
    if (!details?.fen) return pending(container, "No result available.");
    if (!details.legal) return pending(container, details.error ?? "Illegal move.");
    const { body, disposer } = cardShell(container, `${details.moveSan} · ${CLASSIFICATION_LABEL[details.classification ?? ""] ?? ""}`, tool.signal);
    const document = container.ownerDocument;
    const row = el(document, "div", { className: "lhcc-toolcard__row" });
    body.append(row);
    const orientation = details.fen.split(/\s+/)[1] === "b" ? "black" : "white";
    const arrows = [...uciArrow(details.moveUci, details.classification === "best" ? "green" : "red")];
    if (details.bestMoveUci && details.bestMoveUci !== details.moveUci) arrows.push(...uciArrow(details.bestMoveUci, "green"));
    disposer.add(mountBoard(row, { fen: details.fen, orientation, arrows, size: "small", label: "Position before the move" }));
    const info = el(document, "div", { className: "lhcc-toolcard__info" });
    const verdict = el(document, "div", { className: "lhcc-verdict", text: CLASSIFICATION_LABEL[details.classification ?? ""] ?? "" });
    verdict.style.setProperty("--lhcc-verdict", CLASSIFICATION_COLOUR[details.classification ?? ""] ?? "currentColor");
    info.append(verdict);
    if (details.winPctLoss) info.append(el(document, "div", { className: "lhcc-muted", text: `Win chance lost: ${details.winPctLoss}%` }));
    if (details.bestMoveSan && details.bestMoveUci !== details.moveUci) info.append(el(document, "div", { text: `Best: ${details.bestMoveSan}` }));
    if (details.bestLineSan?.length) info.append(el(document, "div", { className: "lhcc-line", text: numberLine(details.fen, details.bestLineSan.slice(0, 6)) }));
    row.append(info);
    return disposer.dispose;
  });

  return unregister;
}
