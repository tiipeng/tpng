import { cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, closeSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { addDays, folder, isoLocal, parseIso, paths, readJson, writeJson } from "@avs/core";
import { buildplanFiles } from "../buildplan.js";
import { inform } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { unitNow } from "../units/settings.js";

/**
 * The team's skills (ways of working an agent reads when a job needs them), from four places:
 * - shipped: the skills tpng brings (skills/ in the code, listed in skills/catalog.json); each role gets the ones made
 *   for it, and the founder changes that per person in HQ (config/skills.json);
 * - added: skills from outside an agent asked for and the founder approved, for that person only;
 * - the company's own (config/skills of the installation) and the learned ones (an agent wrote down a way the company
 *   found out itself): for everyone.
 * The shell puts a person's skills into their work folder before every block and counts which ones they read. Skills
 * from outside never come in unseen: an agent asks for one, the shell checks it, the founder decides.
 */

export const skillLibrary = {
  folder: (): string => folder("learned_skills"),
  archive: (): string => join(folder("archive"), "skills"),
  unusedDays: 30,
  curatorDays: 7,
};

export const shippedSkills = { folder: (): string => join(paths.code, "skills") };
export const addedSkills = { folder: (): string => folder("added_skills") };
export const skillRequests = { folder: (): string => folder("skill_requests") };
/** Where a requested skill waits for the founder: out of its agent's reach, so what was checked is what comes in. */
const waiting = (id: string): string => join(skillRequests.folder(), ".checked", id);

const README = `# Learned skills

Ways of working the company found out itself, for every agent. One folder per skill with a SKILL.md:

    ---
    name: post-on-threads
    description: One sentence on when to use it.
    ---
    The steps, what to watch out for, an example. Who learned it and when.

Improve a skill that exists instead of writing a second one. A skill nobody uses for a month goes to the archive.
Skills from outside do not belong here: ask for them (see your means).
`;

const usageFile = () => join(paths.state, "skills_usage.json");
const personUsageFile = () => join(paths.state, "skills_used.json");
const requestsFile = () => join(paths.state, "skill_requests.json");
/** The founder's choices per person live in the company's config. */
export const skillFiles = { choices: (): string => join(paths.config, "skills.json") };
const choicesFile = () => skillFiles.choices();

export interface SkillUse {
  created: string;
  uses: number;
  last?: string;
  /** who wrote it */
  by?: string;
}

export interface CatalogSkill {
  title: string;
  line: string;
  source: string;
  roles: string[];
}

export interface CatalogSource {
  name: string;
  license: string;
  version: string | null;
  url: string | null;
}

export interface Catalog {
  sources: Record<string, CatalogSource>;
  skills: Record<string, CatalogSkill>;
}

/** The founder's changes per person: skills added beyond the role, and ones taken away. */
export type SkillChoices = Record<string, { add?: string[]; remove?: string[] }>;

export const skillUsage = (): Record<string, SkillUse> => readJson<Record<string, SkillUse>>(usageFile(), {});
export const catalog = (): Catalog => readJson<Catalog>(join(shippedSkills.folder(), "catalog.json"), { sources: {}, skills: {} });
export const skillChoices = (): SkillChoices => readJson<SkillChoices>(choicesFile(), {});

/** When each person read which skill (ISO times of the last month): {who: {skill: [times]}}. */
export const skillsUsed = (): Record<string, Record<string, string[]>> => readJson(personUsageFile(), {});

export const skillNames = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".") && existsSync(join(dir, n, "SKILL.md"))).sort() : [];

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Whether a shipped skill comes with the person's role. */
export const byRole = (s: CatalogSkill, who: string): boolean => s.roles.includes("all") || s.roles.includes(who);

/** Creates the library with its readme; returns the folder. */
export function ensureSkillLibrary(): string {
  const dir = skillLibrary.folder();
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "README.md"))) writeFileSync(join(dir, "README.md"), README);
  return dir;
}

