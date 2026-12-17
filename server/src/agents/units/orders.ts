import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isoLocal, log, readJson, resolvePath, writeJson } from "@avs/core";
import { companyProjects, hasOwnAddresses, isCompanyProject, projectAddress } from "@avs/hosting";
import { mask } from "@avs/runtimes";
import type { UnitAnswer, UnitOrder, UnitState } from "@avs/shared";
import * as buildplan from "../buildplan.js";
import { config, inform } from "../ceo/settings.js";
import { allIdeas, availableTitle, ideaText, putIdea } from "../ideas.js";
import { createProject, projectPath, projects } from "../plans.js";
import { deliver, logChannel } from "./messages.js";
import { home, label, resolveUnit, settings, unitNow, unitState, type Unit } from "./settings.js";
import { isDir } from "../company/project-folder.js";
import { markForSale } from "../company/products.js";
import { requestBoard } from "../../oversight/board.js";
import { COMPANY, isPaused, projectGoals, projectOf, rankOf, resolveProject } from "../company/project-goals.js";

/** Orders: the CEO's and the shell's, one per unit; the build plan and the requirements engineer drive products. */

const orderPath = (name: string) => join(home(), name + "_order.json");
export const order = (name: string): Partial<UnitOrder> => readJson<Partial<UnitOrder>>(orderPath(name), {});
export const writeOrder = (name: string, job: Partial<UnitOrder>): void => writeJson(orderPath(name), job);
/** Whether the unit still has its order to do: not begun yet, or begun and not over. */
export const hasOrder = (name: string): boolean => Boolean(order(name).new || unitState(name).order_open);

/** Build orders carry the path, CEO orders the name. A company-wide order needs no project folder. */
export function missingOrderFolder(job: Partial<UnitOrder>): string | undefined {
  const place = job.project || (job.serves && job.serves !== COMPANY ? projects()[job.serves] : undefined);
  if (!place) return undefined;
  const path = resolvePath(place);
  return isDir(path) ? undefined : path;
}

/** Orders that wait for the unit's open one: an order for a lower-ranked project never replaces one for a higher-ranked. */
const queuePath = (name: string) => join(home(), name + "_queue.json");
export const queue = (name: string): Partial<UnitOrder>[] => readJson<Partial<UnitOrder>[]>(queuePath(name), []);
const writeQueue = (name: string, q: Partial<UnitOrder>[]): void => writeJson(queuePath(name), q);
const servesText = (p: string | undefined) => (p && p !== COMPANY ? `${p} (rank ${rankOf(p)})` : "the company");

/** The order to start a unit on: it becomes the unit's open order and wakes it. */
function start(name: string, job: Partial<UnitOrder>): void {
  writeOrder(name, { ...job, since: isoLocal(unitNow(), "minutes"), new: true });
  const project = projectOf(job);
  logChannel({ time: isoLocal(unitNow()), source: job.source ?? "ceo", to: name, text: "Order: " + mask(job.text ?? "").slice(0, 4000), wake: true,
    ...(project ? { project } : {}) });
}

/**
 * When a unit's order ends, the best-ranked order from its queue starts (the oldest of equal rank). Returns a sentence
 * for the CEO, or null when the queue is empty.
 */
export function startQueued(name: string): string | null {
  const q = queue(name);
  if (!q.length) return null;
  const best = q.reduce((b, j, i) => (rankOf(j.serves) < rankOf(q[b].serves) ? i : b), 0);
  const [next] = q.splice(best, 1);
  writeQueue(name, q);
  start(name, next);
  return `Next from its queue: the order for ${servesText(next.serves)}${q.length ? ` (${q.length} more waiting)` : ""}.`;
}

const GOAL_STATES: Record<string, string> = { open: "active", later: "later", done: "complete", blocked: "blocked" };

/**
 * State of the order according to the unit's answer: active, later, complete, blocked or null. Codex' own goal feature stays
 * off: with an open Codex goal every resume fails on the fixed answer format. The loop belongs entirely to the shell.
 */
