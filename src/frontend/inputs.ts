/**
 * Board-based learner input: the teaching `chess-move` question and the practice `chess-position` problem.
 * Editors are controlled: the host owns the value, we publish through onChange.
 */
import type {
  PluginFrontendContext, PluginProblemEditorHandle, PluginProblemEditorProps, PluginProblemRenderer,
  PluginQuestionEditorHandle, PluginQuestionEditorProps, PluginQuestionRenderer,
} from "learnharness-plugin-api";
import { Chess } from "chess.js";
import { moveToUci, numberLine, sideToMove } from "../shared/chess-core.ts";
import {
  PROBLEM_TYPE_ID, QUESTION_TYPE_ID, type ChessMoveAnswer, type ChessMoveGrade, type ChessMovePayload, type ChessPositionPayload,
  type ChessPositionProcessing, type ChessPositionSubmission, type LineMove,
} from "../shared/contract.ts";
import { mountBoard, uciArrow, type BoardHandle } from "./board.ts";
import { CLASSIFICATION_COLOUR, CLASSIFICATION_LABEL, Disposer, ENGINE_INSTALL_HINT, el, engineErrorText } from "./dom.ts";
import type { EngineStatus } from "../shared/contract.ts";

const orientationFor = (payload: { fen: string; orientation?: "white" | "black" }) =>
  payload.orientation ?? (sideToMove(payload.fen) === "w" ? "white" : "black");

/** Warn inside the lesson when Stockfish is missing: the learner can still move, but nothing can be graded. */
function engineNotice(ctx: PluginFrontendContext, root: HTMLElement, disposer: Disposer, what: string): void {
  void ctx.call<{ engine: EngineStatus }>("status").then(status => {
    if (disposer.disposed || status.engine.available) return;
    const notice = el(root.ownerDocument, "div", { className: "lhcc-notice lhcc-notice--warn lhcc-editor__notice", attrs: { role: "status" } });
    notice.append(el(root.ownerDocument, "strong", { text: "Stockfish is not available. " }), root.ownerDocument.createTextNode(`${what} ${ENGINE_INSTALL_HINT}`));
    root.prepend(notice);
  }).catch(() => { /* status is best-effort */ });
}

/* ------------------------------------------------------------------ question editor */

function readAnswer(value: unknown): ChessMoveAnswer | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.uci !== "string" || typeof record.san !== "string") return null;
  const line = Array.isArray(record.line)
    ? record.line.filter((move): move is { uci: string; san: string } => !!move && typeof move === "object" && typeof (move as { uci?: unknown }).uci === "string" && typeof (move as { san?: unknown }).san === "string")
    : undefined;
  return { uci: record.uci, san: record.san, ...(line?.length ? { line } : {}) };
}

function answerMoves(answer: ChessMoveAnswer | null): { uci: string; san: string }[] {
  if (!answer) return [];
  return answer.line?.length ? answer.line : [{ uci: answer.uci, san: answer.san }];
}

function replay(fen: string, moves: { uci: string }[]): Chess {
  const chess = new Chess(fen);
  for (const move of moves) chess.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), ...(move.uci[4] ? { promotion: move.uci[4] } : {}) });
  return chess;
}

