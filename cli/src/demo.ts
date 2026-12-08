import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isoLocal, paths, SERVICES } from "@avs/core";
import { checkSkill } from "@avs/server/agents/company/skills";
import { PICTURES } from "./start.js";

/**
 * tpng demo: HQ with the invented Example Studio, for showing AVS without an installation. It runs from a
 * temporary folder with a little invented life in it (a team at work, a conversation with the CEO, a project, requests,
 * knowledge, a routine, the tools the team read and one it asks for), on 127.0.0.1 only, with its own sign-in key; nothing of a real company is read or written.
 */

const ago = (minutes: number) => isoLocal(new Date(Date.now() - minutes * 60_000));
const jsonl = (path: string, rows: object[]) => {
  mkdirSync(join(path, ".."), { recursive: true });
  for (const r of rows) appendFileSync(path, JSON.stringify(r) + "\n");
};
const json = (path: string, value: unknown) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};

/** The folder name of a block that began that many minutes ago. */
const blockId = (minutesAgo: number) => isoLocal(new Date(Date.now() - minutesAgo * 60_000)).slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

/** An invented block in the logs, as Flow shows it: its occasion, a few steps and, once it ended, its outcome. */
function demoBlock(home: string, who: string, startAgo: number, minutes: number | null, trigger: string, said: string[], files: string[] = []): string {
  const id = blockId(startAgo);
  const dir = join(home, "logs", who, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "prompt.md"), `# Block\n\nTrigger: ${trigger}\n`);
  const items = [...said.map((text) => ({ type: "agent_message", text })), { type: "command_execution", exit_code: 0, status: "completed" },
    ...(files.length ? [{ type: "file_change", changes: files.map((path) => ({ path, kind: "update" })) }] : [])];
  writeFileSync(join(dir, "events.jsonl"), items.map((item) => JSON.stringify({ type: "item.completed", item })).join("\n") + "\n");
  if (minutes !== null) {
    const out = join(dir, "outcome.json");
    writeFileSync(out, JSON.stringify({ reply: true, usage: { input_tokens: 900_000, cached_input_tokens: 620_000, output_tokens: 9_000, turns: 14 } }));
    const end = new Date(Date.now() - (startAgo - minutes) * 60_000);
    utimesSync(out, end, end);
  }
  return id;
}

