import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addMinutes, fileOps, isoLocal } from "@avs/core";
import { postizApi } from "@avs/social";
import { approvals, decideApproval, settleCutOff } from "../company/freedom.js";
import { translator } from "../../hq/translate.js";
import { de } from "../../hq/locales/de.js";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { readInbox } from "./messages.js";
import { offerPost, postDecision, posts, releaseScheduled } from "./posts.js";
import { home, unitNow } from "./settings.js";

// A post goes out at most once, whoever decides it and whenever: by its number on Telegram, in HQ, by the CEO or at its
// time. HQ and the service are two processes that write the same posts; what one wrote, the other keeps.

let t: TestCompany;
let out: string[];
/** Runs when a post has arrived at the platform, before the platform answers. */
let arrived: (text: string) => Promise<unknown>;
const savedPostiz = { ...postizApi };
const savedOps = { ...fileOps };
beforeEach(() => {
  t = setUpCompany(true);
  out = [];
  arrived = async () => undefined;
  postizApi.call = async (method, path, body) => {
    if (path === "/integrations") return [{ id: "th1", identifier: "threads", profile: "examplestudio", disabled: false }];
    if (method !== "POST") return { posts: [] };
    const text = (body as { posts: { value: { content: string }[] }[] }).posts[0].value[0].content;
    out.push(text);
    await arrived(text);
    return [{ postId: `p${out.length}` }];
  };
});
afterEach(() => {
  Object.assign(postizApi, savedPostiz);
  Object.assign(fileOps, savedOps);
  t.restore();
});

const file = () => join(home(), "posts.json");
/** By name: the lock is a link that leads nowhere, so existsSync never sees it. */
const locked = () => readdirSync(home()).includes("posts.json.lock");
const offer = (...texts: string[]) => texts.forEach((text) => offerPost("marketing", { platform: "threads", text }, []));
const freedomForPosts = (post: string) => t.config({ freedom: { mail: "ask", contact: "ask", post, publish: "ask" } });
const set = (nr: string, fields: object) => {
  const all = posts();
  writeFileSync(file(), JSON.stringify({ ...all, [nr]: { ...all[nr], ...fields } }));
};
const LATER = "2099-01-01 09:00";
const scheduled = async (...nrs: string[]) => {
  for (const nr of nrs) {
    await postDecision(nr, true, "", true, LATER);
    set(nr, { at: isoLocal(addMinutes(unitNow(), -1)) });
  }
};

describe("a post goes out at most once", () => {
  it("a missing older entry never gives a new post the number of a waiting one", async () => {
    freedomForPosts("ask");
    offer("First.", "Second.");
    const previous = posts()["2"];
    writeFileSync(file(), JSON.stringify({ 2: previous }));
    offer("Third.");
    await decideApproval("2", true);
    expect(out).toEqual(["Second."]);
    expect(posts()["3"]).toMatchObject({ text: "Third.", status: "waiting" });
  });

  it("a number still on an approval stays reserved even if its post is missing", async () => {
    freedomForPosts("ask");
    offer("First.", "Missing.");
    writeFileSync(file(), JSON.stringify({ 1: posts()["1"] }));
    offer("Third.");
    await decideApproval("2", true);
    expect(out).toEqual([]);
    expect(posts()["3"]).toMatchObject({ text: "Third.", status: "waiting" });
  });

  it("decided again while the one before is on its way, it follows the new decision", async () => {
    offer("First.", "Stopped.", "Moved.", "By hand.", "Last.");
    await scheduled("1", "2", "3", "4", "5");
    arrived = async (text) => {
      if (text !== "First.") return;
      expect(await postDecision("2", false)).toBe("Post 2 is stopped.");
      await postDecision("3", true, "", true, LATER);
      await postDecision("4", true);
    };
    expect(await releaseScheduled()).toEqual(["1", "5"]);
    expect(out).toEqual(["First.", "By hand.", "Last."]);
    expect(Object.values(posts()).map((p) => p.status)).toEqual(["handed_over", "rejected", "scheduled", "handed_over", "handed_over"]);
  });

  it("a no in HQ after it went out at its time does not count, and nobody hears it as a no", async () => {
    freedomForPosts("ask");
    offer("Out already.");
    freedomForPosts("self"); // the founder lets the company post on its own meanwhile; the question stays open
    await scheduled("1");
    let said = "";
    arrived = async () => { said = await decideApproval("1", false, "Please not."); };
    await releaseScheduled();
    expect(said).toBe("Approval f1 has already been decided.");
    expect(posts()["1"].status).toBe("handed_over");
    expect(approvals()["1"]).toMatchObject({ status: "failed", result: expect.stringContaining("too late") });
    expect(readInbox("marketing").map((m) => m.text).join()).not.toContain("did not allow");
  });

  it("a no in HQ before its time stops it, and so does one to a post the CEO rejected", async () => {
    freedomForPosts("ask");
    offer("Waits.", "Rejected.");
    freedomForPosts("self");
    await scheduled("1");
    await postDecision("2", false, "", true);
    for (const id of ["1", "2"]) expect(await decideApproval(id, false)).toContain("Not allowed");
    expect(await releaseScheduled()).toEqual([]);
    expect(Object.values(approvals()).map((a) => a.status)).toEqual(["refused", "refused"]);
  });
});

