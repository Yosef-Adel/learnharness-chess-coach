/** The "Chess" view: import chess.com and Lichess games, analyse them, see recurring weaknesses, turn them into lessons. */
import type { PluginFrontendContext, PluginNotification } from "learnharness-plugin-api";
import { numberLine } from "../shared/chess-core.ts";
import type {
  AnalysisProgress, ChessSettings, EngineStatus, GameSummary, ImportPreview, ImportProgress, ReviewPly, StoredGame, WeaknessCategory, WeaknessExample, WeaknessReport,
} from "../shared/contract.ts";
import { mountBoard, uciArrow } from "./board.ts";
import { CLASSIFICATION_COLOUR, Disposer, el, formatDate } from "./dom.ts";
import { mountViewer } from "./viewer.ts";

interface Status {
  engine: EngineStatus;
  settings: ChessSettings;
  analysis: AnalysisProgress;
  import: ImportProgress | null;
  /** Oldest → newest months with games on disk, from the backend status payload. */
  libraryRange: { from: string; to: string } | null;
}

export function mountGamesView(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): () => void {
  const document = container.ownerDocument;
  const disposer = new Disposer(signal);
  const root = el(document, "div", { className: "lhcc-root lhcc-view" });
  container.append(root);
  disposer.add(() => root.remove());

  let status: Status | null = null;
  let games: GameSummary[] = [];
  let report: WeaknessReport | null = null;
  let timeClass = "";
  let tab: "insights" | "games" = "insights";
  let batch: 20 | 50 | "all" = 20;
  let visibleGames = GAMES_PAGE;
  let busyImport = false;
  let notice = "";
  let loadTicket = 0;
  let currentSections = new Disposer(signal);

  let toolbarNode: HTMLElement | null = null;
  let toolbarCleanup = new Disposer(signal);
  /** Buttons belong to whichever section is being built (the toolbar has its own lifetime). */
  let owner: () => Disposer = () => currentSections;
  const button = (host: HTMLElement, label: string, onClick: () => void | Promise<void>, options: { variant?: "default" | "outline" | "ghost" | "secondary"; disabled?: boolean; size?: "sm" | "default" } = {}) => {
    const handle = ctx.ui.mountButton(host, { label, onClick, ...(options.variant ? { variant: options.variant } : {}), ...(options.disabled !== undefined ? { disabled: options.disabled } : {}), size: options.size ?? "sm" }, { signal });
    owner().add(handle);
    return handle;
  };

  /** Rebuild only the toolbar (progress updates arrive several times a second). */
  const refreshToolbar = () => {
    if (!toolbarNode || !status || !hasAccount(status.settings)) { render(); return; }
    toolbarCleanup.dispose();
    toolbarCleanup = new Disposer(signal);
    const fresh = buildToolbar();
    toolbarNode.replaceWith(fresh);
    toolbarNode = fresh;
  };
  const buildToolbar = () => {
    const previous = owner;
    owner = () => toolbarCleanup;
    try { return toolbar(); } finally { owner = previous; }
  };

  const load = async () => {
    const ticket = ++loadTicket;
    try {
      const [nextStatus, nextGames, nextReport] = await Promise.all([
        ctx.call<Status>("status"),
        ctx.call<GameSummary[]>("games.list"),
        ctx.call<WeaknessReport>("weaknesses", { timeClass }),
      ]);
      if (ticket !== loadTicket || disposer.disposed) return;
      status = nextStatus; games = nextGames; report = nextReport;
      render();
    } catch (error) {
      if (ticket !== loadTicket || disposer.disposed) return;
      notice = error instanceof Error ? error.message : "Could not load Chess Coach.";
      render();
    }
  };

  const render = () => {
    toolbarCleanup.dispose();
    toolbarCleanup = new Disposer(signal);
    toolbarNode = null;
    currentSections.dispose();
    currentSections = new Disposer(signal);
    disposer.add(currentSections);
    root.replaceChildren();
    root.append(header());
    if (notice) root.append(el(document, "div", { className: "lhcc-notice", text: notice }));
    if (!status) { root.append(el(document, "div", { className: "lhcc-placeholder", text: "Loading…" })); return; }
    if (!status.engine.available) root.append(engineWarning(status.engine));
    if (!hasAccount(status.settings)) { root.append(onboarding()); return; }
    toolbarNode = buildToolbar();
    root.append(toolbarNode);
    root.append(tabs());
    root.append(tab === "insights" ? insights() : gamesTable());
  };

  /* ---------------- pieces */

  // LearnHarness already shows the view's title and a settings gear in its own top bar.
  const header = () => el(document, "p", { className: "lhcc-header lhcc-muted", text: "Learn from your own games: Stockfish finds the mistakes, LearnHarness teaches the ideas behind them." });

  const engineWarning = (engine: EngineStatus) => el(document, "div", { className: "lhcc-notice lhcc-notice--warn" },
    el(document, "strong", { text: "Stockfish isn't set up. " }),
    document.createTextNode(engine.error ?? ""),
    el(document, "div", { className: "lhcc-muted", text: "Install it with: brew install stockfish — then reopen this view." }));

  const onboarding = () => {
    const card = el(document, "div", { className: "lhcc-card lhcc-onboarding" });
    card.append(el(document, "h3", { text: "Connect your online games" }));
    card.append(el(document, "p", { text: "Enter your chess.com and/or Lichess username. Your public games are fetched from each site's public API; nothing is sent anywhere else." }));
    const row = el(document, "div", { className: "lhcc-row" });
    const input = el(document, "input", { className: "lhcc-input", attrs: { type: "text", placeholder: "chess.com username", "aria-label": "chess.com username", autocomplete: "off", spellcheck: "false" } });
    const lichess = el(document, "input", { className: "lhcc-input", attrs: { type: "text", placeholder: "Lichess username", "aria-label": "Lichess username", autocomplete: "off", spellcheck: "false" } });
    row.append(input, lichess);
    const host = el(document, "span");
    row.append(host);
    card.append(row);
    const error = el(document, "div", { className: "lhcc-error" });
    card.append(error);
    const save = async () => {
      error.textContent = "";
      if (!input.value.trim() && !lichess.value.trim()) { error.textContent = "Enter at least one username."; return; }
      try {
        await ctx.call("settings.save", { patch: { chesscomUsername: input.value.trim(), lichessUsername: lichess.value.trim() } });
        await load();
        const since = await askImportSince();
        if (since === null) return;
        if (since !== status?.settings.importSince) {
          await ctx.call("settings.save", { patch: { importSince: since } });
          await load();
        }
        await runImport();
      } catch (cause) { error.textContent = cause instanceof Error ? cause.message : "Could not save."; }
    };
    for (const field of [input, lichess]) field.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); void save(); } });
    button(host, "Import games", save, { variant: "default" });
    return card;
  };

  const toolbar = () => {
    const node = el(document, "div", { className: "lhcc-toolbar" });
    const who = el(document, "div", { className: "lhcc-who" });
    who.append(el(document, "span", { className: "lhcc-strong", text: accountLabel(status!.settings) }));
    const analysed = games.filter(game => game.analysed).length;
    const covers = status!.libraryRange ? ` · covers ${formatMonth(status!.libraryRange.from)} – ${formatMonth(status!.libraryRange.to)}` : "";
    who.append(el(document, "span", { className: "lhcc-muted", text: ` · ${games.length} games · ${analysed} analysed${covers}` }));
    node.append(who);

    const filter = el(document, "select", { className: "lhcc-select", attrs: { "aria-label": "Time control" } });
    for (const [value, label] of [["", "All time controls"], ["bullet", "Bullet"], ["blitz", "Blitz"], ["rapid", "Rapid"], ["classical", "Classical"], ["daily", "Daily"]] as const) {
      const option = el(document, "option", { text: label, attrs: { value } });
      if (value === timeClass) option.selected = true;
      filter.append(option);
    }
    filter.addEventListener("change", () => { timeClass = filter.value; visibleGames = GAMES_PAGE; void load(); });
    node.append(filter);

    const actions = el(document, "div", { className: "lhcc-actions" });
    const progress = status!.analysis;
    const importing = busyImport || (status!.import && (status!.import.stage === "archives" || status!.import.stage === "month"));
    if (importing) {
      actions.append(el(document, "span", { className: "lhcc-muted", text: importText(status!.import) }));
      button(actions, "Cancel import", () => ctx.call("games.import-cancel"), { variant: "ghost" });
    } else {
      button(actions, "Import games", () => runImport(), { variant: "outline" });
    }
    if (progress.running) {
      const bar = el(document, "div", { className: "lhcc-progress" });
      const fill = el(document, "div", { className: "lhcc-progress__fill" });
      const done = progress.gameIndex + (progress.positionTotal ? progress.positionDone / progress.positionTotal : 0);
      fill.style.width = `${Math.round((done / Math.max(1, progress.gameTotal)) * 100)}%`;
      bar.append(fill);
      actions.append(el(document, "span", { className: "lhcc-muted", text: `Analysing ${progress.gameIndex + 1}/${progress.gameTotal}` }), bar);
      button(actions, "Stop", () => ctx.call("games.analyse-cancel"), { variant: "ghost" });
    } else {
      const queued = status!.analysis.queued ?? 0;
      if (queued > 0) button(actions, `Resume ${queued} queued`, () => resumeAnalysis(), { variant: "default", disabled: !status!.engine.available });
      const unanalysed = filtered().filter(game => !game.analysed);
      const pending = batch === "all" ? unanalysed : unanalysed.slice(0, batch);
      if (unanalysed.length > 20) {
        const size = el(document, "select", { className: "lhcc-select", attrs: { "aria-label": "How many games to analyse" } });
        for (const [value, label] of [["20", "20 games"], ["50", "50 games"], ["all", `All ${unanalysed.length}`]] as const) {
          if (value === "50" && unanalysed.length <= 50) continue;
          const option = el(document, "option", { text: label, attrs: { value } });
          if (String(batch) === value) option.selected = true;
          size.append(option);
        }
        size.addEventListener("change", () => { batch = size.value === "all" ? "all" : size.value === "50" ? 50 : 20; refreshToolbar(); });
        actions.append(size);
      }
      const eta = pending.length ? ` · ~${formatDuration(estimateMs(pending, status!.settings.reviewMovetimeMs))}` : "";
      button(actions, pending.length ? `Analyse ${pending.length} new${eta}` : queued ? "Analyse more" : "All analysed", () => startAnalysis(pending.map(game => game.id)), { variant: queued ? "outline" : "default", disabled: pending.length === 0 || !status!.engine.available });
    }
    node.append(actions);
    if (progress.message && !progress.running) node.append(el(document, "div", { className: "lhcc-muted lhcc-toolbar__msg", text: progress.message }));
    return node;
  };

  const tabs = () => {
    const node = el(document, "div", { className: "lhcc-tabs", attrs: { role: "tablist" } });
    for (const [id, label] of [["insights", "Weaknesses"], ["games", "Games"]] as const) {
      const tabButton = el(document, "button", { className: `lhcc-tab${tab === id ? " is-active" : ""}`, text: label, attrs: { type: "button", role: "tab", "aria-selected": String(tab === id) } });
      tabButton.addEventListener("click", () => { tab = id; render(); });
      node.append(tabButton);
    }
    return node;
  };

  const filtered = () => games.filter(game => !timeClass || game.timeClass === timeClass);

  const insights = () => {
    const node = el(document, "div", { className: "lhcc-insights" });
    if (!report || report.analysedGames === 0) {
      node.append(el(document, "div", { className: "lhcc-empty" },
        el(document, "h3", { text: "No analysed games yet" }),
        el(document, "p", { className: "lhcc-muted", text: "Press “Analyse” above. Stockfish reviews every move locally on your Mac — about 20–40 seconds per game at the default speed." })));
      return node;
    }
    const stats = el(document, "div", { className: "lhcc-stats" });
    const worst = [...report.categories].filter(category => category.id !== "converting").sort((left, right) => right.perGame - left.perGame)[0];
    const converting = report.categories.find(category => category.id === "converting");
    stats.append(
      stat(`${report.analysedGames}`, "games analysed"),
      stat(report.averageAccuracy !== null ? `${report.averageAccuracy}` : "–", "average accuracy"),
      stat(worst ? worst.title : "–", "weakest phase"),
      stat(converting ? `${converting.blunders + converting.mistakes}` : "0", "winning positions thrown away"),
    );
    node.append(stats);

    const grid = el(document, "div", { className: "lhcc-cats" });
    for (const category of [...report.categories].sort((left, right) => (right.blunders * 2 + right.mistakes) - (left.blunders * 2 + left.mistakes))) {
      grid.append(categoryCard(category));
    }
    node.append(grid);

    if (report.byTimeClass.length > 1) {
      const table = el(document, "table", { className: "lhcc-table" });
      table.append(el(document, "thead", {}, el(document, "tr", {}, ...["Time control", "Games", "Blunders / game", "Accuracy"].map(text => el(document, "th", { text })))));
      const body = el(document, "tbody");
      for (const row of report.byTimeClass) body.append(el(document, "tr", {}, ...[row.timeClass, `${row.games}`, `${row.blundersPerGame}`, row.accuracy !== null ? `${row.accuracy}` : "–"].map(text => el(document, "td", { text }))));
      table.append(body);
      node.append(el(document, "h3", { className: "lhcc-h3", text: "By time control" }), table);
    }
    if (report.openings.length) {
      const table = el(document, "table", { className: "lhcc-table" });
      table.append(el(document, "thead", {}, el(document, "tr", {}, ...["Opening", "Games", "Won", "Drawn", "Lost"].map(text => el(document, "th", { text })))));
      const body = el(document, "tbody");
      for (const row of report.openings) body.append(el(document, "tr", {}, ...[row.name, `${row.games}`, `${row.wins}`, `${row.draws}`, `${row.losses}`].map(text => el(document, "td", { text }))));
      table.append(body);
      node.append(el(document, "h3", { className: "lhcc-h3", text: "Openings" }), table);
    }
    return node;
  };

  const stat = (value: string, label: string) => el(document, "div", { className: "lhcc-stat" },
    el(document, "div", { className: "lhcc-stat__value", text: value }),
    el(document, "div", { className: "lhcc-stat__label", text: label }));

  const categoryCard = (category: WeaknessCategory) => {
    const card = el(document, "section", { className: "lhcc-card lhcc-cat" });
    const head = el(document, "div", { className: "lhcc-cat__head" });
    head.append(el(document, "h3", { text: category.title }));
    const serious = category.blunders + category.mistakes;
    head.append(el(document, "span", { className: "lhcc-muted", text: category.id === "converting" ? `${serious} time${serious === 1 ? "" : "s"}` : `${category.perGame} serious error${category.perGame === 1 ? "" : "s"} per game` }));
    card.append(head);
    const counts = el(document, "div", { className: "lhcc-counts" });
    const plural: Record<string, [string, string]> = { blunder: ["blunder", "blunders"], mistake: ["mistake", "mistakes"], inaccuracy: ["inaccuracy", "inaccuracies"] };
    for (const [kind, value] of [["blunder", category.blunders], ["mistake", category.mistakes], ["inaccuracy", category.inaccuracies]] as const) {
      if (value === 0 || (category.id === "converting" && kind === "inaccuracy")) continue;
      const chip = el(document, "span", { className: "lhcc-tag", text: `${value} ${plural[kind]![value === 1 ? 0 : 1]}` });
      chip.style.setProperty("--lhcc-tag", CLASSIFICATION_COLOUR[kind] ?? "currentColor");
      counts.append(chip);
    }
    if (counts.childElementCount) card.append(counts);
    if (category.examples.length) {
      const examples = el(document, "div", { className: "lhcc-examples" });
      for (const example of category.examples.slice(0, 3)) examples.append(exampleTile(example));
      card.append(examples);
      const actions = el(document, "div", { className: "lhcc-actions" });
      button(actions, "Copy lesson goal", () => copyGoal(lessonGoal(category)), { variant: "default" });
      button(actions, "Copy practice goal", () => copyGoal(practiceGoal(category)), { variant: "outline" });
      card.append(actions);
    } else {
      card.classList.add("lhcc-cat--clean");
      card.append(el(document, "p", { className: "lhcc-muted", text: category.moves === 0 && category.id !== "converting" ? "No moves in this phase yet." : "No serious errors here. Nice." }));
    }
    return card;
  };

  const exampleTile = (example: WeaknessExample) => {
    const tile = el(document, "figure", { className: "lhcc-example" });
    const arrows = [...uciArrow(example.playedUci, "red"), ...uciArrow(example.bestUci, "green")];
    const board = mountBoard(tile, { fen: example.fen, orientation: example.fen.split(" ")[1] === "b" ? "black" : "white", arrows, size: "small", label: `Move ${example.moveNumber}: played ${example.playedSan}, best ${example.bestSan ?? "?"}` });
    currentSections.add(board);
    const caption = el(document, "figcaption", { className: "lhcc-example__cap" });
    caption.append(el(document, "span", { className: "lhcc-bad", text: example.playedSan }), document.createTextNode(" → "), el(document, "span", { className: "lhcc-good", text: example.bestSan ?? "?" }));
    caption.append(el(document, "div", { className: "lhcc-muted", text: `${formatDate(example.date)} · −${example.winPctLoss}%` }));
    tile.append(caption);
    const practise = el(document, "div", { className: "lhcc-example__practise", attrs: { title: "Copy a practice goal for this position; paste it into a new session" } });
    button(practise, "Practise this position", () => void copyGoal(positionGoal(example)), { variant: "outline" });
    practise.addEventListener("click", event => event.stopPropagation());
    practise.addEventListener("keydown", event => event.stopPropagation());
    tile.append(practise);
    tile.addEventListener("click", () => void openReview(example.gameId, example.ply));
    tile.tabIndex = 0;
    tile.title = "Open this game";
    tile.addEventListener("keydown", event => { if (event.key === "Enter") void openReview(example.gameId, example.ply); });
    return tile;
  };

  const gamesTable = () => {
    const node = el(document, "div", { className: "lhcc-games" });
    const list = filtered();
    if (list.length === 0) { node.append(el(document, "p", { className: "lhcc-muted", text: "No games yet. Press “Refresh games”." })); return node; }
    const bothSites = Boolean(status?.settings.chesscomUsername && status.settings.lichessUsername);
    const table = el(document, "table", { className: "lhcc-table lhcc-table--games" });
    table.append(el(document, "thead", {}, el(document, "tr", {}, ...["Date", "", "Opponent", "Result", "Opening", "Type", "Accuracy", ""].map(text => el(document, "th", { text })))));
    const body = el(document, "tbody");
    for (const game of list.slice(0, visibleGames)) {
      const row = el(document, "tr");
      const result = el(document, "span", { className: `lhcc-result lhcc-result--${game.result}`, text: game.result === "win" ? "Won" : game.result === "loss" ? "Lost" : "Draw" });
      const piece = el(document, "span", { className: `lhcc-piece lhcc-piece--${game.colour}`, attrs: { title: game.colour === "w" ? "You played White" : "You played Black" } });
      row.append(
        el(document, "td", { text: formatDate(game.endTime) }),
        el(document, "td", {}, piece),
        el(document, "td", { text: `${game.opponent}${game.oppRating ? ` (${game.oppRating})` : ""}` }),
        el(document, "td", {}, result),
        el(document, "td", { className: "lhcc-ellipsis", text: game.opening, attrs: { title: game.opening } }),
        el(document, "td", { text: bothSites ? `${game.timeClass} · ${game.source === "lichess" ? "Lichess" : "chess.com"}` : game.timeClass }),
        el(document, "td", { text: game.analysed ? `${game.accuracy ?? "–"}${game.blunders ? ` · ${game.blunders}??` : ""}` : "–" }),
      );
      const actionCell = el(document, "td", { className: "lhcc-actions-cell" });
      if (game.analysed) button(actionCell, "Review", () => openReview(game.id), { variant: "ghost" });
      else button(actionCell, "Analyse", () => startAnalysis([game.id]), { variant: "ghost", disabled: !status!.engine.available || status!.analysis.running });
      row.append(actionCell);
      body.append(row);
    }
    table.append(body);
    node.append(table);
    if (list.length > visibleGames) {
      const more = el(document, "div", { className: "lhcc-more" });
      more.append(el(document, "span", { className: "lhcc-muted", text: `Showing ${visibleGames} of ${list.length} games` }));
      button(more, `Show ${Math.min(GAMES_PAGE, list.length - visibleGames)} more`, () => { visibleGames += GAMES_PAGE; render(); }, { variant: "outline" });
      node.append(more);
    }
    return node;
  };

  /* ---------------- actions */

  /** First-connect prompt: from when should games be imported? The last 3 months is the recommended default. */
  const askImportSince = (): Promise<string | null> => new Promise(resolve => {
    const box = el(document, "div", { className: "lhcc-root lhcc-confirm" });
    box.append(el(document, "h3", { className: "lhcc-title", text: "Import games from when?" }));
    box.append(el(document, "p", { className: "lhcc-muted", text: "Already-imported months are never downloaded again, and you can change the start month any time in Settings." }));
    const actions = el(document, "div", { className: "lhcc-actions" });
    box.append(actions);
    const dialog = ctx.ui.openDialog({ title: "Import games", content: box }, { signal });
    disposer.add(dialog);
    const finish = (value: string | null) => { dialog.dispose(); resolve(value); };
    disposer.add(ctx.ui.mountButton(actions, { label: "Last 3 months (recommended)", variant: "default", size: "sm", onClick: () => finish(monthKeyMonthsAgo(3)) }, { signal }));
    disposer.add(ctx.ui.mountButton(actions, { label: "Last 12 months", variant: "outline", size: "sm", onClick: () => finish(monthKeyMonthsAgo(12)) }, { signal }));
    disposer.add(ctx.ui.mountButton(actions, { label: "Full history", variant: "outline", size: "sm", onClick: () => finish("") }, { signal }));
    const row = el(document, "div", { className: "lhcc-row" });
    const custom = el(document, "input", { className: "lhcc-input", attrs: { type: "text", placeholder: "YYYY-MM, e.g. 2023-01", "aria-label": "Import since month", autocomplete: "off", spellcheck: "false" } });
    const hint = el(document, "span", { className: "lhcc-muted" });
    row.append(custom);
    disposer.add(ctx.ui.mountButton(row, {
      label: "From this month", variant: "outline", size: "sm",
      onClick: () => {
        const value = custom.value.trim();
        if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) finish(value);
        else hint.textContent = "Use YYYY-MM, e.g. 2023-01.";
      },
    }, { signal }));
    box.append(row, hint);
    disposer.add(ctx.ui.mountButton(actions, { label: "Cancel", variant: "ghost", size: "sm", onClick: () => finish(null) }, { signal }));
  });

  /** Preview (cheap), confirm how many months that means, then import newest → oldest. */
  const runImport = async () => {
    notice = "";
    let preview: ImportPreview;
    try { preview = await ctx.call<ImportPreview>("games.preview"); }
    catch (error) {
      notice = error instanceof Error ? error.message : "Could not check what to import.";
      render();
      return;
    }
    if (disposer.disposed) return;
    if (preview.fetch.length === 0) {
      notice = "Library is up to date — every month in range is already downloaded.";
      render();
      return;
    }
    const months = preview.fetch.length;
    const first = preview.fetch[months - 1]!.month;
    const last = preview.fetch[0]!.month;
    const span = months > 1 ? ` (${first} – ${last})` : ` (${last})`;
    const box = el(document, "div", { className: "lhcc-root lhcc-confirm" });
    box.append(el(document, "h3", { className: "lhcc-title", text: `Download ${months} month${months === 1 ? "" : "s"}${span}?` }));
    box.append(el(document, "p", { text: `Months are downloaded newest first${preview.cachedMonths ? `, and the ${preview.cachedMonths} month${preview.cachedMonths === 1 ? "" : "s"} already in your library are skipped` : ""}. You can cancel any time; months that finished downloading are kept, so a retry continues where this one stopped.` }));
    const actions = el(document, "div", { className: "lhcc-actions" });
    box.append(actions);
    const dialog = ctx.ui.openDialog({ title: "Import games", content: box }, { signal });
    disposer.add(dialog);
    const proceed = async () => {
      dialog.dispose();
      busyImport = true; render();
      try {
        const result = await ctx.call<{ imported: number; total: number }>("games.import", {});
        notice = `Imported ${result.imported} games. ${result.total} in your library.`;
      } catch (error) {
        notice = error instanceof Error ? error.message : "Import failed.";
      } finally {
        busyImport = false;
        await load();
      }
    };
    disposer.add(ctx.ui.mountButton(actions, { label: "Download", variant: "default", size: "sm", onClick: () => void proceed() }, { signal }));
    disposer.add(ctx.ui.mountButton(actions, { label: "Cancel", variant: "ghost", size: "sm", onClick: () => dialog.dispose() }, { signal }));
  };

  const startAnalysis = async (ids: string[]) => {
    if (!ids.length) return;
    try { await ctx.call("games.analyse", { ids }); }
    catch (error) { notice = error instanceof Error ? error.message : "Could not start analysis."; }
    await load();
  };

  const resumeAnalysis = async () => {
    try { await ctx.call("games.analyse-resume"); }
    catch (error) { notice = error instanceof Error ? error.message : "Could not resume analysis."; }
    await load();
  };

  const copyGoal = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notice = "Copied. Start a new Teaching or Practice session and paste it as your goal.";
      render();
    } catch {
      // Clipboard can be blocked; show the text so it can be copied by hand.
      const box = el(document, "div", { className: "lhcc-root lhcc-goal" });
      box.append(el(document, "h3", { text: "Your goal" }), el(document, "p", { className: "lhcc-muted", text: "Copy this and paste it into a new Teaching or Practice session." }));
      const area = el(document, "textarea", { className: "lhcc-input lhcc-goal__text", attrs: { readonly: "", rows: "12", "aria-label": "Goal text" } });
      area.value = text;
      box.append(area);
      disposer.add(ctx.ui.openDialog({ title: "Lesson goal", content: box }, { signal }));
      queueMicrotask(() => { area.focus(); area.select(); });
    }
  };

  const openReview = async (gameId: string, ply?: number) => {
    let data: { game: StoredGame; review: { plies: ReviewPly[]; accuracy: { w: number | null; b: number | null } } | null };
    try { data = await ctx.call("games.review", { id: gameId }); }
    catch (error) { notice = error instanceof Error ? error.message : "Could not open the game."; render(); return; }
    if (disposer.disposed) return;
    const content = el(document, "div", { className: "lhcc-root lhcc-review" });
    const game = data.game;
    content.append(el(document, "h2", { className: "lhcc-title", text: `${game.colour === "w" ? "You" : game.opponent} vs ${game.colour === "b" ? "You" : game.opponent}` }));
    content.append(el(document, "p", { className: "lhcc-muted", text: `${formatDate(game.endTime)} · ${game.timeClass} · ${game.opening} · ${game.result === "win" ? "You won" : game.result === "loss" ? "You lost" : "Draw"}${data.review ? ` · your accuracy ${data.review.accuracy[game.colour] ?? "–"}` : ""}` }));
    const surfaceSignal = AbortSignal.any([signal]);
    const viewerHost = el(document, "div");
    content.append(viewerHost);
    const link = el(document, "a", { className: "lhcc-linkbtn", text: game.source === "lichess" ? "Open on Lichess" : "Open on chess.com", attrs: { href: game.url, target: "_blank", rel: "noopener noreferrer" } });
    content.append(link);
    const surface = ctx.ui.openSurface({
      title: "Game review",
      content: (host: HTMLElement, mountSignal: AbortSignal) => {
        host.append(content);
        const viewer = mountViewer(viewerHost, { pgn: game.pgn, orientation: game.colour === "w" ? "white" : "black", ...(data.review ? { review: data.review.plies } : {}), ...(ply !== undefined ? { focus: ply } : {}), size: "large" }, AbortSignal.any([mountSignal, surfaceSignal]));
        return () => { viewer.dispose(); content.remove(); };
      },
      background: "opaque",
    }, { signal });
    disposer.add(surface);
  };

  /* ---------------- live updates */

  const onNotification = (event: PluginNotification) => {
    if (disposer.disposed) return;
    if (event.topic === "analysis-progress" && status) {
      status = { ...status, analysis: event.data as AnalysisProgress };
      if (!(event.data as AnalysisProgress).running) void load(); else refreshToolbar();
    } else if (event.topic === "import-progress" && status) {
      status = { ...status, import: event.data as ImportProgress };
      refreshToolbar();
    } else if (event.topic === "library-changed") {
      void load();
    }
  };
  disposer.add(ctx.onNotification(onNotification));
  disposer.add(ctx.onResync(() => { void load(); }));

  render();
  void load();
  return disposer.dispose;
}

