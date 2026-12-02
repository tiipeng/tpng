import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_FOLDERS, folder, KNOWN, LEGACY_NAMES, credentials, paths, serviceLabel, SERVICES } from "@avs/core";
import { which } from "@avs/runtimes";
import { differences, loaded, plistPath, searchPath } from "./services.js";

/**
 * Is this machine set up for the installation: tools, Codex login, folders, credentials, services. Reads no secret:
 * for a credential it only asks whether the keychain entry exists.
 */

export const TOOLS = ["node", "git", "codex", "gh", "cloudflared"];
/** Tools a company can start without: GitHub for backups, cloudflared for its own addresses. */
const LATER_TOOLS = new Set(["gh", "cloudflared"]);

/** The runtime the company chose in config/ceo.json (Codex unless it names another). */
function chosenRuntime(): string {
  try {
    const name = (JSON.parse(readFileSync(join(paths.config, "ceo.json"), "utf8")) as { runtime?: string }).runtime;
    return name === "claude" || name === "gemini" ? name : "codex";
  } catch {
    return "codex";
  }
}
/** Folders only the founder's accounts may read. */
const PRIVATE = new Set(["signed_in_browser", "mail_files"]);

export const machine = {
  /** Does the keychain entry avs-<name> exist? Without -w: the value itself is never read. */
  hasCredential(name: string): boolean {
    const exists = (n: string) => spawnSync("security", ["find-generic-password", "-a", "avs", "-s", credentials.entry(n)]).status === 0;
    return exists(name) || (name in LEGACY_NAMES && exists(LEGACY_NAMES[name]));
  },
  codexSignedIn(): boolean {
    return spawnSync(which("codex", searchPath()), ["login", "status"], { env: { ...process.env, PATH: searchPath() } }).status === 0;
  },
};

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

/** [missing points, report]. */
export function checkMachine(): [number, string] {
  const lines: string[] = [];
  let missing = 0;
  let later = 0;
  // later: a means the company can start without; it is named with its next step but does not count as missing
  const line = (ok: boolean, text: string, todo = "", optional = false) => {
    if (!ok && !optional) missing++;
    if (!ok && optional) later++;
    lines.push((ok ? "ok      " : optional ? "later   " : "MISSING ") + text + (ok || !todo ? "" : "\n      → " + todo));
  };
  const runtime = chosenRuntime();
  const tools = [...TOOLS.filter((t) => t !== "codex"), runtime];
  for (const t of tools) line(which(t, searchPath()) !== t, `tool ${t}`, "install it (for example with Homebrew)", LATER_TOOLS.has(t));
  if (runtime === "codex" && which("codex", searchPath()) !== "codex") line(machine.codexSignedIn(), "Codex signed in", "codex login");
  for (const name of Object.keys(DEFAULT_FOLDERS)) line(isDir(folder(name)), `folder ${name} (${folder(name)})`, "tpng folders");
  for (const [name, what] of Object.entries(KNOWN)) {
    line(machine.hasCredential(name), `credential ${what}`, credentials.setupHint(name).split("Set up: ").at(-1), true);
  }
  for (const name of Object.keys(SERVICES)) {
    const label = serviceLabel(name);
    const d = differences(name);
    line(!d.length, `service ${label} set up`, "tpng services --install");
    if (!d.length) lines.push("      " + (loaded(label) ? "running" : `unloaded (launchctl bootstrap gui/$(id -u) ${plistPath(label)})`));
  }
  lines.push("\n" + (missing ? `${missing} points missing.` : "Everything needed is set up.")
    + (later ? ` ${later} optional means can come later (mail, Telegram, website, payments).` : ""));
  return [missing, lines.join("\n")];
}

/** Creates missing folders; private ones only for the owner. */
export function createFolders(): string[] {
  const out: string[] = [];
  for (const name of Object.keys(DEFAULT_FOLDERS)) {
    const p = folder(name);
    if (!isDir(p)) {
      mkdirSync(p, { recursive: true, mode: PRIVATE.has(name) ? 0o700 : 0o755 });
      out.push(`created: ${p}`);
    }
  }
  return out;
}
