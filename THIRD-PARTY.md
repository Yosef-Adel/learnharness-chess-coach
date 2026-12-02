# Third-party software

Chess Coach is MIT licensed. Its built bundle includes:

| Package | License | Used for |
|---|---|---|
| [chess.js](https://github.com/jhlywa/chess.js) 1.x | BSD-2-Clause | Move legality, FEN/PGN, SAN/UCI (frontend and backend) |
| [cm-chessboard](https://github.com/shaack/cm-chessboard) 8.x | MIT | Board rendering, move input, arrows, markers, promotion dialog |
| cm-chessboard `assets/pieces/standard.svg` | Cburnett chess pieces via Wikimedia Commons, triple-licensed GFDL / **BSD** / GPL; used under BSD | Piece artwork |

`npm run build` writes the full license texts of every bundled package to `dist/THIRD-PARTY-LICENSES.txt`.

cm-chessboard also ships the "staunty" piece set, which is **not** included because its license does not permit unrestricted redistribution.

**Not bundled:**
- [Stockfish](https://stockfishchess.org) (GPL-3.0). The plugin runs a Stockfish binary the user installs separately and talks to it over the UCI protocol as a separate process.
- The LearnHarness plugin SDK types (`.sdk/`) are used only for typechecking and are never bundled or committed.