const GAMES_PAGE = 50;

const hasAccount = (settings: ChessSettings) => Boolean(settings.chesscomUsername || settings.lichessUsername);
const accountLabel = (settings: ChessSettings) => [settings.chesscomUsername, settings.lichessUsername].filter(Boolean).join(" · ");

/** Rough wall-clock estimate: one search per position, plus a little per-position overhead. */
function estimateMs(games: { plies: number }[], reviewMovetimeMs: number): number {
  const positions = games.reduce((sum, game) => sum + (game.plies || 80) + 1, 0);
  return positions * (reviewMovetimeMs + 40);
}

function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.max(5, Math.round(ms / 5000) * 5)} s`;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function importText(progress: ImportProgress | null): string {
  if (!progress) return "Importing…";
  if (progress.stage === "archives") return "Listing months…";
  if (progress.stage === "month") {
    const counts = progress.gamesSoFar !== undefined ? ` · ${progress.gamesInMonth} games (${progress.gamesSoFar} so far)` : "";
    return `Importing ${progress.month ?? ""} (${progress.done + 1}/${progress.total})${counts}…`;
  }
  return "Importing…";
}

/** Month key `count` months before the current month, e.g. 3 → the "last 3 months" start. */
function monthKeyMonthsAgo(count: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count, 1)).toISOString().slice(0, 7);
}

/** "2024-03" → "Mar 2024" for the coverage line. */
function formatMonth(monthKey: string): string {
  const date = new Date(`${monthKey}-01T00:00:00Z`);
  return date.toLocaleDateString("en", { month: "short", year: "numeric", timeZone: "UTC" });
}

function exampleList(category: WeaknessCategory): string {
  return category.examples.slice(0, 4).map(example =>
    `- Move ${example.moveNumber} (${formatDate(example.date)}): I played ${example.playedSan}, Stockfish preferred ${example.bestSan ?? "?"}. FEN: ${example.fen}`).join("\n");
}

function lessonGoal(category: WeaknessCategory): string {
  const focus = category.id === "converting"
    ? "I keep throwing away winning positions"
    : `I make too many mistakes in the ${category.title.toLowerCase()}`;
  return `${focus} (${category.blunders} blunders and ${category.mistakes} mistakes in my recently analysed online games). Here are positions from my own games where it happened:\n${exampleList(category)}\n\nFirst test what I understand about why these moves were wrong, then teach me the ideas and a practical thinking method I can use at the board. Use the chess tools and positions from my games (chess_my_weaknesses).`;
}

function practiceGoal(category: WeaknessCategory): string {
  return `Give me practice problems on my ${category.id === "converting" ? "conversion of winning positions" : `${category.title.toLowerCase()} mistakes`}, using positions from my own games first (chess_my_weaknesses), then similar positions. Use chess_position_problem so I play the moves on the board against Stockfish's defence.\nPositions from my games:\n${exampleList(category)}`;
}

/** A practice goal for a single position (plugins cannot create sessions or prefill input in API v1, so this is copied). */
function positionGoal(example: WeaknessExample): string {
  const side = example.fen.split(" ")[1] === "b" ? "Black" : "White";
  return `Give me a practice problem from this position in my own game (${formatDate(example.date)}, move ${example.moveNumber}, ${side} to move). I played ${example.playedSan}, which was a ${example.classification}; Stockfish preferred ${example.bestSan ?? "?"}.
FEN: ${example.fen}

Use chess_position_problem with this FEN so I play the moves on the board against Stockfish's defence. Start from this exact position and ask for a short line (2–3 moves). Afterwards explain the idea briefly, then give me one or two similar positions to practise the same theme.`;
}

export const _test = { lessonGoal, practiceGoal, positionGoal, numberLine, estimateMs, formatDuration };
