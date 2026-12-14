/**
 * The plugin's backend state: settings, the engine, the game library, and long-running jobs.
 * One instance per backend activation.
 */
import { checkMove, analyse, reviewPgn, thresholdsKey, type Analysis, type GameReview, type MoveCheck } from "./analysis.ts";
import { ChessComClient, monthKeyFromArchive } from "./chesscom.ts";
import { LichessClient, monthsSince } from "./lichess.ts";
import { detectEngine, EngineUnavailableError, isExecutableFile, StockfishEngine } from "./engine.ts";
import { JsonStore } from "./store.ts";
import { countPlies, gameAccuracy, type Thresholds } from "../shared/chess-core.ts";
import {
  DEFAULT_SETTINGS, mergeSettings, monthsAgoKey, type AnalysisProgress, type ChessSettings, type EngineStatus, type GameSummary,
  type ImportPreview, type ImportProgress, type StoredGame, type WeaknessCategory, type WeaknessExample, type WeaknessReport,
} from "../shared/contract.ts";

interface MonthFile { format: 1; username: string; month: string; fetchedAt: number; complete: boolean; games: StoredGame[] }
interface AnalysisFile extends GameReview { gameId: string; username: string }
/** Games waiting to be analysed; kept on disk so a queue survives an app restart. */
interface QueueFile { format: 1; ids: string[] }
const QUEUE_FILE = "analysis-queue.json";

export type Notify = (topic: string, data: unknown) => void;

export class ChessService {
  private settings: ChessSettings = { ...DEFAULT_SETTINGS };
  private engine: StockfishEngine | null = null;
  private enginePath: string | null = null;
  private importController: AbortController | null = null;
  private analysisController: AbortController | null = null;
  private progress: AnalysisProgress = { running: false, gameIndex: 0, gameTotal: 0, positionDone: 0, positionTotal: 0, queued: 0 };
  private importProgress: ImportProgress | null = null;
  /** Lichess account creation months by username; asked once per session. */
  private readonly lichessCreated = new Map<string, string | null>();

  constructor(
    private readonly store: JsonStore,
    private readonly notify: Notify,
    private readonly lifetime: AbortSignal,
    private readonly client = new ChessComClient(),
    private readonly lichess = new LichessClient(),
  ) {
    const saved = store.read<Partial<ChessSettings>>("settings.json");
    const merged = saved ? mergeSettings(DEFAULT_SETTINGS, { ...saved, format: undefined }) : null;
    if (merged?.ok) this.settings = merged.value;
    // Full history is only ever an explicit choice: new installs, and settings saved before the start month existed, begin with the last 3 months.
    if (typeof saved?.importSince !== "string") {
      this.settings.importSince = monthsAgoKey(3);
      // Written back for existing installs so their start month does not slide forward every month.
      if (merged?.ok) {
        try { store.write(this.settings, "settings.json"); } catch { /* still applies for this session */ }
      }
    }
  }

  dispose(): void {
    this.importController?.abort(new Error("Chess Coach was disabled."));
    this.analysisController?.abort(new Error("Chess Coach was disabled."));
    this.engine?.dispose();
    this.engine = null;
  }

  /* ---------------- settings & engine */

  getSettings(): ChessSettings {
    return { ...this.settings };
  }

  saveSettings(patch: unknown): ChessSettings {
    const merged = mergeSettings(this.settings, patch);
    if (!merged.ok) throw new Error(merged.problems.join(" "));
    const patchesPath = typeof patch === "object" && patch !== null && "stockfishPath" in patch;
    if (patchesPath && merged.value.stockfishPath && !isExecutableFile(merged.value.stockfishPath)) {
      throw new Error("No executable file at that Stockfish path. Use an absolute path, e.g. /opt/homebrew/bin/stockfish.");
    }
    const pathChanged = merged.value.stockfishPath !== this.settings.stockfishPath;
    this.store.write(merged.value, "settings.json");
    this.settings = merged.value;
    if (pathChanged) this.resetEngine();
    return this.getSettings();
  }

