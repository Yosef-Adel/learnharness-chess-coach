/** Native agent tools contributed to the prober, teacher and practice agents. */
import type { PluginToolContext } from "learnharness-plugin-api";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { describeScore, formatScore, numberLine } from "../shared/chess-core.ts";
import type { ChessService } from "./service.ts";

type Details = Record<string, unknown>;

export const TOOL_NAMES = {
  eval: "chess_engine_eval",
  check: "chess_check_move",
  review: "chess_game_review",
  games: "chess_my_games",
  weaknesses: "chess_my_weaknesses",
} as const;

function text(content: string, details: Details): AgentToolResult<Details> {
  return { content: [{ type: "text", text: content }], details };
}

export function createTools(service: ChessService, lifetime: AbortSignal, _context: PluginToolContext): AgentTool<any, Details>[] {
  const scoped = (signal?: AbortSignal) => (signal ? AbortSignal.any([signal, lifetime]) : lifetime);

  const evalTool: AgentTool<any, Details> = {
    name: TOOL_NAMES.eval,
    label: "Stockfish evaluation",
    description: "Evaluate a chess position with Stockfish. Returns the evaluation (White's perspective), the best move and the top engine lines in SAN. Call this before making any claim about who is better or what the best move is.",
    parameters: {
      type: "object",
      properties: {
        fen: { type: "string", minLength: 10, maxLength: 120, description: "Full FEN of the position." },
        multipv: { type: "integer", minimum: 1, maximum: 5, description: "Number of candidate lines (default from settings, usually 3)." },
        movetimeMs: { type: "integer", minimum: 100, maximum: 10000, description: "Thinking time. Default from settings." },
      },
      required: ["fen"],
      additionalProperties: false,
    },
    execute: async (_id, raw, signal) => {
      const params = raw as { fen: string; multipv?: number; movetimeMs?: number };
      const result = await service.evaluate(params.fen, { movetimeMs: params.movetimeMs, multipv: params.multipv }, scoped(signal));
      if (result.terminal) {
        return text(`The position is already over: ${result.terminal}${result.score.mated ? ` (${describeScore(result.score)})` : ""}.`, { ...result });
      }
      const lines = result.lines.map(line => `${line.rank}. ${formatScore(line.score)} (${describeScore(line.score)}): ${numberLine(result.fen, line.pvSan.slice(0, 8))}`);
      return text([
        `Engine: ${result.engine}, depth ${result.depth}. Scores are from White's point of view.`,
        `Evaluation: ${formatScore(result.score)}, ${describeScore(result.score)}.`,
        `Best move: ${result.bestMoveSan ?? "none"}.`,
        "Lines:",
        ...lines,
      ].join("\n"), { ...result });
    },
  };

  const checkTool: AgentTool<any, Details> = {
    name: TOOL_NAMES.check,
    label: "Check a move",
    description: "Check one move (SAN like Nf3 or UCI like g1f3) in a position with Stockfish: legality, classification (best/good/inaccuracy/mistake/blunder), how much it changes the evaluation, the best alternative and the engine's reply.",
    parameters: {
      type: "object",
      properties: {
        fen: { type: "string", minLength: 10, maxLength: 120 },
        move: { type: "string", minLength: 2, maxLength: 12 },
      },
      required: ["fen", "move"],
      additionalProperties: false,
    },
    execute: async (_id, raw, signal) => {
      const params = raw as { fen: string; move: string };
      const result = await service.check(params.fen, params.move, {}, scoped(signal));
      if (!result.legal) return text(result.error ?? "Illegal move.", { ...result });
      return text([
        `${result.moveSan}: ${result.classification} (win chance for the mover ${result.winPctBefore}% -> ${result.winPctAfter}%, loss ${result.winPctLoss}).`,
        `Eval before ${formatScore(result.evalBefore!)}, after ${formatScore(result.evalAfter!)} (White's view).`,
        `Engine best: ${result.bestMoveSan ?? "none"} — ${numberLine(result.fen, (result.bestLineSan ?? []).slice(0, 8))}`,
        result.refutationSan?.length ? `After ${result.moveSan}, the engine continues: ${numberLine(result.fenAfter!, result.refutationSan.slice(0, 8))}` : "",
      ].filter(Boolean).join("\n"), { ...result });
    },
  };

  const reviewTool: AgentTool<any, Details> = {
    name: TOOL_NAMES.review,
    label: "Game review",
    description: "Review a whole game with Stockfish: per-move classifications and the biggest turning points. Pass gameId (from chess_my_games) for the learner's imported games, or a PGN. Uncached games take several seconds.",
    parameters: {
      type: "object",
      properties: {
        gameId: { type: "string", maxLength: 120 },
        pgn: { type: "string", maxLength: 100000 },
      },
      additionalProperties: false,
    },
    execute: async (_id, raw, signal) => {
      const params = raw as { gameId?: string; pgn?: string };
      const { review, game } = await service.reviewForTool(params, scoped(signal));
      const turning = [...review.plies].sort((left, right) => right.winPctLoss - left.winPctLoss).filter(ply => ply.winPctLoss >= 10).slice(0, 5)
        .sort((left, right) => left.ply - right.ply);
      const header = game
        ? `${game.colour === "w" ? "White" : "Black"} (the learner) vs ${game.opponent}${game.oppRating ? ` (${game.oppRating})` : ""}, ${game.timeClass}, ${game.result}, ${game.opening}.`
        : "Game from PGN.";
      const count = (colour: "w" | "b", kind: string) => review.plies.filter(ply => ply.colour === colour && ply.classification === kind).length;
      const summary = (["w", "b"] as const).map(colour => `${colour === "w" ? "White" : "Black"}: accuracy ${review.accuracy[colour] ?? "n/a"}, ${count(colour, "blunder")} blunders, ${count(colour, "mistake")} mistakes, ${count(colour, "inaccuracy")} inaccuracies`);
      const moments = turning.map(ply => `- Move ${ply.moveNumber}${ply.colour === "w" ? "." : "..."} ${ply.moveSan} (${ply.classification}, -${ply.winPctLoss}%, ${ply.phase}); best was ${ply.bestSan ?? "?"}. FEN before: ${ply.fenBefore}`);
      return text([header, ...summary, "Turning points:", ...(moments.length ? moments : ["- none above the inaccuracy threshold"])].join("\n"), {
        game: game ? { id: game.id, url: game.url, colour: game.colour, opponent: game.opponent, result: game.result, opening: game.opening } : null,
        accuracy: review.accuracy,
        turningPoints: turning,
      });
    },
  };

  const gamesTool: AgentTool<any, Details> = {
    name: TOOL_NAMES.games,
    label: "My chess games",
    description: "List the learner's imported chess.com / Lichess games (newest first) with id, date, colour, opponent, result, opening and, if analysed, accuracy and blunder count.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
        timeClass: { type: "string", enum: ["bullet", "blitz", "rapid", "classical", "daily"] },
        result: { type: "string", enum: ["win", "loss", "draw"] },
      },
      additionalProperties: false,
    },
    execute: async (_id, raw) => {
      const params = raw as { limit?: number; timeClass?: string; result?: string };
      let games = service.summaries();
      if (params.timeClass) games = games.filter(game => game.timeClass === params.timeClass);
      if (params.result) games = games.filter(game => game.result === params.result);
      games = games.slice(0, params.limit ?? 15);
      if (games.length === 0) return text("No imported games match. The learner can import games from the Chess view (sidebar) after setting their chess.com or Lichess username.", { games: [] });
      const lines = games.map(game => `${game.id} | ${new Date(game.endTime).toISOString().slice(0, 10)} | ${game.colour === "w" ? "White" : "Black"} vs ${game.opponent} (${game.oppRating ?? "?"}) | ${game.timeClass} | ${game.result} | ${game.opening}${game.analysed ? ` | accuracy ${game.accuracy}, ${game.blunders} blunders` : " | not analysed"}`);
      return text(lines.join("\n"), { games });
    },
  };

  const weaknessTool: AgentTool<any, Details> = {
    name: TOOL_NAMES.weaknesses,
    label: "My chess weaknesses",
    description: "Summarise the learner's recurring mistakes from their analysed games: mistakes per game by phase, 'throwing away winning positions', results by opening, and example positions (FEN, the move they played, the engine's best move).",
    parameters: {
      type: "object",
      properties: {
        timeClass: { type: "string", enum: ["bullet", "blitz", "rapid", "classical", "daily"] },
        lastGames: { type: "integer", minimum: 5, maximum: 500 },
      },
      additionalProperties: false,
    },
    execute: async (_id, raw) => {
      const params = raw as { timeClass?: string; lastGames?: number };
      const report = service.weaknesses({ timeClass: params.timeClass, limit: params.lastGames });
      if (report.analysedGames === 0) return text("No analysed games yet. Ask the learner to import and analyse games in the Chess view (sidebar).", { ...report });
      const categories = report.categories.map(category => {
        const examples = category.examples.slice(0, 3).map(example => `    • move ${example.moveNumber}: played ${example.playedSan}, best ${example.bestSan ?? "?"} (-${example.winPctLoss}%). FEN ${example.fen}`);
        return [`- ${category.title}: ${category.blunders} blunders, ${category.mistakes} mistakes (${category.perGame} per game)`, ...examples].join("\n");
      });
      const openings = report.openings.slice(0, 5).map(opening => `- ${opening.name}: ${opening.games} games, +${opening.wins} =${opening.draws} -${opening.losses}`);
      return text([
        `${report.analysedGames} analysed of ${report.games} games; average accuracy ${report.averageAccuracy ?? "n/a"} (Lichess-style accuracy computed by this plugin, not chess.com's number).`,
        "By category:",
        ...categories,
        "Openings:",
        ...openings,
      ].join("\n"), { ...report });
    },
  };

  return [evalTool, checkTool, reviewTool, gamesTool, weaknessTool];
}
