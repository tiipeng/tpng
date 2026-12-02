import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_FOLDERS, expandHome, paths } from "@avs/core";

/**
 * tpng init: a new company from the example. It copies the example's configuration (team, roles, goal, limits) and the
 * founder's files into AVS_HOME and the folders next to it, and says what to fill in. An existing company stays as it is.
 */

const NEXT = `Next:
  1. {config}/instance.json: your domain, a service prefix, the Telegram chat, the Zentrale's address
  2. {config}/ceo.json: the studio's name, your name, the team (switch on whom you want)
  3. {config}/GOAL.md: the goal, the budget and the limits
  4. {founder}/FOUNDER.md: how you think and decide; sender.json: the company's mail sender
  5. tpng setup        sign in the agents' runtimes (Codex, optionally Claude Code)
  6. tpng check        what is still missing on this machine
  7. tpng services --install, then tpng: talk to your CEO`;

/** Creates the company in home (AVS_HOME); returns the lines to show, or null if a company is already there. */
export function init(home: string): string[] | null {
  const config = join(home, "config");
  if (existsSync(config)) return null;
  const root = resolve(home, "..");
  cpSync(join(paths.code, "example", "config"), config, { recursive: true });
  const founder = join(root, "founder");
  if (!existsSync(founder)) cpSync(join(paths.code, "example", "founder"), founder, { recursive: true });
  for (const d of ["state", "logs", "history"]) mkdirSync(join(home, d), { recursive: true });
  const decisions = join(home, "history", "DECISIONS.md");
  if (!existsSync(decisions)) writeFileSync(decisions, "# Decisions\n\nThe founder's decisions, with their own words.\n");
  const folders = (JSON.parse(readFileSync(join(config, "instance.json"), "utf8")) as { folders?: Record<string, string> }).folders ?? {};
  const created: string[] = [];
  for (const [name, f] of Object.entries(DEFAULT_FOLDERS)) {
    const p = resolve(root, expandHome(folders[name] ?? f));
    if (p.startsWith(root + "/") && !existsSync(p)) {
      mkdirSync(p, { recursive: true, mode: ["signed_in_browser", "mail_files"].includes(name) ? 0o700 : 0o755 });
      created.push(p);
    }
  }
  return [`A new company is in ${home}, from the invented example (Example Studio).`, `Folders next to it: ${created.length ? created.join(", ") : "all there"}`, "",
    NEXT.replaceAll("{config}", config).replaceAll("{founder}", founder)];
}