function mountMoveEditor(ctx: PluginFrontendContext, container: HTMLElement, props: PluginQuestionEditorProps<ChessMovePayload>): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const disposer = new Disposer(props.signal);
  const payload = props.input.payload;
  const mover = sideToMove(payload.fen);
  const plies = Math.max(1, Math.min(8, payload.plies ?? 1));
  let active = props.active;
  let moves = props.answer.status === "empty" ? [] : answerMoves(readAnswer(props.answer.value));

  const root = el(document, "div", { className: "lhcc-editor" });
  container.append(root);
  disposer.add(() => root.remove());
  const hint = el(document, "div", { className: "lhcc-editor__hint" });
  const turn = el(document, "span", { className: `lhcc-turn lhcc-turn--${mover === "w" ? "white" : "black"}` });
  const status = el(document, "span", { className: "lhcc-editor__status", attrs: { "aria-live": "polite" } });
  const undo = el(document, "button", { className: "lhcc-linkbtn", text: "Undo", attrs: { type: "button" } });
  const reset = el(document, "button", { className: "lhcc-linkbtn", text: "Reset", attrs: { type: "button" } });
  hint.append(turn, status, undo, reset);
  const lineText = el(document, "div", { className: "lhcc-line lhcc-editor__line" });

  const board: BoardHandle = mountBoard(root, {
    fen: payload.fen,
    orientation: orientationFor(payload),
    size: "large",
    label: plies > 1 ? `Board: play ${plies} moves` : "Board: make your move",
    onMove: move => {
      if (!active) return;
      moves = [...moves, { uci: moveToUci(move), san: move.san }];
      render();
      publish();
    },
  });
  disposer.add(board);
  root.append(hint, lineText);
  engineNotice(ctx, root, disposer, "You can still play your move, but it cannot be graded until the engine is installed.");

  const complete = (chess: Chess) => moves.length >= plies || chess.isGameOver();
  const publish = () => {
    if (!active || disposer.disposed) return;
    if (moves.length === 0) { props.onChange({ status: "empty" }); return; }
    const value: ChessMoveAnswer = { uci: moves[0]!.uci, san: moves[0]!.san, ...(plies > 1 ? { line: moves.map(move => ({ ...move })) } : {}) };
    let done = false;
    try { done = complete(replay(payload.fen, moves)); } catch { done = false; }
    props.onChange({ status: done ? "ready" : "unready", value: value as never });
  };

  const render = () => {
    let chess: Chess;
    try { chess = replay(payload.fen, moves); }
    catch { moves = []; chess = new Chess(payload.fen); }
    board.setPosition(chess.fen(), true);
    const last = moves[moves.length - 1];
    board.setArrows(last ? uciArrow(last.uci, "blue") : []);
    const done = complete(chess);
    board.setInteractive(active && !done ? "both" : null);
    const toMove = chess.turn() === "w" ? "White" : "Black";
    turn.className = `lhcc-turn lhcc-turn--${chess.turn() === "w" ? "white" : "black"}`;
    turn.textContent = done ? "Done" : `${toMove} to move`;
    if (plies === 1) {
      status.textContent = moves.length ? `Your move: ${moves[0]!.san}` : active ? "Drag or click a piece to play your move." : "";
    } else {
      status.textContent = done
        ? "Line complete. Add your thinking and submit."
        : active ? `Move ${moves.length + 1} of ${plies}: play ${toMove}'s move.` : "";
    }
    lineText.textContent = plies > 1 && moves.length ? numberLine(payload.fen, moves.map(move => move.san)) : "";
    undo.hidden = !active || moves.length === 0;
    reset.hidden = !active || moves.length < 2;
  };

  undo.addEventListener("click", () => { if (!active) return; moves = moves.slice(0, -1); render(); publish(); });
  reset.addEventListener("click", () => { if (!active) return; moves = []; render(); publish(); });

  render();

  return {
    update(next) {
      if (disposer.disposed) return;
      active = next.active;
      const incoming = next.answer.status === "empty" ? [] : answerMoves(readAnswer(next.answer.value));
      if (JSON.stringify(incoming) !== JSON.stringify(moves)) moves = incoming;
      render();
    },
    focus() { board.focus(); },
    handleKeyDown(key) {
      if (key === "Escape" && moves.length && active) { undo.click(); return "handled"; }
      return "pass";
    },
    dispose: disposer.dispose,
  };
}

