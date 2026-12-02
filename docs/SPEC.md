# Chess Coach — a LearnHarness community plugin

**Spec for Claude Code.** Build a LearnHarness plugin that makes the app a grounded chess tutor: Stockfish does every evaluation, the teacher/prober/practitioner agents explain and quiz, and the learner answers by moving pieces on a real board.

Owner: Yosef · Target app: LearnHarness **0.6.1** (macOS, Apple Silicon) · Plugin API v1

---

## 0. Before you write any code (required)

1. In LearnHarness: **Settings → Community plugins → Download authoring skill**. Extract it and **read its `SKILL.md` and README first**. That bundle is the source of truth for the API, the type-only SDK (`types/`), build tooling and the local installer.
2. Read these reference plugins inside the bundle. Copy their patterns, not their features:
   - **Coding Questions** — closest analogue: a teaching question type + practice problem type whose grading runs a **local process** (`src/contract.ts`, `src/backend.ts`, `src/runner.ts`, `src/editor.ts`).
   - **Rich Code Blocks** — `registerCodeBlock`, bundled assets, `THIRD-PARTY.md` / license collection in `scripts/build.mjs`.
   - **Flashcards** — a full frontend/backend feature with its own view, settings and data.
3. Contracts to read before implementing each part: plugin authoring guide, question contract, problem contract, session-extension contract, and the API reference (`plugin-api/`).
4. **If anything in this spec contradicts the real API, the API wins.** Implement the closest correct version and list every deviation in `NOTES.md`. Do not import private host modules; type-only imports from the SDK only.

Plugins directory on this machine (verify in Settings → Community plugins):
`~/Library/Application Support/LearnHarness/data/plugins/`

---

## 1. Goal and non-goals

**Goal.** Let Yosef (≈ club-level player who plays on chess.com) learn chess inside LearnHarness the same way he learns books: probe → plan → teach → practice. The plugin supplies what LearnHarness lacks for chess:

- a **chess engine** the agents must use instead of guessing,
- **boards** in lessons (static diagrams and interactive "make your move" input),
- **game import and review** from chess.com, so lessons can target his real recurring mistakes.

**Non-goals for v1:** playing full games against the engine, Lichess import, reading board positions from images, opening-book databases, Anki export, multi-user anything.

---

## 2. Package

| Field | Value |
| --- | --- |
| `id` | `chess-coach` (folder name must match) |
| `name` | Chess Coach |
| `version` | `0.1.0` |
| `minAppVersion` | `0.6.1` |
| `apiVersion` | `1` |
| Entries | `main.js` (frontend ES module), `backend.cjs` (Node CJS), `styles.css` |

