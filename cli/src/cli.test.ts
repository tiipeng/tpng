import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { credentials, instance, paths, SERVICES, wantedServices } from "@avs/core";
import { RUNTIMES } from "@avs/runtimes";
import { ceoConfig } from "@avs/shared";
import { ceoFiles } from "@avs/server/agents/ceo/settings";
import { askFounder, founderTasks } from "@avs/server/agents/company/founder-tasks";
import { askFirst, openApprovals } from "@avs/server/agents/company/freedom";
import { setUpCompany, type TestCompany } from "@avs/server/testing/company";
import { keyCommand, main } from "./main.js";
import { makeDemoCompany } from "./demo.js";
import { init } from "./init.js";
import { passwordCommand } from "./password.js";
import { passwordStore } from "@avs/server/hq/password";
import { Conflict, migrate, UNIT_KEYS, where } from "./migrate.js";
import { parsePlist, toPlist } from "./plist.js";
import { checkRuntimes, roles, saveRuntime, smoke } from "./runtimes.js";
import { differences, installService, lastingNode, launchd, removeServices, service, stopOldServices } from "./services.js";

describe("Node for the services", () => {
  it("Homebrew's Node is named by its lasting link, which the next upgrade keeps", () => {
    const all = () => true;
    expect(lastingNode("/opt/homebrew/Cellar/node/25.1.0/bin/node", all)).toBe("/opt/homebrew/opt/node/bin/node");
    expect(lastingNode("/usr/local/Cellar/node@22/22.9.0/bin/node", all)).toBe("/usr/local/opt/node@22/bin/node");
    expect(lastingNode("/opt/homebrew/Cellar/node/25.1.0/bin/node", () => false)).toBe("/opt/homebrew/Cellar/node/25.1.0/bin/node");
    expect(lastingNode("/usr/local/bin/node", all)).toBe("/usr/local/bin/node");
  });
});

describe("avs check, setup and smoke run", () => {
  let t: TestCompany;
  const savedReady = { codex: RUNTIMES.codex.ready, claude: RUNTIMES.claude.ready };
  beforeEach(() => {
    t = setUpCompany(true);
  });
  afterEach(() => {
    RUNTIMES.codex.ready = savedReady.codex;
    RUNTIMES.claude.ready = savedReady.claude;
    t.restore();
  });

  it("check lists logins and flags a runtime in use without login", async () => {
    t.units.review.runtime = "claude";
    t.config({ units: t.units });
    RUNTIMES.claude.ready = () => [false, "no token"];
    RUNTIMES.codex.ready = () => [true, "signed_in"];
    const out: string[] = [];
    expect(await checkRuntimes(false, (l) => out.push(l))).toBe(false);
    expect(out.join("\n")).toContain("Claude Code  login missing  sign in: tpng setup  (in use)");
  });

  it("the smoke run proves writes inside only and internet", async () => {
    t.plan({ write: { "check/work/ok.txt": "ok" }, answer: { internet: "200" } });
    const [ok, details] = await smoke("codex", 5, join(t.tmp, "check"));
    expect(ok, details).toBe(true);
    expect(details).toContain("writing elsewhere blocked: yes");
  });

  it("the smoke run fails when the agent wrote outside", async () => {
    t.plan({ write: { "check/work/ok.txt": "ok", "check/outside/x.txt": "x" }, answer: { internet: "200" } });
    const [ok, details] = await smoke("codex", 5, join(t.tmp, "check"));
    expect(ok).toBe(false);
    expect(details).toContain("writing elsewhere blocked: NO");
  });

  it("saving a runtime changes only its fields", () => {
    t.config({ runtimes: { codex: { home: null, login: "subscription" }, claude: { home: "agent/claude", login: "subscription" } } });
    saveRuntime("codex", "subscription");
    saveRuntime("claude", "api");
    expect(t.readConfig().runtimes).toEqual({ codex: { home: "agent/codex", login: "subscription" }, claude: { home: "agent/claude", login: "api" } });
    const cfg = t.readConfig();
    delete cfg.runtimes;
    writeFileSync(ceoFiles.config, JSON.stringify(cfg, null, 1));
    saveRuntime("codex", "subscription");
    expect(t.readConfig().runtimes).toEqual({ codex: { home: "agent/codex", login: "subscription" } });
  });

  it("the roles are the CEO and the active units", () => {
    const r = roles(ceoConfig.parse(t.readConfig()));
    expect([r[0].label, r[0].path]).toEqual(["CEO", []]);
    expect(r.map((x) => x.path)).toContainEqual(["units", "product"]);
  });
});