export const goalStatus = (answer: Partial<UnitAnswer> | null): string | null => GOAL_STATES[answer?.goal?.state ?? ""] ?? null;

export interface OrderKind {
  source?: string;
  report_to?: string | null;
  build?: boolean;
  plan_for?: string;
  acceptance?: boolean;
  project?: string;
  /** The project the CEO's order serves (name, folder name or "company"); checked and ranked. */
  serves?: string;
}

/**
 * A new order, usually from the CEO. Lifts a stop. Returns the note for whoever gave the order. From the shell the unit
 * reports the end to report_to instead of the CEO. If a unit builds by the build plan, an order from the CEO does not
 * replace the build plan but arrives as a message.
 */
export function assign(nameText: string, text: string, kind: OrderKind = {}): string {
  const source = kind.source ?? "ceo";
  const [, bs] = settings();
  const asked = nameText.trim();
  const name = resolveUnit(asked, bs);
  if (!name || !bs[name].active) {
    return `The unit ${asked} is not active; your order was not handed over. Possible: `
      + `${Object.entries(bs).filter(([, v]) => v.active).map(([n]) => n).join(", ")}.`;
  }
  const old = order(name);
  if (source === "ceo" && hasOrder(name) && (old.buildplan || old.plan_for || old.acceptance || (old.project && missingOrderFolder(old)))) {
    const [sent, reason] = deliver("ceo", name, text, true);
    if (!sent) return reason;
    return `${label(bs[name])} builds by the build plan; your order went to ${bs[name].person} as a message.`;
  }
  let serves: string | undefined;
  if (source === "ceo" && kind.serves !== undefined) {
    const p = resolveProject(kind.serves);
    if (!p) {
      return `Your order to ${label(bs[name])} was not handed over: "${kind.serves}" is none of your projects `
        + `(${projectGoals().map((g) => g.name).join(", ")}). Name one of them, or "company" for work that serves all.`;
    }
    if (p !== COMPANY && isPaused(p)) return `Your order to ${label(bs[name])} was not handed over: the founder paused ${p}.`;
    serves = p;
  }
  const job: Partial<UnitOrder> = { text: text.trim(), since: isoLocal(unitNow(), "minutes"), new: true };
  if (source !== "ceo") Object.assign(job, { source, report_to: kind.report_to ?? null });
  if (kind.build) job.buildplan = true;
  for (const k of ["plan_for", "acceptance", "project"] as const) if (kind[k]) Object.assign(job, { [k]: kind[k] });
  if (serves) job.serves = serves;
  const open = Boolean(old.text) && Boolean(old.new || unitState(name).order_open);
  if (serves && open && old.serves && old.serves !== serves) {
    if (rankOf(serves) > rankOf(old.serves)) {
      writeQueue(name, [...queue(name), job]);
      logChannel({ time: isoLocal(unitNow()), source, to: name, text: "Queued order: " + mask(text.trim()).slice(0, 4000), wake: false, project: serves });
      return `${label(bs[name])} is working on an order for ${servesText(old.serves)}; your order for ${servesText(serves)} waits `
        + "in its queue and starts when that one ends.";
    }
    if (rankOf(serves) < rankOf(old.serves)) {
      // the better-ranked order comes first; the one it pushes aside waits and goes on afterwards
      writeQueue(name, [{ ...old, text: `${old.text}\n\n(Pushed aside for an order of a higher-ranked project; go on where you stopped.)` },
        ...queue(name)]);
      start(name, job);
      return `Your order is with ${label(bs[name])}; it starts shortly. Its order for ${servesText(old.serves)} waits in its queue `
        + "and goes on afterwards.";
    }
  }
  start(name, job);
  return `Your order is with ${label(bs[name])}; it starts shortly.`;
}

/** For the shell: true if the order is with the unit. */
export function giveOrder(name: string, text: string, kind: OrderKind = {}): boolean {
  assign(name, text, kind);
  const job = order(name);
  return Boolean(job.new && job.text === text.trim());
}

