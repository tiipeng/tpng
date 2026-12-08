import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addMinutes, instance, isoLocal, localDate, paths } from "@avs/core";
import { postizApi, PostizError, sendOut } from "@avs/social";
import { handle, telegram } from "@avs/telegram";
import { runCeoBlock } from "../ceo/block.js";
import { config, founderMessages } from "../ceo/settings.js";
import { archiveDir, boardDue, boardModel, boardRound, boardSettings, requestBoard, situation } from "../../oversight/board.js";
import { outsideModel } from "../../oversight/outside-view.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { wire } from "../../wiring.js";
import { hqApp } from "../../hq/app.js";
import { hqKey, tokenMark } from "../../hq/auth.js";
import { forYou } from "../../hq/views.js";
import { runBlock, unitDue } from "./block.js";
import { deliver, readInbox, takeInbox } from "./messages.js";
import { assign, order } from "./orders.js";
import { checkPosts, offerPost, openPostsText, postCheck, postDecision, posts, postSources, releaseScheduled, updatePost } from "./posts.js";
import { home, settings, unitNow, unitState } from "./settings.js";

// Posts for the company accounts, the board and the exchange with the CEO.

let t: TestCompany;
const savedPostiz = { ...postizApi };
const savedSources = { ...postSources };
const savedBoard = { ...boardSettings };
const savedModel = { ...boardModel };
const savedOutside = { ...outsideModel };
const savedTelegram = { ...telegram };
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => {
  Object.assign(postizApi, savedPostiz);
  Object.assign(postSources, savedSources);
  Object.assign(boardSettings, savedBoard);
  Object.assign(boardModel, savedModel);
  Object.assign(outsideModel, savedOutside);
  Object.assign(telegram, savedTelegram);
  t.restore();
});

const v = (name: string) => settings()[1][name];
const due = (name: string) => unitDue(name, v(name), unitState(name));
async function block(name: string, steps: Record<string, unknown>[], kind = "order", trigger = "New order"): Promise<void> {
  t.plan(...steps);
  await runBlock(name, kind, trigger);
}
const giveOrder = (name: string, text: string) => expect(assign(name, text)).toContain("Your order is with");

function fakePostiz(postsList: Record<string, unknown>[] = []): unknown[][] {
  const calls: unknown[][] = [];
  postizApi.call = async (method, path, body) => {
    calls.push([method, path, body]);
    if (path === "/integrations") {
      return [{ id: "fb1", identifier: "facebook", name: "Example Studio", disabled: false },
        { id: "private", identifier: "threads", profile: "privateaccount", disabled: false },
        { id: "off", identifier: "threads", profile: "examplestudio", disabled: true },
        { id: "th1", identifier: "threads", profile: "examplestudio", disabled: false },
        { id: "igp", identifier: "instagram-standalone", profile: "privateaccount", disabled: false },
        { id: "ig1", identifier: "instagram-standalone", profile: "examplestudio", disabled: false }];
    }
    if (method === "POST") return [{ postId: "p1", integration: "th1" }];
    return { posts: postsList };
  };
  return calls;
}

function waitingPost(platform = "Threads", text = "My AI company has 0 customers."): void {
  writeFileSync(join(home(), "posts.json"), JSON.stringify({ 1: { platform, text, source: "marketing", status: "waiting", time: "t" } }));
}

async function check(): Promise<void> {
  postCheck.last = 0;
  await checkPosts();
}