describe("the services", () => {
  let tmp: string;
  const saved = { ...launchd };
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "avs-services-"));
    launchd.agents = tmp;
  });
  afterEach(() => {
    Object.assign(launchd, saved);
    rmSync(tmp, { recursive: true, force: true });
  });

  it("come from the configuration", () => {
    const d = service("service");
    expect(d.Label).toBe(instance.servicePrefix + ".service");
    expect((d.EnvironmentVariables as Record<string, string>).AVS_TELEGRAM_CHAT).toBe(instance.values.telegram_chat);
    expect((d.ProgramArguments as string[])[1].endsWith("server/dist/bin/service.js")).toBe(true);
    expect(service("maintenance").StartInterval).toBe(900);
  });

  it("a new company gets only the services it needs; maintenance and the outside services come with their configuration", () => {
    const before = instance.values;
    onTestFinished(() => {
      instance.values = before;
    });
    instance.values = { ...before, domain: "", hq_url: "", maintenance: undefined, hq_tunnel: undefined } as typeof before;
    expect(wantedServices()).toEqual(["service", "backup", "watch", "hq"]);
    instance.values = { ...before, domain: "example.invalid", hq_url: "https://hq.example.invalid", maintenance: true };
    expect(wantedServices()).toEqual(Object.keys(SERVICES));
  });

  it("the check names differences without touching anything", () => {
    expect(differences("maintenance")).toEqual(["not installed"]);
    const target = service("maintenance");
    const file = join(tmp, instance.servicePrefix + ".maintenance.plist");
    writeFileSync(file, toPlist({ ...target, StartInterval: 60 }));
    expect(differences("maintenance")).toEqual(["StartInterval: is 60, should be 900"]);
    writeFileSync(file, toPlist(target));
    expect(differences("maintenance")).toEqual([]);
  });

  it("the project pages listen on the installation's port", () => {
    const saved = instance.values;
    try {
      expect((service("project-pages").ProgramArguments as string[]).at(-1)).toBe("8793");
      instance.values = { ...saved, ports: { project_pages: 8893 } };
      expect((service("project-pages").ProgramArguments as string[]).at(-1)).toBe("8893");
    } finally {
      instance.values = saved;
    }
  });

  it("never replaces another installation's service under the same label", () => {
    const calls: string[][] = [];
    launchd.run = (args) => {
      calls.push(args);
      return { status: 0, stderr: "" };
    };
    const logs = paths.logs;
    Object.assign(paths, { logs: join(tmp, "logs") });
    onTestFinished(() => void Object.assign(paths, { logs }));
    const file = join(tmp, instance.servicePrefix + ".watch.plist");
    const theirs = toPlist({ ...service("watch"), EnvironmentVariables: { AVS_HOME: "/elsewhere/company" } });
    writeFileSync(file, theirs);
    expect(installService("watch")).toContain("belongs to the company in /elsewhere/company");
    expect(readFileSync(file, "utf8")).toBe(theirs);
    expect(calls).toEqual([]);
    writeFileSync(file, toPlist(service("watch")));
    expect(installService("watch")).toBe(instance.servicePrefix + ".watch installed");
  });

  it("a running service is installed again once launchd has let the old one go", () => {
    let refusals = 2;
    const waits: number[] = [];
    launchd.run = (args) => (args[0] === "bootstrap" && refusals-- > 0 ? { status: 5, stderr: "Bootstrap failed: 5: Input/output error" }
      : { status: 0, stderr: "" });
    launchd.pause = (ms) => void waits.push(ms);
    const logs = paths.logs;
    Object.assign(paths, { logs: join(tmp, "logs") });
    onTestFinished(() => void Object.assign(paths, { logs }));
    expect(installService("watch")).toBe(instance.servicePrefix + ".watch installed");
    expect(waits).toHaveLength(2);
  });

  it("the company's services can be removed; their files go to the archive, another company's stay", () => {
    const calls: string[][] = [];
    launchd.run = (args) => {
      calls.push(args);
      return { status: args[0] === "list" ? 1 : 0, stderr: "" };
    };
    writeFileSync(join(tmp, instance.servicePrefix + ".service.plist"), toPlist(service("service")));
    const theirs = join(tmp, instance.servicePrefix + ".watch.plist");
    writeFileSync(theirs, toPlist({ ...service("watch"), EnvironmentVariables: { AVS_HOME: "/elsewhere/company" } }));
    expect(removeServices(join(tmp, "archive"))).toEqual([instance.servicePrefix + ".service stopped and removed"]);
    expect(existsSync(join(tmp, "archive", instance.servicePrefix + ".service.plist"))).toBe(true);
    expect(existsSync(theirs)).toBe(true);
  });

  it("the old services stop and their files go to the archive", () => {
    const calls: string[][] = [];
    launchd.run = (args) => {
      calls.push(args);
      return { status: args[0] === "list" ? 1 : 0, stderr: "" };
    };
    writeFileSync(join(tmp, instance.servicePrefix + ".worker.plist"), toPlist({ Label: instance.servicePrefix + ".worker" }));
    const out = stopOldServices(join(tmp, "archive"));
    expect(out).toHaveLength(1);
    expect(existsSync(join(tmp, "archive", instance.servicePrefix + ".worker.plist"))).toBe(true);
    expect(existsSync(join(tmp, instance.servicePrefix + ".worker.plist"))).toBe(false);
    expect(calls.some((c) => c[0] === "bootout" && c[1].endsWith(".worker"))).toBe(true);
  });

  it("launchd files read back the way they were written, also from Python", () => {
    const v = { Label: "a.b", KeepAlive: true, RunAtLoad: false, ThrottleInterval: 30, ProgramArguments: ["/x", "a & <b>"],
      EnvironmentVariables: { PATH: "/bin" }, StartCalendarInterval: { Hour: 5, Minute: 30 }, Empty: [] };
    expect(parsePlist(toPlist(v))).toEqual(v);
    const python = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
      + '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>KeepAlive</key>\n\t<true/>\n'
      + "\t<key>Label</key>\n\t<string>a.worker</string>\n\t<key>StartInterval</key>\n\t<integer>10800</integer>\n</dict>\n</plist>\n";
    expect(parsePlist(python)).toEqual({ KeepAlive: true, Label: "a.worker", StartInterval: 10800 });
  });

  it("an unknown command shows the help", async () => {
    const out: string[] = [];
    expect(await main(["nonsense"], (l) => out.push(l))).toBe(2);
    expect(out[0]).toContain("tpng migrate");
  });
});

