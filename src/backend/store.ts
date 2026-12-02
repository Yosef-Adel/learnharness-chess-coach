/** Plugin-owned JSON files under ctx.dataDirectory, written atomically. */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

export const STORE_FORMAT = 1;

export class JsonStore {
  constructor(private readonly root: string) {}

  resolve(...segments: string[]): string {
    for (const segment of segments) {
      if (!/^[A-Za-z0-9._-]{1,160}$/.test(segment) || segment === "." || segment === "..") throw new Error(`Unsafe data path segment: ${segment}`);
    }
    return path.join(this.root, ...segments);
  }

  read<T>(...segments: string[]): T | null {
    const file = this.resolve(...segments);
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    const value = JSON.parse(text) as { format?: number };
    if (typeof value?.format === "number" && value.format > STORE_FORMAT) {
      throw new Error(`${segments.join("/")} was written by a newer Chess Coach (format ${value.format}). Update the plugin.`);
    }
    return value as T;
  }

  write(value: unknown, ...segments: string[]): void {
    const file = this.resolve(...segments);
    const existing = this.peekFormat(file);
    if (existing !== null && existing > STORE_FORMAT) throw new Error(`Refusing to overwrite ${segments.join("/")} written by a newer Chess Coach.`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(value), "utf8");
    try { fs.renameSync(temp, file); }
    catch (error) { try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ } throw error; }
  }

  list(...segments: string[]): string[] {
    try { return fs.readdirSync(this.resolve(...segments)).filter(name => !name.endsWith(".tmp")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }

  exists(...segments: string[]): boolean {
    return fs.existsSync(this.resolve(...segments));
  }

  remove(...segments: string[]): void {
    fs.rmSync(this.resolve(...segments), { force: true });
  }

  private peekFormat(file: string): number | null {
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8")) as { format?: unknown };
      return typeof value?.format === "number" ? value.format : null;
    } catch { return null; }
  }
}
