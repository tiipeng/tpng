import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folder, isoLocal, paths, readJson, writeJson } from "@avs/core";
import { buildplanFiles } from "../buildplan.js";
import { inform } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { unitNow } from "../units/settings.js";

/**
 * The company's learned skills: when an agent solved something others will need again, it writes the way as a skill
 * (a folder with SKILL.md). Every agent gets the company's skills and the learned ones in its next block. The shell
 * counts which ones are used; the curator archives learned skills nobody used for a month.
 */

export const skillLibrary = {
  folder: (): string => folder("learned_skills"),
  archive: (): string => join(folder("archive"), "skills"),
  unusedDays: 30,
  curatorDays: 7,
};

const README = `# Learned skills

Ways of working the company found out itself, for every agent. One folder per skill with a SKILL.md:

    ---
    name: post-on-threads
    description: One sentence on when to use it.
    ---
    The steps, what to watch out for, an example. Who learned it and when.

Improve a skill that exists instead of writing a second one. A skill nobody uses for a month goes to the archive.
`;

const usageFile = () => join(paths.state, "skills_usage.json");

export interface SkillUse {
  created: string;
  uses: number;
  last?: string;
}

export const skillUsage = (): Record<string, SkillUse> => readJson<Record<string, SkillUse>>(usageFile(), {});

const skillNames = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".") && existsSync(join(dir, n, "SKILL.md"))).sort() : [];

/** Creates the library with its readme; returns the folder. */
export function ensureSkillLibrary(): string {
  const dir = skillLibrary.folder();
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "README.md"))) writeFileSync(join(dir, "README.md"), README);
  return dir;
}

