/** Integration tests against a real Stockfish. Skipped when none is installed. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { detectEngine, StockfishEngine } from "../src/backend/engine.ts";
import { analyse, checkMove, reviewPgn } from "../src/backend/analysis.ts";
import { DEFAULT_THRESHOLDS } from "../src/shared/chess-core.ts";

const executable = detectEngine(process.env.STOCKFISH_PATH);
const skip = executable ? false : "Stockfish is not installed";
const engine = executable ? new StockfishEngine(executable) : null;
after(() => engine?.dispose());

test("finds mate in one", { skip }, async () => {
  // White: Qh5xf7#-style back-rank: Ra8#
  const fen = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
  const result = await analyse(engine!, fen, { movetimeMs: 300, multipv: 2 });
  assert.equal(result.bestMoveSan, "Ra8#");
  assert.equal(result.score.mate, 1);
  assert.ok(result.lines.length >= 1);
  assert.ok(result.engine.toLowerCase().includes("stockfish"));
});

test("reports scores from White's perspective when Black is to move", { skip }, async () => {
  // Black to move and mate: ...Ra1#
  const fen = "r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1";
  const result = await analyse(engine!, fen, { movetimeMs: 300 });
  assert.equal(result.bestMoveSan, "Ra1#");
  assert.ok(result.score.mate !== undefined && result.score.mate < 0, "Black mating = negative mate for White");
});

test("terminal positions skip the engine", { skip }, async () => {
  const mated = await analyse(engine!, "R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1", { movetimeMs: 100 });
  assert.equal(mated.terminal, "checkmate");
  assert.deepEqual(mated.score, { mated: "b" });
});

test("checkMove grades the best move and a blunder", { skip }, async () => {
  const fen = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
  const best = await checkMove(engine!, fen, "Ra8", { movetimeMs: 200 }, DEFAULT_THRESHOLDS);
  assert.equal(best.classification, "best");
  const blunder = await checkMove(engine!, "6k1/5ppp/8/8/8/8/q4PPP/R5K1 w - - 0 1", "h3", { movetimeMs: 200 }, DEFAULT_THRESHOLDS);
  assert.equal(blunder.legal, true);
  assert.ok(["mistake", "blunder", "inaccuracy"].includes(blunder.classification!), blunder.classification);
  const illegal = await checkMove(engine!, fen, "Qh5", { movetimeMs: 100 }, DEFAULT_THRESHOLDS);
  assert.equal(illegal.legal, false);
});

test("abort stops a long search and the engine stays usable", { skip }, async () => {
  const controller = new AbortController();
  const pending = analyse(engine!, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", { movetimeMs: 8000 }, controller.signal);
  setTimeout(() => controller.abort(new Error("stop")), 150);
  const started = Date.now();
  await assert.rejects(pending, /stop/);
  assert.ok(Date.now() - started < 3000);
  const again = await analyse(engine!, "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", { movetimeMs: 100 });
  assert.equal(again.bestMoveSan, "Ra8#");
});

test("reviews a short game", { skip }, async () => {
  const review = await reviewPgn(engine!, "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0", 60, DEFAULT_THRESHOLDS);
  assert.equal(review.plies.length, 7);
  const nf6 = review.plies[5]!;
  assert.equal(nf6.moveSan, "Nf6");
  assert.equal(nf6.classification, "blunder");
  assert.equal(nf6.bestSan !== "Nf6", true);
  assert.equal(review.plies[6]!.classification, "best");
});
