import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { addSeconds, isoLocal, localDate, parseIso, readJson, resolvePath, strftime, writeJson } from "@avs/core";
import type { UnitOrder } from "@avs/shared";
import { ceoFiles, config } from "../ceo/settings.js";
import { plans, projectPath, projects } from "../plans.js";
import { channelPath } from "../units/messages.js";
import { unitNow } from "../units/settings.js";
import { isDir, repoOf, TEAM } from "./project-folder.js";

/**
 * Every project has its own goal, deadlines and a rank the founder gives it (config/projects.json). The rank decides
 * which work comes first: an order for a lower-ranked project never pushes aside a unit's open order for a higher one,
 * it waits in the unit's queue. One goal for the whole company let a single side task take over a unit's work.
 * The first product (config/ceo.json) owns the deadlines of GOAL.md. "company" is work that serves every project.
 */

export interface Deadline { what: string; until: string; metric?: string }
export interface ProjectGoal {
  name: string;
  folder: string | null;
  rank: number;
  /** true when the founder set the rank; otherwise the shell placed it after the ranked ones. */
  ranked: boolean;
  goal: string;
  deadlines: Deadline[];
  paused: boolean;
  /** The project's repository on GitHub, as the founder gave it; null without one. */
  repo: string | null;
  /** What the founder wants to hold for the project from now on, oldest first. */
  notes: Note[];
}

export interface Note { time: string; text: string }
interface Entry { rank?: number; goal?: string; deadlines?: Deadline[]; paused?: boolean; repo?: string; notes?: Note[] }

export const COMPANY = "company";

const entries = (): Record<string, Entry> => readJson<Record<string, Entry>>(ceoFiles.projects, {});

/** Every project, best rank first: the founder's ranks, then the rest in the order they came. */
export function projectGoals(): ProjectGoal[] {
  const set = entries();
  const folders = projects();
  const ps = plans();
  const first = config().product;
  const names = [...new Set([...Object.keys(folders), ...Object.keys(ps), ...Object.keys(set)])].filter(Boolean);
  const ranked = names.filter((n) => typeof set[n]?.rank === "number").sort((a, b) => (set[a].rank as number) - (set[b].rank as number));
  const rest = names.filter((n) => !ranked.includes(n));
  return [...ranked, ...rest].map((name, i) => {
    const e = set[name] ?? {};
    const own = e.deadlines ?? (name === first ? config().deadlines ?? [] : []);
    return {
      name, folder: folders[name] ? resolvePath(folders[name]) : null, rank: i + 1, ranked: ranked.includes(name),
      goal: (e.goal ?? ps[name]?.goal ?? "").trim(), deadlines: own.map((d) => ({ what: d.what, until: d.until, metric: d.metric })),
      paused: Boolean(e.paused), repo: e.repo || null, notes: e.notes ?? [],
    };
  });
}

/**
 * The project a name means: its name, its folder's name, any case; "company" for work that serves all; else null. A folder
 * name that several projects share means none of them: the first one would get the other one's work.
 */
export function resolveProject(named: string | null | undefined): string | null {
  const n = (named ?? "").trim().toLowerCase();
  if (!n) return null;
  if (n === COMPANY) return COMPANY;
  const all = projectGoals();
  const called = all.filter((p) => p.folder && basename(p.folder).toLowerCase() === n);
  return all.find((p) => p.name.toLowerCase() === n)?.name ?? (called.length === 1 ? called[0].name : null);
}

/** The project an order is for: the one the CEO named, or the one whose folder a build order of the shell carries; else null. */
export function projectOf(job: Partial<UnitOrder>): string | null {
  if (job.serves || !job.project) return job.serves ?? null;
  const folder = projectPath(job.project);
  return projectGoals().find((p) => p.folder && projectPath(p.folder) === folder)?.name ?? null;
}

/** The rank of a project; "company" and an unknown project count as the best rank, so they never wait. */
export function rankOf(project: string | null | undefined): number {
  if (!project || project === COMPANY) return 1;
  return projectGoals().find((p) => p.name === project)?.rank ?? 1;
}

export const isPaused = (project: string): boolean => projectGoals().find((p) => p.name === project)?.paused ?? false;

/** Orders per project and unit in the last days, from the channel's order lines; "" holds the orders that named no project. */
export function ordersByProject(days = 7, now = unitNow()): Record<string, Record<string, number>> {
  const path = channelPath();
  if (!existsSync(path)) return {};
  const since = isoLocal(new Date(now.getTime() - days * 86_400_000));
  const out: Record<string, Record<string, number>> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.includes('"Order: ')) continue;
    try {
      const m = JSON.parse(line) as { time?: string; to?: string; project?: string; text?: string };
      if (!m.time || m.time < since || !m.text?.startsWith("Order: ")) continue;
      const of = (out[m.project ?? ""] ??= {});
      of[m.to ?? ""] = (of[m.to ?? ""] ?? 0) + 1;
    } catch {
      // a broken line counts for nothing
    }
  }
  return out;
}

/** Orders per project in the last days. */
export function ordersPerProject(days = 7, now = unitNow()): Record<string, number> {
  return Object.fromEntries(Object.entries(ordersByProject(days, now)).filter(([p]) => p)
    .map(([p, units]) => [p, Object.values(units).reduce((a, b) => a + b, 0)]));
}

