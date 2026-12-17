import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { credentials, log, paths, readJson, writeJson } from "@avs/core";
import type { CeoConfig } from "@avs/shared";
import { BROWSER_SCRIPT, chromiumPath } from "@avs/tools";
import { MIN_COMPACT_TOKENS, runtimeHome, runtimeSettings, TOOL_OUTPUT_TOKENS, type AgentConfig } from "./agent-config.js";
import { CHROME_BLOCK_TOKEN, chromeSessionArgs } from "./chrome-session.js";
import { SHELL_TOOLS_TOKEN, shellToolsArgs } from "./shell-tools.js";
import { codexChromeArgs, codexChromeFolders, ensureBrowserApprovals } from "./codex-chrome.js";
import { agentHomes, agentSetup, closedPaths, companyTools, readEvents, tools, which } from "./environment.js";
import { codexParse, type Usage } from "./events.js";
import { BROWSER_MCP, CLEAN_BROWSER_MCP, Oversight, rules } from "./oversight.js";
import type { Runtime } from "./runtime.js";

type Transport = { url?: string; type?: string; [k: string]: unknown };

/**
 * A list Codex reports about itself. Its first answer after a while can take over a minute, and the whole company waits
 * for it; so the last answer is kept per Codex home and counts when Codex is not quick. Without it an agent would start
 * with the account's plugins switched on.
 */
export function codexList<T>(c: Partial<CeoConfig>, args: string[], read: (text: string) => T[]): T[] {
  const file = join(paths.state, "codex_lists.json");
  const key = `${codexConfig(c as CeoConfig)} ${args.join(" ")}`;
  const kept = readJson<Record<string, T[]>>(file, {});
  // the catalogue of plugins alone is several megabytes; beyond Node's default of one, the answer would count as none
  const p = spawnSync(which("codex"), args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: kept[key] ? 15_000 : 120_000, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...codex.env(c) } });
  try {
    if (p.error || p.status !== 0) throw p.error ?? new Error(`exit ${p.status}`);
    const list = read(p.stdout);
    if (JSON.stringify(kept[key]) !== JSON.stringify(list)) writeJson(file, { ...kept, [key]: list });
    return list;
  } catch {
    log(`Codex does not answer "${args.join(" ")}"; ${kept[key] ? "its last answer counts" : "nothing known from before"}`);
    return kept[key] ?? [];
  }
}

/** What Codex reports about itself; tests replace these so they never call a real Codex. */
export const codexAccount = {
  /** [plugin, source] of all enabled plugins Codex knows in this home, including the account's. */
  installedPlugins: (c: Partial<CeoConfig> = {}): [string, string][] => codexList(c, ["plugin", "list"], (text) =>
    [...text.matchAll(/^(\S+@\S+)\s+installed, enabled\s+\S+\s+(\S+)/gm)].map((m): [string, string] => [m[1], m[2]])),

  /** [name, transport] of all MCP servers Codex knows, including those from plugins; of the transport only the address, never a key. */
  mcpServers: (c: Partial<CeoConfig> = {}): [string, Transport][] => codexList(c, ["mcp", "list", "--json"], (text) =>
    (JSON.parse(text) as { name: string; transport?: Transport }[]).map((s): [string, Transport] => {
      if (typeof s.name !== "string") throw new TypeError("name");
      return [s.name, s.transport?.url ? { url: s.transport.url.split("?")[0] } : {}];
    })),
};

/** config.toml in the company's Codex home, otherwise the user's. */
export function codexConfig(c: Pick<CeoConfig, "runtimes">): string {
  const home = runtimeHome(c, "codex");
  return home ? join(home, "config.toml") : agentSetup.codexConfig;
}

const all = (text: string, re: RegExp): string[] => [...text.matchAll(re)].map((m) => m[1]);
const sorted = (xs: Iterable<string>) => [...xs].sort();

