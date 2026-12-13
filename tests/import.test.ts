/** Start-date import: importSince setting, preview (months to fetch, no game data), newest→oldest fetch order, live counts. No network. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ChessComClient, type Fetcher } from "../src/backend/chesscom.ts";
import { LichessClient, monthsSince } from "../src/backend/lichess.ts";
import { ChessService } from "../src/backend/service.ts";
import { JsonStore } from "../src/backend/store.ts";
import { DEFAULT_SETTINGS, mergeSettings, type ImportProgress } from "../src/shared/contract.ts";

const PGN_LOSS = `[Event "Live Chess"]\n[White "Rival"]\n[Black "Learner"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nf6 4. Qxf7# 1-0`;

function game(id: string, endTime: number) {
  return {
    url: `https://www.chess.com/game/live/${id}`, uuid: `g-${id}`, pgn: PGN_LOSS, end_time: endTime,
    time_class: "rapid", rated: true, rules: "chess",
    white: { username: "Rival", rating: 1500, result: "win" },
    black: { username: "Learner", rating: 1500, result: "checkmated" },
  };
}

/** A one-shot gate: holds archives calls open until released, then lets them through. */
function gatedGate(): { release: () => void; wait: () => Promise<void> } {
  let open = false;
  const queue: (() => void)[] = [];
  return {
    release: () => { open = true; queue.splice(0).forEach(wait => wait()); },
    wait: () => (open ? Promise.resolve() : new Promise<void>(resolve => queue.push(resolve))),
  };
}

