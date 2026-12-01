import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { credentials, isoLocal, paths, writeJson } from "@avs/core";
import { browserHandoffWorld, rules } from "@avs/runtimes";
import { EventEmitter } from "node:events";
import { setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { apply } from "../units/block.js";
import { readInbox } from "../units/messages.js";
import { settings, unitState } from "../units/settings.js";
import { config } from "../ceo/settings.js";
import { channelEffort } from "./channels.js";
import { answerFounderTask, openFounderTasks } from "./founder-tasks.js";
import { askForBrowserHelp, askForHelp, browserHandoff, handoffRound, handoffs, temano } from "./handoff.js";

// Human help at this Mac goes through the shell: it makes the Temano link, sends it to the founder and wakes the agent.

let t: TestCompany;
let calls: string[][];
let states: Record<string, string>;
const saved = { ...temano };
const savedBrowser = { ...browserHandoff };
const savedBrowserWorld = { ...browserHandoffWorld };

beforeEach(() => {
  t = setUpCompany(true);
  calls = [];
  states = {};
  temano.run = (args) => {
    calls.push(args);
    if (args[0] === "create") return { code: 0, out: JSON.stringify({ id: "r" + calls.length, url: "https://handover.example/#r" + calls.length }) };
    if (args[0] === "status") return { code: 0, out: states[args[1]] ?? "waiting" };
    return { code: 0, out: "{}" };
  };
});
afterEach(() => {
  Object.assign(temano, saved);
  Object.assign(browserHandoff, savedBrowser);
  Object.assign(browserHandoffWorld, savedBrowserWorld);
  t.restore();
});

describe("human help at this Mac", () => {
  it("waits for a real synthetic process to release its profile", async () => {
    const root = mkdtempSync(join(tmpdir(), "avs-visible-browser-"));
    const profile = join(root, "profile");
    mkdirSync(profile);
    let child: ChildProcess | undefined;
    browserHandoffWorld.profile = () => profile;
    browserHandoffWorld.headless = () => "synthetic";
    browserHandoffWorld.candidates = () => ["synthetic"];
    browserHandoffWorld.version = () => "1.2.3.4";
    browserHandoff.launch = () => {
      const program = "const fs=require('node:fs');const lock=process.argv[1];"
        + "fs.symlinkSync(require('node:os').hostname().split('.')[0]+'-'+process.pid,lock);"
        + "process.on('SIGTERM',()=>{fs.unlinkSync(lock);process.exit(0)});setInterval(()=>{},1000);";
      child = spawn(process.execPath, ["-e", program, join(profile, "SingletonLock")], { detached: true, stdio: "ignore" });
      return child;
    };
    try {
      expect(await browserHandoff.start()).toBe(child!.pid);
      expect(browserHandoff.busy()).toBe(true);
      const exited = new Promise<void>((resolve) => child!.once("exit", () => resolve()));
      child!.kill("SIGTERM");
      await exited;
      expect(browserHandoff.busy()).toBe(false);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      rmSync(root, { recursive: true, force: true });
    }
  }, 15_000);

  it("fails closed when browser lock state cannot be inspected at startup", async () => {
    const root = mkdtempSync(join(tmpdir(), "avs-browser-error-"));
    let calls = 0;
    browserHandoffWorld.profile = () => { if (++calls >= 4) throw new Error("unavailable"); return root; };
    browserHandoffWorld.headless = () => "synthetic";
    browserHandoffWorld.candidates = () => ["synthetic"];
    browserHandoffWorld.version = () => "1.2.3.4";
    const fake = new EventEmitter() as ChildProcess;
    Object.defineProperty(fake, "pid", { value: 4242 });
    fake.kill = vi.fn(() => { fake.emit("exit", 0, null); return true; });
    fake.unref = vi.fn();
    browserHandoff.launch = () => fake;
    vi.useFakeTimers();
    try {
      const result = browserHandoff.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toBeNull();
      expect(fake.kill).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("waits for the visible browser to release the shared profile before waking the unit", async () => {
    browserHandoff.start = async () => 4242;
    let busy = true;
    browserHandoff.busy = () => busy;
    expect(await askForBrowserHelp("sales", "Sales", "Complete the browser check")).toContain("close");
    expect(handoffs().r1.browser).toBe(true);
    expect(t.sent[0]).toContain("the shell closes the browser");
    expect(t.sent[0]).toContain("If the service restarts, close the browser yourself");
    const quits: [number, boolean][] = [];
    browserHandoff.alive = () => busy;
    browserHandoff.owns = () => true;
    browserHandoff.quit = (pid, hard) => { quits.push([pid, hard]); };
    expect(handoffRound(), "the founder is still at it").toEqual([]);
    expect(quits).toEqual([]);
    states.r1 = "done";
    expect(handoffRound()).toEqual([]);
    expect(readInbox("sales")).toEqual([]);
    expect(quits, "after the hand-back the shell ends the browser cleanly").toEqual([[4242, false]]);
    handoffRound();
    expect(quits, "once, then it waits").toHaveLength(1);
    writeJson(join(paths.state, "handoffs.json"), { r1: { ...handoffs().r1, closing: isoLocal(new Date(Date.now() - 60_000)) } });
    handoffRound();
    expect(quits.at(-1), "a browser that does not end is ended hard").toEqual([4242, true]);
    busy = false;
    expect(handoffRound()).toEqual(["r1"]);
    expect(readInbox("sales").at(-1)?.wake).toBe(true);
  });

  it("does not kill a recycled pid when another browser owns the profile", async () => {
    browserHandoff.start = async () => 4242;
    browserHandoff.busy = () => true;
    browserHandoff.alive = () => true;
    browserHandoff.owns = () => false;
    const quit = vi.fn();
    browserHandoff.quit = quit;
    await askForBrowserHelp("sales", "Sales", "Complete the browser check");
    states.r1 = "done";
    expect(handoffRound()).toEqual([]);
    expect(quit).not.toHaveBeenCalled();
    expect(handoffs().r1.status).toBe("waiting");
  });

  it("does not signal a matching but untracked pid after the service restarts", async () => {
    const root = mkdtempSync(join(tmpdir(), "avs-browser-untracked-"));
    browserHandoffWorld.profile = () => root;
    symlinkSync(`${hostname().split(".")[0]}-${process.pid}`, join(root, "SingletonLock"));
    browserHandoff.start = async () => process.pid;
    const quit = vi.fn();
    browserHandoff.quit = quit;
    try {
      await askForBrowserHelp("sales", "Sales", "Complete the browser check");
      states.r1 = "done";
      expect(handoffRound()).toEqual([]);
      expect(quit).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("when the agents use the founder's own Chrome no second browser opens, the founder gets the link to the Mac", async () => {
    let started = false;
    browserHandoff.start = async () => { started = true; return 4242; };
    credentials.get = (name) => (name === "chrome-extension" ? "tok" : null);
    expect(await askForBrowserHelp("sales", "Lena (Sales)", "Pass the check at the marketplace")).toContain("do nothing there");
    expect([started, handoffs().r1.browser]).toEqual([false, undefined]);
    expect(t.sent[0]).toContain('Tap "Zurück an Agent" in Temano when you are done.');
  });

  it("does not ask the founder to use a browser that could not be opened", async () => {
    browserHandoff.start = async () => null;
    expect(await askForBrowserHelp("finance", "Finance", "Complete the browser check")).toContain("not available");
    expect(t.sent).toEqual([]);
    expect(handoffs()).toEqual({});
  });

  it("does not open the shared browser for a unit without access", async () => {
    let started = false;
    browserHandoff.start = async () => { started = true; return 4242; };
    const [, bs] = settings();
    const a = unitAnswer({ status: "waiting", human_help: { reason: "Complete the browser check", browser: true } });
    const note: string[] = [];
    await apply(config(), bs.sales, "sales", unitState("sales"), a, note);
    expect(started).toBe(false);
    expect(a.status).toBe("continue");
    expect(note.join(" ")).toContain("does not have access");
  });

  it("only waits when a unit with browser access actually gets a handoff", async () => {
    mkdirSync(join(paths.state, "units"), { recursive: true });
    writeJson(join(paths.state, "units", "accesses.json"), { sales: { Browser: { kind: "browser", value: rules.signedIn } } });
    const [, bs] = settings();
    const note: string[] = [];
    const a = unitAnswer({ status: "waiting", human_help: { reason: "Complete the browser check", browser: true } });
    browserHandoff.start = async () => null;
    await apply(config(), bs.sales, "sales", unitState("sales"), a, note);
    expect(a.status).toBe("continue");
    expect(t.sent).toEqual([]);
    browserHandoff.start = async () => 4242;
    await apply(config(), bs.sales, "sales", unitState("sales"), a, note);
    expect(a.status).toBe("waiting");
    expect(t.sent).toHaveLength(1);
  });
  it("an answer asks for help: the founder gets the link, the unit waits and is woken when they hand back", async () => {
    const [, bs] = settings();
    const a = unitAnswer({ status: "continue", human_help: { reason: "Please sign in at Meta" } });
    const note: string[] = [];
    await apply(config(), bs.sales, "sales", unitState("sales"), a, note);
    expect(a.status, "the unit waits for the founder").toBe("waiting");
    expect(calls[0]).toEqual(["create", "--agent", "Lena (Sales)", "--grund", "Please sign in at Meta", "--ziel", "mac", "--timeout", "15m"]);
    expect(t.sent).toEqual(['For you: Lena (Sales) needs you at the Mac: Please sign in at Meta\nhttps://handover.example/#r1\n'
      + 'Tap "Zurück an Agent" in Temano when you are done.']);
    expect(note.at(-1)).toContain("do nothing there until you are woken");
    expect(askForHelp("sales", "Lena (Sales)", "again"), "one open request per agent").toContain("still open");
    expect(handoffRound(), "still waiting").toEqual([]);
    states.r1 = "done";
    expect(handoffRound()).toEqual(["r1"]);
    expect(calls.at(-1)).toEqual(["confirm", "r1"]);
    const woken = readInbox("sales").at(-1)!;
    expect([woken.wake, woken.text]).toEqual([true, "The founder finished the step on this Mac and handed back. Check yourself that it worked, "
      + "then continue. (Your request: Please sign in at Meta)"]);
    expect(handoffs().r1.status).toBe("done");
    expect(handoffRound(), "an ended request is not checked again").toEqual([]);
  });

  it("an expired request waits for the founder as a task without a deadline; the same step is not asked live again", () => {
    askForHelp("sales", "Lena (Sales)", "Hold the button on the marketplace check");
    const pings = t.sent.length;
    states.r1 = "expired";
    handoffRound();
    expect(readInbox("sales").at(-1)!.text).toContain('now waits for them under "For you"');
    const task = openFounderTasks("sales")[0];
    expect([task.title, task.steps[0]]).toEqual(["At the Mac: Hold the button on the marketplace check",
      "At this Mac: Hold the button on the marketplace check"]);
    expect(t.sent.length, "no second message to the founder").toBe(pings);
    expect(task.from_handoff).toBe("r1");
    expect(channelEffort().reduce((n, c) => n + c.needed, 0), "the same need counts once").toBe(1);
    expect(askForHelp("sales", "Lena (Sales)", "Hold the button on the marketplace check")).toContain("already waits for the founder");
    expect(calls.filter((c) => c[0] === "create")).toHaveLength(1);
    answerFounderTask(task.id, true, "", "zentrale");
    expect(readInbox("sales").at(-1)!.text).toContain("The founder did your task");
  });

  it("an unknown request wakes the agent without a success; no Temano means no request", () => {
    askForHelp("ceo", "CEO", "Confirm the passkey");
    states.r1 = "Anfrage nicht gefunden";
    handoffRound();
    expect(readInbox("ceo").at(-1)!.text).toContain("no longer known");
    temano.run = () => null;
    expect(askForHelp("ceo", "CEO", "x")).toContain("not available on this Mac");
    expect(askForHelp("ceo", "CEO", "  ")).toContain("reason is empty");
  });
});