function mountMoveAnswered(ctx: PluginFrontendContext, container: HTMLElement, props: {
  input: { question: string; payload: ChessMovePayload };
  answer: ChessMoveAnswer;
  grading?: { result: unknown } | { error: string };
  signal: AbortSignal;
  headerContainer?: HTMLElement;
  footerContainer?: HTMLElement;
}): () => void {
  const document = container.ownerDocument;
  const disposer = new Disposer(props.signal);
  const payload = props.input.payload;
  const root = el(document, "div", { className: "lhcc-answered" });
  container.append(root);
  disposer.add(() => root.remove());

  const grade = props.grading && "result" in props.grading ? props.grading.result as ChessMoveGrade : null;
  const moves = answerMoves(props.answer);
  // For a line, show the position where it first went wrong (or the start), with what was played vs. best.
  const focus = grade?.line && grade.firstError != null ? grade.line[grade.firstError] ?? null : null;
  let focusFen = payload.fen;
  try { focusFen = replay(payload.fen, moves.slice(0, focus ? focus.ply : 0)).fen(); } catch { /* keep the start */ }
  const playedUci = focus ? focus.uci : props.answer.uci;
  const bestUci = focus ? focus.bestUci : grade?.bestMoveUci ?? null;
  const verdictForArrow = focus ? "incorrect" : grade?.verdict;
  const arrows = [...uciArrow(playedUci, verdictForArrow === "incorrect" ? "red" : verdictForArrow === "acceptable" ? "yellow" : "blue")];
  if (bestUci && bestUci !== playedUci) arrows.push(...uciArrow(bestUci, "green"));
  disposer.add(mountBoard(root, { fen: focusFen, orientation: orientationFor(payload), arrows, size: "medium", label: "Answered position" }));

  const info = el(document, "div", { className: "lhcc-answered__info" });
  root.append(info);
  info.append(el(document, "div", { className: "lhcc-strong", text: moves.length > 1 ? `Your line: ${numberLine(payload.fen, moves.map(move => move.san))}` : `You played ${props.answer.san}` }));
  if (grade?.line) {
    const list = el(document, "ul", { className: "lhcc-obs" });
    for (const ply of grade.line) {
      const tag = el(document, "span", { className: "lhcc-tag", text: CLASSIFICATION_LABEL[ply.classification] ?? ply.classification });
      tag.style.setProperty("--lhcc-tag", CLASSIFICATION_COLOUR[ply.classification] ?? "currentColor");
      const item = el(document, "li", {}, el(document, "strong", { text: ply.san }), document.createTextNode(" "), tag);
      if (ply.classification !== "best" && ply.bestSan && ply.bestSan !== ply.san && ply.winPctLoss > 2) item.append(el(document, "span", { className: "lhcc-muted", text: ` (best ${ply.bestSan})` }));
      list.append(item);
    }
    info.append(list);
  }
  if (grade) {
    const badgeHost = el(document, "span", { className: "lhcc-badgehost" });
    (props.headerContainer ?? info).append(badgeHost);
    disposer.add(() => badgeHost.remove());
    const verdictText = grade.verdict === "correct" ? "Correct" : grade.verdict === "acceptable" ? "Playable" : "Not best";
    const verdictColour = grade.verdict === "correct" ? "var(--lhcc-best)" : grade.verdict === "acceptable" ? "var(--lhcc-inaccuracy)" : "var(--lhcc-blunder)";
    disposer.add(ctx.ui.mountBadge(badgeHost, { text: verdictText, color: verdictColour }, { signal: props.signal }));
    if (!grade.line) {
      const line = el(document, "div", { className: "lhcc-classline" });
      const tag = el(document, "span", { className: "lhcc-tag", text: CLASSIFICATION_LABEL[grade.classification] ?? grade.classification });
      tag.style.setProperty("--lhcc-tag", CLASSIFICATION_COLOUR[grade.classification] ?? "currentColor");
      line.append(tag);
      if (grade.winPctLoss > 0) line.append(document.createTextNode(` win chance −${grade.winPctLoss}%`));
      info.append(line);
    }
    if (!grade.line && grade.bestMoveSan && grade.bestMoveUci !== grade.moveUci) info.append(el(document, "div", { text: `Engine's best: ${grade.bestMoveSan}` }));
    if (grade.bestLine) info.append(el(document, "div", { className: "lhcc-line", text: `Engine line: ${grade.bestLine}` }));
    if (grade.refutation && grade.verdict === "incorrect") info.append(el(document, "div", { className: "lhcc-muted", text: `After your move: ${grade.refutation}` }));
    info.append(el(document, "div", { className: "lhcc-muted", text: `Eval after your move ${grade.evalAfter}` }));
  } else if (props.grading && "error" in props.grading) {
    info.append(el(document, "div", { className: "lhcc-error", text: engineErrorText("your move could not be graded", props.grading.error) }));
  }
  return disposer.dispose;
}

/* ------------------------------------------------------------------ problem editor */

function readLine(value: unknown): LineMove[] {
  if (!value || typeof value !== "object") return [];
  const line = (value as { line?: unknown }).line;
  if (!Array.isArray(line)) return [];
  return line.filter((move): move is LineMove => !!move && typeof move === "object" && typeof (move as LineMove).uci === "string" && typeof (move as LineMove).san === "string" && ((move as LineMove).by === "learner" || (move as LineMove).by === "engine"));
}

