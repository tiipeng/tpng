import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { addDays, isoLocal, parseIso, paths, readJson, strftime } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import type { UnitConfig } from "@avs/shared";
import { config } from "../agents/ceo/settings.js";
import { dayTime, short } from "./text.js";

// Token use of the CEO's and the units' blocks, from their outcome.json and event logs, for HQ.
// Codex reports a thread's use cumulatively: a block's own use is the difference to the thread's previous block.

/** What a finished block reported; it never changes, so it is read once. */
interface Reported {
  thread: string | null;
  cumulative: boolean;
  input: number;
  cached: number;
  output: number;
}

/** Where a finished block worked and how many steps it took; read once, only for blocks in the window asked for. */
interface Scanned {
  project: string | null;
  steps: number;
}

const reported = new Map<string, Reported>();
const scanned = new Map<string, Scanned>();

const BLOCK = /^\d{8}-\d{6}/;
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function head(path: string, size = 8192): string {
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(size);
      return buf.subarray(0, readSync(fd, buf, 0, size, 0)).toString("utf8").split("\n")[0];
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

function reportedOf(dir: string): Reported | null {
  const known = reported.get(dir);
  if (known) return known;
  const outcome = join(dir, "outcome.json");
  if (!existsSync(outcome)) return null; // still running
  const u = readJson<{ usage?: Record<string, unknown> | null }>(outcome, {}).usage ?? {};
  let thread: string | null = null;
  let cumulative = false;
  try {
    const e = JSON.parse(head(join(dir, "events.jsonl"))) as Record<string, unknown>;
    if (e.type === "thread.started" && typeof e.thread_id === "string") [thread, cumulative] = [e.thread_id, true];
    else if (typeof e.session_id === "string") thread = e.session_id;
  } catch {
    // no events
  }
  const r = { thread, cumulative, input: num(u.input_tokens), cached: num(u.cached_input_tokens), output: num(u.output_tokens) };
  reported.set(dir, r);
  return r;
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function scannedOf(dir: string, root: string): Scanned {
  const known = scanned.get(dir);
  if (known) return known;
  let text = "";
  try {
    text = readFileSync(join(dir, "events.jsonl"), "utf8");
  } catch {
    // no events
  }
  const counts = new Map<string, number>();
  const prefix = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/([A-Za-z0-9][A-Za-z0-9._-]*)";
  for (const m of text.matchAll(new RegExp(prefix, "g"))) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  // only a folder that exists: a path at the end of a sentence would otherwise count with its full stop
  const project = [...counts].sort((a, b) => b[1] - a[1]).find(([name]) => isFolder(join(root, name)))?.[0] ?? null;
  const s = { project, steps: text.split('"type":"item.completed"').length - 1 };
  scanned.set(dir, s);
  return s;
}

export interface UsageBlock {
  who: string;
  id: string;
  input: number;
  cached: number;
  output: number;
  project: string | null;
  steps: number;
}

/** Every unit in the configuration, also one the founder removed: its blocks were used, and the weekly cap counts them. */
function everyUnit(): Record<string, UnitConfig> {
  const units: Record<string, UnitConfig> = {};
  for (const [name, unit] of Object.entries(config().units ?? {})) {
    if (!name.startsWith("_") && typeof unit === "object") units[name] = unit;
  }
  return units;
}

/** The own use of every finished block of the CEO and the units that started on or after the day `since` (YYYYMMDD). */
export function usageBlocks(since: string): UsageBlock[] {
  const root = companyProjects.root();
  const out: UsageBlock[] = [];
  for (const who of ["ceo", ...Object.keys(everyUnit())]) {
    const dir = join(paths.logs, who);
    if (!existsSync(dir)) continue;
    for (const [id, own] of ownUses(dir)) {
      if (id.slice(0, 8) < since) continue;
      if (!own.input && !own.output) continue;
      out.push({ who, id, ...own, ...scannedOf(join(dir, id), root) });
    }
  }
  return out;
}

type Own = Pick<Reported, "input" | "cached" | "output">;

/** Every finished block of one person's log folder with its own use, oldest first, up to the block `until` if given. */
function ownUses(dir: string, until?: string): [string, Own][] {
  const out: [string, Own][] = [];
  const last = new Map<string, Reported>();
  for (const id of readdirSync(dir).filter((b) => BLOCK.test(b)).sort()) {
    if (until && id > until) break;
    const r = reportedOf(join(dir, id));
    if (!r) continue;
    const before = r.cumulative && r.thread ? last.get(r.thread) : undefined;
    if (r.cumulative && r.thread && r.input > 0) last.set(r.thread, r);
    // a block without a reading (0) leaves the thread's last reading; a smaller one means a new count
    const own = before && r.input >= before.input
      ? { input: r.input - before.input, cached: r.cached - before.cached, output: r.output - before.output } : r;
    out.push([id, { input: own.input, cached: Math.max(0, own.cached), output: Math.max(0, own.output) }]);
  }
  return out;
}

/** One block's own use (not the running total of its conversation), or null while it runs or without a reading. */
export function blockUsage(who: string, id: string): Own | null {
  const dir = join(paths.logs, who);
  if (!existsSync(dir)) return null;
  const own = ownUses(dir, id).find(([b]) => b === id)?.[1];
  return own && (own.input || own.output) ? own : null;
}

interface Sum {
  tokens: number;
  fresh: number;
  blocks: number;
}

const add = (s: Sum, b: UsageBlock): void => {
  s.tokens += b.input + b.output;
  s.fresh += b.input - b.cached + b.output;
  s.blocks += 1;
};
const empty = (): Sum => ({ tokens: 0, fresh: 0, blocks: 0 });

/** Who used how many tokens, for what project, on which day, and the largest blocks, over the last `days` days. */
export function usageView(days: number): Record<string, unknown> {
  const n = [1, 7, 30].includes(days) ? days : 7;
  const since = strftime(addDays(new Date(), -(n - 1)), "%Y%m%d");
  const blocks = usageBlocks(since);
  const units = everyUnit();
  const nameOf = (who: string): string => (who === "ceo" ? "CEO" : units[who]?.person || units[who]?.title || who);
  const products = new Map(Object.entries(readJson<Record<string, string>>(companyProjects.registry(), {})).map(([name, f]) => [basename(f), name]));
  const projectName = (p: string | null): string | null => (p ? products.get(p) ?? p : null);

  const total = empty();
  const people = new Map<string, Sum>();
  const projects = new Map<string, Sum & { by: Map<string, number> }>();
  const perDay = new Map<string, number>();
  for (const b of blocks) {
    add(total, b);
    if (!people.has(b.who)) people.set(b.who, empty());
    add(people.get(b.who)!, b);
    const p = b.project ?? "";
    if (!projects.has(p)) projects.set(p, { ...empty(), by: new Map() });
    const pr = projects.get(p)!;
    add(pr, b);
    pr.by.set(b.who, (pr.by.get(b.who) ?? 0) + b.input + b.output);
    const day = b.id.slice(0, 8);
    perDay.set(day, (perDay.get(day) ?? 0) + b.input + b.output);
  }
  const share = (s: Sum) => (total.tokens ? Math.round((1000 * s.tokens) / total.tokens) / 10 : 0);
  const byTokens = <T extends { tokens: number }>(a: T, b: T) => b.tokens - a.tokens;
  const start = (id: string) => parseIso(`${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}`);
  return {
    days: n,
    ...total,
    people: [...people].map(([who, s]) => ({ id: who, name: nameOf(who), ...s, share: share(s) })).sort(byTokens),
    projects: [...projects].map(([p, s]) => ({
      project: p || null, name: projectName(p || null), tokens: s.tokens, fresh: s.fresh, blocks: s.blocks, share: share(s),
      by: [...s.by].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([who, tokens]) => ({ name: nameOf(who), tokens })),
    })).sort(byTokens),
    per_day: Array.from({ length: n }, (_, i) => strftime(addDays(new Date(), i - (n - 1)), "%Y%m%d"))
      .map((d) => ({ day: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, tokens: perDay.get(d) ?? 0 })),
    biggest: [...blocks].sort((a, b) => b.input + b.output - (a.input + a.output)).slice(0, 8).map((b) => ({
      who: b.who, name: nameOf(b.who), id: b.id, t: dayTime(isoLocal(start(b.id))), tokens: b.input + b.output,
      fresh: b.input - b.cached + b.output, steps: b.steps, project: projectName(b.project),
      trigger: short(/^(?:Trigger|Auslöser): (.*)$/m.exec(readPrompt(b.who, b.id))?.[1] ?? "", 120),
    })),
  };
}

function readPrompt(who: string, id: string): string {
  try {
    return readFileSync(join(paths.logs, who, id, "prompt.md"), "utf8");
  } catch {
    return "";
  }
}

/** Forgets what was read; for tests. */
export function forgetUsage(): void {
  reported.clear();
  scanned.clear();
}
