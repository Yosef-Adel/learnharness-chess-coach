import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkFen, classify, describeScore, formatScore, gameAccuracy, moveAccuracy, numberLine, parseMove, pgnToPlies, phaseOf,
  toWhitePerspective, uciLineToSan, winPercent, winPercentFor, countPlies } from "../src/shared/chess-core.ts";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

test("win percent is 50 at equality and symmetric", () => {
  assert.equal(Math.round(winPercent({ cp: 0 })), 50);
  const plus = winPercent({ cp: 150 });
  const minus = winPercent({ cp: -150 });
  assert.ok(plus > 50 && minus < 50);
  assert.ok(Math.abs(plus + minus - 100) < 1e-9);
  assert.equal(winPercent({ mate: 3 }), 100);
  assert.equal(winPercent({ mate: -2 }), 0);
  assert.equal(winPercent({ mated: "w" }), 0);
  assert.equal(winPercent({ mated: "b" }), 100);
  assert.equal(winPercentFor({ cp: 300 }, "b"), 100 - winPercent({ cp: 300 }));
});

test("perspective flips scores for Black to move", () => {
  assert.deepEqual(toWhitePerspective({ cp: 40 }, "b"), { cp: -40 });
  assert.deepEqual(toWhitePerspective({ mate: 2 }, "b"), { mate: -2 });
  assert.deepEqual(toWhitePerspective({ cp: 40 }, "w"), { cp: 40 });
  assert.deepEqual(toWhitePerspective({ mate: 0 }, "b"), { mated: "b" });
});

test("classification boundaries", () => {
  assert.equal(classify(0, true), "best");
  assert.equal(classify(9.9, false), "good");
  assert.equal(classify(10, false), "inaccuracy");
  assert.equal(classify(20, false), "mistake");
  assert.equal(classify(30, false), "blunder");
  assert.equal(classify(15, false, { inaccuracy: 5, mistake: 15, blunder: 25 }), "mistake");
});

test("move accuracy follows Lichess's curve", () => {
  // Reference points from lila's AccuracyPercent (curve fit targets 100/75/60/42/20/5/0 at 0/5/10/20/40/60/80, +1 bonus).
  assert.equal(moveAccuracy(0), 100);
  assert.equal(moveAccuracy(-3), 100);
  assert.ok(Math.abs(moveAccuracy(5) - 81.0) < 1.0, `${moveAccuracy(5)}`);
  assert.ok(Math.abs(moveAccuracy(10) - 64.6) < 0.5, `${moveAccuracy(10)}`);
  assert.ok(Math.abs(moveAccuracy(20) - 41.0) < 0.5, `${moveAccuracy(20)}`);
  assert.ok(Math.abs(moveAccuracy(40) - 16.0) < 0.5, `${moveAccuracy(40)}`);
  assert.equal(moveAccuracy(200), 0);
});

test("game accuracy: easy moves no longer hide a blunder", () => {
  const ply = (colour: "w" | "b", cpBefore: number, cpAfter: number, winPctLoss: number) =>
    ({ colour, winPctLoss, evalBefore: { cp: cpBefore }, evalAfter: { cp: cpAfter } });
  assert.deepEqual(gameAccuracy([]), { w: null, b: null });
  // A perfect game is 100 for both sides.
  const perfect = Array.from({ length: 20 }, (_, index) => ply(index % 2 ? "b" : "w", 0, 0, 0));
  assert.deepEqual(gameAccuracy(perfect), { w: 100, b: 100 });
  // Nineteen perfect moves and one blunder (-52 win%) for White, after which the position stays lost:
  // the old "100 minus mean loss" gave ~94.8.
  const oneBlunder = perfect.map((entry, index) => (index < 10 ? entry : index === 10 ? ply("w", 0, -400, 52) : ply(entry.colour, -400, -400, 0)));
  const { w, b } = gameAccuracy(oneBlunder);
  assert.equal(b, 100);
  assert.ok(w !== null && w < 80 && w > 20, `White accuracy ${w}`);
  // The harmonic mean punishes a single blunder: it is below the plain mean of per-move accuracies.
  const plainMean = (9 * 100 + moveAccuracy(52)) / 10;
  assert.ok(w! < plainMean, `${w} < ${plainMean}`);
  // Only the mover's colour is affected, and the only-Black game leaves White null.
  assert.deepEqual(gameAccuracy([ply("b", 0, 0, 0)]), { w: null, b: 100 });
});

