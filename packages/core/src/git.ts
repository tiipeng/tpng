import { spawnSync } from "node:child_process";

/** Output lines of a git command in a folder, or [] if it fails. */
export function gitLines(folder: string, ...args: string[]): string[] {
  const p = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8" });
  if (p.status !== 0) return [];
  const out = p.stdout.split("\n");
  if (out[out.length - 1] === "") out.pop();
  return out;
}

/** Runs git and ignores the result (like a commit that may have nothing to commit). */
export function git(folder: string, ...args: string[]): number {
  return spawnSync("git", ["-C", folder, ...args], { encoding: "utf8" }).status ?? 1;
}
