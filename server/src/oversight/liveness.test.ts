import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHours, addMinutes, clock, isoLocal, paths, serviceControl, writeJson } from "@avs/core";
import { messenger } from "../agents/ceo/settings.js";
import { readInbox } from "../agents/units/messages.js";
import { unitNow } from "../agents/units/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { beat, lastBeat, livenessWorld, watchRound } from "./liveness.js";

// The sign-of-life watch: no AI, only facts from files.

let t: TestCompany;
let told: string[];
let restarts: number;
const savedWorld = { ...livenessWorld };
beforeEach(() => {
  t = setUpCompany(true);
  told = [];
  restarts = 0;
  messenger.notify = (text) => {
    told.push(text);
  };
  livenessWorld.loaded = () => true;
  livenessWorld.restart = () => {
    restarts++;
    return true;
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(livenessWorld, savedWorld);
  t.restore();
});

/** A block of an agent that ended hours ago, with or without an answer. */
function block(who: string, hoursAgo: number, reply: boolean): void {
  const dir = join(paths.logs, who, `b-${who}-${hoursAgo}-${reply}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ reply }));
  const time = addHours(unitNow(), -hoursAgo);
  utimesSync(join(dir, "outcome.json"), time, time);
  utimesSync(dir, time, time);
}

describe("the sign-of-life watch", () => {
  it("a stale sign of life prompts at most one restart request per hour", () => {
    beat();
    expect(lastBeat()).toBeTruthy();
    expect(watchRound()).not.toContain("restart (requested)");
    writeJson(join(paths.state, "heartbeat.json"), { time: isoLocal(addMinutes(unitNow(), -45)) });
    expect(watchRound()).toContain("restart (requested)");
    expect(told[0]).toContain("no sign of life for 45 minutes. I requested a restart.");
    expect(watchRound()).not.toContain("restart (requested)");
    expect(restarts).toBe(1);
  });

  it("a service stopped on purpose is left alone", () => {
    livenessWorld.loaded = () => false;
    expect(watchRound()).not.toContain("restart (requested)");
    expect(restarts).toBe(0);
  });

  it("allows a supervised process time for its first heartbeat, even after a previous hang", () => {
    const time = unitNow();
    time.setMilliseconds(0);
    vi.spyOn(clock, "now").mockReturnValue(time);
    const status = { loaded: true, running: true, lastExit: 1, started: isoLocal(addMinutes(time, -15)) };
    vi.spyOn(serviceControl, "status").mockReturnValue(status);
    livenessWorld.loaded = savedWorld.loaded;
    watchRound();
    writeJson(join(paths.state, "heartbeat.json"), { time: isoLocal(addMinutes(time, -90)) });
    status.started = isoLocal(addMinutes(time, -30));
    watchRound();
    expect(restarts).toBe(0);
    status.started = isoLocal(addMinutes(time, -31));
    expect(watchRound()).toContain("restart (requested)");
    expect(restarts).toBe(1);
  });

  it("reports a failed request without claiming the service restarted", () => {
    livenessWorld.restart = () => false;
    expect(watchRound()).toContain("restart (failed)");
    expect(told[0]).toContain("I could not request a restart.");
  });

  it("when every recent block fails, the founder hears it once", () => {
    beat();
    block("ceo", 1, false);
    block("sales", 2, false);
    block("product", 3, false);
    expect(watchRound()).toContain("blocks failing");
    expect(told.at(-1)).toContain("The last 3 blocks in the company ended without an answer");
    expect(watchRound()).not.toContain("blocks failing");
  });

  it("one good block among them is no alarm", () => {
    beat();
    block("ceo", 1, true);
    block("sales", 2, false);
    block("product", 3, false);
    expect(watchRound()).not.toContain("blocks failing");
  });

  it("a company quiet for a day wakes the CEO once, not when paused", () => {
    beat();
    block("sales", 30, true);
    writeFileSync(join(paths.state, "PAUSE"), "founder\n");
    expect(watchRound()).not.toContain("quiet company");
    rmSync(join(paths.state, "PAUSE"));
    expect(watchRound()).toContain("quiet company");
    expect(readInbox("ceo").at(-1)).toMatchObject({ wake: true });
    expect(readInbox("ceo").at(-1)?.text).toContain("The whole company has been quiet for 24 hours");
    expect(watchRound()).not.toContain("quiet company");
  });

  it("a recent block keeps the company awake in the watch's eyes", () => {
    beat();
    block("sales", 2, true);
    expect(watchRound()).not.toContain("quiet company");
  });
});
