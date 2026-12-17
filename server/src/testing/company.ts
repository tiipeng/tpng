import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentials, instance, isoLocal, logger, paths, readJsonLines } from "@avs/core";
import { companyProjects, website } from "@avs/hosting";
import { mailFiles } from "@avs/mail";
import { agentSetup, codexAccount, codexChromeWorld, forgetCodexChrome } from "@avs/runtimes";
import { forgetChannels, postizApi, PostizError } from "@avs/social";
import { telegram } from "@avs/telegram";
import { ceoActions } from "../agents/ceo/answer.js";
import { ceoFiles, ceoSettings, messenger, updatesFile } from "../agents/ceo/settings.js";
import { projectAddresses } from "../agents/plans.js";
import { unitActions } from "../agents/units/block.js";
import { unitSettings } from "../agents/units/settings.js";
import { configRepo } from "../agents/company/history.js";
import { doneCheck } from "../agents/company/done-check.js";
import { productStats } from "../agents/company/products.js";
import { skillFiles } from "../agents/company/skills.js";
import { outgoingCheck } from "../agents/company/outgoing.js";

/**
 * A company in a temporary folder with a fake Codex, for the tests of the CEO and the units. Nothing reaches a real
 * runtime, keychain, Telegram, Postiz, Cloudflare or mailbox.
 */

export const CODEX_CONFIG = `model = "x"
[mcp_servers.filesystem]
command = "x"
[mcp_servers.upwork]
url = "https://mcp.upwork.com/mcp"
[mcp_servers.runpod]
url = "x"
[plugins."gmail@openai-curated"]
enabled = true
[plugins."browser@openai-bundled"]
enabled = true
[apps.connector_gmail.tools."gmail.send_email"]
approval_mode = "approve"
[apps.connector_outlook.tools."microsoft_outlook_email.send_email"]
approval_mode = "approve"
`;

/** A fake codex: writes events, a conversation with tool calls and the answer; one step of plan.json per call. */
const FAKE = (tmp: string) => `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const tmp = ${JSON.stringify(tmp)};
const plan = JSON.parse(fs.readFileSync(path.join(tmp, "plan.json"), "utf8"));
const step = plan.shift() || {};
fs.writeFileSync(path.join(tmp, "plan.json"), JSON.stringify(plan));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(tmp, "calls.jsonl"), JSON.stringify(args) + "\\n");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k === k.toUpperCase() && !["PATH", "HOME"].includes(k)));
fs.appendFileSync(path.join(tmp, "env.jsonl"), JSON.stringify(env) + "\\n");
for (const [name, text] of Object.entries(step.write || {})) {
  fs.mkdirSync(path.dirname(path.join(tmp, name)), { recursive: true });
  fs.appendFileSync(path.join(tmp, name), text);
}
process.on("SIGINT", () => process.exit(130));
const thread = args.includes("resume") ? args[args.indexOf("resume") + 1] : "thread-1";
console.log(JSON.stringify({ type: "thread.started", thread_id: thread }));
const rollout = path.join(tmp, "sessions", "2031", "01", "01", "rollout-x-" + thread + ".jsonl");
fs.mkdirSync(path.dirname(rollout), { recursive: true });
for (const code of step.calls || []) {
  fs.appendFileSync(rollout, JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: code } }) + "\\n");
}
for (const out of step.outputs || []) {
  fs.appendFileSync(rollout, JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: "c", output: out } }) + "\\n");
}
setTimeout(() => {
  if ("answer" in step) {
    fs.writeFileSync(args[args.indexOf("-o") + 1], JSON.stringify(step.answer));
    console.log(JSON.stringify({ type: "turn.completed", usage: step.usage || { input_tokens: 10, output_tokens: 2 } }));
  }
  process.exit(step.exit || 0);
}, (step.sleep || 0) * 1000);
`;