/** Writes the example company with invented activity into root/company; returns AVS_HOME. */
export function makeDemoCompany(root: string): string {
  const home = join(root, "company");
  cpSync(join(paths.code, "example", "config"), join(home, "config"), { recursive: true });
  cpSync(join(paths.code, "example", "founder"), join(root, "founder"), { recursive: true });
  // the example's deadlines are fixed dates; in the demo they lie ahead, as in a company that just started
  const ceoFile = join(home, "config", "ceo.json");
  const ceo = JSON.parse(readFileSync(ceoFile, "utf8")) as { deadlines?: { until: string }[]; picture?: string;
    units?: Record<string, { picture?: string } | string> };
  (ceo.deadlines ?? []).forEach((d, i) => { d.until = isoLocal(new Date(Date.now() + (6 + 10 * i) * 86_400_000)).slice(0, 10); });
  // the demo shows the team with its faces from the gallery, as a new company has them
  ceo.picture = "penguin";
  for (const [unit, v] of Object.entries(ceo.units ?? {})) if (typeof v === "object" && PICTURES[unit]) v.picture = PICTURES[unit];
  writeFileSync(ceoFile, JSON.stringify(ceo, null, 1) + "\n");
  const state = join(home, "state");
  mkdirSync(join(home, "logs"), { recursive: true });
  mkdirSync(join(home, "history"), { recursive: true });
  const project = join(root, "projects", "invoice-helper");
  mkdirSync(join(project, "docs"), { recursive: true });
  writeFileSync(join(project, "docs", "STORIES.md"), "# Build plan: Invoice helper\nAccepted: no\n\n## M1 Upload and check\nReviewed: yes\n"
    + "### S-001 Upload a PDF invoice\nStatus: done\n### S-002 Show what is missing\nStatus: done\n\n## M2 Send reminders\nReviewed: no\n"
    + "### S-003 Remind by mail\nStatus: doing\n### S-004 Monthly overview\nStatus: todo\n");
  json(join(state, "projects.json"), { "Invoice helper": project });
  jsonl(join(state, "channel.jsonl"), [
    { time: ago(180), source: "ceo", to: "product", text: "Order: Finish the reminders of the invoice helper.", wake: true },
    { time: ago(95), source: "marketing", to: "ventures", text: "Three people asked under our post for a tool that reads receipts.", wake: false },
    { time: ago(40), source: "product", to: "review", text: "M2 is nearly done; I will hand it over tonight.", wake: false },
    { time: ago(12), source: "sales", to: "ceo", text: "Two bakeries want a demo of the invoice helper next week.", wake: true },
  ]);
  jsonl(join(state, "founder_archive.jsonl"), [
    { time: ago(300), source: "founder", text: "How far is the invoice helper?" },
    { time: ago(290), source: "ceo", text: "Milestone 1 is reviewed, the reminders follow this week. Lena has two demos lined up." },
  ]);
  json(join(state, "requests.json"), { r1: { from: "sales", to: "product", text: "Can the demo show a reminder mail?", time: ago(30), status: "open" } });
  json(join(state, "routines.json"), { t1: { unit: "marketing", text: "Compare the reach of this week's posts.", when: "weekly fri 16:00", since: ago(10_000) } });
  json(join(state, "ideas.json"), { "receipt-reader": { title: "Receipt reader", idea: "Small shops photograph receipts; the tool books them.",
    who_pays: "Shops without an accountant, 9 € a month", smallest_test: "A landing page with a waiting list", source: "ventures", time: ago(60),
    status: "new", ceo_note: "Fits what we build; test the waiting list first." } });
  // a morning of blocks for Flow: who worked when, who works now, and when the next ones come
  demoBlock(home, "ceo", 200, 11, "Wake-up call. Weekly planning.", ["I set this week's goals and gave Ben and Lena their orders."]);
  demoBlock(home, "sales", 170, 47, "New order from the CEO (ORDER.md).", ["I wrote to seven bakeries; two want a demo."]);
  demoBlock(home, "marketing", 140, 25, "Wake-up call. No open order: work on your weekly goal on your own.", ["Three post drafts for the week."]);
  demoBlock(home, "product", 160, 102, "New order from the CEO (ORDER.md).", ["I build the reminders story by story.", "Tests pass; milestone 2 goes to review."],
    [join(project, "src", "reminders.ts"), join(project, "test", "reminders.test.ts")]);
  demoBlock(home, "ventures", 90, 35, "Wake-up call. No open order: work on your weekly goal on your own.", ["An idea for you: a receipt reader."]);
  const running = demoBlock(home, "product", 20, null, "Request r1 from Sales (Lena).", ["Lena asked for a real reminder mail in the demo."]);
  json(join(state, "units", "product.json"), { block: { id: running, pid: 0, start: ago(20) }, order_open: true });
  json(join(state, "units", "sales.json"), { next_due: isoLocal(new Date(Date.now() + 50 * 60_000)) });
  json(join(state, "ceo.json"), { next_due: isoLocal(new Date(Date.now() + 140 * 60_000)) });
  json(join(state, "units", "product_order.json"), { text: "Finish the reminders of the invoice helper.\n\nDone when: a reminder mail goes out.",
    since: ago(180), source: "ceo" });
  jsonl(join(state, "units", "sales_results.jsonl"), [{ time: ago(15), what: "Two demos booked with bakeries", evidence: "mail ids 41, 42" }]);
  json(join(state, "heartbeat.json"), { time: isoLocal(new Date()), pid: 0 });
  mkdirSync(join(root, "knowledge"), { recursive: true });
  writeFileSync(join(root, "knowledge", "customers.md"), "# Customers\n\n- Bakeries ask for reminders before anything else (Lena, demo calls)\n");
  demoTools(root, state);
  return home;
}

