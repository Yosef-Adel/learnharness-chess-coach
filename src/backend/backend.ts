import type { PluginBackendContext } from "learnharness-plugin-api";
import {
  PRACTICE_INSTRUCTIONS, PROBER_INSTRUCTIONS, TEACHER_INSTRUCTIONS, problemDefinition, questionDefinition,
  type ChessMoveAnswer, type ChessMovePayload, type ChessPositionPayload, type ChessPositionSubmission,
} from "../shared/contract.ts";
import { checkFen } from "../shared/chess-core.ts";
import { gradeMove, processLine, validateAnswerMove, validateLine, validatePosition } from "./grading.ts";
import { ChessService, errorMessage } from "./service.ts";
import { JsonStore } from "./store.ts";
import { createTools } from "./tools.ts";

export function activate(ctx: PluginBackendContext): () => void {
  const service = new ChessService(new JsonStore(ctx.dataDirectory), (topic, data) => {
    if (!ctx.signal.aborted) ctx.events.emit(topic, data);
  }, ctx.signal);
  const unregister: (() => void)[] = [];
  const scoped = (signal: AbortSignal) => AbortSignal.any([signal, ctx.signal]);

  unregister.push(ctx.registerInstructions({ agents: ["prober"], text: PROBER_INSTRUCTIONS }));
  unregister.push(ctx.registerInstructions({ agents: ["teacher"], text: TEACHER_INSTRUCTIONS }));
  unregister.push(ctx.registerInstructions({ agents: ["practice"], text: PRACTICE_INSTRUCTIONS }));
  unregister.push(ctx.registerTools({
    agents: ["prober", "teacher", "practice"],
    create: context => createTools(service, ctx.signal, context),
  }));

  unregister.push(ctx.registerQuestionType({
    ...questionDefinition,
    validateQuestion: context => validatePosition((context.input.payload as unknown as ChessMovePayload).fen),
    validateAnswer: context => validateAnswerMove(context.input.payload as unknown as ChessMovePayload, context.answer as unknown as ChessMoveAnswer),
    gradeAnswer: async context => {
      const grade = await gradeMove(service, context.input.payload as unknown as ChessMovePayload, context.answer as unknown as ChessMoveAnswer, scoped(context.signal));
      return JSON.parse(JSON.stringify(grade));
    },
  }));

  unregister.push(ctx.registerProblemType({
    ...problemDefinition,
    validateProblem: context => validatePosition((context.input.payload as unknown as ChessPositionPayload).fen),
    validateSubmission: context => validateLine(context.input.payload as unknown as ChessPositionPayload, context.submission as unknown as ChessPositionSubmission),
    processSubmission: async context => {
      const result = await processLine(service, context.input.payload as unknown as ChessPositionPayload, context.submission as unknown as ChessPositionSubmission, scoped(context.signal));
      return { ...result, learnerMoves: result.learnerMoves.map(move => ({ ...move })) };
    },
  }));

  /* -------- frontend bridge. Every handler validates its input. */
  const handle = (name: string, handler: (input: Record<string, unknown>) => unknown) => {
    unregister.push(ctx.handle(name, async (input: unknown) => {
      const record = input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
      try { return await handler(record); }
      catch (error) { throw new Error(errorMessage(error)); }
    }));
  };
  const fenOf = (input: Record<string, unknown>) => {
    const check = checkFen(input.fen);
    if (!check.ok) throw new Error(`Invalid FEN: ${check.error}`);
    return (input.fen as string).trim();
  };
  const ids = (value: unknown) => {
    if (!Array.isArray(value) || value.length > 5000 || !value.every(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id))) throw new Error("Invalid game ids.");
    return value as string[];
  };

  handle("status", () => ({
    engine: service.engineStatus(), settings: service.getSettings(), analysis: service.analysisStatus(),
    import: service.importStatus(), libraryRange: service.libraryRange(),
  }));
  handle("settings.save", input => ({ settings: service.saveSettings(input.patch), engine: service.engineStatus() }));
  handle("engine.test", () => service.testEngine());
  handle("engine.reply", input => service.reply(fenOf(input), ctx.signal));
  handle("engine.eval", input => service.evaluate(fenOf(input), { multipv: 3 }, ctx.signal));
  handle("games.list", () => service.summaries());
  handle("games.preview", () => service.previewImport());
  handle("games.import", input => {
    if ("months" in input) throw new Error("games.import takes no options; the import-since setting decides the range.");
    return service.importGames();
  });
  handle("games.import-cancel", () => { service.cancelImport(); return true; });
  handle("games.analyse", input => service.startAnalysis(ids(input.ids)));
  handle("games.analyse-cancel", () => { service.cancelAnalysis(); return true; });
  handle("games.analyse-resume", () => service.resumeAnalysis());
  handle("games.analyse-all", () => service.reanalyseAll());
  handle("games.review", input => {
    const [id] = ids([input.id]);
    const game = service.game(id!);
    if (!game) throw new Error("Game not found.");
    return { game, review: service.readReview(id!) };
  });
  handle("weaknesses", input => service.weaknesses({
    ...(typeof input.timeClass === "string" && input.timeClass ? { timeClass: input.timeClass } : {}),
  }));

  const dispose = () => {
    for (const fn of unregister.splice(0).reverse()) { try { fn(); } catch { /* keep disposing */ } }
    service.dispose();
  };
  ctx.cleanup(dispose);
  return dispose;
}
