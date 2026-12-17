import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, clock, paths, strftime } from "@avs/core";
import { founderWords } from "../agents/ceo/settings.js";
import { capReached, forgetWeekTokens, tokenCapSettings, weekTokens } from "../agents/company/token-cap.js";
import { settings as unitSettingsOf } from "../agents/units/settings.js";
import { CEO, UNIT, first } from "../scheduler/rules.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { wire } from "../wiring.js";
import { retireRole } from "./edits.js";
import { forgetUsage, usageView } from "./usage.js";
import { settingsView } from "./views.js";

// The seven days' token use as HQ shows it and as the cap counts it, from invented block logs only: Codex reports a
// thread's totals so far, Claude Code each block's own use. HQ and the service are two processes.

let t: TestCompany;
const savedNow = clock.now;
const savedSay = founderWords.say;
const savedCache = tokenCapSettings.cacheSeconds;
const day = (n: number, from = new Date()) => strftime(addDays(from, -n), "%Y%m%d");

/** A finished Codex block: its events start the thread, its outcome holds the thread's totals so far. */
function codex(who: string, id: string, thread: string, total: number | null) {
  const dir = join(paths.logs, who, id);
  mkdirSync(dir, { recursive: true });
  const usage = { input_tokens: total ?? 0, cached_input_tokens: 0, output_tokens: 0 };
  writeFileSync(join(dir, "events.jsonl"), `{"type":"thread.started","thread_id":"${thread}"}\n`
    + (total === null ? "" : `{"type":"turn.completed","usage":${JSON.stringify(usage)}}\n`));
  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ block: id, usage: { ...usage, turns: 1, cumulative: true } }));
}

/** A finished Claude Code block: its own use only, also when it resumes a session. */
function claude(who: string, id: string, session: string, own: number) {
  const dir = join(paths.logs, who, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), `{"type":"system","subtype":"init","session_id":"${session}"}\n`
    + `{"type":"result","session_id":"${session}","usage":{"input_tokens":${own},"output_tokens":0}}\n`);
  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ block: id, usage: { input_tokens: own, cached_input_tokens: 0, output_tokens: 0, turns: 1 } }));
}

beforeEach(() => {
  t = setUpCompany(true);
  forgetUsage();
  forgetWeekTokens();
});
afterEach(() => {
  clock.now = savedNow;
  founderWords.say = savedSay;
  tokenCapSettings.cacheSeconds = savedCache;
  forgetWeekTokens();
  t.restore();
});

describe("the seven days' token use in HQ and for the cap", () => {
  it("keeps the blocks of a role the founder removed, so removing it does not lift the cap", () => {
    t.config({ token_cap_week: 30_000_000 });
    codex("ceo", `${day(3)}-090000`, "c", 12_000_000);
    codex("product", `${day(2)}-090000`, "p", 9_000_000);
    codex("marketing", `${day(1)}-090000`, "m", 9_000_000);
    expect(capReached()).toBe(true);
    expect(settingsView()).toMatchObject({ token_cap_week: 30, week_tokens: 30 });
    // the founder removes the role that used the most in HQ; five minutes later the service counts again
    expect(retireRole("marketing")).toBe(true);
    tokenCapSettings.cacheSeconds = 0;
    expect(weekTokens()).toBe(30_000_000);
    expect(capReached()).toBe(true);
    expect(first(CEO, {})[2]).toBe("ceo_tokens");
    expect(first(UNIT, "product", unitSettingsOf()[1].product, {})[2]).toBe("u_tokens");
    expect(t.told().some((x) => x.includes("works again"))).toBe(false);
    expect(settingsView().week_tokens).toBe(30);
    const u = usageView(7) as { tokens: number; people: { id: string; name: string }[] };
    expect(u.tokens).toBe(30_000_000);
    expect(u.people.find((p) => p.id === "marketing")?.name).toBe("Jonas");
  });

  it("HQ, a process of its own, shows a block the service has just finished", () => {
    t.config({ token_cap_week: 30_000_000 });
    codex("ceo", `${day(1)}-090000`, "c", 29_200_000);
    expect(settingsView().week_tokens).toBe(29.2); // the founder looks at the limit
    // a minute later the service finishes a block and forgets its own count; HQ's memory is another process's
    codex("product", `${day(0)}-000001`, "p", 1_100_000);
    expect(settingsView().week_tokens).toBe(30.3);
  });

  it("counts each block's own use across a runtime switch, a resumed thread and a new conversation", () => {
    codex("ceo", `${day(8)}-090000`, "a", 5_000_000); // before the seven days: only the thread's reading so far
    codex("ceo", `${day(5)}-090000`, "a", 7_000_000); // 2 million of its own
    claude("ceo", `${day(5)}-100000`, "s1", 1_500_000); // Codex cannot work, Claude Code takes over
    claude("ceo", `${day(5)}-110000`, "s1", 700_000); // the same session resumed: Claude reports only this block
    codex("ceo", `${day(4)}-090000`, "a", null); // back on Codex, interrupted without a reading
    codex("ceo", `${day(4)}-100000`, "a", 7_900_000); // the same thread again: 0.9 million since its last reading
    codex("ceo", `${day(3)}-090000`, "b", 600_000); // a new conversation counts from zero
    claude("ceo", `${day(3)}-100000`, "s2", 300_000);
    expect(weekTokens()).toBe(6_000_000);
    expect(settingsView().week_tokens).toBe(6);
    expect((usageView(7) as { tokens: number }).tokens).toBe(6_000_000);
  });

  it("drops the oldest day at midnight in HQ as well, without waiting for its count to expire", () => {
    const evening = new Date(2031, 0, 7, 23, 59, 59);
    clock.now = () => evening;
    codex("ceo", `${day(6, evening)}-090000`, "c", 1_000_000);
    expect(settingsView().week_tokens).toBe(1);
    clock.now = () => new Date(evening.getTime() + 1000);
    expect(settingsView().week_tokens).toBe(0);
  });

  it("tells a German founder in German that the cap stops the team, as it does when work goes on", () => {
    wire();
    t.config({ language: "Deutsch", token_cap_week: 1_000_000 });
    codex("ceo", `${day(0)}-000001`, "c", 1_000_000);
    expect(capReached()).toBe(true);
    expect(t.told().at(-1)).toMatch(/^Die Firma hat in den letzten sieben Tagen 1 Mio\. Tokens verbraucht, deine Grenze liegt bei 1 Mio\./);
    expect(t.sent.at(-1)).toMatch(/^Problem: Die Firma hat/);
    t.config({ token_cap_week: 2_000_000 });
    expect(capReached()).toBe(false);
    expect(t.told().at(-1)).toBe("Der Tokenverbrauch der Woche liegt wieder unter deiner Grenze; die Firma arbeitet wieder.");
  });
});
