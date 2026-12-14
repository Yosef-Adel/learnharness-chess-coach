/**
 * Everything both bundles must agree on: IDs, schemas, settings, wire types and agent-facing text.
 * Schemas are plain JSON objects (finite JSON, no external refs), as the plugin contracts require.
 */
import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import type { Classification, Phase, Score } from "./chess-core.ts";

export const QUESTION_TYPE_ID = "chess-move";
export const PROBLEM_TYPE_ID = "chess-position";

/* ------------------------------------------------------------------ settings */

export interface ChessSettings {
  format: 1;
  chesscomUsername: string;
  lichessUsername: string;
  stockfishPath: string;
  evalMovetimeMs: number;
  reviewMovetimeMs: number;
  multipv: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
  /** First month ("YYYY-MM") to import games from; "" = full history. */
  importSince: string;
}

export const DEFAULT_SETTINGS: ChessSettings = {
  format: 1,
  chesscomUsername: "",
  lichessUsername: "",
  stockfishPath: "",
  evalMovetimeMs: 1000,
  reviewMovetimeMs: 300,
  multipv: 3,
  inaccuracy: 10,
  mistake: 20,
  blunder: 30,
  importSince: "",
};

export const SETTING_LIMITS = {
  evalMovetimeMs: { min: 100, max: 10_000 },
  reviewMovetimeMs: { min: 50, max: 5_000 },
  multipv: { min: 1, max: 5 },
  inaccuracy: { min: 1, max: 99 },
  mistake: { min: 1, max: 99 },
  blunder: { min: 1, max: 99 },
} as const;

/** Start month for "the last `count` months", counting the current one: 3 in December is October. */
export function monthsAgoKey(count: number, now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1), 1)).toISOString().slice(0, 7);
}

/** Why an import start month is not acceptable, or undefined when it is. Empty means full history. */
export function importSinceProblem(value: string, now = new Date()): string | undefined {
  const month = value.trim();
  if (month === "") return undefined;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return "Leave the start month empty (full history) or use YYYY-MM, e.g. 2025-01.";
  if (month > now.toISOString().slice(0, 7)) return "The start month cannot be in the future.";
  return undefined;
}

/** Validate a partial settings update. Returns readable problems, or the merged settings. */
export function mergeSettings(current: ChessSettings, patch: unknown): { ok: true; value: ChessSettings } | { ok: false; problems: string[] } {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, problems: ["Settings must be an object."] };
  const next: ChessSettings = { ...current };
  const problems: string[] = [];
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    switch (key) {
      case "chesscomUsername": case "lichessUsername":
        if (typeof value !== "string" || (value.trim() !== "" && !/^[A-Za-z0-9_-]{2,40}$/.test(value.trim()))) problems.push("Username may only contain letters, digits, - and _.");
        else next[key] = value.trim();
        break;
      case "stockfishPath":
        if (typeof value !== "string" || value.length > 1024) problems.push("Stockfish path must be text.");
        else next.stockfishPath = value.trim();
        break;
      case "evalMovetimeMs": case "reviewMovetimeMs": case "multipv": case "inaccuracy": case "mistake": case "blunder": {
        const limits = SETTING_LIMITS[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < limits.min || value > limits.max) problems.push(`${key} must be between ${limits.min} and ${limits.max}.`);
        else next[key] = Math.round(value);
        break;
      }
      case "importSince": {
        const problem = typeof value === "string" ? importSinceProblem(value) : "The import start month must be text.";
        if (problem) problems.push(problem);
        else next.importSince = (value as string).trim();
        break;
      }
      case "format":
        break;
      default:
        problems.push(`Unknown setting "${key}".`);
    }
  }
  if (!(next.inaccuracy < next.mistake && next.mistake < next.blunder)) problems.push("Thresholds must increase: inaccuracy < mistake < blunder.");
  return problems.length ? { ok: false, problems } : { ok: true, value: next };
}

/* ------------------------------------------------------------------ wire types */

export interface EngineStatus {
  available: boolean;
  path: string | null;
  name?: string;
  error?: string;
}