/** Archives list Jan+Feb 2020, one game per month. `gate` can hold the archives call open (to test the running-import guard). */
function fakeFetcher(log: string[], gate?: { wait: () => Promise<void> }): Fetcher {
  return async (url, init) => {
    log.push(url);
    void init;
    let body: unknown;
    if (url.endsWith("/games/archives")) {
      if (gate) await gate.wait();
      body = { archives: ["https://api.chess.com/pub/player/learner/games/2020/01", "https://api.chess.com/pub/player/learner/games/2020/02"] };
    } else if (url.endsWith("/2020/01")) body = { games: [game("a1", 1_577_836_800)] };
    else if (url.endsWith("/2020/02")) body = { games: [game("b2", 1_580_512_000)] };
    else return { ok: false, status: 404, text: async () => "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
}

const currentMonthKey = () => new Date().toISOString().slice(0, 7);
const nextMonthKey = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString().slice(0, 7);

test("importSince setting: empty means full history; YYYY-MM must be a real month, not in the future", () => {
  assert.equal(DEFAULT_SETTINGS.importSince, "");
  assert.equal(mergeSettings(DEFAULT_SETTINGS, { importSince: "" }).ok, true);
  assert.equal(mergeSettings(DEFAULT_SETTINGS, { importSince: "2024-03" }).ok, true);
  assert.equal(mergeSettings(DEFAULT_SETTINGS, { importSince: currentMonthKey() }).ok, true, "the current month itself is fine");
  const trimmed = mergeSettings(DEFAULT_SETTINGS, { importSince: " 2024-03 " });
  assert.ok(trimmed.ok && trimmed.value.importSince === "2024-03", "trimmed");
  for (const bad of ["2024-13", "2024-00", "2024-3", "24-03", "2024/03", "garbage", nextMonthKey()]) {
    assert.equal(mergeSettings(DEFAULT_SETTINGS, { importSince: bad }).ok, false, bad);
  }
  assert.equal(mergeSettings(DEFAULT_SETTINGS, { importSince: 42 }).ok, false, "must be a string");
});

test("monthsSince walks calendar months from the start date (or Lichess's launch) to now", () => {
  const end = new Date(Date.UTC(2025, 11, 5)); // 2025-12-05
  assert.deepEqual(monthsSince("2025-10", end), ["2025-10", "2025-11", "2025-12"]);
  assert.deepEqual(monthsSince("2025-12", end), ["2025-12"]);
  const all = monthsSince("", end);
  assert.equal(all[0], "2010-01", "empty start means Lichess's launch month");
  assert.equal(all[all.length - 1], "2025-12");
});

test("preview lists months to fetch without downloading games, newest first; import then runs newest → oldest with live counts", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-import-"));
  const controller = new AbortController();
  const log: string[] = [];
  const progress: ImportProgress[] = [];
  const service = new ChessService(new JsonStore(directory), (topic, data) => {
    if (topic === "import-progress") progress.push(data as ImportProgress);
  }, controller.signal, new ChessComClient(fakeFetcher(log)), new LichessClient(fakeFetcher(log)));
  try {
    await assert.rejects(service.previewImport(), /username/i, "preview needs an account too");
    service.saveSettings({ chesscomUsername: "Learner" });

    const before = await service.previewImport();
    assert.deepEqual(before.fetch.map(job => `${job.site} ${job.month}`), ["chess.com 2020-02", "chess.com 2020-01"], "newest first, nothing fetched yet");
    assert.equal(before.cachedMonths, 0);
    assert.equal(before.range, null, "no month files on disk yet");
    assert.equal(log.length, 1, "preview only called the archive list");

    const result = await service.importGames();
    assert.equal(result.imported, 2);
    assert.equal(result.total, 2);
    const monthUrls = log.filter(url => !url.endsWith("/games/archives"));
    assert.deepEqual(monthUrls, [
      "https://api.chess.com/pub/player/learner/games/2020/02",
      "https://api.chess.com/pub/player/learner/games/2020/01",
    ], "months are downloaded newest → oldest");
    const monthReports = progress.filter(entry => entry.stage === "month" && entry.gamesSoFar !== undefined);
    assert.deepEqual(monthReports.map(entry => entry.month), ["chess.com 2020-02", "chess.com 2020-01"]);
    assert.equal(monthReports[0]!.gamesInMonth, 1);
    assert.equal(monthReports[0]!.gamesSoFar, 1);
    assert.equal(monthReports[1]!.gamesSoFar, 2, "running total grows as months land");

    const after = await service.previewImport();
    assert.deepEqual(after.fetch, [], "past months are cached forever");
    assert.equal(after.cachedMonths, 2);
    assert.deepEqual(after.range, { from: "2020-01", to: "2020-02" }, "library range comes from the month files");
    assert.equal(service.libraryRange()!.from, "2020-01");
  } finally {
    controller.abort();
    service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("importSince limits which months are considered at all", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-since-"));
  const controller = new AbortController();
  const log: string[] = [];
  const service = new ChessService(new JsonStore(directory), () => {}, controller.signal, new ChessComClient(fakeFetcher(log)));
  try {
    service.saveSettings({ chesscomUsername: "Learner", importSince: "2020-02" });
    const preview = await service.previewImport();
    assert.deepEqual(preview.fetch.map(job => job.month), ["2020-02"], "months before the start date are never listed");
    await service.importGames();
    assert.equal(log.length, 3, "preview and import each call the archive list; only the one month in range is downloaded");
    assert.equal(log.filter(url => url.endsWith("/2020/02")).length, 1, "only the month in range is downloaded");
    assert.equal(service.allGames().length, 1);
  } finally {
    controller.abort();
    service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("preview refuses while an import is running; cancelling keeps the months that landed", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-busy-"));
  const controller = new AbortController();
  const log: string[] = [];
  const gate = gatedGate();
  const service = new ChessService(new JsonStore(directory), () => {}, controller.signal, new ChessComClient(fakeFetcher(log, gate)));
  try {
    service.saveSettings({ chesscomUsername: "Learner" });
    const importing = service.importGames();
    assert.equal(log.length, 1, "the archives call was made and is now gated on its response");
    await assert.rejects(service.previewImport(), /already running/i);
    service.cancelImport();
    gate.release();
    await assert.rejects(importing, /cancelled/i);

    // A cancelled import still wrote nothing for the gated month; a fresh import refetches it.
    const preview = await service.previewImport();
    assert.equal(preview.fetch.length, 2);
  } finally {
    controller.abort();
    service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
