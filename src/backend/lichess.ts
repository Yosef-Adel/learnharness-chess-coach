/**
 * Lichess games export: public, read-only, no authentication.
 * https://lichess.org/api#tag/Games/operation/apiGamesUser — NDJSON, one game per line.
 * Anonymous requests are throttled (about 20 games/s); a 429 means "wait a full minute".
 */
import type { StoredGame } from "../shared/contract.ts";
import { userAgent } from "../shared/about.ts";
import type { Fetcher } from "./chesscom.ts";

const API = "https://lichess.org/api/games/user";
const USER_API = "https://lichess.org/api/user";
const MAX_BYTES = 50 * 1024 * 1024;
const RETRY_AFTER_MS = 60_000;

const DRAW_STATUSES = new Set(["draw", "stalemate"]);
const SKIPPED_STATUSES = new Set(["aborted", "noStart", "unknownFinish"]);

export class LichessClient {
  constructor(private readonly fetcher: Fetcher = (url, init) => fetch(url, init)) {}

  /** Games the user finished in the given month (UTC), newest first as Lichess returns them. */
  async month(username: string, monthKey: string, signal?: AbortSignal): Promise<StoredGame[]> {
    const { since, until } = monthRange(monthKey);
    const query = new URLSearchParams({ since: String(since), until: String(until), pgnInJson: "true", opening: "true", moves: "true", clocks: "false", evals: "false", tags: "true" });
    const text = await this.getText(`${API}/${encodeURIComponent(username)}?${query}`, "application/x-ndjson", signal);
    const games: StoredGame[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let raw: unknown;
      try { raw = JSON.parse(line); } catch { continue; }
      const game = normaliseLichessGame(raw, username);
      if (game) games.push(game);
    }
    return games;
  }

  /** The month ("YYYY-MM", UTC) the account was created, or null when Lichess does not say (closed accounts). */
  async createdMonth(username: string, signal?: AbortSignal): Promise<string | null> {
    const text = await this.getText(`${USER_API}/${encodeURIComponent(username)}`, "application/json", signal);
    try {
      const createdAt = (JSON.parse(text) as { createdAt?: unknown }).createdAt;
      return typeof createdAt === "number" && createdAt > 0 ? new Date(createdAt).toISOString().slice(0, 7) : null;
    } catch { return null; }
  }

  private async getText(url: string, accept: string, signal?: AbortSignal, attempt = 0): Promise<string> {
    const response = await this.fetcher(url, { headers: { "User-Agent": userAgent(), Accept: accept }, signal });
    if (response.status === 429 && attempt < 1) {
      await delay(RETRY_AFTER_MS, signal);
      return this.getText(url, accept, signal, attempt + 1);
    }
    if (response.status === 404) throw new Error("Lichess user not found. Check the username in Chess Coach settings.");
    if (response.status === 429) throw new Error("Lichess is rate-limiting downloads. Wait a minute and try again.");
    if (!response.ok) throw new Error(`Lichess returned HTTP ${response.status}.`);
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error("Lichess response was unexpectedly large.");
    return text;
  }
}

/** Millisecond bounds of a "YYYY-MM" month in UTC: since is inclusive, until exclusive. */
export function monthRange(monthKey: string): { since: number; until: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) throw new Error(`Unexpected month key ${monthKey}`);
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  return { since: Date.UTC(year, month, 1), until: Date.UTC(year, month + 1, 1) };
}

/** Lichess went public in 2010; a walk with no start month and no known account age begins there. */
export const LICHESS_EARLIEST = "2010-01";

/**
 * Month keys from `since` ("" = LICHESS_EARLIEST) up to and including the current month, oldest first.
 * A `since` after the current month yields no months.
 */