export interface StoredGame {
  id: string;
  url: string;
  endTime: number;
  timeClass: string;
  rated: boolean;
  colour: "w" | "b";
  myRating: number | null;
  opponent: string;
  oppRating: number | null;
  result: "win" | "loss" | "draw";
  termination: string;
  opening: string;
  pgn: string;
  /** Where the game was imported from. Older libraries lack it, which means chess.com. */
  source?: "chesscom" | "lichess";
}

export interface GameSummary extends Omit<StoredGame, "pgn"> {
  analysed: boolean;
  accuracy: number | null;
  blunders: number;
  mistakes: number;
  /** Half-moves in the game (from the PGN), for estimating analysis time. */
  plies: number;
}

export interface WeaknessExample {
  gameId: string;
  gameUrl: string;
  date: number;
  ply: number;
  moveNumber: number;
  fen: string;
  playedSan: string;
  playedUci: string;
  bestSan: string | null;
  bestUci: string | null;
  winPctBefore: number;
  winPctLoss: number;
  phase: Phase;
  classification: Classification;
}

export interface WeaknessCategory {
  id: "opening" | "middlegame" | "endgame" | "converting";
  title: string;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
  moves: number;
  perGame: number;
  examples: WeaknessExample[];
}

export interface WeaknessReport {
  username: string;
  games: number;
  analysedGames: number;
  averageAccuracy: number | null;
  categories: WeaknessCategory[];
  byTimeClass: { timeClass: string; games: number; blundersPerGame: number; accuracy: number | null }[];
  openings: { name: string; games: number; wins: number; draws: number; losses: number }[];
}