function mountPositionEditor(ctx: PluginFrontendContext, container: HTMLElement, props: PluginProblemEditorProps<ChessPositionPayload>): PluginProblemEditorHandle {
  const document = container.ownerDocument;
  const disposer = new Disposer(props.signal);
  const payload = props.input.payload;
  const learner = sideToMove(payload.fen);
  const maxPlies = payload.maxPlies ?? 1;
  let active = props.active;
  let line: LineMove[] = props.submission.status === "empty" ? [] : readLine(props.submission.value);
  let thinking = false;
  let error = "";
  let generation = 0;

  const root = el(document, "div", { className: "lhcc-editor" });
  container.append(root);
  disposer.add(() => root.remove());
  const board = mountBoard(root, {
    fen: payload.fen,
    orientation: orientationFor(payload),
    size: "large",
    label: "Board: play your line",
    onMove: move => { void onLearnerMove(move.after, { uci: moveToUci(move), san: move.san, by: "learner" }); },
  });
  disposer.add(board);
  engineNotice(ctx, root, disposer, "Stockfish plays the opponent's replies, so this practice problem cannot run until it is installed.");

  const bar = el(document, "div", { className: "lhcc-editor__hint" });
  const turn = el(document, "span", { className: `lhcc-turn lhcc-turn--${learner === "w" ? "white" : "black"}`, text: `You play ${learner === "w" ? "White" : "Black"}` });
  const status = el(document, "span", { className: "lhcc-editor__status", attrs: { "aria-live": "polite" } });
  const undo = el(document, "button", { className: "lhcc-linkbtn", text: "Undo", attrs: { type: "button" } });
  const reset = el(document, "button", { className: "lhcc-linkbtn", text: "Reset", attrs: { type: "button" } });
  bar.append(turn, status, undo, reset);
  root.append(bar);
  const moves = el(document, "div", { className: "lhcc-line lhcc-editor__line" });
  root.append(moves);

  const learnerCount = () => line.filter(move => move.by === "learner").length;
  const fenAfter = (moves: LineMove[]) => {
    const chess = new Chess(payload.fen);
    for (const move of moves) chess.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), ...(move.uci[4] ? { promotion: move.uci[4] } : {}) });
    return chess;
  };

  const publish = () => {
    if (!active || disposer.disposed) return;
    if (learnerCount() === 0) props.onChange({ status: "empty" });
    else props.onChange({ status: thinking ? "unready" : "ready", value: { line: line.map(move => ({ ...move })) } satisfies ChessPositionSubmission as never });
  };

  const render = () => {
    let chess: Chess;
    try { chess = fenAfter(line); } catch { line = []; chess = new Chess(payload.fen); }
    board.setPosition(chess.fen(), true);
    const last = line[line.length - 1];
    board.setArrows(last ? uciArrow(last.uci, last.by === "engine" ? "grey" : "blue") : []);
    const done = learnerCount() >= maxPlies || chess.isGameOver();
    board.setInteractive(active && !thinking && !done && chess.turn() === learner ? learner : null);
    moves.textContent = line.length ? numberLine(payload.fen, line.map(move => move.san)) : "";
    status.textContent = error || (thinking ? "Opponent is thinking…" : done ? (chess.isCheckmate() ? "Checkmate! Submit when ready." : "Line complete. Add your thinking and submit.") : learnerCount() === 0 ? `Find the best ${maxPlies === 1 ? "move" : `line (${maxPlies} moves)`}.` : `Your move ${learnerCount() + 1} of ${maxPlies}.`);
    status.classList.toggle("lhcc-error", !!error);
    undo.hidden = !active || line.length === 0 || thinking;
    reset.hidden = !active || line.length === 0 || thinking;
  };

  const onLearnerMove = async (afterFen: string, move: LineMove) => {
    if (!active) return;
    error = "";
    line = [...line, move];
    const chess = new Chess(afterFen);
    const needsReply = learnerCount() < maxPlies && !chess.isGameOver();
    if (!needsReply) { render(); publish(); return; }
    thinking = true;
    const ticket = ++generation;
    render();
    publish();
    try {
      const reply = await ctx.call<{ uci: string | null; san: string | null }>("engine.reply", { fen: afterFen });
      if (disposer.disposed || ticket !== generation) return;
      if (reply.uci && reply.san) line = [...line, { uci: reply.uci, san: reply.san, by: "engine" }];
    } catch (cause) {
      if (disposer.disposed || ticket !== generation) return;
      error = engineErrorText("the opponent cannot reply", cause instanceof Error ? cause.message : "engine error");
    }
    thinking = false;
    render();
    publish();
  };

  undo.addEventListener("click", () => {
    if (!active || thinking) return;
    generation++;
    let cut = line.length - 1;
    while (cut > 0 && line[cut]!.by === "engine") cut--;
    line = line.slice(0, Math.max(0, cut));
    error = "";
    render();
    publish();
  });
  reset.addEventListener("click", () => {
    if (!active || thinking) return;
    generation++;
    line = [];
    error = "";
    render();
    publish();
  });

  render();
  if (active && line.length) publish();

  return {
    update(next) {
      if (disposer.disposed) return;
      active = next.active;
      if (next.submission.status === "empty") { if (!thinking) line = []; }
      else {
        const incoming = readLine(next.submission.value);
        if (JSON.stringify(incoming) !== JSON.stringify(line) && !thinking) line = incoming;
      }
      render();
    },
    focus() { board.focus(); },
    dispose: () => { generation++; disposer.dispose(); },
  };
}

