import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the code is and where the company lives. The company folder ($AVS_HOME) holds everything that belongs to one
 * company and not to the product: its constitution (config/), state (state/), logs (logs/) and history (history/).
 * Without AVS_HOME the code folder is used while it holds a company (config/), otherwise the example company.
 *
 * Everything else an installation keeps lives next to it under one root (the parent of AVS_HOME): memory (ceo/,
 * units/), project data (data/), tools, mail files, backups and the founder's personal files (founder/). Config values
 * may name these folders relative to the root, so a company moves to another machine without editing paths.
 *
 * The values are fields of one object so tests can point them at a temporary folder.
 */
const code = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function fromEnvironment() {
  const value = process.env.AVS_HOME;
  const home = value ? expandHome(value) : existsSync(join(code, "config")) ? code : join(code, "example");
  const root = value ? resolve(home, "..") : home;
  return {
    code,
    home,
    config: join(home, "config"),
    state: join(home, "state"),
    logs: join(home, "logs"),
    history: join(home, "history"),
    root,
    personal: process.env.AVS_FOUNDER || join(root, "founder"),
  };
}

export const paths = fromEnvironment();

/** Reads AVS_HOME and AVS_FOUNDER again (tests). */
export function reloadPaths(): void {
  Object.assign(paths, fromEnvironment());
}

/** ~ at the start of a path is the user's home. */
export function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

/** A folder from config: ~ is the user's home, a relative path is relative to the installation root. */
export function resolvePath(value: string): string {
  const p = expandHome(String(value));
  return isAbsolute(p) ? p : join(paths.root, p);
}

/**
 * What build tools keep in the user folder: git's settings, package caches, installed language versions, test browsers
 * and fonts. The sandboxes of agents and project servers close the user folder except these and the company's folders.
 */
export const TOOL_FOLDERS = [".gitconfig", ".config/git", ".npm", ".yarn", ".bun", ".deno", ".nvm", ".pyenv", ".cargo", ".rustup", ".gem", ".cocoapods", ".swiftpm", ".gradle", "go",
  ".cache/codex-runtimes", ".cache/uv", ".cache/prisma", ".cache/chrome-devtools-mcp", ".cache/fontconfig", "Library/Caches/ms-playwright",
  "Library/Caches/org.webkit.Playwright", "Library/Caches/pip", "Library/Caches/uv", "Library/Caches/prisma-nodejs", "Library/Python",
  "Library/Fonts"];