export interface ReviewPly {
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

export interface ImportProgress {
  stage: "archives" | "month" | "done" | "error";
  month?: string;
  done: number;
  total: number;
  message?: string;
  /** Games the month just finished downloading contained. */
  gamesInMonth?: number;
  /** Games imported so far in this run, including the month just finished. */
  gamesSoFar?: number;
}

/** A cheap pre-check before importing: which months would be downloaded, newest first. No game data is fetched. */
export interface ImportPreview {
  fetch: { site: string; month: string }[];
  /** Months inside the import range that are already downloaded and will be skipped. */
  cachedMonths: number;
  /** Months already on disk, from the oldest to the newest with games. */
  range: { from: string; to: string } | null;
}

/** Calendar months a preview would download and their span. A month both sites need counts once. */
export function previewSpan(preview: ImportPreview): { months: number; from: string; to: string } | null {
  const months = [...new Set(preview.fetch.map(job => job.month))].sort();
  return months.length ? { months: months.length, from: months[0]!, to: months[months.length - 1]! } : null;
}
export interface AnalysisProgress {
  running: boolean;
  gameId?: string;
  gameIndex: number;
  gameTotal: number;
  positionDone: number;
  positionTotal: number;
  message?: string;
  /** Games still waiting in the persisted queue (survives an app restart); shown when not running. */
  queued: number;
}

/* ------------------------------------------------------------------ question type */

export interface ChessMovePayload {
  fen: string;
  /** Half-moves the learner plays, for both sides. 1 = a single move. */
  plies?: number;
  mode?: "best" | "acceptable";
  toleranceWinPct?: number;
  orientation?: "white" | "black";
}

export interface ChessMoveAnswer {
  uci: string;
  san: string;
  /** The full line for multi-move questions (first entry equals uci/san). */
  line?: { uci: string; san: string }[];
}

export interface PlyGrade {
  ply: number;
  colour: "w" | "b";
  san: string;
  uci: string;
  classification: Classification;
  winPctLoss: number;
  bestSan: string | null;
  bestUci: string | null;
}

export interface ChessMoveGrade {
  verdict: "correct" | "acceptable" | "incorrect";
  moveSan: string;
  moveUci: string;
  classification: Classification;
  winPctLoss: number;
  bestMoveSan: string | null;
  bestMoveUci: string | null;
  bestLine: string;
  refutation: string;
  evalBefore: string;
  evalAfter: string;
  engine: string;
  /** Per-move results for multi-move questions. */
  line?: PlyGrade[];
  /** Index into line of the first move that was not good enough, if any. */
  firstError?: number | null;
}

const fenProperty = {
  type: "string",
  minLength: 10,
  maxLength: 120,
  description: "Complete FEN of the position (all six fields). The side to move is the side the learner plays.",
} as const;

const orientationProperty = {
  type: "string",
  enum: ["white", "black"],
  description: "Board orientation. Omit to show the side to move at the bottom.",
} as const;

export const questionDefinition = {
  id: QUESTION_TYPE_ID,
  label: "Chess move",
  contractVersion: 1,
  showThinking: true,
  questionSchema: {
    type: "object",
    properties: {
      fen: fenProperty,
      plies: {
        type: "integer",
        minimum: 1,
        maximum: 8,
        description: "How many half-moves the learner plays on the board, for BOTH sides in turn. 1 (default) = find one move. Use more for lines: e.g. 3 = the move, the opponent's best reply, the follow-up; for 'what is the refutation?' set the position before the refutation and plies to its length. Each move is graded by Stockfish.",
      },
      mode: {
        type: "string",
        enum: ["best", "acceptable"],
        description: "best: only the engine's best move (or one practically equal to it) counts as correct. acceptable: any move within toleranceWinPct of the best counts. Default best.",
      },
      toleranceWinPct: {
        type: "number",
        minimum: 0,
        maximum: 50,
        description: "Win-percentage loss still counted as acceptable. Default 5.",
      },
      orientation: orientationProperty,
    },
    required: ["fen"],
    additionalProperties: false,
  },
  answerSchema: {
    type: "object",
    properties: {
      uci: { type: "string", pattern: "^[a-h][1-8][a-h][1-8][qrbn]?$" },
      san: { type: "string", minLength: 1, maxLength: 12 },
      line: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: {
          type: "object",
          properties: {
            uci: { type: "string", pattern: "^[a-h][1-8][a-h][1-8][qrbn]?$" },
            san: { type: "string", minLength: 1, maxLength: 12 },
          },
          required: ["uci", "san"],
          additionalProperties: false,
        },
      },
    },
    required: ["uci", "san"],
    additionalProperties: false,
  },
  probe: {
    toolName: "chess_move_probe",
    description: "Probe the learner's chess understanding on an interactive board: they play a move (or a line of `plies` half-moves for both sides) and explain their thinking. Put the task in `question` (e.g. 'White to play. What would you do here?'). Stockfish grades every move; you receive the moves, the learner's thinking and the engine verdict. Use this whenever the answer is a move or a sequence of moves.",
  },
  teach: {
    toolName: "chess_move_question",
    description: "Ask the learner to find a move, or a line of `plies` half-moves for both sides, on an interactive board (predict/check). Put the task in `question`. Stockfish grades every move against its best; you receive the moves, their thinking and the engine verdict with the best line. Use this whenever the answer is a move or a sequence of moves. Never reveal the answer in `question`.",
  },
} satisfies PluginQuestionTypeDefinition;

/* ------------------------------------------------------------------ problem type */

export interface ChessPositionPayload {
  fen: string;
  maxPlies?: number;
  orientation?: "white" | "black";
  source?: { gameId?: string; ply?: number };
}

export interface LineMove {
  uci: string;
  san: string;
  by: "learner" | "engine";
}

export interface ChessPositionSubmission {
  line: LineMove[];
}

export interface PositionObservation {
  ply: number;
  san: string;
  classification: Classification | "illegal";
  winPctLoss: number;
  bestSan: string | null;
  evalAfter: string;
}

export interface ChessPositionProcessing {
  learnerMoves: PositionObservation[];
  firstError: number | null;
  finalEval: string;
  finalDescription: string;
  bestLineFromStart: string;
  summary: string;
  engine: string;
}

