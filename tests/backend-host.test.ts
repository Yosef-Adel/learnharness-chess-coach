/**
 * Loads the BUILT backend.cjs into a fake host context and drives every registration:
 * tools, question grading, problem processing and the frontend bridge.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { detectEngine } from "../src/backend/engine.ts";

const require = createRequire(import.meta.url);
const skip = detectEngine(process.env.STOCKFISH_PATH) ? false : "Stockfish is not installed";
const built = path.resolve(import.meta.dirname, "../dist/backend.cjs");

interface Fake {
  instructions: { agents: string[]; text: string }[];
  tools: { agents: string[]; create: (context: unknown) => any[] }[];
  questions: any[];
  problems: any[];
  handlers: Map<string, (input: unknown) => unknown>;
  events: { topic: string; data: unknown }[];
  cleanups: (() => void)[];
  controller: AbortController;
}

const HOST_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
let fake: Fake;
let dataDirectory: string;
let dispose: (() => void) | undefined;

before(() => {
  if (!fs.existsSync(built)) throw new Error("Run npm run build first.");
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-data-"));
  const controller = new AbortController();
  fake = { instructions: [], tools: [], questions: [], problems: [], handlers: new Map(), events: [], cleanups: [], controller };
  const ctx = {
    manifest: JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../manifest.json"), "utf8")),
    directory: path.dirname(built),
    dataDirectory,
    signal: controller.signal,
    cleanup: (fn: () => void) => fake.cleanups.push(fn),
    registerInstructions: (value: { agents: string[]; text: string }) => { fake.instructions.push(value); return () => {}; },
    registerTools: (value: Fake["tools"][number]) => { fake.tools.push(value); return () => {}; },
    registerQuestionType: (value: unknown) => { fake.questions.push(value); return () => {}; },
    registerProblemType: (value: unknown) => { fake.problems.push(value); return () => {}; },
    // Same rules as LearnHarness 0.6.1's plugin host (src/server/plugin-host.ts).
    handle: (name: string, handler: (input: unknown) => unknown) => {
      if (!HOST_ID.test(name) || typeof handler !== "function") throw new Error("Invalid plugin operation id or handler");
      fake.handlers.set(name, handler); return () => {};
    },
    events: { on: () => () => {}, emit: (topic: string, data: unknown) => {
      if (!HOST_ID.test(topic)) throw new Error("Invalid plugin notification topic");
      fake.events.push({ topic, data });
    } },
  };
  delete require.cache[built];
  dispose = require(built).activate(ctx);
});

after(() => {
  dispose?.();
  fake.controller.abort();
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

const call = (name: string, input: unknown = {}) => {
  const handler = fake.handlers.get(name);
  if (!handler) throw new Error(`No handler ${name}`);
  return handler(input) as Promise<any>;
};
const tool = (name: string, agent = "teacher") => {
  const all = fake.tools.flatMap(entry => entry.agents.includes(agent) ? entry.create({ chatId: "c1", agent }) : []);
  const found = all.find(candidate => candidate.name === name);
  if (!found) throw new Error(`No tool ${name}`);
  return found;
};

test("registers instructions for every agent, tools, one question type and one problem type", () => {
  assert.deepEqual(fake.instructions.flatMap(entry => entry.agents).sort(), ["practice", "prober", "teacher"]);
  const names = fake.tools[0]!.create({ chatId: "c1", agent: "teacher" }).map((candidate: { name: string }) => candidate.name).sort();
  assert.deepEqual(names, ["chess_check_move", "chess_engine_eval", "chess_game_review", "chess_my_games", "chess_my_weaknesses"]);
  for (const candidate of fake.tools[0]!.create({ chatId: "c1", agent: "teacher" })) {
    assert.match(candidate.name, /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
    assert.equal(candidate.parameters.type, "object");
  }
  assert.equal(fake.questions[0].id, "chess-move");
  assert.equal(fake.questions[0].teach.toolName, "chess_move_question");
  assert.equal(fake.problems[0].tool.toolName, "chess_position_problem");
  for (const schema of [fake.questions[0].questionSchema, fake.questions[0].answerSchema, fake.problems[0].problemSchema, fake.problems[0].submissionSchema]) {
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(schema)));
    assert.ok(!JSON.stringify(schema).includes("$ref"));
  }
});

test("status reports the engine and default settings", { skip }, async () => {
  const status = await call("status");
  assert.equal(status.engine.available, true);
  assert.equal(status.settings.evalMovetimeMs, 1000);
  const tested = await call("engine.test");
  assert.match(tested.name, /Stockfish/i);
});

test("settings validate and persist atomically", { skip }, async () => {
  await assert.rejects(call("settings.save", { patch: { mistake: 5 } }), /Thresholds must increase/);
  await assert.rejects(call("settings.save", { patch: { chesscomUsername: "bad name!" } }), /Username/);
  await assert.rejects(call("settings.save", { patch: { stockfishPath: "/definitely/not/here" } }), /No executable/);
  const saved = await call("settings.save", { patch: { chesscomUsername: "Hikaru", evalMovetimeMs: 300 } });
  assert.equal(saved.settings.chesscomUsername, "Hikaru");
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDirectory, "settings.json"), "utf8"));
  assert.equal(onDisk.evalMovetimeMs, 300);
  assert.equal(fs.readdirSync(dataDirectory).filter(name => name.endsWith(".tmp")).length, 0);
});

test("engine eval and check-move tools return text for the model and details for the UI", { skip }, async () => {
  const evaluation = await tool("chess_engine_eval").execute("t1", { fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", multipv: 2 });
  assert.match(evaluation.content[0].text, /Best move: Ra8#/);
  assert.equal(evaluation.details.bestMoveSan, "Ra8#");
  const check = await tool("chess_check_move").execute("t2", { fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", move: "a1a8" });
  assert.match(check.content[0].text, /Ra8#: best/);
  const illegal = await tool("chess_check_move").execute("t3", { fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", move: "Qh5" });
  assert.match(illegal.content[0].text, /not a legal move/);
  await assert.rejects(tool("chess_engine_eval").execute("t4", { fen: "garbage" }), /Invalid FEN/);
});

test("game review tool works on a PGN", { skip }, async () => {
  const result = await tool("chess_game_review").execute("t5", { pgn: "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0" });
  assert.match(result.content[0].text, /Turning points/);
  assert.match(result.content[0].text, /Nf6 \(blunder/);
});

test("games and weaknesses tools explain what to do with an empty library", async () => {
  const games = await tool("chess_my_games").execute("t6", {});
  assert.match(games.content[0].text, /No imported games/);
  const weaknesses = await tool("chess_my_weaknesses", "practice").execute("t7", {});
  assert.match(weaknesses.content[0].text, /No analysed games/);
});

test("chess-move question validates, then grades with the engine", { skip }, async () => {
  const definition = fake.questions[0];
  const input = { question: "White to play and win.", payload: { fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1" } };
  assert.equal(definition.validateQuestion({ chatId: "c", variant: "teach", contractVersion: 1, input }), undefined);
  assert.ok(definition.validateQuestion({ chatId: "c", variant: "teach", contractVersion: 1, input: { question: "x", payload: { fen: "R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1" } } })?.[0]?.includes("finished"));
  assert.ok(definition.validateAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input, answer: { uci: "a1a7", san: "Ra7" } }) === undefined);
  assert.ok(definition.validateAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input, answer: { uci: "a1h8", san: "?" } })?.length);
  const correct = await definition.gradeAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input, answer: { uci: "a1a8", san: "Ra8#" }, signal: new AbortController().signal });
  assert.equal(correct.verdict, "correct");
  const wrong = await definition.gradeAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input, answer: { uci: "h2h3", san: "h3" }, signal: new AbortController().signal });
  assert.equal(wrong.verdict, "incorrect");
  assert.equal(wrong.bestMoveSan, "Ra8#");
  assert.doesNotThrow(() => JSON.stringify(wrong));
});

test("chess-position problem validates the line and processes it", { skip }, async () => {
  const definition = fake.problems[0];
  // Rook-roller mate in two: 1. Rb7 ... 2. Ra8#
  const payload = { fen: "6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1", maxPlies: 2 };
  const input = { statement: "Mate in two", mode: "composition", modelSolution: "1. Rb7 ... 2. Ra8#", payload };
  assert.equal(definition.validateProblem({ chatId: "c", contractVersion: 1, input }), undefined);
  const afterFirst = await call("engine.reply", { fen: "6k1/1R6/8/8/8/8/R7/6K1 b - - 1 1" });
  assert.ok(afterFirst.uci, "engine replies for Black");
  const line = [
    { uci: "b1b7", san: "Rb7", by: "learner" },
    { uci: afterFirst.uci, san: afterFirst.san, by: "engine" },
  ];
  assert.equal(definition.validateSubmission({ chatId: "c", contractVersion: 1, input, problemId: "p", submission: { line } }), undefined);
  assert.ok(definition.validateSubmission({ chatId: "c", contractVersion: 1, input, problemId: "p", submission: { line: [{ uci: "b1b7", san: "Rb7", by: "engine" }] } })?.length);
  const processed = await definition.processSubmission({ chatId: "c", contractVersion: 1, input, problemId: "p", submission: { line }, thinking: "", signal: new AbortController().signal });
  assert.equal(processed.learnerMoves.length, 1);
  assert.ok(["best", "good"].includes(processed.learnerMoves[0].classification));
  assert.match(processed.summary, /Learner line/);
});

test("bridge rejects bad input", async () => {
  await assert.rejects(call("engine.eval", { fen: 5 }), /Invalid FEN/);
  await assert.rejects(call("games.analyse", { ids: ["../../etc"] }), /Invalid game ids/);
  await assert.rejects(call("games.analyse-resume"), /Nothing queued/);
  await assert.rejects(call("games.analyse-all"), /No games to analyse/);
  assert.equal((await call("status")).analysis.queued, 0);
  assert.equal((await call("status")).libraryRange, null, "an empty library has no month range");
  await assert.rejects(call("games.import", { months: 2 }), /takes no options/i);
  // A username may have been set by an earlier test; clear it so import/preview reject before any network call.
  await call("settings.save", { patch: { chesscomUsername: "", lichessUsername: "" } });
  await assert.rejects(call("games.import", {}), /username/i);
  await assert.rejects(call("games.preview", {}), /username/i);
});

test("multi-move line questions: validate length and grade every move", { skip }, async () => {
  const definition = fake.questions[0];
  // Black to move after 1. e4 e5 2. Bc4 Nc6 3. Qh5 — threat Qxf7#.
  const fen = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
  const input = { question: "Defend, then play on: 3 moves.", payload: { fen, plies: 3 } };
  const base = { chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input };
  const good = { uci: "g7g6", san: "g6", line: [{ uci: "g7g6", san: "g6" }, { uci: "h5f3", san: "Qf3" }, { uci: "g8f6", san: "Nf6" }] };
  assert.equal(definition.validateAnswer({ ...base, answer: good }), undefined);
  assert.match(definition.validateAnswer({ ...base, answer: { ...good, line: good.line.slice(0, 2) } })?.[0] ?? "", /asks for 3 moves/);
  assert.match(definition.validateAnswer({ ...base, answer: { ...good, uci: "a7a6" } })?.[0] ?? "", /must match/);
  const graded = await definition.gradeAnswer({ ...base, answer: good, signal: new AbortController().signal });
  assert.equal(graded.line.length, 3);
  assert.ok(["correct", "acceptable"].includes(graded.verdict), JSON.stringify(graded.line));
  // Blunder line: 3... Nf6?? 4. Qxf7# — ends in mate after 2 plies, which is allowed.
  const bad = { uci: "g8f6", san: "Nf6", line: [{ uci: "g8f6", san: "Nf6" }, { uci: "h5f7", san: "Qxf7#" }] };
  assert.equal(definition.validateAnswer({ ...base, answer: bad }), undefined, "a line may stop early when the game ends");
  const wrong = await definition.gradeAnswer({ ...base, answer: bad, signal: new AbortController().signal });
  assert.equal(wrong.verdict, "incorrect");
  assert.equal(wrong.firstError, 0);
  assert.equal(wrong.line[0].classification, "blunder");
});
