import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strftime } from "@avs/core";
import { unitNow } from "../units/settings.js";

/**
 * Memory with limits: the files every block reads must stay short, or each block costs more quota and the important
 * part drowns. A file over its limit gets a note to condense it; the journal moves to journal/ once a month or when it
 * is too long, and starts fresh.
 */

export const memoryLimits: Record<string, number> = { "LESSONS.md": 12_000, "STRATEGY.md": 12_000, "HANDBOOK.md": 10_000,
  "DECISIONS.md": 20_000, "ORDER.md": 8_000 };
export const journalLimit = 20_000;

/** Returns notes for the agent; archives the journal when it is due. */
export function memoryHygiene(folder: string): string[] {
  const notes: string[] = [];
  for (const [name, limit] of Object.entries(memoryLimits)) {
    const p = join(folder, name);
    if (!existsSync(p)) continue;
    const size = statSync(p).size;
    if (size > limit) {
      notes.push(`${name} is ${size} characters, over its limit of ${limit}. Condense it in this block: keep what is proven and still `
        + "true, drop what is outdated or repeated.");
    }
  }
  const journal = join(folder, "JOURNAL.md");
  if (existsSync(journal)) {
    const size = statSync(journal).size;
    const month = strftime(unitNow(), "%Y-%m");
    const started = strftime(statSync(journal).birthtime, "%Y-%m");
    if (size > journalLimit || (started < month && size > 200)) {
      const dir = join(folder, "journal");
      mkdirSync(dir, { recursive: true });
      let goal = join(dir, `JOURNAL-${started}.md`);
      for (let i = 2; existsSync(goal); i++) goal = join(dir, `JOURNAL-${started}-${i}.md`);
      const head = readFileSync(journal, "utf8").split("\n")[0].startsWith("#") ? readFileSync(journal, "utf8").split("\n")[0] : "# Journal";
      renameSync(journal, goal);
      writeFileSync(journal, `${head}\n\nEarlier entries: journal/${goal.split("/").pop()}\n`);
      notes.push(`Your journal moved to journal/${goal.split("/").pop()}; JOURNAL.md starts fresh.`);
    }
  }
  return notes;
}