/** The active requirements engineer or null. */
export function planner(bs: Record<string, Unit>): Unit | null {
  const v = bs[buildplan.PLANNER];
  return v && v.active ? v : null;
}

/**
 * The unit builds the product in the project folder to the end, by the build plan. If there is a requirements
 * engineer, it builds by that plan, and the requirements engineer accepts at the end.
 */
export function buildProduct(name: string, project?: string): string {
  const [, bs] = settings();
  const p = planner(bs);
  const folder = resolvePath(project || (bs[name].work_folder as string));
  return assign(name, buildplan.orderText(folder, p ? (p.person ?? p.name) : null), { source: "shell", build: true, project: folder });
}

/** The requirements engineer writes brief and build plan for the project; then the builder builds. */
export function planProduct(builder: string, project?: string): string {
  const [, bs] = settings();
  const p = planner(bs);
  if (!p) return `There is no active requirements engineer (${buildplan.PLANNER}).`;
  const folder = resolvePath(project || (bs[builder].work_folder as string));
  return assign(p.name, buildplan.planOrderText(folder, bs[builder].person ?? builder), { source: "shell", plan_for: builder, project: folder });
}

/** An existing project: the requirements engineer finds out what it is and how far, then the builder builds the rest. */
export function planIntake(builder: string, project: string): string {
  const [, bs] = settings();
  const p = planner(bs);
  if (!p) return `There is no active requirements engineer (${buildplan.PLANNER}).`;
  return assign(p.name, buildplan.intakeOrderText(project, bs[builder]?.person ?? builder), { source: "shell", plan_for: builder,
    project });
}

/** After every block of the requirements engineer the shell checks itself whether plan or acceptance really stand. */
export async function planNext(c: { founder: string }, v: Unit, name: string, st: UnitState, goal: string | null, stuck: boolean,
  answer: Partial<UnitAnswer>, note: string[]): Promise<void> {
  const job = order(name);
  const s = buildplan.planState(v.work_folder as string);
  const missing = job.acceptance
    ? (s.accepted || s.open ? [] : ['either "Accepted: yes" at the top or new stories with status todo'])
    : ([[s.brief, buildplan.BRIEF], [s.exists && s.stories, "stories in " + buildplan.FILE],
      [s.accepted !== null, `the line "Accepted: no" at the top of ${buildplan.FILE}`]] as [unknown, string][])
      .filter(([ok]) => !ok).map(([, t]) => t);
  if (!missing.length && goal !== "active") {
    delete st.order_open;
    st.continue = false;
    st.orders_done = (st.orders_done ?? 0) + 1;
    if (job.acceptance) {
      if (s.accepted) markForSale(v.work_folder as string);
      deliver("shell", job.report_to || "ceo", `${label(v)} ${s.accepted ? "accepted the product"
        : `found ${s.open} gaps; they are new stories in the plan`}. ${buildplan.planText(s)}`, true);
    } else {
      buildProduct(job.plan_for as string, job.project);
      const text = `${label(v)} finished brief and build plan for ${basename(v.work_folder as string)}: ${s.stories} user stories in `
        + `${s.milestones.length} milestones. Engineering builds now.`;
      inform(text);
      deliver("shell", "ceo", text);
      log(`Unit ${name}: plan for ${basename(v.work_folder as string)} done, building starts`);
    }
  } else if (goal === "blocked" || stuck) {
    st.continue = false;
    const question = (answer.goal?.proof ?? "").trim() || "No reason given.";
    deliver("shell", "ceo", `${label(v)} is stuck and asks you: ${mask(question).slice(0, 1500)}\nDecide yourself, unless it is about `
      + `budget, an approval, a new idea or something only ${c.founder} or the customer knows; then ask ${c.founder}. Answer `
      + `${v.person} with a message (wake).`, true);
  } else {
    st.continue = true;
    if (missing.length && goal !== "active") note.push(`Not done yet, still missing: ${missing.join("; ")}.`);
  }
}

/**
 * The founder pressed "Run" in HQ. The shell creates the project, puts the idea into it and hands it to the
 * requirements engineer; if engineering is building something else, it waits. Returns a sentence or null.
 */
