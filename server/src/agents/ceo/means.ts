import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { credentials, gitLines, log } from "@avs/core";
import { agentSetup, BROWSER_MCP, cleanBrowserUsage, codexChromeUsage, founderChrome } from "@avs/runtimes";
import { homedir, tmpdir } from "node:os";
import { config, tools, type CeoConfig } from "./settings.js";
import { freedomNotes } from "../company/freedom.js";
import { shellToolsText } from "../company/shell-tools.js";
import { knowledgeText } from "../company/knowledge.js";
import { skillsText } from "../company/skills.js";
import { monthBudget } from "../units/outside.js";

/** What an agent may use and how the shell sees its progress. */

const COLIMA = "unix://" + join(homedir(), ".colima", "default", "docker.sock");

export function ceoMeansText(c: CeoConfig): string {
  const v = c.connections;
  const lines = [c.memory_only
    ? "- Shell, files and internet; you may write only in your memory folder, you only read the product and the website."
    : `- Shell, files and internet; you may write in the work folder, in ${c.more_folders.join(", ") || "no further folder"} and in your memory folder.`,
  `- Browser: headless Chromium through Playwright. Screenshot: node ${tools()}/screenshot.cjs <url or file> <out.png> [width] [height]; `
    + `own scripts with const { launch } = require('${tools()}/browser.cjs'); const browser = await launch(); (a direct `
    + "chromium.launch() fails inside the sandbox). " + (founderChrome() ? "Codex' built-in browser is not reachable here."
      : `Codex' built-in browser and the Chrome of ${c.founder} with its sign-ins (e.g. LinkedIn) are not reachable here; if you need them, ask.`),
  codexChromeUsage(BROWSER_MCP)
    ? `- If you have the connection "${BROWSER_MCP}", that is the own Chrome of ${c.founder} with all their sign-ins. `
      + `${codexChromeUsage(BROWSER_MCP)} Work only in the tabs you open, never in those of ${c.founder}. Their private accounts `
      + "you use only as far as the work needs them, and you never pass anything on."
    : founderChrome()
    ? `- If you have the connection "${BROWSER_MCP}", that is the own Chrome of ${c.founder} with all their sign-ins; your tabs open `
      + "in their own group in the background: browser_navigate, browser_snapshot (outline with references), browser_click, "
      + `browser_type, browser_fill_form, browser_take_screenshot. Work only in the tabs you open, never in those of ${c.founder}. `
      + `Their private accounts you use only as far as the work needs them, and you never pass anything on.`
    : `- If you have the connection "${BROWSER_MCP}", that is a browser with the sign-ins of ${c.founder}. It stays open during the block: `
      + "browser_navigate, browser_snapshot (outline with references), browser_click, browser_type, browser_fill_form, "
      + "browser_take_screenshot. Use it instead of your own scripts with this profile; both at the same time does not work."];
  const clean = cleanBrowserUsage();
  if (clean) lines.push(`- Whoever has the connection "${BROWSER_MCP}" also has a second browser. ${clean}`);
  if (v.all) {
    lines.push(`- All connections from the Codex configuration of ${c.founder}, among them Outlook, Gmail, calendar, Stripe, Upwork, `
      + "GitHub, Notion, Slack, Vercel, Supabase, Figma, Jira, Confluence, their notes, the folders Documents, Desktop and "
      + `Downloads, Runpod and Higgsfield. Not every one is signed in; if one is missing, say so. Private things of ${c.founder} you `
      + "use only as far as the work needs them, and you never pass them on. Runpod and Higgsfield use up credit: that is money "
      + "and counts toward the budget in GOAL.md.");
  }
  const [keys, paid] = keyNames(c.test_keys);
  if (keys.length) {
    lines.push(`- Test keys of the product as environment variables (test environments only, no real money): ${keys.join(", ")}. `
      + "Use them through the variable, never print them.");
  }
  if (paid.length) lines.push(paidKeysText(paid));
  const apps = paidApps(c);
  if (apps.length) lines.push(paidAppsText(apps));
  lines.push(c.docker ? "- Docker (Colima) through the environment variable DOCKER_HOST." : `- Docker is switched off for you; if you need it, ask ${c.founder}.`);
  if (!v.all) {
    lines.push(...Object.keys(v.apps ?? {}).map((n) => `- ${n}`), ...(v.mcp ?? []).filter((n) => n !== "node_repl").map((n) => `- ${n}`));
  }
  const own = (c.runtime || "codex") === "codex" ? shellToolsText() : null;
  if (own) lines.push(own);
  lines.push(knowledgeText(), skillsText("ceo"));
  return lines.join("\n");
}

/** The names of the test keys and of the paid keys in config/ceo.json, each sorted. */
export function keyNames(keys: Record<string, unknown> | undefined): [string[], string[]] {
  const named = Object.entries(keys ?? {}).filter(([k]) => !k.startsWith("_")).sort(([a], [b]) => a.localeCompare(b));
  const paid = (item: unknown) => typeof item === "object" && item !== null && (item as { paid?: boolean }).paid === true;
  return [named.filter(([, i]) => !paid(i)).map(([k]) => k), named.filter(([, i]) => paid(i)).map(([k]) => k)];
}