  thresholds(): Thresholds {
    return { inaccuracy: this.settings.inaccuracy, mistake: this.settings.mistake, blunder: this.settings.blunder };
  }

  engineStatus(): EngineStatus {
    const found = detectEngine(this.settings.stockfishPath || undefined);
    if (!found) {
      return {
        available: false,
        path: null,
        error: this.settings.stockfishPath
          ? `No executable Stockfish at ${this.settings.stockfishPath}.`
          : "Stockfish was not found. Install it with `brew install stockfish`, or set its path in Chess Coach settings.",
      };
    }
    return { available: true, path: found, ...(this.engine ? { name: this.engine.name } : {}) };
  }

  async testEngine(): Promise<EngineStatus> {
    const engine = this.getEngine();
    await analyse(engine, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", { movetimeMs: 200 }, this.lifetime);
    return { available: true, path: this.enginePath, name: engine.name };
  }

  getEngine(): StockfishEngine {
    if (this.lifetime.aborted) throw new EngineUnavailableError("Chess Coach is shutting down.");
    const found = detectEngine(this.settings.stockfishPath || undefined);
    if (!found) throw new EngineUnavailableError(this.engineStatus().error ?? "Stockfish is unavailable.");
    if (!this.engine || this.enginePath !== found) {
      this.engine?.dispose();
      this.engine = new StockfishEngine(found);
      this.enginePath = found;
    }
    return this.engine;
  }

  private resetEngine(): void {
    this.engine?.dispose();
    this.engine = null;
    this.enginePath = null;
  }

  async evaluate(fen: string, options: { movetimeMs?: number; multipv?: number }, signal?: AbortSignal): Promise<Analysis> {
    return analyse(this.getEngine(), fen, {
      movetimeMs: options.movetimeMs ?? this.settings.evalMovetimeMs,
      multipv: options.multipv ?? this.settings.multipv,
    }, signal);
  }

  async check(fen: string, move: string, options: { movetimeMs?: number } = {}, signal?: AbortSignal): Promise<MoveCheck> {
    return checkMove(this.getEngine(), fen, move, { movetimeMs: options.movetimeMs ?? this.settings.evalMovetimeMs }, this.thresholds(), signal);
  }

  /** Best reply for the practice board's automatic opponent. */
  async reply(fen: string, signal?: AbortSignal): Promise<{ uci: string | null; san: string | null }> {
    const result = await analyse(this.getEngine(), fen, { movetimeMs: Math.min(600, this.settings.evalMovetimeMs), multipv: 1 }, signal);
    return { uci: result.bestMoveUci, san: result.bestMoveSan };
  }

  /* ---------------- games library */

  /** Display name for reports: whichever accounts are configured. */
  private username(): string {
    const names = [this.settings.chesscomUsername, this.settings.lichessUsername].filter(Boolean);
    if (names.length === 0) throw new Error("Set your chess.com or Lichess username in Chess Coach settings first.");
    return names.join(" / ");
  }

  /** chess.com months live under games/<user>/, Lichess months under lichess/<user>/. */
  private libraryDirs(): string[][] {
    const dirs: string[][] = [];
    if (this.settings.chesscomUsername) dirs.push(["games", this.settings.chesscomUsername.toLowerCase()]);
    if (this.settings.lichessUsername) dirs.push(["lichess", this.settings.lichessUsername.toLowerCase()]);
    return dirs;
  }

  allGames(): StoredGame[] {
    const games = new Map<string, StoredGame>();
    for (const dir of this.libraryDirs()) {
      for (const file of this.store.list(...dir)) {
        if (!/^\d{4}-\d{2}\.json$/.test(file)) continue;
        const month = this.store.read<MonthFile>(...dir, file);
        for (const game of month?.games ?? []) games.set(game.id, game);
      }
    }
    return [...games.values()].sort((left, right) => right.endTime - left.endTime);
  }

  game(id: string): StoredGame | null {
    return this.allGames().find(game => game.id === id) ?? null;
  }

  summaries(): GameSummary[] {
    return this.allGames().map(game => {
      const { pgn, ...rest } = game;
      const review = this.readReview(game.id);
      const mine = review?.plies.filter(ply => ply.colour === game.colour) ?? [];
      return {
        ...rest,
        plies: review ? review.plies.length : countPlies(pgn),
        analysed: review !== null,
        accuracy: review ? review.accuracy[game.colour] : null,
        blunders: mine.filter(ply => ply.classification === "blunder").length,
        mistakes: mine.filter(ply => ply.classification === "mistake").length,
      };
    });
  }

  importStatus(): ImportProgress | null {
    return this.importProgress;
  }

  /** Oldest → newest months that have games on disk, or null when the library is empty. */
  libraryRange(): { from: string; to: string } | null {
    const months: { key: string; dir: string[] }[] = [];
    for (const dir of this.libraryDirs()) {
      for (const file of this.store.list(...dir)) {
        const match = /^(\d{4}-\d{2})\.json$/.exec(file);
        if (match) months.push({ key: match[1]!, dir });
      }
    }
    months.sort((left, right) => left.key.localeCompare(right.key));
    // Lichess months without games are cached as empty files; only the two ends are read to step over them.
    const hasGames = (month: { key: string; dir: string[] }) => (this.store.read<MonthFile>(...month.dir, `${month.key}.json`)?.games?.length ?? 0) > 0;
    const from = months.find(hasGames);
    return from ? { from: from.key, to: months.findLast(hasGames)!.key } : null;
  }

  /**
   * Every month the `importSince` setting covers, newest first across both sites.
   * Chess.com months come from its archive list; Lichess months are walked from the start date.
   */
  private async importJobs(signal: AbortSignal): Promise<{ site: string; dir: string[]; username: string; month: string; fetch: () => Promise<StoredGame[]> }[]> {
    const since = this.settings.importSince;
    const jobs: { site: string; dir: string[]; username: string; month: string; fetch: () => Promise<StoredGame[]> }[] = [];
    const chesscom = this.settings.chesscomUsername.toLowerCase();
    const lichess = this.settings.lichessUsername.toLowerCase();
    if (chesscom) {
      const archives = (await this.client.archives(chesscom, signal)).map(monthKeyFromArchive).filter(month => !since || month >= since);
      for (const month of archives) {
        jobs.push({ site: "chess.com", dir: ["games", chesscom], username: chesscom, month, fetch: () => this.client.month(chesscom, month, signal) });
      }
    }
    if (lichess) {
      // Lichess has no archive list, so the walk starts at the account's creation month rather than the site's launch.
      if (!this.lichessCreated.has(lichess)) this.lichessCreated.set(lichess, await this.lichess.createdMonth(lichess, signal));
      const created = this.lichessCreated.get(lichess) ?? "";
      for (const month of monthsSince(created > since ? created : since)) {
        jobs.push({ site: "Lichess", dir: ["lichess", lichess], username: lichess, month, fetch: () => this.lichess.month(lichess, month, signal) });
      }
    }
    // Newest → oldest: recent games land first, and a cancel keeps everything downloaded up to it.
    return jobs.sort((left, right) => right.month.localeCompare(left.month));
  }

  /** Which months a fetch job still needs: complete past months are skipped; the current month is always refreshed. */
  private monthNeedsFetching(job: { dir: string[]; month: string }, currentMonth: string): boolean {
    if (job.month === currentMonth) return true;
    const cached = this.store.read<MonthFile>(...job.dir, `${job.month}.json`);
    return !(cached?.complete);
  }

  /**
   * Cheap pre-check before importing: which months would be downloaded (newest first) and how many are cached.
   * For chess.com this costs one archive-list request; no game data is fetched.
   */
  async previewImport(): Promise<ImportPreview> {
    if (this.importController) throw new Error("An import is already running.");
    this.username();
    const currentMonth = new Date().toISOString().slice(0, 7);
    const jobs = await this.importJobs(this.lifetime);
    const fetch = jobs.filter(job => this.monthNeedsFetching(job, currentMonth));
    return {
      fetch: fetch.map(job => ({ site: job.site, month: job.month })),
      cachedMonths: jobs.length - fetch.length,
      range: this.libraryRange(),
    };
  }

  /**
   * Import every month the `importSince` setting covers, newest month first.
   * Past months are cached forever; the current month is always refreshed. Already-fetched months
   * are written as they land, so cancelling keeps everything downloaded so far.
   */
  async importGames(): Promise<{ imported: number; total: number }> {
    if (this.importController) throw new Error("An import is already running.");
    this.username();
    const controller = new AbortController();
    const onLifetime = () => controller.abort(this.lifetime.reason);
    this.lifetime.addEventListener("abort", onLifetime, { once: true });
    this.importController = controller;
    const report = (progress: ImportProgress) => { this.importProgress = progress; this.notify("import-progress", progress); };
    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      let imported = 0;
      // Each site contributes a list of (month, fetch) jobs, newest → oldest; cached complete months are skipped before any request.
      report({ stage: "archives", done: 0, total: 0 });
      const jobs = (await this.importJobs(controller.signal)).filter(job => this.monthNeedsFetching(job, currentMonth));
      for (let index = 0; index < jobs.length; index++) {
        const job = jobs[index]!;
        controller.signal.throwIfAborted();
        report({ stage: "month", month: `${job.site} ${job.month}`, done: index, total: jobs.length });
        const games = await job.fetch();
        controller.signal.throwIfAborted();
        this.store.write({ format: 1, username: job.username, month: job.month, fetchedAt: Date.now(), complete: job.month !== currentMonth, games } satisfies MonthFile, ...job.dir, `${job.month}.json`);
        imported += games.length;
        report({ stage: "month", month: `${job.site} ${job.month}`, done: index, total: jobs.length, gamesInMonth: games.length, gamesSoFar: imported });
      }
      const total = this.allGames().length;
      report({ stage: "done", done: jobs.length, total: jobs.length, message: `${total} games in your library.` });
      this.notify("library-changed", {});
      return { imported, total };
    } catch (error) {
      report({ stage: "error", done: 0, total: 0, message: errorMessage(error) });
      throw error;
    } finally {
      this.lifetime.removeEventListener("abort", onLifetime);
      this.importController = null;
    }
  }

