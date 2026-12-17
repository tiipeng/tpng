import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clock, paths } from "@avs/core";
import { postizApi } from "@avs/social";
import { answer, setUpCompany, type TestCompany } from "../../testing/company.js";
import { runCeoBlock } from "../ceo/block.js";
import { offerPost, openPostsText, postDecision, posts, releaseScheduled } from "./posts.js";

// A scheduled post whose entry names no day and time that exist, after damage or an edit by hand: it is never sent on a
// guess, holds up no other post, stays in the file and in the CEO's list, and goes out once somebody decides it again.

let t: TestCompany;
let out: string[];
const saved = { api: { ...postizApi }, now: clock.now };
const now = (iso: string) => { clock.now = () => new Date(iso); };
const post = (text: string, at: unknown) => ({ platform: "threads", text, source: "marketing", status: "scheduled", time: "2031-03-01T08:00:00+07:00", at });
const onFile = (...ats: unknown[]) => writeFileSync(join(paths.state, "units/posts.json"), JSON.stringify(Object.fromEntries(ats.map((at, i) => [i + 1, post(`Text ${i + 1}`, at)]))));

beforeEach(() => {
  t = setUpCompany(true);
  mkdirSync(join(t.tmp, "state/units"), { recursive: true });
  paths.state = join(t.tmp, "state");
  out = [];
  postizApi.call = async (_, path, body) => {
    if (path === "/integrations") return [{ id: "th1", identifier: "threads", profile: "examplestudio", disabled: false }];
    out.push((body as { posts: { value: { content: string }[] }[] }).posts[0].value[0].content);
    return [{ postId: `p${out.length}` }];
  };
  now("2031-03-03T12:00:00+07:00");
});
afterEach(() => {
  vi.unstubAllEnvs();
  clock.now = saved.now;
  Object.assign(postizApi, saved.api);
  t.restore();
});

it.each([undefined, null, "", 5, "soon", "zu spaet 3", "09:00", "2031-03-03", "2031-02-31T09:00", "2031-02-31T09:00+07:00", "2031-00-10T09:00", "2031-03-02T25:00",
  "\t ", "2031-03-03T09:00:60", "2031-03-03 09:00:99.1", "2031-03-03T09:00+00:60", "2031-03-03T09:00-2400",
  "2031-03-03T09:00+14:01", "2031-03-03T09:00-1201", "2031-03-03T09:00+23:59", "2031-03-03T09:00-13:00",
  "2031-03-02T09:75", "2031-03-03T09:00+99:00", "09-03-2031T09:00+07:00", "2031-03-03T09:00+07:00 or later"])("%j waits, and the others go out once", async (at) => {
  onFile(at, "2031-03-03T09:00+07:00", at, "2031-03-03T10:00+07:00");
  const [first, , third] = Object.values(posts());
  expect([await releaseScheduled(), await releaseScheduled(), out]).toEqual([["2", "4"], [], ["Text 2", "Text 4"]]);
  expect([posts()["1"], posts()["3"]], "nothing about it is changed or lost").toEqual([first, third]);
  now("2040-01-01T00:00:00+07:00");
  expect(await releaseScheduled(), "however long it waits").toEqual([]);
  expect(openPostsText({ founder: "Mara" }).slice(1)).toEqual(["1", "3"].map((nr) => `- No. ${nr} (threads) has no readable time and waits until you decide it again: Text ${nr}`));
});

it("an array or object in place of a time cannot trigger a handoff or break the CEO's overview", async () => {
  const due = "2031-03-03T09:00+07:00";
  onFile([due], { toString: null }, due);
  const report = openPostsText({ founder: "Mara" });
  expect(report.filter((line) => line.includes("has no readable time"))).toHaveLength(2);
  expect([await releaseScheduled(), await releaseScheduled(), out]).toEqual([["3"], [], ["Text 3"]]);
  expect(openPostsText({ founder: "Mara" })).toEqual(report.slice(0, 3));
});

it("a local clock reading in the spring gap waits only where the clock skipped it", async () => {
  onFile("2031-03-30 02:30");
  const skipped = new Date(2031, 2, 30, 2, 30).getHours() !== 2;
  expect(openPostsText({ founder: "Mara" })[1].includes("has no readable time")).toBe(skipped);
  now("2031-04-01T00:00Z");
  expect(await releaseScheduled()).toEqual(skipped ? [] : ["1"]);
});

it.each([" 2031-03-03 02:00Z\n", "2031-03-03t09:00+0700", "2031-03-03T09:00+07:00", "2031-03-03T09:00:30+07:00",
  "2031-03-03T16:00+14:00", "2031-03-02T14:00-1200",
  "2031-03-03T09:00:30.250+0700", "2031-03-03 02:00Z", "2031-03-03T03:00+01:00"])("%s is a time as before", async (at) => {
  onFile(at);
  now("2031-03-03T08:59:00+07:00");
  expect(await releaseScheduled()).toEqual([]);
  now("2031-03-03T09:01:00+07:00");
  expect([await releaseScheduled(), await releaseScheduled(), out]).toEqual([["1"], [], ["Text 1"]]);
});

it("the hour a clock change repeats or leaves out stays two different times", async () => {
  onFile("2031-10-26T02:30+02:00", "2031-10-26T02:30+01:00", "2031-03-30T01:59+01:00", "2031-03-30T03:00+02:00");
  for (const [time, nr] of [["2031-03-30T00:59:00Z", "3"], ["2031-03-30T01:00:00Z", "4"], ["2031-10-26T00:30:00Z", "1"], ["2031-10-26T01:30:00Z", "2"]]) {
    now(new Date(new Date(time).getTime() - 1000).toISOString());
    expect(await releaseScheduled()).toEqual([]);
    now(time);
    expect(await releaseScheduled()).toEqual([nr]);
  }
});

