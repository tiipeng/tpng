import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isoLocal, log, now, paths, readJson, resolvePath, strftime, writeJson } from "@avs/core";
import { companyProjects, hasOwnAddresses, isCompanyProject, projectAddress, projectContact, projectPages } from "@avs/hosting";
import { sender } from "@avs/mail";
import { config } from "./ceo/settings.js";
import { TEAM } from "./company/project-folder.js";

/**
 * The CEO's plans: per product milestones up to the goal, which it writes itself and works through in order. No fixed
 * dates: a plan is a state, not a schedule. The shell keeps the plans, shows them in every block and accepts "done"
 * only with evidence. If the CEO writes a plan for a product that does not exist yet, the shell creates a project
 * folder for it (a git repository under the company projects folder).
 */

const MARKS: Record<string, string> = { done: "[x]", running: "[>]", open: "[ ]", dropped: "[-]" };

export interface PlanMilestone {
  nr: number;
  what: string;
  done_when: string;
  who: string;
  status: string;
  evidence: string;
}
export interface ProductPlan {
  goal: string;
  state: string;
  milestones: PlanMilestone[];
}
export interface NewPlan {
  product: string;
  goal: string;
  milestones: PlanMilestone[];
}

const planFile = () => join(paths.state, "ceo_plan.json");

/** Address and contact creation; tests replace them so no test ever reaches Cloudflare. */
export const projectAddresses = {
  createDns: (name: string): Promise<boolean> => projectPages.createDns(name),
  createMailRoute: (name: string): Promise<boolean> => projectPages.createMailRoute(name, sender()?.gmail?.address),
};

export const root = (): string => companyProjects.root();

function firstProduct(): [string, string] {
  const c = config();
  return [c.product, c.work_folder];
}

/** Product -> folder. The first product is in config/ceo.json, the shell created all further ones. */
export function projects(): Record<string, string> {
  const [name, folder] = firstProduct();
  return { [name]: folder, ...readJson<Record<string, string>>(companyProjects.registry(), {}) };
}

export const projectFolders = (): string[] => companyProjects.projectFolders();

export function plans(): Record<string, ProductPlan> {
  const data = readJson<Record<string, unknown> | null>(planFile(), null) ?? {};
  if ("milestones" in data) return { [firstProduct()[0]]: data as unknown as ProductPlan }; // an older single plan
  return data as Record<string, ProductPlan>;
}

/** The milestone that is up now: the first one that is neither done nor dropped. */
export const upNow = (plan: { milestones: PlanMilestone[] } | undefined | null): PlanMilestone | null =>
  plan?.milestones.find((m) => ["open", "running"].includes(m.status)) ?? null;

export function line(m: PlanMilestone): string {
  const evidence = m.status === "done" && m.evidence ? ` (evidence: ${m.evidence})` : "";
  return `${MARKS[m.status]} ${m.nr}. ${m.what} – done when: ${m.done_when} (${m.who})${evidence}`;
}

export { projectAddress as address, projectContact as contact, isCompanyProject };

/** Address of the product the company is working on right now, for the outside view; otherwise the fallback. */
export function currentAddress(fallback: string): string {
  const folders = projects();
  const open = Object.entries(plans()).filter(([n, p]) => upNow(p) && hasOwnAddresses() && isCompanyProject(folders[n]))
    .map(([n, p]) => [p.state ?? "", folders[n]] as [string, string]).sort();
  return open.length ? projectAddress(open[open.length - 1][1]) : fallback;
}

function planLines(product: string, plan: ProductPlan, folder: string | undefined): string[] {
  const next = upNow(plan);
  const page = folder && isCompanyProject(folder) && hasOwnAddresses() ? [`Address: ${projectAddress(folder)} (shows what is committed in the project under `
    + `public/; index.html is the start page). Contact: ${projectContact(folder)} (arrives in the company mailbox)`] : [];
  return [`### ${product} (as of ${plan.state.slice(0, 16).replace("T", " ")}, folder ${folder || "none"})`, `Goal: ${plan.goal}`,
    ...page, ...plan.milestones.map(line),
    next ? `Up now: ${next.nr}. ${next.what}.` : "All milestones are done or dropped: create the next plan or decide how it goes on."];
}

/** Section for every block of the CEO. */
export function plansText(): string[] {
  const all = plans();
  const folders = projects();
  const head = ["", "## Your plans", "One plan per product (field plan, with the product's name). A plan for a new product creates its "
    + "project folder. Your orders serve the milestone that is up now; change a plan when the evidence demands it."];
  if (!Object.keys(all).length) {
    return [...head, "You have no plan yet. Write it in this block: the goal and the milestones up to it, the way a founder "
      + "writes down a plan. Then you work through it in order."];
  }
  return [...head, ...Object.entries(all).flatMap(([product, plan]) => planLines(product, plan, folders[product]))];
}

export function shortName(product: string): string {
  const name = product.toLowerCase().replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss");
  return name.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
}

/** Compare a project's folder by its real location, including paths relative to the installation. */
export function projectPath(folder: string): string {
  if (!folder) return "";
  const p = resolvePath(folder);
  return existsSync(p) ? realpathSync(p) : resolve(p);
}

const exists = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