export function monthsSince(since: string, now = new Date()): string[] {
  const start = /^\d{4}-\d{2}$/.test(since) && since < LICHESS_EARLIEST ? LICHESS_EARLIEST : since || LICHESS_EARLIEST;
  const match = /^(\d{4})-(\d{2})$/.exec(start);
  if (!match) throw new Error(`Unexpected month key ${start}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const keys: string[] = [];
  for (let cursor = new Date(Date.UTC(year, month - 1, 1)); cursor <= now; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
    keys.push(cursor.toISOString().slice(0, 7));
    if (keys.length > 2400) break; // defensive: never loop forever on a malformed range
  }
  return keys;
}

/** Map one Lichess NDJSON game to our stored shape. Returns null for variants, aborted games or malformed entries. */
export function normaliseLichessGame(raw: unknown, username: string): StoredGame | null {
  if (raw === null || typeof raw !== "object") return null;
  const game = raw as Record<string, unknown>;
  if (typeof game.id !== "string" || !/^[A-Za-z0-9]{8}$/.test(game.id)) return null;
  if (game.variant !== undefined && game.variant !== "standard") return null;
  const status = String(game.status ?? "");
  if (SKIPPED_STATUSES.has(status)) return null;
  const players = game.players as Record<string, Record<string, unknown>> | undefined;
  const white = players?.white;
  const black = players?.black;
  const pgn = typeof game.pgn === "string" ? game.pgn : "";
  if (!white || !black || !pgn) return null;
  const me = username.toLowerCase();
  const whiteName = playerName(white);
  const blackName = playerName(black);
  let colour: "w" | "b";
  if (whiteName.toLowerCase() === me) colour = "w";
  else if (blackName.toLowerCase() === me) colour = "b";
  else return null;
  const mine = colour === "w" ? white : black;
  const theirs = colour === "w" ? black : white;
  const winner = game.winner === "white" ? "w" : game.winner === "black" ? "b" : null;
  const result: StoredGame["result"] = winner === colour ? "win" : winner === null || DRAW_STATUSES.has(status) ? "draw" : "loss";
  const opening = game.opening as Record<string, unknown> | undefined;
  return {
    id: `lichess-${game.id}`,
    url: `https://lichess.org/${game.id}${colour === "b" ? "/black" : ""}`,
    endTime: typeof game.lastMoveAt === "number" ? game.lastMoveAt : typeof game.createdAt === "number" ? game.createdAt : 0,
    timeClass: timeClassOf(String(game.speed ?? "")),
    rated: game.rated === true,
    colour,
    myRating: typeof mine.rating === "number" ? mine.rating : null,
    opponent: colour === "w" ? blackName : whiteName,
    oppRating: typeof theirs.rating === "number" ? theirs.rating : null,
    result,
    termination: terminationOf(status),
    opening: typeof opening?.name === "string" && opening.name ? opening.name : /\[Opening "([^"]+)"\]/.exec(pgn)?.[1] ?? /\[ECO "([^"]+)"\]/.exec(pgn)?.[1] ?? "Unknown opening",
    pgn,
    source: "lichess",
  };
}

function playerName(player: Record<string, unknown>): string {
  const user = player.user as Record<string, unknown> | undefined;
  if (user && typeof user.name === "string") return user.name;
  if (player.aiLevel !== undefined) return `Stockfish level ${String(player.aiLevel)}`;
  return typeof player.name === "string" ? player.name : "Anonymous";
}

/** Lichess speeds mapped onto the chess.com-style names the rest of the plugin filters on. */
function timeClassOf(speed: string): string {
  switch (speed) {
    case "ultraBullet": case "bullet": return "bullet";
    case "blitz": return "blitz";
    case "rapid": return "rapid";
    case "classical": return "classical";
    case "correspondence": return "daily";
    default: return speed || "unknown";
  }
}

/** Use chess.com's vocabulary so one word means one thing across both sources. */
function terminationOf(status: string): string {
  switch (status) {
    case "mate": return "checkmated";
    case "resign": return "resigned";
    case "outoftime": case "timeout": return "timeout";
    case "draw": return "agreed";
    case "stalemate": return "stalemate";
    case "cheat": return "cheat";
    default: return status || "unknown";
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason ?? new Error("Aborted")); }, { once: true });
  });
}
