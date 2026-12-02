import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { tools, which } from "./environment.js";

/**
 * Codex' own Chrome control, the Chrome plugin of the Codex app: a JavaScript runtime (node_repl) that drives the
 * owner's running Chrome through the ChatGPT extension. Chrome asks nothing, each agent sees only the tabs it opened,
 * and sites that turn away automated browsers take it as the owner's Chrome. The Codex app installs and updates the
 * runtime and the plugin in the owner's Codex home; the shell only reads where they are.
 */

const CLIENT = join("scripts", "browser-client.mjs");
/** Where the shell keeps its copies of the plugin; the runtime trusts code there. */
const copies = () => join(tools(), "codex-chrome");
const SERVICE = join("scripts", "browser-service.mjs");

export function compatibleChromeClient(root: string, preferred: string): string | null {
  const complete = (path: string) => existsSync(join(path, CLIENT)) && existsSync(join(path, SERVICE));
  if (complete(preferred)) return join(preferred, CLIENT);
  if (!existsSync(root)) return null;
  const older = readdirSync(root).filter((name) => !name.startsWith(".")).sort().reverse();
  const match = older.map((name) => join(root, name)).find(complete);
  return match ? join(match, CLIENT) : null;
}

interface Server {
  command: string;
  env: Record<string, string>;
}

export const codexChromeWorld = {
  /** The runtime the Codex app set up for its owner (`codex mcp get node_repl`), or null without the app. */
  server(): Server | null {
    const env = { ...process.env };
    delete env.CODEX_HOME; // the owner's Codex home, where the app keeps it
    const p = spawnSync(which("codex"), ["mcp", "get", "node_repl", "--json"], { encoding: "utf8", timeout: 30_000, env,
      stdio: ["ignore", "pipe", "ignore"] });
    try {
      const t = JSON.parse(p.stdout).transport;
      if (t?.type !== "stdio" || typeof t.command !== "string" || !existsSync(t.command)) return null;
      return { command: t.command, env: t.env ?? {} };
    } catch {
      return null;
    }
  },
  /**
   * The plugin's browser client, copied once per version into the shell's tools: the runtime runs in the agent's
   * sandbox, where the owner's Codex home stays closed.
   */
  client(): string | null {
    const source = join(homedir(), ".codex", "plugins", "cache", "openai-bundled", "chrome", "latest");
    if (!existsSync(join(source, CLIENT))) return null;
    const real = realpathSync(source);
    const target = join(copies(), basename(real));
    if (!existsSync(join(target, CLIENT))) {
      mkdirSync(copies(), { recursive: true });
      const tmp = mkdtempSync(join(copies(), ".new-"));
      try {
        cpSync(real, join(tmp, "plugin"), { recursive: true, dereference: true });
        rmSync(target, { recursive: true, force: true });
        renameSync(join(tmp, "plugin"), target);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
    return compatibleChromeClient(copies(), target);
  },
};

let cached: { at: number; value: [Server, string] | null } | null = null;

/** The runtime and the browser client, looked up at most every ten minutes; null when this Mac lacks either. */
export function codexChrome(): [Server, string] | null {
  if (cached && Date.now() - cached.at < 600_000) return cached.value;
  const server = codexChromeWorld.server();
  const client = server ? codexChromeWorld.client() : null; // no copy of the plugin without the app
  cached = { at: Date.now(), value: server && client ? [server, client] : null };
  return cached.value;
}

/** The plugin's folder; the agents read it, for the runtime runs in their sandbox. */
export function codexChromeFolders(): string[] {
  const found = codexChrome();
  if (!found) return [];
  const root = dirname(dirname(found[1]));
  return [...new Set([root, existsSync(root) ? realpathSync(root) : root])];
}

export function forgetCodexChrome(): void {
  cached = null;
}

/** The connection `name` as Codex' Chrome control, with the agents' Codex home instead of the owner's. */
export function codexChromeArgs(name: string, agentHome: string): string[] {
  const found = codexChrome();
  if (!found) return [];
  const [server, client] = found;
  // nothing of the owner's Codex home: the sandbox closes it, and Computer Use (which lives there) is not part of this
  const owner = join(homedir(), ".codex");
  const outside = (p: string) => p !== owner && !p.startsWith(owner + "/");
  const trusted = [...(server.env.NODE_REPL_TRUSTED_CODE_PATHS ?? "").split(":").filter((p) => p && outside(p)), copies()].join(":");
  const env: Record<string, string> = Object.fromEntries(Object.entries(server.env).filter(([k, v]) => k !== "SKY_CUA_SERVICE_PATH" && outside(String(v))));
  Object.assign(env, { CODEX_HOME: agentHome, NODE_REPL_TRUSTED_CODE_PATHS: trusted });
  // the browser service the runtime trusts is a script of the plugin: the shell's copy instead of the owner's
  let services: Record<string, unknown> = {};
  try {
    services = JSON.parse(server.env.NODE_REPL_TRUSTED_SERVICES ?? "{}");
  } catch {
    // none given
  }
  for (const [k, v] of Object.entries(services)) if (typeof v === "string" && !outside(v)) delete services[k];
  services.browser = join(dirname(client), "browser-service.mjs");
  env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify(services);
  const pairs = Object.entries(env).map(([k, v]) => `${k}=${JSON.stringify(String(v))}`).join(",");
  return ["-c", `mcp_servers.${name}={command=${JSON.stringify(server.command)},args=[],startup_timeout_sec=120,env={${pairs}},`
    + 'default_tools_approval_mode="approve"}'];
}

/**
 * Nobody can answer the plugin's question whether a site may be opened during a block in the background; for the agents
 * sites and uploads are allowed, the browsing history and downloads stay closed. Written into the agents' Codex home.
 */
export const BROWSER_APPROVALS = `# Written by tpng; changes are overwritten before every block.
approval_mode = "never_ask"
upload_approval_mode = "never_ask"
`;

export function ensureBrowserApprovals(agentHome: string): void {
  const file = join(agentHome, "browser", "config.toml");
  if (existsSync(file) && readFileSync(file, "utf8") === BROWSER_APPROVALS) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, BROWSER_APPROVALS);
}

/** How an agent works with the connection `name` when it is Codex' Chrome control; null without it. */
export function codexChromeUsage(name: string): string | null {
  const found = codexChrome();
  if (!found) return null;
  return `The connection "${name}" has one tool, js: a JavaScript runtime that keeps its state during the block and drives the `
    + `Chrome. Start with const { setupBrowserRuntime } = await import(${JSON.stringify(found[1])}); const agent = await `
    + `setupBrowserRuntime(); const browser = await agent.browsers.get("chrome"); nodeRepl.write(await browser.documentation()); `
    + "and read that documentation completely once before the first action. An empty tab list is normal when you have not "
    + "opened a tab or after cleanup; it does not establish a disconnection. To start, use await browser.tabs.new() and its "
    + "documented navigation method. You see only the tabs you open yourself; close "
    + "them when you are done, except a tab you leave open for a founder task. Uploads take files from your folders.";
}
