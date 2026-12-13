import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { LichessClient, monthRange, monthsSince, normaliseLichessGame } from "../src/backend/lichess.ts";
import { ChessComClient, type Fetcher } from "../src/backend/chesscom.ts";
import { ChessService } from "../src/backend/service.ts";
import { JsonStore } from "../src/backend/store.ts";

// Recorded in the shape of https://lichess.org/api/games/user/{username} with pgnInJson=true&opening=true (synthetic data).
const NDJSON = fs.readFileSync(new URL("./fixtures/lichess-games.ndjson", import.meta.url), "utf8");

const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8")) as { version: string };

function fakeFetcher(log: string[], status = 200, headers: Record<string, string>[] = []): Fetcher {
  return async (url, init) => {
    log.push(url);
    headers.push(init.headers);
    if (url.includes("lichess.org/api/user/")) return { ok: status === 200, status, text: async () => (status === 200 ? JSON.stringify({ id: "learner", createdAt: Date.UTC(2015, 2, 9) }) : "") };
    if (url.includes("lichess.org")) return { ok: status === 200, status, text: async () => (status === 200 ? NDJSON : "") };
    return { ok: false, status: 404, text: async () => "" };
  };
}

test("normalises Lichess NDJSON games from the player's point of view", () => {
  const games = NDJSON.trim().split("\n").map(line => normaliseLichessGame(JSON.parse(line), "Learner"));
  assert.equal(games.filter(Boolean).length, 3, "chess960 and aborted games are skipped");
  const [win, loss, draw] = games as NonNullable<(typeof games)[number]>[];
  assert.equal(win!.id, "lichess-abcd1234");
  assert.equal(win!.url, "https://lichess.org/abcd1234");
  assert.deepEqual([win!.colour, win!.result, win!.termination, win!.timeClass, win!.rated], ["w", "win", "checkmated", "blitz", true]);
  assert.equal(win!.opponent, "Rival");
  assert.equal(win!.myRating, 1512);
  assert.equal(win!.oppRating, 1490);
  assert.equal(win!.opening, "King's Pawn Game: Wayward Queen Attack");
  assert.equal(win!.endTime, 1760000300000);
  assert.equal(win!.source, "lichess");
  assert.match(win!.pgn, /4\. Qxf7#/);
  assert.deepEqual([loss!.colour, loss!.result, loss!.termination, loss!.url], ["b", "loss", "resigned", "https://lichess.org/efgh5678/black"], "usernames compare case-insensitively");
  assert.deepEqual([draw!.result, draw!.timeClass, draw!.opponent, draw!.rated], ["draw", "daily", "Stockfish level 3", false]);
  assert.equal(normaliseLichessGame(JSON.parse(NDJSON.split("\n")[0]!), "someone-else"), null, "games the learner did not play are ignored");
});

test("requests identify the plugin, its version and repository, as chess.com asks", async () => {
  const headers: Record<string, string>[] = [];
  await new LichessClient(fakeFetcher([], 200, headers)).month("Learner", "2025-10");
  assert.equal(headers[0]!["User-Agent"], `LearnHarness-ChessCoach/${manifest.version} (+https://github.com/Yosef-Adel/learnharness-chess-coach)`);
  assert.equal(headers[0]!.Accept, "application/x-ndjson");
});

test("month ranges and month walks are UTC calendar months", () => {
  assert.deepEqual(monthRange("2025-10"), { since: Date.UTC(2025, 9, 1), until: Date.UTC(2025, 10, 1) });
  assert.deepEqual(monthsSince("2025-10", new Date(Date.UTC(2026, 0, 15))), ["2025-10", "2025-11", "2025-12", "2026-01"]);
  assert.throws(() => monthRange("2025/10"));
});

test("client asks for a month window as NDJSON and maps HTTP errors to readable messages", async () => {
  const log: string[] = [];
  const games = await new LichessClient(fakeFetcher(log)).month("Learner", "2025-10");
  assert.equal(games.length, 3);
  const url = new URL(log[0]!);
  assert.equal(url.pathname, "/api/games/user/Learner");
  assert.equal(url.searchParams.get("since"), String(Date.UTC(2025, 9, 1)));
  assert.equal(url.searchParams.get("until"), String(Date.UTC(2025, 10, 1)));
  assert.equal(url.searchParams.get("pgnInJson"), "true");
  await assert.rejects(new LichessClient(fakeFetcher([], 404)).month("nobody", "2025-10"), /Lichess user not found/);
  await assert.rejects(new LichessClient(fakeFetcher([], 500)).month("Learner", "2025-10"), /HTTP 500/);
});

test("client reads the account's creation month, or null when Lichess does not give one", async () => {
  const log: string[] = [];
  const headers: Record<string, string>[] = [];
  assert.equal(await new LichessClient(fakeFetcher(log, 200, headers)).createdMonth("Learner"), "2015-03");
  assert.equal(new URL(log[0]!).pathname, "/api/user/Learner");
  assert.equal(headers[0]!.Accept, "application/json");
  const closed: Fetcher = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ id: "learner", disabled: true }) });
  assert.equal(await new LichessClient(closed).createdMonth("Learner"), null, "closed accounts carry no creation date");
  await assert.rejects(new LichessClient(fakeFetcher([], 404)).createdMonth("nobody"), /Lichess user not found/);
});

test("service imports Lichess games next to chess.com ones and caches past months", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-lichess-"));
  const controller = new AbortController();
  const log: string[] = [];
  const fetcher = fakeFetcher(log);
  const service = new ChessService(new JsonStore(directory), () => {}, controller.signal, new ChessComClient(fetcher), new LichessClient(fetcher));
  try {
    await assert.rejects(service.importGames(), /chess.com or Lichess username/);
    // Two months: the previous and the current one, so the test stays valid at any run date.
    const previousMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    service.saveSettings({ lichessUsername: "Learner", importSince: previousMonth });
    const first = await service.importGames();
    assert.equal(log.filter(url => url.includes("/api/games/user/")).length, 2, "one request per month, no chess.com requests without a chess.com username");
    assert.ok(log.every(url => url.includes("lichess.org")));
    assert.equal(first.total, 3, "the same three games come back for both months and are de-duplicated by id");
    assert.ok(fs.existsSync(path.join(directory, "lichess", "learner")), "Lichess months are stored under lichess/<user>/");
    await service.importGames();
    assert.equal(log.filter(url => url.includes("/api/games/user/")).length, 3, "only the current month is refetched");
    const summaries = service.summaries();
    assert.equal(summaries[0]!.id, "lichess-abcd1234");
    assert.equal(summaries[0]!.plies, 7);
    assert.equal(summaries[0]!.source, "lichess");
    assert.equal(service.weaknesses().username, "Learner");
  } finally {
    controller.abort();
    service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
