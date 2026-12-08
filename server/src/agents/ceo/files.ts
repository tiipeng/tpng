import { realpathSync, statSync } from "node:fs";
import { relative, sep } from "node:path";
import { folder, log } from "@avs/core";
import { agentSetup } from "@avs/runtimes";
import type { CeoConfig } from "./settings.js";

const FILE_MAX = 20_000_000;

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** A file the CEO may hand to the founder: from the company's own work folders, nothing hidden, at most 20 MB; null otherwise. */
export function founderFile(c: Pick<CeoConfig, "work_folder" | "memory" | "more_folders">, path: string): string | null {
  // the units' folders too: the CEO passes on what a colleague made
  const roots = [c.work_folder, c.memory, ...c.more_folders, agentSetup.lab, folder("units")].map(real);
  try {
    const file = realpathSync(path);
    const root = roots.find((r) => file.startsWith(r + sep));
    const hidden = root && relative(root, file).split(sep).some((part) => part.startsWith("."));
    if (root && !hidden && statSync(file).isFile() && statSync(file).size < FILE_MAX) return file;
  } catch {
    // not there
  }
  return null;
}

export const founderFiles = (c: CeoConfig, paths: string[]): string[] => paths.flatMap((p) => {
  const file = founderFile(c, p);
  if (!file) log(`Attachment refused: ${p}`);
  return file ? [file] : [];
});
