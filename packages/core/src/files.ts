import { appendFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

/** Creates a lock that names this process; false if there is one already. A link, because it is there with its content in one step: a crash never leaves one that names nobody. */
function locked(lock: string): boolean {
  try {
    symlinkSync(String(process.pid), lock);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  }
}

/** A paused process still owns its lock. Workers share a PID, and a reused PID must be treated as live if in doubt. */
function leftBehind(lock: string): boolean {
  try {
    const pid = Number(readlinkSync(lock));
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
    process.kill(pid, 0); // only asks whether it runs
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Recheck under a guard before removing a dead owner's lock. A guard left by a crash needs the same protection. */
function cleanLock(lock: string): void {
  for (let target = lock; leftBehind(target); target += ".left") {
    const guard = target + ".left";
    if (!locked(guard)) continue;
    try {
      if (leftBehind(target)) rmSync(target, { force: true });
    } finally {
      rmSync(guard, { force: true });
    }
    return;
  }
}

/**
 * Runs body while no other process of this installation runs one for the same file: for reading a file and writing it
 * back when HQ and the service both change it. body must be short and synchronous and not call alone() itself.
 */
export function alone<T>(path: string, body: () => T): T {
  const lock = path + ".lock";
  for (const end = Date.now() + 5_000; !locked(lock);) {
    if (Date.now() > end) throw new Error(`${path} is in use by another process`);
    cleanLock(lock);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  try {
    return body();
  } finally {
    rmSync(lock, { force: true });
  }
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
