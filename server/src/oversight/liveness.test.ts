import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addHours, addMinutes, isoLocal, paths, writeJson } from "@avs/core";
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
  it("a fresh sign of life is left alone; a stale one restarts the service once an hour", () => {
    beat();
    expect(lastBeat()).toBeTruthy();
    expect(watchRound()).not.toContain("restart (ok)");
    writeJson(join(paths.state, "heartbeat.json"), { time: isoLocal(addMinutes(unitNow(), -45)) });
    expect(watchRound()).toContain("restart (ok)");
    expect(told[0]).toContain("no sign of life for 45 minutes; I restarted it");
    expect(watchRound()).not.toContain("restart (ok)");
    expect(restarts).toBe(1);
  });

  it("a service stopped on purpose is left alone", () => {
    livenessWorld.loaded = () => false;
    expect(watchRound()).not.toContain("restart (ok)");
    expect(restarts).toBe(0);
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
