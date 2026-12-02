/** Grading for the chess-move question and processing for the chess-position problem. */
import { Chess } from "chess.js";
import { checkFen, describeScore, formatScore, numberLine, parseMove, sideToMove } from "../shared/chess-core.ts";
import type {
  ChessMoveAnswer, ChessMoveGrade, ChessMovePayload, PlyGrade, ChessPositionPayload, ChessPositionProcessing, ChessPositionSubmission, PositionObservation,
} from "../shared/contract.ts";
import type { ChessService } from "./service.ts";

/** A position the learner can actually move in. */
export function validatePosition(fen: unknown): string[] | undefined {
  const check = checkFen(fen);
  if (!check.ok) return [`payload.fen is not a valid position: ${check.error}`];
  const chess = new Chess((fen as string).trim());
  if (chess.isGameOver()) return ["payload.fen is already a finished position (mate, stalemate or draw). Choose a position with moves to play."];
  return undefined;
}

/** The learner's moves as a list (single-move answers are a one-element line). */
export function answerLine(answer: ChessMoveAnswer): { uci: string; san: string }[] {
  return answer.line?.length ? answer.line : [{ uci: answer.uci, san: answer.san }];
}

export function validateAnswerMove(payload: ChessMovePayload, answer: ChessMoveAnswer): string[] | undefined {
  const line = answerLine(answer);
  const plies = payload.plies ?? 1;
  if (line[0]!.uci !== answer.uci) return ["The answer's first move must match the start of its line."];
  if (line.length > plies) return [`Play at most ${plies} move${plies === 1 ? "" : "s"}.`];
  const chess = new Chess(payload.fen.trim());
  for (const [index, move] of line.entries()) {
    const parsed = parseMove(chess.fen(), move.uci);
    if (!parsed) return [`${move.san || move.uci} is not a legal move at step ${index + 1}.`];
    chess.move({ from: parsed.from, to: parsed.to, ...(parsed.promotion ? { promotion: parsed.promotion } : {}) });
  }
  if (line.length < plies && !chess.isGameOver()) return [`This question asks for ${plies} moves; you played ${line.length}.`];
  return undefined;
}

export async function gradeMove(service: ChessService, payload: ChessMovePayload, answer: ChessMoveAnswer, signal: AbortSignal): Promise<ChessMoveGrade> {
  const tolerance = payload.toleranceWinPct ?? 5;
  const judge = (loss: number, best: boolean): ChessMoveGrade["verdict"] => {
    const nearBest = best || loss <= 2;
    if (payload.mode === "acceptable") return loss <= tolerance ? "correct" : "incorrect";
    return nearBest ? "correct" : loss <= tolerance ? "acceptable" : "incorrect";
  };
  const line = answerLine(answer);
  const chess = new Chess(payload.fen.trim());
  const plies: PlyGrade[] = [];
  let first: Awaited<ReturnType<ChessService["check"]>> | null = null;
  let last: Awaited<ReturnType<ChessService["check"]>> | null = null;
  for (const [index, move] of line.entries()) {
    signal.throwIfAborted();
    const fen = chess.fen();
    const result = await service.check(fen, move.uci, {}, signal);
    if (!result.legal) throw new Error(result.error ?? "Illegal move.");
    first ??= result;
    last = result;
    plies.push({
      ply: index,
      colour: sideToMove(fen),
      san: result.moveSan!,
      uci: result.moveUci!,
      classification: result.classification!,
      winPctLoss: result.winPctLoss ?? 0,
      bestSan: result.bestMoveSan ?? null,
      bestUci: result.bestMoveUci ?? null,
    });
    chess.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), ...(move.uci[4] ? { promotion: move.uci[4] } : {}) });
  }
  const verdicts = plies.map(ply => judge(ply.winPctLoss, ply.classification === "best"));
  const verdict: ChessMoveGrade["verdict"] = verdicts.includes("incorrect") ? "incorrect" : verdicts.includes("acceptable") ? "acceptable" : "correct";
  const firstError = verdicts.findIndex(item => item !== "correct");
  return {
    verdict,
    moveSan: first!.moveSan!,
    moveUci: first!.moveUci!,
    classification: first!.classification!,
    winPctLoss: plies.length > 1 ? Math.max(...plies.map(ply => ply.winPctLoss)) : first!.winPctLoss ?? 0,
    bestMoveSan: first!.bestMoveSan ?? null,
    bestMoveUci: first!.bestMoveUci ?? null,
    bestLine: numberLine(first!.fen, (first!.bestLineSan ?? []).slice(0, Math.max(8, line.length))),
    refutation: last!.refutationSan?.length ? numberLine(last!.fenAfter!, last!.refutationSan.slice(0, 6)) : "",
    evalBefore: formatScore(first!.evalBefore!),
    evalAfter: `${formatScore(last!.evalAfter!)} (${describeScore(last!.evalAfter!)})`,
    engine: service.getEngine().name,
    ...(line.length > 1 ? { line: plies, firstError: firstError < 0 ? null : firstError } : {}),
  };
}