  cancelImport(): void {
    this.importController?.abort(new Error("Import cancelled."));
  }

  /* ---------------- analysis */

  readReview(gameId: string): AnalysisFile | null {
    try {
      const review = this.store.read<AnalysisFile>("analysis", `${gameId}.json`);
      // Classifications and accuracy are always re-derived from the cached per-ply data, so changing
      // thresholds, or improving the accuracy formula, never requires re-analysing games.
      return review ? reclassify(review, this.thresholds()) : null;
    } catch { return null; }
  }

  analysisStatus(): AnalysisProgress {
    return { ...this.progress, queued: this.progress.running ? 0 : this.queuedIds().length };
  }

  /** Ids in the persisted queue that still have no review. */
  queuedIds(): string[] {
    let file: QueueFile | null = null;
    try { file = this.store.read<QueueFile>(QUEUE_FILE); } catch { return []; }
    const ids = Array.isArray(file?.ids) ? file.ids.filter((id): id is string => typeof id === "string") : [];
    return ids.filter(id => !this.hasReview(id));
  }

  private hasReview(gameId: string): boolean {
    try { return this.store.exists("analysis", `${gameId}.json`); } catch { return false; }
  }

  private writeQueue(ids: string[]): void {
    if (ids.length === 0) this.store.remove(QUEUE_FILE);
    else this.store.write({ format: 1, ids } satisfies QueueFile, QUEUE_FILE);
  }

