import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { DEFAULT_FOLDERS, folder, masterKeyFile, ownNode, paths, secretsFolder, secretStore, TOOL_FOLDERS } from "@avs/core";
import type { CeoConfig } from "@avs/shared";
import { runtimeHome } from "./agent-config.js";

/** Where agents find programs, and where the Codex of this user keeps its configuration. Tests replace the values. */
export const agentSetup = {
  /** Outside the user folder, so the runtimes can block the whole user folder for reading. */
  get lab(): string {
    return folder("lab");
  },
  envKeys: ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR", "TERM"],
  /** The installer's own Node comes first, so a company works on a Mac without any other. */
  path: [...(ownNode() ? [join(ownNode()!, "bin")] : []), "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"].join(":"),
  /**
   * Where else the shell finds the runtimes it starts: the user's own programs (npm --prefix ~/.local on a Linux server,
   * Claude's installer on a Mac). Not on the agents' PATH; only the shell looks here, after the agents' PATH.
   */
  programDirs: [join(homedir(), ".local", "bin")],
  /** The user's own Codex configuration, used when the company has no Codex home of its own. */
  codexConfig: join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"),
  /** The user's own Codex conversations. */
  sessions: join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"),
};

/** Folders blocked for every agent's commands; the keychain is out of reach inside the sandbox anyway. */
export const SECRET_DIRS = [".ssh", ".codex", ".aws", ".gnupg", ".config/gh", ".netrc", ".docker", "Library/Keychains"];

/**
 * Everything no agent may read: the secret folders and, when the human handover (Temano) is installed, the folder
 * with its access key. Its command in ~/.local/bin names the program, and the key lives next to it in .temano/.
 */
export function secretPaths(home = homedir()): string[] {
  const out = SECRET_DIRS.map((s) => join(home, s));
  try {
    const program = /'([^']+)\/src\/cli\.js'/.exec(readFileSync(join(home, ".local", "bin", "temano"), "utf8"))?.[1];
    if (program) out.push(join(program, ".temano"));
  } catch {
    // no handover installed
  }
  return out;
}

/** The installation's folders agents may read; not the backups, the signed-in browser or the founder's other projects. */
const COMPANY_FOLDERS = Object.keys(DEFAULT_FOLDERS).filter((k) => !["projects", "backups", "signed_in_browser"].includes(k));

const within = (p: string, parent: string) => p === parent || p.startsWith(parent + sep);

/**
 * Everything an agent's commands may not read, as a list of paths both runtimes' sandboxes take as it is: the whole user
 * folder except the installation, the company's folders, the folders this agent works in (open) and the build tools'
 * folders; and inside those the secret folders, the backups, the signed-in browser and the given folders (closed, for
 * example the runtimes' homes with the agents' own sign-ins), unless the agent works in them. Found anew before every
 * block, so a file that appears later in the user folder is closed too.
 */
export function closedPaths(open: string[], closed: string[] = [], home = homedir()): string[] {
  const opened = [...new Set(open.filter(Boolean).map((p) => resolve(p)))];
  const readable = [...new Set([paths.root, ...COMPANY_FOLDERS.map(folder), ...opened, ...(ownNode() ? [ownNode()!] : []), ...TOOL_FOLDERS.map((t) => join(home, t))]
    .map((p) => resolve(p)))];
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      out.push(dir);
      return;
    }
    for (const n of names.sort()) {
      const p = join(dir, n);
      if (readable.some((r) => within(p, r))) continue;
      if (readable.some((r) => r.startsWith(p + sep))) walk(p);
      else out.push(p);
    }
  };
  if (!readable.some((r) => within(home, r))) walk(home);
  // the shell's own vault and its master key: never an agent's
  const secrets = secretStore() === "vault" ? [secretsFolder(), dirname(masterKeyFile())] : [];
  const inner = [folder("backups"), folder("signed_in_browser"), ...secrets, ...closed].filter(Boolean).map((p) => resolve(p))
    .filter((c) => !opened.some((o) => within(o, c)));
  return [...new Set([...secretPaths(home), ...out, ...inner])];
}

/** The runtimes' homes of an agent: their sign-ins, which the agent's own commands never read. */
export function agentHomes(c: Pick<CeoConfig, "runtimes">): string[] {
  return Object.keys(c.runtimes ?? {}).map((name) => runtimeHome(c, name)).filter((h): h is string => Boolean(h));
}

/** A program on the agents' PATH or in the user's own program folder, or the bare name. */
export function which(name: string, path = [agentSetup.path, ...agentSetup.programDirs].join(":")): string {
  for (const dir of path.split(":")) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return name;
}

/** The shared tools folder (Chromium with Playwright) and the company's own tools, writable for everyone. */
export const tools = (): string => folder("tools");
export const companyTools = (): string => join(tools(), "company");

/** Lines of a JSONL event log that parse; others are skipped. */
export function readEvents(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e && typeof e === "object") out.push(e as Record<string, unknown>);
    } catch {
      // incomplete or not JSON
    }
  }
  return out;
}
