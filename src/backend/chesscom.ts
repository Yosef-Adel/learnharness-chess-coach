/** chess.com Published-Data API: public, read-only, no authentication. */
import type { StoredGame } from "../shared/contract.ts";
import { userAgent } from "../shared/about.ts";

const API = "https://api.chess.com/pub/player";
const MAX_BYTES = 20 * 1024 * 1024;

const DRAW_RESULTS = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);

export type Fetcher = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export class ChessComClient {
  constructor(private readonly fetcher: Fetcher = (url, init) => fetch(url, init)) {}

  async archives(username: string, signal?: AbortSignal): Promise<string[]> {
    const data = await this.getJson(`${API}/${encodeURIComponent(username.toLowerCase())}/games/archives`, signal) as { archives?: unknown };
    if (!Array.isArray(data.archives)) return [];
    return data.archives.filter((url): url is string => typeof url === "string" && /\/games\/\d{4}\/\d{2}$/.test(url));
  }

  async month(username: string, monthKey: string, signal?: AbortSignal): Promise<StoredGame[]> {
    const [year, month] = monthKey.split("-");
    const data = await this.getJson(`${API}/${encodeURIComponent(username.toLowerCase())}/games/${year}/${month}`, signal) as { games?: unknown };
    if (!Array.isArray(data.games)) return [];
    const games: StoredGame[] = [];
    for (const raw of data.games) {
      const game = normaliseGame(raw, username);
      if (game) games.push(game);
    }
    return games;
  }

  private async getJson(url: string, signal?: AbortSignal, attempt = 0): Promise<unknown> {
    const response = await this.fetcher(url, { headers: { "User-Agent": userAgent(), Accept: "application/json" }, signal });
    if (response.status === 429 && attempt < 3) {
      await delay(1500 * (attempt + 1), signal);
      return this.getJson(url, signal, attempt + 1);
    }
    if (response.status === 404) throw new Error("chess.com user not found. Check the username in Chess Coach settings.");
    if (!response.ok) throw new Error(`chess.com returned HTTP ${response.status}.`);
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error("chess.com response was unexpectedly large.");
    return JSON.parse(text) as unknown;
  }
}

export function monthKeyFromArchive(url: string): string {
  const match = /\/games\/(\d{4})\/(\d{2})$/.exec(url);
  if (!match) throw new Error(`Unexpected archive URL ${url}`);
  return `${match[1]}-${match[2]}`;
}

/** Map one chess.com game object to our stored shape. Returns null for variants, daily-less data or malformed entries. */
export function normaliseGame(raw: unknown, username: string): StoredGame | null {
  if (raw === null || typeof raw !== "object") return null;
  const game = raw as Record<string, unknown>;
  if (game.rules !== undefined && game.rules !== "chess") return null;
  const white = game.white as Record<string, unknown> | undefined;
  const black = game.black as Record<string, unknown> | undefined;
  const pgn = typeof game.pgn === "string" ? game.pgn : "";
  const url = typeof game.url === "string" ? game.url : "";
  if (!white || !black || !pgn || !url) return null;
  const me = username.toLowerCase();
  const whiteName = String(white.username ?? "");
  const blackName = String(black.username ?? "");
  let colour: "w" | "b";
  if (whiteName.toLowerCase() === me) colour = "w";
  else if (blackName.toLowerCase() === me) colour = "b";
  else return null;
  const mine = colour === "w" ? white : black;
  const theirs = colour === "w" ? black : white;
  const myResult = String(mine.result ?? "");
  const result: StoredGame["result"] = myResult === "win" ? "win" : DRAW_RESULTS.has(myResult) ? "draw" : "loss";
  const termination = result === "win" ? String(theirs.result ?? "") : myResult;
  const idSource = typeof game.uuid === "string" && game.uuid ? game.uuid : url.split("/").filter(Boolean).pop() ?? "";
  const id = idSource.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  if (!id) return null;
  return {
    id,
    url,
    endTime: typeof game.end_time === "number" ? game.end_time * 1000 : 0,
    timeClass: typeof game.time_class === "string" ? game.time_class : "unknown",
    rated: game.rated === true,
    colour,
    myRating: typeof mine.rating === "number" ? mine.rating : null,
    opponent: colour === "w" ? blackName : whiteName,
    oppRating: typeof theirs.rating === "number" ? theirs.rating : null,
    result,
    termination,
    opening: openingName(game, pgn),
    pgn,
    source: "chesscom",
  };
}

export function openingName(game: Record<string, unknown>, pgn: string): string {
  const url = typeof game.eco === "string" ? game.eco : /\[ECOUrl "([^"]+)"\]/.exec(pgn)?.[1] ?? "";
  const slug = url.split("/openings/")[1];
  if (slug) {
    const name = decodeURIComponent(slug)
      .replace(/-\d+\..*$/, "")
      .replace(/-/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (name) return name;
  }
  return /\[ECO "([^"]+)"\]/.exec(pgn)?.[1] ?? "Unknown opening";
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason ?? new Error("Aborted")); }, { once: true });
  });
}