/** Replay the submitted line and make sure it is legal and alternates learner/engine, starting with the learner. */
export function validateLine(payload: ChessPositionPayload, submission: ChessPositionSubmission): string[] | undefined {
  const problems: string[] = [];
  const chess = new Chess(payload.fen.trim());
  const learner = sideToMove(payload.fen);
  let learnerMoves = 0;
  submission.line.forEach((move, index) => {
    if (problems.length) return;
    const expected = index % 2 === 0 ? "learner" : "engine";
    if (move.by !== expected) { problems.push(`Move ${index + 1} should be by the ${expected}.`); return; }
    if (chess.turn() !== (expected === "learner" ? learner : (learner === "w" ? "b" : "w"))) { problems.push("Line is out of turn order."); return; }
    const parsed = parseMove(chess.fen(), move.uci);
    if (!parsed) { problems.push(`${move.san} is not legal at move ${index + 1}.`); return; }
    chess.move({ from: parsed.from, to: parsed.to, ...(parsed.promotion ? { promotion: parsed.promotion } : {}) });
    if (move.by === "learner") learnerMoves++;
  });
  const max = payload.maxPlies ?? 1;
  if (learnerMoves > max) problems.push(`This problem needs at most ${max} learner move${max === 1 ? "" : "s"}.`);
  if (learnerMoves === 0) problems.push("Play at least one move.");
  return problems.length ? problems : undefined;
}

export async function processLine(service: ChessService, payload: ChessPositionPayload, submission: ChessPositionSubmission, signal: AbortSignal): Promise<ChessPositionProcessing> {
  const chess = new Chess(payload.fen.trim());
  const observations: PositionObservation[] = [];
  let firstError: number | null = null;
  for (let index = 0; index < submission.line.length; index++) {
    signal.throwIfAborted();
    const move = submission.line[index]!;
    const fen = chess.fen();
    if (move.by === "learner") {
      const result = await service.check(fen, move.uci, {}, signal);
      if (!result.legal) {
        observations.push({ ply: index, san: move.san, classification: "illegal", winPctLoss: 100, bestSan: null, evalAfter: "" });
        firstError ??= index;
        break;
      }
      const observation: PositionObservation = {
        ply: index,
        san: result.moveSan!,
        classification: result.classification!,
        winPctLoss: result.winPctLoss ?? 0,
        bestSan: result.bestMoveSan ?? null,
        evalAfter: formatScore(result.evalAfter!),
      };
      observations.push(observation);
      if (firstError === null && (observation.classification === "mistake" || observation.classification === "blunder" || observation.winPctLoss > 8)) firstError = index;
    }
    const parsed = parseMove(fen, move.uci);
    if (!parsed) break;
    chess.move({ from: parsed.from, to: parsed.to, ...(parsed.promotion ? { promotion: parsed.promotion } : {}) });
  }
  const start = await service.evaluate(payload.fen, { multipv: 1 }, signal);
  const final = await service.evaluate(chess.fen(), { multipv: 1 }, signal);
  const learnerLine = numberLine(payload.fen, submission.line.map(move => move.san));
  const summary = firstError === null
    ? `Learner line ${learnerLine} held up against best defence. Final position: ${describeScore(final.score)} (${formatScore(final.score)}).`
    : `Learner line ${learnerLine}. The first significant error was ${observations.find(observation => observation.ply === firstError)?.san ?? "?"}; best there was ${observations.find(observation => observation.ply === firstError)?.bestSan ?? "?"}. Final position: ${describeScore(final.score)}.`;
  return {
    learnerMoves: observations,
    firstError,
    finalEval: formatScore(final.score),
    finalDescription: describeScore(final.score),
    bestLineFromStart: numberLine(payload.fen, (start.lines[0]?.pvSan ?? []).slice(0, 8)),
    summary,
    engine: service.getEngine().name,
  };
}