export const problemDefinition = {
  id: PROBLEM_TYPE_ID,
  label: "Chess position",
  contractVersion: 1,
  tool: {
    toolName: "chess_position_problem",
    description: "Pose a chess practice problem on an interactive board. payload.fen is the position (the learner plays the side to move); payload.maxPlies is how many learner moves the line needs (1–6). The opponent's replies are played automatically by Stockfish, so the learner must find a line that works against best defence. Each submission returns engine observations per learner move; use conclude to assess.",
  },
  problemSchema: {
    type: "object",
    properties: {
      fen: fenProperty,
      maxPlies: { type: "integer", minimum: 1, maximum: 6, description: "Number of learner moves in the solution line. Default 1." },
      orientation: orientationProperty,
      source: {
        type: "object",
        description: "Optional origin when the position comes from the learner's own game (from chess_my_weaknesses).",
        properties: { gameId: { type: "string", maxLength: 120 }, ply: { type: "integer", minimum: 0 } },
        additionalProperties: false,
      },
    },
    required: ["fen"],
    additionalProperties: false,
  },
  submissionSchema: {
    type: "object",
    properties: {
      line: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          type: "object",
          properties: {
            uci: { type: "string", pattern: "^[a-h][1-8][a-h][1-8][qrbn]?$" },
            san: { type: "string", minLength: 1, maxLength: 12 },
            by: { type: "string", enum: ["learner", "engine"] },
          },
          required: ["uci", "san", "by"],
          additionalProperties: false,
        },
      },
    },
    required: ["line"],
    additionalProperties: false,
  },
} satisfies PluginProblemTypeDefinition;

/* ------------------------------------------------------------------ agent-facing text */

export const SHARED_INSTRUCTIONS = `Chess Coach plugin (Stockfish engine) is enabled.
- Never state an evaluation, a best move, or that a line wins, loses or draws without first calling chess_engine_eval or chess_check_move. Language models misjudge chess positions; the engine is the authority. Your job is to explain WHY in human terms (plans, pawn structure, king safety, tactics, technique), grounded in the engine's lines.
- Whenever the learner's answer would be a move or a sequence of moves (best move, refutation, continuation, plan in moves), ask it with the board question tool (chess_move_question / chess_move_probe, with plies for lines), never as a typed recall question. Learners cannot reliably write lines from a static diagram.
- Diagrams also have a "Try moves" mode the learner can use to explore; you can mention it for open-ended questions.
- Show positions as a fenced block with language "chess": first line the full FEN, then optional lines "arrows: e2e4 g1f3:red", "highlight: e4 d5", "orientation: black", "caption: ...".
- NEVER explain a sequence of two or more moves only in text. Every concrete line (a variation, a refutation, what happened in the learner's game, why a move fails) must be shown on a board: a "chess" block whose FEN is the position BEFORE the line plus a "line:" option, e.g.
  line: 21...Rd2+ 22.Bxd2 Bxd2 23.Kxd2
  The learner steps through it move by move. Then refer to it in prose ("on move 22 the bishop takes back"). Use arrows on a static board for a single key move or threat. Verify every line with the engine first; an illegal move breaks the board.
- Use a "pgn" fenced block only for a whole game or long excerpt (optional "start: <ply>" line before the movetext).
- Keep engine numbers brief for the learner (e.g. "+1.2, White is clearly better") and translate long engine lines into the key idea.
- If a chess tool reports that Stockfish is unavailable, tell the learner to install it (brew install stockfish) or set its path in the plugin's settings, and avoid concrete evaluation claims until it works.
- The learner's own chess.com games are available through chess_my_games, chess_game_review and chess_my_weaknesses. Prefer positions from their games when relevant.`;

export const PROBER_INSTRUCTIONS = `${SHARED_INSTRUCTIONS}
- To probe chess understanding, prefer chess_move_probe with real positions over abstract questions, and read the learner's thinking, not just the move.`;

export const TEACHER_INSTRUCTIONS = `${SHARED_INSTRUCTIONS}
- For predict/check questions about what to play in a position, or "what is the refutation/continuation", use chess_move_question (interactive board, plies for lines, graded by Stockfish) instead of text answers. Do not reveal the answer in the question text.`;

export const PRACTICE_INSTRUCTIONS = `${SHARED_INSTRUCTIONS}
- Use chess_position_problem for positional or tactical practice. Choose positions where the solution is clear (verify with chess_engine_eval before posing). Set maxPlies to the learner moves the idea needs. Commit modelSolution as the engine's line with a short explanation.
- To practise the learner's real weaknesses, call chess_my_weaknesses and pose positions from their own games (set payload.source).
- Submission observations come from Stockfish after each learner move; they are facts for your assessment, not the assessment itself. Allow retries, then use conclude.`;
