# Changelog

## Unreleased

### Added
- **Import by start month** (#1, thanks @Martin-Tazon): an "Import games since" setting (`YYYY-MM`, or empty for full history) replaces the fixed "last 3 months". A preview shows how many months would be downloaded before anything is fetched, months download newest first, and cancelling keeps every month that finished. The Chess view shows which months the library covers.

### Changed
- **Refresh games** is now **Import games**. `games.import` takes no options; the setting decides the range.
- Full history is only ever an explicit choice: new installs, and installs upgrading from the fixed "last 3 months", start with "Import games since" set to the last 3 months.

### Fixed
- Lichess full history starts at the account's creation month instead of requesting every month since 2010.
- The "covers … – …" line ignores months that were downloaded but have no games.
- "Last 3 months" and "Last 12 months" include the current month, so they no longer download one month too many.
- With both chess.com and Lichess connected, the download prompt counts a calendar month once and shows the right span; months download newest first across both sites.
- A start month in the future is rejected in the field itself, and a failed save is shown on the settings row instead of being dropped.
- Closing the "Import games from when?" dialog counts as Cancel.

## 0.2.0 — first public release

### Fixed
- **Accuracy was inflated** (everyone scored ~95). It now follows Lichess's open-source method: per-move `103.1668 × e^(−0.04354 × win % lost) − 3.1669`, combined per game as the mean of a volatility-weighted mean and a harmonic mean. Cached reviews are recomputed on read; no re-analysis needed.
- The same example positions no longer appear in both "Throwing away winning positions" and a phase card.
- Opening an example now shows the position **before** the mistake, with the played move (red) and the best move (green), captioned "Move N: you played X, best was Y".
- The plugin no longer draws its own "Chess Coach" heading and Settings button under the host's view title.
- UI text uses the host's sans-serif font; monospace is kept for moves, lines, FENs and the engine card.

### Added
- **Lichess import** next to chess.com (public API, no login). Both can be set at once.
- **Large libraries:** analyse 20 / 50 / all unanalysed games with a time estimate; the queue is stored on disk and can be resumed after a restart; the Games list is paginated instead of silently capped at 200.
- **Practise this position** on every example tile copies a practice goal for that single position.
- **Eval bar** shows a readable number (+1.2, −M2, …) beside the fill.
- **Accessibility:** keyboard move input on answerable boards (Tab, arrows, Enter, Escape), an `aria-label` with FEN and side to move on every board, `prefers-reduced-motion` respected.
- **Re-analyse all games** button in settings, for after changing the review thinking time.
- Engine-unavailable states inside lessons now say "Install Stockfish: brew install stockfish" instead of showing a raw error.
- `User-Agent` on chess.com/Lichess requests names the plugin, version and repository, as chess.com asks.
- GitHub Actions CI (Node 20/22, real Stockfish, Playwright) and a release workflow that attaches `chess-coach-<version>.zip` on `v*` tags.

### Changed
- `classical` is a time class (Lichess); Lichess correspondence games are filed under `daily`.
- Data layout gains `lichess/<username>/<YYYY-MM>.json` and `analysis-queue.json` (see NOTES.md).

### Manual checks in LearnHarness 0.7.0
Checklist run by hand before tagging a release: Chess view with a real library, a lesson with a single-move board question and a 3-ply line, a practice problem with engine replies, retry and conclude, and Try moves.

## 0.1.0

Initial build: Stockfish-grounded tutor instructions and tools, `chess`/`pgn` code blocks, board questions, practice problems with engine replies, chess.com import, game analysis, weaknesses view.
