import { join } from "node:path";
import { paths, readJson, writeJson } from "@avs/core";
import type { PipelineEntry } from "@avs/shared";

/**
 * Pipeline of the sales unit: partners, directories, public requests and businesses with status and next step. It
 * belongs to the shell; sales changes it only through its answer.
 */

export const STATUS = ["new", "qualified", "contacted", "replied", "conversation", "pilot", "customer", "rejected", "resting"];
/** The way to the customer; rejected and resting end an entry. */
const PROGRESS = STATUS.slice(0, 7);
/** These need a next step. */
const OPEN = ["qualified", "contacted", "replied", "conversation", "pilot"];

export type Pipeline = Record<string, PipelineEntry>;
export interface NewEntry {
  id: string;
  name: string;
  source: string;
  contact_way: string;
  allowed_because: string;
  status: string;
  next_step?: string | null;
  due?: string | null;
  note?: string | null;
  evidence?: string | null;
}

const file = () => join(paths.state, "sales_pipeline.json");
export const pipeline = (): Pipeline => readJson<Pipeline>(file(), {});
const rank = (status: string) => PROGRESS.indexOf(status);

const isDate = (text: string | null | undefined) => {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(text + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
};

/** Reason why an entry is not taken over, or null. */
function invalid(e: NewEntry, old: Partial<PipelineEntry>, day: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(e.id)) return "id only of lower-case letters, digits and hyphens";
  if (!/^https?:\/\//.test(e.source)) return "source needs a link";
  if ([...OPEN, "customer"].includes(e.status) && !(e.contact_way.trim() && e.allowed_because.trim())) {
    return 'from "qualified" on it needs contact_way and allowed_because';
  }
  if (OPEN.includes(e.status)) {
    if (!(e.next_step ?? "").trim() || !isDate(e.due)) return `for ${e.status} it needs next_step and due as YYYY-MM-DD`;
    if ((e.due as string) < day) return "due is in the past";
  }
  if (rank(e.status) >= rank("replied") && !(e.evidence || old.evidence)) {
    return 'from "replied" on it needs a evidence (mail id, link or verbatim quote)';
  }
  return null;
}

/** Takes over the valid entries. Returns [number of changed entries, notes]. */
export function updatePipeline(entries: NewEntry[], day: string): [number, string[]] {
  const p = pipeline();
  const notes: string[] = [];
  let changed = 0;
  for (const e of entries) {
    const old: Partial<PipelineEntry> = p[e.id] ?? {};
    const problem = invalid(e, old, day);
    if (problem) {
      notes.push(`Pipeline entry ${e.id || e.name} not taken over: ${problem}.`);
      continue;
    }
    const next: Record<string, unknown> = { name: e.name, source: e.source, contact_way: e.contact_way, allowed_because: e.allowed_because,
      status: e.status, next_step: e.next_step ?? null, due: e.due ?? null };
    next.evidence = e.evidence || old.evidence || null;
    next.highest = [old.highest ?? "new", e.status].reduce((a, b) => (rank(b) > rank(a) ? b : a));
    const history = [...(old.history ?? [])];
    if (e.note) history.push({ day, status: e.status, note: e.note });
    const oldRecord = old as Record<string, unknown>;
    if (Object.entries(next).some(([k, v]) => oldRecord[k] !== v) || history.length > (old.history ?? []).length) changed++;
    p[e.id] = { ...next, since: old.since ?? day, changed: day, history } as PipelineEntry;
  }
  writeJson(file(), p);
  return [changed, notes];
}

export interface PipelineMetrics {
  businesses: number;
  qualified: number;
  contacted: number;
  replies: number;
  conversations: number;
  pilots: number;
  customers: number;
  overdue: number;
}

/** Counts every business by the furthest stage it reached; overdue are open entries whose next step was due before today. */
export function metrics(p: Pipeline, day: string): PipelineMetrics {
  const reached = (s: string) => Object.values(p).filter((e) => rank(e.highest ?? "new") >= rank(s)).length;
  return { businesses: Object.keys(p).length, qualified: reached("qualified"), contacted: reached("contacted"), replies: reached("replied"),
    conversations: reached("conversation"), pilots: reached("pilot"), customers: reached("customer"),
    overdue: Object.values(p).filter((e) => OPEN.includes(e.status) && (e.due || day) < day).length };
}

export function numbersText(k: PipelineMetrics): string {
  return `${k.businesses} entries, ${k.qualified} qualified, ${k.contacted} contacted, ${k.replies} replies, `
    + `${k.conversations} conversations, ${k.pilots} pilots, ${k.customers} customers, ${k.overdue} overdue`;
}

export function dueEntries(p: Pipeline, day: string): PipelineEntry[] {
  return Object.values(p).filter((e) => OPEN.includes(e.status) && (e.due || "9999") <= day);
}