describe("posts", () => {
  it("a post goes to the CEO without review", async () => {
    // the CEO approves itself, without a pre-check
    giveOrder("marketing", "Write sample posts.");
    const post = { platform: "Threads", text: "My AI company has 0 customers.", source: "JOURNAL.md", image: null };
    await block("marketing", [{ answer: unitAnswer({ status: "continue", posts: [post] }) }]);
    expect(t.sent.some((s) => s.includes("My AI company"))).toBe(false); // no longer to the founder
    takeInbox("marketing");
    t.plan({ answer: answer({ posts: [{ nr: "1", ok: true, wish: "" }] }) }, { answer: answer() });
    await runCeoBlock("report", "New message from the company.");
    const prompt = t.calls().at(-1)!.at(-1)!;
    expect(prompt).toContain("Open post drafts");
    expect(prompt).toContain("My AI company has 0 customers.");
    expect(posts()["1"].status).toBe("approved");
    expect(t.sent.some((s) => s.includes("to copy") && s.includes("My AI company has 0 customers."))).toBe(true);
    expect(readInbox("marketing")[0].text).toContain("approved");
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.calls().at(-1)!.at(-1)).not.toContain("Open post drafts");
    expect(await postDecision("1", false)).toContain("already been decided");
  });

  it("the founder can reject a post with a wish, and another yes goes to the CEO", async () => {
    t.units.review.active = false;
    t.config({ units: t.units });
    Object.assign(telegram, { state: t.tmp, ceo: true });
    wire();
    giveOrder("marketing", "x");
    await block("marketing", [{ answer: unitAnswer({ posts: [{ platform: "X", text: "t", source: "q", image: null }] }) }]);
    expect(await handle({ text: "no 1 too promotional", chat: { id: 1 } })).toContain("rejected");
    expect(readInbox("marketing")[0].text).toContain("too promotional");
    expect(due("marketing")?.[0]).toBe(order("marketing").new ? "order" : "message");
    expect(await handle({ text: "yes 2 two things still missing", chat: { id: 1 } })).toBeNull();
    expect(founderMessages().at(-1)!.text).toContain("yes 2 two things");
  });

  it("an approved post goes to Postiz as written", async () => {
    const calls = fakePostiz();
    waitingPost();
    expect(await postDecision("1", true, "", true)).toContain("handed over for publishing");
    const [method, path, body] = calls.at(-1) as [string, string, { type: string; posts: Record<string, unknown>[] }];
    expect([method, path, body.type]).toEqual(["POST", "/posts", "now"]);
    expect(body.posts[0].integration).toEqual({ id: "th1" });
    expect(body.posts[0].settings).toEqual({ __type: "threads" });
    expect((body.posts[0].value as { content: string }[])[0].content).toBe("My AI company has 0 customers.");
    const p = posts()["1"];
    expect([p.status, p.postiz_id]).toEqual(["handed_over", "p1"]);
    expect(t.sent.some((s) => s.includes("to copy"))).toBe(false);
  });

  it("an approval with a later time goes out at that time, without waking the CEO", async () => {
    // the CEO on call held a post for a time it named, but nothing woke it then
    const calls = fakePostiz();
    waitingPost();
    const later = isoLocal(addMinutes(unitNow(), 90), "minutes").slice(0, 16).replace("T", " ");
    expect(await postDecision("1", true, "", true, later)).toContain("goes online at");
    expect([posts()["1"].status, calls.length]).toEqual(["scheduled", 0]);
    expect(readInbox("marketing").at(-1)!.text).toContain("It goes online at");
    expect(openPostsText({ founder: "Founder" }).join("\n")).toContain("go online later");
    expect(await releaseScheduled(), "not yet").toEqual([]);
    updatePost("1", { at: isoLocal(addMinutes(unitNow(), -1), "minutes") });
    expect(await releaseScheduled()).toEqual(["1"]);
    expect(posts()["1"].status).toBe("handed_over");
    expect(calls.some(([m, path]) => m === "POST" && path === "/posts")).toBe(true);
    expect(await releaseScheduled(), "only once").toEqual([]);
  });

  it("a post waiting for its time can be stopped; a past time means now, and a wrong one is refused", async () => {
    fakePostiz();
    waitingPost();
    const later = isoLocal(addMinutes(unitNow(), 90), "minutes");
    expect(await postDecision("1", true, "", true, "next sunday")).toContain("not a time");
    expect(posts()["1"].status).toBe("waiting");
    await postDecision("1", true, "", true, later);
    expect(await postDecision("1", false, "not on a weekend", true)).toBe("Post 1 is stopped.");
    expect([posts()["1"].status, posts()["1"].at]).toEqual(["rejected", undefined]);
    expect(readInbox("marketing").at(-1)!.text).toContain("stopped before it went online");
    waitingPost();
    expect(await postDecision("1", true, "", true, isoLocal(addMinutes(unitNow(), -5)))).toContain("handed over for publishing");
  });

  it("a post that cannot go out comes to the founder to copy", async () => {
    fakePostiz();
    waitingPost("Instagram");
    const text = await postDecision("1", true); // "yes 1" over Telegram
    expect(text).toContain("needs an image");
    expect(text).toContain("to copy");
    expect(posts()["1"].status).toBe("approved");
  });

  it("a post with an image is frozen and goes to Instagram", async () => {
    // the shell copies the image on submission and uploads it only on approval
    const calls = fakePostiz();
    const uploads: Buffer[] = [];
    const folder = join(t.tmp, "units_folder", "marketing");
    mkdirSync(folder, { recursive: true });
    const png = (fill: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(fill.repeat(32))]);
    writeFileSync(join(folder, "example.png"), png("0"));
    postSources.imageSources = () => [join(t.tmp, "units_folder")].map((p) => realpathSync(p));
    postizApi.upload = async (path) => {
      uploads.push(readFileSync(path));
      return { id: "m1", path: "https://x/m1.png" };
    };
    const note: string[] = [];
    offerPost("marketing", { platform: "Instagram", text: "New", source: "q", image: join(folder, "example.png") }, note);
    expect(note.join(" ")).not.toContain("not submitted");
    writeFileSync(join(folder, "example.png"), png("1")); // changed later: does not count
    expect(openPostsText(config()).join(" ")).toContain("image:");
    expect(await postDecision("1", true, "", true)).toContain("handed over for publishing");
    expect(uploads).toEqual([png("0")]);
    const body = (calls.at(-1) as [string, string, { posts: Record<string, unknown>[] }])[2].posts[0];
    expect(body.integration).toEqual({ id: "ig1" });
    expect(body.settings).toEqual({ __type: "instagram-standalone", post_type: "post" });
    expect((body.value as { image: unknown }[])[0].image).toEqual([{ id: "m1", path: "https://x/m1.png" }]);
  });

  it("a video goes to TikTok and YouTube with what each platform needs, and to Instagram as a Reel", async () => {
    instance.values = { ...instance.values, postiz_accounts: { ...instance.values.postiz_accounts, tiktok: "examplestudio", youtube: "Example Studio" } };
    const calls: [string, string, { posts: Record<string, unknown>[] }][] = [];
    postizApi.call = async (method, path, body) => {
      calls.push([method, path, body as never]);
      if (path === "/integrations") {
        return [{ id: "tt1", identifier: "tiktok", profile: "examplestudio", disabled: false },
          { id: "yt1", identifier: "youtube", name: "Example Studio", disabled: false },
          { id: "ig1", identifier: "instagram-standalone", profile: "examplestudio", disabled: false }];
      }
      return [{ postId: "p" + calls.length }];
    };
    const uploads: string[] = [];
    postizApi.upload = async (path) => {
      uploads.push(path);
      return { id: "v1", path: "https://x/v1.mp4" };
    };
    const folder = join(t.tmp, "units_folder", "marketing");
    mkdirSync(folder, { recursive: true });
    const mp4 = join(folder, "clip.mp4");
    writeFileSync(mp4, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.from("0".repeat(32))]));
    postSources.imageSources = () => [realpathSync(join(t.tmp, "units_folder"))];
    const note: string[] = [];
    for (const platform of ["TikTok", "YouTube", "Instagram"]) {
      offerPost("marketing", { platform, text: "Why your spine text is off\nThe 3 checks we run", source: "q", image: null, video: mp4,
        made_with_ai: true }, note);
    }
    expect(note.join(" ")).not.toContain("not submitted");
    expect(openPostsText(config()).join(" ")).toContain("made with AI");
    for (const nr of ["1", "2", "3"]) expect(await postDecision(nr, true, "", true)).toContain("handed over for publishing");
    expect(uploads.every((p) => p.endsWith(".mp4") && p.includes("post_images"))).toBe(true);
    const sent = calls.filter(([m]) => m === "POST").map(([, , b]) => b.posts[0]);
    expect(sent[0].settings).toMatchObject({ __type: "tiktok", privacy_level: "PUBLIC_TO_EVERYONE", content_posting_method: "DIRECT_POST",
      video_made_with_ai: true });
    expect(sent[1].settings).toEqual({ __type: "youtube", title: "Why your spine text is off", type: "public", selfDeclaredMadeForKids: "no" });
    expect(sent[2].settings).toEqual({ __type: "instagram-standalone", post_type: "post" });
    expect((sent[0].value as { image: unknown }[])[0].image).toEqual([{ id: "v1", path: "https://x/v1.mp4" }]);
  });

  it("a video with the founder in it waits for their own yes, however free the company is, and they watch it in HQ", async () => {
    fakePostiz();
    const folder = join(t.tmp, "units_folder", "marketing");
    mkdirSync(folder, { recursive: true });
    const mp4 = join(folder, "clip.mp4");
    writeFileSync(mp4, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.from("0".repeat(32))]));
    postSources.imageSources = () => [realpathSync(join(t.tmp, "units_folder"))];
    const note: string[] = [];
    offerPost("marketing", { platform: "Instagram", text: "Eleven days, no sale", source: "q", image: null, video: mp4, shows_founder: true }, note);
    expect(note.join(" ")).toContain("approval");
    expect(openPostsText(config())).toEqual([]);
    expect(await postDecision("1", true, "", true)).toContain("not yours to decide");
    expect(forYou().find((f) => f.approval)).toMatchObject({ video: "/postvideo/1", short: "Eleven days, no sale" });
    const key = hqKey.key;
    hqKey.key = () => "test-key";
    try {
      const get = (headers: Record<string, string> = {}) => hqApp().request("/postvideo/1", { headers: { Cookie: `z=${tokenMark("test-key")}`, ...headers } });
      expect((await (await get()).arrayBuffer()).byteLength).toBe(44);
      const part = await get({ Range: "bytes=4-11" }); // how an iPhone asks for a video
      expect([part.status, part.headers.get("Content-Range"), await part.text()]).toEqual([206, "bytes 4-11/44", "ftypisom"]);
      expect((await get({ Range: "bytes=99-" })).status).toBe(416);
    } finally {
      hqKey.key = key;
    }
    expect(await postDecision("1", true)).toContain("Post 1 is approved");
  });

  it("TikTok and YouTube need an MP4 video, and a post never takes both", () => {
    fakePostiz();
    const folder = join(t.tmp, "units_folder");
    mkdirSync(folder);
    postSources.imageSources = () => [realpathSync(folder)];
    writeFileSync(join(folder, "fake.mp4"), "no video at all");
    writeFileSync(join(folder, "a.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("0".repeat(32))]));
    const cases: [Record<string, unknown>, string][] = [[{ platform: "TikTok", video: null }, "needs a video"],
      [{ platform: "YouTube", image: join(folder, "a.png") }, "needs a video"],
      [{ platform: "TikTok", video: join(folder, "fake.mp4") }, "not an MP4"],
      [{ platform: "TikTok", video: join(folder, "clip.mov") }, "must be MP4"],
      [{ platform: "Threads", image: join(folder, "a.png"), video: join(folder, "fake.mp4") }, "not both"]];
    for (const [post, cause] of cases) {
      const note: string[] = [];
      expect(offerPost("marketing", { text: "x", source: "q", image: null, video: null, ...post } as never, note)).toBe(0);
      expect(note.join(" ")).toContain(cause);
    }
    expect(posts()).toEqual({});
  });

  it("a post image must be a company picture", () => {
    fakePostiz();
    const folder = join(t.tmp, "units_folder");
    mkdirSync(folder);
    postSources.imageSources = () => [realpathSync(folder)];
    const foreign = join(t.tmp, "foreign.png");
    writeFileSync(foreign, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(join(folder, "text.png"), "no image");
    writeFileSync(join(folder, "wrong-type.png"), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("0".repeat(32))]));
    writeFileSync(join(folder, "too-large.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    truncateSync(join(folder, "too-large.png"), 8 * 1024 * 1024 + 1);
    const cases: [Record<string, unknown>, string][] = [[{ platform: "Instagram", image: null }, "needs an image"],
      [{ platform: "Threads", image: foreign }, "in your folder"], [{ platform: "Threads", image: join(folder, "text.png") }, "not a PNG"],
      [{ platform: "Threads", image: join(folder, "wrong-type.png") }, "not a PNG"],
      [{ platform: "Threads", image: join(folder, "too-large.png") }, "larger than 8 MB"],
      [{ platform: "Threads", image: join(folder, "missing.png") }, "does not exist"]];
    for (const [post, cause] of cases) {
      const note: string[] = [];
      expect(offerPost("marketing", { text: "x", source: "q", ...post } as never, note)).toBe(0);
      expect(note.join(" ")).toContain(cause);
    }
    expect(posts()).toEqual({});
  });

  it("a post by the CEO itself or by a unit that is gone is reported like any other", async () => {
    // the CEO is no unit: the round broke off after its first own post went online, and nobody heard of it
    for (const source of ["ceo", "gone"]) {
      writeFileSync(join(home(), "posts.json"), JSON.stringify({ 1: { platform: "Threads", text: "x", source, status: "handed_over", time: "t", postiz_id: "p1",
        handed_over: isoLocal(unitNow()) } }));
      fakePostiz([{ id: "p1", state: "PUBLISHED", releaseURL: "https://threads.example/p1" }]);
      const before = readInbox("ceo").length;
      await check();
      expect(posts()["1"].status).toBe("online");
      expect(readInbox("ceo").length).toBe(before + 1);
    }
  });

  it("the founder hears when a post is online or failed", async () => {
    for (const [state, status, expected, note] of [["PUBLISHED", "online", "https://threads.example/p1", "is online"],
      ["ERROR", "failed_post", "to copy", "could not be published"]]) {
      t.sent.length = 0;
      fakePostiz([{ id: "p1", state, releaseURL: "https://threads.example/p1", error: "broken" }]);
      waitingPost();
      await postDecision("1", true, "", true);
      await check();
      expect(posts()["1"].status).toBe(status);
      expect((status === "online" ? t.told() : t.sent).some((s) => s.includes(expected))).toBe(true);
      expect(readInbox("ceo").at(-1)!.text).toContain(note);
      t.sent.length = 0;
      await check(); // report only once
      expect(t.sent).toEqual([]);
    }
  });

  it("a post still queued is only reported after waiting", async () => {
    fakePostiz([{ id: "p1", state: "QUEUE" }]);
    waitingPost();
    await postDecision("1", true, "", true);
    await check();
    expect([posts()["1"].status, t.sent]).toEqual(["handed_over", []]);
    updatePost("1", { handed_over: isoLocal(addMinutes(unitNow(), -31)) });
    await check();
    expect(posts()["1"].status).toBe("unclear");
    expect(t.sent.some((s) => s.includes("Postiz shows it as QUEUE") && s.includes("nobody has to sign in to Postiz"))).toBe(true);
    // the shell keeps reading it: no second report while it waits, a report once it is online
    t.sent.length = 0;
    await check();
    expect(t.sent).toEqual([]);
    fakePostiz([{ id: "p1", state: "PUBLISHED", releaseURL: "https://threads.example/late" }]);
    await check();
    expect(posts()["1"].status).toBe("online");
    expect(readInbox("ceo").at(-1)!.text).toContain("is online: https://threads.example/late");
  });

  it("an unclear post is followed for a day, not longer", async () => {
    fakePostiz([{ id: "p1", state: "QUEUE" }]);
    waitingPost();
    await postDecision("1", true, "", true);
    updatePost("1", { status: "unclear", handed_over: isoLocal(addMinutes(unitNow(), -25 * 60)) });
    fakePostiz([{ id: "p1", state: "PUBLISHED", releaseURL: "https://threads.example/old" }]);
    await check();
    expect(posts()["1"].status).toBe("unclear");
  });

  it("a private account is never used", async () => {
    // posts go only to the company accounts, never to the founder's private account
    const calls: unknown[][] = [];
    postizApi.call = async (method, path) => {
      calls.push([method, path]);
      return [{ id: "private", identifier: "threads", profile: "privateaccount", disabled: false }];
    };
    await expect(sendOut("Threads", "Hello")).rejects.toThrow("examplestudio");
    expect(calls).toEqual([["GET", "/integrations"]]); // nothing sent
    await expect(sendOut("Instagram", "Hello")).rejects.toThrow("image");
  });

  it("a Postiz outage keeps checking", async () => {
    fakePostiz();
    waitingPost();
    await postDecision("1", true, "", true);
    postizApi.call = async () => {
      throw new PostizError("path_parts");
    };
    await check();
    expect([posts()["1"].status, t.sent]).toEqual(["handed_over", []]);
    postizApi.call = async () => ({ unexpected: true });
    await check();
    expect(posts()["1"].status).toBe("handed_over");
  });
});

describe("board", () => {
  const ready = (text: string | null) => {
    boardSettings.hour = 0;
    boardModel.assess = async () => text;
  };
  /** The CEO's first block, two days ago: the team has worked long enough for the board. */
  const worked = () => {
    const first = new Date(unitNow().getTime() - 48 * 3600_000);
    mkdirSync(join(paths.logs, "ceo", isoLocal(first, "seconds").slice(0, 19).replace(/[-:]/g, "").replace("T", "-")), { recursive: true });
  };

  it("reports once a day to the founder and the CEO", async () => {
    // the board looks from above, writes to the founder and the CEO, and the CEO answers each proposal
    ready("Situation: stuck.\nProposals:\n1. Another channel.");
    worked();
    const nowTime = unitNow();
    expect(boardDue(nowTime)).toBe(true);
    expect(await boardRound(nowTime)).toBe(true);
    expect(t.told().some((s) => s.startsWith("Board:") && s.includes("Another channel"))).toBe(true);
    const toCeo = readInbox("ceo").at(-1)!.text;
    expect(toCeo).toContain("Another channel");
    expect(toCeo).toContain("yes, no or later");
    expect(boardDue(nowTime)).toBe(false); // once a day
    expect(situation()).toContain("Another channel"); // tomorrow it sees its last report
  });

  it("leaves the team's first day alone", () => {
    // a company set up this morning has nothing yet to judge: the board's first report comes after a day of work
    ready("Situation: nothing yet.");
    const nowTime = unitNow();
    expect(boardDue(nowTime)).toBe(false); // the CEO has not worked yet
    const first = new Date(nowTime.getTime() - 3600_000);
    const id = isoLocal(first, "seconds").slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
    mkdirSync(join(paths.logs, "ceo", id), { recursive: true });
    expect(boardDue(nowTime)).toBe(false);
    expect(boardDue(new Date(first.getTime() + 25 * 3600_000))).toBe(true);
  });

  it("waits for its hour and retries after a failure", async () => {
    ready(null);
    worked();
    const nowTime = unitNow();
    boardSettings.hour = 24;
    expect(boardDue(nowTime)).toBe(false);
    boardSettings.hour = 0;
    writeFileSync(join(paths.state, "PAUSE"), "test\n"); // a paused company has no board either
    expect(boardDue(nowTime)).toBe(false);
    rmSync(join(paths.state, "PAUSE"));
    expect(await boardRound(nowTime)).toBe(false);
    expect(t.told().filter((s) => s.includes("board did not come about today")).length).toBe(1);
    expect(boardDue(nowTime)).toBe(false); // not again right away
    const attempt = join(archiveDir(), localDate(nowTime) + ".attempt");
    const old = (Date.now() - (boardSettings.retryHours + 1) * 3600_000) / 1000;
    utimesSync(attempt, old, old);
    expect(boardDue(nowTime)).toBe(true);
    await boardRound(nowTime);
    expect(t.told().filter((s) => s.includes("board did not come about today")).length).toBe(1); // reported only once
  });

  it("an occasion calls it beside the daily report, once", async () => {
    ready("Situation: done.\nProposals:\n1. Sell now.");
    worked();
    const nowTime = unitNow();
    expect(await boardRound(nowTime)).toBe(true); // the daily report
    expect(boardDue(nowTime)).toBe(false);
    requestBoard("the product cover-tool is done, before it goes to customers");
    expect(boardDue(nowTime)).toBe(true);
    expect(situation()).toContain("## Occasion");
    expect(await boardRound(nowTime)).toBe(true);
    expect(t.told().at(-1)).toContain("Board (the product cover-tool is done, before it goes to customers)");
    expect(readInbox("ceo").at(-1)!.text).toContain("A report of the board because the product cover-tool is done");
    expect(boardDue(nowTime)).toBe(false);
    expect(situation()).not.toContain("## Occasion");
    expect(existsSync(join(archiveDir(), localDate(nowTime) + ".md")), "the daily report stays").toBe(true);
  });

  it("rests while paused", () => {
    ready(null);
    worked();
    const nowTime = unitNow();
    t.config({ board_active: false });
    expect(boardDue(nowTime)).toBe(false);
    t.config({ board_active: true });
    expect(boardDue(nowTime)).toBe(true);
  });

  it("sees the whole company and only reads", async () => {
    deliver("ceo", "sales", "Call three directories today.");
    const text = situation();
    for (const part of ["## Goal", "## The CEO's plans", "## Messages in the team", "Call three directories today.",
      "## What the units delivered", "This is your first report."]) expect(text).toContain(part);
    const views: [string, Record<string, unknown>][] = [];
    outsideModel.question = async (prompt, options = {}) => {
      views.push([prompt, options as Record<string, unknown>]);
      return "ok";
    };
    await boardModel.assess();
    const [prompt, options] = views[0];
    expect(prompt).toContain("Call three directories today.");
    expect(options.folders).toEqual([config().memory, join(t.tmp, "units"), join(t.tmp, "projects")]);
    const tools = new Set(String(options.tools).split(","));
    for (const forbidden of ["Write", "Edit", "Bash", "NotebookEdit"]) expect(tools.has(forbidden)).toBe(false);
  });
});