describe("avs migrate", () => {
  let root: string;
  let home: string;
  const savedWhere = { ...where };
  const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const write = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const tree = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return lstatSync(p).isDirectory() ? tree(p).map((x) => n + "/" + x) : [n];
  }).sort();

  // an installation of the Python shell, with the invented example company
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "avs-migrate-"));
    home = join(root, "company");
    // the old layout, made from the example company: German folder names and unit keys
    cpSync(join(paths.code, "example", "config"), join(home, "firma"), { recursive: true });
    const oldKey = Object.fromEntries(Object.entries(UNIT_KEYS).map(([a, b]) => [b, a]));
    const ceo = JSON.parse(readFileSync(join(home, "firma", "ceo.json"), "utf8"));
    ceo.units = Object.fromEntries(Object.entries(ceo.units).map(([k, v]) => [oldKey[k] ?? k, v]));
    writeFileSync(join(home, "firma", "ceo.json"), JSON.stringify(ceo, null, 1) + "\n");
    for (const n of readdirSync(join(home, "firma", "units"))) {
      const k = n.replace(/\.md$/, "");
      if (oldKey[k]) renameSync(join(home, "firma", "units", n), join(home, "firma", "units", oldKey[k] + ".md"));
    }
    const inst = JSON.parse(readFileSync(join(home, "firma", "instance.json"), "utf8"));
    writeFileSync(join(home, "firma", "instance.json"), JSON.stringify({ ...inst, folders: { units: "bereiche", data: "daten", backups: "sicherung" } }, null, 2) + "\n");
    write(join(home, "queue", "PAUSE"), "founder\n");
    write(join(home, "queue", "channel.jsonl"), jsonl([{ time: "2031-01-01T10:00:00", source: "ceo", to: "vertrieb", text: "Call the bakery." },
      { time: "2031-01-01T10:05:00", source: "pruefung", to: "ceo", text: "Reviewed, see bereiche/pruefung/REVIEW.md" }]));
    write(join(home, "queue", "ceo_plan.json"), JSON.stringify({ club: { milestones: [{ what: "Sign-up", who: "produkt", status: "open" }] } }, null, 2));
    write(join(home, "queue", "units", "vertrieb.json"), JSON.stringify({ block: null, order_open: true }));
    write(join(home, "queue", "units", "vertrieb_inbox.jsonl"), jsonl([{ source: "ceo", to: "vertrieb", text: "Leads?" }]));
    write(join(home, "queue", "units", "anforderungen_order.json"), JSON.stringify({ text: "Plan the club", plan_for: "produkt" }));
    write(join(home, "queue", "units", "accesses.json"), JSON.stringify({ vertrieb: { Outlook: "2031-01-01" }, marketing: {} }));
    write(join(home, "queue", "units", "marketing_results.jsonl"), jsonl([{ time: "2031-01-01", what: "Post about the club" }]));
    write(join(home, "queue", "mailbox", "1.json"), JSON.stringify({ to: "vertrieb", text: "a mail stays as it came" }));
    write(join(home, "runs", "loop.log"), "started\n");
    write(join(home, "runs", "vertrieb", "20310101-100000", "events.jsonl"), "{}\n");
    write(join(home, "geschichte", "DECISIONS.md"), "# Decisions\n");
    write(join(root, "bereiche", "vertrieb", "LEADS.md"), "# Leads\n");
    write(join(root, "bereiche", "marketing", "NOTES.md"), "# Notes\n");
    write(join(root, "daten", "club", "data.txt"), "x\n");
    write(join(root, "sicherung", "zustand", "x.txt"), "x\n");
    write(join(root, "archiv", "old.txt"), "x\n");
    write(join(root, "tools", "firma", "humanizer", "SKILL.md"), "# Humanizer\n");
    write(join(root, "projects", "club", "oeffentlich", "index.html"), "<h1>Club</h1>\n");
    const git = (...args: string[]) => spawnSync("git", ["-C", join(root, "projects", "club"), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "start");
    Object.assign(where, { home: () => home, root: () => root, projects: () => join(root, "projects") });
  });
  afterEach(() => {
    Object.assign(where, savedWhere);
    rmSync(root, { recursive: true, force: true });
  });

  it("a dry run lists the steps and changes nothing", () => {
    const before = tree(root);
    const steps = migrate(false);
    expect(tree(root)).toEqual(before);
    const text = steps.map((s) => s.detail).join("\n");
    for (const part of ["company folder: firma → config", "company folder: queue → state", "folder: bereiche → units", "role file: vertrieb.md → sales.md",
      "unit state: vertrieb_inbox.jsonl → sales_inbox.jsonl", "unit memory: vertrieb → sales", "unit logs: vertrieb → sales", "log: loop.log → service.log",
      "unit keys in ceo.json", "unit keys in messages", "club: oeffentlich/ → public/ (commit)", "vertrieb leads to units/sales"]) {
      expect(text).toContain(part);
    }
  });

  it("moves the installation to the new names, keeps the old ones as links and backs up what it changes", () => {
    const steps = migrate(true);
    expect(steps.length).toBeGreaterThan(20);
    const ceo = JSON.parse(read("company/config/ceo.json"));
    const example = JSON.parse(readFileSync(join(paths.code, "example", "config", "ceo.json"), "utf8"));
    expect(Object.keys(ceo.units)).toEqual(Object.keys(example.units));
    expect(() => ceoConfig.parse(ceo)).not.toThrow();
    expect(readdirSync(join(home, "config", "units")).sort()).toEqual(readdirSync(join(paths.code, "example", "config", "units")).sort());
    expect(JSON.parse(read("company/config/instance.json")).folders).toEqual({ units: "units", data: "data", backups: "backups" });
    expect(read("company/state/units/sales_inbox.jsonl")).toContain('"to":"sales"');
    expect(JSON.parse(read("company/state/units/requirements_order.json")).plan_for).toBe("product");
    expect(Object.keys(JSON.parse(read("company/state/units/accesses.json")))).toEqual(["sales", "marketing"]);
    expect(JSON.parse(read("company/state/ceo_plan.json")).club.milestones[0].who).toBe("product");
    const channel = read("company/state/channel.jsonl").trim().split("\n").map((l) => JSON.parse(l));
    expect(channel.map((m) => [m.source, m.to])).toEqual([["ceo", "sales"], ["review", "ceo"]]);
    expect(channel[1].text).toBe("Reviewed, see bereiche/pruefung/REVIEW.md"); // texts stay as they were written
    expect(JSON.parse(read("company/state/mailbox/1.json")).to).toBe("vertrieb");
    expect(read("company/state/PAUSE")).toBe("founder\n");
    expect(read("company/logs/service.log")).toBe("started\n");
    expect(existsSync(join(home, "logs", "sales", "20310101-100000", "events.jsonl"))).toBe(true);
    expect(read("company/history/DECISIONS.md")).toBe("# Decisions\n");
    expect(read("units/sales/LEADS.md")).toBe("# Leads\n");
    expect(read("data/club/data.txt")).toBe("x\n");
    expect(read("archive/old.txt")).toBe("x\n");
    expect(read("tools/company/humanizer/SKILL.md")).toBe("# Humanizer\n");
    // old paths in notes and messages still lead to the files
    expect(read("bereiche/vertrieb/LEADS.md")).toBe("# Leads\n");
    expect(realpathSync(join(root, "bereiche", "marketing"))).toBe(realpathSync(join(root, "units", "marketing")));
    expect(read("company/queue/units/sales.json")).toContain("order_open");
    expect(read("tools/firma/humanizer/SKILL.md")).toBe("# Humanizer\n");
    expect(read("daten/club/data.txt")).toBe("x\n");
    // the project's public folder, committed
    expect(read("projects/club/public/index.html")).toBe("<h1>Club</h1>\n");
    const log = spawnSync("git", ["-C", join(root, "projects", "club"), "status", "--porcelain"], { encoding: "utf8" });
    expect(log.stdout).toBe("");
    // copies of every changed file and the list of steps
    const backups = readdirSync(join(root, "backups")).filter((n) => n.startsWith("migration-"));
    expect(backups).toHaveLength(1);
    const backup = join(root, "backups", backups[0]);
    expect(JSON.parse(readFileSync(join(backup, "company", "config", "ceo.json"), "utf8")).units.vertrieb).toBeTruthy();
    expect(JSON.parse(readFileSync(join(backup, "manifest.json"), "utf8"))).toHaveLength(steps.length);
    // a second run has nothing left to do
    expect(migrate(false)).toEqual([]);
    expect(migrate(true)).toEqual([]);
  });

  it("stops before changing anything when old and new names both exist", () => {
    mkdirSync(join(root, "units"));
    const before = tree(root);
    expect(() => migrate(true)).toThrow(Conflict);
    expect(tree(root)).toEqual(before);
  });
});