function gitOk(args: string[]): void {
  const p = spawnSync("git", args, { encoding: "utf8" });
  if (p.status !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr}`);
}

/** Creates the project folder for a new product: a git repository with a README that names name and goal. */
export async function createProject(product: string, goal: string): Promise<string> {
  const base = root();
  mkdirSync(base, { recursive: true });
  const name = shortName(product);
  const busy = new Set(Object.values(projects()).map(projectPath));
  let folder = join(base, name);
  for (let n = 2; exists(folder) || busy.has(projectPath(folder)); n++) folder = join(base, `${name}-${n}`);
  const tmp = mkdtempSync(join(base, ".new-"));
  try {
    const draft = join(tmp, name);
    mkdirSync(draft);
    gitOk(["init", "-q", draft]);
    writeFileSync(join(draft, "README.md"), `# ${product}\n\nGoal: ${goal}\n\nCreated by the shell on ${strftime(now(), "%d.%m.%Y")} when `
      + "the CEO wrote the plan. " + (hasOwnAddresses() ? `Public at ${projectAddress(folder)}: whatever is committed here under `
      + `public/ appears there. Contact address: ${projectContact(folder)}.\n` : "The company has no domain of its own yet, so no "
      + "address of its own either.\n") + `\nPlans and briefs go in docs/. The team keeps the files it makes for the project in ${TEAM}/<unit>/; `
      + "that folder is not committed.\n");
    gitOk(["-C", draft, "add", "README.md"]);
    gitOk(["-C", draft, "-c", "user.name=Shell", "-c", "user.email=shell@localhost", "commit", "-q", "-m", "Project created"]);
    renameSync(draft, folder);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // Reserve the name before yielding to address creation: a founder can press Run in the meantime.
  const data = readJson<Record<string, string>>(companyProjects.registry(), {});
  data[product] = folder;
  writeJson(companyProjects.registry(), data);
  if (hasOwnAddresses()) try {
    if (!(await projectAddresses.createDns(basename(folder)))) log(`Project ${product}: address ${projectAddress(folder)} not created`);
    if (!(await projectAddresses.createMailRoute(basename(folder)))) log(`Project ${product}: contact address ${projectContact(folder)} not created`);
  } catch (e) {
    log(`Project ${product}: address not created (${(e as Error).name})`); // the address is a bonus, the project is created anyway
  }
  return folder;
}

/** Takes over a plan from the CEO's answer. Returns [notes for the CEO, text for the founder or null]. */
export async function takeOver(next: NewPlan): Promise<[string[], string | null]> {
  const named = next.product.trim();
  // a product called by its folder's name or in another case is that product, not a new one beside it
  const known = Object.entries(projects());
  const itself = named in projects() ? named : known.find(([n]) => n.toLowerCase() === named.toLowerCase())?.[0];
  const called = itself ? [] : known.filter(([, f]) => f && basename(f) === named).map(([n]) => n);
  const product = itself ?? called[0] ?? named;
  const all = plans();
  const old = all[product];
  const oldStatus = new Map((old?.milestones ?? []).map((m) => [m.nr, m.status]));
  const errors: string[] = [];
  const nrs = next.milestones.map((m) => m.nr);
  if (!product) errors.push("The plan names no product.");
  if (called.length > 1) errors.push(`Several products have a folder called ${named}: ${called.join(", ")}. Name one of them.`);
  if (!next.milestones.length) errors.push("The plan has no milestones.");
  if (new Set(nrs).size !== nrs.length) errors.push("Every number may appear only once in the plan.");
  for (const m of next.milestones) {
    if (m.status === "done" && oldStatus.get(m.nr) !== "done" && !m.evidence.trim()) errors.push(`Milestone ${m.nr} is not done without evidence.`);
  }
  if (errors.length) return [[errors.join(" ") + " The plan stays as it was; send it again corrected."], null];
  const notes = [`Plan for ${product} saved.`];
  let head: string | null = null;
  if (!(product in projects())) {
    const folder = await createProject(product, next.goal.trim());
    notes.push(`For ${product} the shell created the project folder ${folder} (git). Product development builds there; name it in your orders.`);
    head = `The CEO started a new product: ${product}. Project folder: ${folder}.`;
  }
  const stamp = isoLocal(now(), "minutes");
  const plan: ProductPlan = { goal: next.goal.trim(), state: stamp, milestones: [...next.milestones].sort((a, b) => a.nr - b.nr) };
  all[product] = plan;
  writeJson(planFile(), all);
  appendFileSync(join(paths.state, "ceo_plan_history.jsonl"), JSON.stringify({ time: stamp, plan: next }) + "\n");
  const finished = plan.milestones.filter((m) => m.status === "done" && oldStatus.get(m.nr) !== "done");
  const shape = (ms: PlanMilestone[]) => JSON.stringify(ms.map((m) => [m.nr, m.what, m.status]));
  if (!head && !old) head = `The CEO wrote a plan for ${product}.`;
  else if (!head && finished.length) {
    head = `${product}: milestone done: ${finished.map((m) => `${m.nr}. ${m.what} (evidence: ${m.evidence})`).join("; ")}.`;
  } else if (!head && old && shape(old.milestones) !== shape(plan.milestones)) head = `The CEO changed its plan for ${product}.`;
  if (!head) return [notes, null];
  return [notes, [head, "", `Goal: ${plan.goal}`, ...plan.milestones.map(line)].join("\n")];
}