const deadlineLine = (d: Deadline, values: Record<string, { value?: number }>) => {
  const days = Math.round((parseIso(d.until).getTime() - parseIso(localDate(unitNow())).getTime()) / 86_400_000);
  const value = d.metric ? `, ${d.metric} now ${values[d.metric]?.value ?? 0}` : "";
  return `${d.what.replace(/ \(`.*$/, "")} by ${strftime(parseIso(d.until), "%d.%m.%Y")} (${days < 0 ? `${-days} days ago` : `in ${days} days`}${value})`;
};

/** The section of the CEO's block: the projects in the founder's order, with goal, deadlines and the work of the week. */
export function projectsLines(): string[] {
  const all = projectGoals();
  if (!all.length) return [];
  const values = readJson<Record<string, { value?: number }>>(ceoFiles.metrics, {});
  const work = ordersPerProject();
  const lines = ["", "## Your projects, in the founder's order",
    "Rank 1 comes first. Every order names the project it serves (field project), or \"company\" for work that serves all of them. "
    + "An order for a lower-ranked project never pushes aside a unit's open order for a higher one: it waits in that unit's queue "
    + "and starts when the unit is done. A paused project gets no orders. A new venture becomes a project of its own through a plan "
    + "for it; the founder ranks it."];
  for (const p of all) {
    lines.push(`${p.rank}. ${p.name}${p.paused ? " (paused by the founder)" : ""}${p.ranked ? "" : " (not ranked by the founder yet)"}`
      + ` · orders in 7 days: ${work[p.name] ?? 0}`);
    if (p.goal) lines.push(`   Goal: ${p.goal}`);
    for (const n of p.notes) lines.push(`   The founder's note, holds until they take it back: ${n.text}`);
    if (p.folder && !isDir(p.folder)) {
      lines.push(`   Folder: ${p.folder} is not there now. If it moved, only ${config().founder} can put it back or bring the project in `
        + "again in HQ from its new place, with the same name.");
    } else if (p.folder) {
      const repo = repoOf(p.folder, p.repo);
      lines.push(`   Folder: ${p.folder}, the team's files for it in ${TEAM}/<unit>/${repo ? ` · repository ${repo}` : ""}`);
    }
    for (const d of p.deadlines) lines.push(`   Deadline: ${deadlineLine(d, values)}`);
  }
  if (work[COMPANY]) lines.push(`Company-wide orders in 7 days: ${work[COMPANY]}`);
  return lines;
}

/** Every deadline of every project, with the project it belongs to. */
export const allDeadlines = (): (Deadline & { project: string })[] =>
  projectGoals().flatMap((p) => (p.paused ? [] : p.deadlines.map((d) => ({ ...d, project: p.name }))));

/** The metrics the projects' deadlines name, so the CEO may set them like the ones in GOAL.md. */
export const projectMetrics = (): string[] => allDeadlines().flatMap((d) => (d.metric ? [d.metric] : []));

/** The founder moves a project to a rank in HQ; every project gets its place written down. Returns false for an unknown one. */
export function setRank(name: string, rank: number): boolean {
  const all = projectGoals();
  const at = all.findIndex((p) => p.name === name);
  if (at < 0 || !Number.isInteger(rank) || rank < 1) return false;
  const [moved] = all.splice(at, 1);
  all.splice(Math.min(rank, all.length + 1) - 1, 0, moved);
  const set = entries();
  all.forEach((p, i) => (set[p.name] = { ...set[p.name], rank: i + 1 }));
  writeJson(ceoFiles.projects, set);
  return true;
}

/** The founder pauses a project or lets it go on. */
export function setPaused(name: string, paused: boolean): boolean {
  if (!projectGoals().some((p) => p.name === name)) return false;
  const set = entries();
  set[name] = { ...set[name], paused };
  writeJson(ceoFiles.projects, set);
  return true;
}

/** The founder links a project to its repository on GitHub, or removes the link (null). Returns false for an unknown one. */
export function setRepo(name: string, repo: string | null): boolean {
  if (!projectGoals().some((p) => p.name === name)) return false;
  const set = entries();
  const e: Entry = { ...set[name] };
  delete e.repo;
  if (repo) e.repo = repo;
  set[name] = e;
  writeJson(ceoFiles.projects, set);
  return true;
}

/**
 * The founder keeps a note for a project, which everyone working on it sees from now on. Its time is what it is taken back
 * by, so one kept in the same second as another gets the next free second. Returns false for an unknown project.
 */
export function addNote(name: string, text: string, time: string): boolean {
  if (!projectGoals().some((p) => p.name === name)) return false;
  const set = entries();
  const notes = set[name]?.notes ?? [];
  let at = time;
  while (notes.some((n) => n.time === at)) at = isoLocal(addSeconds(parseIso(at), 1));
  set[name] = { ...set[name], notes: [...notes, { time: at, text }] };
  writeJson(ceoFiles.projects, set);
  return true;
}

/** The founder takes a note back. Returns false when there was none at that time. */
export function dropNote(name: string, time: string): boolean {
  const set = entries();
  const notes = set[name]?.notes ?? [];
  if (!notes.some((n) => n.time === time)) return false;
  set[name] = { ...set[name], notes: notes.filter((n) => n.time !== time) };
  writeJson(ceoFiles.projects, set);
  return true;
}
