// A fake LearnHarness frontend host. Loads the built main.js and mounts every surface it registers.
import { activate } from "/dist/main.js";

const registry = { codeBlocks: new Map(), tools: new Map(), questions: new Map(), problems: new Map(), views: new Map(), settings: null };
const errors = [];
window.__errors = errors;
window.addEventListener("error", event => errors.push(String(event.message)));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const games = [
  { id: "g1", url: "https://www.chess.com/game/live/1", endTime: Date.now() - 86400000, timeClass: "rapid", rated: true, colour: "b", myRating: 1500, opponent: "Rival", oppRating: 1520, result: "loss", termination: "checkmated", opening: "Italian Game", plies: 7, analysed: true, accuracy: 61.4, blunders: 1, mistakes: 0 },
  { id: "g2", url: "https://www.chess.com/game/live/2", endTime: Date.now() - 2 * 86400000, timeClass: "blitz", rated: true, colour: "w", myRating: 1480, opponent: "Another", oppRating: 1455, result: "win", termination: "resigned", opening: "Queen's Gambit Declined", plies: 80, analysed: false, accuracy: null, blunders: 0, mistakes: 0 },
];
// A larger library (unanalysed, bullet) to exercise the batch selector and "Show more" pagination.
for (let index = 3; index <= 120; index++) {
  games.push({ id: `g${index}`, url: `https://www.chess.com/game/live/${index}`, endTime: Date.now() - index * 86400000, timeClass: "bullet", rated: true, colour: index % 2 ? "w" : "b", myRating: 1400, opponent: `Bot${index}`, oppRating: 1400, result: "draw", termination: "agreed", opening: "King's Pawn", plies: 60, analysed: false, accuracy: null, blunders: 0, mistakes: 0 });
}
const example = { gameId: "g1", gameUrl: "https://www.chess.com/game/live/1", date: Date.now() - 86400000, ply: 5, moveNumber: 3, fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3", playedSan: "Nf6", playedUci: "g8f6", bestSan: "g6", bestUci: "g7g6", winPctBefore: 48, winPctLoss: 52, phase: "opening", classification: "blunder" };
const report = {
  username: "Yosef", games: 2, analysedGames: 1, averageAccuracy: 61.4,
  categories: [
    { id: "opening", title: "Opening", blunders: 1, mistakes: 0, inaccuracies: 1, moves: 3, perGame: 1, examples: [example, { ...example, playedSan: "Bc5", playedUci: "f8c5", bestSan: "Qe7", bestUci: "d8e7", winPctLoss: 31 }] },
    { id: "middlegame", title: "Middlegame", blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0, perGame: 0, examples: [] },
    { id: "endgame", title: "Endgame", blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0, perGame: 0, examples: [] },
    { id: "converting", title: "Throwing away winning positions", blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0, perGame: 0, examples: [] },
  ],
  byTimeClass: [{ timeClass: "rapid", games: 1, blundersPerGame: 1, accuracy: 61.4 }, { timeClass: "blitz", games: 1, blundersPerGame: 0, accuracy: null }],
  openings: [{ name: "Italian Game (as Black)", games: 1, wins: 0, draws: 0, losses: 1 }],
};

const calls = [];
window.__calls = calls;
async function call(operation, input) {
  calls.push({ operation, input });
  switch (operation) {
    case "status": return { engine: { available: true, path: "/opt/homebrew/bin/stockfish", name: "Stockfish 17" }, settings: { format: 1, chesscomUsername: "Yosef", stockfishPath: "", evalMovetimeMs: 1000, reviewMovetimeMs: 300, multipv: 3, inaccuracy: 10, mistake: 20, blunder: 30 }, analysis: { running: false, gameIndex: 0, gameTotal: 0, positionDone: 0, positionTotal: 0, queued: window.__queued ?? 0 }, import: null };
    case "games.list": return games;
    case "games.analyse-all": window.__reanalysed = true; return { running: true, gameIndex: 0, gameTotal: games.length, positionDone: 0, positionTotal: 0, queued: 0 };
    case "games.analyse-resume": window.__queued = 0; return { running: true, gameIndex: 0, gameTotal: 2, positionDone: 0, positionTotal: 0, queued: 0 };
    case "weaknesses": return report;
    case "engine.reply": return { uci: "e7e5", san: "e5" };
    case "games.review": return { game: { ...games[0], pgn: '[White "Rival"]\n[Black "Yosef"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0' }, review: { accuracy: { w: 100, b: 40 }, plies: [
      { ply: 4, moveNumber: 3, colour: "w", fenBefore: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3", moveSan: "Qh5", moveUci: "d1h5", bestSan: "Nf3", bestUci: "g1f3", evalBefore: { cp: 30 }, evalAfter: { cp: 10 }, winPctBefore: 52, winPctLoss: 2, classification: "good", phase: "opening" },
      { ply: 5, moveNumber: 3, colour: "b", fenBefore: example.fen, moveSan: "Nf6", moveUci: "g8f6", bestSan: "g6", bestUci: "g7g6", evalBefore: { cp: 10 }, evalAfter: { mate: 1 }, winPctBefore: 49, winPctLoss: 49, classification: "blunder", phase: "opening" },
      { ply: 6, moveNumber: 4, colour: "w", fenBefore: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4", moveSan: "Qxf7#", moveUci: "h5f7", bestSan: "Qxf7#", bestUci: "h5f7", evalBefore: { mate: 1 }, evalAfter: { mated: "b" }, winPctBefore: 100, winPctLoss: 0, classification: "best", phase: "opening" },
    ] } };
    default: return null;
  }
}

function button(container, props) {
  const node = document.createElement("button");
  node.className = "host-btn"; node.dataset.variant = props.variant ?? "default";
  node.textContent = props.label; node.disabled = !!props.disabled;
  node.addEventListener("click", () => props.onClick());
  container.append(node);
  return { update(next) { Object.assign(props, next); node.textContent = props.label; node.disabled = !!props.disabled; }, dispose() { node.remove(); } };
}
function badge(container, props) {
  const node = document.createElement("span");
  node.className = "host-badge"; node.textContent = props.text;
  if (props.color) { node.style.color = props.color; node.style.background = `color-mix(in oklab, ${props.color} 15%, transparent)`; }
  container.append(node);
  return { update() {}, dispose() { node.remove(); } };
}

const lifetime = new AbortController();
const ctx = {
  manifest: { id: "chess-coach" },
  signal: lifetime.signal,
  cleanup() {},
  registerView(view) { registry.views.set(view.id, view); return () => {}; },
  registerAction() { return () => {}; },
  placeAction() { return () => {}; },
  refreshActions() {},
  registerSettings(value) { registry.settings = value; return () => {}; },
  registerCodeBlock(renderer) { registry.codeBlocks.set(renderer.language, renderer); return () => {}; },
  registerToolRenderer(renderer) { registry.tools.set(renderer.toolName, renderer); return () => {}; },
  registerQuestionRenderer(renderer) { registry.questions.set(renderer.id, renderer); return () => {}; },
  registerProblemRenderer(renderer) { registry.problems.set(renderer.id, renderer); return () => {}; },
  call,
  onNotification(listener) { window.__notify = listener; return () => {}; },
  onAppEvent() { return () => {}; },
  onResync() { return () => {}; },
  app: { openSettings() {}, openView() {}, openHome() {}, openSession() {}, pathname: () => "/" },
  ui: {
    mountButton: button,
    mountBadge: badge,
    openDialog(props) {
      const host = document.createElement("div"); host.id = "dialog"; document.body.append(host);
      host.append(props.content);
      return { update() {}, dispose() { host.remove(); } };
    },
    mountSettingsRows(container) { container.append("settings rows"); return { update() {}, dispose() {} }; },
    openSurface(props) {
      const host = document.createElement("div"); host.id = "surface"; document.body.append(host);
      const cleanup = typeof props.content === "function" ? props.content(host, lifetime.signal) : host.append(props.content);
      return { update() {}, dispose() { if (typeof cleanup === "function") cleanup(); host.remove(); } };
    },
  },
};

activate(ctx);
const signal = lifetime.signal;
const $ = id => document.getElementById(id);

registry.codeBlocks.get("chess").mount($("chess"), { language: "chess", meta: "", incomplete: false, signal, source: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4\narrows: h5f7:green c4f7\nhighlight: f7\ncaption: Scholar's mate is on" });
registry.codeBlocks.get("chess").mount($("lineblock"), { language: "chess", meta: "", incomplete: false, signal, source: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3\nline: 3...Nf6?? 4.Qxf7#\ncaption: Why 3...Nf6 loses at once" });
registry.codeBlocks.get("pgn").mount($("pgn"), { language: "pgn", meta: "", incomplete: false, signal, source: "start: 3\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6" });
registry.tools.get("chess_engine_eval").mount($("tool"), {
  toolName: "chess_engine_eval", toolCallId: "t", input: {}, state: "output-available", signal,
  output: { fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", score: { mate: 1 }, bestMoveUci: "a1a8", bestMoveSan: "Ra8#", depth: 245, engine: "Stockfish 17", lines: [{ rank: 1, score: { mate: 1 }, pvSan: ["Ra8#"], pvUci: ["a1a8"] }, { rank: 2, score: { cp: 420 }, pvSan: ["h3", "h6", "Ra7"], pvUci: ["h2h3", "h7h6", "a1a7"] }] },
});

const questionStates = [];
window.__questionStates = questionStates;
window.__questionHandle = await registry.questions.get("chess-move").mountAnswerEditor($("question"), {
  input: { question: "White to play", payload: { fen: START } }, chatId: "c", questionId: "q", contractVersion: 1, variant: "teach", signal, active: true,
  answer: { status: "empty" },
  onChange(state) { questionStates.push(state); $("question-state").textContent = JSON.stringify(state); },
});

const lineStates = [];
window.__lineStates = lineStates;
await registry.questions.get("chess-move").mountAnswerEditor($("linequestion"), {
  input: { question: "Defend and continue", payload: { fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3", plies: 3 } }, chatId: "c", questionId: "q2", contractVersion: 1, variant: "teach", signal, active: true,
  answer: { status: "empty" },
  onChange(state) { lineStates.push(state); $("line-state").textContent = JSON.stringify(state); },
});

registry.questions.get("chess-move").mountAnswered($("lineanswered"), {
  input: { question: "Defend", payload: { fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3", plies: 3 } }, chatId: "c", questionId: "q3", contractVersion: 1, variant: "teach", signal,
  answer: { uci: "g8f6", san: "Nf6", line: [{ uci: "g8f6", san: "Nf6" }, { uci: "h5f7", san: "Qxf7#" }] },
  grading: { result: { verdict: "incorrect", moveSan: "Nf6", moveUci: "g8f6", classification: "blunder", winPctLoss: 100, bestMoveSan: "g6", bestMoveUci: "g7g6", bestLine: "3... g6 4. Qf3 Nf6", refutation: "", evalBefore: "+0.30", evalAfter: "1-0# (Black is checkmated)", engine: "Stockfish 17", firstError: 0,
    line: [{ ply: 0, colour: "b", san: "Nf6", uci: "g8f6", classification: "blunder", winPctLoss: 100, bestSan: "g6", bestUci: "g7g6" }, { ply: 1, colour: "w", san: "Qxf7#", uci: "h5f7", classification: "best", winPctLoss: 0, bestSan: "Qxf7#", bestUci: "h5f7" }] } },
});

registry.questions.get("chess-move").mountAnswered($("answered"), {
  input: { question: "White to play and mate", payload: { fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1" } }, chatId: "c", questionId: "q", contractVersion: 1, variant: "teach", signal,
  answer: { uci: "h2h3", san: "h3" },
  grading: { result: { verdict: "incorrect", moveSan: "h3", moveUci: "h2h3", classification: "blunder", winPctLoss: 61.2, bestMoveSan: "Ra8#", bestMoveUci: "a1a8", bestLine: "1. Ra8#", refutation: "1... h6", evalBefore: "M1", evalAfter: "+4.10 (White is winning)", engine: "Stockfish 17" } },
});

const problemStates = [];
window.__problemStates = problemStates;
await registry.problems.get("chess-position").mountSubmissionEditor($("problem"), {
  input: { statement: "Play the opening", mode: "composition", modelSolution: "", payload: { fen: START, maxPlies: 2 } }, chatId: "c", contractVersion: 1, problemId: "p", signal, active: true,
  submission: { status: "empty" },
  onChange(state) { problemStates.push(state); $("problem-state").textContent = JSON.stringify(state); },
});

registry.views.get("games").mount($("view"), signal);
registry.settings($("settings"), signal);
window.__ready = true;
