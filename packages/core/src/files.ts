import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

/** The file operations that tests may replace (for example to make a rename or a write fail). */
export const fileOps = { rename: renameSync, writeJson: atomicWriteJson };

/**
 * Writes JSON atomically: into its own temporary file next to the target, then renamed. Two writes at the same time
 * use separate temporary files, and a failed rename leaves the old content and no temporary file behind.
 */
export function writeJson(path: string, data: unknown): void {
  fileOps.writeJson(path, data);
}

function atomicWriteJson(path: string, data: unknown): void {
  const tmp = join(dirname(path), `${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
    fileOps.rename(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** JSON from a file, or the default if the file does not exist. Invalid JSON throws, as it is a broken state. */
export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** The text of a file, or "" if it does not exist. */
export function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** The lines of a file without the empty ones, as in Python's splitlines. */
export function lines(text: string): string[] {
  return text.split(/\r\n|\r|\n/).filter((_, i, all) => i < all.length - 1 || all[i] !== "");
}

/** Every JSON object of a JSONL file; empty lines are skipped, broken lines throw unless tolerant. */
export function readJsonLines<T>(path: string, tolerant = false): T[] {
  const out: T[] = [];
  for (const line of lines(readText(path))) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch (e) {
      if (!tolerant) throw e;
    }
  }
  return out;
}

export function appendJsonLine(path: string, entry: unknown): void {
  appendFileSync(path, JSON.stringify(entry) + "\n");
}

export function writeJsonLines(path: string, entries: unknown[]): void {
  writeFileSync(path, entries.map((e) => JSON.stringify(e) + "\n").join(""));
}

export function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}