export async function runIdea(k: string, builder = "product", free = false): Promise<string | null> {
  // a second press while the first one still creates the project would create a second project for the same idea
  if (starting.has(k)) return null;
  starting.add(k);
  try {
    return await startIdea(k, builder, free);
  } finally {
    starting.delete(k);
  }
}
const starting = new Set<string>();

async function startIdea(k: string, builder: string, free: boolean): Promise<string | null> {
  let i = allIdeas()[k];
  if (!i || !["new", "waiting"].includes(i.status)) return null;
  // Projects can change between the proposal and Run. Never replace another project's folder.
  const folder = i.project && projectPath(i.project);
  const title = availableTitle(i.title, i.status === "waiting" ? folder : undefined);
  const taken = folder && i.status === "new" && Object.values(projects()).some((f) => projectPath(f) === folder);
  if (!title || taken || (folder && !isDir(folder))) {
    if (i.status === "waiting") putIdea(k, { status: "new" });
    return null;
  }
  if (title !== i.title) i = putIdea(k, { title });
  if (i.existing && i.project && i.status === "new") {
    // an existing project: it joins the company's projects as it is
    const registry = readJson<Record<string, string>>(companyProjects.registry(), {});
    const before = projects()[i.title];
    if (!Object.values(registry).includes(i.project)) writeJson(companyProjects.registry(), { ...registry, [i.title]: i.project });
    if (before) moveOrders(before, i.project);
  } else if (!i.project) {
    const project = await createProject(i.title, i.idea.slice(0, 300));
    mkdirSync(join(project, "docs"), { recursive: true });
    writeFileSync(join(project, "docs", "IDEA.md"), ideaText(i));
    spawnSync("git", ["-C", project, "add", "docs/IDEA.md"]);
    spawnSync("git", ["-C", project, "-c", "user.name=Shell", "-c", "user.email=shell@localhost", "commit", "-q", "-m", "Idea from research"]);
    i = putIdea(k, { project });
  }
  const [, bs] = settings();
  const p = planner(bs);
  if (!p && !bs[builder]?.active) {
    // a company with its CEO alone: the CEO plans and builds it, or brings people in for it
    deliver("shell", "ceo", `${config().founder} chose to run "${i.title}": project folder ${i.project}. It is yours now: write its plan `
      + `(field plan, product "${i.title}") and build it, or bring in the roles it needs.`, true);
    putIdea(k, { status: "started" });
    return `"${i.title}" is a project (${basename(i.project as string)}); the CEO plans and builds it.`;
  }
  const busy = [builder, p?.name ?? ""].filter((n) => n in bs && hasOrder(n)).map(order);
  if (busy.some((job) => job.project === i.project || job.serves === i.title)) {
    putIdea(k, { status: "started" });
    return `"${i.title}" goes on at its new place, ${i.project}.`;
  }
  if (!free && busy.some((job) => job.buildplan || job.plan_for || job.acceptance)) {
    putIdea(k, { status: "waiting" });
    return `Engineering is building right now; "${i.title}" starts as soon as the current product is done.`;
  }
  if (p) {
    if (i.existing) planIntake(builder, i.project as string);
    else planProduct(builder, i.project);
  } else buildProduct(builder, i.project);
  putIdea(k, { status: "started" });
  return `"${i.title}" is a project (${basename(i.project as string)}); ${p ? label(p) : builder} starts.`;
}

/** A project that moved: the shell's orders name its folder, and work in the old one would bring that back empty. */
function moveOrders(before: string, now: string): void {
  for (const n of Object.keys(settings()[1])) {
    const job = order(n);
    if (job.project && hasOrder(n) && projectPath(job.project) === projectPath(before)) {
      writeOrder(n, { ...job, project: now, text: job.text?.replaceAll(job.project, () => now) });
    }
  }
}