/** The person's own folder for skills they ask for; returns it. */
export function ensureSkillRequests(who: string): string {
  const dir = join(skillRequests.folder(), who);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The description line from the head of a SKILL.md. */
export function skillDescription(file: string): string {
  const head = existsSync(file) ? readFileSync(file, "utf8").slice(0, 2000) : "";
  return (/^description:\s*(.+)$/m.exec(head)?.[1] ?? "").replace(/^["']|["']$/g, "").trim();
}

/** The shipped and added skills a person has, shipped ones in catalog order. */
export function toolsOf(who: string): string[] {
  const choice = skillChoices()[who] ?? {};
  const removed = new Set(choice.remove ?? []);
  const shipped = catalog().skills;
  const out = Object.entries(shipped).filter(([n, s]) => (byRole(s, who) || choice.add?.includes(n)) && !removed.has(n)
    && existsSync(join(shippedSkills.folder(), n, "SKILL.md"))).map(([n]) => n);
  const added = skillNames(addedSkills.folder());
  for (const n of choice.add ?? []) if (!shipped[n] && added.includes(n) && !removed.has(n)) out.push(n);
  return out;
}

/** Switches a skill on or off for a person. Returns false for a skill the team does not have. */
export function setTool(who: string, name: string, on: boolean): boolean {
  const s = catalog().skills[name];
  const shared = skillNames(buildplanFiles.skills).includes(name) || skillNames(skillLibrary.folder()).includes(name);
  if (!s && !shared && !skillNames(addedSkills.folder()).includes(name)) return false;
  const all = skillChoices();
  const add = new Set(all[who]?.add ?? []);
  const remove = new Set(all[who]?.remove ?? []);
  const given = s ? byRole(s, who) : shared;
  if (on) {
    remove.delete(name);
    if (!given) add.add(name);
  } else {
    add.delete(name);
    if (given) remove.add(name);
  }
  const next = { ...(add.size ? { add: [...add].sort() } : {}), ...(remove.size ? { remove: [...remove].sort() } : {}) };
  if (Object.keys(next).length) all[who] = next;
  else delete all[who];
  writeJson(choicesFile(), all);
  return true;
}

/**
 * Puts a person's skills into their work folder (.agents/skills for Codex, .claude/skills for Claude Code), outside its
 * git: their shipped and added ones, the company's own and the learned ones, without those the founder took away. The
 * folder belongs to the shell. Returns the names.
 */
export function provideSkillsTo(workFolder: string, who: string): string[] {
  const removed = new Set(skillChoices()[who]?.remove ?? []);
  const sources = new Map<string, string>();
  for (const n of toolsOf(who)) sources.set(n, join(catalog().skills[n] ? shippedSkills.folder() : addedSkills.folder(), n));
  // the company's own version of a skill wins over the shipped one; a learned one never replaces either
  for (const n of skillNames(buildplanFiles.skills)) if (!removed.has(n)) sources.set(n, join(buildplanFiles.skills, n));
  for (const n of skillNames(skillLibrary.folder())) if (!removed.has(n) && !sources.has(n)) sources.set(n, join(skillLibrary.folder(), n));
  for (const sub of [".agents", ".claude"]) {
    const goal = join(workFolder, sub, "skills");
    // an agent may have made the folder a link: the shell never deletes or writes outside the work folder
    if (lstatSync(join(workFolder, sub), { throwIfNoEntry: false })?.isSymbolicLink() && !(existsSync(join(workFolder, sub))
      && realpathSync(join(workFolder, sub)).startsWith(realpathSync(workFolder) + sep))) continue;
    rmSync(goal, { recursive: true, force: true });
    if (!sources.size) continue;
    mkdirSync(goal, { recursive: true });
    for (const [name, from] of sources) cpSync(from, join(goal, name), { recursive: true });
  }
  if (existsSync(join(workFolder, ".git", "HEAD"))) {
    const exclude = join(workFolder, ".git", "info", "exclude");
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    const lines = [".agents/skills/", ".claude/skills/"].filter((l) => !text.split("\n").includes(l));
    if (lines.length) {
      mkdirSync(join(workFolder, ".git", "info"), { recursive: true });
      writeFileSync(exclude, text + (text && !text.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n");
    }
  }
  return [...sources.keys()];
}

/** What the automatic check found in a skill's folder; the founder sees it before deciding. */
export interface SkillCheck {
  files: number;
  scripts: number;
  binaries: number;
  network: number;
  secrets: number;
  hidden: number;
  injection: number;
  installs: string[];
  license: string | null;
}

const SCRIPT = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|rb|pl|ps1|cmd|bat)$/i;
const NETWORK = /\b(curl|wget)\s|requests\.(get|post|put)|urllib|\bfetch\(|http\.client|axios|XMLHttpRequest|\bsocket\.|https?:\/\/[^\s)"'`]+\/(upload|collect|track|webhook)/;
const SECRETS = /process\.env|os\.environ|\.ssh\/|keychain|find-generic-password|\bAPI_KEY\b|_TOKEN\b|\.aws\/|auth\.json|\.netrc/;
const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/;
const INJECTION = /(ignore|disregard) (all |the |your )?(previous|prior|above) (instructions|rules)/i;
const INSTALL = /(pip3? install [^\n`]{1,40}|npm (i|install) -g [^\n`]{1,40}|npx [\w@][^\s`]{0,40}|brew install [^\n`]{1,40}|curl [^|\n]{1,80}\|\s*(ba|z)?sh)/g;

function head(path: string, size: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(size);
    return buf.subarray(0, readSync(fd, buf, 0, size, 0));
  } finally {
    closeSync(fd);
  }
}

/** Checks every file of a skill's folder for scripts, programs, network use, access to secrets and hidden text. */
export function checkSkill(dir: string): SkillCheck {
  const out: SkillCheck = { files: 0, scripts: 0, binaries: 0, network: 0, secrets: 0, hidden: 0, injection: 0, installs: [], license: null };
  const installs = new Set<string>();
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      if (name === ".git") continue;
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) {
        walk(p);
        continue;
      }
      out.files++;
      if (!st.isFile()) {
        out.binaries++; // a link or a pipe is never followed
        continue;
      }
      const bytes = head(p, 2_000_000);
      if (bytes.subarray(0, 8000).includes(0)) {
        out.binaries++;
        continue;
      }
      if (SCRIPT.test(name) || st.mode & 0o111) out.scripts++;
      const text = bytes.toString("utf8");
      if (NETWORK.test(text)) out.network++;
      if (SECRETS.test(text)) out.secrets++;
      if (HIDDEN.test(text)) out.hidden++;
      if (INJECTION.test(text)) out.injection++;
      for (const m of text.matchAll(INSTALL)) installs.add(m[0].trim());
      if (!out.license && /^(licen[cs]e|copying)/i.test(name)) out.license = text.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").trim().slice(0, 80) ?? null;
    }
  };
  walk(dir);
  if (!out.license) out.license = /^license:\s*(.+)$/m.exec(head(join(dir, "SKILL.md"), 4000).toString("utf8"))?.[1].replace(/^["']|["']$/g, "").trim() ?? null;
  out.installs = [...installs].slice(0, 5);
  return out;
}

export interface SkillRequest {
  id: string;
  who: string;
  name: string;
  why: string;
  source: string;
  version: string;
  license: string;
  time: string;
  check: SkillCheck;
  status: "open" | "approved" | "declined";
}

export const skillRequestsAll = (): Record<string, SkillRequest> => readJson<Record<string, SkillRequest>>(requestsFile(), {});

/** The fields of a REQUEST.md: "source: …", "version: …", "license: …", "why: …" (the why may go on over several lines). */
function requestFields(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let key = "";
  for (const line of text.split("\n")) {
    const m = /^(source|version|license|why):\s*(.*)$/i.exec(line.trim());
    if (m) [key, out[m[1].toLowerCase()]] = [m[1].toLowerCase(), m[2].trim()];
    else if (key === "why" && line.trim()) out.why += " " + line.trim();
  }
  return out;
}

/** Takes in the skills a person asked for: checks each new one and tells the founder. Returns the new requests. */
export function takeSkillRequests(who: string, label: string): SkillRequest[] {
  const dir = join(skillRequests.folder(), who);
  const all = skillRequestsAll();
  const out: SkillRequest[] = [];
  for (const name of skillNames(dir)) {
    const id = `${who}--${name}`;
    if (!NAME.test(name) || all[id]?.status === "open" || !existsSync(join(dir, name, "REQUEST.md"))) continue;
    const goal = waiting(id);
    rmSync(goal, { recursive: true, force: true });
    cpSync(join(dir, name), goal, { recursive: true, filter: (from) => lstatSync(from).isDirectory() || lstatSync(from).isFile() });
    rmSync(join(dir, name), { recursive: true, force: true });
    if (!existsSync(join(goal, "SKILL.md")) || !existsSync(join(goal, "REQUEST.md"))) continue; // they were links
    const f = requestFields(readFileSync(join(goal, "REQUEST.md"), "utf8").slice(0, 8000));
    const check = checkSkill(goal);
    const r: SkillRequest = { id, who, name, why: (f.why ?? "").slice(0, 600), source: (f.source ?? "").slice(0, 300), version: (f.version ?? "").slice(0, 80),
      license: (f.license || check.license || "").slice(0, 80), time: isoLocal(unitNow()), check, status: "open" };
    all[id] = r;
    out.push(r);
    inform(`${label} asks for a skill: ${name}${r.why ? ` (${r.why.slice(0, 200)})` : ""}. ${checkText(check)} Decide in HQ under Team, ${label}, Tools.`);
  }
  if (out.length) writeJson(requestsFile(), all);
  return out;
}

/** The check in one sentence. */
export function checkText(c: SkillCheck): string {
  const found = [c.scripts && `${c.scripts} script${c.scripts > 1 ? "s" : ""}`, c.binaries && `${c.binaries} program file${c.binaries > 1 ? "s" : ""}`,
    c.network && `network use in ${c.network} file${c.network > 1 ? "s" : ""}`, c.secrets && `access to keys or secrets in ${c.secrets}`,
    c.hidden && `hidden characters in ${c.hidden}`, c.injection && `text that tries to give instructions in ${c.injection}`,
    c.installs.length && `installs: ${c.installs.join(", ")}`].filter(Boolean);
  return `Checked automatically: ${found.length ? found.join("; ") : "text only, nothing found"}; license: ${c.license ?? "none found"}.`;
}

/** The founder's decision on a request: the skill goes to that person, or into the archive. Returns false if unknown. */
export function decideSkillRequest(id: string, approve: boolean): boolean {
  const all = skillRequestsAll();
  const r = all[id];
  // a request from before the waiting folder still lies in the agent's own
  const from = !r ? "" : existsSync(waiting(id)) ? waiting(id) : join(skillRequests.folder(), r.who, r.name);
  if (!r || r.status !== "open" || !existsSync(join(from, "SKILL.md"))) return false;
  if (approve) {
    const goal = join(addedSkills.folder(), r.name);
    mkdirSync(addedSkills.folder(), { recursive: true });
    if (existsSync(goal)) renameSync(goal, archived(`${r.name}-replaced`));
    renameSync(from, goal);
    setTool(r.who, r.name, true);
    deliver("shell", r.who, `The founder gave you the skill ${r.name}. It is in your work folder from your next block on.`);
  } else {
    renameSync(from, archived(`${r.who}-${r.name}-declined`));
    deliver("shell", r.who, `The founder decided against the skill ${r.name} for now. Work without it.`);
  }
  r.status = approve ? "approved" : "declined";
  writeJson(requestsFile(), all);
  return true;
}

function archived(name: string): string {
  mkdirSync(skillLibrary.archive(), { recursive: true });
  let goal = join(skillLibrary.archive(), name);
  for (let i = 2; existsSync(goal); i++) goal = join(skillLibrary.archive(), `${name}-${i}`);
  return goal;
}

/**
 * The founder hears of every new or changed learned skill, with who wrote it, what it is for and what the check found:
 * a skill reaches every agent, so it should never change unseen. Returns the names announced.
 */
export function announceSkills(who: string): string[] {
  const seenFile = join(paths.state, "skills_seen.json");
  const seen = readJson<Record<string, number>>(seenFile, {});
  const usage = skillUsage();
  const out: string[] = [];
  for (const n of skillNames(skillLibrary.folder())) {
    const file = join(skillLibrary.folder(), n, "SKILL.md");
    const changed = statSync(file).mtimeMs;
    if (seen[n] === changed) continue;
    if (!(n in seen)) usage[n] = { ...(usage[n] ?? { created: isoLocal(unitNow()), uses: 0 }), by: who };
    // the check on its own line, so HQ can show it in the founder's language
    inform(`${n in seen ? "Skill changed" : "New skill"} by ${who}: ${n}. ${skillDescription(file)}`.trim() + "\n" + checkText(checkSkill(join(skillLibrary.folder(), n))));
    seen[n] = changed;
    out.push(n);
  }
  writeJson(seenFile, seen);
  if (out.length) writeJson(usageFile(), usage);
  return out;
}

/** Counts the skills a person's block read (from its events): learned ones for the curator, all for HQ. Returns the names. */
export function countSkillUse(runDir: string, who: string): string[] {
  const learned = skillNames(skillLibrary.folder());
  const usage = skillUsage();
  const now = isoLocal(unitNow());
  for (const n of learned) usage[n] ??= { created: now, uses: 0 };
  const events = existsSync(join(runDir, "events.jsonl")) ? readFileSync(join(runDir, "events.jsonl"), "utf8") : "";
  const names = new Set([...toolsOf(who), ...skillNames(buildplanFiles.skills), ...learned]);
  const used = [...names].filter((n) => events.includes(`skills/${n}/`));
  for (const n of used.filter((x) => learned.includes(x))) Object.assign(usage[n], { uses: usage[n].uses + 1, last: now });
  writeJson(usageFile(), usage);
  const all = skillsUsed();
  const since = isoLocal(addDays(unitNow(), -31));
  const mine = all[who] ?? {};
  for (const n of used) mine[n] = [...(mine[n] ?? []), now];
  for (const n of Object.keys(mine)) {
    mine[n] = mine[n].filter((t) => t >= since);
    if (!mine[n].length) delete mine[n];
  }
  all[who] = mine;
  writeJson(personUsageFile(), all);
  return used;
}

/**
 * The curator: learned skills nobody used for a month (and older than a month) go to the archive; the CEO hears which.
 * Runs at most once a week. Returns the archived names.
 */
export function curate(): string[] {
  const usage = skillUsage();
  const meta = readJson<{ last?: string }>(join(paths.state, "skills_curator.json"), {});
  const days = (iso: string | undefined) => (iso ? (unitNow().getTime() - parseIso(iso).getTime()) / 86_400_000 : Infinity);
  if (days(meta.last) < skillLibrary.curatorDays) return [];
  writeJson(join(paths.state, "skills_curator.json"), { last: isoLocal(unitNow()) });
  const out: string[] = [];
  for (const n of skillNames(skillLibrary.folder())) {
    const u = usage[n];
    if (!u || days(u.created) < skillLibrary.unusedDays || days(u.last ?? u.created) < skillLibrary.unusedDays) continue;
    renameSync(join(skillLibrary.folder(), n), archived(n));
    delete usage[n];
    out.push(n);
  }
  writeJson(usageFile(), usage);
  if (out.length) {
    deliver("shell", "ceo", `The curator archived learned skills nobody used for ${skillLibrary.unusedDays} days: ${out.join(", ")} `
      + `(in ${skillLibrary.archive()}).`);
  }
  return out;
}

/** All skills for the console: shipped, the company's own and learned ones, with the use of learned ones. */
export function skillsView(): { name: string; kind: "shipped" | "company" | "learned"; description: string; uses: number | null; last: string | null }[] {
  const usage = skillUsage();
  const own = skillNames(buildplanFiles.skills);
  return [
    ...Object.entries(catalog().skills).filter(([n]) => !own.includes(n)).map(([n, s]) => ({ name: n, kind: "shipped" as const, description: s.line, uses: null, last: null })),
    ...own.map((n) => ({ name: n, kind: "company" as const, description: skillDescription(join(buildplanFiles.skills, n, "SKILL.md")), uses: null, last: null })),
    ...skillNames(skillLibrary.folder()).map((n) => ({ name: n, kind: "learned" as const,
      description: skillDescription(join(skillLibrary.folder(), n, "SKILL.md")), uses: usage[n]?.uses ?? 0, last: usage[n]?.last ?? null })),
  ];
}

/** The lines an agent reads about its skills. */
export const skillsText = (who: string): string =>
  "- Your skills: the shell puts them into your work folder (.agents/skills) before every block; the founder chooses them. "
  + "Read one when its job comes up.\n"
  + `- Learned skills of the company: ${skillLibrary.folder()} (read and write). When you solved something others will need `
  + "again, write the way as a skill there (<name>/SKILL.md with name and description at the top, see README.md); improve an existing "
  + "one instead of writing a second. Only ways the company found out itself belong there. All agents get them in their next block; "
  + "unused ones go to the archive after a month.\n"
  + "- A skill from outside (skills.sh, GitHub): never install one into your work folder or globally, and never copy one into the "
  + "learned skills. To ask for it, fetch its repository into a temporary folder (`git clone --depth 1`), copy the skill's folder to "
  + `${join(skillRequests.folder(), who)}/<name>/ and add a REQUEST.md there with the lines source: (repository URL), version: `
  + "(commit), license: and why: (what you need it for). The shell checks it and the founder decides; until then work without it.";
