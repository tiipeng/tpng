import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { paths } from "@avs/core";

/**
 * A history of the company's configuration (roles, ceo.json, GOAL.md, the handbook ...): every change is a git commit
 * in config/, so it can be traced and taken back.
 */

/** The folder with the history; tests point it elsewhere. */
export const configRepo = { folder: (): string => paths.config };

const git = (...args: string[]) => spawnSync("git", ["-C", configRepo.folder(), ...args], { encoding: "utf8" });

/** Commits whatever changed in config/ since the last commit; creates the repository the first time. True if committed. */
export function keepConfigHistory(message = "Configuration changed"): boolean {
  if (!existsSync(configRepo.folder())) return false;
  if (!existsSync(join(configRepo.folder(), ".git"))) git("init", "-q");
  if (!git("status", "--porcelain").stdout.trim()) return false;
  git("add", "-A");
  return git("-c", "user.name=tpng", "-c", "user.email=tpng@localhost", "commit", "-q", "-m", message).status === 0;
}

/** The last changes: [date, message, files]. */
export function configHistory(n = 20): { time: string; message: string; files: string[] }[] {
  if (!existsSync(join(configRepo.folder(), ".git"))) return [];
  const out = git("log", `-${n}`, "--name-only", "--format=%x1e%cI%x1f%s").stdout;
  return out.split("\x1e").filter((b) => b.trim()).map((b) => {
    const [head, ...files] = b.trim().split("\n");
    const [time, message] = head.split("\x1f");
    return { time, message, files: files.filter(Boolean) };
  });
}