test("score formatting and description", () => {
  assert.equal(formatScore({ cp: 135 }), "+1.35");
  assert.equal(formatScore({ cp: -40 }), "-0.40");
  assert.equal(formatScore({ mate: 3 }), "M3");
  assert.equal(formatScore({ mate: -2 }), "-M2");
  assert.equal(describeScore({ cp: 10 }), "roughly equal");
  assert.equal(describeScore({ cp: -250 }), "Black is winning");
  assert.equal(describeScore({ mate: 1 }), "White mates in 1");
});

test("FEN validation", () => {
  assert.equal(checkFen(START).ok, true);
  assert.equal(checkFen("").ok, false);
  assert.equal(checkFen("not a fen").ok, false);
  assert.equal(checkFen(42).ok, false);
  assert.equal(checkFen("8/8/8/8/8/8/8/8 w - - 0 1").ok, false, "no kings");
});

test("moves in SAN and UCI", () => {
  assert.equal(parseMove(START, "e4")?.san, "e4");
  assert.equal(parseMove(START, "g1f3")?.san, "Nf3");
  assert.equal(parseMove(START, "Nf3!")?.san, "Nf3");
  assert.equal(parseMove(START, "e5"), null);
  assert.equal(parseMove(START, "Ke2"), null);
  const promo = "8/4P3/8/8/8/8/k7/4K3 w - - 0 1";
  assert.equal(parseMove(promo, "e7e8q")?.san, "e8=Q");
  assert.equal(parseMove(promo, "e8=N")?.san, "e8=N");
});

test("UCI line to SAN and numbering", () => {
  assert.deepEqual(uciLineToSan(START, ["e2e4", "e7e5", "g1f3", "zzzz", "b8c6"]), ["e4", "e5", "Nf3"]);
  assert.equal(numberLine(START, ["e4", "e5", "Nf3"]), "1. e4 e5 2. Nf3");
  const black = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  assert.equal(numberLine(black, ["e5", "Nf3", "Nc6"]), "1... e5 2. Nf3 Nc6");
});

test("phase heuristic", () => {
  assert.equal(phaseOf(START, 0), "opening");
  assert.equal(phaseOf("4k3/8/8/8/8/8/4P3/4K2R w K - 0 40", 80), "endgame");
  assert.equal(phaseOf("r3k2r/ppp2ppp/2n1bn2/3qp3/3P4/2N1BN2/PPP1QPPP/R3K2R w KQkq - 0 12", 22), "middlegame");
  assert.equal(phaseOf("r1b1k2r/pppp1ppp/2n2n2/8/8/2N2N2/PPPP1PPP/R1B1K2R w KQkq - 0 20", 38), "endgame", "queens off");
});

test("PGN to plies", () => {
  const { plies, headers } = pgnToPlies('[White "A"]\n[Black "B"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
  assert.equal(headers.White, "A");
  assert.equal(plies.length, 6);
  assert.equal(plies[0]!.fenBefore, START);
  assert.equal(plies[4]!.san, "Bb5");
  assert.equal(plies[4]!.uci, "f1b5");
  assert.equal(plies[5]!.colour, "b");
});

test("countPlies skips headers, comments, variations and results", () => {
  const pgn = '[Event "x"]\n[Result "1-0"]\n\n1. e4 {best} e5 2. Nf3 (2. Bc4 Nc6) 2... Nc6 $1 3. Bb5 1-0';
  assert.equal(countPlies(pgn), 5);
  assert.equal(countPlies("*"), 0);
});
