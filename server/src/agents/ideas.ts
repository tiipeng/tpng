import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { paths, readJson, readJsonLines, writeJson } from "@avs/core";
import type { Booking, Idea } from "@avs/shared";
import { isDir } from "./company/project-folder.js";
import { projectPath, projects } from "./plans.js";
import { deliver } from "./units/messages.js";

/**
 * Ideas and the ledger: what the research strand proposes and what the finance strand books.
 *
 * Ideas: research hands in an idea in its answer (field ideas). The shell keeps it in state/ideas.json with a status:
 * new -> started (the founder pressed "Run": a project folder is created and the requirements engineer starts the
 * plan) or waiting (engineering is busy; it starts when the current product is done) or dropped.
 *
 * Ledger: finance books costs and income in its answer (field bookings); the shell appends them to
 * state/ledger.jsonl and sums them up per month for HQ.
 */

export const STATUS = ["new", "waiting", "started", "dropped"] as const;
const FIELDS = ["title", "idea", "who_pays", "why_now", "smallest_test", "expected_revenue", "risks", "evidence_links"] as const;

const ideasFile = () => join(paths.state, "ideas.json");
export const allIdeas = (): Record<string, Idea> => readJson<Record<string, Idea>>(ideasFile(), {});
const saveIdeas = (ideas: Record<string, Idea>) => writeJson(ideasFile(), ideas);

function ident(title: string, ideas: Record<string, Idea>): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "idea";
  let k = base;
  for (let n = 2; k in ideas; n++) k = `${base}-${n}`;
  return k;
}

type Proposal = Partial<Record<(typeof FIELDS)[number], unknown>>;

/** Stores a new idea, or returns null if the same title is already open. */
export function addIdea(source: string, idea: Proposal, nowTime: string): string | null {
  const ideas = allIdeas();
  const id = insertIdea(ideas, source, idea, nowTime);
  if (id) saveIdeas(ideas);
  return id;
}

function insertIdea(ideas: Record<string, Idea>, source: string, idea: Proposal, nowTime: string): string | null {
  const title = String(idea.title ?? "").trim();
  if (!title || Object.values(ideas).some((i) => i.title.toLowerCase() === title.toLowerCase() && ["new", "waiting"].includes(i.status))) {
    return null;
  }
  const k = ident(title, ideas);
  const entry = Object.fromEntries(FIELDS.map((f) => [f, String(idea[f] ?? "").trim()])) as Record<string, string>;
  ideas[k] = { ...entry, source, time: nowTime, status: "new" } as Idea;
  return k;
}

/** The founder decides together with the CEO: the CEO is woken to assess a new idea or project. */
export function askAssessment(from: string, id: string, title: string, onLogFailure?: "warn"): void {
  deliver("shell", "ceo", `New idea from ${from} for the founder: ${title} (id ${id}). Read it in state/ideas.json and give `
    + "your assessment in the field idea_assessments: does it fit our means and goal, what speaks for and against it, would you run it.", true, onLogFailure);
}

/**
 * The folders that are a project of the company already: the ones it runs, and the ones an idea still open brought. Once
 * an idea is started only the company's projects count, so a project that moved may also move back.
 */
export const takenFolders = (): Set<string> => new Set([...Object.values(projects()),
  ...Object.values(allIdeas()).flatMap((i) => (i.project && ["new", "waiting"].includes(i.status) ? [i.project] : []))].map(projectPath));

/** A moved project keeps its original name and notes. A waiting idea already registered its own folder. */
export function availableTitle(title: string, waitingFolder?: string): string | null {
  const matches = Object.entries(projects()).filter(([n]) => n.toLowerCase() === title.toLowerCase());
  if (waitingFolder) return matches.find(([, f]) => projectPath(f) === waitingFolder)?.[0] ?? null;
  if (matches.some(([, f]) => f && isDir(projectPath(f)))) return null;
  return matches[0]?.[0] ?? title;
}

/**
 * The founder brings a project in through HQ: a new one (an idea like research's) or an existing folder.
 * Both wait for the CEO's assessment and the founder's "Run". Returns the id or a reason why not.
 */
