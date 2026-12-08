import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials } from "@avs/core";
import { blueskyApi, facets, newKey } from "./bluesky.js";
import { mediaProblem, postStates, replyTo, sendOut, talk } from "./index.js";

describe("posting on Bluesky", () => {
  let dir: string;
  let calls: { url: string; json?: unknown; file?: string; token?: string }[];
  let answers: Record<string, { status?: number; body: Record<string, unknown> } | Error>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tpng-bluesky-"));
    calls = [];
    answers = {
      createSession: { body: { did: "did:plc:soap", handle: "soapworks.bsky.social", accessJwt: "jwt-1",
        didDoc: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://soap.host.example" }] } } },
      createRecord: { body: { uri: "at://x" } },
    };
    vi.spyOn(credentials, "get").mockImplementation((name) => (name === "bluesky"
      ? JSON.stringify({ handle: "soapworks.bsky.social", did: "did:plc:soap", password: "abcd-efgh-ijkl-mnop" }) : null));
    vi.spyOn(blueskyApi, "wait").mockResolvedValue(undefined);
    vi.spyOn(blueskyApi, "size").mockResolvedValue({ width: 9, height: 16 });
    vi.spyOn(blueskyApi, "send").mockImplementation(async (url, c) => {
      calls.push({ url, json: c?.json, file: c?.file?.path, token: c?.token });
      const a = answers[Object.keys(answers).find((k) => url.includes(k)) ?? ""];
      if (a instanceof Error) throw a;
      return { status: a ? a.status ?? 200 : 500, body: a?.body ?? {} };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  const record = () => (calls.find((c) => c.url.includes("createRecord"))?.json as { record: Record<string, unknown> }).record;
  const file = (name: string, head: Buffer, size = 40) => {
    writeFileSync(join(dir, name), Buffer.concat([head, Buffer.alloc(size)]));
    return join(dir, name);
  };
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42")]);

  it("posts on the account's own server and reads back whether it is online", async () => {
    const id = await sendOut("Bluesky", "Fresh soap");
    expect(id).toMatch(/^bluesky:did:plc:soap\/[2-7a-z]{13}$/);
    expect(calls[1]).toMatchObject({ url: "https://soap.host.example/xrpc/com.atproto.repo.createRecord", token: "jwt-1" });
    expect(record()).toMatchObject({ text: "Fresh soap" });
    answers = { getRecord: { body: { uri: "at://x" } } };
    expect((await postStates({ [id]: "2031-01-02T10:00:00" }))[id]).toEqual(["PUBLISHED", `https://bsky.app/profile/${id.slice(8).replace("/", "/post/")}`, null]);
  });

  it("looks a post up when its answer got lost, and reports a refusal at once", async () => {
    answers.createRecord = new TypeError("fetch failed");
    const id = await sendOut("bluesky", "x");
    answers = { getRecord: new TypeError("fetch failed") };
    expect(await postStates({ [id]: "2031-01-02T10:00:00" })).toEqual({});
    answers = { getRecord: { status: 400, body: { error: "RecordNotFound" } } };
    expect((await postStates({ [id]: "2031-01-02T10:00:00" }))[id][0]).toBe("ERROR");
    answers = { createSession: { status: 401, body: {} } };
    await expect(sendOut("bluesky", "x")).rejects.toThrow("no longer accepts the app password");
  });

  it("takes an image with its shape, and a video once Bluesky has processed it", async () => {
    answers.uploadBlob = { body: { blob: { ref: "b1" } } };
    await sendOut("bluesky", "Look", file("a.png", PNG));
    expect(record().embed).toEqual({ $type: "app.bsky.embed.images", images: [{ image: { ref: "b1" }, alt: "", aspectRatio: { width: 9, height: 16 } }] });
    calls = [];
    answers = { createSession: answers.createSession, createRecord: answers.createRecord, getServiceAuth: { body: { token: "video-1" } },
      uploadVideo: { status: 409, body: { jobId: "j1", error: "already_exists", state: "JOB_STATE_FAILED" } },
      getJobStatus: { body: { jobStatus: { jobId: "j1", state: "JOB_STATE_COMPLETED", blob: { ref: "v1" } } } } };
    await sendOut("bluesky", "Watch", null, file("v.mp4", MP4));
    expect(calls[1].url).toContain("aud=did%3Aweb%3Asoap.host.example&lxm=com.atproto.repo.uploadBlob");
    expect(calls[2].token).toBe("video-1");
    expect(record().embed).toEqual({ $type: "app.bsky.embed.video", video: { ref: "v1" }, aspectRatio: { width: 9, height: 16 } });
    calls = [];
    answers.getJobStatus = { body: { jobStatus: { jobId: "j1", state: "JOB_STATE_FAILED", message: "too long" } } };
    await expect(sendOut("bluesky", "Watch", null, join(dir, "v.mp4"))).rejects.toThrow("did not take the video: too long");
    expect(calls.some((c) => c.url.includes("createRecord"))).toBe(false);
  });

  it("refuses what Bluesky would refuse before anything goes out", async () => {
    await expect(sendOut("bluesky", "a".repeat(301))).rejects.toThrow("at most 300 characters");
    expect(mediaProblem("bluesky", file("big.png", PNG, 2_000_000))).toContain("at most 2 MB");
    expect(calls).toEqual([]);
    await sendOut("bluesky", "👩‍🚀".repeat(300)); // counted as people see them
  });

  it("reads what people say to the account, not to each other, and answers under it", async () => {
    const post = (key: string, who: string, text: string) => ({ uri: `at://${who}/app.bsky.feed.post/${key}`, cid: "c-" + key, author: { did: who, handle: who + ".example" },
      record: { text, reply: { root: { uri: "at://root", cid: "c-root" } } }, indexedAt: "2031-01-02T10:00:00Z", likeCount: 4, replyCount: 5, repostCount: 1 });
    const us = "did:plc:soap";
    answers.getAuthorFeed = { body: { feed: [{ post: post("p1", us, "Fresh soap") }, { post: post("p2", "other", "not ours"), reason: {} }] } };
    answers.getPostThread = { body: { thread: { post: post("p1", us, "Fresh soap"), replies: [
      { post: post("a", "ann", "Price?"), replies: [{ post: post("a1", us, "9 euros"), replies: [{ post: post("a2", "ann", "And shipping?") }] }] },
      { post: post("b", "bob", "Nice"), replies: [{ post: post("b1", "ann", "I agree, Bob") }] }, { notFound: true }] } } };
    const [p] = await talk("bluesky", new Date("2031-01-01"));
    expect(p.numbers).toEqual({ likes: 4, comments: 5, shares: 1 });
    expect(p.comments.map((c) => [c.author, c.text, c.answered])).toEqual([["@ann.example", "Price?", true], ["@bob.example", "Nice", false], ["@ann.example", "And shipping?", false]]);
    answers.getPosts = { body: { posts: [post("a2", "ann", "And shipping?")] } };
    await replyTo("bluesky", p.comments[2].target, "Free from 20 euros");
    expect(record()).toMatchObject({ text: "Free from 20 euros", reply: { root: { uri: "at://root", cid: "c-root" }, parent: { cid: "c-a2" } } });
    answers.createRecord = new TypeError("fetch failed");
    answers.getRecord = { status: 400, body: { error: "RecordNotFound" } };
    await expect(replyTo("bluesky", "at://x", "again")).rejects.toThrow("not reachable");
  });

  it("marks links and hashtags by their place in bytes", () => {
    const text = "Schön 🧼 https://soap.example/a. #Seife #1 (https://soap.example)";
    const bytes = Buffer.from(text);
    const found = facets(text) as { index: { byteStart: number; byteEnd: number }; features: Record<string, string>[] }[];
    expect(found.map((f) => bytes.subarray(f.index.byteStart, f.index.byteEnd).toString())).toEqual(["https://soap.example/a", "https://soap.example", "#Seife"]);
    expect(found[2].features[0].tag).toBe("Seife");
    expect(newKey(1_000) < newKey(2_000)).toBe(true);
  });
});
