import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addMinutes, isoLocal, paths } from "@avs/core";
import { postizApi } from "@avs/social";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { offerPost, postDecision, posts, releaseScheduled } from "./posts.js";
import { unitNow } from "./settings.js";

// Another folder took the company's place while a post was on its way. It may be an older copy that still wants to send that
// post, and nothing tells: there only the founder sends posts until the service starts again.

let t: TestCompany;
let out: string[];
/** Runs when a post is on its way, or when the platform is asked for its state. */
let meanwhile: () => unknown;
const saved = { ...postizApi };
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
  t.restore();
});

const set = (path: string, nr: string, fields: object) => {
  const all = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...all, [nr]: { ...all[nr], ...fields } }));
};
const offer = (post: "ask" | "self", ...texts: string[]) => {
  t.config({ freedom: { mail: "ask", contact: "ask", post, publish: "ask" } });
  for (const text of texts) offerPost("marketing", { platform: "threads", text }, []);
};
const due = async (nr: string) => {
  await postDecision(nr, true, "", true, "2099-01-01 09:00");
  set(file(), nr, { at: isoLocal(addMinutes(unitNow(), -1)) });
};
const exchange = () => {
  meanwhile = () => undefined;
  renameSync(paths.state, at("first"));
  renameSync(at("older"), paths.state);
};
const firstBack = () => {
  renameSync(paths.state, at("gone"));
  renameSync(at("first"), paths.state);
};

it("a post due in an older copy is not sent again by itself, and the first company goes on once it is back", async () => {
  offer("self", "First.", "Second.");
  await due("1");
  await due("2");
  cpSync(paths.state, at("older"), { recursive: true });
  const before = readFileSync(join(at("older"), "units/posts.json"), "utf8");
  meanwhile = exchange;
  await releaseScheduled();
  expect([await releaseScheduled(), out, readFileSync(file(), "utf8")]).toEqual([[], ["First."], before]);
  firstBack();
  expect([await releaseScheduled(), out]).toEqual([["2"], ["First.", "Second."]]);
});

it("the CEO does not send there either, but can still say no", async () => {
  offer("self", "First.");
  cpSync(paths.state, at("older"), { recursive: true });
  meanwhile = exchange;
  await postDecision("1", true, "", true);
  expect(await postDecision("1", true, "", true)).toContain("posts wait until the service starts again");
  expect([posts()["1"].status, out]).toEqual(["waiting", ["First."]]);
  expect(await postDecision("1", false, "", true)).toContain("is rejected");
});

it("the founder's own yes counts there", async () => {
  offer("self", "First.");
  cpSync(paths.state, at("older"), { recursive: true });
  meanwhile = exchange;
  await postDecision("1", true, "", true);
  await postDecision("1", true);
  expect([posts()["1"].status, out]).toEqual(["handed_over", ["First.", "First."]]);
});

it("a delayed replacement cannot publish the same scheduled post again", async () => {
  offer("self", "First.", "Second.");
  await due("1");
  await due("2");
  cpSync(paths.state, at("older"), { recursive: true });
  const before = readFileSync(join(at("older"), "units/posts.json"), "utf8");
  meanwhile = () => {
    meanwhile = () => undefined;
    renameSync(paths.state, at("first"));
  };
  await releaseScheduled();
  renameSync(at("older"), paths.state);
  expect([await releaseScheduled(), out, readFileSync(file(), "utf8")]).toEqual([[], ["First."], before]);
  firstBack();
  expect([await releaseScheduled(), out]).toEqual([["2"], ["First.", "Second."]]);
});

it("switching between copies cannot bypass the wait for a new decision", async () => {
  offer("self", "First.");
  cpSync(paths.state, at("older"), { recursive: true });
  cpSync(paths.state, at("another"), { recursive: true });
  meanwhile = exchange;
  await postDecision("1", true, "", true);
  renameSync(paths.state, at("aside"));
  renameSync(at("another"), paths.state);
  expect(await postDecision("1", true, "", true)).toContain("posts wait until the service starts again");
  expect([posts()["1"].status, out]).toEqual(["waiting", ["First."]]);
});
