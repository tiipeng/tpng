import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, now, paths, readJson, writeJson } from "@avs/core";

/**
 * Build plan: engineering builds a product to the end, by docs/STORIES.md in the project, not by mini orders.
 *
 * Stories with testable acceptance criteria in milestones, one story per commit, one loop until the milestone is done.
 * The shell reads STORIES.md and keeps the loop: while anything is open, it goes on; when a milestone is done, review
 * checks it; the product is done only when every story is finished and every milestone reviewed.
 *
 * Format (the skills in the project describe it to the agent; projects written in German may say "Geprüft: ja/nein"):
 *     ## M<number> Name
 *     Reviewed: no
 *     ### S-001 Title
 *     ...
 *     Status: todo | doing | done | dropped
 * Sections that do not start with "## M<number>" (for example "## Later") do not count.
 *
 * A milestone gets at most REVIEW_ROUNDS reviews. When they are used up and the builder has finished it again, the shell
 * counts it as reviewed itself (state/reviews_closed.json), so build and review cannot circle around one milestone. The
 * acceptance works the same way: at most ACCEPTANCE_ROUNDS, then the shell counts the product as accepted.
 */

export const FILE = "docs/STORIES.md";
export const BRIEF = "docs/BRIEF.md";
const DONE_STATES = ["done", "dropped"];
export const REVIEWER = "review";
/** The requirements engineer: writes brief and build plan, accepts the product at the end. */
export const PLANNER = "requirements";
/** The company's skills; the shell puts them into every project being built. */
export const buildplanFiles = { skills: join(paths.config, "skills") };

export interface Milestone {
  name: string;
  title: string;
  reviewed: boolean;
  stories: string[];
  titles: string[];
}

export interface PlanState {
  exists: boolean;
  brief: boolean;
  milestones: Milestone[];
  stories: number;
  done: number;
  open: number;
  to_review: string[];
  accepted: boolean | null;
  acceptance_due: boolean;
  finished: boolean;
}