/** The answer of a CEO block with every field; tests override what matters. */
export function answer(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { status: "waiting", message: null, attachments: [], next_wake_up_hours: 12, mails: [], website: null, metrics: [], decisions: [],
    means_requests: [], linkedin_actions: 0, daily_report: null, orders: [], weekly_goals: [], tracks: [], messages: [], posts: [], post_drafts: [], comment_replies: [],
    accesses: [], hires: [], releases: [], idea_assessments: [], proposals: [], routines: [], stop_routines: [], human_help: null, founder_task: null, brake: null, plan: null, ...fields };
}

/** The answer of a unit's block with every field of the older format. */
export function unitAnswer(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { status: "waiting", next_wake_up_hours: 12, messages: [], results: [], outside_actions: [], daily_report: null, pipeline: [],
    mails: [], website: null, posts: [], comment_replies: [], human_help: null, founder_task: null, ...fields };
}

export interface TestCompany {
  tmp: string;
  /** What went to Telegram. */
  sent: string[];
  /** Everything the founder was told: Telegram and the updates in HQ. */
  told: () => string[];
  files: string[];
  keys: Record<string, string>;
  mails: Record<string, unknown>[];
  logs: string[];
  /** The steps of the fake codex for the next calls. */
  plan(...steps: Record<string, unknown>[]): void;
  calls(): string[][];
  env(): Record<string, string>[];
  config(fields: Record<string, unknown>): void;
  readConfig(): Record<string, unknown>;
  git(folder: string, ...args: string[]): void;
  initRepo(): void;
  writeFounder(text: string, secondsAgo?: number): void;
  units: Record<string, Record<string, unknown>>;
  restore(): void;
}

type Saved = [Record<string, unknown>, Record<string, unknown>][];

