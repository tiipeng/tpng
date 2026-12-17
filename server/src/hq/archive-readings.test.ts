import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clock, paths } from "@avs/core";
import { backupRun, backupWorld } from "@avs/backup";
import { state as ceoState } from "../agents/ceo/settings.js";
import { conversationsGoingOn, switchThread } from "../agents/company/fallback.js";
import { capReached, forgetWeekTokens, weekTokens } from "../agents/company/token-cap.js";
import { runBlock } from "../agents/units/block.js";
import { assign } from "../agents/units/orders.js";
import { saveUnit, settings, unitState } from "../agents/units/settings.js";
import { CEO, UNIT, first } from "../scheduler/rules.js";
import { setUpCompany, unitAnswer, type TestCompany } from "../testing/company.js";
import { retireRole } from "./edits.js";
import { blockUsage, forgetUsage } from "./usage.js";
import { settingsView } from "./views.js";

// The nightly backup packs old block logs away while a Codex conversation may still go on. Real blocks of the fake Codex
// write the logs and the state; the backup's own run packs them; HQ, a fresh process and the scheduler count afterwards.

let t: TestCompany;
const savedNow = clock.now;
const saved = { ...backupRun };
const savedWorld = { ...backupWorld };
const at = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h, 0, 0);
const id = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-090000`;

/** One block of a role at a time, its conversation's total so far as Codex reports it; a fresh conversation gets `thread`. */
async function block(name: string, when: Date, total: number, thread?: string, kind = "wake_up"): Promise<void> {
  clock.now = () => when;
  t.plan({ thread, answer: unitAnswer(), usage: { input_tokens: total, output_tokens: 0 } });
  await runBlock(name, kind, kind === "order" ? "New order" : "Wake-up call.");
}
/** The nightly backup at that time, with only its log packing doing anything. */
async function nightly(when: Date): Promise<string[]> {
  clock.now = () => when;
  const before = new Set(archives());
  expect(await backupRun.main()).toBe(0);
  return archives().filter((a) => !before.has(a));
}
const archives = (): string[] => (existsSync(join(paths.logs, "archive")) ? readdirSync(join(paths.logs, "archive")).sort() : []);
const left = (name: string): string[] => readdirSync(join(paths.logs, name)).sort();
const packed = (): string[] => archives().flatMap((a) =>
  spawnSync("tar", ["-tzf", join(paths.logs, "archive", a)], { encoding: "utf8" }).stdout.split("\n").filter((l) => /^[a-z]+\/\d{8}-\d{6}\/?$/.test(l)))
  .map((l) => l.replace(/\/$/, "")).sort();
const sums = (): Record<string, string> => Object.fromEntries(archives().map((a) =>
  [a, createHash("sha256").update(readFileSync(join(paths.logs, "archive", a))).digest("hex")]));

/** What a fresh process and one that counted before make of the seven days, and whether HQ and the scheduler hold. */
function week(now: Date): { cold: number; warm: number; hq: number; reached: boolean; unit: string | null; ceo: string | null } {
  clock.now = () => now;
  forgetUsage();
  forgetWeekTokens();
  const cold = weekTokens();
  forgetWeekTokens();
  return { cold, warm: weekTokens(), hq: settingsView().week_tokens as number, reached: capReached(),
    unit: first(UNIT, "sales", settings()[1].sales, unitState("sales"))[2], ceo: first(CEO, ceoState())[2] };
}

beforeEach(() => {
  t = setUpCompany(true);
  // the fake Codex names a fresh conversation as the step says, as the real one gives each its own id
  const fake = join(t.tmp, "bin", "codex");
  writeFileSync(fake, readFileSync(fake, "utf8").replace(': "thread-1";', ': (step.thread || "thread-1");'));
  t.units.marketing.conversation_tokens = 0; // this role never starts a fresh conversation by itself
  t.config({ units: t.units, token_cap_week: 30_000_000 });
  // as the service's backup command wires it; nothing leaves the machine
  backupWorld.conversations = conversationsGoingOn;
  backupWorld.notify = (text) => {
    throw new Error(text);
  };
  Object.assign(backupRun, { backUpData: () => 0, backUpRepo: () => undefined, backUpState: () => [] });
  forgetUsage();
  forgetWeekTokens();
});
afterEach(() => {
  clock.now = savedNow;
  Object.assign(backupRun, saved);
  Object.assign(backupWorld, savedWorld);
  forgetUsage();
  forgetWeekTokens();
  t.restore();
});

describe("a Codex conversation through the nightly packing", () => {
  it("rests while its only reading is packed, goes on, and is packed twice more without losing or repeating anything", async () => {
    await block("marketing", at(2031, 10, 2), 5_000_000, "M");
    await block("marketing", at(2031, 10, 20), 14_000_000); // its last reading; then it rests, no block at all
    expect(conversationsGoingOn().marketing).toEqual(["M"]); // from the role's state: it would resume M
    expect(await nightly(at(2031, 12, 1, 3))).toEqual(["2031-10.tar.gz"]);
    expect(left("marketing")).toEqual(["20311020-090000"]);
    expect(packed()).toEqual(["marketing/20311002-090000"]);
    await block("marketing", at(2031, 12, 5), 14_400_000); // a message wakes it: 0.4 of its own
    await block("sales", at(2031, 12, 6), 20_000_000, "S"); // other work: 20, a conversation that ends at once
    expect(unitState("marketing")).toMatchObject({ thread: "M", tokens_total: 14_400_000 });
    expect(blockUsage("marketing", id(at(2031, 12, 5)))).toMatchObject({ input: 400_000 });
    expect(week(at(2031, 12, 7, 12))).toEqual({ cold: 20_400_000, warm: 20_400_000, hq: 20.4, reached: false, unit: "u_without_order", ceo: "ceo_wake_up" });

    // the second packing: nothing new to pack, the archive stays as it is
    const first = sums();
    expect(await nightly(at(2032, 1, 1, 3))).toEqual([]);
    expect(sums()).toEqual(first);
    expect(left("marketing")).toEqual(["20311020-090000", "20311205-090000"]);
    await block("marketing", at(2032, 1, 5), 14_900_000);
    expect(week(at(2032, 1, 6, 12))).toMatchObject({ cold: 500_000, warm: 500_000, reached: false });

    // the third: December's reading takes over, October's goes into the archive after all, the earlier file untouched
    expect(await nightly(at(2032, 2, 1, 3))).toEqual(["2031-10-2.tar.gz", "2031-12.tar.gz"]);
    expect(sums()).toMatchObject(first);
    expect(left("marketing")).toEqual(["20311205-090000", "20320105-090000"]);
    expect(left("sales")).toEqual([]);
    expect(packed()).toEqual(["marketing/20311002-090000", "marketing/20311020-090000", "sales/20311206-090000"]);
    expect(blockUsage("marketing", id(at(2032, 1, 5)))).toMatchObject({ input: 500_000 });
  });

  it("of two conversations of one role, keeps the reading of the one it can go back to and packs the ended one", async () => {
    await block("marketing", at(2031, 10, 2), 3_000_000, "A");
    assign("marketing", "A new order.\n\nDone when: done.");
    await block("marketing", at(2031, 10, 10), 2_000_000, "B", "order"); // a new order starts a fresh conversation
    // Codex cannot work for a while: Claude Code takes over and keeps its own session, Codex' B waits
    const st = unitState("marketing");
    switchThread(st, "codex", "claude");
    st.thread = "C";
    saveUnit("marketing", st);
    expect(conversationsGoingOn().marketing).toEqual(["C", "B"]);
    expect(await nightly(at(2031, 12, 1, 3))).toEqual(["2031-10.tar.gz"]);
    expect(left("marketing")).toEqual(["20311010-090000"]);
    await block("marketing", at(2031, 12, 5), 2_300_000); // Codex again: back to B
    expect(unitState("marketing")).toMatchObject({ thread: "B", threads: { codex: "B", claude: "C" }, runtime_used: "codex" });
    expect(conversationsGoingOn().marketing).toEqual(["B", "C"]);
    expect(week(at(2031, 12, 7, 12))).toMatchObject({ cold: 300_000, warm: 300_000, hq: 0.3 });
  });

  it("a role the founder removed keeps its reading only while a block of its conversation still counts", async () => {
    await block("marketing", at(2031, 10, 20), 14_000_000, "M");
    await block("marketing", at(2031, 12, 28), 14_400_000);
    retireRole("marketing");
    expect(conversationsGoingOn()).not.toHaveProperty("marketing");
    expect(await nightly(at(2031, 12, 31, 3))).toEqual([]);
    expect(week(at(2031, 12, 31, 12))).toMatchObject({ cold: 400_000, warm: 400_000 });
    expect(await nightly(at(2032, 2, 1, 3))).toEqual(["2031-10.tar.gz", "2031-12.tar.gz"]);
    expect(left("marketing")).toEqual([]);
  });

  it("an ended conversation keeps its reading until its last block is old, the new one keeps one", async () => {
    await block("marketing", at(2031, 10, 20), 14_000_000, "M");
    await block("marketing", at(2031, 12, 28), 14_400_000);
    assign("marketing", "A new order.\n\nDone when: done.");
    await block("marketing", at(2031, 12, 29), 1_000_000, "N", "order"); // M ends with the new order
    expect(conversationsGoingOn().marketing).toEqual(["N"]);
    expect(await nightly(at(2031, 12, 31, 3))).toEqual([]);
    expect(week(at(2031, 12, 31, 12))).toMatchObject({ cold: 1_400_000, warm: 1_400_000, reached: false });
    expect(blockUsage("marketing", id(at(2031, 12, 28)))).toMatchObject({ input: 400_000 });
    expect(await nightly(at(2032, 2, 1, 3))).toEqual(["2031-10.tar.gz", "2031-12.tar.gz"]);
    expect(left("marketing")).toEqual(["20311229-090000"]);
    expect(await nightly(at(2032, 3, 2, 3))).toEqual([]);
    expect(left("marketing")).toEqual(["20311229-090000"]);
  });
});