function mountPositionSubmitted(ctx: PluginFrontendContext, container: HTMLElement, props: {
  input: { payload: ChessPositionPayload };
  submission: ChessPositionSubmission;
  processing?: { result: unknown } | { error: string };
  signal: AbortSignal;
  headerContainer?: HTMLElement;
  footerContainer?: HTMLElement;
}): () => void {
  const document = container.ownerDocument;
  const disposer = new Disposer(props.signal);
  const payload = props.input.payload;
  const root = el(document, "div", { className: "lhcc-answered" });
  container.append(root);
  disposer.add(() => root.remove());
  let finalFen = payload.fen;
  try {
    const chess = new Chess(payload.fen);
    for (const move of props.submission.line) chess.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), ...(move.uci[4] ? { promotion: move.uci[4] } : {}) });
    finalFen = chess.fen();
  } catch { /* show the start position */ }
  const last = props.submission.line[props.submission.line.length - 1];
  disposer.add(mountBoard(root, { fen: finalFen, orientation: orientationFor(payload), arrows: last ? uciArrow(last.uci, last.by === "engine" ? "grey" : "blue") : [], size: "medium", label: "Position after your line" }));
  const info = el(document, "div", { className: "lhcc-answered__info" });
  root.append(info);
  info.append(el(document, "div", { className: "lhcc-line", text: numberLine(payload.fen, props.submission.line.map(move => move.san)) }));
  const processing = props.processing && "result" in props.processing ? props.processing.result as ChessPositionProcessing : null;
  if (processing) {
    // Deliberately no "best move" here: the problem may still be open for another try.
    const list = el(document, "ul", { className: "lhcc-obs" });
    for (const observation of processing.learnerMoves) {
      const tag = el(document, "span", { className: "lhcc-tag", text: CLASSIFICATION_LABEL[observation.classification] ?? observation.classification });
      tag.style.setProperty("--lhcc-tag", CLASSIFICATION_COLOUR[observation.classification] ?? "currentColor");
      list.append(el(document, "li", {}, el(document, "strong", { text: observation.san }), document.createTextNode(" "), tag));
    }
    info.append(list);
    info.append(el(document, "div", { className: "lhcc-muted", text: `Final position: ${processing.finalDescription} (${processing.finalEval})` }));
    const allGood = processing.firstError === null;
    const badgeHost = el(document, "span", { className: "lhcc-badgehost" });
    (props.headerContainer ?? info).append(badgeHost);
    disposer.add(() => badgeHost.remove());
    disposer.add(ctx.ui.mountBadge(badgeHost, { text: allGood ? "Holds up" : "Needs work", color: allGood ? "var(--lhcc-best)" : "var(--lhcc-mistake)" }, { signal: props.signal }));
  } else if (props.processing && "error" in props.processing) {
    info.append(el(document, "div", { className: "lhcc-error", text: engineErrorText("your line could not be checked", props.processing.error) }));
  }
  return disposer.dispose;
}

export function registerInputs(ctx: PluginFrontendContext): (() => void)[] {
  const question: PluginQuestionRenderer<ChessMovePayload, ChessMoveAnswer> = {
    id: QUESTION_TYPE_ID,
    supportedContractVersions: [1],
    mountAnswerEditor(container, props) { return mountMoveEditor(ctx, container, props); },
    mountAnswered(container, props) { return mountMoveAnswered(ctx, container, props); },
  };
  const problem: PluginProblemRenderer<ChessPositionPayload, ChessPositionSubmission> = {
    id: PROBLEM_TYPE_ID,
    supportedContractVersions: [1],
    mountSubmissionEditor(container, props) { return mountPositionEditor(ctx, container, props); },
    mountSubmitted(container, props) { return mountPositionSubmitted(ctx, container, props); },
  };
  // The host validates payloads against the saved schemas before mounting, so the typed views are safe.
  return [
    ctx.registerQuestionRenderer(question as unknown as PluginQuestionRenderer),
    ctx.registerProblemRenderer(problem as unknown as PluginProblemRenderer),
  ];
}
