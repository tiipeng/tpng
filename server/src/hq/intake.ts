import { readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { folder, paths } from "@avs/core";
import { takenFolders } from "../agents/ideas.js";
import { projectPath } from "../agents/plans.js";

// Which folders an existing project may come from.

/** Where the founder's projects may be: their home folder. Tests point it at a folder of their own. */
export const intake = { home: (): string => homedir() };

const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);

/** May this folder come into the company: in the company's projects folder, or in the founder's home folder outside the installation; never this code. */
export function allowedFolder(f: string): boolean {
  // the company's projects folder lies inside the installation by default; the folders in it may come in
  const own = folder("company_projects");
  const elsewhere = inside(f, intake.home()) && f !== intake.home() && !inside(f, paths.root);
  return ((inside(f, own) && f !== own) || elsewhere) && !inside(f, paths.code) && !inside(paths.code, f);
}

/**
 * The folders an existing project can come from, for the form: the folders in the company's projects folder that are
 * not a project of the company yet. HQ is often opened on another device, so the founder picks from these.
 */
export function projectFolders(): string[] {
  const base = folder("company_projects");
  const taken = takenFolders();
  let names: string[];
  try {
    names = readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return [];
  }
  return names.map((n) => join(base, n)).filter((f) => allowedFolder(f) && !taken.has(projectPath(f))).sort();
}

export interface FolderList {
  path: string;
  /** The folder above, or null at the home folder. */
  parent: string | null;
  /** May this folder itself become a project? */
  allowed: boolean;
  folders: { name: string; path: string; allowed: boolean }[];
}

/**
 * The folders in a folder of the company's computer, for the form's folder browser: HQ is often opened on another
 * device, whose own file picker cannot see this computer. Only inside the founder's home folder (links resolved),
 * without hidden folders; a folder that cannot become a project is shown but not offered.
 */
export function browseFolders(asked?: string | null): FolderList | null {
  const home = intake.home();
  let at: string;
  try {
    // checked with links resolved, named as the home folder is named
    const realHome = realpathSync(home);
    const real = realpathSync(asked?.trim() || home);
    if (!inside(real, realHome)) return null;
    at = join(home, relative(realHome, real));
  } catch {
    return null;
  }
  const taken = takenFolders();
  const ok = (f: string) => allowedFolder(f) && !taken.has(projectPath(f));
  let names: string[];
  try {
    names = readdirSync(at, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return null;
  }
  return { path: at, parent: at === home ? null : dirname(at), allowed: ok(at),
    folders: names.sort((a, b) => a.localeCompare(b)).map((n) => ({ name: n, path: join(at, n), allowed: ok(join(at, n)) })) };
}