/** Codex settings that switch on only the connections from the configuration. */
export function meansArgs(c: Pick<AgentConfig, "connections" | "runtimes">): string[] {
  const file = codexConfig(c);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const v = c.connections;
  const blocked = new Set(v.blocked ?? []);
  const allowedApps = new Set(Object.values(v.apps ?? {}).filter((a) => !blocked.has(a)));
  const knownApps = new Set(all(text, /^\[apps\.([A-Za-z0-9_]+)/gm));
  knownApps.delete("_default");
  const approve = (app: string) => ["-c", `apps.${app}.enabled=true`, "-c", `apps.${app}.default_tools_approval_mode="approve"`];
  const off = (app: string) => ["-c", `apps.${app}.enabled=false`];
  if (v.all) {
    // the same connections as the founder's Codex; known apps work without asking back, because nobody can answer
    // a question in the background. Blocked apps stay off, because Codex would otherwise load them with all the others.
    return [...sorted(new Set([...knownApps, ...allowedApps])).filter((a) => !blocked.has(a)).flatMap(approve),
      ...sorted(blocked).flatMap(off)];
  }
  const args = ["-c", "apps._default.enabled=false"];
  for (const app of sorted([...knownApps].filter((a) => !allowedApps.has(a)))) args.push(...off(app));
  for (const app of sorted(allowedApps)) args.push(...approve(app));
  const configured = new Set(all(text, /^\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm));
  const mcp = v.mcp ?? [];
  for (const server of sorted([...configured].filter((s) => !mcp.includes(s)))) {
    args.push("-c", `mcp_servers.${server}.enabled=false`);
  }
  // MCP servers that plugins bring along stay on even when the plugin is off, and can only be covered by a disabled
  // entry of the same name.
  for (const [name, transport] of codexAccount.mcpServers(c)) {
    if (configured.has(name) || mcp.includes(name) || !/^[A-Za-z0-9_-]+$/.test(name)) continue;
    const stub = transport.url ? `url=${JSON.stringify(transport.url)}` : 'command="true"';
    args.push("-c", `mcp_servers.${name}={${stub},enabled=false}`);
  }
  const allowed = new Set(v.plugins ?? []);
  const plugins = new Set(all(text, /^\[plugins\."([^"]+)"\]/gm));
  // Online plugins are not in config.toml, Codex loads them anyway. A plugin counts as approved also from another
  // marketplace if its name is approved, and a plugin that brings an approved app stays on.
  const installed = codexAccount.installedPlugins(c);
  const names = new Set([...allowed].map((a) => a.split("@")[0]));
  for (const [p, source] of installed) if (allowedApps.has(source.replace("plugin_", ""))) names.add(p.split("@")[0]);
  const cache = join(dirname(codexConfig(c)), "plugins", "cache");
  if (existsSync(cache)) {
    const dirs = readdirSync(cache).flatMap((m) => {
      const market = join(cache, m);
      return statSync(market).isDirectory() ? readdirSync(market).map((n) => [m, n, join(market, n)]) : [];
    }).sort((a, b) => a[2].localeCompare(b[2]));
    for (const [market, name, path] of dirs) {
      if (statSync(path).isDirectory() && !names.has(name)) plugins.add(`${name}@${market}`);
    }
  }
  // Plugins tied to the account are on in every Codex home of this account; one is allowed only if its name or the
  // app it brings is approved.
  for (const [plugin] of installed) if (!names.has(plugin.split("@")[0])) plugins.add(plugin);
  for (const plugin of sorted([...plugins].filter((p) => !allowed.has(p)))) args.push("-c", `plugins."${plugin}".enabled=false`);
  return args;
}

/** The variable that carries the token of the Playwright Extension to the browser connection, never to a shell. */
export const CHROME_TOKEN = "PLAYWRIGHT_MCP_EXTENSION_TOKEN";

/** True once the founder put the token of the Playwright Extension of their Chrome into the keychain. */
export const founderChrome = (): boolean => Boolean(credentials.get("chrome-extension"));

/**
 * The browser with the sign-ins as a connection. With the token of the Playwright Extension it is the founder's own
 * Chrome: a real Chrome passes sites that turn away automated browsers, and its tabs open in their own group in the
 * background. Without it, the headless profile from before.
 */
export function browserMcpArgs(profile: string): string[] {
  const node = which("node");
  const cli = join(tools(), "mcp", "node_modules", "@playwright", "mcp", "cli.js");
  let args: string[];
  const more: string[] = [];
  if (founderChrome()) {
    args = [cli, "--extension", "--browser", "chrome", "--background"];
    more.push("-c", `mcp_servers.${BROWSER_MCP}.env_vars=${JSON.stringify([CHROME_TOKEN])}`);
  } else {
    // through the lease: a block that finds the profile in use gets a copy of its sign-ins instead of a refusal
    args = [fileURLToPath(new URL("./browser-lease.js", import.meta.url)), cli, "--user-data-dir", profile, "--headless"];
    const shell = join(tools(), "browsers", "chromium_headless_shell-1248", "chrome-headless-shell-mac-arm64",
      "chrome-headless-shell"); // the same version the profile was created with
    const own = [shell, join(tools(), BROWSER_SCRIPT)].find((f) => existsSync(f)) ?? chromiumPath(tools()); // as HQ opens it for the founder
    if (own) args.push("--executable-path", own);
  }
  // nobody can answer a question in the background; without approval Codex rejects every call
  return [...more, "-c", `mcp_servers.${BROWSER_MCP}.command=${JSON.stringify(node)}`,
    "-c", `mcp_servers.${BROWSER_MCP}.args=${JSON.stringify(args)}`,
    "-c", `mcp_servers.${BROWSER_MCP}.default_tools_approval_mode="approve"`];
}

/**
 * The clean browser: the installed Google Chrome, visible on the Mac, with an empty profile that is gone after the block
 * and without the flag that tells sites it is automated. The connection runs outside the agent's sandbox, where a
 * window may open. With it an agent sees a page or a checkout as a stranger does, which the signed-in browser cannot.
 */
export const CLEAN_BROWSER_CONFIG = `${JSON.stringify({ browser: { browserName: "chromium", isolated: true, launchOptions: {
  channel: "chrome", headless: false, ignoreDefaultArgs: ["--enable-automation"],
  args: ["--disable-blink-features=AutomationControlled"] } } }, null, 2)}\n`;

export const cleanBrowserWorld = { chrome: (): boolean => existsSync("/Applications/Google Chrome.app") };

/** The connection's program, or null where this Mac lacks it or Google Chrome. */
function cleanBrowserCli(): string | null {
  const cli = join(tools(), "mcp", "node_modules", "@playwright", "mcp", "cli.js");
  return existsSync(cli) && cleanBrowserWorld.chrome() ? cli : null;
}

export function cleanBrowserArgs(): string[] {
  const cli = cleanBrowserCli();
  if (!cli) return [];
  const file = join(tools(), "mcp", "clean-browser.json");
  if (!existsSync(file) || readFileSync(file, "utf8") !== CLEAN_BROWSER_CONFIG) writeFileSync(file, CLEAN_BROWSER_CONFIG);
  return ["-c", `mcp_servers.${CLEAN_BROWSER_MCP}.command=${JSON.stringify(which("node"))}`,
    "-c", `mcp_servers.${CLEAN_BROWSER_MCP}.args=${JSON.stringify([cli, "--config", file])}`,
    "-c", `mcp_servers.${CLEAN_BROWSER_MCP}.default_tools_approval_mode="approve"`];
}

/** How an agent works with the clean browser; null where this Mac has none. */
export function cleanBrowserUsage(): string | null {
  if (!cleanBrowserCli()) return null;
  return `The connection "${CLEAN_BROWSER_MCP}" is a visible Chrome without any sign-ins (browser_navigate, browser_snapshot, `
    + "browser_click, browser_type, browser_fill_form, browser_take_screenshot). Its profile is empty and gone after the block, "
    + "so you see a page or a checkout as a stranger does. Where you need an account, use the browser with the sign-ins. "
    + "Close its tabs when you are done.";
}

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

/** The folder Codex runs in; whoever does not build runs in its memory. */
export const workDir = (c: AgentConfig): string => (c.memory_only ? c.memory : c.work_folder);

/** The command line of a Codex block: sandboxed permissions per folder, the answer schema and the connections. */
/**
 * Codex' own rule for the agents: the keychain program is forbidden, so no agent reads the shell's credentials. Written
 * into the agents' Codex home (never into the founder's own) before every block.
 */
export const KEYCHAIN_RULES = `# Written by tpng; changes are overwritten before every block.
prefix_rule(pattern = ["security"], decision = "forbidden", justification = "The keychain belongs to the shell; agents never read credentials.")
prefix_rule(pattern = ["/usr/bin/security"], decision = "forbidden", justification = "The keychain belongs to the shell; agents never read credentials.")
`;

export function ensureKeychainRule(c: Pick<AgentConfig, "runtimes">): string | null {
  const home = runtimeHome(c, "codex");
  if (!home) return null;
  const file = join(home, "rules", "avs.rules");
  if (!existsSync(file) || readFileSync(file, "utf8") !== KEYCHAIN_RULES) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, KEYCHAIN_RULES);
  }
  return file;
}