/** Sets up the company; restore() undoes every change. withUnits adds the example units of the unit tests. */
export function setUpCompany(withUnits = false): TestCompany {
  const tmp = mkdtempSync(join(tmpdir(), "avs-company-"));
  for (const d of ["repo", "mem", "bin", "runs", "mailbox"]) mkdirSync(join(tmp, d));
  const objects = [paths, configRepo, doneCheck, ceoFiles, ceoSettings, mailFiles, agentSetup, codexAccount, codexChromeWorld, credentials, telegram, messenger, website, postizApi,
    projectAddresses, unitActions, ceoActions, unitSettings, companyProjects, logger, productStats, skillFiles, outgoingCheck] as unknown as Record<string, unknown>[];
  // data properties only: getters (like the tools folders) stay as they are
  const saved: Saved = objects.map((o) => [o, Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(o))
    .filter(([, d]) => "value" in d).map(([k, d]) => [k, d.value]))]);
  // the check before an unasked mail goes out answers OK unless a test says otherwise: no model runs in tests
  outgoingCheck.ask = async () => "OK";
  const savedFiles = mailFiles.files;
  const savedValues = instance.values;
  const savedVault = process.env.TPNG_SECRETS_DIR;
  const example = JSON.parse(readFileSync(ceoFiles.config, "utf8"));
  const cfg = { ...example, active: true, work_folder: join(tmp, "repo"), more_folders: [], memory: join(tmp, "mem"), test_keys: {},
    docker: false, ceo_does_not_build: false, units: {}, deadlines: [], founder_run_minutes: 0, conversation_reset: null, night_rest: false,
    runtimes: {} };
  cfg.connections = { ...cfg.connections, apps: { Stripe: "asdk_stripe", Outlook: "connector_outlook" }, mcp: ["upwork"],
    plugins: ["browser@openai-bundled"], all: false };
  writeFileSync(join(tmp, "ceo.json"), JSON.stringify(cfg));
  writeFileSync(join(tmp, "codex.toml"), CODEX_CONFIG);
  const fake = join(tmp, "bin", "codex");
  writeFileSync(fake, FAKE(tmp));
  chmodSync(fake, 0o755);
  const company: TestCompany = {
    tmp, sent: [], files: [], keys: {}, mails: [], logs: [], units: {},
    told: () => readJsonLines<{ text: string }>(updatesFile()).map((u) => u.text),
    plan: (...steps) => writeFileSync(join(tmp, "plan.json"), JSON.stringify(steps)),
    calls: () => readFileSync(join(tmp, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
    env: () => readFileSync(join(tmp, "env.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
    readConfig: () => JSON.parse(readFileSync(ceoFiles.config, "utf8")),
    config(fields) {
      writeFileSync(ceoFiles.config, JSON.stringify({ ...company.readConfig(), ...fields }));
    },
    git(folder, ...args) {
      const p = spawnSync("git", ["-C", join(tmp, folder), "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
      if (p.status !== 0) throw new Error(p.stderr);
    },
    initRepo() {
      company.git("repo", "init", "-q");
      writeFileSync(join(tmp, "repo", "app.py"), "x = 1\n");
      company.git("repo", "add", "-A");
      company.git("repo", "commit", "-qm", "start");
    },
    writeFounder(text, secondsAgo = 60) {
      const t = new Date(Date.now() - secondsAgo * 1000);
      const line = JSON.stringify({ time: isoLocal(t), text });
      writeFileSync(ceoFiles.founderInbox, (existsSync(ceoFiles.founderInbox) ? readFileSync(ceoFiles.founderInbox, "utf8") : "") + line + "\n");
    },
    restore() {
      for (const [o, values] of saved) {
        for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) if ("value" in d && !(k in values)) delete o[k];
        Object.assign(o, values);
      }
      mailFiles.files = savedFiles;
      instance.values = savedValues;
      if (savedVault === undefined) delete process.env.TPNG_SECRETS_DIR;
      else process.env.TPNG_SECRETS_DIR = savedVault;
      rmSync(tmp, { recursive: true, force: true });
    },
  };
  Object.assign(paths, { state: tmp, logs: join(tmp, "runs") });
  configRepo.folder = () => join(tmp, "config"); // never a repository in the example company
  doneCheck.check = async () => ({ done: true, missing: "" }); // the fake runtime answers only the planned steps
  Object.assign(ceoFiles, { config: join(tmp, "ceo.json"), state: join(tmp, "ceo_state.json"), founderInbox: join(tmp, "founder_inbox.jsonl"),
    founderArchive: join(tmp, "founder_archive.jsonl"), metrics: join(tmp, "metrics.json"), projects: join(tmp, "project_goals.json") });
  Object.assign(ceoSettings, { enabled: true, poll: 0.1, quietSeconds: 0 });
  cpSync(unitSettings.roles, join(tmp, "unit-roles"), { recursive: true }); // role changes never reach the example company
  unitSettings.roles = join(tmp, "unit-roles");
  writeFileSync(join(tmp, "sender.json"), readFileSync(mailFiles.sender, "utf8")); // never the founder's real file
  Object.assign(mailFiles, { sender: join(tmp, "sender.json"), mailbox: join(tmp, "mailbox"), unread: join(tmp, "mail_unread.json"), sent: join(tmp, "mails_sent.jsonl"),
    invitations: join(tmp, "invitations.jsonl"), gmailState: join(tmp, "gmail_state.json"), confirmationRules: join(tmp, "confirmation_rules.json") });
  mailFiles.files = join(tmp, "mail_files");
  Object.assign(agentSetup, { sessions: join(tmp, "sessions"), codexConfig: join(tmp, "codex.toml"), path: join(tmp, "bin") + ":" + agentSetup.path,
    programDirs: [] });
  codexAccount.mcpServers = () => [["filesystem", { type: "stdio" }], ["upwork", { url: "https://mcp.upwork.com/mcp" }],
    ["vercel", { type: "streamable_http", url: "https://mcp.vercel.com" }], ["computer-history", { type: "stdio" }]];
  // account plugins as `codex plugin list` shows them; never the real call in a test
  // no test reaches the Codex app on this Mac; a test that wants Codex' Chrome control sets it itself
  codexChromeWorld.server = () => null;
  forgetCodexChrome();
  codexAccount.installedPlugins = () => [["gmail@openai-curated-remote", "plugin_connector_1p_gmail"], ["stripe@openai-curated-remote", "plugin_asdk_stripe"]];
  credentials.keychain = (service) => company.keys[service] ?? null; // never the real keychain
  credentials.get = () => null;
  credentials.has = (name) => credentials.get(name) !== null; // nor whether a real entry exists
  credentials.exists = (service) => service in company.keys;
  process.env.TPNG_SECRETS_DIR = join(tmp, "secrets"); // a key the shell makes itself never lands in the example company
  telegram.send = (text: string) => {
    company.sent.push(text);
    return 1;
  };
  ceoActions.sendFile = async (path) => {
    company.files.push(path);
    return 1;
  };
  const noCloudflare = async (): Promise<never> => {
    throw new Error("there is no Cloudflare in the test");
  };
  website.visitors = noCloudflare;
  website.zoneApi = noCloudflare;
  website.visitsByHost = noCloudflare;
  productStats.homepage = noCloudflare; // never the real homepage in a test
  productStats.page = async () => ""; // nor a real product page
  forgetChannels();
  postizApi.call = async () => {
    throw new PostizError("there is no Postiz in the test"); // no test text may ever land on a real account
  };
  projectAddresses.createDns = async () => true; // never real DNS in a test
  projectAddresses.createMailRoute = async () => true;
  logger.log = (m: string) => {
    company.logs.push(m);
  };
  instance.values = { ...savedValues, folders: { ...(savedValues.folders ?? {}), units: join(tmp, "units"), lab: join(tmp, "lab"),
    tools: join(tmp, "tools"), mail_files: join(tmp, "mail_files"), data: join(tmp, "data"), backups: join(tmp, "backups"),
    knowledge: join(tmp, "knowledge"), learned_skills: join(tmp, "learned_skills"), archive: join(tmp, "archive"),
    signed_in_browser: join(tmp, "browser"), skill_requests: join(tmp, "skills-asked"), added_skills: join(tmp, "skills-added"),
    from_founder: join(tmp, "from-founder"), company_projects: join(tmp, "projects") } };
  skillFiles.choices = () => join(tmp, "skills.json"); // never the example company's config
  if (withUnits) {
    mkdirSync(join(tmp, "site"));
    company.units = {
      sales: { active: true, person: "Lena", title: "Sales", memory: join(tmp, "b_sales"), pipeline: true, fields: ["mails"], wake: "regular",
        priority: 1, blocks_per_day: 40, connections: { apps: { Outlook: "connector_outlook" }, mcp: ["upwork"] } },
      marketing: { active: true, person: "Jonas", title: "Marketing", memory: join(tmp, "b_marketing"), work_folder: join(tmp, "site"),
        fields: ["website", "posts"], wake: "regular", priority: 2 },
      product: { active: true, person: "Ben", title: "Product", memory: join(tmp, "b_product"), work_folder: join(tmp, "repo"),
        minutes_per_day: 120, quota_stop: 75, priority: 3 },
      review: { active: true, person: "Greta", title: "Review", memory: join(tmp, "b_review"), quota_stop: 75, priority: 4 },
      ventures: { active: true, person: "Milo", title: "Ventures", memory: join(tmp, "b_ventures"), quota_stop: 60, priority: 6 },
    };
    company.config({ units: company.units });
    // sales works only while a product is for sale
    writeFileSync(join(tmp, "for_sale.json"), JSON.stringify({ [join(tmp, "repo")]: { name: "Invoice helper", folder: join(tmp, "repo"),
      since: "2031-01-01T10:00" } }));
    unitSettings.wakeHour = 0;
    companyProjects.root = () => join(tmp, "projects"); // never under the real project folder
    unitActions.ceoMail = async (m) => {
      company.mails.push(m as unknown as Record<string, unknown>);
      return [true, `Mail to ${m.to} sent.`];
    };
  }
  return company;
}

/** The newest block folder of an agent. */
export function latestRun(tmp: string, name: string): string {
  const dir = join(tmp, "runs", name);
  return join(dir, readdirSync(dir).sort().pop() as string);
}