/** Starts the oldest waiting idea when engineering has become free. */
export async function nextIdea(): Promise<string | null> {
  const waiting = Object.entries(allIdeas()).filter(([, i]) => i.status === "waiting").map(([k, i]) => [i.time, k]).sort();
  // free: the call comes when the product has just been finished; the state is not saved yet at that point
  for (const [, k] of waiting) {
    const started = await runIdea(k, "product", true);
    if (started || allIdeas()[k]?.status === "waiting") return started;
  }
  return null;
}

/** True while the reviewer still has this milestone's review as its order. */
function reviewing(folder: string, milestone: string): boolean {
  const job = order(buildplan.REVIEWER);
  return Boolean((job.new || unitState(buildplan.REVIEWER).order_open) && job.project === folder
    && job.text?.startsWith(`Review milestone ${milestone} `));
}

/** True while the requirements engineer still has the acceptance of this project as its order. */
function accepting(folder: string): boolean {
  const job = order(buildplan.PLANNER);
  return Boolean((job.new || unitState(buildplan.PLANNER).order_open) && job.acceptance && job.project === folder);
}

/** After every block of the builder the build plan decides how it goes on, not the answer alone. */
export async function buildNext(c: { founder: string }, v: Unit, name: string, st: UnitState, goal: string | null, stuck: boolean,
  answer: Partial<UnitAnswer> & { status: string }, note: string[]): Promise<void> {
  const folder = v.work_folder as string;
  let s = buildplan.planState(folder);
  const record = st as Record<string, unknown>;
  const assignFn: buildplan.Assign = (n, text, kind) => giveOrder(n, text, kind);
  const r = buildplan.requestReview(v, record, s, assignFn, isCompanyProject(folder) && hasOwnAddresses() ? projectAddress(folder) : null, reviewing);
  if (r?.closed) {
    s = buildplan.planState(folder);
    note.push(`Milestone ${r.milestone} had its ${buildplan.REVIEW_ROUNDS} review rounds; the shell counts it as reviewed. `
      + 'What review noted under "## Later" stays for later.');
    log(`Unit ${name}: review rounds of ${r.milestone} in ${basename(folder)} used up, counted as reviewed`);
  } else if (r) note.push(`Milestone ${r.milestone} is now with the reviewer; the verdict arrives as a message.`);
  const a = buildplan.requestAcceptance(v, record, s, assignFn, accepting);
  if (a === "asked") {
    note.push("Everything is built and reviewed; the requirements engineer now accepts the product. The verdict arrives as a message.");
  } else if (a === "closed") {
    s = buildplan.planState(folder);
    log(`Unit ${name}: acceptance rounds of ${basename(folder)} used up, counted as accepted`);
    markForSale(folder, `passed its ${buildplan.ACCEPTANCE_ROUNDS} acceptance rounds`);
  }
  if (s.finished) {
    delete st.order_open;
    st.continue = false;
    st.orders_done = (st.orders_done ?? 0) + 1;
    const text = `${label(v)} reports: the product ${basename(folder)} is done. ${s.done} stories finished, all ${s.milestones.length} milestones reviewed.`;
    inform(text);
    deliver("shell", "ceo", text);
    log(`Unit ${name}: product ${basename(folder)} done`);
    requestBoard(`the product ${basename(folder)} is done, before it goes to customers`);
    const goOn = await nextIdea();
    if (goOn) inform(goOn);
  } else if (goal === "blocked" || stuck) {
    st.continue = false;
    const question = (answer.goal?.proof ?? "").trim() || "No reason given.";
    deliver("shell", "ceo", `${label(v)} is stuck while building and asks you: ${mask(question).slice(0, 1500)}\nState: `
      + `${buildplan.planText(s)}\nDecide yourself, unless it is about budget, an approval or a new idea; ${c.founder} decides `
      + `that, then ask them. Answer ${v.person} with a message (wake).`, true);
  } else if (s.exists && !s.open && (s.to_review.length || s.acceptance_due)) {
    st.continue = false; // everything is built; the message of the review or the acceptance wakes it
  } else {
    st.continue = true;
    if (goal === "complete" || answer.status === "waiting") note.push(`The product is not done yet: ${buildplan.planText(s)} Keep going.`);
  }
}