export const paidKeysText = (names: string[]): string => `- Paid keys as environment variables (real money from the monthly budget `
  + `in GOAL.md): ${names.join(", ")}. Use them through the variable, never print them. Report every expense with them as an outside `
  + "action with its amount in euros; once this month's reported expenses reach the budget, the shell holds them back.";

/** Why paid keys and paid apps are held back right now, or null: without a monthly budget in GOAL.md, or once it is used up. */
export function paidKeysHeld(): string | null {
  const b = monthBudget();
  if (b.month === null) return "GOAL.md names no monthly budget";
  if (b.month === 0) return "the monthly budget in GOAL.md is 0 €";
  return b.spent >= b.month ? `this month's budget of ${b.month} € is used up (${b.spent} € reported)` : null;
}

/** The names of the paid apps in config/ceo.json the agent has right now, sorted. */
export function paidApps(c: CeoConfig): string[] {
  const v = c.connections ?? {};
  return Object.entries(c.paid_apps ?? {}).filter(([name, id]) => !name.startsWith("_") && !(v.blocked ?? []).includes(id)
    && (v.all || Object.values(v.apps ?? {}).includes(id))).map(([name]) => name).sort();
}

export const paidAppsText = (names: string[]): string => `- Paid connections (real money from the monthly budget in GOAL.md): `
  + `${names.join(", ")}. Report every expense with them as an outside action with its amount in euros; once this month's `
  + "reported expenses reach the budget, the shell switches them off.";

/**
 * Switches the paid apps off for this block while paid means are held back, also when the agent has all connections.
 * Changes the connections of c, which every block reads fresh; returns the notes for the agent about the apps it loses.
 */
export function holdPaidApps(c: CeoConfig): string[] {
  const paid = Object.entries(c.paid_apps ?? {}).filter(([name]) => !name.startsWith("_"));
  const held = paid.length ? paidKeysHeld() : null;
  if (!held) return [];
  const had = paidApps(c);
  const v = (c.connections ??= {});
  const ids = new Set(paid.map(([, id]) => id));
  v.apps = Object.fromEntries(Object.entries(v.apps ?? {}).filter(([, id]) => !ids.has(id)));
  v.blocked = [...new Set([...(v.blocked ?? []), ...ids])].sort();
  return had.map((name) => `Paid connection ${name} is held back: ${held}. If the work needs it, ask the founder.`);
}

/**
 * The environment for the runtime: the bare minimum, the test keys from config/ceo.json and Docker if needed.
 * Returns [environment, notes for the agent]. Live keys are never passed on; paid keys only within the monthly budget.
 */
export function agentEnv(c: CeoConfig): [Record<string, string>, string[]] {
  const env: Record<string, string> = {};
  for (const k of agentSetup.envKeys) if (process.env[k] !== undefined) env[k] = process.env[k] as string;
  env.PATH = agentSetup.path;
  // the sandbox keeps ~/.npm read-only; npm and npx (also `npx skills`) cache in the writable temporary folder instead
  env.NPM_CONFIG_CACHE = join(env.TMPDIR ?? tmpdir(), "avs-npm-cache");
  const notes: string[] = [];
  const held = keyNames(c.test_keys)[1].length ? paidKeysHeld() : null;
  for (const [name, item] of Object.entries(c.test_keys ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (name.startsWith("_") || typeof item !== "object") continue;
    if (item.paid && held) {
      notes.push(`Paid key ${name} is held back: ${held}. If the work needs more, ask the founder.`);
      continue;
    }
    const value = credentials.keychain(item.service, item.account);
    if (!value) notes.push(`${item.paid ? "Paid" : "Test"} key ${name} is not available right now (vault).`);
    else if (/^(sk|rk)_live_/.test(value)) {
      notes.push(`${name} is a live key and is not passed on.`);
      log(`CEO: live key for ${name} not passed on`);
    } else env[name] = value;
  }
  if (c.docker) env.DOCKER_HOST = c.docker_host || COLIMA;
  notes.push(...freedomNotes(config()));
  return [env, notes];
}

/** The folders with a repository the CEO works in (none when it does not build). */
export function workFolders(c: CeoConfig): string[] {
  if (c.memory_only) return [];
  return [c.work_folder, ...c.more_folders].filter((d) => existsSync(join(d, ".git")));
}

/**
 * Fingerprint of the work: last commit and state of all uncommitted files in the work folders. Notes in memory do not
 * count: they were once extended in every block, even when nothing had happened.
 */
export function progressMark(c: CeoConfig): string {
  const h = createHash("sha256");
  for (const d of workFolders(c)) {
    h.update(gitLines(d, "rev-parse", "HEAD").join("\n") + "\n");
    for (const line of gitLines(d, "status", "--porcelain", "-uall")) {
      const path = join(d, line.slice(3).split(" -> ").pop()!.replace(/^"|"$/g, ""));
      try {
        const s = statSync(path, { bigint: true });
        h.update(`${line} ${s.mtimeNs} ${s.size}\n`);
      } catch {
        h.update(line + "\n");
      }
    }
  }
  return h.digest("hex");
}

export function fileHash(path: string): string | null {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}
