/** chess.com normalisation, import caching, background analysis and the weakness report. No network. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ChessComClient, normaliseGame, openingName, type Fetcher } from "../src/backend/chesscom.ts";
import { ChessService } from "../src/backend/service.ts";
import { JsonStore } from "../src/backend/store.ts";
import { detectEngine } from "../src/backend/engine.ts";

const skip = detectEngine(process.env.STOCKFISH_PATH) ? false : "Stockfish is not installed";

// Learner (Black) walks into Scholar's mate: 3...Nf6?? is a blunder.
const PGN_LOSS = `[Event "Live Chess"]\n[White "Rival"]\n[Black "Learner"]\n[Result "1-0"]\n[ECO "C23"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0`;
const PGN_WIN = `[Event "Live Chess"]\n[White "Rival"]\n[Black "Learner"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`;

function game(overrides: Record<string, unknown>) {
  return {
    url: "https://www.chess.com/game/live/1001",
    uuid: "aaaa-1001",
    pgn: PGN_LOSS,
    end_time: 1_760_000_000,
    time_class: "rapid",
    rated: true,
    rules: "chess",
    eco: "https://www.chess.com/openings/Italian-Game-Two-Knights-Defense-4.Ng5",
    white: { username: "Rival", rating: 1520, result: "win" },
    black: { username: "Learner", rating: 1500, result: "checkmated" },
    ...overrides,
  };
}

test("normalises chess.com games from the player's point of view", () => {
  const loss = normaliseGame(game({}), "learner")!;
  assert.equal(loss.colour, "b");
  assert.equal(loss.result, "loss");
  assert.equal(loss.opponent, "Rival");
  assert.equal(loss.oppRating, 1520);
  assert.equal(loss.opening, "Italian Game Two Knights Defense");
  assert.equal(loss.id, "aaaa-1001");
  const draw = normaliseGame(game({ white: { username: "Rival", rating: 1500, result: "repetition" }, black: { username: "Learner", result: "repetition" } }), "LEARNER")!;
  assert.equal(draw.result, "draw");
  assert.equal(normaliseGame(game({ rules: "chess960" }), "learner"), null, "variants are skipped");
  assert.equal(normaliseGame(game({}), "someone-else"), null);
  assert.equal(normaliseGame({ nonsense: true }, "learner"), null);
  assert.equal(openingName({}, '[ECO "B01"]'), "B01");
});

function fakeFetcher(log: string[]): Fetcher {
  return async url => {
    log.push(url);
    let body: unknown;
    if (url.endsWith("/games/archives")) body = { archives: ["https://api.chess.com/pub/player/learner/games/2020/01", "https://api.chess.com/pub/player/learner/games/2020/02"] };
    else if (url.endsWith("/2020/01")) body = { games: [game({})] };
    else if (url.endsWith("/2020/02")) body = { games: [game({ url: "https://www.chess.com/game/live/1002", uuid: "bbbb-1002", pgn: PGN_WIN, end_time: 1_760_100_000, white: { username: "Rival", rating: 1400, result: "checkmated" }, black: { username: "Learner", rating: 1500, result: "win" } })] };
    else return { ok: false, status: 404, text: async () => "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
}

test("imports, caches past months, analyses in the background and reports weaknesses", { skip, timeout: 120_000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-lib-"));
  const events: { topic: string; data: any }[] = [];
  const controller = new AbortController();
  const log: string[] = [];
  const service = new ChessService(new JsonStore(directory), (topic, data) => events.push({ topic, data }), controller.signal, new ChessComClient(fakeFetcher(log)));
  try {
    await assert.rejects(service.importGames(), /username/);
    service.saveSettings({ chesscomUsername: "Learner", reviewMovetimeMs: 60, importSince: "" });
    const first = await service.importGames();
    assert.equal(first.total, 2);
    assert.equal(log.length, 3);
    await service.importGames();
    assert.equal(log.length, 4, "second import only refetches the archive list; past months are cached");

    const summaries = service.summaries();
    assert.equal(summaries[0]!.id, "bbbb-1002", "newest first");
    assert.equal(summaries.every(summary => !summary.analysed), true);
    assert.deepEqual(summaries.map(summary => summary.plies), [4, 7], "ply counts come from the PGN before analysis");

    service.startAnalysis(summaries.map(summary => summary.id));
    assert.throws(() => service.startAnalysis(["aaaa-1001"]), /already running/);
    assert.deepEqual(service.queuedIds(), summaries.map(summary => summary.id), "the queue is on disk while analysis runs");
    const deadline = Date.now() + 90_000;
    while (service.analysisStatus().running && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(service.analysisStatus().running, false);
    assert.equal(service.analysisStatus().queued, 0);
    assert.equal(fs.existsSync(path.join(directory, "analysis-queue.json")), false, "a finished queue is removed");
    assert.ok(events.some(event => event.topic === "analysis-progress" && event.data.positionDone > 0));

    // Simulate a queue interrupted by an app restart: the ids are still on disk, one review is missing.
    fs.rmSync(path.join(directory, "analysis", "aaaa-1001.json"));
    fs.writeFileSync(path.join(directory, "analysis-queue.json"), JSON.stringify({ format: 1, ids: ["bbbb-1002", "aaaa-1001"] }));
    const restarted = new ChessService(new JsonStore(directory), () => {}, controller.signal, new ChessComClient(fakeFetcher(log)));
    assert.deepEqual(restarted.queuedIds(), ["aaaa-1001"], "already-reviewed games are dropped from the queue");
    assert.equal(restarted.analysisStatus().queued, 1);
    restarted.resumeAnalysis();
    while (restarted.analysisStatus().running && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(restarted.summaries().every(summary => summary.analysed), true);
    assert.throws(() => restarted.resumeAnalysis(), /Nothing queued/);

    // "Re-analyse all" drops the cached reviews first, so an interrupted run resumes over the right games.
    restarted.reanalyseAll();
    assert.deepEqual(restarted.queuedIds().sort(), ["aaaa-1001", "bbbb-1002"]);
    while (restarted.analysisStatus().running && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(restarted.summaries().every(summary => summary.analysed), true);
    assert.equal(restarted.analysisStatus().queued, 0);
    restarted.dispose();

    const analysed = service.summaries();
    assert.equal(analysed.every(summary => summary.analysed), true);
    const report = service.weaknesses();
    assert.equal(report.analysedGames, 2);
    const total = report.categories.reduce((sum, category) => sum + category.blunders + category.mistakes, 0);
    assert.ok(total > 0, "the losing game has clear blunders");
    const example = report.categories.flatMap(category => category.examples)[0]!;
    assert.ok(example.fen && example.playedSan && example.bestSan);
    assert.equal(report.openings.length >= 1, true);

    // Changing thresholds reclassifies cached reviews without re-running the engine.
    service.saveSettings({ inaccuracy: 40, mistake: 60, blunder: 90 });
    const relaxed = service.weaknesses();
    const relaxedTotal = relaxed.categories.reduce((sum, category) => sum + category.blunders, 0);
    assert.ok(relaxedTotal <= total);
  } finally {
    controller.abort();
    service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("weakness cards do not repeat each other's boards, and accuracy is recomputed from cached plies", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-weak-"));
  const controller = new AbortController();
  try {
    const store = new JsonStore(directory);
    const stored = { id: "g-1", url: "u", endTime: 1, timeClass: "rapid", rated: true, colour: "w" as const, myRating: 1500, opponent: "Rival", oppRating: 1500, result: "loss" as const, termination: "resigned", opening: "Test", pgn: "1. e4" };
    store.write({ format: 1, username: "learner", month: "2020-01", fetchedAt: 1, complete: true, games: [stored] }, "games", "learner", "2020-01.json");
    // Twelve White middlegame blunders: the six worst happen from winning positions (converting), the rest from level ones.
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const plies = Array.from({ length: 24 }, (_, index) => {
      const white = index % 2 === 0;
      const loss = white ? 60 - index : 0;
      const winning = white && index < 12;
      return {
        ply: index, moveNumber: Math.floor(index / 2) + 1, colour: white ? "w" : "b", fenBefore: fen, moveSan: "Nf3", moveUci: "g1f3", bestSan: "d4", bestUci: "d2d4",
        evalBefore: { cp: winning ? 500 : 0 }, evalAfter: { cp: winning ? 500 - loss * 10 : -loss * 10 }, winPctBefore: winning ? 85 : 50, winPctLoss: loss,
        classification: white ? "blunder" : "best", phase: "middlegame",
      };
    });
    store.write({ format: 1, engine: "test", movetimeMs: 1, thresholdsKey: "10/20/30", plies, accuracy: { w: 95, b: 100 }, gameId: "g-1", username: "learner" }, "analysis", "g-1.json");
    const service = new ChessService(store, () => {}, controller.signal);
    service.saveSettings({ chesscomUsername: "Learner" });

    const report = service.weaknesses();
    const byId = Object.fromEntries(report.categories.map(category => [category.id, category]));
    assert.equal(byId.converting!.blunders, 6);
    assert.equal(byId.middlegame!.blunders, 12, "counts still include converting errors");
    const key = (example: { gameId: string; ply: number }) => `${example.gameId}:${example.ply}`;
    const convertingKeys = new Set(byId.converting!.examples.map(key));
    assert.equal(convertingKeys.size, 6);
    assert.ok(byId.middlegame!.examples.every(example => !convertingKeys.has(key(example))), "middlegame shows different boards than converting");
    assert.equal(byId.middlegame!.examples.length, 6);
    assert.ok(byId.middlegame!.examples[0]!.winPctLoss >= byId.middlegame!.examples[5]!.winPctLoss, "still worst first");

    // A stale queue entry for a reviewed game is ignored; cancelling clears the queue file.
    fs.writeFileSync(path.join(directory, "analysis-queue.json"), JSON.stringify({ format: 1, ids: ["g-1", "g-2"] }));
    assert.deepEqual(service.queuedIds(), ["g-2"]);
    assert.equal(service.analysisStatus().queued, 1);
    assert.equal(service.summaries()[0]!.plies, 24, "ply count comes from the cached review");
    service.cancelAnalysis();
    assert.equal(service.analysisStatus().queued, 0);

    const cached = service.readReview("g-1")!;
    assert.notEqual(cached.accuracy.w, 95, "accuracy is re-derived with the current formula");
    assert.ok(cached.accuracy.w! < 40, `twelve blunders out of twelve moves is a low accuracy (${cached.accuracy.w})`);
    assert.equal(cached.accuracy.b, 100);
    service.dispose();
  } finally {
    controller.abort();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("store refuses files from a newer plugin format and unsafe paths", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-store-"));
  try {
    const store = new JsonStore(directory);
    fs.writeFileSync(path.join(directory, "settings.json"), JSON.stringify({ format: 99 }));
    assert.throws(() => store.read("settings.json"), /newer/);
    assert.throws(() => store.write({ format: 1 }, "settings.json"), /newer/);
    assert.throws(() => store.resolve(".."), /Unsafe/);
    assert.throws(() => store.resolve("a/b"), /Unsafe/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
