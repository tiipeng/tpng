import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { credentials, paths, resolvePath } from "@avs/core";
import { RUNTIMES, which } from "@avs/runtimes";
import { config } from "@avs/server";
import type { RuntimeName } from "@avs/shared";
import { checkRuntimes, HOMES, roles, saveRuntime, setField } from "./runtimes.js";

/**
 * tpng setup: which runtimes the agents use, how they log in (subscription or API key) and which model each role uses.
 * Logins run the runtime's own login inside the company's agent home, so agents never use the founder's personal
 * setup. Secrets go straight into the keychain through macOS' own prompt; this command never sees or prints them.
 */

const KEYS: Record<string, string> = { "codex/api": "openai-api", "claude/api": "anthropic-api", "claude/subscription": "claude-token",
  "gemini/api": "gemini-api" };

type Ask = (question: string, fallback?: string, choices?: string[]) => Promise<string>;

function asker(): [Ask, () => void] {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask: Ask = async (question, fallback, choices) => {
    const hint = choices ? ` [${choices.join("/")}]` : fallback ? ` [${fallback}]` : "";
    for (;;) {
      const answer = (await rl.question(`${question}${hint}: `)).trim() || fallback || "";
      if (!choices || choices.includes(answer)) return answer;
      console.log(`  Please answer one of: ${choices.join(", ")}`);
    }
  };
  return [ask, () => rl.close()];
}

/** Stores a secret under the installation's keychain entry for name; macOS asks for it, the value never passes through this command. */
function keychainPrompt(name: string): boolean {
  console.log("  Paste it when macOS asks for the password data (input stays hidden).");
  return spawnSync("security", ["add-generic-password", "-U", "-a", "avs", "-s", credentials.entry(name), "-w"], { stdio: "inherit" }).status === 0;
}

async function setupRuntime(name: RuntimeName, ask: Ask): Promise<boolean> {
  const rt = RUNTIMES[name];
  const yes = async (q: string, d: boolean) => (await ask(q, d ? "y" : "n", ["y", "n"])) === "y";
  const program = which(name);
  if (program === name) {
    console.log(`\n${rt.title} is not installed on this machine; skipped.`);
    return false;
  }
  if (!(await yes(`\nUse ${rt.title} for agents?`, name === "codex"))) return false;
  const way = (await ask("Log in with a subscription or an API key?", "subscription", ["subscription", "api"])) as "subscription" | "api";
  const home = resolvePath(HOMES[name]);
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, ...(name === "codex" ? { CODEX_HOME: home } : name === "claude" ? { CLAUDE_CONFIG_DIR: home }
    : { GEMINI_CLI_HOME: home, GEMINI_FORCE_FILE_STORAGE: "true", GOOGLE_GENAI_USE_GCA: "true" }) };
  // only whether a login exists, never its content
  const already = name === "codex" ? existsSync(join(home, "auth.json")) : name === "claude" ? Boolean(credentials.get("claude-token"))
    : ["oauth_creds.json", "gemini-credentials.json"].some((f) => existsSync(join(home, ".gemini", f)));
  let ok = true;
  if (way === "subscription" && already && !(await yes(`${rt.title} is already logged in for agents. Log in again?`, false))) {
    // keep the login
  } else if (way === "api") {
    ok = keychainPrompt(KEYS[`${name}/${way}`]);
  } else if (name === "codex") {
    const device = await yes("Log in with a device code (for a remote session)?", false);
    ok = spawnSync(program, ["login", ...(device ? ["--device-auth"] : [])], { env, stdio: "inherit" }).status === 0;
  } else if (name === "gemini") {
    console.log("  Gemini CLI now opens: sign in with Google, then leave it with /quit.");
    ok = spawnSync(program, [], { env, stdio: "inherit" }).status === 0
      && ["oauth_creds.json", "gemini-credentials.json"].some((f) => existsSync(join(home, ".gemini", f)));
  } else {
    console.log("  Claude Code now opens its login and prints a long-lived token for unattended agents.");
    ok = spawnSync(program, ["setup-token"], { env, stdio: "inherit" }).status === 0 && keychainPrompt(KEYS[`${name}/${way}`]);
  }
  if (!ok) {
    console.log(`  Login did not finish; ${rt.title} stays as it was.`);
    return false;
  }
  saveRuntime(name, way);
  console.log(`  ${rt.title}: ${rt.ready(config()).join(" ")}`);
  return true;
}

async function chooseModels(usable: Set<string>, ask: Ask): Promise<void> {
  console.log("\nRuntime and model per role (Enter keeps the current choice).");
  for (const role of roles(config())) {
    console.log(`\n${role.label}: ${RUNTIMES[role.runtime].title}, model ${role.model ?? "default"}`);
    const runtime = (await ask("  Runtime", role.runtime, [...new Set([...usable, role.runtime])].sort())) as RuntimeName;
    const models = RUNTIMES[runtime].models(config());
    models.forEach((m, i) => console.log(`   ${i + 1}) ${m}`));
    const keep = runtime === role.runtime ? role.model : null;
    let pick = await ask("  Model: number, name, or 'default'", keep ?? "default");
    if (/^\d+$/.test(pick) && Number(pick) >= 1 && Number(pick) <= models.length) pick = models[Number(pick) - 1];
    setField([...role.path, "runtime"], runtime);
    setField([...role.path, "model"], pick === "default" ? null : pick);
  }
}

export async function setup(): Promise<number> {
  console.log(`tpng setup for the company in ${paths.home}\n`);
  const [ask, close] = asker();
  try {
    const usable = new Set<string>();
    for (const name of Object.keys(RUNTIMES) as RuntimeName[]) if (await setupRuntime(name, ask)) usable.add(name);
    for (const [name, rt] of Object.entries(RUNTIMES)) if (rt.ready(config())[0]) usable.add(name);
    if (usable.size) await chooseModels(usable, ask);
  } finally {
    close();
  }
  console.log("\nChecking every runtime with a short real run …");
  const ok = await checkRuntimes(true, console.log);
  console.log(ok ? "\nDone." : "\nSomething is not ready yet; run `tpng setup` again or see above.");
  return ok ? 0 : 1;
}