/** The description line from the head of a SKILL.md. */
export function skillDescription(file: string): string {
  const head = existsSync(file) ? readFileSync(file, "utf8").slice(0, 2000) : "";
  return (/^description:\s*(.+)$/m.exec(head)?.[1] ?? "").replace(/^["']|["']$/g, "").trim();
}

/**
 * Puts the company's skills and the learned ones into the agent's work folder (.agents/skills for Codex,
 * .claude/skills for Claude Code), outside its git. The folder belongs to the shell. Returns the names.
 */
export function provideAllSkills(workFolder: string): string[] {
  const sources: [string, string][] = [...skillNames(buildplanFiles.skills).map((n) => [n, join(buildplanFiles.skills, n)] as [string, string]),
    ...skillNames(skillLibrary.folder()).map((n) => [n, join(skillLibrary.folder(), n)] as [string, string])];
  for (const sub of [".agents", ".claude"]) {
    const goal = join(workFolder, sub, "skills");
    rmSync(goal, { recursive: true, force: true });
    if (!sources.length) continue;
    mkdirSync(goal, { recursive: true });
    for (const [name, from] of sources) cpSync(from, join(goal, name), { recursive: true });
  }
  if (existsSync(join(workFolder, ".git"))) {
    const exclude = join(workFolder, ".git", "info", "exclude");
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    const lines = [".agents/skills/", ".claude/skills/"].filter((l) => !text.split("\n").includes(l));
    if (lines.length) {
      mkdirSync(join(workFolder, ".git", "info"), { recursive: true });
      writeFileSync(exclude, text + (text && !text.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n");
    }
  }
  return sources.map(([n]) => n);
}

/**
 * The founder hears of every new or changed learned skill, with who wrote it and what it is for: a skill reaches every
 * agent, so it should never change unseen. Returns the names announced.
 */
export function announceSkills(who: string): string[] {
  const seenFile = join(paths.state, "skills_seen.json");
  const seen = readJson<Record<string, number>>(seenFile, {});
  const out: string[] = [];
  for (const n of skillNames(skillLibrary.folder())) {
    const file = join(skillLibrary.folder(), n, "SKILL.md");
    const changed = statSync(file).mtimeMs;
    if (seen[n] === changed) continue;
    inform(`${n in seen ? "Skill changed" : "New skill"} by ${who}: ${n}. ${skillDescription(file)}`.trim());
    seen[n] = changed;
    out.push(n);
  }
  writeJson(seenFile, seen);
  return out;
}

/** Counts the learned skills a block read (from its events) and notes new ones. Returns the names used. */
export function countSkillUse(runDir: string): string[] {
  const names = skillNames(skillLibrary.folder());
  const usage = skillUsage();
  const now = isoLocal(unitNow());
  for (const n of names) usage[n] ??= { created: now, uses: 0 };
  const events = existsSync(join(runDir, "events.jsonl")) ? readFileSync(join(runDir, "events.jsonl"), "utf8") : "";
  const used = names.filter((n) => events.includes(`skills/${n}/`));
  for (const n of used) Object.assign(usage[n], { uses: usage[n].uses + 1, last: now });
  writeJson(usageFile(), usage);
  return used;
}

/**
 * The curator: learned skills nobody used for a month (and older than a month) go to the archive; the CEO hears which.
 * Runs at most once a week. Returns the archived names.
 */
export function curate(): string[] {
  const usage = skillUsage();
  const meta = readJson<{ last?: string }>(join(paths.state, "skills_curator.json"), {});
  const days = (iso: string | undefined) => (iso ? (unitNow().getTime() - new Date(iso).getTime()) / 86_400_000 : Infinity);
  if (days(meta.last) < skillLibrary.curatorDays) return [];
  writeJson(join(paths.state, "skills_curator.json"), { last: isoLocal(unitNow()) });
  const archived: string[] = [];
  for (const n of skillNames(skillLibrary.folder())) {
    const u = usage[n];
    if (!u || days(u.created) < skillLibrary.unusedDays || days(u.last ?? u.created) < skillLibrary.unusedDays) continue;
    mkdirSync(skillLibrary.archive(), { recursive: true });
    let goal = join(skillLibrary.archive(), n);
    for (let i = 2; existsSync(goal); i++) goal = join(skillLibrary.archive(), `${n}-${i}`);
    renameSync(join(skillLibrary.folder(), n), goal);
    delete usage[n];
    archived.push(n);
  }
  writeJson(usageFile(), usage);
  if (archived.length) {
    deliver("shell", "ceo", `The curator archived learned skills nobody used for ${skillLibrary.unusedDays} days: ${archived.join(", ")} `
      + `(in ${skillLibrary.archive()}).`);
  }
  return archived;
}

/** All skills for the Zentrale and the console: company ones and learned ones with their use. */
export function skillsView(): { name: string; kind: "company" | "learned"; description: string; uses: number | null; last: string | null }[] {
  const usage = skillUsage();
  return [
    ...skillNames(buildplanFiles.skills).map((n) => ({ name: n, kind: "company" as const, description: skillDescription(join(buildplanFiles.skills, n, "SKILL.md")),
      uses: null, last: null })),
    ...skillNames(skillLibrary.folder()).map((n) => ({ name: n, kind: "learned" as const,
      description: skillDescription(join(skillLibrary.folder(), n, "SKILL.md")), uses: usage[n]?.uses ?? 0, last: usage[n]?.last ?? null })),
  ];
}

/** The lines every agent reads about it. */
export const skillsText = (): string =>
  `- Learned skills of the company: ${skillLibrary.folder()} (read and write). When you solved something others will need again, `
  + "write the way as a skill there (<name>/SKILL.md with name and description at the top, see README.md); improve an existing "
  + "one instead of writing a second. All agents get them in their next block; unused ones go to the archive after a month.\n"
  + "- Skills from outside (skills.sh, find-skills): one installed into your work folder or globally is gone after the block. To "
  + "keep it, fetch it into a temporary folder (`git clone --depth 1` of its repository, or `npx skills add <source> --skill <name> "
  + "--copy -y` there), read all of it, then copy its folder into the learned skills; the founder hears of every new skill.";

