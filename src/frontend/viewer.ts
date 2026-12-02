/** Step-through game viewer: board + optional eval bar + move list. Used by ```pgn blocks and game review. */
import { pgnToPlies, type Score } from "../shared/chess-core.ts";
import type { ReviewPly } from "../shared/contract.ts";
import { mountBoard, mountEvalBar, uciArrow, type ArrowSpec } from "./board.ts";
import { CLASSIFICATION_COLOUR, CLASSIFICATION_GLYPH, CLASSIFICATION_LABEL, Disposer, el } from "./dom.ts";

export interface ViewerOptions {
  pgn: string;
  start?: number;
  /**
   * Index of a reviewed ply to focus on: the viewer opens on the position *before* that move, drawing the move
   * that was played (red) and the engine's best (green), so the learner sees the choice, then steps forward to see
   * what happened.
   */
  focus?: number;
  orientation?: "white" | "black";
  review?: ReviewPly[];
  size?: "small" | "medium" | "large";
  onPly?: (ply: number) => void;
}

export interface ViewerHandle {
  goTo(ply: number): void;
  dispose(): void;
}

export function mountViewer(container: HTMLElement, options: ViewerOptions, signal: AbortSignal): ViewerHandle {
  const document = container.ownerDocument;
  const disposer = new Disposer(signal);
  const { plies, startFen, headers } = pgnToPlies(options.pgn);
  const review = new Map((options.review ?? []).map(ply => [ply.ply, ply]));

  const root = el(document, "div", { className: "lhcc-viewer" });
  const boardColumn = el(document, "div", { className: "lhcc-viewer__board" });
  const side = el(document, "div", { className: "lhcc-viewer__side" });
  root.append(boardColumn, side);
  container.append(root);
  disposer.add(() => root.remove());

  const known = (value: string | undefined) => !!value && value !== "?";
  if (known(headers.White) || known(headers.Black)) {
    side.append(el(document, "div", { className: "lhcc-viewer__players", text: `${headers.White ?? "?"} – ${headers.Black ?? "?"}${headers.Result && headers.Result !== "*" ? ` · ${headers.Result}` : ""}` }));
  }

  const hasEval = review.size > 0;
  const boardRow = el(document, "div", { className: "lhcc-viewer__row" });
  boardColumn.append(boardRow);
  const evalBar = hasEval ? mountEvalBar(boardRow, null, options.orientation) : null;
  disposer.add(evalBar);
  const boardHost = el(document, "div", { className: "lhcc-viewer__boardhost" });
  boardRow.append(boardHost);
  const board = mountBoard(boardHost, { fen: startFen, orientation: options.orientation ?? "white", size: options.size ?? "medium", label: "Game position" });
  disposer.add(board);

  const caption = el(document, "div", { className: "lhcc-viewer__caption", attrs: { "aria-live": "polite" } });
  boardColumn.append(caption);

  const nav = el(document, "div", { className: "lhcc-viewer__nav" });
  const buttons = ([["⏮", "First move", () => goTo(-1)], ["◀", "Previous move", () => goTo(current - 1)], ["▶", "Next move", () => goTo(current + 1)], ["⏭", "Last move", () => goTo(plies.length - 1)]] as const)
    .map(([label, title, action]) => {
      const button = el(document, "button", { className: "lhcc-iconbtn", text: label, attrs: { type: "button", title, "aria-label": title } });
      button.addEventListener("click", action);
      return button;
    });
  nav.append(...buttons);
  boardColumn.append(nav);

  const list = el(document, "ol", { className: "lhcc-moves" });
  side.append(list);
  const moveButtons: HTMLButtonElement[] = [];
  plies.forEach((ply, index) => {
    if (ply.colour === "w" || index === 0) {
      const number = Number(ply.fenBefore.split(" ")[5] ?? "1");
      list.append(el(document, "li", { className: "lhcc-moves__no", text: `${number}.` }));
      // A line that starts with Black's move keeps the White column empty, so moves stay aligned.
      if (ply.colour === "b") list.append(el(document, "li", { className: "lhcc-moves__gap", text: "…" }));
    }
    const info = review.get(index);
    const button = el(document, "button", { className: "lhcc-moves__move", attrs: { type: "button" } });
    button.append(document.createTextNode(ply.san));
    if (info && info.classification !== "good" && info.classification !== "best") {
      const glyph = el(document, "span", { className: "lhcc-moves__glyph", text: CLASSIFICATION_GLYPH[info.classification] ?? "" });
      glyph.style.color = CLASSIFICATION_COLOUR[info.classification] ?? "";
      button.append(glyph);
      button.title = `${CLASSIFICATION_LABEL[info.classification]} (−${info.winPctLoss}%). Best: ${info.bestSan ?? "?"}`;
    }
    button.addEventListener("click", () => goTo(index));
    moveButtons.push(button);
    list.append(el(document, "li", {}, button));
  });

  let current = -1;
  const focus = options.focus !== undefined && options.focus >= 0 && options.focus < plies.length ? options.focus : null;
  const goTo = (target: number) => {
    if (disposer.disposed) return;
    current = Math.max(-1, Math.min(plies.length - 1, target));
    const ply = current >= 0 ? plies[current]! : null;
    board.setPosition(ply ? ply.fenAfter : startFen, true);
    const arrows: ArrowSpec[] = [];
    let score: Score | null = null;
    let text = current < 0 ? "Start position" : "";
    const focused = focus !== null && current === focus - 1 ? plies[focus]! : null;
    const focusedInfo = focused ? review.get(focus!) : undefined;
    if (focused) {
      // The decisive position: show the move that was played against the engine's choice.
      const colour = focusedInfo && ["mistake", "blunder"].includes(focusedInfo.classification) ? "red" : focusedInfo?.classification === "inaccuracy" ? "yellow" : "blue";
      arrows.push(...uciArrow(focused.uci, colour));
      if (focusedInfo?.bestUci && focusedInfo.bestUci !== focused.uci) arrows.push(...uciArrow(focusedInfo.bestUci, "green"));
      score = focusedInfo?.evalBefore ?? (current >= 0 ? review.get(current)?.evalAfter ?? null : null);
      const number = focusedInfo ? `${focusedInfo.moveNumber}${focusedInfo.colour === "w" ? "" : "…"}` : `${Number(focused.fenBefore.split(" ")[5] ?? "1")}${focused.colour === "w" ? "" : "…"}`;
      const verdict = focusedInfo && focusedInfo.classification !== "best" && focusedInfo.classification !== "good" ? ` (${(CLASSIFICATION_LABEL[focusedInfo.classification] ?? focusedInfo.classification).toLowerCase()}, −${focusedInfo.winPctLoss}%)` : "";
      text = `Move ${number}: you played ${focused.san}${focusedInfo && focusedInfo.bestSan && focusedInfo.bestUci !== focused.uci ? `, best was ${focusedInfo.bestSan}` : ""}${verdict}. Step forward to see what happened.`;
    } else if (ply) {
      const info = review.get(current);
      arrows.push(...uciArrow(ply.uci, info && ["mistake", "blunder"].includes(info.classification) ? "red" : info?.classification === "inaccuracy" ? "yellow" : "blue"));
      if (info) {
        score = info.evalAfter;
        if (info.bestUci && info.bestUci !== info.moveUci && info.classification !== "good") arrows.push(...uciArrow(info.bestUci, "green"));
        text = `${info.moveNumber}${info.colour === "w" ? "." : "..."} ${info.moveSan} — ${CLASSIFICATION_LABEL[info.classification]}${info.classification !== "best" && info.bestSan ? `. Best was ${info.bestSan}` : ""}`;
      } else {
        text = `${ply.san}`;
      }
    } else if (review.size > 0) {
      score = review.get(0)?.evalBefore ?? null;
    }
    board.setArrows(arrows);
    evalBar?.update(score);
    caption.textContent = text;
    moveButtons.forEach((button, index) => button.classList.toggle("is-current", index === current));
    moveButtons[current]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    buttons[0]!.disabled = buttons[1]!.disabled = current < 0;
    buttons[2]!.disabled = buttons[3]!.disabled = current >= plies.length - 1;
    options.onPly?.(current);
  };
  if (focus !== null) moveButtons[focus]?.classList.add("is-focus");

  root.tabIndex = 0;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") { goTo(current - 1); event.preventDefault(); }
    else if (event.key === "ArrowRight") { goTo(current + 1); event.preventDefault(); }
  };
  root.addEventListener("keydown", onKey);
  disposer.add(() => root.removeEventListener("keydown", onKey));

  goTo(focus !== null ? focus - 1 : options.start !== undefined ? options.start - 1 : plies.length - 1);
  return { goTo, dispose: disposer.dispose };
}