describe("HQ and the service write the same posts", () => {
  it("a decision keeps a post offered at that moment", async () => {
    freedomForPosts("ask");
    offer("First.");
    const write = fileOps.writeJson;
    fileOps.writeJson = (path, data) => {
      // the other process is faster, between the look at the post and its change
      if (path.endsWith("approvals.json") && !posts()["2"]) set("2", { platform: "threads", text: "Second.", source: "sales", status: "waiting" });
      write(path, data);
    };
    await postDecision("1", false);
    expect(Object.values(posts()).map((p) => [p.text, p.status])).toEqual([["First.", "rejected"], ["Second.", "waiting"]]);
  });

  it("every change holds the lock, and none is held while the platform takes its time", async () => {
    const held: boolean[] = [];
    const meanwhile: boolean[] = [];
    const write = fileOps.writeJson;
    fileOps.writeJson = (path, data) => {
      if (path === file()) held.push(locked());
      write(path, data);
    };
    arrived = async () => meanwhile.push(locked());
    offer("Now.", "Later.");
    await postDecision("1", true);
    await scheduled("2");
    await releaseScheduled();
    expect(out).toEqual(["Now.", "Later."]);
    expect(held.length).toBeGreaterThan(5);
    expect(held).not.toContain(false);
    expect(meanwhile).toEqual([false, false]);
  });
});

describe("a post whose sending was cut off", () => {
  const began = (nr: string, minutes: number) => set(nr, { status: "approved", sending: isoLocal(addMinutes(unitNow(), -minutes)) });

  it("becomes unclear after 20 minutes, the founder hears it once, and it is not sent again", async () => {
    offer("On its way.");
    let left: unknown; // what a crash here leaves
    arrived = async () => { left = posts()["1"]; };
    await postDecision("1", true);
    expect(left).toMatchObject({ status: "approved", sending: expect.any(String) });
    expect(posts()["1"].sending).toBeUndefined();
    began("1", 19);
    settleCutOff();
    expect(posts()["1"].status).toBe("approved");
    began("1", 21);
    settleCutOff();
    settleCutOff();
    expect(posts()["1"].status).toBe("unclear");
    expect(t.told().filter((m) => m.includes("nobody heard how it ended"))).toHaveLength(1);
    expect(translator(de)(t.told().at(-1)!)).toMatch(/^Für Beitrag 1 \(threads\) fehlt die Bestätigung\.\nDer Vorgang begann am /);
    expect(await postDecision("1", true)).toBe("Post 1 has already been decided.");
    expect(await releaseScheduled()).toEqual([]);
    expect(out).toHaveLength(1);
  });

  it("the founder hears it through its approval if that is unclear too", () => {
    freedomForPosts("ask");
    offer("Asked.");
    began("1", 21);
    const all = JSON.parse(readFileSync(join(t.tmp, "approvals.json"), "utf8"));
    writeFileSync(join(t.tmp, "approvals.json"), JSON.stringify({ 1: { ...all["1"], status: "begun", sending: { since: posts()["1"].sending } } }));
    settleCutOff();
    expect([approvals()["1"].status, posts()["1"].status]).toEqual(["unclear", "unclear"]);
    expect(t.told().filter((m) => m.includes("nobody heard how it ended"))).toHaveLength(1);
  });

  it("a post that could not be handed over is no cut-off: the founder has the text", async () => {
    offerPost("marketing", { platform: "LinkedIn", text: "By hand." }, []);
    expect(await postDecision("1", true)).toContain("here to copy");
    expect(posts()["1"]).toMatchObject({ status: "approved" });
    expect(posts()["1"].sending).toBeUndefined();
  });
});
