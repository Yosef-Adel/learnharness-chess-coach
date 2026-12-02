/** Chess-aware analysis on top of the raw engine: perspectives, SAN, move checks, game reviews. */
import { Chess } from "chess.js";
import {
  checkFen, classify, moveToUci, parseMove, phaseOf, sideToMove, toWhitePerspective, uciLineToSan, winPercentFor,
  gameAccuracy, pgnToPlies, type Classification, type Phase, type Score, type Thresholds,
} from "../shared/chess-core.ts";
import type { SearchOptions, StockfishEngine } from "./engine.ts";

export interface AnalysisLine {
  rank: number;
  score: Score;
  pvUci: string[];
  pvSan: string[];
}

export interface Analysis {
  fen: string;
  depth: number;
  engine: string;
  /** White perspective. */
  score: Score;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  lines: AnalysisLine[];
  /** Set when the position is already decided (mate/stalemate) and the engine was not consulted. */
  terminal?: "checkmate" | "stalemate" | "draw";
}

export interface MoveCheck {
  fen: string;
  legal: boolean;
  moveSan?: string;
  moveUci?: string;
  fenAfter?: string;
  evalBefore?: Score;
  evalAfter?: Score;
  bestMoveSan?: string | null;
  bestMoveUci?: string | null;
  bestLineSan?: string[];
  /** The engine's reply line after the learner's move. */
  refutationSan?: string[];
  winPctBefore?: number;
  winPctAfter?: number;
  winPctLoss?: number;
  classification?: Classification;
  error?: string;
}

export function assertFen(fen: unknown): string {
  const check = checkFen(fen);
  if (!check.ok) throw new Error(`Invalid FEN: ${check.error}`);
  return (fen as string).trim();
}

export async function analyse(engine: StockfishEngine, rawFen: string, options: SearchOptions, signal?: AbortSignal): Promise<Analysis> {
  const fen = assertFen(rawFen);
  const chess = new Chess(fen);
  const mover = sideToMove(fen);
  if (chess.isCheckmate()) {
    return { fen, depth: 0, engine: engine.name, score: { mated: mover }, bestMoveUci: null, bestMoveSan: null, lines: [], terminal: "checkmate" };
  }
  if (chess.isStalemate() || chess.isInsufficientMaterial()) {
    return { fen, depth: 0, engine: engine.name, score: { cp: 0 }, bestMoveUci: null, bestMoveSan: null, lines: [], terminal: chess.isStalemate() ? "stalemate" : "draw" };
  }
  const result = await engine.search(fen, options, signal);
  const lines: AnalysisLine[] = result.lines.map(line => ({
    rank: line.multipv,
    score: toWhitePerspective(line.mate !== undefined ? { mate: line.mate } : { cp: line.cp ?? 0 }, mover),
    pvUci: line.pv.slice(0, 12),
    pvSan: uciLineToSan(fen, line.pv.slice(0, 12)),
  }));
  const best = lines[0];
  const bestMoveUci = result.bestMove ?? best?.pvUci[0] ?? null;
  const bestMoveSan = bestMoveUci ? (uciLineToSan(fen, [bestMoveUci])[0] ?? null) : null;
  return {
    fen,
    depth: Math.max(0, ...result.lines.map(line => line.depth ?? 0)),
    engine: engine.name,
    score: best?.score ?? { cp: 0 },
    bestMoveUci,
    bestMoveSan,
    lines,
  };
}