  /** Start analysing games in the background. Returns immediately; progress arrives as notifications. */
  startAnalysis(ids: string[]): AnalysisProgress {
    if (this.analysisController) throw new Error("Analysis is already running.");
    const library = new Map(this.allGames().map(game => [game.id, game]));
    const games = [...new Set(ids)].map(id => library.get(id)).filter((game): game is StoredGame => game !== undefined);
    if (games.length === 0) throw new Error("No games to analyse.");
    this.getEngine();
    this.writeQueue(games.map(game => game.id));
    const controller = new AbortController();
    const onLifetime = () => controller.abort(this.lifetime.reason);
    this.lifetime.addEventListener("abort", onLifetime, { once: true });
    this.analysisController = controller;
    this.progress = { running: true, gameIndex: 0, gameTotal: games.length, positionDone: 0, positionTotal: 0, queued: 0 };
    this.notify("analysis-progress", this.progress);
    void this.runAnalysis(games, controller).finally(() => {
      this.lifetime.removeEventListener("abort", onLifetime);
      this.analysisController = null;
    });
    return this.analysisStatus();
  }

  /** Continue a queue left over from before a restart (or a crash). */
  resumeAnalysis(): AnalysisProgress {
    const ids = this.queuedIds();
    if (ids.length === 0) throw new Error("Nothing queued.");
    return this.startAnalysis(ids);
  }

