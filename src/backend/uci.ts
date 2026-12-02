/** Pure UCI protocol parsing. No process handling here. */

export interface UciInfo {
  depth?: number;
  multipv: number;
  /** Side-to-move perspective, exactly as the engine reports it. */
  cp?: number;
  mate?: number;
  pv: string[];
  bound?: "lower" | "upper";
}

/** Parse one `info ...` line. Returns null for lines without a score or PV (currmove, string, etc.). */
export function parseInfoLine(line: string): UciInfo | null {
  if (!line.startsWith("info ")) return null;
  const tokens = line.trim().split(/\s+/);
  const info: UciInfo = { multipv: 1, pv: [] };
  let hasScore = false;
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index];
    switch (token) {
      case "depth":
        info.depth = toInt(tokens[++index]);
        break;
      case "multipv":
        info.multipv = toInt(tokens[++index]) ?? 1;
        break;
      case "score": {
        const kind = tokens[++index];
        const value = toInt(tokens[++index]);
        if (value === undefined) break;
        if (kind === "cp") { info.cp = value; hasScore = true; }
        else if (kind === "mate") { info.mate = value; hasScore = true; }
        const next = tokens[index + 1];
        if (next === "lowerbound" || next === "upperbound") {
          info.bound = next === "lowerbound" ? "lower" : "upper";
          index++;
        }
        break;
      }
      case "pv":
        info.pv = tokens.slice(index + 1).filter(move => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move));
        index = tokens.length;
        break;
      case "string":
        return null;
      default:
        break;
    }
  }
  return hasScore && info.pv.length > 0 ? info : null;
}

/** Parse `bestmove e2e4 ponder e7e5`. Returns null for anything else; "(none)" when there is no legal move. */
export function parseBestMove(line: string): { bestMove: string | null } | null {
  const match = /^bestmove\s+(\S+)/.exec(line.trim());
  if (!match) return null;
  return { bestMove: match[1] === "(none)" ? null : match[1]! };
}

function toInt(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Keep the latest exact (non-bound) line for each multipv slot.
 * Engines emit many info lines while searching; the last exact one per slot wins.
 */
export class InfoCollector {
  private readonly lines = new Map<number, UciInfo>();

  accept(line: string): void {
    const info = parseInfoLine(line);
    if (!info || info.bound) return;
    const previous = this.lines.get(info.multipv);
    if (!previous || (info.depth ?? 0) >= (previous.depth ?? 0)) this.lines.set(info.multipv, info);
  }

  result(): UciInfo[] {
    return [...this.lines.values()].sort((left, right) => left.multipv - right.multipv);
  }
}
