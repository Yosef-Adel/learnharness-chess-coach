# ♞ Chess Coach for LearnHarness

[![CI](https://github.com/Yosef-Adel/learnharness-chess-coach/actions/workflows/ci.yml/badge.svg)](https://github.com/Yosef-Adel/learnharness-chess-coach/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![LearnHarness ≥ 0.6.1](https://img.shields.io/badge/LearnHarness-%E2%89%A5%200.6.1-blue)](https://github.com/amosblomqvist/learnharness)

**Turn [LearnHarness](https://github.com/amosblomqvist/learnharness) into a chess tutor that never makes chess up.**

LearnHarness is great at teaching: it probes what you know, plans a path, explains, and checks you. Language models are bad at chess: they misjudge positions and invent moves with confidence. Chess Coach fixes the second problem so you get the first:

- **Stockfish is the authority.** The tutor must call the engine before it claims who's better or what the best move is. It explains *why*, the engine decides *what*.
- **You answer on the board.** Teaching questions and practice problems use a real interactive board. You drag your move; Stockfish grades it.
- **Practice against best defence.** In practice problems the opponent's replies are played by Stockfish, so your line has to actually work.
- **Learn from your own games.** Import your chess.com and Lichess games — from the last few months or your whole history (a start-month setting, with a confirm dialog that shows exactly how many months would be downloaded) — analyse them locally, and see where you really lose points: by phase, by time control, by opening, and every time you threw away a winning position. One click turns a weakness, or a single position, into a lesson goal.

<p align="center">
  <img src="docs/images/real-weaknesses.jpg" alt="Chess view: weaknesses by phase with the worst positions from 80 analysed chess.com games" width="820">
</p>

| Graded on the board in a lesson | Stockfish behind every claim |
|---|---|
| <img src="docs/images/real-lesson-graded.jpg" alt="A lesson question answered by playing a move on the board, graded Best by Stockfish with the engine line" width="420"> | <img src="docs/images/real-engine-card.jpg" alt="The tutor's table of blunders checked with Stockfish, and a Stockfish evaluation card with eval bar and candidate lines" width="420"> |

| Review any game move by move | All your imported games | Settings |
|---|---|---|
| <img src="docs/images/real-review.jpg" alt="Game review with eval bar: a blunder shown in red and Stockfish's move in green" width="280"> | <img src="docs/images/real-games.jpg" alt="Games list with result, opening, accuracy and blunder counts" width="280"> | <img src="docs/images/real-settings.jpg" alt="Chess Coach settings showing Stockfish found" width="280"> |

*(Screenshots from real use of the plugin in LearnHarness.)*

---

## Install

You need LearnHarness **0.6.1 or newer** and a local Stockfish. Nothing is uploaded anywhere; the engine runs on your machine.

**1. Install Stockfish**

```sh
brew install stockfish        # macOS
sudo apt install stockfish    # Debian/Ubuntu
```

**2. Install the plugin**, either way:

<details open>
<summary><b>From a release (no build tools needed)</b></summary>

1. Download `chess-coach-<version>.zip` from the [latest release](https://github.com/Yosef-Adel/learnharness-chess-coach/releases/latest).
2. In **LearnHarness → Settings → Community plugins**, note the plugins folder (on macOS it is `~/Library/Application Support/LearnHarness/data/plugins`).
3. Create `<plugins folder>/chess-coach/dist/` and unzip the archive **into that `dist/` folder**, so that `dist/manifest.json`, `dist/main.js`, `dist/backend.cjs` and `dist/styles.css` are directly inside it.
4. Back in Community plugins press **Refresh**, enable **Chess Coach**, then quit and reopen LearnHarness (a page refresh does not reload plugin code).

</details>

<details>
<summary><b>From source</b> (Node ≥ 20)</summary>

```sh
git clone https://github.com/Yosef-Adel/learnharness-chess-coach.git
cd learnharness-chess-coach
npm install
npm run install:local -- "$HOME/Library/Application Support/LearnHarness/data/plugins"
```

Use the plugins path shown in **LearnHarness → Settings → Community plugins** if yours differs. Then press **Refresh**, enable **Chess Coach**, and restart LearnHarness.

</details>

**3. Open Settings → Chess Coach.** It should say *Stockfish found*. Press **Test engine**.

**4. Click Chess in the sidebar**, enter your chess.com and/or Lichess username, and import your games.

## Use it

### In lessons
Start a Teaching session about anything chess: *"Teach me the Lucena position"*, *"Why do I keep losing rook endgames?"*, *"Explain the Italian Game ideas for Black"*. The tutor will:

- show positions as boards (and step-through games for move sequences),
- check every claim with Stockfish (you'll see the engine cards in the transcript),
- ask you to **play a move on the board** for checks and predictions, graded by the engine (*Correct*, *Playable* or *Not best*, with the best line afterwards).

### In practice
Start a Practice session: *"Give me tactics from my own games"* or *"Endgame technique: convert a rook-up position"*. Problems appear as boards; play your line and Stockfish answers each move. After you submit, you see how each of your moves held up. The best line stays hidden until the problem is concluded, so you can try again.

### Your games
**Chess** (sidebar) → **Refresh games** → **Analyse**. Pick 20, 50 or all unanalysed games; you get a time estimate (about 20–40 s per game at the default speed), analysis runs locally, can be stopped at any time, and a stopped or interrupted queue can be **resumed** after a restart. Then:

- **Weaknesses**: errors per game by phase, *throwing away winning positions* (blunders when you were ≥ 70% to win), time controls and openings, with the worst positions from your games (red = what you played, green = what Stockfish wanted). Click a position to open the game review.
- **Copy lesson goal / Copy practice goal**: a ready-made goal with your real positions. Paste it into a new session. **Practise this position** on any example does the same for that one position.
- **Games**: every game with accuracy and blunder counts; review any of them move by move with an eval bar.

Boards are keyboard-accessible: Tab to a board, move the focus with the arrow keys, Enter picks up and drops a piece, Escape cancels. Every board has an accessible label with the position (FEN) and side to move, and piece animation is off when your system asks for reduced motion.

The tutor can read all of this too (`chess_my_games`, `chess_game_review`, `chess_my_weaknesses`), so you can just say *"look at my last 20 rapid games and teach me what I'm doing wrong"*.

### Writing boards yourself
Anywhere LearnHarness renders Markdown:

````markdown
```chess
r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4
arrows: h5f7 c4f7:blue
highlight: f7
caption: Scholar's mate is on
```

```pgn
start: 4
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6
```
````

Arrow colours: `green` (default), `red`, `blue`, `yellow`, `grey`. A `fen` block works the same as `chess`.

## Settings

| Setting | Default | |
|---|---|---|
| chess.com username | — | Public games only, via chess.com's public API |
| Lichess username | — | Public games only, via the Lichess API (no login) |
| Stockfish path | auto | Checks Homebrew, `/usr/local/bin`, `/usr/bin`, `/usr/games`, then `PATH` |
| Thinking time in lessons | 1000 ms | Evaluations and grading |
| Thinking time per move in reviews | 300 ms | Game analysis |
| Candidate lines | 3 | MultiPV shown to the tutor |
| Inaccuracy / mistake / blunder | 10 / 20 / 30 | Win-percentage lost by the move; cached reviews are reclassified instantly |
| Re-analyse all games | button | For after you change the review thinking time |

If Stockfish isn't installed, the engine cards and boards in lessons say so and tell you how to install it, instead of failing silently.

**About the numbers:** win percentage uses the Lichess logistic model, and *accuracy* is computed the way Lichess does it: each move scores `103.17 × e^(−0.0435 × win % lost) − 3.17` (+1 for engine uncertainty, clamped to 0–100), and a game's accuracy is the mean of a volatility-weighted average and a harmonic average of those scores, so quiet, forced moves don't paper over a blunder. Expect numbers in the 60s–80s for club players. It is computed by this plugin from a short Stockfish search per position, so it will differ from chess.com's or Lichess's own reports.

## Privacy

- Stockfish runs on your machine.
- Game import talks only to `api.chess.com` and/or `lichess.org`, for the usernames you entered.
- Everything is stored as JSON in the plugin's `data/` folder (settings, games, analyses).
- Lessons use whatever model provider you configured in LearnHarness, like any other lesson.

## Develop

```sh
npm install
npm run sdk -- "/path/to/extracted/learnharness-plugins"   # once: LearnHarness → Settings → Community plugins → Download authoring skill
npm run typecheck
npm test                 # unit + engine integration + built-backend-in-a-fake-host + chess.com/Lichess import (no network)
npm run test:browser     # real Chrome via Playwright: boards, move input, engine replies, the Chess view (set CHROME_PATH if needed)
npm run build            # → dist/
```

The engine and host tests run against a real Stockfish when one is installed, and are skipped otherwise.

```
src/
  shared/    chess-core (win %, classification, phases, SAN/UCI), contract (schemas, settings, agent instructions), fence parsing
  backend/   engine (UCI process + queue), analysis, grading, chess.com + Lichess clients, JSON store, service, agent tools, activate()
  frontend/  board (cm-chessboard wrapper), viewer, code blocks + tool cards, question/problem editors, Chess view, settings, activate()
```

See [NOTES.md](NOTES.md) for design decisions and known limits.

## License

MIT © Yosef Adel. Bundled: [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause), [cm-chessboard](https://github.com/shaack/cm-chessboard) (MIT). See [THIRD-PARTY.md](THIRD-PARTY.md). Stockfish (GPL-3.0) is **not** bundled; you install it separately.