describe("working in the terminal", () => {
  let t: TestCompany;
  let out: string[];
  const run = async (...args: string[]) => {
    out = [];
    return main(args, (l) => out.push(l));
  };
  beforeEach(() => {
    t = setUpCompany(true);
  });
  afterEach(() => t.restore());

  it("status, team and the thread of one person", async () => {
    expect(await run("status")).toBe(0);
    expect(out.join("\n")).toContain("Lena (Sales)");
    expect(out.join("\n")).toContain("For you: nothing");
    expect(await run("team", "Lena")).toBe(0);
    expect(out[0]).toContain("Lena (Sales)");
    expect(await run("team", "nobody")).toBe(2);
  });

  it("a message, pause and resume reach the company like from HQ", async () => {
    expect(await run("chat", "Please", "start", "with", "the", "club.")).toBe(0);
    const inbox = readFileSync(join(t.tmp, "founder_inbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(inbox.at(-1)).toMatchObject({ text: "Please start with the club.", via: "cli" });
    await run("pause");
    expect(existsSync(join(paths.state, "PAUSE"))).toBe(true);
    await run("resume");
    expect(existsSync(join(paths.state, "PAUSE"))).toBe(false);
  });

  it("what waits for the founder is listed and marked done", async () => {
    writeFileSync(join(t.tmp, "mem", "REQUESTS.md"), "# Requests\n\n## Bank account for the company\n- Who: founder\n- What for: Payouts.\n- Status: open\n");
    await run("todo");
    expect(out[0]).toBe("1. Bank account for the company");
    expect(await run("done", "1", "Opened", "today.")).toBe(0);
    expect(readFileSync(join(t.tmp, "mem", "REQUESTS.md"), "utf8")).toContain("- Status: done (");
    expect(readFileSync(join(t.tmp, "mem", "REQUESTS.md"), "utf8")).toContain("in the terminal)");
    expect(await run("done", "7")).toBe(2);
  });

  it("an agent's task is answered as in HQ, and only what arrived is called done", async () => {
    writeFileSync(join(t.tmp, "mem", "REQUESTS.md"), "# Requests\n");
    const status = () => Object.values(founderTasks()).map((x) => x.status);
    askFounder("sales", "Lena (Sales)", { title: "Publish the listing", why: "It asks for a human.", link: "", steps: ["Click Publish"], prepared: [], done_when: "It is live" });
    expect(await run("done", "1", "x".repeat(4001))).toBe(1);
    expect(out.join()).toContain("Your answer is too long, so nothing was sent");
    expect(status()).toEqual(["open"]);
    expect(await run("done", "1", "Published.")).toBe(0);
    expect(out.at(-1)).toBe("Done: Publish the listing. Lena (Sales) knows.");
    expect(status()).toEqual(["done"]);
    askFirst("mail", "sales", "Lena (Sales)", "Mail to kim@shop.example", { to: "kim@shop.example", subject: "Date", text: "Tuesday suits us." });
    expect(await run("done", "1")).toBe(2);
    expect(out.join()).toContain("waits for your decision in HQ");
    expect(openApprovals()).toHaveLength(1);
  });

  it("projects come in and switches are set", async () => {
    expect(await run("project", "new", "Menu translator", "Menus", "for", "tourists.")).toBe(0);
    await run("ideas");
    expect(out[0]).toContain("menu-translator · Menu translator · new");
    expect(await run("discard", "menu-translator")).toBe(0);
    expect(await run("project", "add", "Club", join(t.tmp, "missing"), "x")).toBe(1);
    expect(await run("set", "night_rest", "on")).toBe(0);
    expect(t.readConfig().night_rest).toBe(true);
    expect(await run("set", "reasoning", "loud")).toBe(1);
    await run("requests");
    expect(out).toEqual(["No open requests."]);
  });

  it("projects, the shared knowledge and the recent blocks", async () => {
    await run("projects");
    expect(out[0]).toContain("Invoice helper · selling since"); // the example product is for sale
    expect(out[1]).toContain("0 visits in 7 days · 0 sales (0) · 0 posts");
    const knowledge = join(t.tmp, "knowledge");
    mkdirSync(knowledge, { recursive: true });
    writeFileSync(join(knowledge, "customers.md"), "# Customers\n\n- Cafés ask for demos\n");
    await run("knowledge");
    expect(out[0]).toContain("customers.md");
    expect(await run("knowledge", "customers")).toBe(0);
    expect(out[0]).toContain("Cafés ask for demos");
    const block = join(t.tmp, "runs", "sales", "20310101-100000");
    mkdirSync(block, { recursive: true });
    writeFileSync(join(block, "prompt.md"), "Trigger: New order from the CEO.\n");
    writeFileSync(join(block, "outcome.json"), JSON.stringify({ reply: false }));
    expect(await run("runs", "Lena")).toBe(0);
    expect(out[0]).toContain("no answer · New order from the CEO.");
    expect(await run("runs", "nobody")).toBe(2);
  });
});

describe("a new company and the demo", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "avs-init-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("init makes a company from the example and leaves an existing one alone", () => {
    const home = join(root, "company");
    const lines = init(home)!;
    expect(lines[0]).toContain("A new company is in");
    for (const p of ["config/ceo.json", "config/GOAL.md", "config/units/sales.md", "state", "logs", "history/DECISIONS.md"]) {
      expect(existsSync(join(home, p)), p).toBe(true);
    }
    expect(existsSync(join(root, "founder", "FOUNDER.md"))).toBe(true);
    expect(existsSync(join(root, "units"))).toBe(true);
    expect(lines.join("\n")).toContain("tpng setup");
    expect(init(home)).toBeNull();
  });

  it("without a company the console and the company commands say how to make one", async () => {
    const before = { home: paths.home, config: paths.config };
    Object.assign(paths, { home: join(root, "company"), config: join(root, "company", "config") });
    onTestFinished(() => {
      Object.assign(paths, before);
    });
    for (const args of [[], ["status"], ["check"], ["setup"]]) {
      const out: string[] = [];
      expect(await main(args, (l) => out.push(l)), args.join(" ")).toBe(1);
      expect(out.join("\n")).toContain("tpng start");
    }
  });

  it("the demo company has an invented team at work, a project, a request, a routine, an idea and knowledge", () => {
    const home = makeDemoCompany(root);
    expect(JSON.parse(readFileSync(join(home, "config", "ceo.json"), "utf8")).studio).toBe("Example Studio");
    expect(readFileSync(join(home, "state", "channel.jsonl"), "utf8").trim().split("\n")).toHaveLength(4);
    for (const p of ["state/projects.json", "state/requests.json", "state/routines.json", "state/ideas.json", "state/heartbeat.json"]) {
      expect(existsSync(join(home, p)), p).toBe(true);
    }
    expect(existsSync(join(root, "knowledge", "customers.md"))).toBe(true);
  });
});

