import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths, serviceControl } from "@avs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restartRequested } from "./restart.js";
import { setUpCompany, type TestCompany } from "./testing/company.js";
import { noteVersion, update, updateBack, updateRound, updateStart, updateState, updateView, updateWorld } from "./update.js";

const saved = { ...updateWorld };
const savedStart = updateStart.run;
let t: TestCompany;
let dir: string;
let answers: boolean[];
const version = () => readFileSync(join(dir, "code", "version"), "utf8");
const night = new Date(2031, 0, 5, 3, 30);

beforeEach(() => {
  t = setUpCompany(true);
  dir = join(t.tmp, "installed");
  mkdirSync(join(dir, "code"), { recursive: true });
  writeFileSync(join(dir, "code", "version"), "one");
  answers = [];
  Object.assign(updateWorld, {
    code: () => join(dir, "code"), installed: () => true, version, newest: () => (version() === "two" ? "" : "two"),
    prepare: (v: string, next: string) => {
      mkdirSync(next);
      writeFileSync(join(next, "version"), v);
    },
    hqAnswers: async () => answers.shift() ?? true,
  });
});
afterEach(() => {
  Object.assign(updateWorld, saved);
  updateStart.run = savedStart;
  vi.restoreAllMocks();
  t.restore();
});

describe("updates", () => {
  it("the new version takes the place of the old one, the company restarts between blocks, and there is a way back", async () => {
    expect(await update()).toEqual([true, "tpng was updated."]);
    expect(version()).toBe("two");
    expect(restartRequested()).toBe(true);
    expect(existsSync(join(dir, "next"))).toBe(false);
    expect(await update()).toEqual([true, "tpng is up to date."]);
    expect((await updateBack())[0]).toBe(true);
    expect(version()).toBe("one");
    // what the founder took back does not come again by itself
    const run = vi.fn();
    updateStart.run = run;
    writeFileSync(join(dir, "update.json"), JSON.stringify({ ...updateState(), checked: undefined }));
    expect(updateRound(night)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it("a version that cannot be built or whose HQ does not answer leaves the old one running, told once", async () => {
    const told = t.told().length;
    const good = updateWorld.prepare;
    updateWorld.prepare = () => {
      throw new Error("no network");
    };
    expect((await update())[1]).toContain("no network");
    expect(version()).toBe("one");
    updateWorld.prepare = good;
    answers = [false, true];
    expect((await update())[1]).toContain("HQ did not answer");
    expect(version()).toBe("one");
    expect(t.told().length).toBe(told + 1);
    expect(updateView()).toMatchObject({ available: true, failed: true, running: false });
    expect(restartRequested()).toBe(false);
  });

  it("the watch updates once a night unless the founder switched it off, and restarts a company on old code", () => {
    const run = vi.fn();
    updateStart.run = run;
    vi.spyOn(serviceControl, "restart").mockReturnValue(true);
    expect(updateRound(new Date(2031, 0, 5, 14, 0))).toEqual([]);
    t.config({ auto_update: false });
    expect(updateRound(night)).toEqual([]);
    expect(updateView()).toMatchObject({ available: true, auto: false });
    t.config({ auto_update: true });
    writeFileSync(join(dir, "update.json"), "{}");
    expect(updateRound(night)).toEqual(["update started"]);
    noteVersion();
    writeFileSync(join(dir, "code", "version"), "two"); // another company on this Mac updated the shared code
    expect(updateRound(night)).toEqual(["restart for new code"]);
    expect(restartRequested()).toBe(true);
    expect(JSON.parse(readFileSync(join(paths.state, "code.json"), "utf8"))).toEqual({ version: "two" });
  });
});
