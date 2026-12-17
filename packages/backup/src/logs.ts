import { spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { addDays, paths, strftime } from "@avs/core";

/** A block's log folder: named by its start, for example 20311102-143005 or 20311102-143005-sales-codex. */
const BLOCK = /^(\d{6})\d{2}-\d{6}/;

/** The Codex thread a block worked in (its first event starts it), with `reading` only if the block left a total. */
function codexThread(dir: string, reading = false): string | null {
  try {
    const file = (name: string) => {
      const path = join(dir, name);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return null; // a block need not have events or a reading
      if (!stat.isFile()) throw new Error("Expected a regular file");
      return path;
    };
    const events = file("events.jsonl");
    if (!events) return null;
    const fd = openSync(events, "r");
    const buf = Buffer.alloc(8192);
    let line: string;
    try {
      line = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8").split("\n")[0];
    } finally {
      closeSync(fd);
    }
    let first: { type?: string; thread_id?: unknown };
    try {
      first = JSON.parse(line);
    } catch {
      return null; // HQ also ignores unrecognised first events
    }
    if (first?.type !== "thread.started" || typeof first.thread_id !== "string") return null;
    if (reading) {
      const outcome = file("outcome.json");
      if (!outcome) return null;
      const input: unknown = JSON.parse(readFileSync(outcome, "utf8"))?.usage?.input_tokens;
      if (typeof input !== "number" || !Number.isFinite(input) || input <= 0) return null;
    }
    return first.thread_id;
  } catch {
    // Avoid including fragments of private log files in a backup notification.
    throw new Error("Could not inspect the block logs. No months were packed.");
  }
}

/**
 * Codex reports a running total per thread. Keep one earlier reading so HQ and the weekly cap can subtract it
 * from the next total. A thread is still needed if a block follows the cutoff or an agent can resume it.
 */
function lastReadings(dir: string, blocks: string[], before: string, going: string[]): Set<string> {
  const old = (b: string) => (BLOCK.exec(b)?.[1] ?? before) < before;
  const kept = new Set<string>();
  const candidates = blocks.filter(old).sort().reverse();
  if (!candidates.length) return kept;
  const goesOn = new Set([...going, ...blocks.filter((b) => !old(b)).map((b) => codexThread(join(dir, b)))]);
  for (const b of candidates) {
    const thread = codexThread(join(dir, b), true);
    if (thread && goesOn.delete(thread)) kept.add(b);
  }
  return kept;
}

/**
 * Block logs of a month that ended more than `days` ago go into logs/archive/<YYYY-MM>.tar.gz and leave the log folder,
 * so it does not grow forever; nothing is lost. A Codex conversation that goes on keeps its last reading in the log
 * folder; `going` names, by log folder, the conversations the agents can still resume. Returns the months it packed.
 */
export function packOldLogs(days = 30, nowTime = new Date(), root = paths.logs, going: Record<string, string[]> = {}): string[] {
  if (!root) return [];
  root = resolve(root);
  const source = lstatSync(root, { throwIfNoEntry: false });
  if (!source) return [];
  if (!source.isDirectory()) throw new Error("The log root must be a directory.");
  const archive = join(root, "archive");
  const target = lstatSync(archive, { throwIfNoEntry: false });
  if (target && !target.isDirectory()) throw new Error("The log archive must be a directory.");
  const before = strftime(addDays(nowTime, -days), "%Y%m");
  const months: Record<string, string[]> = {};
  const take = (rel: string, name: string) => {
    const m = BLOCK.exec(name);
    if (m && m[1] < before && lstatSync(join(root, rel)).isDirectory()) (months[m[1]] ??= []).push(rel);
  };
  for (const name of readdirSync(root)) {
    if (name === "archive" || !lstatSync(join(root, name)).isDirectory()) continue;
    if (BLOCK.test(name)) take(name, name);
    else {
      const blocks = readdirSync(join(root, name), { withFileTypes: true }).filter((e) => e.isDirectory() && BLOCK.test(e.name)).map((e) => e.name);
      const kept = lastReadings(join(root, name), blocks, before, Object.hasOwn(going, name) ? going[name] : []);
      for (const block of blocks) if (!kept.has(block)) take(join(name, block), block);
    }
  }
  const packed: string[] = [];
  for (const [month, dirs] of Object.entries(months).sort()) {
    mkdirSync(archive, { recursive: true });
    const label = `${month.slice(0, 4)}-${month.slice(4)}`;
    let file = join(archive, `${label}.tar.gz`);
    for (let i = 2; lstatSync(file, { throwIfNoEntry: false }); i++) file = join(archive, `${label}-${i}.tar.gz`);
    // A leading dash can be an option, and bsdtar treats @name as another archive even after --.
    const entries = dirs.map((d) => /^[-@]/.test(d) ? "./" + d : d);
    const p = spawnSync("tar", ["-czf", file, "-C", root, ...entries]);
    if (p.status !== 0 || !existsSync(file)) throw new Error(`Packing the logs of ${label} failed: ${String(p.stderr).slice(-200)}`);
    for (const d of dirs) rmSync(join(root, d), { recursive: true, force: true });
    packed.push(label);
  }
  return packed;
}
