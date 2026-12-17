import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addMinutes, isoLocal, paths } from "@avs/core";
import { postizApi, PostizError } from "@avs/social";
import { commentCheck, comments, sendReply } from "../company/comments.js";
import { decideApproval, freedomActions, askFirst, settleCutOff } from "../company/freedom.js";
import { hqApp } from "../../hq/app.js";
import { hqKey } from "../../hq/auth.js";
import { de } from "../../hq/locales/de.js";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { checkPosts, offerPost, postCheck, postDecision, posts, releaseScheduled } from "./posts.js";
import { unitNow } from "./settings.js";

// The platform answers late, and meanwhile another folder has taken the place of the company's. What became of a post belongs
// to the company that sent it: nothing is written into the other folder, be it a copy or another company's that looks alike.

let t: TestCompany;
let out: string[];
/** Runs when a post is on its way, or when the platform is asked for its state. */
let meanwhile: () => unknown;
const saved = { ...postizApi };
const savedComments = { ...commentCheck };
const savedActions = { ...freedomActions };
const savedKey = { ...hqKey };
const at = (name: string) => join(t.tmp, name);
const file = () => join(paths.state, "units/posts.json");
beforeEach(() => {
  t = setUpCompany(true);
  mkdirSync(at("state/units"), { recursive: true });
  paths.state = at("state");
  [out, meanwhile] = [[], () => undefined];
  postizApi.call = async (method, path, body) => {
    if (path === "/integrations") return [{ id: "th1", identifier: "threads", profile: "examplestudio", disabled: false }];
    if (method === "POST") out.push((body as { posts: { value: { content: string }[] }[] }).posts[0].value[0].content);
    meanwhile();
    return method === "POST" ? [{ postId: `p${out.length}` }] : { posts: [{ id: "p1", state: "PUBLISHED", releaseURL: "https://threads.example/p1" }] };
  };
});
afterEach(() => {
  Object.assign(postizApi, saved);
  Object.assign(commentCheck, savedComments);
  Object.assign(freedomActions, savedActions);
  Object.assign(hqKey, savedKey);
  t.restore();
});

const set = (path: string, nr: string, fields: object) => {
  const all = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...all, [nr]: { ...all[nr], ...fields } }));
};
const all = (dir = paths.state): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => join(e.parentPath, e.name)).sort().map((f) => f.slice(dir.length) + readFileSync(f, "latin1"));
const offer = (post: "ask" | "self", ...texts: string[]) => {
  t.config({ freedom: { mail: "ask", contact: "ask", post, publish: "ask" } });
  for (const text of texts) offerPost("marketing", { platform: "threads", text }, []);
};
const due = async (nr: string) => {
  await postDecision(nr, true, "", true, "2099-01-01 09:00");
  set(file(), nr, { at: isoLocal(addMinutes(unitNow(), -1)) });
};
const REFUSED = () => { throw new PostizError("the platform refused it"); };
/** Puts the older copy, or nothing, in the folder's place; what the folder there holds then. */
const exchange = (copy = true): string[] => {
  meanwhile = () => undefined;
  t.sent.length = 0;
  renameSync(paths.state, at("first"));
  if (copy) renameSync(at("older"), paths.state);
  return copy ? all() : [];
};
const firstBack = () => {
  if (existsSync(paths.state)) renameSync(paths.state, at("gone"));
  renameSync(at("first"), paths.state);
};
/** Nothing is under way any more, and the service makes its rounds. */
const later = async () => {
  if (posts()["1"].sending) set(file(), "1", { sending: isoLocal(addMinutes(unitNow(), -60)) });
  settleCutOff();
  settleCutOff();
  await releaseScheduled();
};

