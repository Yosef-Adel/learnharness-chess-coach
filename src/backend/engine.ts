/**
 * One long-lived Stockfish process spoken to over UCI, with a strict serial queue.
 * UCI is a single conversation, so only one search runs at a time.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { InfoCollector, parseBestMove, type UciInfo } from "./uci.ts";

export interface SearchOptions {
  movetimeMs?: number;
  depth?: number;
  multipv?: number;
}

export interface SearchResult {
  bestMove: string | null;
  lines: UciInfo[];
}

export const MAX_MOVETIME_MS = 10_000;
export const MAX_DEPTH = 30;
const HANDSHAKE_TIMEOUT_MS = 10_000;

/** Candidate locations, in order, after an explicit user setting. */
export const DEFAULT_ENGINE_PATHS = [
  "/opt/homebrew/bin/stockfish",
  "/usr/local/bin/stockfish",
  "/usr/bin/stockfish",
  "/usr/games/stockfish",
];

/** Find an executable Stockfish. Never runs it; only checks the file. */
export function detectEngine(configured: string | undefined): string | null {
  const candidates: string[] = [];
  if (configured && configured.trim()) candidates.push(configured.trim());
  candidates.push(...DEFAULT_ENGINE_PATHS);
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (directory) candidates.push(path.join(directory, process.platform === "win32" ? "stockfish.exe" : "stockfish"));
  }
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function isExecutableFile(file: string): boolean {
  try {
    if (!path.isAbsolute(file)) return false;
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

interface Job {
  run: () => Promise<void>;
}

export class EngineUnavailableError extends Error {}

export class StockfishEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private listeners = new Set<(line: string) => void>();
  private queue: Job[] = [];
  private running = false;
  private disposed = false;
  private currentMultipv = 1;
  private starting: Promise<void> | null = null;
  private version = "";

  constructor(private readonly executable: string) {}

  get name(): string {
    return this.version || "Stockfish";
  }

  /** Queue a search. Rejects with the signal's reason when aborted. */
  search(fen: string, options: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    return new Promise<SearchResult>((resolve, reject) => {
      if (this.disposed) { reject(new EngineUnavailableError("The engine has been shut down.")); return; }
      if (signal?.aborted) { reject(signal.reason ?? new Error("Aborted")); return; }
      const job: Job = {
        run: async () => {
          if (signal?.aborted) { reject(signal.reason ?? new Error("Aborted")); return; }
          try { resolve(await this.runSearch(fen, options, signal)); }
          catch (error) { reject(error); }
        },
      };
      this.queue.push(job);
      signal?.addEventListener("abort", () => {
        const index = this.queue.indexOf(job);
        if (index >= 0) { this.queue.splice(index, 1); reject(signal.reason ?? new Error("Aborted")); }
      }, { once: true });
      void this.pump();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue.length = 0;
    const child = this.child;
    this.child = null;
    if (child) {
      try { child.stdin.write("quit\n"); } catch { /* already gone */ }
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 500);
      timer.unref?.();
      child.once("exit", () => clearTimeout(timer));
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0 && !this.disposed) {
        const job = this.queue.shift()!;
        await job.run();
      }
    } finally {
      this.running = false;
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.child && this.child.exitCode === null) return;
    if (this.starting) return this.starting;
    this.starting = this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async start(): Promise<void> {
    if (this.disposed) throw new EngineUnavailableError("The engine has been shut down.");
    if (!isExecutableFile(this.executable)) throw new EngineUnavailableError(`Stockfish not found or not executable at ${this.executable}.`);
    const child = spawn(this.executable, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    this.buffer = "";
    this.currentMultipv = 1;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onData(chunk));
    child.stderr.on("data", () => { /* Stockfish writes nothing useful to stderr */ });
    child.on("error", () => { if (this.child === child) this.child = null; });
    child.on("exit", () => { if (this.child === child) this.child = null; });
    child.stdin.on("error", () => { /* broken pipe on crash; handled by exit */ });

    const idLine = await this.request("uci", line => line === "uciok", HANDSHAKE_TIMEOUT_MS, line => {
      const match = /^id name (.+)$/.exec(line);
      if (match) this.version = match[1]!.trim();
    });
    void idLine;
    const threads = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
    this.send(`setoption name Threads value ${threads}`);
    this.send("setoption name Hash value 128");
    await this.request("isready", line => line === "readyok", HANDSHAKE_TIMEOUT_MS);
  }

  private async runSearch(fen: string, options: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    await this.ensureStarted();
    const multipv = Math.max(1, Math.min(5, Math.round(options.multipv ?? 1)));
    if (multipv !== this.currentMultipv) {
      this.send(`setoption name MultiPV value ${multipv}`);
      this.currentMultipv = multipv;
    }
    this.send("ucinewgame");
    await this.request("isready", line => line === "readyok", HANDSHAKE_TIMEOUT_MS);
    this.send(`position fen ${fen}`);

    let go: string;
    let budget: number;
    if (options.depth !== undefined) {
      const depth = Math.max(1, Math.min(MAX_DEPTH, Math.round(options.depth)));
      go = `go depth ${depth}`;
      budget = MAX_MOVETIME_MS * 3;
    } else {
      const movetime = Math.max(50, Math.min(MAX_MOVETIME_MS, Math.round(options.movetimeMs ?? 1000)));
      go = `go movetime ${movetime}`;
      budget = movetime + 5_000;
    }

    const collector = new InfoCollector();
    const onAbort = () => { try { this.send("stop"); } catch { /* process already gone */ } };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const bestLine = await this.request(go, line => line.startsWith("bestmove"), budget, line => collector.accept(line));
      if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
      const parsed = parseBestMove(bestLine);
      return { bestMove: parsed?.bestMove ?? null, lines: collector.result() };
    } catch (error) {
      if (!signal?.aborted) this.restart();
      throw error;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Kill a stuck/crashed process; the next search starts a fresh one. */
  private restart(): void {
    const child = this.child;
    this.child = null;
    if (child) { try { child.kill("SIGKILL"); } catch { /* ignore */ } }
  }

  private send(command: string): void {
    if (!this.child) throw new EngineUnavailableError("The engine is not running.");
    this.child.stdin.write(`${command}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "").trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) for (const listener of [...this.listeners]) listener(line);
      newline = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > 1_000_000) this.buffer = "";
  }

  /** Send a command and wait for the line that ends it. */
  private request(command: string, done: (line: string) => boolean, timeoutMs: number, onLine?: (line: string) => void): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = this.child;
      if (!child) { reject(new EngineUnavailableError("The engine is not running.")); return; }
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        child.off("exit", onExit);
        child.off("error", onError);
      };
      const listener = (line: string) => {
        onLine?.(line);
        if (done(line)) { cleanup(); resolve(line); }
      };
      const onExit = () => { cleanup(); reject(new EngineUnavailableError("Stockfish exited unexpectedly.")); };
      const onError = (error: Error) => { cleanup(); reject(new EngineUnavailableError(`Could not run Stockfish: ${error.message}`)); };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`Stockfish did not answer "${command.split(" ")[0]}" in time.`)); }, timeoutMs);
      this.listeners.add(listener);
      child.once("exit", onExit);
      child.once("error", onError);
      try { this.send(command); }
      catch (error) { cleanup(); reject(error); }
    });
  }
}
