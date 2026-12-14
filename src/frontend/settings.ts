/** The plugin's dedicated Settings page: engine status + controlled rows persisted through the backend. */
import type { PluginFrontendContext, PluginSettingsRow } from "learnharness-plugin-api";
import { SETTING_LIMITS, importSinceProblem, previewSpan, type AnalysisProgress, type ChessSettings, type EngineStatus, type GameSummary, type ImportPreview } from "../shared/contract.ts";
import { Disposer, el } from "./dom.ts";

export function mountSettings(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): () => void {
  const document = container.ownerDocument;
  const disposer = new Disposer(signal);
  const root = el(document, "div", { className: "lhcc-root lhcc-settings" });
  container.append(root);
  disposer.add(() => root.remove());

  const engineBox = el(document, "div", { className: "lhcc-card lhcc-engine" });
  const rowsHost = el(document, "div");
  const libraryBox = el(document, "div", { className: "lhcc-card lhcc-library" });
  root.append(engineBox, rowsHost, libraryBox);

  let settings: ChessSettings | null = null;
  let engine: EngineStatus | null = null;
  let analysis: AnalysisProgress | null = null;
  let games: GameSummary[] = [];
  let libraryNote = "";
  let importPrompt: { dispose(): void } | null = null;
  let importPromptTicket = 0;
  let testing = "";
  let rows: ReturnType<PluginFrontendContext["ui"]["mountSettingsRows"]> | null = null;

  const save = async (patch: Partial<ChessSettings>) => {
    const result = await ctx.call<{ settings: ChessSettings; engine: EngineStatus }>("settings.save", { patch });
    settings = result.settings;
    engine = result.engine;
    renderEngine();
    rows?.update({ rows: buildRows() });
    renderLibrary();
  };

  const numberRow = (key: keyof typeof SETTING_LIMITS, label: string, description: string, step = 1): PluginSettingsRow => ({
    type: "number", key, label, description, value: settings![key] as number, min: SETTING_LIMITS[key].min, max: SETTING_LIMITS[key].max, step,
    onChange: value => save({ [key]: value }),
  });

  const buildRows = (): PluginSettingsRow[] => [
    {
      type: "text", key: "chesscomUsername", label: "chess.com username", description: "Your public games are imported from chess.com's public API.",
      value: settings!.chesscomUsername,
      validate: value => (value.trim() === "" || /^[A-Za-z0-9_-]{2,40}$/.test(value.trim()) ? undefined : "Letters, digits, - and _ only."),
      onChange: value => save({ chesscomUsername: value }),
    },
    {
      type: "text", key: "lichessUsername", label: "Lichess username", description: "Optional. Games are downloaded from the Lichess public API (lichess.org/api).",
      value: settings!.lichessUsername,
      validate: value => (value.trim() === "" || /^[A-Za-z0-9_-]{2,40}$/.test(value.trim()) ? undefined : "Letters, digits, - and _ only."),
      onChange: value => save({ lichessUsername: value }),
    },
    {
      type: "text", key: "importSince", label: "Import games since", description: "First month to download games from, as YYYY-MM. Leave empty for full history. Changing this immediately checks what the new range means and offers to download the missing months — already-downloaded months are never fetched again.",
      value: settings!.importSince,
      validate: value => importSinceProblem(value),
      // Returning the promise lets the host show a rejected save on the row; the prompt follows only an accepted change.
      onChange: async value => {
        const before = settings!.importSince;
        await save({ importSince: value });
        if (settings!.importSince !== before) void importSinceChanged(settings!.importSince).catch(showLibraryError);
      },
    },
    {
      type: "text", key: "stockfishPath", label: "Stockfish path", description: "Leave empty to auto-detect (Homebrew: /opt/homebrew/bin/stockfish).",
      value: settings!.stockfishPath,
      validate: value => (value.trim() === "" || value.trim().startsWith("/") || /^[A-Za-z]:\\/.test(value.trim()) ? undefined : "Use an absolute path."),
      onChange: value => save({ stockfishPath: value }),
    },
    numberRow("evalMovetimeMs", "Thinking time in lessons (ms)", "Per position, for evaluations and grading. Higher is stronger and slower.", 100),
    numberRow("reviewMovetimeMs", "Thinking time per move in game reviews (ms)", "A 40-move game at 300 ms takes about 25 seconds.", 50),
    numberRow("multipv", "Candidate lines", "How many alternative lines the engine shows the tutor."),
    numberRow("inaccuracy", "Inaccuracy threshold (win % lost)", "Move classification. Must be below the mistake threshold."),
    numberRow("mistake", "Mistake threshold (win % lost)", "Must be between the other two."),
    numberRow("blunder", "Blunder threshold (win % lost)", "Must be above the mistake threshold."),
  ];

  const showLibraryError = (error: unknown) => {
    libraryNote = error instanceof Error ? error.message : "Could not check what to import.";
    if (!disposer.disposed) renderLibrary();
  };

  /** The start month changed: check what the new range means and offer to download the missing months right away. */
  const importSinceChanged = async (since: string) => {
    const ticket = ++importPromptTicket;
    importPrompt?.dispose();
    importPrompt = null;
    const preview = await ctx.call<ImportPreview>("games.preview");
    // A newer change owns the prompt now.
    if (disposer.disposed || ticket !== importPromptTicket) return;
    const span = previewSpan(preview);
    if (!span) {
      libraryNote = since ? `No new months to download since ${since}.` : "No new months to download — the library already covers the full history.";
      renderLibrary();
      return;
    }
    const months = span.months;
    const box = el(document, "div", { className: "lhcc-root lhcc-confirm" });
    box.append(el(document, "h3", { className: "lhcc-title", text: `Download ${months} month${months === 1 ? "" : "s"} (${months > 1 ? `${span.from} – ` : ""}${span.to})?` }));
    box.append(el(document, "p", { text: `The start month is now ${since === "" ? "the beginning (full history)" : since}. Months are downloaded newest first${preview.cachedMonths ? `, and the ${preview.cachedMonths} already in your library are skipped` : ""}. You can cancel any time; months that finished downloading are kept.` }));
    const actions = el(document, "div", { className: "lhcc-actions" });
    box.append(actions);
    const dialog = ctx.ui.openDialog({ title: "Import games", content: box }, { signal });
    importPrompt = dialog;
    disposer.add(dialog);
    disposer.add(ctx.ui.mountButton(actions, {
      label: "Download", variant: "default", size: "sm",
      onClick: () => {
        dialog.dispose();
        libraryNote = `Importing ${months} month${months === 1 ? "" : "s"}… You can follow progress in the Chess view.`;
        renderLibrary();
        void ctx.call<{ imported: number; total: number }>("games.import", {}).then(async result => {
          games = await ctx.call<GameSummary[]>("games.list");
          libraryNote = `Imported ${result.imported} games. ${result.total} in your library.`;
          if (!disposer.disposed) renderLibrary();
        }).catch(error => {
          libraryNote = error instanceof Error ? error.message : "Import failed.";
          if (!disposer.disposed) renderLibrary();
        });
      },
    }, { signal }));
    disposer.add(ctx.ui.mountButton(actions, { label: "Not now", variant: "ghost", size: "sm", onClick: () => dialog.dispose() }, { signal }));
  };

  const renderEngine = () => {
    engineBox.replaceChildren();
    const ok = engine?.available;
    const title = el(document, "div", { className: "lhcc-engine__title" });
    title.append(el(document, "span", { className: `lhcc-dot ${ok ? "lhcc-dot--ok" : "lhcc-dot--bad"}` }), el(document, "strong", { text: ok ? "Stockfish found" : "Stockfish not found" }));
    engineBox.append(title);
    engineBox.append(el(document, "div", { className: "lhcc-muted", text: ok ? `${engine?.name ? `${engine.name} · ` : ""}${engine?.path ?? ""}` : (engine?.error ?? "") }));
    if (!ok) engineBox.append(el(document, "pre", { className: "lhcc-code", text: "brew install stockfish" }));
    if (testing) engineBox.append(el(document, "div", { className: testing.startsWith("✓") ? "lhcc-good" : "lhcc-error", text: testing }));
    const host = el(document, "div", { className: "lhcc-actions" });
    engineBox.append(host);
    disposer.add(ctx.ui.mountButton(host, {
      label: "Test engine", variant: "outline", size: "sm", disabled: !ok,
      onClick: async () => {
        try {
          const status = await ctx.call<EngineStatus>("engine.test");
          engine = status;
          testing = `✓ ${status.name ?? "Stockfish"} answered.`;
        } catch (error) { testing = error instanceof Error ? error.message : "Engine test failed."; }
        renderEngine();
      },
    }, { signal }));
    disposer.add(ctx.ui.mountButton(host, { label: "Open Chess view", variant: "ghost", size: "sm", onClick: () => ctx.app.openView("games") }, { signal }));
  };

  /** Re-analysing everything throws away cached reviews, so ask first and say how long it will take. */
  const renderLibrary = () => {
    libraryBox.replaceChildren();
    libraryBox.append(el(document, "strong", { text: "Game reviews" }));
    const analysed = games.filter(game => game.analysed).length;
    const minutes = settings ? Math.max(1, Math.round(games.reduce((sum, game) => sum + game.plies + 1, 0) * (settings.reviewMovetimeMs + 40) / 60_000)) : 0;
    libraryBox.append(el(document, "div", { className: "lhcc-muted", text: games.length
      ? `${analysed} of ${games.length} games analysed. Thresholds apply instantly; a new thinking time only affects games analysed from now on.`
      : "No games imported yet." }));
    if (libraryNote) libraryBox.append(el(document, "div", { className: /^(Re-analysing|Imported|Importing|No new months)/.test(libraryNote) ? "lhcc-good" : "lhcc-error", text: libraryNote }));
    const host = el(document, "div", { className: "lhcc-actions" });
    libraryBox.append(host);
    const running = analysis?.running ?? false;
    disposer.add(ctx.ui.mountButton(host, {
      label: running ? "Analysis running…" : `Re-analyse all games (~${minutes} min)`, variant: "outline", size: "sm", disabled: running || games.length === 0 || !engine?.available,
      onClick: () => {
        const box = el(document, "div", { className: "lhcc-root lhcc-confirm" });
        box.append(el(document, "h3", { className: "lhcc-title", text: "Re-analyse all games?" }));
        box.append(el(document, "p", { text: `This discards the ${analysed} cached review${analysed === 1 ? "" : "s"} and runs Stockfish again over all ${games.length} games at ${settings?.reviewMovetimeMs ?? "?"} ms per move (about ${minutes} min). You can close the app; the queue resumes from the Chess view.` }));
        const actions = el(document, "div", { className: "lhcc-actions" });
        box.append(actions);
        const dialog = ctx.ui.openDialog({ title: "Re-analyse all games", content: box }, { signal });
        disposer.add(dialog);
        disposer.add(ctx.ui.mountButton(actions, { label: "Re-analyse everything", variant: "default", size: "sm", onClick: async () => {
          dialog.dispose();
          try { analysis = await ctx.call<AnalysisProgress>("games.analyse-all"); libraryNote = `Re-analysing ${games.length} games. Follow progress in the Chess view.`; }
          catch (error) { libraryNote = error instanceof Error ? error.message : "Could not start analysis."; }
          renderLibrary();
        } }, { signal }));
        disposer.add(ctx.ui.mountButton(actions, { label: "Keep current reviews", variant: "ghost", size: "sm", onClick: () => dialog.dispose() }, { signal }));
      },
    }, { signal }));
  };

  void Promise.all([ctx.call<{ settings: ChessSettings; engine: EngineStatus; analysis: AnalysisProgress }>("status"), ctx.call<GameSummary[]>("games.list")]).then(([status, list]) => {
    if (disposer.disposed) return;
    settings = status.settings;
    engine = status.engine;
    analysis = status.analysis;
    games = list;
    renderEngine();
    rows = ctx.ui.mountSettingsRows(rowsHost, { rows: buildRows() }, { signal });
    disposer.add(rows);
    renderLibrary();
  }).catch(error => {
    if (!disposer.disposed) engineBox.textContent = error instanceof Error ? error.message : "Could not load settings.";
  });

  return disposer.dispose;
}