export function addProject(title: string, text: string, folder: string | null, nowTime: string): [string | null, string] {
  if (folder !== null && takenFolders().has(projectPath(folder))) return [null, "This folder is already a project of the company."];
  const name = availableTitle(title);
  if (!name) return [null, "The company already has a project with this name."];
  // A previously approved intake can still be waiting for engineering when its folder moves.
  // Keep its place in line, but register the new location only after the founder confirms it.
  const previous = folder && projects()[name];
  const ideas = allIdeas();
  const pending = previous ? Object.entries(ideas).find(([, i]) => i.title === name && i.existing && i.project
    && ["waiting", "new"].includes(i.status) && projectPath(i.project) === projectPath(previous)) : undefined;
  const id = pending?.[0] ?? insertIdea(ideas, "founder", { title: name, idea: text }, nowTime);
  if (!id) return [null, "A project with this title is already open."];
  if (folder && pending) {
    const [, i] = pending;
    ideas[id] = { ...i, project: folder, status: "new", idea: i.idea === text ? text : i.idea + "\n\n" + text,
      ceo_note: undefined, ceo_note_time: undefined };
  } else if (folder !== null) Object.assign(ideas[id], { project: folder, existing: true });
  saveIdeas(ideas);
  try {
    askAssessment("the founder", id, name, "warn");
  } catch (error) {
    // Only undo our own entry. Other work may already have reached the file.
    const current = allIdeas();
    if (JSON.stringify(current[id]) === JSON.stringify(ideas[id])) {
      if (pending) current[id] = pending[1];
      else delete current[id];
      saveIdeas(current);
    }
    throw error;
  }
  return [id, "ok"];
}

export function putIdea(k: string, fields: Partial<Idea>): Idea {
  const ideas = allIdeas();
  Object.assign(ideas[k], fields);
  saveIdeas(ideas);
  return ideas[k];
}

/** The idea as a document for the requirements engineer (docs/IDEA.md in the new project). */
export function ideaText(i: Idea): string {
  const parts: [string, keyof Idea][] = [["Idea", "idea"], ["Who pays", "who_pays"], ["Why now", "why_now"],
    ["Smallest test", "smallest_test"], ["Expected revenue", "expected_revenue"], ["Risks", "risks"], ["Evidence", "evidence_links"]];
  return `# ${i.title}\n\nProposed by research on ${i.time.slice(0, 10)}; the founder chose to execute it.\n\n`
    + parts.filter(([, f]) => i[f]).map(([t, f]) => `## ${t}\n${i[f]}`).join("\n\n") + "\n";
}

const ledgerFile = () => join(paths.state, "ledger.jsonl");
export const bookings = (): Booking[] => readJsonLines<Booking>(ledgerFile(), true);

/** Appends a booking unless the same one (date, kind, amount, what) is already there. True if booked. */
export function book(source: string, b: Record<string, unknown>, nowTime: string): boolean {
  const amount = Math.round(Number(b.amount) * 100) / 100;
  const date = String(b.date);
  if (b.amount === null || b.amount === undefined || typeof b.amount === "boolean" || !Number.isFinite(amount)
    || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(date + "T00:00:00Z").getTime())
    || new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) return false;
  if (!["income", "expense"].includes(b.kind as string) || amount < 0) return false;
  const entry = {
    date, kind: b.kind as "income" | "expense", amount, currency: String(b.currency || "EUR").toUpperCase().slice(0, 3),
    what: String(b.what ?? "").trim().slice(0, 200), evidence: String(b.evidence ?? "").trim().slice(0, 300),
    recurring: ["monthly", "yearly"].includes(b.recurring as string) ? (b.recurring as "monthly" | "yearly") : null,
  };
  const key = (e: { date: string; kind: string; amount: number; what: string }) => `${e.date}|${e.kind}|${e.amount}|${e.what.toLowerCase()}`;
  if (bookings().some((e) => key(e) === key(entry))) return false;
  appendFileSync(ledgerFile(), JSON.stringify({ ...entry, source, time: nowTime }) + "\n");
  return true;
}

export interface Month {
  month: string;
  income: Record<string, number>;
  expenses: Record<string, number>;
}

/** The last months with bookings, newest first, summed per currency. */
export function months(entries: Booking[], count = 3): Month[] {
  const totals: Record<string, Month> = {};
  for (const e of entries) {
    const m = (totals[e.date.slice(0, 7)] ??= { month: e.date.slice(0, 7), income: {}, expenses: {} });
    const page = e.kind === "income" ? m.income : m.expenses;
    page[e.currency] = Math.round(((page[e.currency] ?? 0) + e.amount) * 100) / 100;
  }
  return Object.keys(totals).sort().reverse().slice(0, count).map((k) => totals[k]);
}
