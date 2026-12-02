/**
 * Pure chess helpers shared by the backend and the browser bundle.
 * No I/O, no engine, no DOM. Everything here is unit-tested.
 */
import { Chess, validateFen, type Move } from "chess.js";

/**
 * An engine score, always from White's point of view.
 * Exactly one of cp / mate / mated is set. `mated` marks a position where that side is already checkmated.
 */
export interface Score {
  cp?: number;
  mate?: number;
  mated?: "w" | "b";
}

export type Classification = "best" | "good" | "inaccuracy" | "mistake" | "blunder";
export type Phase = "opening" | "middlegame" | "endgame";

export interface Thresholds {
  inaccuracy: number;
  mistake: number;
  blunder: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { inaccuracy: 10, mistake: 20, blunder: 30 };

/** Win probability (0–100) for White, using the Lichess logistic model. */
export function winPercent(score: Score): number {
  if (score.mated) return score.mated === "w" ? 0 : 100;
  if (score.mate !== undefined) return score.mate >= 0 ? 100 : 0;
  const cp = clamp(score.cp ?? 0, -1000, 1000);
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/** Win% for a given colour. */
export function winPercentFor(score: Score, colour: "w" | "b"): number {
  const white = winPercent(score);
  return colour === "w" ? white : 100 - white;
}

/** Flip a side-to-move score into White's perspective. */
export function toWhitePerspective(score: Score, sideToMove: "w" | "b"): Score {
  if (score.mated) return { ...score };
  if (score.mate === 0) return { mated: sideToMove };
  if (sideToMove === "w") return { ...score };
  if (score.mate !== undefined) return { mate: -score.mate };
  return { cp: -(score.cp ?? 0) };
}

/** Classify one move by how much win% the mover gave away. */
export function classify(winPctLoss: number, isEngineBest: boolean, thresholds: Thresholds = DEFAULT_THRESHOLDS): Classification {
  if (isEngineBest) return "best";
  if (winPctLoss >= thresholds.blunder) return "blunder";
  if (winPctLoss >= thresholds.mistake) return "mistake";
  if (winPctLoss >= thresholds.inaccuracy) return "inaccuracy";
  return "good";
}

/**
 * Accuracy of one move from the win% it gave away, 0–100.
 * Lichess's curve (lila, modules/analyse/src/main/AccuracyPercent.scala, `fromWinPercents`):
 * 103.1668 × e^(−0.04354 × loss) − 3.1669, plus a +1 "uncertainty bonus", clamped to 0–100.
 * A move that loses nothing scores 100; a 10% loss ≈ 65; a 20% loss ≈ 41; 40% ≈ 16; 80% ≈ 1.
 */
export function moveAccuracy(winPctLoss: number): number {
  if (winPctLoss <= 0) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * winPctLoss) - 3.166924740191411 + 1;
  return clamp(raw, 0, 100);
}

export interface AccuracyPly {
  colour: "w" | "b";
  winPctLoss: number;
  /** White-perspective evaluations around the move; they give the win% swings that weight each move. */
  evalBefore: Score;
  evalAfter: Score;
}

/**
 * Game accuracy per colour, the way Lichess computes it (lila `AccuracyPercent.gameAccuracy`):
 * the mean of a volatility-weighted mean and a harmonic mean of the per-move accuracies.
 * Each move's weight is the population standard deviation of White's win% over a sliding window
 * of positions around it (window = clamp((positions − 1) / 10, 2, 8); weight clamped to 0.5–12),
 * so moves in sharp positions count more than moves in quiet ones; the harmonic mean stops a few
 * perfect moves from hiding a blunder. Easy, forced moves therefore no longer inflate the number.
 */
export function gameAccuracy(plies: AccuracyPly[]): { w: number | null; b: number | null } {
  if (plies.length === 0) return { w: null, b: null };
  const positions = [winPercent(plies[0]!.evalBefore), ...plies.map(ply => winPercent(ply.evalAfter))];
  const windowSize = clamp(Math.floor((positions.length - 1) / 10), 2, 8);
  const windows: number[][] = [];
  for (let index = 0; index < Math.min(windowSize, positions.length) - 2; index++) windows.push(positions.slice(0, windowSize));
  for (let index = 0; index + windowSize <= positions.length; index++) windows.push(positions.slice(index, index + windowSize));
  const weights = windows.map(window => clamp(standardDeviation(window), 0.5, 12));
  const perColour = (colour: "w" | "b"): number | null => {
    const moves = plies.map((ply, index) => ({ ply, accuracy: moveAccuracy(ply.winPctLoss), weight: weights[index] ?? 0.5 })).filter(entry => entry.ply.colour === colour);
    if (moves.length === 0) return null;
    const totalWeight = moves.reduce((sum, entry) => sum + entry.weight, 0);
    const weighted = moves.reduce((sum, entry) => sum + entry.accuracy * entry.weight, 0) / totalWeight;
    const harmonic = moves.length / moves.reduce((sum, entry) => sum + 1 / Math.max(1, entry.accuracy), 0);
    return Math.round(((weighted + harmonic) / 2) * 10) / 10;
  };
  return { w: perColour("w"), b: perColour("b") };
}

function standardDeviation(values: number[]): number {
  if (values.length === 0) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

const PIECE_VALUES: Record<string, number> = { q: 9, r: 5, b: 3, n: 3 };

/** Non-pawn material on the board, both sides combined. */
export function nonPawnMaterial(fen: string): { total: number; queens: number } {
  const board = fen.split(" ")[0] ?? "";
  let total = 0;
  let queens = 0;
  for (const char of board) {
    const lower = char.toLowerCase();
    if (lower === "q") queens++;
    total += PIECE_VALUES[lower] ?? 0;
  }
  return { total, queens };
}

/**
 * Simple, documented phase heuristic:
 * - endgame: no queens, or non-pawn material (both sides) <= 13 (Q=9, R=5, B/N=3);
 * - opening: the first 12 full moves (ply < 24) while most minor pieces are still home;
 * - otherwise middlegame.
 */
export function phaseOf(fen: string, ply: number): Phase {
  const { total, queens } = nonPawnMaterial(fen);
  if (queens === 0 || total <= 13) return "endgame";
  if (ply < 24 && minorPiecesHome(fen) >= 3) return "opening";
  return "middlegame";
}

function minorPiecesHome(fen: string): number {
  const ranks = (fen.split(" ")[0] ?? "").split("/");
  const expand = (rank: string) => rank.replace(/\d/g, digit => ".".repeat(Number(digit)));
  const black = expand(ranks[0] ?? "");
  const white = expand(ranks[7] ?? "");
  let count = 0;
  for (const [row, pieces] of [[white, "NB"], [black, "nb"]] as const) {
    for (const file of [1, 2, 5, 6]) if (pieces.includes(row[file] ?? "")) count++;
  }
  return count;
}

export interface FenCheck {
  ok: boolean;
  error?: string;
}

/** Validate a FEN, including whether the side not to move is in check. */
export function checkFen(fen: unknown): FenCheck {
  if (typeof fen !== "string" || !/\S/.test(fen)) return { ok: false, error: "FEN is empty." };
  if (fen.length > 120) return { ok: false, error: "FEN is too long." };
  const result = validateFen(fen.trim());
  if (!result.ok) return { ok: false, error: result.error ?? "Invalid FEN." };
  try {
    new Chess(fen.trim());
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid FEN." };
  }
  return { ok: true };
}

export function sideToMove(fen: string): "w" | "b" {
  return fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
}

/** Parse a learner/model move written as SAN ("Nf3") or UCI ("g1f3", "e7e8q"). Returns null if illegal. */
export function parseMove(fen: string, move: string): Move | null {
  const text = move.trim();
  if (!text || text.length > 12) return null;
  const chess = new Chess(fen);
  const uci = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(text);
  try {
    if (uci) {
      return chess.move({ from: uci[1]!.toLowerCase(), to: uci[2]!.toLowerCase(), ...(uci[3] ? { promotion: uci[3].toLowerCase() } : {}) });
    }
    return chess.move(text.replace(/[!?]+$/, ""));
  } catch {
    return null;
  }
}

export function moveToUci(move: Pick<Move, "from" | "to" | "promotion">): string {
  return `${move.from}${move.to}${move.promotion ?? ""}`;
}

/** Convert a UCI line (from the engine) into SAN, stopping at the first illegal move. */
export function uciLineToSan(fen: string, line: string[]): string[] {
  const chess = new Chess(fen);
  const san: string[] = [];
  for (const uci of line) {
    const match = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
    if (!match) break;
    try {
      const move = chess.move({ from: match[1]!, to: match[2]!, ...(match[3] ? { promotion: match[3] } : {}) });
      san.push(move.san);
    } catch {
      break;
    }
  }
  return san;
}

/** Number a SAN line from a FEN: "23. Nf3 Nc6 24. Bb5" or "23... Nc6 24. Bb5". */
export function numberLine(fen: string, san: string[]): string {
  const parts = fen.trim().split(/\s+/);
  let moveNumber = Number(parts[5] ?? "1") || 1;
  let white = parts[1] !== "b";
  const out: string[] = [];
  san.forEach((move, index) => {
    if (white) out.push(`${moveNumber}. ${move}`);
    else out.push(index === 0 ? `${moveNumber}... ${move}` : move);
    if (!white) moveNumber++;
    white = !white;
  });
  return out.join(" ");
}

/** Human-readable score, e.g. "+1.35", "-0.40", "M3", "-M2". White's perspective. */
export function formatScore(score: Score): string {
  if (score.mated) return score.mated === "w" ? "0-1#" : "1-0#";
  if (score.mate !== undefined) return score.mate >= 0 ? `M${Math.abs(score.mate)}` : `-M${Math.abs(score.mate)}`;
  const pawns = (score.cp ?? 0) / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

/** Plain-English verdict for a White-perspective score. */
export function describeScore(score: Score): string {
  if (score.mated) return `${score.mated === "w" ? "White" : "Black"} is checkmated`;
  if (score.mate !== undefined) {
    return `${score.mate > 0 ? "White" : "Black"} mates in ${Math.abs(score.mate)}`;
  }
  const cp = score.cp ?? 0;
  const abs = Math.abs(cp);
  const side = cp > 0 ? "White" : "Black";
  if (abs < 30) return "roughly equal";
  if (abs < 80) return `${side} is slightly better`;
  if (abs < 200) return `${side} is clearly better`;
  if (abs < 500) return `${side} is winning`;
  return `${side} is completely winning`;
}

/** Every position of a PGN, ply by ply. Throws on unparsable PGN. */
export interface PgnPly {
  ply: number;
  fenBefore: string;
  fenAfter: string;
  san: string;
  uci: string;
  colour: "w" | "b";
}

export function pgnToPlies(pgn: string): { headers: Record<string, string>; startFen: string; plies: PgnPly[] } {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const headers = chess.getHeaders();
  const history = chess.history({ verbose: true });
  const startFen = history[0]?.before ?? chess.fen();
  const plies = history.map((move, index) => ({
    ply: index,
    fenBefore: move.before,
    fenAfter: move.after,
    san: move.san,
    uci: moveToUci(move),
    colour: move.color,
  }));
  return { headers, startFen, plies };
}

/** Cheap half-move count from a PGN's movetext (no parsing), good enough for time estimates. */
export function countPlies(pgn: string): number {
  const movetext = pgn.replace(/^\s*\[[^\]]*\]\s*$/gm, "").replace(/\{[^}]*\}/g, " ").replace(/\([^)]*\)/g, " ").replace(/;[^\n]*/g, " ");
  return movetext.split(/\s+/).filter(token => token && !/^\d+\.+$/.test(token) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token) && !/^\$\d+$/.test(token)).length;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export const SQUARE_PATTERN = /^[a-h][1-8]$/;
