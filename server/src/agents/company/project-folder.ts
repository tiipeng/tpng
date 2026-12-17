import { appendFileSync, type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitLines } from "@avs/core";

/**
 * One folder per project holds everything of it: the product at its root (docs/ for plans, public/ for its page), and in
 * team/<unit>/ the files each unit makes for it, such as texts, pictures, videos, lists and evidence. So the founder finds
 * a project's work in one place instead of spread over the units' own folders. team/ stays out of git: it may hold
 * contacts and drafts, and no push of the project to GitHub may carry them. The nightly copy of the company keeps it.
 */
export const TEAM = "team";

export const teamFolder = (project: string, unit: string): string => join(project, TEAM, unit);

export const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The address of a repository on GitHub as a link, from any form git knows it by; null for anything else. */
export function githubOf(remote: string): string | null {
  const m = /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

/** The project's repository: the one the founder gave, else the folder's origin when it is on GitHub. */
export function repoOf(folder: string | null, given: string | null): string | null {
  if (given) return given;
  if (!folder || !isDir(join(folder, ".git"))) return null;
  const origin = gitLines(folder, "remote", "get-url", "origin")[0];
  return origin ? githubOf(origin) : null;
}

function keepOutOfGit(folder: string): void {
  if (!isDir(join(folder, ".git"))) {
    // no repository yet (the builder's first block makes one, also after a restore), a worktree or a part of a larger one
    const ignore = join(folder, TEAM, ".gitignore");
    if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
    return;
  }
  mkdirSync(join(folder, ".git", "info"), { recursive: true });
  const exclude = join(folder, ".git", "info", "exclude");
  const has = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!has.split("\n").includes(`/${TEAM}/`)) appendFileSync(exclude, (has && !has.endsWith("\n") ? "\n" : "") + `/${TEAM}/\n`);
}

/** The unit's folder in every project that has a folder here, made if missing and kept out of git. */
export function teamFolders(unit: string, projects: { name: string; folder: string | null }[]): { project: string; folder: string }[] {
  return projects.flatMap((p) => {
    if (!p.folder || !isDir(p.folder)) return [];
    const f = teamFolder(p.folder, unit);
    try {
      mkdirSync(f, { recursive: true });
      keepOutOfGit(p.folder);
    } catch {
      return [];
    }
    return [{ project: p.name, folder: f }];
  });
}

export interface FolderPart {
  /** Relative to the project folder, such as "docs" or "team/marketing". */
  path: string;
  files: number;
}

const SKIP = new Set(["node_modules", "__pycache__", "venv", "dist", "build", "target"]);
const MAX = 5000;

function count(dir: string, left = { n: MAX }): number {
  let n = 0;
  let names: Dirent[];
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of names) {
    if (left.n <= 0) break;
    if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
    if (e.isDirectory()) n += count(join(dir, e.name), left);
    else if (e.isFile()) {
      n++;
      left.n--;
    }
  }
  return n;
}

const seen = new Map<string, { at: number; parts: FolderPart[] }>();

/**
 * What a project folder holds, for HQ: its folders with how many files each has, the team's one per unit. Hidden folders and
 * libraries are left out; counted again at most once a minute.
 */
export function layoutOf(folder: string, now = Date.now()): FolderPart[] {
  const hit = seen.get(folder);
  if (hit && now - hit.at < 60_000) return hit.parts;
  const parts: FolderPart[] = [];
  let names: Dirent[] = [];
  try {
    names = readdirSync(folder, { withFileTypes: true });
  } catch {
    // a missing folder holds nothing
  }
  const dirs = names.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)).map((e) => e.name).sort();
  for (const d of dirs.filter((x) => x !== TEAM)) parts.push({ path: d, files: count(join(folder, d)) });
  if (dirs.includes(TEAM)) {
    for (const u of readdirSync(join(folder, TEAM), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort()) {
      parts.push({ path: `${TEAM}/${u}`, files: count(join(folder, TEAM, u)) });
    }
  }
  seen.set(folder, { at: now, parts });
  return parts;
}
