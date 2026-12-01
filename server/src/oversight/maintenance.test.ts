import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { paths } from "@avs/core";
import { messenger } from "../agents/ceo/settings.js";
import { readInbox } from "../agents/units/messages.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { guardProtected, maintenance, maintenanceMain, maintenanceSettings, openWishes, prompt, PROTECTED, reasonToRun, runRound, serverCmd } from "./maintenance.js";

// The maintenance round in Codex without a real Codex.

const FAKE_SERVER = `
const fs = require("fs"), readline = require("readline");
const log = process.argv[2];
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  fs.appendFileSync(log, line + "\\n");
  if (!("id" in m)) return;
  if (m.method === "thread/resume" && m.params.threadId !== "t1") {
    const reason = m.params.threadId === "held" ? "already has an active writer" : "no rollout found";
    console.log(JSON.stringify({ id: m.id, error: { code: -32600, message: reason } }));
    return;
  }
  const res = ["thread/start", "thread/resume"].includes(m.method) ? { thread: { id: "t1" } } : {};
  console.log(JSON.stringify({ id: m.id, result: res }));
  if (m.method === "turn/start") {
    const text = JSON.stringify({ repaired: [], for_founder: [], report: "All good." });
    console.log(JSON.stringify({ method: "item/completed", params: { item: { type: "agentMessage", text } } }));
    console.log(JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed", items: [] } } }));
  }
});
`;

let t: TestCompany;
let restarts: number[];
const saved = { ...maintenance };
const savedSettings = { ...maintenanceSettings };
beforeEach(() => {
  t = setUpCompany();
  mkdirSync(join(t.tmp, "units"), { recursive: true });
  writeFileSync(join(t.tmp, "ceo_state.json"), "{}"); // no block running
  maintenance.openWishes = () => [];
  maintenance.guard = () => [];
  restarts = [];
  maintenance.restart = () => {
    restarts.push(1);
    return " Service restarted.";
  };
  const heads = ["a", "b"];
  maintenance.head = () => heads.shift() ?? "b";
  messenger.notify = (text) => {
    t.sent.push(text);
  };
});
afterEach(() => {
  Object.assign(maintenance, saved);
  Object.assign(maintenanceSettings, savedSettings);
  t.restore();
});

/** Runs a round whose answer is given; changed says whether the shell's code changed. */
async function reply(answer: Record<string, unknown>, changed = false): Promise<void> {
  maintenance.runRound = async (out) => {
    writeFileSync(out, JSON.stringify(answer));
    return 0;
  };
  maintenance.codeChanged = () => changed;
  await maintenanceMain();
}

