# Notes: decisions, deviations from the spec, limits

Built against LearnHarness **0.6.1** and tested on **0.7.0**, plugin API v1. Every API used was checked against the type declarations generated from that release's public plugin contracts.

## Deviations from SPEC.md

| Spec | What was built | Why |
|---|---|---|
| chessground board (GPL-3.0) | **cm-chessboard** (MIT) + Cburnett pieces (BSD option) | The plugin is MIT licensed; bundling GPL code would force GPL on the bundle. |
| "Learn this" starts a teaching session with the goal prefilled | **Copy lesson goal / Copy practice goal** (per category) and **Practise this position** (per example tile) copy a goal to the clipboard, with a dialog fallback if the clipboard is blocked | API v1's `ctx.app` can open existing sessions, Home, the plugin's view and settings, but cannot create a session or prefill its input (re-checked against the kit's `plugin-authoring.md` for 0.7.0). |
| Optional "Describe my patterns" model worker | Not built | The tutor already gets the same data through `chess_my_weaknesses` inside a lesson, which is more useful and costs nothing extra. Easy to add later with `ctx.workers`. |
| Install helper copied from the authoring skill | Own MIT `scripts/install-plugin-local.mjs` | Keeps the repo license-clean. Same behaviour: staged replace of `dist/`, preserves `data/`, refuses symlinks. |
| `.sdk` as an npm `file:` dependency | `tsconfig` path mapping to `.sdk/index.d.ts` | `npm install` and `npm run build` work on a fresh clone without the SDK; only `npm run typecheck` needs it. |
| Multi-ply `chess-move` questions (optional) | Not built | Multi-move lines are covered by the practice problem type (`maxPlies` 1–6, with engine replies). |

Additions not in the spec (continued below): **start-date import**. The "last 3 months" import was replaced by an `importSince` setting (empty = full history, or a `YYYY-MM` start month). A `games.preview` bridge call does one cheap archive-list request and returns exactly which months would be downloaded (newest first) and how many are already cached — no game data moves. The Chess view shows a confirm dialog with those numbers before importing; `games.import` takes no payload any more (the setting decides the range) and downloads months **newest → oldest**, so recent games are available first and cancelling keeps every month that finished. Import progress carries per-month game counts and a running total. The status payload includes the library's month range (months that actually have games), shown as "covers Mar 2015 – Dec 2026". chess.com has no count-only endpoint — the month download *is* the count — which is why the dialog counts months, not games; a month both sites need counts once. Full history is only ever an explicit choice: a new install, and settings saved before `importSince` existed (migrated once, written back), start with the old "last 3 months" range (the current month and the two before it).

Other additions not in the spec: a `fen` alias for ```` ```chess ````, an eval bar (with a readable number) in reviews and engine cards, reclassification of cached reviews when thresholds change (no re-analysis), keyboard ←/→ in the game viewer, keyboard move input on answerable boards (cm-chessboard's `Accessibility` extension: Tab to the board, arrows to move, Enter to pick up/drop, Escape to cancel), an `aria-label` with the FEN and side to move on every board, `prefers-reduced-motion` support, Lichess import next to chess.com, a persisted analysis queue (20 / 50 / all, resumable after restart), a **Re-analyse all games** button in settings, and an engine **Test** button in settings.

**Weakness examples are distinct per card.** "Throwing away winning positions" takes the worst conversion errors first; the phase cards then pick their worst examples from the remaining positions, so the same board never appears twice. The game review opens on the position *before* the mistake with the played move (red) and the best move (green), captioned "Move N: you played X, best was Y".

## How grading works

- **Move classification:** win % lost by the mover (Lichess logistic model on centipawns; mate = 0/100). The engine's exact top move is always "best".
- **Accuracy** follows Lichess's open-source implementation (lila `AccuracyPercent.scala`): per move `103.1668 × e^(−0.04354 × loss) − 3.1669 + 1`, clamped 0–100; per game the mean of a volatility-weighted mean (weights = population std-dev of win % over a sliding window of positions, window `clamp((positions − 1) / 10, 2, 8)`, weight clamped 0.5–12) and a harmonic mean. Version 0.1 used "100 minus the mean loss", which read ~95 for everyone; the same games now average ~70. Accuracy and classifications are always re-derived from the cached per-ply evaluations on read, so formula or threshold changes never need re-analysis.
- **`chess-move` verdicts:**
  - *Correct*: the best move, or within 2 win % of it (so equal alternatives, like two different mates, count).
  - *Playable*: within `toleranceWinPct` (default 5).
  - *Not best*: anything else.
  - In `mode: "acceptable"` anything within tolerance is *Correct*.
- **`chess-position` processing:** every learner move is checked in its actual position. The observations go to the practice agent, which decides through the host's native `conclude`. The learner's card deliberately hides the best move, so retries stay meaningful.
- **Checkmate/stalemate:** decided positions never go to the engine.

## Engine process

- One Stockfish process per backend activation, spawned with an argument list (never a shell).
- UCI is a single conversation, so requests are strictly serialised.
- Uses `Threads` = half the CPU cores (max 4) and `Hash` = 128 MB.
- **Cancellation:** stops the current search and keeps the process alive. A timeout or crash kills the process; the next request starts a new one.
- Disabling the plugin sends `quit`, then `SIGKILL` after 500 ms.

## Data

All data lives under the plugin's `data/` folder, written atomically (temp file + rename). Each file carries a format number, and the plugin refuses to overwrite files from a newer format.

```
settings.json
games/<username>/<YYYY-MM>.json     chess.com: past months cached forever; the current month is refreshed on every import
lichess/<username>/<YYYY-MM>.json   Lichess: same shape, same rules (ids are prefixed lichess-)
analysis/<gameId>.json              engine review + the thresholds used
analysis-queue.json                 ids still to analyse; removed when the queue is empty, offered as "Resume" after a restart
```

## Known limits

- **Variants (chess960 etc.) are skipped** when importing.
- **Daily games are imported**, but their move times aren't used.
- **The phase heuristic is deliberately simple:**
  - *opening*: the first 12 moves, or until 3 minor pieces have left their home squares, whichever comes first;
  - *endgame*: no queens, or non-pawn material of 13 or less;
  - *middlegame*: everything else.

  Ending the opening "when the game leaves theory" was considered and deferred: it needs an ECO/opening book, and the complete ones (Lichess's `chess-openings`, Scid's ECO file) are CC0/GPL mixes or large enough to dwarf the plugin. The heuristic is cheap, deterministic and good enough for per-phase error counts. Lichess games do carry an `opening.ply` field from the Lichess book; it is stored in the PGN but not used, so a future ECO-based phase split could start there.
- **Accuracy is computed by this plugin** (Lichess's formula over a short per-position search), so it will not match chess.com's or Lichess's own numbers exactly.
- **Large libraries:** the Games list is paginated 50 at a time ("Show more"). "Analyse new" offers 20 / 50 / all unanalysed games with a time estimate; the queue is stored on disk and can be resumed after a restart.
- **Lichess import** is anonymous (no token), so it is limited to Lichess's public rate (about 20 games/s, one request per month). A 429 waits 60 s once. Only standard-variant, non-aborted games are kept. Correspondence games are filed under "daily" and classical games under "classical". Lichess has no archive list, so months are walked one by one from the later of the `importSince` start month and the account's creation month (one `GET /api/user/<name>` per session; 2010-01 only if Lichess gives no creation date) up to the current month; empty months are cheap requests that are cached like any other.
- **One Stockfish, one analysis at a time.** Starting "Analyse" while a run is active adds to the queue instead of starting a second engine.

## Tested

- **Unit tests:** chess core, UCI parsing, fences, store.
- **Engine integration (real Stockfish 16):** mate detection, perspective, abort, game review.
- **The built `dist/backend.cjs` in a fake host:** every registration, grading, processing and bridge validation.
- **chess.com and Lichess import:** recorded responses (JSON / NDJSON fixtures), no network.
- **Library:** analysis queue on disk, resume after a simulated restart, stale ids dropped, cancel clears, re-analyse all.
- **Real Chrome via Playwright:** boards render with sprites, click-to-move publishes answers, the board locks after a move, undo works, the problem editor auto-plays engine replies, keyboard move input, aria labels, reduced motion, the eval bar's number, the Chess view (batch select, ETA, pagination, resume, Practise this position), the review surface, settings, progress updates don't remount boards, and the clipboard fallback works.
- **Inside LearnHarness 0.7.0:** see the "Manual checks" section of `CHANGELOG.md` for what was exercised by hand before each release.