const WAYS: [string, "ask" | "self", () => Promise<unknown>][] = [
  ["the founder's yes", "ask", () => decideApproval("1", true)],
  ["the CEO's yes", "self", () => postDecision("1", true, "", true)],
  ["its time", "self", () => releaseScheduled()],
];
describe.each(WAYS)("sent by %s", (way, freedom, send) => {
  beforeEach(async () => {
    offer(freedom, "Of the first.");
    if (way === "its time") await due("1");
    cpSync(paths.state, at("older"), { recursive: true });
  });

  const OTHERS: [string, object][] = [["of the same number only", { text: "Of the other.", time: "2031-01-01T08:00:00+07:00" }], ["alike in every field", {}], ["without a time", { time: undefined }],
    ["from another unit", { source: "research" }], ["for another purpose", { wish: "For the fair.", made_with_ai: true }], ["on another platform", { platform: "facebook" }], ["with another date", { at: "2099-01-01 09:00" }]];
  describe.each(OTHERS)("another company's post %s", (kind, fields) => {
    it.each([["taken", () => undefined], ["refused", REFUSED]])("stays as it was when the platform has %s the first one's, and nobody there hears of it", async (_, end) => {
      if (kind === "without a time") set(file(), "1", fields);
      set(join(at("older"), "units/posts.json"), "1", fields);
      let there: string[] = [];
      meanwhile = () => { there = exchange(); end(); };
      await send();
      expect([all(), t.sent]).toEqual([there, []]);
      firstBack();
      expect(posts()["1"]).toMatchObject({ status: "approved", sending: expect.any(String) });
      await later();
      expect([posts()["1"].status, out, t.sent.length]).toEqual(["unclear", ["Of the first."], 1]);
    });
  });

  it("a copy made while it was on its way keeps it begun, says once that it may be online and never sends it again", async () => {
    let there: string[] = [];
    meanwhile = () => {
      cpSync(paths.state, at("now"), { recursive: true });
      renameSync(at("older"), at("unused"));
      renameSync(at("now"), at("older"));
      there = exchange();
    };
    await send();
    expect(all()).toEqual(there);
    await later();
    expect([posts()["1"].status, out, t.sent.length]).toEqual(["unclear", ["Of the first."], 1]);
  });

  it("a missing folder is not made anew", async () => {
    meanwhile = () => exchange(false);
    await send();
    expect([existsSync(paths.state), t.sent]).toEqual([false, []]);
  });
});

it("posts due after the one on its way are the first company's: the round ends there", async () => {
  offer("self", "First.", "Second.");
  await due("1");
  await due("2");
  cpSync(paths.state, at("older"), { recursive: true });
  writeFileSync(join(at("older"), "units/posts.json"), "{}");
  meanwhile = () => exchange();
  expect(await releaseScheduled()).toEqual(["1"]);
  firstBack();
  expect(await releaseScheduled()).toEqual(["2"]);
  expect(out).toEqual(["First.", "Second."]);
});

it("what became of a post online is noted only for the company that asked, which asks again once it is back", async () => {
  offer("self", "Of the first.");
  await postDecision("1", true, "", true);
  cpSync(paths.state, at("older"), { recursive: true });
  set(join(at("older"), "units/posts.json"), "1", { text: "Of the other." });
  let there: string[] = [];
  meanwhile = () => { there = exchange(); };
  postCheck.last = 0;
  await checkPosts();
  expect([all(), t.sent]).toEqual([there, []]);
  firstBack();
  postCheck.last = 0;
  await checkPosts();
  expect(posts()["1"]).toMatchObject({ status: "online", link: "https://threads.example/p1" });
});

it.each([["another one", "c-other"], ["the same one in a copy", "c-first"]])("an answered comment is not noted in another folder, %s", async (_, id) => {
  const comment = { nr: "k1", platform: "threads", id: "c-first", target: "x", author: "Kim", text: "Hi", time: isoLocal(unitNow()), link: "https://threads.example/c", post: "", status: "open" };
  const book = (dir: string, c: object) => writeFileSync(join(dir, "comments.json"), JSON.stringify({ posts: {}, comments: [c], last: 1, failing: {} }));
  book(paths.state, comment);
  cpSync(paths.state, at("older"), { recursive: true });
  book(at("older"), { ...comment, id });
  let there: string[] = [];
  commentCheck.reply = async () => { there = exchange(); };
  expect((await sendReply("k1", "Thanks", "Lena"))[0]).toBe(true);
  expect([all(), comments()[0].status]).toEqual([there, "open"]);
});

it.each([["post", "1"], ["publish", "site"], ["mail", { to: "kim@shop.example", subject: "Date", text: "Tuesday." }]] as const)("HQ says where to look after a yes to a %s", async (kind, payload) => {
  hqKey.key = () => "invented";
  if (kind === "post") offer("ask", "Of the first.");
  else askFirst(kind, "marketing", "Lena", "Invented", payload);
  cpSync(paths.state, at("older"), { recursive: true });
  freedomActions.mail = freedomActions.publish = async () => { exchange(); return [true, "Done."]; };
  meanwhile = () => exchange();
  const app = hqApp();
  const cookie = (await app.request("/signin?t=invented")).headers.get("Set-Cookie")!.split(";")[0];
  const r = await app.request("/approval", { method: "POST", headers: { Cookie: cookie, "X-HQ": "1" }, body: JSON.stringify({ id: "1", ok: true }) });
  const said = await r.text();
  expect(r.status).toBe(400);
  expect(said).toContain(kind === "mail" ? "Look in your sent mail" : "it may be online. Look there");
  expect(de[said]).toContain(kind === "mail" ? "gesendeten Mails" : "schon online sein");
});