it("waits through a pause and the resume, until a new time, a yes or a no", async () => {
  now("2031-03-03T12:00:00");
  onFile("soon", "soon", "soon", "2031-03-03 09:00");
  writeFileSync(join(paths.state, "PAUSE"), "Founder\n");
  expect(await releaseScheduled()).toEqual([]);
  rmSync(join(paths.state, "PAUSE"));
  expect(await releaseScheduled()).toEqual(["4"]);
  await postDecision("1", true, "", true, "2031-03-03 13:00"); // the CEO, from its list
  await postDecision("2", true); // the founder
  await postDecision("3", false);
  expect(out).toEqual(["Text 4", "Text 2"]);
  now("2031-03-03T13:00:00");
  expect([await releaseScheduled(), await releaseScheduled(), out]).toEqual([["1"], [], ["Text 4", "Text 2", "Text 1"]]);
  expect(Object.values(posts()).map((p) => p.status)).toEqual(["handed_over", "handed_over", "rejected", "handed_over"]);
});

it.each(["", "  ", "2031-02-31 09:00", "2031-03-02 25:00", "2031-03-03T09:00:60", "2031-03-03"])("a new decision with %j cannot silently send or move a post", async (at) => {
  onFile("soon");
  const draft = posts()["1"];
  expect(await postDecision("1", true, "", true, at)).toContain("not a time");
  expect(posts()["1"]).toEqual(draft);
  expect(out).toEqual([]);
});

it.each([
  ["2031-03-03T09:00:59+0700", "2031-03-03T02:00:59.000Z"],
  ["2031-10-26T02:30:00.004+01:00", "2031-10-26T01:30:00.004Z"],
  ["2031-10-26T02:59:59.9999+02:00", "2031-10-26T01:00:00.000Z"],
])("a post at %s never goes out early, even after the same decision again", async (at, due) => {
  onFile(at);
  now(new Date(Date.parse(due) - 1).toISOString());
  expect(await releaseScheduled()).toEqual([]);
  expect(await postDecision("1", true, "", true, at)).toContain("goes online at");
  expect([await releaseScheduled(), out]).toEqual([[], []]);
  now(due);
  expect([await releaseScheduled(), await releaseScheduled(), out]).toEqual([["1"], [], ["Text 1"]]);
});

it("the CEO can reuse either time in the repeated hour exactly as listed", async () => {
  const times = ["2031-10-26T02:30:15.250+02:00", "2031-10-26T02:30:15.250+01:00"];
  onFile(...times);
  const listed = openPostsText({ founder: "Mara" });
  for (const [i, at] of times.entries()) {
    const nr = String(i + 1);
    const shown = listed[i + 1].match(/ at (.+): Text /)![1];
    expect(await postDecision(nr, true, "", true, shown)).toContain(`goes online at ${shown}.`);
    expect(Date.parse(posts()[nr].at!)).toBe(Date.parse(at));
  }
});

it.each([
  ["Europe/Berlin", "2031-10-26T02:30:15.250", "+02:00", "+01:00"],
  ["Australia/Lord_Howe", "2031-04-06T01:45", "+11:00", "+10:30"],
])("the CEO sees both choices for a repeated hour in %s and each post waits for its own time", async (zone, local, first, second) => {
  vi.stubEnv("TZ", zone);
  const choices = [local + first, local + second];
  const decisions = (times: string[]) => answer({ posts: times.map((at, i) => ({ nr: String(i + 1), ok: true, wish: "", at })) });
  for (const text of ["First", "Second"]) offerPost("marketing", { platform: "threads", text }, []);
  const drafts = posts();
  t.plan({ answer: decisions([local, local]) }, { answer: decisions(choices) });
  await runCeoBlock("report", "New post drafts");
  expect(posts()).toEqual(drafts);
  expect(await releaseScheduled()).toEqual([]);
  await runCeoBlock("wake_up", "Wake-up call");
  const prompt = t.calls().at(-1)!.at(-1)!;
  for (const nr of ["1", "2"]) expect(prompt).toContain(`Post ${nr} not decided. This local time occurs twice. Choose ${choices.join(" or ")}.`);
  for (const [i, at] of choices.entries()) {
    now(new Date(Date.parse(at) - 1).toISOString());
    expect(await releaseScheduled()).toEqual([]);
    now(at);
    expect([await releaseScheduled(), await releaseScheduled()]).toEqual([[String(i + 1)], []]);
  }
  expect(out).toEqual(["First", "Second"]);
});

it("a repeated hour on file waits and offers both choices without delaying other posts", async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  const local = "2031-10-26T02:30";
  const first = local + "+02:00", second = local + "+01:00";
  onFile(local, first, second, "2031-10-26 03:15");
  now("2031-10-26T01:10:00Z");
  expect(await releaseScheduled()).toEqual(["2"]);
  expect(openPostsText({ founder: "Mara" })[1]).toContain(`Choose ${first} or ${second}`);
  const response = await postDecision("3", true, "", true, local);
  expect(response).toContain("occurs twice");
  expect(response).toContain("The previous schedule is unchanged.");
  expect(posts()["3"].at).toBe(second);
  now("2031-10-26T03:00:00Z");
  expect([await releaseScheduled(), await releaseScheduled(), out]).toEqual([["3", "4"], [], ["Text 2", "Text 3", "Text 4"]]);
  expect(posts()["1"].at).toBe(local);
});