const within = (p: string, parent: string) => p === parent || p.startsWith(parent + "/");

/**
 * The skills under the given folders that an agent may not open: Codex lists every skill it finds, also the founder's
 * own (~/.agents/skills) and those in the runtime's home, but the agent's commands are denied there (the most specific
 * entry of its filesystem permissions decides), so each was only tokens in every call and a failed read when tried.
 */
export function closedSkills(roots: string[], fs: Record<string, string>): string[] {
  const keys = Object.keys(fs).sort((a, b) => b.length - a.length);
  const closed = (p: string) => fs[keys.find((k) => within(p, k)) ?? ""] === "deny";
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names.sort()) {
      const p = join(dir, n);
      if (n === "SKILL.md") {
        if (closed(p)) out.push(p);
      } else if (depth > 0 && n !== "node_modules" && n !== ".git" && isDir(p)) walk(p, depth - 1);
    }
  };
  for (const r of roots) walk(r, 8);
  return out;
}

export function codexCommand(c: AgentConfig, thread: string | null, runDir: string, prompt: string, schema: string,
  writeDirs: string[] = []): string[] {
  ensureKeychainRule(c);
  const fs: Record<string, string> = {};
  const signedIn = writeDirs.map(String).includes(rules.signedIn) && isDir(rules.signedIn);
  // the user folder stays closed except the company's folders and this agent's own (closedPaths)
  const open = [c.work_folder, c.memory, ...c.more_folders, ...writeDirs.map(String), companyTools(), ...(signedIn ? codexChromeFolders() : [])];
  for (const s of closedPaths(open, agentHomes(c))) fs[s] = "deny";
  for (const d of writeDirs) fs[String(d)] = "write"; // for example the attachments of incoming mail
  // the runtime of Codex' Chrome control runs in this sandbox and loads the shell's copy of the plugin
  if (signedIn) for (const d of codexChromeFolders()) fs[d] = "read";
  if (isDir(companyTools())) fs[companyTools()] = "write";
  if (c.memory_only) for (const d of [c.work_folder, ...c.more_folders]) fs[d] = "read";
  for (const d of c.memory_only ? [c.memory] : [c.work_folder, c.memory, ...c.more_folders]) {
    fs[d] = "write";
    // the agent cannot start the work folder's repository itself: Codex protects .git, and on Linux its sandbox leaves
    // an empty .git there, which git does not take for a repository
    if (d === c.work_folder && isDir(d) && !existsSync(join(d, ".git", "HEAD"))) spawnSync("git", ["-C", d, "init", "-q"]);
    // Codex protects .git in writable folders outside /tmp; without this approval nobody can commit
    if (isDir(join(d, ".git"))) fs[join(d, ".git")] = "write";
  }
  const args = ["--json", "--skip-git-repo-check",
    "-c", 'approval_policy="never"',
    "-c", 'default_permissions="ceo"',
    "-c", 'permissions.ceo.extends=":workspace"',
    "-c", `permissions.ceo.filesystem={${Object.entries(fs).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(",")}}`,
    "-c", "permissions.ceo.network.enabled=true",
    // the shell gives Codex only selected variables; test keys are often called …_KEY and should arrive
    "-c", 'shell_environment_policy.inherit="all"',
    "-c", "shell_environment_policy.ignore_default_excludes=true",
    "-c", `shell_environment_policy.exclude=${JSON.stringify([CHROME_TOKEN, CHROME_BLOCK_TOKEN, SHELL_TOOLS_TOKEN])}`,
    "-c", `model_reasoning_effort="${c.reasoning ?? "high"}"`,
    // Codex' own goals stay off: with an open goal every resume fails on the fixed answer format
    "-c", "features.goals=false",
    "--output-schema", schema, "-o", join(runDir, "answer.json"), ...meansArgs(c)];
  args.push(...shellToolsArgs(c));
  if (c.model) args.push("-m", c.model);
  if (c.no_subagents) args.push("-c", "features.multi_agent=false");
  // every call sends the whole context again: summing up at the company's limit keeps each call small, and a tool's
  // output (a page, a file) goes in only as far as it is needed
  if (c.compact_tokens) args.push("-c", `model_auto_compact_token_limit=${Math.max(MIN_COMPACT_TOKENS, c.compact_tokens)}`);
  args.push("-c", `tool_output_token_limit=${TOOL_OUTPUT_TOKENS}`);
  const home = codex.configDir(c);
  const hidden = closedSkills([join(homedir(), ".agents", "skills"), join(home, "skills"), join(home, "plugins")], fs);
  if (hidden.length) args.push("-c", `skills.config=[${hidden.map((p) => `{path=${JSON.stringify(p)},enabled=false}`).join(",")}]`);
  if (signedIn) {
    // Codex' own Chrome control where the Codex app is set up: no consent dialog, and sites take it as the owner's Chrome
    const agentHome = runtimeHome(c, "codex");
    const own = agentHome ? codexChromeArgs(BROWSER_MCP, agentHome) : [];
    if (own.length) {
      ensureBrowserApprovals(agentHome as string);
      args.push(...own);
    } else args.push(...browserMcpArgs(rules.signedIn), ...chromeSessionArgs(c));
    args.push(...cleanBrowserArgs()); // whoever may use the browser also gets one without the sign-ins
  }
  const bin = which("codex");
  return thread ? [bin, "exec", "resume", thread, ...args, prompt] : [bin, "exec", "-C", workDir(c), ...args, prompt];
}

