import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { folder, paths } from "@avs/core";
import { allIdeas } from "../agents/ideas.js";

// Which folders an existing project may come from.

/** Where the founder's projects may be: their home folder. Tests point it at a folder of their own. */
export const intake = { home: (): string => homedir() };

const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);

/** May this folder come into the company: in the founder's home folder, outside the installation and this code. */
export function allowedFolder(f: string): boolean {
  return inside(f, intake.home()) && f !== intake.home() && !inside(f, paths.root) && !inside(f, paths.code) && !inside(paths.code, f);
}

/**
 * The folders an existing project can come from, for the form: the folders in the company's projects folder that are
 * not a project of the company yet. The Zentrale is often opened on another device, so the founder picks from these.
 */
export function projectFolders(): string[] {
  const base = folder("company_projects");
  const taken = new Set(Object.values(allIdeas()).filter((i) => i.status !== "dropped").map((i) => i.project));
  let names: string[];
  try {
    names = readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return [];
  }
  return names.map((n) => join(base, n)).filter((f) => allowedFolder(f) && !taken.has(f)).sort();
}