- TypeScript, bundled with esbuild (match the core plugins' `scripts/build.mjs` approach). Build writes directly into `dist/`. Never touch sibling `data/`.
- SDK: copy the skill's `types/` into `.sdk/`, depend on `"learnharness-plugin-api": "file:./.sdk"`, type-only imports.
- Add `install:local` using the skill's `tools/install-plugin-local.mjs`, as described in the authoring guide.
- Libraries:
  - **chess.js** (BSD-2) — move legality, FEN/PGN, SAN↔UCI.
  - **chessground** (GPL-3.0, the Lichess board) — board rendering and move input, view-only and interactive.
  - Collect third-party licenses into `dist/` like Rich Code Blocks does. GPL is fine for personal use; record it in `THIRD-PARTY.md`.

---

## 3. Engine (backend)

**Stockfish as a local binary, spoken to over UCI.**

- Install expectation: `brew install stockfish`. Auto-detect, in order: the Settings path → `/opt/homebrew/bin/stockfish` → `/usr/local/bin/stockfish` → `PATH`.
- Spawn with `child_process.spawn(path, [])`, using an **args array, never a shell**. One long-lived process per backend activation, with a **serial request queue** (UCI is single-conversation).
- Every request validates the FEN with chess.js first; invalid → a clear error, never sent to the engine.
- Limits: a `movetime` or `depth` per request, capped (default 1000 ms, max 10 000 ms; depth max 30). Per-request timeout. `ucinewgame` between unrelated positions.
- Lifecycle: kill the process on `ctx.signal` abort and in cleanup. Restart once on crash, then surface an error. Honor cancellation for queued requests.
- `MultiPV` support (1–5 lines).
- **Normalize scores:** return `cp` and `mate` **from White's perspective** and also `forSideToMove`. Convert PV lines from UCI to SAN with chess.js.
- **Win probability** (for classification), Lichess-style: `win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)`, with mate mapped to 0/100.
- **Move classification** by win% drop for the mover (thresholds configurable in Settings): inaccuracy ≥ 10, mistake ≥ 20, blunder ≥ 30. "Best" when the move equals the engine's top move; "good" otherwise below the inaccuracy threshold.

Engine module API (internal, unit-tested):

```ts
analyse(fen: string, opts: { movetimeMs?: number; depth?: number; multipv?: number }, signal): Promise<Analysis>
// Analysis = { fen, depth, lines: [{ rank, cp?, mate?, pvUci: string[], pvSan: string[] }], bestMoveUci, bestMoveSan, whitePerspective: true }

checkMove(fen: string, move: string /* SAN or UCI */, opts, signal): Promise<MoveCheck>
// MoveCheck = { legal, moveSan, moveUci, evalBefore, evalAfter, bestMoveSan, bestLineSan, winPctLoss, classification }
```

---

## 4. Agent integration (backend)

### 4.1 Tools — `registerTools` for `prober`, `teacher`, `practice`

Use distinctive names (core names are reserved):

| Tool | Input | Output (model-facing text + structured `details`) |
| --- | --- | --- |
| `chess_engine_eval` | `{ fen, multipv?: 1–5, movetimeMs? }` | Best move(s) in SAN, evaluation in plain words + numbers, PV lines in SAN, depth |
| `chess_check_move` | `{ fen, move }` | Legal?, classification, eval before/after, best alternative + its line |
| `chess_game_review` | `{ gameId }` *or* `{ pgn }` | Per-move classifications and the **top 5 turning points** (FEN, played move, best move, win% swing, phase) |
| `chess_my_games` | `{ limit?: 1–50, timeClass?, result? }` | The learner's imported games (id, date, colour, opponent rating, result, opening, accuracy if analysed) |
| `chess_my_weaknesses` | `{}` | The aggregate from §7.3 (counts per phase/category + example positions) |

- Keep text results compact: models read them every turn. Put full data in `details` for tool renderers.
- Register **tool renderers** (`registerToolRenderer`) for `chess_engine_eval`, `chess_check_move` and `chess_game_review` that show a small board with arrows (best move in green, played move in red) instead of raw JSON.

### 4.2 Instructions — `registerInstructions` for `prober`, `teacher`, `practice`

Short, firm text, roughly:

> You are teaching chess. **Never state an evaluation, a best move, or that a line wins or loses without calling `chess_engine_eval` or `chess_check_move` first.** Language models misjudge chess positions; the engine is the authority, and your job is to explain *why* in human terms (plans, weaknesses, tactics), not to calculate.
> Show positions with a ` ```chess ` block (FEN on the first line; optional `arrows:`, `highlight:`, `orientation:`).
> To make the learner find a move, use the chess question/problem types, not free text.
> When the learner's own games are relevant, use `chess_my_games`, `chess_game_review` and `chess_my_weaknesses` to ground the lesson in positions from their games.

Gate the instructions and tools on the engine being available. If Stockfish isn't found, contribute one line telling the agent the engine is unavailable and not to make concrete evaluation claims.

---

## 5. Boards in lessons — `registerCodeBlock`

**Fence ` ```chess `** (view-only board):

```
r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3
arrows: f1b5 g1f3
highlight: e5
orientation: white
caption: The Ruy Lopez starts here
```

- Line 1 is the FEN (required). The other keys are optional. Arrows are UCI square pairs, optionally followed by a colour (`f1b5:green`).
- Invalid FEN → show the source plus a short error, never crash.
- Respect the `incomplete` streaming state: show a placeholder until the fence completes.

**Fence ` ```pgn `**: a board with ◀ ▶ stepping through the moves, the move list beside it, starting at the final position or at an optional `start: <ply>` line.

Theme-aware: use host CSS variables for borders and backgrounds. Scope all CSS under a plugin class.

---

## 6. Learner input on a board

### 6.1 Teaching question type — `chess-move` (`registerQuestionType` + `registerQuestionRenderer`)

Payload (validated schema):

```ts
{ fen: string; prompt: string;           // e.g. "White to play and win material"
  mode: "best" | "acceptable";           // best = must match top move; acceptable = within tolerance
  toleranceWinPct?: number;              // default 5 for "acceptable"
  plies?: 1 | 2 | 3;                     // v1: 1 ply required; multi-ply optional (see 6.3)
  orientation?: "white" | "black"; }     // default: side to move
```

- `mountQuestion`: the prompt + board. `mountAnswerEditor`: an interactive chessground board where the learner drags one legal move (chess.js legality, promotion picker). Show the chosen move in SAN with an Undo. The host's **thinking field stays native**: do not replace it.
- `gradeAnswer` (backend): `checkMove(fen, move)` → persist `{ moveSan, classification, winPctLoss, bestMoveSan, bestLineSan, verdict: "correct" | "acceptable" | "incorrect" }`. Grading is an observation the plugin renders; the host/teacher continuation stays authoritative.
- `mountAnswered`: a board with the learner's move (arrow) and, once revealed, the best move (green arrow), the verdict badge (`mountBadge`) and the engine line in SAN.

### 6.2 Practice problem type — `chess-position` (`registerProblemType` + `registerProblemRenderer`)

```ts
{ fen: string; task: string;             // "Find the winning continuation"
  maxPlies: 1–6;                         // learner's own moves
  source?: { gameId?: string; ply?: number } } // when taken from the learner's games
```

- Editor: an interactive board. The learner plays their moves; the opponent's replies are **auto-played as the engine's best reply** after each learner move (a short movetime), so the line stays realistic. Undo goes back one learner move.
- `processSubmission`: run `checkMove` on every learner move and return observations: per-move classification, where the line went wrong, the engine's refutation, and the final eval. The **practitioner's native `conclude`** decides the outcome; processing only supplies facts.
- Multiple attempts per problem are allowed (follow the problem contract's validate → process → save → continue loop).

### 6.3 Optional in v1, if time allows

Multi-ply `chess-move` questions (`plies: 2–3`) using the same auto-reply mechanism.

---

## 7. "My games": chess.com import and review (plugin view)

Register a view `games` ("Chess") and a **sidebar action** that opens it. Use `ctx.ui` widgets plus plugin-owned DOM. Data goes under `ctx.dataDirectory` with **atomic writes**.

### 7.1 Import

- chess.com Published-Data API (public, no auth):
  - `GET https://api.chess.com/pub/player/{username}/games/archives`
  - `GET https://api.chess.com/pub/player/{username}/games/{YYYY}/{MM}`
- Send a descriptive `User-Agent` (plugin name + contact). Make requests **serially**, back off on 429, and cache finished months forever (they're immutable). Refetch only the current month.
- Store normalised games: `{ id, url, endTime, timeClass, rated, colour, myRating, oppRating, result, termination, eco/opening name, pgn }`.
- Filters in the UI: time class, last N games/months, rated only.

### 7.2 Analysis

- "Analyse" on one game, or "Analyse last N" for many. Engine-only, no model calls. Default 300 ms per move. Shows progress and can be cancelled (signal-aware). Results are cached per game id + settings hash.
- Per game, store: per-move `{ ply, fenBefore, moveSan, bestSan, evalBefore, evalAfter, winPctLoss, classification, phase }` plus accuracy (`100 - mean winPctLoss` style, clearly labelled as this plugin's metric, **not** chess.com's accuracy).
- **Phase heuristic:** opening = first 12 full moves *or* until both sides have developed; endgame = no queens, or total non-pawn material ≤ 13 (Q=9, R=5, B/N=3); otherwise middlegame. Keep it simple and documented.

### 7.3 Weakness summary (deterministic)

Aggregate over the analysed games:
- blunders/mistakes per game, split by **phase**, **colour** and **time class**;
- **"with a winning position"** blunders (mover's win% ≥ 70 before the move) — the "converting won games" problem;
- most common openings by result.

Show this as simple tables plus up to 5 example positions per category, as boards with the played vs best arrows.

**Optional and explicit:** a "Describe my patterns" button that starts a `ctx.workers` task. It gets the aggregate and example positions *with engine data* and returns `{ weaknesses: [{ title, explanation, examplePositions: fen[] }] }`, validated by `resultSchema`. Use `purpose: "user"` and the model the user picks with `mountModelPicker`. Never run it automatically.

### 7.4 From review to lesson

Each weakness card has **"Learn this"**. If the API offers a way to start a teaching session with prefilled goal text, use it. If not (verify in the reference; `ctx.app` only documents open helpers), **copy a ready-made goal prompt to the clipboard** and open Home, with a toast telling the user to paste it. Example generated goal:

> I keep blundering in won middlegames (7 times in my last 30 rapid games, examples attached as FENs). Test my understanding of converting advantages, then teach me a method I can apply at the board. Use positions from my games where possible.

Record which option was implemented in `NOTES.md`.

---

## 8. Settings — `registerSettings({ rows })`

| Key | Type | Default |
| --- | --- | --- |
| `chesscomUsername` | text | — |
| `stockfishPath` | text (with a "detected: …" description) | auto |
| `evalMovetimeMs` (agent tools) | number 100–10000 | 1000 |
| `reviewMovetimeMs` (game analysis) | number 50–5000 | 300 |
| `multipvDefault` | number 1–5 | 3 |
| `inaccuracy` / `mistake` / `blunder` thresholds (win% loss) | numbers | 10 / 20 / 30 |
| `boardOrientationDefault` | dropdown: side to move / white / black | side to move |

Persist under `ctx.dataDirectory/settings.json`. Validate in the backend too. Publish rows only after a successful save, per the guide.

---

## 9. Data layout (`ctx.dataDirectory`)

```
settings.json
games/{username}/{YYYY-MM}.json      # normalised games per month
analysis/{gameId}.json               # per-move analysis + settings hash
aggregate/{username}.json            # weakness summary cache
```

Version every file (`"format": 1`). Refuse to overwrite a newer format. Never write to core learning files.

---

## 10. Safety and quality bar

- Engine path from settings is only ever passed to `spawn` as the executable, never through a shell. Validate that it exists and is executable.
- All network calls go to `api.chess.com` only, with timeouts and size caps.
- Backend handlers (`ctx.handle`) validate every input. Errors surface to the UI; nothing fails silently.
- Every mount honors its per-mount `signal` and returns cleanup (destroy chessground instances, remove listeners).
- No unsanitised model HTML anywhere. FEN, PGN and SAN go in as text.
- Works with the graph off, research off, and any provider.

---

## 11. Tests and acceptance

**Automated (`npm test`):**
- UCI parsing (info lines, `score cp/mate`, `multipv`, `bestmove`), perspective normalisation, win% and classification boundaries.
- FEN validation, SAN↔UCI, PGN parsing to per-ply FENs, phase heuristic.
- chess.com normaliser against saved fixture JSON (no live network in tests).
- An engine integration test that runs only if Stockfish is installed (skip otherwise), e.g. mate-in-1 → `mate 1` with the right move.
- `npm run build` produces a valid `dist/` (manifest, entries, licenses). No `dist/data/`.

**Manual acceptance (Yosef will run these in the app):**
1. Install via `npm run install:local -- "<plugins dir>"`, Refresh, and enable. The plugin's Settings page shows the detected Stockfish.
2. Teaching session: *"Teach me the Lucena position."* The teacher shows a ` ```chess ` board, calls `chess_engine_eval` before any claim, and poses a `chess-move` question. A wrong move is graded with the engine line. The tool cards show boards, not JSON.
3. Practice session: a `chess-position` problem. The opponent's replies auto-play, the observations list per-move classifications, and the practitioner concludes.
4. Chess view: enter the username, import the last 3 months, analyse 20 games with a visible progress bar, cancel midway, then resume. The weakness tables fill in. **"Learn this"** produces a usable goal.
5. Disable the plugin: the engine process exits and no orphan `stockfish` is left (`pgrep stockfish`). Re-enable works. Restart the app and the data persists.
6. Uninstall Stockfish (or set a wrong path): the plugin loads, tells the user clearly, and the agents are told the engine is unavailable.

---

## 12. Build order (ship each step working)

1. Scaffold + manifest + build + install script; empty view + settings page.
2. Engine module + unit tests + `chess_engine_eval` / `chess_check_move` tools + instructions + tool renderers.
3. ` ```chess ` and ` ```pgn ` code blocks.
4. `chess-move` question type (1 ply).
5. `chess-position` problem type with engine auto-replies.
6. chess.com import → analysis → weakness summary → "Learn this".
7. Optional: pattern-description worker, multi-ply questions.

Deliverables: the plugin source project, a working `dist/`, `README.md` (install, Stockfish setup, features, limits), `THIRD-PARTY.md`, and `NOTES.md` (API deviations, open questions, anything verified differently from this spec).
