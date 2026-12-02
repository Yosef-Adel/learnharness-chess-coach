import { test } from "node:test";
import assert from "node:assert/strict";
import { InfoCollector, parseBestMove, parseInfoLine } from "../src/backend/uci.ts";

test("parses a cp info line", () => {
  const info = parseInfoLine("info depth 18 seldepth 25 multipv 1 score cp 34 nodes 12345 nps 900000 hashfull 10 tbhits 0 time 120 pv e2e4 e7e5 g1f3");
  assert.deepEqual(info, { depth: 18, multipv: 1, cp: 34, pv: ["e2e4", "e7e5", "g1f3"] });
});

test("parses mate scores and multipv", () => {
  const info = parseInfoLine("info depth 5 multipv 2 score mate -3 nodes 10 pv h7h8q a1a2");
  assert.equal(info?.mate, -3);
  assert.equal(info?.multipv, 2);
  assert.deepEqual(info?.pv, ["h7h8q", "a1a2"]);
});

test("marks bounds and ignores non-score lines", () => {
  assert.equal(parseInfoLine("info depth 10 score cp 20 lowerbound pv e2e4")?.bound, "lower");
  assert.equal(parseInfoLine("info depth 10 currmove e2e4 currmovenumber 1"), null);
  assert.equal(parseInfoLine("info string NNUE evaluation using nn-123.nnue"), null);
  assert.equal(parseInfoLine("bestmove e2e4"), null);
});

test("parses bestmove", () => {
  assert.deepEqual(parseBestMove("bestmove e2e4 ponder e7e5"), { bestMove: "e2e4" });
  assert.deepEqual(parseBestMove("bestmove (none)"), { bestMove: null });
  assert.equal(parseBestMove("info depth 1"), null);
});

test("collector keeps the deepest exact line per slot", () => {
  const collector = new InfoCollector();
  collector.accept("info depth 10 multipv 1 score cp 10 pv e2e4");
  collector.accept("info depth 12 multipv 2 score cp 5 pv d2d4");
  collector.accept("info depth 12 multipv 1 score cp 30 upperbound pv e2e4");
  collector.accept("info depth 12 multipv 1 score cp 25 pv g1f3");
  const result = collector.result();
  assert.equal(result.length, 2);
  assert.deepEqual(result[0]!.pv, ["g1f3"]);
  assert.equal(result[1]!.multipv, 2);
});
