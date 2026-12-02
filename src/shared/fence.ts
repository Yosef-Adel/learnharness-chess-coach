/** Parsing for the ```chess and ```pgn fenced blocks. Pure and tested. */
import { Chess } from "chess.js";
import { checkFen } from "./chess-core.ts";

/** "21...Rd2+ 22.Bxd2 Bxd2" → ["Rd2+", "Bxd2", "Bxd2"]; drops move numbers, results and annotations. */
export function splitSan(text: string): string[] {
  return text
    .replace(/\{[^}]*\}/g, " ")
    .split(/\s+/)
    .map(token => token.replace(/^\d+\.(\.\.)?/, "").replace(/[!?]+$/, "").trim())
    .filter(token => token && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token) && !/^\d+\.+$/.test(token))
    .slice(0, 40);
}

export interface ChessFence {
  fen: string;
  /** SAN moves to step through from `fen` (move numbers stripped). Empty for a static diagram. */
  line: string[];
  arrows: string[];
  highlights: string[];
  orientation?: "white" | "black";
  caption?: string;
}

export type FenceResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseChessFence(source: string): FenceResult<ChessFence> {
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const first = lines.shift();
  if (!first) return { ok: false, error: "The chess block is empty. Put a FEN on the first line." };
  const fen = first.replace(/^fen:\s*/i, "");
  const check = checkFen(fen);
  if (!check.ok) return { ok: false, error: `Invalid FEN: ${check.error}` };
  const value: ChessFence = { fen, line: [], arrows: [], highlights: [] };
  for (const line of lines) {
    const match = /^([a-z]+)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const rest = match[2]!.trim();
    if (key === "arrows" || key === "arrow") value.arrows.push(...rest.split(/[\s,]+/).filter(Boolean));
    else if (key === "highlight" || key === "highlights") value.highlights.push(...rest.split(/[\s,]+/).filter(token => /^[a-h][1-8]$/i.test(token)).map(token => token.toLowerCase()));
    else if (key === "orientation" && /^(white|black)$/i.test(rest)) value.orientation = rest.toLowerCase() as "white" | "black";
    else if (key === "caption") value.caption = rest.slice(0, 300);
    else if (key === "line" || key === "moves") value.line.push(...splitSan(rest));
  }
  if (value.line.length) {
    const chess = new Chess(fen);
    for (const [index, san] of value.line.entries()) {
      try { chess.move(san); }
      catch { return { ok: false, error: `Move ${index + 1} of the line ("${san}") is not legal here.` }; }
    }
  }
  return { ok: true, value };
}

export interface PgnFence {
  pgn: string;
  start?: number;
  orientation?: "white" | "black";
  caption?: string;
}

export function parsePgnFence(source: string): PgnFence {
  const out: string[] = [];
  const fence: PgnFence = { pgn: "" };
  for (const line of source.split(/\r?\n/)) {
    const option = /^\s*(start|orientation|caption)\s*:\s*(.*)$/i.exec(line);
    if (option && !line.trim().startsWith("[")) {
      const key = option[1]!.toLowerCase();
      const value = option[2]!.trim();
      if (key === "start" && /^\d+$/.test(value)) fence.start = Number(value);
      else if (key === "orientation" && /^(white|black)$/i.test(value)) fence.orientation = value.toLowerCase() as "white" | "black";
      else if (key === "caption") fence.caption = value.slice(0, 300);
      continue;
    }
    out.push(line);
  }
  fence.pgn = out.join("\n").trim();
  return fence;
}