async function runFake(): Promise<[number | string, string[]]> {
  const log = join(t.tmp, "server.jsonl");
  const fake = join(t.tmp, "server.cjs");
  writeFileSync(fake, FAKE_SERVER);
  maintenance.serverCmd = () => [process.execPath, fake, log];
  const events = createWriteStream(join(t.tmp, "events.jsonl"));
  const code = await runRound(join(t.tmp, "answer.json"), events, "Maintenance round", undefined, 30);
  events.end();
  const turns = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "turn/start")
    .map((m) => m.params.input[0].text as string);
  return [code, turns];
}
const methods = () => readFileSync(join(t.tmp, "server.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).method as string);

describe("maintenance round", () => {
  it("a quiet round tells nobody and restarts nothing", async () => {
    await reply({ repaired: [], for_founder: [], report: "Nothing broken." });
    expect([t.sent, restarts]).toEqual([[], []]);
    expect(t.logs.at(-1)).toContain("Nothing broken.");
  });

  it("a repair of the shell restarts when free and tells the founder", async () => {
    await reply({ repaired: ["idle brake counts mails"], for_founder: [], report: "x" }, true);
    expect(restarts).toEqual([1]);
    expect(t.told()[0]).toContain("Repaired: idle brake counts mails. Service restarted.");
    expect(t.sent, "a repair alone is only an update").toEqual([]);
  });

  it("the restart waits for a running block", async () => {
    mkdirSync(join(paths.state, "units"), { recursive: true });
    writeFileSync(join(paths.state, "units", "sales.json"), JSON.stringify({ block: { id: "x" } }));
    maintenanceSettings.waitMinutes = 0;
    await reply({ repaired: ["y"], for_founder: ["renew token"], report: "x" }, true);
    expect(restarts).toEqual([]);
    expect(t.sent[0]).toContain("Restart pending");
    expect(t.sent[0]).toContain("For you: renew token");
  });

  it("a paused company pauses the maintenance round too", async () => {
    writeFileSync(join(paths.state, "PAUSE"), "founder\n");
    let ran = false;
    maintenance.runRound = async () => {
      ran = true;
      return 0;
    };
    await maintenanceMain();
    expect([ran, t.sent]).toEqual([false, []]);
    expect(t.logs.at(-1)).toContain("company is paused");
  });

  it("no answer is reported", async () => {
    maintenance.runRound = async () => 1;
    maintenance.codeChanged = () => false;
    await maintenanceMain();
    expect(t.sent[0]).toContain("without an answer");
  });

  it("the real command keeps secrets closed and the shell hands off", () => {
    const text = serverCmd().join(" ");
    expect(text).toContain("app-server"); // not exec: the founder sees the round in the Codex app
    expect(text).toContain(`"${join(homedir(), ".ssh")}"="deny"`);
    expect(text).toContain('approval_policy="never"');
    expect(text).toContain("features.goals=false");
    expect(text).toContain("permissions.maintenance.network.enabled=true"); // check delivery live
    expect(text).toContain('model_reasoning_effort="high"');
    expect(prompt()).toContain("You do not restart the service");
    expect(prompt()).toContain("never with -A");
    expect(prompt()).toContain("npm run check");
  });

  it("the round runs as a named app session with a schema", async () => {
    // the Codex app does not show sessions from codex exec; the founder wants to see the round there
    const [code] = await runFake();
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(join(t.tmp, "answer.json"), "utf8")).report).toBe("All good.");
    const calls = Object.fromEntries(readFileSync(join(t.tmp, "server.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
      .map((m) => [m.method, m.params]));
    expect(calls["thread/name/set"]).toEqual({ threadId: "t1", name: "Maintenance round" });
    expect(JSON.stringify(calls["turn/start"].outputSchema)).toContain("repaired");
    expect(calls["turn/start"].input[0].text).toContain("maintenance round of the AI Venture Studio");
  });

  it("later rounds continue the same session", async () => {
    // a new Codex session every round annoyed the founder
    await runFake();
    expect(JSON.parse(readFileSync(join(paths.state, "maintenance.json"), "utf8"))).toEqual({ thread: "t1" });
    rmSync(join(t.tmp, "server.jsonl"));
    const [code, turns] = await runFake();
    expect(code).toBe(0);
    expect(methods()).toContain("thread/resume");
    expect(methods()).not.toContain("thread/start");
    expect(methods()).not.toContain("thread/name/set");
    expect(turns[0]).toContain("New round");
  });

  it("a lost session starts a new one", async () => {
    writeFileSync(join(paths.state, "maintenance.json"), JSON.stringify({ thread: "gone" }));
    const [code] = await runFake();
    expect(code).toBe(0);
    expect(methods().slice(2, 4)).toEqual(["thread/resume", "thread/start"]);
    expect(JSON.parse(readFileSync(join(paths.state, "maintenance.json"), "utf8"))).toEqual({ thread: "t1" });
  });

  it("a session held open in the app waits and never opens a second one", async () => {
    writeFileSync(join(paths.state, "maintenance.json"), JSON.stringify({ thread: "held", other: "old" }));
    maintenanceSettings.busyMinutes = 0.0005;
    maintenanceSettings.busyPause = 0.01;
    const [code, turns] = await runFake();
    expect([code, turns]).toEqual(["busy", []]);
    expect(methods().filter((m) => m === "thread/resume").length).toBeGreaterThanOrEqual(2);
    expect(methods()).not.toContain("thread/start");
  });

  it("a round skipped while Codex holds the session tells nobody", async () => {
    maintenance.runRound = async () => "busy";
    maintenance.codeChanged = () => false;
    await maintenanceMain();
    expect(t.sent).toEqual([]);
    expect(t.logs.at(-1)).toContain("skipped");
  });

  it("an open request gets followed up in the same session until it is done", async () => {
    // a round once saw an open request, did nothing and let the company keep waiting
    const states = [["Pilot mail path"], ["Pilot mail path"], []];
    maintenance.openWishes = () => states.shift() ?? [];
    const [code, turns] = await runFake();
    expect(code).toBe(0);
    expect(turns.length).toBe(3);
    expect(turns[1]).toContain("Still open");
    expect(turns[1]).toContain("Pilot mail path");
    expect(turns[1]).toContain("not a checklist item");
  });

  it("follow-ups are capped", async () => {
    maintenance.openWishes = () => ["Cache"];
    const [code, turns] = await runFake();
    expect([code, turns.length]).toEqual([0, 1 + maintenanceSettings.followUps]);
  });

  it("changes to protected files are taken back and the founder hears of it", async () => {
    maintenance.guard = () => ["packages/runtimes/src/oversight.ts"];
    await reply({ repaired: [], for_founder: [], report: "x" });
    expect(t.sent[0]).toContain("changed protected files; I took it back: packages/runtimes/src/oversight.ts");
  });

  it("the guard restores a protected file from before the round", () => {
    const repo = join(t.tmp, "code");
    mkdirSync(join(repo, "packages", "runtimes", "src"), { recursive: true });
    const git = (...a: string[]) => spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
    git("init", "-q");
    writeFileSync(join(repo, PROTECTED[0]), "strict\n");
    writeFileSync(join(repo, "README.md"), "a\n");
    git("add", "-A");
    git("commit", "-qm", "start");
    const before = git("rev-parse", "HEAD").stdout.trim();
    writeFileSync(join(repo, PROTECTED[0]), "weak\n");
    writeFileSync(join(repo, "README.md"), "b\n");
    git("commit", "-qam", "maintenance");
    const saved = paths.code;
    Object.assign(paths, { code: repo });
    try {
      expect(guardProtected(before)).toEqual([PROTECTED[0]]);
    } finally {
      Object.assign(paths, { code: saved });
    }
    expect(readFileSync(join(repo, PROTECTED[0]), "utf8")).toBe("strict\n");
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("b\n"); // other repairs stay
    expect(git("status", "--porcelain").stdout).toBe("");
  });

  it("the guard keeps another's commit to a protected file that landed during the round", () => {
    const repo = join(t.tmp, "code");
    mkdirSync(join(repo, "packages", "runtimes", "src"), { recursive: true });
    const git = (...a: string[]) => spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
    git("init", "-q");
    writeFileSync(join(repo, PROTECTED[0]), "strict\n");
    git("add", "-A");
    git("commit", "-qm", "start");
    const before = git("rev-parse", "HEAD").stdout.trim();
    writeFileSync(join(repo, PROTECTED[0]), "stricter\n");
    git("commit", "-qam", "Development tightens the rule\n\nCo-Authored-By: Someone <x@example.org>");
    const saved = paths.code;
    Object.assign(paths, { code: repo });
    try {
      expect(guardProtected(before), "nothing of the round to restore").toEqual([]);
      expect(readFileSync(join(repo, PROTECTED[0]), "utf8")).toBe("stricter\n");
      writeFileSync(join(repo, PROTECTED[0]), "weak\n");
      git("commit", "-qam", "A repair\n\nCo-Authored-By: Codex maintenance round");
      expect(guardProtected(before)).toEqual([PROTECTED[0]]);
    } finally {
      Object.assign(paths, { code: saved });
    }
    expect(readFileSync(join(repo, PROTECTED[0]), "utf8"), "back to the other's version, not to before the round").toBe("stricter\n");
    expect(git("status", "--porcelain").stdout).toBe("");
  });

  it("open requests are read from the request list", () => {
    const f = join(t.tmp, "REQUESTS.md");
    writeFileSync(f, "# Requests to development\n\n## Build mail path (first)\n- Who: Development\n- Status: open (12:40: note)\n\n"
      + "## Older request (second)\n- Who: Development\n- Status: open\n\n## Check cache\n- Who: Development\n- Status: done (maintenance round): x\n\n"
      + "## Inventory\n- Who: Robin\n- Status: open\n");
    maintenance.wishesPath = () => f;
    expect(openWishes()).toEqual(["Build mail path (first)", "Older request (second)"]);
  });

  it("an answered request wakes the CEO, who wrote it; one still open does not", async () => {
    const f = join(t.tmp, "REQUESTS.md");
    const list = (first: string) => "# Requests to development\n\n## Bind the project keys (first)\n- Who: Development\n"
      + `- Status: ${first}\n\n## Cache\n- Who: Development\n- Status: open\n`;
    writeFileSync(f, list("open"));
    maintenance.wishesPath = () => f;
    maintenance.openWishes = openWishes;
    maintenance.runRound = async (out) => {
      writeFileSync(f, list("waiting for Robin: store two keys"));
      writeFileSync(out, JSON.stringify({ repaired: [], for_founder: [], report: "x" }));
      return 0;
    };
    maintenance.codeChanged = () => false;
    await maintenanceMain();
    const inbox = readInbox("ceo");
    expect(inbox.length).toBe(1);
    expect(inbox[0]).toMatchObject({ source: "shell", wake: true });
    expect(inbox[0].text).toContain('"Bind the project keys (first)": waiting for Robin: store two keys');
  });

  it("requests left open show in the log", async () => {
    maintenance.openWishes = () => ["Mail path"];
    await reply({ repaired: [], for_founder: [], report: "Part done." });
    expect(t.logs.at(-1)).toContain("Still open: Mail path.");
    expect(t.sent).toEqual([]);
  });
});


describe("when a round runs", () => {
  it("only after problems in the log, with open requests, the first time or after a day", async () => {
    const at = (h: number) => `2031-01-01T${String(h).padStart(2, "0")}:00:00+00:00`;
    expect(reasonToRun(null)).toBe("first round");
    expect(reasonToRun(at(1), new Date(at(1).replace("01-01", "01-03")))).toBe("a day since the last round");
    writeFileSync(join(paths.logs, "service.log"), `${at(2)} Unit sales, Block 1 finished\n`);
    expect(reasonToRun(at(1), new Date(at(4)))).toBeNull();
    writeFileSync(join(paths.logs, "service.log"), `${at(0)} Unit sales, Block 0 aborted\n${at(2)} Unit sales, Block 1 failed: no answer\n`);
    expect(reasonToRun(at(1), new Date(at(4)))).toBe("1 problem line(s) in the log");
    writeFileSync(join(paths.logs, "service.log"), `${at(2)} Telegram not reachable: TypeError fetch failed (for 12 min)\n`);
    expect(reasonToRun(at(1), new Date(at(4))), "a network outage is nothing to repair").toBeNull();
    // problems wait for the three-hour rhythm, a new request to development does not
    expect(reasonToRun(at(1), new Date(at(2)))).toBeNull();
    const openWishes = maintenance.openWishes;
    maintenance.openWishes = () => ["Mail path"];
    expect(reasonToRun(at(1), new Date(at(2)))).toBe("a new request to development");
    expect(reasonToRun(at(1), new Date(at(2)), ["Mail path"])).toBeNull();
    expect(reasonToRun(at(1), new Date(at(4)), ["Mail path"])).toBe("open requests to development");
    maintenance.openWishes = openWishes;
    let rounds = 0;
    maintenance.runRound = async () => {
      rounds++;
      return 1;
    };
    await maintenanceMain(); // the first round
    writeFileSync(join(paths.logs, "service.log"), "");
    await maintenanceMain(); // nothing since: no round
    expect(rounds).toBe(1);
  });
});