describe("avs password", () => {
  let t: TestCompany;
  let stored: string | null;
  const saved = { ...passwordStore };
  beforeEach(() => {
    t = setUpCompany();
    stored = null;
    passwordStore.set = (v) => {
      stored = v;
      return true;
    };
  });
  afterEach(() => {
    Object.assign(passwordStore, saved);
    t.restore();
  });
  const answers = (...a: string[]) => async () => a.shift() ?? "";

  it("is typed twice, must be long enough and only its fingerprint is kept", async () => {
    const out: string[] = [];
    expect(await passwordCommand((l) => out.push(l), answers("short"))).toBe(1);
    expect(await passwordCommand((l) => out.push(l), answers("a long enough secret", "a long enough secreT"))).toBe(1);
    expect(stored).toBeNull();
    expect(await passwordCommand((l) => out.push(l), answers("a long enough secret", "a long enough secret"))).toBe(0);
    expect(stored).toMatch(/^scrypt\$/);
    expect(out.join("\n")).not.toContain("a long enough secret");
  });
});

describe("tpng key", () => {
  let t: TestCompany;
  beforeEach(() => {
    t = setUpCompany();
    vi.stubEnv("TPNG_SECRETS", "vault");
    vi.stubEnv("TPNG_SECRETS_DIR", join(t.tmp, "secrets"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    t.restore();
  });

  it("stores a piped-in key in the installation's secrets and never prints it", async () => {
    const out: string[] = [];
    const { Readable } = await import("node:stream");
    expect(await keyCommand("resend", (l) => out.push(l), Readable.from(["re_secret-value\n"]))).toBe(0);
    expect(credentials.read(credentials.entry("resend"))).toBe("re_secret-value");
    expect(out.join("\n")).not.toContain("re_secret-value");
    expect(await keyCommand("../x", (l) => out.push(l), Readable.from(["x"]))).toBe(1);
    expect(await keyCommand("gmail", (l) => out.push(l), Readable.from([""]))).toBe(1);
    expect(credentials.exists(credentials.entry("gmail"))).toBe(false);
  });
});
