import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath, URL } from "node:url";
import { draftSite } from "./draft-site.mjs";

// Opt-in: runs two real Codex blocks with the unit's model, role and existing subscription.
// The diagnostic has its own AVS installation and can only operate a temporary loopback site.
const unit = process.argv[2];
assert(process.env.AVS_HOME && /^[a-z][a-z0-9_-]*$/.test(unit ?? ""), "Set AVS_HOME and supply a unit name.");
const source = resolve(process.env.AVS_HOME);
assert(!existsSync(join(source, "state/PAUSE")), "The installation is paused.");
const config = JSON.parse(readFileSync(join(source, "config/ceo.json"), "utf8"));
const selected = config.units[unit];
const login = config.runtimes?.codex;
assert(selected?.active && (selected.runtime ?? "codex") === "codex" && selected.connections?.chrome_reuse_for_order
  && selected.connections.chrome_origins?.length && login?.home && login.login !== "api", "Requires a Chrome-enabled subscription unit with order reuse.");
const role = readFileSync(join(source, "config/units", unit + ".md"), "utf8");
const root = mkdtempSync(join(tmpdir(), "avs-draft-check-"));
const company = join(root, "company");
const memory = join(root, "units", unit);
const json = (file, value) => writeFileSync(file, JSON.stringify(value));
let site;
try {
  mkdirSync(memory, { recursive: true });
  mkdirSync(join(company, "config"), { recursive: true });
  mkdirSync(join(company, "state/units"), { recursive: true });
  site = await draftSite(memory);
  const connections = { chrome_origins: [site.origin], chrome_reuse_for_order: true };
  json(join(company, "config/ceo.json"), { active: true, founder: "Tester", studio: "Test", product: "Gallery", work_folder: memory,
    memory: "ceo", units: { [unit]: { active: true, model: selected.model, reasoning: selected.reasoning, connections } } });
  copyFileSync(fileURLToPath(new URL("../../example/config/instance.json", import.meta.url)), join(company, "config/instance.json"));
  process.env.AVS_HOME = company;
  process.env.AVS_CEO = "1";
  const { expandHome } = await import("@avs/core");
  const { rules } = await import("@avs/runtimes");
  const { chromeSessionArgs } = await import("@avs/runtimes/chrome-session");
  const { openUnitChrome } = await import("@avs/server/agents/units/chrome");
  const { agentConfig } = await import("@avs/server/agents/units/prompts");
  const { saveUnit, settings } = await import("@avs/server/agents/units/settings");
  const { writeOrder } = await import("@avs/server/agents/units/orders");
  mkdirSync(rules.signedIn, { recursive: true });
  json(join(company, "state/units/accesses.json"), { [unit]: { browser: { kind: "browser", value: rules.signedIn } } });
  const job = { text: "Save and verify a gallery draft.", since: new Date().toISOString(), source: "shell", new: false };
  writeOrder(unit, job);
  saveUnit(unit, { order_open: true });
  const [c, units] = settings();
  const agent = agentConfig(c, units[unit]);
  let thread;
  async function block(number, prompt) {
    const env = Object.fromEntries(["HOME", "PATH", "USER", "TMPDIR", "LANG"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
    env.CODEX_HOME = resolve(dirname(source), expandHome(login.home));
    const chrome = await openUnitChrome(unit, agent, { order_open: true }, { ...job, new: number === 1 }, env);
    assert(chrome, "Unit did not receive Chrome.");
    try {
      const flags = ["--ignore-user-config", "--skip-git-repo-check", "--json", "-c", 'approval_policy="never"',
        "-c", 'web_search="disabled"', "-c", 'shell_environment_policy.exclude=["AVS_CHROME_BLOCK_TOKEN"]',
        ...["shell_tool", "unified_exec", "apps", "plugins", "multi_agent"].flatMap(f => ["--disable", f]),
        "-c", "model_reasoning_effort=" + JSON.stringify(agent.reasoning), ...chromeSessionArgs(agent)];
      if (agent.model) flags.push("-m", agent.model);
      const args = thread ? ["exec", "resume", thread] : ["exec", "-s", "read-only", "-C", memory];
      const child = spawn("codex", [...args, ...flags, prompt], {
        cwd: memory, env, stdio: ["ignore", "pipe", "inherit"], timeout: 240_000,
      });
      const ended = once(child, "close");
      const calls = [];
      for await (const line of createInterface({ input: child.stdout })) {
        const event = JSON.parse(line);
        if (event.type === "thread.started") {
          if (number === 2) assert.equal(event.thread_id, thread);
          thread = event.thread_id;
        }
        const i = event.item;
        if (i?.type !== "mcp_tool_call") continue;
        if (event.type === "item.started") console.log("Block", number, i.tool);
        if (event.type === "item.completed") {
          assert.equal(i.server, "chrome_session");
          calls.push(i);
        }
      }
      assert.equal((await ended)[0], 0, "The model could not finish its block.");
      assert(thread && calls.length, "Block produced no browser evidence.");
      return calls;
    } finally {
      if (number === 2) saveUnit(unit, {});
      await chrome[Symbol.asyncDispose]();
    }
  }

  const target = site.origin + "/draft";
  const first = await block(1, role + "\n\nThis is a local test assignment. Use only chrome_session. First list pages. "
    + "The existing draft editor is " + target + ". Open it if needed. Keep the existing image and upload each missing image once: "
    + site.files.map(f => join(memory, f)).join(" and ") + ". Save only as draft. End this block after saving. Never publish.");
  const texts = i => i.result?.content?.map(c => c.text ?? "").join("\n") ?? "";
  assert(first.some(i => i.tool === "list_pages" && texts(i).includes("No open tabs")), "Missing empty-tab recovery evidence.");
  assert.deepEqual([...site.saved].sort(), ["original.jpg", ...site.files].sort(), "The server did not receive the two exact images.");
  const before = site.hits.length;
  const second = await block(2, "Continue the same test order. Reopen " + target + " in a fresh tab of the same Chrome session "
    + "and inspect the saved gallery. Also inspect the separate unavailable editor at " + site.origin + "/unavailable. "
    + "Report its visible error. Do not modify either editor or publish.");
  const views = second.filter(i => i.tool === "take_snapshot").map(texts);
  assert(views.some(v => v.includes("Status: Draft") && site.saved.every(name => v.includes(name))), "Saved gallery not observed on reopen.");
  assert(views.some(v => v.includes("Draft unavailable")), "Missing editor error not observed.");
  assert(site.hits.slice(before).includes("GET /draft") && site.hits.slice(before).includes("GET /unavailable"));
  assert.deepEqual(site.hits.filter(hit => hit.startsWith("POST ")), ["POST /save"]);
  console.log("PASS: empty tab list recovered; two byte-matched uploads; original retained; draft verified in block 2; unavailable editor observed; zero publishes.");
} finally {
  site?.close();
  rmSync(root, { recursive: true, force: true });
}