/** The thread id from a Codex block's events. */
export function threadFromEvents(path: string): string | null {
  for (const e of readEvents(path)) if (e.type === "thread.started") return (e.thread_id as string) ?? null;
  return null;
}

type CodexRuntime = Runtime & { configDir(c: Partial<CeoConfig>): string; sessions(c: Partial<CeoConfig>): string };

export const codex: CodexRuntime = {
  name: "codex",
  title: "Codex",
  skillsDir: ".agents/skills",

  configDir(c) {
    return runtimeHome(c, "codex") || process.env.CODEX_HOME || join(homedir(), ".codex");
  },
  sessions(c) {
    const home = runtimeHome(c, "codex");
    return home ? join(home, "sessions") : agentSetup.sessions;
  },
  env(c) {
    const e: Record<string, string> = {};
    const home = runtimeHome(c, "codex");
    if (home) e.CODEX_HOME = home;
    if (runtimeSettings(c, "codex").login === "api") {
      const key = credentials.get("openai-api");
      if (key) e.CODEX_API_KEY = key;
    }
    const chrome = credentials.get("chrome-extension");
    if (chrome) e[CHROME_TOKEN] = chrome; // only the browser connection reads it (env_vars); shells exclude it
    return e;
  },
  command(c, thread, runDir, prompt, schema, writeDirs = []) {
    return codexCommand(c, thread, runDir, prompt, schema, writeDirs);
  },
  thread(runDir) {
    return threadFromEvents(join(runDir, "events.jsonl"));
  },
  finish() {
    // Codex writes the structured answer itself (-o answer.json)
  },
  usage(events, runDir): Usage {
    return codexParse(events, runDir)[2];
  },
  watcher(c, thread) {
    return new Oversight(thread, codex.sessions(c));
  },
  tierModel(c, tier) {
    // Codex names its families: terra is the efficient one, luna the fast and affordable one; the newest listed comes first
    return codex.models(c).find((m) => m.includes(tier === "light" ? "terra" : "luna")) ?? null;
  },
  models(c) {
    let cache = join(codex.configDir(c), "models_cache.json");
    if (!existsSync(cache)) cache = join(homedir(), ".codex", "models_cache.json");
    try {
      const ms = (JSON.parse(readFileSync(cache, "utf8")).models ?? []) as { slug?: string; visibility?: string }[];
      return ms.filter((m) => m.slug && m.visibility === "list").map((m) => m.slug as string);
    } catch {
      return [];
    }
  },
  ready(c) {
    if (runtimeSettings(c, "codex").login === "api") {
      return credentials.get("openai-api") ? [true, "API key"] : [false, credentials.setupHint("openai-api")];
    }
    const dir = codex.configDir(c);
    return existsSync(join(dir, "auth.json")) ? [true, "signed in"] : [false, `not signed in: CODEX_HOME=${dir} codex login`];
  },
};
