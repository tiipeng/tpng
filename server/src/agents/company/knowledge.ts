import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folder, paths, readJson, writeJson } from "@avs/core";

/**
 * The company's shared knowledge: one folder every unit and the CEO read and write, one file per topic (customers,
 * products, channels, competitors, lessons ...). The handbook stays what binds (what we sell and promise); here are
 * the facts everyone found out. Git keeps every state.
 */

export const knowledge = {
  folder: (): string => folder("knowledge"),
};

/** A topic file over this many characters gets a note to condense it before more is added. */
export const KNOWLEDGE_LIMIT = 15_000;
/** At most this many new entries are shown in a block; the rest is counted. */
export const NEWS_SHOWN = 5;

const git = (dir: string, args: string[]): string => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
};
const seenFile = () => join(paths.state, "knowledge_seen.json");
const ENTRY = /^-?\s*\d\d\.\d\d\.\d{4}\b/;

const README = `# Shared knowledge

What the company found out, for everyone. One file per topic, for example customers.md, products.md, channels.md,
competitors.md, lessons.md; list every file here with one line on what is in it.

Every entry: the fact, the date, who wrote it and the source (link, mail id, file). Correct an entry that turned out
wrong and say why; never delete what others wrote. Opinions and plans belong in your own folder, not here.
`;

/** Creates the folder with its index and a git repository if they are missing; returns the folder. */
export function ensureKnowledge(): string {
  const dir = knowledge.folder();
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "README.md"))) writeFileSync(join(dir, "README.md"), README);
  if (!existsSync(join(dir, ".git"))) spawnSync("git", ["-C", dir, "init", "-q"]);
  return dir;
}

/** Keeps what changed in a block; the author is the agent. */
export function commitKnowledge(who: string, message: string): void {
  const dir = knowledge.folder();
  if (!existsSync(join(dir, ".git"))) return;
  spawnSync("git", ["-C", dir, "add", "-A"]);
  spawnSync("git", ["-C", dir, "-c", `user.name=${who}`, "-c", "user.email=agent@localhost", "commit", "-q", "-m", message]);
}

/** The lines every agent reads about it, with a note for every topic file that grew too long. */
export function knowledgeText(): string {
  const dir = knowledge.folder();
  const long = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md")
    .map((f) => [f, statSync(join(dir, f)).size] as const).filter(([, n]) => n > KNOWLEDGE_LIMIT) : [];
  return `- Shared knowledge of the company: ${dir} (read and write). Read README.md there at the start of an order; `
    + "add what you found out that others need, with date, your name and source; never delete what others wrote. One file per "
    + "topic (customers, channels, competitors, prices, lessons …), not per product. The shell commits the folder after "
    + "your block; do not run git there."
    + long.map(([f, n]) => ` ${f} has ${n} characters, over ${KNOWLEDGE_LIMIT}: before you add to it, condense it (merge what repeats, `
      + "keep every fact with its source, move what belongs to another topic into that topic's file).").join("");
}

/**
 * What others added to the shared knowledge since this agent's last block: one line per new entry, at most NEWS_SHOWN.
 * Remembers what the agent has seen; the first time it shows nothing, so nobody gets the whole history at once.
 */
export function knowledgeNews(who: string, person: string | null): string[] {
  const dir = knowledge.folder();
  if (!existsSync(join(dir, ".git"))) return [];
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  if (!head) return [];
  const seen = readJson<Record<string, string>>(seenFile(), {});
  const from = seen[who];
  if (from !== head) writeJson(seenFile(), { ...seen, [who]: head });
  if (!from || from === head) return [];
  const news: string[] = [];
  let file = "";
  for (const line of git(dir, ["diff", "-U0", `${from}..${head}`, "--", "*.md"]).split("\n")) {
    if (line.startsWith("+++ ")) file = line.replace(/^\+\+\+ (b\/)?/, "");
    else if (line.startsWith("+") && file !== "README.md") {
      const text = line.slice(1).trim();
      if (ENTRY.test(text) && !(person && new RegExp(`·\\s*${person}\\b`).test(text))) news.push(`- ${file}: ${text.split(/\s+/).join(" ").slice(0, 200)}`);
    }
  }
  if (!news.length) return [];
  return ["", "## New in the shared knowledge since your last block (others wrote it; open the file for sources)",
    ...news.slice(-NEWS_SHOWN), ...(news.length > NEWS_SHOWN ? [`- and ${news.length - NEWS_SHOWN} more new entries`] : [])];
}