/** The tools the team read this week, a way the team learned itself, and a skill Ben asks for. */
function demoTools(root: string, state: string): void {
  const times = (n: number) => Array.from({ length: n }, (_, i) => ago(60 + i * 300));
  json(join(state, "skills_used.json"), {
    // as often as the demo's blocks could have read them: a block counts a skill once
    product: { "build-loop": times(2), "test-driven-development": times(2), "webapp-testing": times(1), "verification-before-completion": times(2),
      "check-pages-without-chrome": times(1) },
    sales: { "cold-email": times(1), prospecting: times(1), "verification-before-completion": times(1) },
    marketing: { social: times(1), "check-pages-without-chrome": times(1) },
  });
  const learned = join(root, "skills", "check-pages-without-chrome");
  mkdirSync(learned, { recursive: true });
  writeFileSync(join(learned, "SKILL.md"), "---\nname: check-pages-without-chrome\ndescription: Check public pages with a headless browser when Chrome will not start.\n---\nSteps.\n");
  json(join(state, "skills_usage.json"), { "check-pages-without-chrome": { created: ago(1500), uses: 4, last: ago(60), by: "Nora (Research)" } });
  json(join(state, "skills_seen.json"), { "check-pages-without-chrome": 0 });
  const asked = join(root, "skills-asked", "product", "page-transitions");
  mkdirSync(asked, { recursive: true });
  writeFileSync(join(asked, "SKILL.md"), "---\nname: page-transitions\ndescription: Steps that slide instead of jump.\n---\nSteps.\n");
  writeFileSync(join(asked, "LICENSE"), "MIT License\n");
  json(join(state, "skill_requests.json"), { "product--page-transitions": { id: "product--page-transitions", who: "product", name: "page-transitions",
    why: "The onboarding of the invoice helper has four steps. With this the steps slide instead of jumping, the way people know it from their phone.",
    source: "https://example.org/skills", version: "5a37a63", license: "MIT", time: ago(25), check: checkSkill(asked), status: "open" } });
}

/** Starts the demo HQ and waits until Ctrl+C. */
export async function runDemo(print: (line: string) => void, port = 8799): Promise<number> {
  const root = mkdtempSync(join(tmpdir(), "avs-demo-"));
  const home = makeDemoCompany(root);
  const key = randomBytes(16).toString("hex");
  // its services count as running, as in a company that works: this Mac's launchd knows nothing of the demo
  json(join(home, "state", "supervisor.json"), { pid: process.pid, started: ago(0),
    services: Object.fromEntries(Object.keys(SERVICES).map((name) => [name, { pid: process.pid, started: ago(0) }])) });
  const child = spawn(process.execPath, [join(paths.code, "server", "dist", "bin", "hq.js")], {
    env: { ...process.env, AVS_HOME: home, AVS_FOUNDER: join(root, "founder"), AVS_HQ_PORT: String(port), AVS_HQ_KEY: key, AVS_DEMO: "1", TPNG_SUPERVISOR: "1" },
    stdio: "inherit",
  });
  print(`The demo HQ with the invented Example Studio runs on http://127.0.0.1:${port}`);
  print(`Open: http://127.0.0.1:${port}/signin?t=${key}`);
  print("Ctrl+C ends it; the demo folder is removed.");
  const stop = () => {
    child.kill();
    rmSync(root, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      stop();
      process.exit(0);
    });
  }
  process.on("exit", () => child.kill());
  return new Promise<number>((resolve) => child.on("exit", (code) => {
    rmSync(root, { recursive: true, force: true });
    resolve(code ?? 0);
  }));
}