  /** Drop every cached review and queue all games again (after changing the review thinking time, say). */
  reanalyseAll(): AnalysisProgress {
    if (this.analysisController) throw new Error("Analysis is already running.");
    const games = this.allGames();
    if (games.length === 0) throw new Error("No games to analyse.");
    this.getEngine();
    for (const game of games) this.store.remove("analysis", `${game.id}.json`);
    this.notify("library-changed", {});
    return this.startAnalysis(games.map(game => game.id));
  }

  /** Stop the running analysis and forget the rest of the queue. */
  cancelAnalysis(): void {
    this.analysisController?.abort(new Error("Analysis cancelled."));
    this.writeQueue([]);
  }

  private async runAnalysis(games: StoredGame[], controller: AbortController): Promise<void> {
    const username = this.username().toLowerCase();
    let lastNotify = 0;
    let message: string | undefined;
    try {
      for (let index = 0; index < games.length; index++) {
        const game = games[index]!;
        controller.signal.throwIfAborted();
        this.progress = { running: true, gameId: game.id, gameIndex: index, gameTotal: games.length, positionDone: 0, positionTotal: 0, queued: 0 };
        this.notify("analysis-progress", this.progress);
        try {
          const review = await reviewPgn(this.getEngine(), game.pgn, this.settings.reviewMovetimeMs, this.thresholds(), controller.signal, (done, total) => {
            this.progress = { ...this.progress, positionDone: done, positionTotal: total };
            const now = Date.now();
            if (now - lastNotify > 250 || done === total) { lastNotify = now; this.notify("analysis-progress", this.progress); }
          });
          controller.signal.throwIfAborted();
          this.store.write({ ...review, gameId: game.id, username } satisfies AnalysisFile, "analysis", `${game.id}.json`);
          this.notify("library-changed", { gameId: game.id });
        } catch (error) {
          if (controller.signal.aborted) throw error;
          message = `Skipped one game: ${errorMessage(error)}`;
        }
        this.writeQueue(games.slice(index + 1).map(entry => entry.id));
      }
      message ??= `Analysed ${games.length} game${games.length === 1 ? "" : "s"}.`;
    } catch (error) {
      message = errorMessage(error);
    } finally {
      // Interrupted by the app closing or the plugin being disabled: the queue file keeps the rest for "Resume".
      this.progress = { running: false, gameIndex: this.progress.gameIndex, gameTotal: this.progress.gameTotal, positionDone: 0, positionTotal: 0, queued: this.queuedIds().length, ...(message ? { message } : {}) };
      this.notify("analysis-progress", this.progress);
    }
  }

