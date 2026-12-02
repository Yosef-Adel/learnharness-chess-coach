import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChessFence, parsePgnFence } from "../src/shared/fence.ts";

test("chess fence: FEN plus options", () => {
  const result = parseChessFence("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4\narrows: h5f7, c4f7:blue\nhighlight: f7 zz e4\norientation: Black\ncaption: Scholar's mate");
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(result.value.arrows, ["h5f7", "c4f7:blue"]);
  assert.deepEqual(result.value.highlights, ["f7", "e4"]);
  assert.equal(result.value.orientation, "black");
  assert.equal(result.value.caption, "Scholar's mate");
});

test("chess fence: accepts a 'fen:' prefix and rejects bad input", () => {
  assert.equal(parseChessFence("fen: 8/8/8/8/8/8/8/K6k w - - 0 1").ok, true);
  const empty = parseChessFence("   \n");
  assert.equal(empty.ok, false);
  const bad = parseChessFence("not a fen");
  assert.equal(bad.ok, false);
});

test("pgn fence: options are separated from movetext and headers survive", () => {
  const fence = parsePgnFence('start: 4\norientation: black\n[White "A"]\n\n1. e4 e5 2. Nf3 Nc6');
  assert.equal(fence.start, 4);
  assert.equal(fence.orientation, "black");
  assert.ok(fence.pgn.startsWith('[White "A"]'));
  assert.ok(fence.pgn.endsWith("Nc6"));
});

test("chess fence: a line is parsed, numbered moves stripped and checked for legality", () => {
  const fen = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
  const ok = parseChessFence(`${fen}\nline: 3...Nf6?? 4.Qxf7# 1-0\ncaption: Why Nf6 loses`);
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.value.line, ["Nf6", "Qxf7#"]);
  const bad = parseChessFence(`${fen}\nline: 3...Nf6 4.Qxg8`);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /Move 2/);
});