/** Evaluate the learner's move against the engine's best move in the same position. */
export async function checkMove(engine: StockfishEngine, rawFen: string, move: string, options: SearchOptions, thresholds: Thresholds, signal?: AbortSignal): Promise<MoveCheck> {
  const fen = assertFen(rawFen);
  const parsed = parseMove(fen, move);
  if (!parsed) return { fen, legal: false, error: `"${move}" is not a legal move in this position.` };
  const mover = sideToMove(fen);
  const before = await analyse(engine, fen, { ...options, multipv: 1 }, signal);
  const after = await analyse(engine, parsed.after, { ...options, multipv: 1 }, signal);
  const winPctBefore = winPercentFor(before.score, mover);
  const winPctAfter = winPercentFor(after.score, mover);
  const moveUci = moveToUci(parsed);
  const isBest = before.bestMoveUci === moveUci;
  const winPctLoss = isBest ? 0 : Math.max(0, round1(winPctBefore - winPctAfter));
  return {
    fen,
    legal: true,
    moveSan: parsed.san,
    moveUci,
    fenAfter: parsed.after,
    evalBefore: before.score,
    evalAfter: after.score,
    bestMoveSan: before.bestMoveSan,
    bestMoveUci: before.bestMoveUci,
    bestLineSan: before.lines[0]?.pvSan ?? [],
    refutationSan: after.lines[0]?.pvSan ?? [],
    winPctBefore: round1(winPctBefore),
    winPctAfter: round1(winPctAfter),
    winPctLoss,
    classification: classify(winPctLoss, isBest, thresholds),
  };
}

export interface ReviewedPly {
  ply: number;
  moveNumber: number;
  colour: "w" | "b";
  fenBefore: string;
  moveSan: string;
  moveUci: string;
  bestSan: string | null;
  bestUci: string | null;
  evalBefore: Score;
  evalAfter: Score;
  winPctBefore: number;
  winPctLoss: number;
  classification: Classification;
  phase: Phase;
}

export interface GameReview {
  format: 1;
  engine: string;
  movetimeMs: number;
  thresholdsKey: string;
  plies: ReviewedPly[];
  accuracy: { w: number | null; b: number | null };
}

/**
 * Review a whole game: one engine search per position (n+1 searches for n plies),
 * reusing each position's evaluation as the previous move's "after".
 */
export async function reviewPgn(
  engine: StockfishEngine,
  pgn: string,
  movetimeMs: number,
  thresholds: Thresholds,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<GameReview> {
  const { plies } = pgnToPlies(pgn);
  if (plies.length === 0) throw new Error("This game has no moves to review.");
  if (plies.length > 600) throw new Error("This game is too long to review.");
  const positions = [plies[0]!.fenBefore, ...plies.map(ply => ply.fenAfter)];
  const analyses: Analysis[] = [];
  for (let index = 0; index < positions.length; index++) {
    signal?.throwIfAborted();
    analyses.push(await analyse(engine, positions[index]!, { movetimeMs, multipv: 1 }, signal));
    onProgress?.(index + 1, positions.length);
  }
  const reviewed: ReviewedPly[] = plies.map((ply, index) => {
    const before = analyses[index]!;
    const after = analyses[index + 1]!;
    const winBefore = winPercentFor(before.score, ply.colour);
    const winAfter = winPercentFor(after.score, ply.colour);
    const isBest = before.bestMoveUci === ply.uci;
    const loss = isBest ? 0 : Math.max(0, round1(winBefore - winAfter));
    return {
      ply: index,
      moveNumber: Number(ply.fenBefore.split(" ")[5] ?? "1") || 1,
      colour: ply.colour,
      fenBefore: ply.fenBefore,
      moveSan: ply.san,
      moveUci: ply.uci,
      bestSan: before.bestMoveSan,
      bestUci: before.bestMoveUci,
      evalBefore: before.score,
      evalAfter: after.score,
      winPctBefore: round1(winBefore),
      winPctLoss: loss,
      classification: classify(loss, isBest, thresholds),
      phase: phaseOf(ply.fenBefore, index),
    };
  });
  return {
    format: 1,
    engine: engine.name,
    movetimeMs,
    thresholdsKey: thresholdsKey(thresholds),
    plies: reviewed,
    accuracy: gameAccuracy(reviewed),
  };
}

export function thresholdsKey(thresholds: Thresholds): string {
  return `${thresholds.inaccuracy}/${thresholds.mistake}/${thresholds.blunder}`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