  /** Review one game for an agent tool, using the cache or a quick analysis. */
  async reviewForTool(input: { gameId?: string; pgn?: string }, signal?: AbortSignal): Promise<{ review: GameReview; game: StoredGame | null }> {
    if (input.gameId) {
      const game = this.game(input.gameId);
      if (!game) throw new Error(`No imported game with id ${input.gameId}. Use chess_my_games to list games.`);
      const cached = this.readReview(game.id);
      if (cached) return { review: cached, game };
      const review = await reviewPgn(this.getEngine(), game.pgn, Math.min(200, this.settings.reviewMovetimeMs), this.thresholds(), signal);
      this.store.write({ ...review, gameId: game.id, username: this.username().toLowerCase() } satisfies AnalysisFile, "analysis", `${game.id}.json`);
      this.notify("library-changed", { gameId: game.id });
      return { review, game };
    }
    if (input.pgn) {
      if (input.pgn.length > 100_000) throw new Error("PGN is too long.");
      return { review: await reviewPgn(this.getEngine(), input.pgn, 150, this.thresholds(), signal), game: null };
    }
    throw new Error("Provide gameId or pgn.");
  }

  /* ---------------- weaknesses */

  weaknesses(filter: { timeClass?: string; limit?: number } = {}): WeaknessReport {
    const username = [this.settings.chesscomUsername, this.settings.lichessUsername].filter(Boolean).join(" / ");
    let games = this.allGames();
    if (filter.timeClass) games = games.filter(game => game.timeClass === filter.timeClass);
    if (filter.limit) games = games.slice(0, filter.limit);
    const analysed = games.map(game => ({ game, review: this.readReview(game.id) })).filter((entry): entry is { game: StoredGame; review: AnalysisFile } => entry.review !== null);

    const categories: Record<WeaknessCategory["id"], WeaknessCategory> = {
      opening: emptyCategory("opening", "Opening"),
      middlegame: emptyCategory("middlegame", "Middlegame"),
      endgame: emptyCategory("endgame", "Endgame"),
      converting: emptyCategory("converting", "Throwing away winning positions"),
    };
    const examples: Record<WeaknessCategory["id"], WeaknessExample[]> = { opening: [], middlegame: [], endgame: [], converting: [] };
    const accuracies: number[] = [];

    for (const { game, review } of analysed) {
      const accuracy = review.accuracy[game.colour];
      if (accuracy !== null) accuracies.push(accuracy);
      for (const ply of review.plies) {
        if (ply.colour !== game.colour) continue;
        const targets: WeaknessCategory["id"][] = [ply.phase];
        const bad = ply.classification === "blunder" || ply.classification === "mistake";
        const converting = bad && ply.winPctBefore >= 70;
        if (converting) targets.push("converting");
        for (const id of targets) {
          const category = categories[id];
          if (id !== "converting") category.moves++;
          if (ply.classification === "blunder") category.blunders++;
          if (ply.classification === "mistake") category.mistakes++;
          if (ply.classification === "inaccuracy" && id !== "converting") category.inaccuracies++;
          if (bad) {
            examples[id].push({
              gameId: game.id, gameUrl: game.url, date: game.endTime, ply: ply.ply, moveNumber: ply.moveNumber, fen: ply.fenBefore,
              playedSan: ply.moveSan, playedUci: ply.moveUci, bestSan: ply.bestSan, bestUci: ply.bestUci,
              winPctBefore: ply.winPctBefore, winPctLoss: ply.winPctLoss, phase: ply.phase, classification: ply.classification,
            });
          }
        }
      }
    }
    // Converting errors belong to a phase too, so the phase cards would repeat the "converting" card's boards.
    // Phase cards therefore show their other mistakes first and fall back to converting ones only when short.
    const shown = new Set(examples.converting.sort(byLoss).slice(0, EXAMPLES_PER_CATEGORY).map(exampleKey));
    const result = Object.values(categories).map(category => {
      category.perGame = analysed.length ? round1((category.blunders + category.mistakes) / analysed.length) : 0;
      const pool = examples[category.id].sort(byLoss);
      category.examples = category.id === "converting"
        ? pool.slice(0, EXAMPLES_PER_CATEGORY)
        : [...pool.filter(example => !shown.has(exampleKey(example))), ...pool.filter(example => shown.has(exampleKey(example)))].slice(0, EXAMPLES_PER_CATEGORY);
      return category;
    });

    const byTime = new Map<string, { games: number; blunders: number; accuracy: number[] }>();
    for (const { game, review } of analysed) {
      const entry = byTime.get(game.timeClass) ?? { games: 0, blunders: 0, accuracy: [] };
      entry.games++;
      entry.blunders += review.plies.filter(ply => ply.colour === game.colour && ply.classification === "blunder").length;
      const accuracy = review.accuracy[game.colour];
      if (accuracy !== null) entry.accuracy.push(accuracy);
      byTime.set(game.timeClass, entry);
    }
    const openings = new Map<string, { name: string; games: number; wins: number; draws: number; losses: number }>();
    for (const game of games) {
      const key = `${game.colour}:${game.opening}`;
      const entry = openings.get(key) ?? { name: `${game.opening} (as ${game.colour === "w" ? "White" : "Black"})`, games: 0, wins: 0, draws: 0, losses: 0 };
      entry.games++;
      if (game.result === "win") entry.wins++; else if (game.result === "draw") entry.draws++; else entry.losses++;
      openings.set(key, entry);
    }
    return {
      username,
      games: games.length,
      analysedGames: analysed.length,
      averageAccuracy: accuracies.length ? round1(accuracies.reduce((sum, value) => sum + value, 0) / accuracies.length) : null,
      categories: result,
      byTimeClass: [...byTime.entries()].map(([timeClass, entry]) => ({
        timeClass,
        games: entry.games,
        blundersPerGame: round1(entry.blunders / entry.games),
        accuracy: entry.accuracy.length ? round1(entry.accuracy.reduce((sum, value) => sum + value, 0) / entry.accuracy.length) : null,
      })).sort((left, right) => right.games - left.games),
      openings: [...openings.values()].sort((left, right) => right.games - left.games).slice(0, 8),
    };
  }
}

/** Re-derive classifications (for the current thresholds) and accuracy from the cached per-ply evaluations. */
function reclassify(review: AnalysisFile, thresholds: Thresholds): AnalysisFile {
  const plies = review.plies.map(ply => {
    const isBest = ply.bestUci === ply.moveUci;
    let classification = ply.classification;
    if (!isBest) {
      const loss = ply.winPctLoss;
      classification = loss >= thresholds.blunder ? "blunder" : loss >= thresholds.mistake ? "mistake" : loss >= thresholds.inaccuracy ? "inaccuracy" : "good";
    }
    return { ...ply, classification };
  });
  return { ...review, plies, thresholdsKey: thresholdsKey(thresholds), accuracy: gameAccuracy(plies) };
}

function emptyCategory(id: WeaknessCategory["id"], title: string): WeaknessCategory {
  return { id, title, blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0, perGame: 0, examples: [] };
}

const EXAMPLES_PER_CATEGORY = 6;
const byLoss = (left: WeaknessExample, right: WeaknessExample) => right.winPctLoss - left.winPctLoss;
const exampleKey = (example: WeaknessExample) => `${example.gameId}:${example.ply}`;

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown error";
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
