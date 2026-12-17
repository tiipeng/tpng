import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { clock, paths } from "@avs/core";
import { postizApi } from "@avs/social";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { offerPost, postDecision, posts, releaseScheduled } from "./posts.js";

// The founder paused the company: a post whose time comes waits for the resume. What the founder decides themselves counts.

let t: TestCompany;
let out: string[];
/** Runs while a post is on its way. */
let meanwhile: () => void;
const saved = { api: { ...postizApi }, now: clock.now };
const time = (hm: string) => { clock.now = () => new Date(`2031-03-03T${hm}:00`); };
const pause = () => writeFileSync(join(paths.state, "PAUSE"), "Founder\n");
const resume = () => rmSync(join(paths.state, "PAUSE"));
const statuses = () => Object.values(posts()).map((p) => p.status);

beforeEach(async () => {
  t = setUpCompany(true);
  [out, meanwhile] = [[], () => undefined];
  postizApi.call = async (method, path, body) => {
    if (path === "/integrations") return [{ id: "th1", identifier: "threads", profile: "examplestudio", disabled: false }];
    out.push((body as { posts: { value: { content: string }[] }[] }).posts[0].value[0].content);
    meanwhile();
    return [{ postId: `p${out.length}` }];
  };
  time("08:00");
  t.config({ freedom: { mail: "ask", contact: "ask", post: "self", publish: "ask" } });
  for (const [i, text] of ["First.", "Second.", "Third."].entries()) {
    offerPost("marketing", { platform: "threads", text }, []);
    await postDecision(String(i + 1), true, "", true, `2031-03-03 ${["09:00", "09:30", "18:00"][i]}`);
  }
});
afterEach(() => {
  clock.now = saved.now;
  Object.assign(postizApi, saved.api);
  t.restore();
});

it("what comes due in the pause goes out once after the resume, the rest at its time", async () => {
  pause();
  time("12:00");
  expect([await releaseScheduled(), out, statuses()]).toEqual([[], [], ["scheduled", "scheduled", "scheduled"]]);
  resume();
  expect([await releaseScheduled(), out]).toEqual([["1", "2"], ["First.", "Second."]]);
  expect([await releaseScheduled(), statuses()]).toEqual([[], ["handed_over", "handed_over", "scheduled"]]);
  time("18:00");
  expect(await releaseScheduled()).toEqual(["3"]);
});

it("a pause while one is on its way keeps the next one back", async () => {
  time("18:01");
  meanwhile = pause;
  expect([await releaseScheduled(), out, statuses()]).toEqual([["1"], ["First."], ["handed_over", "scheduled", "scheduled"]]);
});

it("the founder's own yes and no count in the pause", async () => {
  pause();
  time("12:00");
  await postDecision("3", true);
  await postDecision("1", false);
  expect([out, statuses()]).toEqual([["Third."], ["rejected", "scheduled", "handed_over"]]);
  resume();
  expect([await releaseScheduled(), out]).toEqual([["2"], ["Third.", "Second."]]);
});