/** true/false from the line "Accepted: yes/no" before the first milestone, null without this line. */
export function accepted(text: string): boolean | null {
  for (const line of text.split("\n")) {
    if (/^##\s+M\d+/.test(line)) break;
    const a = /^\s*Accepted:\s*(.*)$/i.exec(line);
    if (a) return a[1].trim().toLowerCase().startsWith("yes");
  }
  return null;
}

export function milestones(text: string): Milestone[] {
  const ms: Milestone[] = [];
  let current: Milestone | null = null;
  let title = "";
  for (const line of text.split("\n")) {
    const head = /^##\s+(M\d+)\b(.*)$/.exec(line);
    if (head) {
      current = { name: head[1], title: head[2].trim(), reviewed: false, stories: [], titles: [] };
      ms.push(current);
      continue;
    }
    if (/^##\s/.test(line)) current = null;
    if (!current) continue;
    const t = /^###\s+(.*)$/.exec(line);
    if (t) title = t[1].trim();
    const g = /^\s*(?:Geprüft|Reviewed):\s*(.*)$/i.exec(line);
    if (g) current.reviewed = /^(ja|yes)/.test(g[1].trim().toLowerCase());
    const s = /^\s*Status:\s*(\w+)/.exec(line);
    if (s) {
      current.stories.push(s[1].toLowerCase());
      current.titles.push(title);
    }
  }
  return ms;
}

const closedFile = () => join(paths.state, "reviews_closed.json");
const closedKey = (folder: string, m: string) => `${folder}#${m}`;
const ACCEPTANCE = "acceptance";
/** Milestones (and products, as "#acceptance") whose rounds are used up and that the shell counts as passed, with the time. */
export const closedReviews = (): Record<string, string> => readJson<Record<string, string>>(closedFile(), {});

/** State of the build plan in the project folder. */
export function planState(folder: string): PlanState {
  const path = join(folder, FILE);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const closed = closedReviews();
  const ms = milestones(text).map((m) => (closed[closedKey(folder, m.name)] ? { ...m, reviewed: true } : m));
  const all = ms.flatMap((m) => m.stories);
  const doneMs = ms.filter((m) => m.stories.length && m.stories.every((s) => DONE_STATES.includes(s)));
  const reviewed = ms.length > 0 && ms.every((m) => doneMs.includes(m) && m.reviewed);
  const acceptance = closed[closedKey(folder, ACCEPTANCE)] ? true : accepted(text);
  return {
    exists: existsSync(path), brief: existsSync(join(folder, BRIEF)), milestones: ms,
    stories: all.filter((s) => s !== "dropped").length, done: all.filter((s) => s === "done").length,
    open: all.filter((s) => !DONE_STATES.includes(s)).length, to_review: doneMs.filter((m) => !m.reviewed).map((m) => m.name),
    accepted: acceptance, acceptance_due: reviewed && acceptance === false, finished: reviewed && acceptance !== false,
  };
}

/** Titles of the stories with this status, in the order of the plan. */
export function stories(s: PlanState, status: string): string[] {
  return s.milestones.flatMap((m) => m.stories.flatMap((st, i) => (st === status ? [m.titles[i]] : [])));
}

/** One line for the agents: stories done and open, milestones reviewed. */
export function planText(s: PlanState): string {
  if (!s.exists) return `No build plan yet (${FILE}).`;
  const reviewed = s.milestones.filter((m) => m.reviewed).map((m) => m.name);
  return `${s.done} of ${s.stories} stories done, ${s.open} open; milestones ${s.milestones.map((m) => m.name).join(", ") || "none"}, `
    + `reviewed: ${reviewed.join(", ") || "none"}${s.to_review.length ? "; waiting for review: " + s.to_review.join(", ") : ""}.`
    + (s.accepted === null ? "" : ` Accepted: ${s.accepted ? "yes" : "no"}.`);
}

/**
 * Puts the company's skills into <project>/.agents/skills (Codex) and .claude/skills (Claude Code) and keeps them out of
 * the project's git. The folder belongs to the shell: skills the company no longer has disappear there too.
 */
export function provideSkills(folder: string): void {
  const skills = buildplanFiles.skills;
  if (!existsSync(skills) || !statSync(skills).isDirectory()) return;
  const names = readdirSync(skills).filter((n) => statSync(join(skills, n)).isDirectory());
  for (const sub of [".agents", ".claude"]) {
    const goal = join(folder, sub, "skills");
    if (existsSync(goal)) {
      for (const old of readdirSync(goal)) {
        if (statSync(join(goal, old)).isDirectory() && !names.includes(old)) rmSync(join(goal, old), { recursive: true, force: true });
      }
    }
    for (const name of names) cpSync(join(skills, name), join(goal, name), { recursive: true });
    const exclude = join(folder, ".git", "info", "exclude");
    if (existsSync(join(folder, ".git", "info")) && !(existsSync(exclude) ? readFileSync(exclude, "utf8") : "").includes(sub + "/")) {
      appendFileSync(exclude, `\n${sub}/\n`);
    }
  }
}

export function orderText(folder: string, planner?: string | null): string {
  if (planner) {
    return `Build the product in ${folder} to the end, so that real customers can use it, along ${FILE} written by ${planner} (the `
      + `requirements engineer); read ${BRIEF} first. Build story by story with the skill build-loop, without waiting. You `
      + `may add technical stories (title starting with "Tech:"); changes to what the product does go to ${planner} as a `
      + `message. Every finished milestone goes to the reviewer, and at the end ${planner} accepts the product against the `
      + "brief; what they find comes back as new stories. If you cannot move on with a story, ask the CEO (a message "
      + `with wake) and keep working on another one.\n\nDone when: every story in ${FILE} is done or dropped, every `
      + 'milestone says "Reviewed: yes" and the plan says "Accepted: yes".';
  }
  return `Build the product in ${folder} to the end, so that real customers can use it. You decide what it takes and work story `
    + `by story along ${FILE} without waiting: if the file is missing, write it first (skill stories), then build with the `
    + "skill build-loop. Every finished milestone goes to the reviewer; what they find comes back as new stories in "
    + "that milestone. If you cannot move on with a story, ask the CEO (a message with wake) and keep working on "
    + `another one.\n\nDone when: every story in ${FILE} is done or dropped and every milestone says "Reviewed: yes".`;
}

export function planOrderText(folder: string, builder: string): string {
  return `Turn everything the company has about the product in ${folder} into a brief and a build plan that ${builder} (engineering) can `
    + "build without asking back. Read every source in the project (README, existing docs, prototypes, presentations, "
    + "notes) and what the CEO forwards to you. Plan only the smallest version a buyer pays for, one that engineering builds in "
    + "two days at most; what can wait goes into the brief under later, not into the plan, and comes after the first buyers. "
    + `Write ${BRIEF} with the skill product-brief, then ${FILE} with the skill stories, `
    + 'with the line "Accepted: no" at the top. Whatever only the founder or the customer can answer, ask the CEO (a '
    + "message with wake) and keep working with a written assumption meanwhile. When the plan is ready, the shell "
    + `starts engineering by itself.\n\nDone when: ${BRIEF} answers goal, users, main jobs, scope, decisions and open `
    + `questions; ${FILE} has milestones with stories and checkable acceptance criteria, starting with "Accepted: no".`;
}

/** An existing project the founder brought into the company: first find out what it is and how far it is. */
export function intakeOrderText(folder: string, builder: string): string {
  return `The founder brought an existing project into the company: ${folder}. Find out what it is and how far it really is: read `
    + "the code and every document, run it and try it as its users would, on a phone and a desktop. Then write "
    + `${BRIEF} with the skill product-brief and ${FILE} with the skill stories, with the line "Accepted: no" at the top: `
    + "what already works and you checked yourself are stories with status done, what is missing or broken are stories "
    + `with status todo. Change no code yourself; ${builder} (engineering) builds the open stories, and the shell starts `
    + "engineering by itself when the plan is ready. Whatever only the founder or a customer can answer, ask the CEO (a "
    + `message with wake) and keep working with a written assumption.\n\nDone when: ${BRIEF} answers goal, users, main jobs, scope, `
    + `decisions and open questions; ${FILE} shows what works (done) and what is open (todo), starting with "Accepted: no".`;
}

/** Acceptance rounds per product; the last one records only what stops a customer, and then the builder finishes alone. */
export const ACCEPTANCE_ROUNDS = 2;

export function acceptanceText(folder: string, builder: string, round = 1): string {
  const last = round >= ACCEPTANCE_ROUNDS
    ? `\n\nThis is acceptance round ${round} of at most ${ACCEPTANCE_ROUNDS}, the last one. Record as a new story only a gap that `
      + "stops a customer from using the product: it fails, loses their work, is unsafe or breaks a promise of the brief. "
      + 'Everything else goes as a note under a section "## Later" at the end of the file, which the build does not wait for. '
      + `If nothing stops a customer, set "Accepted: yes (date, evidence)". There is no further round: ${builder} fixes what `
      + "you record, and then the product counts as accepted."
    : "";
  return `Every milestone of the product in ${folder} is built and reviewed. Accept the product against ${BRIEF} like the customer `
    + "would, with the skill product-acceptance: does it do what the brief promises, for every user, on a phone and a "
    + "desktop, from setup to daily use? Record each gap as a new story with status todo in the right milestone (and "
    + 'set that milestone back to "Reviewed: no"), or set the line at the top to "Accepted: yes (date, evidence)". '
    + `Change no code and do not commit; ${builder} builds.\n\nDone when: the plan says "Accepted: yes" with evidence, `
    + `or every gap is in it as a new story with status todo.${last}`;
}

/** Review rounds per milestone; the last one records only what stops a customer, and then the builder finishes alone. */
export const REVIEW_ROUNDS = 2;

export function reviewText(folder: string, milestone: string, url?: string | null, round = 1): string {
  const last = round >= REVIEW_ROUNDS
    ? `\n\nThis is review round ${round} of at most ${REVIEW_ROUNDS} for milestone ${milestone}, the last one. Record as a new story only a defect `
      + "that stops a customer from using the milestone: it fails, loses their work, is unsafe or breaks a promise of the brief. "
      + 'Everything else goes as a note under a section "## Later" at the end of the file, which the build does not wait for; '
      + 'then set "Reviewed: yes (date, evidence)". There is no further round: the builder fixes what you record, without '
      + "another review."
    : "";
  return `Review milestone ${milestone} of the product in ${folder} like a demanding customer, with the skill milestone-review: every story `
    + `of the milestone in ${FILE} against its acceptance criteria, in the browser on a phone (390) and a desktop (1440)`
    + `${url ? `, also at ${url}` : ""}, the code with insecure-defaults and the interface against the anti-slop list of impeccable. Record every defect `
    + 'as a new story with status todo in that milestone. If everything holds, set "Reviewed: yes (date, evidence)" '
    + "there. Change nothing else and do not commit; building is the builder's job.\n\nDone when: below \"## "
    + `${milestone}" it says "Reviewed: yes" with evidence, or every defect is in it as a new story with status todo.${last}`;
}

function head(folder: string): string {
  const p = spawnSync("git", ["-C", folder, "rev-parse", "HEAD"], { encoding: "utf8" });
  return p.status === 0 ? p.stdout.trim() : "";
}

/**
 * Whether a review order of the shell is done, read from the plan itself: the milestone says "Reviewed: yes", or the
 * reviewer recorded a defect in it as a story still to build. Null if the plan has no such milestone.
 */
export function reviewDone(folder: string, milestone: string): boolean | null {
  const path = join(folder, FILE);
  const m = milestones(existsSync(path) ? readFileSync(path, "utf8") : "").find((x) => x.name === milestone);
  return m ? m.reviewed || m.stories.some((st) => !DONE_STATES.includes(st)) : null;
}

/** Gives an order from the shell; true if the order is with the unit. */
export type Assign = (name: string, text: string, kind: { source: string; report_to?: string; acceptance?: boolean;
  project?: string }) => boolean;

interface Builder {
  name: string;
  person?: string;
  work_folder?: string;
}

/**
 * Gives the requirements engineer the acceptance when everything is built and reviewed, once per state of the code. When
 * its rounds are used up and the last one is over, the shell counts the product as accepted instead ("closed").
 */
export function requestAcceptance(v: Builder, st: Record<string, unknown>, s: PlanState, assign: Assign,
  accepting: (folder: string) => boolean = () => false): "asked" | "closed" | null {
  if (!s.acceptance_due) return null;
  const folder = v.work_folder as string;
  const rounds = (st.acceptance_rounds ?? {}) as Record<string, number>;
  const round = (rounds[folder] ?? 0) + 1;
  if (round > ACCEPTANCE_ROUNDS) {
    if (accepting(folder)) return null;
    writeJson(closedFile(), { ...closedReviews(), [closedKey(folder, ACCEPTANCE)]: isoLocal(now(), "minutes") });
    return "closed";
  }
  const stamp = `acceptance@${head(folder)}`;
  if (st.acceptance_requested === stamp) return null;
  const text = acceptanceText(folder, v.person ?? v.name, round);
  if (assign(PLANNER, text, { source: "shell", report_to: v.name, acceptance: true, project: folder })) {
    st.acceptance_requested = stamp;
    st.acceptance_rounds = { ...rounds, [folder]: round };
    return "asked";
  }
  return null;
}

/**
 * Gives review a finished, unreviewed milestone, once per milestone and state of the code. A milestone whose rounds are
 * used up is not given again: once its last review is over, the shell counts it as reviewed. Returns what it did, or null.
 */
export function requestReview(v: Builder, st: Record<string, unknown>, s: PlanState, assign: Assign, url?: string | null,
  reviewing: (folder: string, milestone: string) => boolean = () => false): { milestone: string; closed: boolean } | null {
  const folder = v.work_folder as string;
  const rounds = (st.review_rounds ?? {}) as Record<string, number>;
  const closed: string[] = [];
  for (const m of s.to_review) {
    const key = closedKey(folder, m);
    const round = (rounds[key] ?? 0) + 1;
    if (round <= REVIEW_ROUNDS) {
      const stamp = `${m}@${head(folder)}`;
      if (st.review_requested === stamp) break;
      if (assign(REVIEWER, reviewText(folder, m, url, round), { source: "shell", report_to: v.name, project: folder })) {
        st.review_requested = stamp;
        st.review_rounds = { ...rounds, [key]: round };
        return { milestone: m, closed: false };
      }
      break;
    }
    if (reviewing(folder, m)) break;
    writeJson(closedFile(), { ...closedReviews(), [key]: isoLocal(now(), "minutes") });
    closed.push(m);
  }
  return closed.length ? { milestone: closed.join(", "), closed: true } : null;
}
