import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { addDays, isoLocal, paths } from "@avs/core";
import { buildplanFiles } from "../agents/buildplan.js";
import { inform } from "../agents/ceo/settings.js";
import {
  addedSkills, byRole, catalog, decideSkillRequest, setTool, skillChoices, skillDescription, skillLibrary, skillNames, skillRequestsAll,
  skillsUsed, skillUsage, toolsOf,
} from "../agents/company/skills.js";
import { deliver } from "../agents/units/messages.js";
import { unitNow } from "../agents/units/settings.js";
import { people } from "./flow.js";

// The team's tools in HQ: per person what comes with the role, what the founder added, what the team learned, what a
// person asks for; and the two things the founder does with them: switch one on or off, and decide a request.

const BLOCK = /^\d{8}-\d{6}/;

/** A skill's folder name as words: "check-pages-without-chrome" → "Check pages without chrome". */
export const asWords = (name: string): string => (name.charAt(0).toUpperCase() + name.slice(1)).replaceAll("-", " ");

interface Tool {
  name: string;
  title: string;
  line: string;
  kind: "role" | "added" | "company" | "learned";
  on: boolean;
  source: string;
  license: string | null;
  version: string | null;
  uses: number;
  last: string | null;
}

export function toolsView(): Record<string, unknown> {
  const c = catalog();
  const choices = skillChoices();
  const used = skillsUsed();
  const usage = skillUsage();
  const weekAgo = isoLocal(addDays(unitNow(), -7));
  const blockSince = weekAgo.slice(0, 10).replaceAll("-", "");
  const company = skillNames(buildplanFiles.skills);
  const learned = skillNames(skillLibrary.folder());
  const added = skillNames(addedSkills.folder());
  const requests = Object.values(skillRequestsAll());
  const team = people();
  const persons = team.map((p) => {
    const mine = new Set(toolsOf(p.id));
    const removed = new Set(choices[p.id]?.remove ?? []);
    const u = used[p.id] ?? {};
    const counted = (name: string) => ({ uses: (u[name] ?? []).filter((x) => x >= weekAgo).length, last: u[name]?.at(-1) ?? null });
    const shipped = (name: string, kind: Tool["kind"]): Tool => {
      const s = c.skills[name];
      const src = c.sources[s.source];
      return { name, title: s.title, line: s.line, kind, on: mine.has(name), source: src?.name ?? s.source, license: src?.license ?? null,
        version: src?.version ?? null, ...counted(name) };
    };
    const outside = (name: string, kind: Tool["kind"], dir: string): Tool => {
      const r = requests.find((x) => x.name === name && x.status === "approved");
      return { name, title: asWords(name), line: skillDescription(join(dir, name, "SKILL.md")), kind, on: kind === "added" ? mine.has(name) : !removed.has(name),
        source: kind === "learned" ? (usage[name]?.by ?? "the team") : kind === "company" ? "the company" : (r?.source || "outside"),
        license: r?.license ?? null, version: r?.version ?? null, ...counted(name) };
    };
    // the role's own tools first, the ones everyone has after them
    const role = Object.keys(c.skills).filter((n) => byRole(c.skills[n], p.id))
      .sort((x, y) => Number(c.skills[x].roles.includes("all")) - Number(c.skills[y].roles.includes("all"))).map((n) => shipped(n, "role"));
    const extra = [...(choices[p.id]?.add ?? []).filter((n) => c.skills[n] && !byRole(c.skills[n], p.id)).map((n) => shipped(n, "added")),
      ...added.filter((n) => (choices[p.id]?.add ?? []).includes(n)).map((n) => outside(n, "added", addedSkills.folder()))];
    const shared = [...company.filter((n) => !c.skills[n]).map((n) => outside(n, "company", buildplanFiles.skills)),
      ...learned.filter((n) => !c.skills[n]).map((n) => ({ ...outside(n, "learned", skillLibrary.folder()),
        people: Object.values(used).filter((x) => x[n]?.length).length }))];
    const more = Object.keys(c.skills).filter((n) => !byRole(c.skills[n], p.id) && !mine.has(n)).map((n) => shipped(n, "role"));
    const dir = join(paths.logs, p.id);
    const blocks = existsSync(dir) ? readdirSync(dir).filter((b) => BLOCK.test(b) && b.slice(0, 8) >= blockSince).length : 0;
    return { id: p.id, name: p.name, title: p.title, image: p.image, tools: [...role, ...extra], shared, more, blocks_week: blocks,
      on: [...role, ...extra].filter((x) => x.on).length + shared.filter((x) => x.on).length,
      asks: requests.filter((r) => r.who === p.id && r.status === "open") };
  });
  const counts = new Map<string, number>();
  for (const s of Object.values(c.skills)) counts.set(s.source, (counts.get(s.source) ?? 0) + 1);
  return {
    people: persons,
    sources: Object.entries(c.sources).filter(([k]) => counts.has(k)).map(([k, s]) => ({ ...s, key: k, count: counts.get(k) ?? 0 })),
    requests: requests.filter((r) => r.status === "open"),
    counts: { shipped: Object.keys(c.skills).length, learned: learned.length, added: added.length, company: company.length },
  };
}

const known = (who: unknown): who is string => typeof who === "string" && people().some((p) => p.id === who);

/** The founder switches a skill on or off for a person; the person hears of it in their next block. */
export function setToolByFounder(d: Record<string, unknown>): boolean {
  if (!known(d.who) || typeof d.name !== "string" || typeof d.on !== "boolean") return false;
  if (!setTool(d.who, d.name, d.on)) return false;
  const title = catalog().skills[d.name]?.title ?? d.name;
  deliver("shell", d.who, d.on ? `The founder gave you the skill ${d.name} (${title}). It is in your work folder from your next block on.`
    : `The founder took the skill ${d.name} (${title}) away from you. Work without it.`);
  inform(`Founder in HQ: ${d.on ? "gave" : "took away"} the skill ${d.name} ${d.on ? "to" : "from"} ${people().find((p) => p.id === d.who)?.name}.`);
  return true;
}

/** The founder decides a person's request for a skill from outside. */
export function decideToolRequest(d: Record<string, unknown>): boolean {
  return typeof d.id === "string" && typeof d.ok === "boolean" && decideSkillRequest(d.id, d.ok);
}
