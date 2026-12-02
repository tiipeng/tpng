import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { credentials, paths, resolvePath, secretStore } from "@avs/core";
import { RUNTIMES, which } from "@avs/runtimes";
import { config } from "@avs/server";
import type { RuntimeName } from "@avs/shared";
import { hiddenLine, type Prompter, terminalPrompter } from "./prompt.js";
import { checkRuntimes, HOMES, roles, saveRuntime, setField } from "./runtimes.js";

/**
 * tpng setup: which runtimes the agents use, how they log in (subscription or API key) and which model each role uses.
 * Logins run the runtime's own login inside the company's agent home, so agents never use the founder's personal
 * setup. On a Mac secrets go straight into the keychain through macOS' own prompt, so this command never sees them;
 * elsewhere they are typed hidden and go into the installation's secrets folder. They are never printed.
 */

const KEYS: Record<string, string> = { "codex/api": "openai-api", "claude/api": "anthropic-api", "claude/subscription": "claude-token",
  "gemini/api": "gemini-api" };

/** Stores a secret under the installation's entry for name, typed hidden; on a Mac macOS asks for it, so the value never
 * passes through this command. */
export async function storeSecret(name: string): Promise<boolean> {
  if (secretStore() === "keychain") {
    console.log("  Paste it when macOS asks for the password data (input stays hidden).");
    return spawnSync("security", ["add-generic-password", "-U", "-a", "avs", "-s", credentials.entry(name), "-w"], { stdio: "inherit" }).status === 0;
  }
  process.stdout.write("  Paste it here (input stays hidden): ");
  const value = (await hiddenLine()).trim();
  return Boolean(value) && credentials.store(name, value);
}

async function setupRuntime(name: RuntimeName, p: Prompter, main: boolean): Promise<boolean> {
  const rt = RUNTIMES[name];
  const program = which(name);
  if (program === name) {
    if (main) console.log(`\n${rt.title} is not installed on this machine. Install it, then run tpng setup again.`);
    return false;
  }
  // the AI plan chosen in tpng start is set up without asking; others only when wanted
  if (!main && !(await p.confirm(`Also use ${rt.title} for agents?`, false))) return false;
  console.log(`\n${rt.title}`);
  const way = await p.select("How do you sign in?", [
    { value: "subscription", label: "With my subscription", hint: "recommended" }, { value: "api", label: "With an API key" }], "subscription");
  const home = resolvePath(HOMES[name]);
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, ...(name === "codex" ? { CODEX_HOME: home } : name === "claude" ? { CLAUDE_CONFIG_DIR: home }
    : { GEMINI_CLI_HOME: home, GEMINI_FORCE_FILE_STORAGE: "true", GOOGLE_GENAI_USE_GCA: "true" }) };
  // only whether a login exists, never its content
  const already = name === "codex" ? existsSync(join(home, "auth.json")) : name === "claude" ? Boolean(credentials.get("claude-token"))
    : ["oauth_creds.json", "gemini-credentials.json"].some((f) => existsSync(join(home, ".gemini", f)));
  let ok = true;
  if (way === "subscription" && already && !(await p.confirm(`${rt.title} is already signed in for the agents. Sign in again?`, false))) {
    // keep the login
  } else if (way === "api") {
    ok = await storeSecret(KEYS[`${name}/${way}`]);
  } else if (name === "codex") {
    const device = await p.select("Where do you sign in?", [
      { value: "browser", label: "In a browser on this Mac" }, { value: "code", label: "With a code on another device", hint: "for a remote session" }], "browser");
    ok = spawnSync(program, ["login", ...(device === "code" ? ["--device-auth"] : [])], { env, stdio: "inherit" }).status === 0;
  } else if (name === "gemini") {
    console.log("  Gemini CLI now opens: sign in with Google, then leave it with /quit.");
    ok = spawnSync(program, [], { env, stdio: "inherit" }).status === 0
      && ["oauth_creds.json", "gemini-credentials.json"].some((f) => existsSync(join(home, ".gemini", f)));
  } else {
    console.log("  Claude Code now opens its login and prints a long-lived token for unattended agents.");
    ok = spawnSync(program, ["setup-token"], { env, stdio: "inherit" }).status === 0 && (await storeSecret(KEYS[`${name}/${way}`]));
  }
  if (!ok) {
    console.log(`  Sign-in did not finish; ${rt.title} stays as it was.`);
    return false;
  }
  saveRuntime(name, way);
  console.log(`  ${rt.title}: ${rt.ready(config()).join(" ")}`);
  return true;
}

/** One model for the whole team, the runtime's default first; per role only when the founder wants that. */
async function chooseModels(usable: Set<string>, p: Prompter): Promise<void> {
  const all = roles(config());
  const main = all[0].runtime;
  const models = RUNTIMES[main].models(config());
  const modelChoices = (runtime: RuntimeName) => [{ value: "default", label: `${RUNTIMES[runtime].title}'s default`, hint: "recommended" },
    ...RUNTIMES[runtime].models(config()).map((m) => ({ value: m, label: m }))];
  if (models.length) {
    const pick = await p.select("Which model should the team use?", modelChoices(main), all[0].model ?? "default");
    for (const role of all.filter((r) => r.runtime === main)) setField([...role.path, "model"], pick === "default" ? null : pick);
  }
  if (!(await p.confirm("Choose the AI or the model per role?", false))) return;
  for (const role of roles(config())) {
    const runtime = usable.size > 1 ? await p.select(`${role.label}: which AI?`, [...new Set([...usable, role.runtime])].sort()
      .map((r) => ({ value: r as RuntimeName, label: RUNTIMES[r as RuntimeName].title })), role.runtime) : role.runtime;
    const keep = runtime === role.runtime ? role.model : null;
    const pick = await p.select(`${role.label}: which model?`, modelChoices(runtime), keep ?? "default");
    setField([...role.path, "runtime"], runtime);
    setField([...role.path, "model"], pick === "default" ? null : pick);
  }
}

export async function setup(p: Prompter = terminalPrompter()): Promise<number> {
  console.log(`tpng setup for the company in ${paths.home}`);
  const main = (config().runtime || "codex") as RuntimeName;
  const usable = new Set<string>();
  for (const name of [main, ...(Object.keys(RUNTIMES) as RuntimeName[]).filter((n) => n !== main)]) {
    if (await setupRuntime(name, p, name === main)) usable.add(name);
  }
  for (const [name, rt] of Object.entries(RUNTIMES)) if (rt.ready(config())[0]) usable.add(name);
  if (usable.size) {
    console.log("");
    await chooseModels(usable, p);
  }
  console.log("\nA short real run of each AI the team uses, to see that it works …");
  const ok = await checkRuntimes(true, console.log);
  console.log(ok ? "\nDone." : "\nSomething is not ready yet; run tpng setup again or see above.");
  return ok ? 0 : 1;
}
