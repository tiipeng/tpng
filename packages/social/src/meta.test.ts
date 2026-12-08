import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { oauth } from "@avs/core";
import { metaApi } from "./meta.js";
import { postizApi, postStates, PostizError, replyTo, sendOut, talk, talkPlatforms } from "./index.js";

// Posts straight to Meta once the founder signed in with Facebook and Threads; Postiz is not asked.

describe("posting through Meta", () => {
  const savedPostiz = { ...postizApi };
  let dir: string;
  let calls: { url: string; form: Record<string, string>; file?: string; raw?: Record<string, string> }[];
  let answers: Record<string, Record<string, unknown>>;
  let signedIn: Record<string, boolean>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tpng-meta-"));
    calls = [];
    answers = {};
    signedIn = { facebook: true, threads: true };
    vi.spyOn(oauth, "account").mockImplementation((id) => {
      if (!signedIn[id]) return null;
      return id === "threads" ? { address: "@soapworks", ended: false }
        : { address: "Soap Works", ended: false, details: [{ id: "p1", name: "Soap Works", instagram: "soapworks" }] };
    });
    vi.spyOn(oauth, "access").mockImplementation(async (id) => (id === "threads" ? { account: "@soapworks", token: "th-token", extra: { id: "7" } }
      : { account: "Soap Works", token: "user", extra: [{ id: "p1", name: "Soap Works", token: "page-token", instagram: { id: "ig1", username: "soapworks" } }] }));
    vi.spyOn(oauth, "end").mockImplementation(() => undefined);
    vi.spyOn(metaApi, "send").mockImplementation(async (url, c) => {
      calls.push({ url, form: c.form ?? {}, file: c.file?.path, raw: c.raw?.headers });
      const hit = Object.keys(answers).find((k) => url.includes(k));
      return { status: hit ? 200 : 500, body: hit ? answers[hit] : { error: { message: "unknown call" } } };
    });
    postizApi.call = async () => {
      throw new PostizError("Postiz must not be asked");
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(postizApi, savedPostiz);
    rmSync(dir, { recursive: true, force: true });
  });

  const png = () => {
    const path = join(dir, "a.png");
    writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
    return path;
  };

  it("posts on the company's Page right away, with the Page's own access", async () => {
    answers = { "/p1/feed": { id: "p1_99" } };
    expect(await sendOut("Facebook", "Fresh soap")).toBe("meta:facebook:p1_99");
    expect(calls[0].form).toEqual({ access_token: "page-token", message: "Fresh soap" });
    answers = { "/p1_99": { permalink_url: "https://www.facebook.com/p1/posts/99" } };
    expect(await postStates({ "meta:facebook:p1_99": "2026-01-02T10:00:00" })).toEqual({
      "meta:facebook:p1_99": ["PUBLISHED", "https://www.facebook.com/p1/posts/99", null] });
  });

  it("gives Instagram an image by the address of an unpublished Page photo and publishes the container on the next look", async () => {
    answers = { "/p1/photos": { id: "ph1" }, "/ph1": { images: [{ source: "https://cdn.example.com/small.jpg", width: 320 },
      { source: "https://cdn.example.com/big.jpg", width: 1080 }] }, "/ig1/media": { id: "c1" } };
    expect(await sendOut("instagram", "Look", png())).toBe("meta:instagram:c1");
    expect(calls[0]).toMatchObject({ form: { published: "false", temporary: "true" }, file: join(dir, "a.png") });
    expect(calls[2].form).toEqual({ image_url: "https://cdn.example.com/big.jpg", caption: "Look", access_token: "page-token" });
    answers = { "/c1": { status_code: "IN_PROGRESS" } };
    expect(await postStates({ "meta:instagram:c1": "2026-01-02T10:00:00" })).toEqual({ "meta:instagram:c1": ["QUEUE", null, null] });
    answers = { "/c1": { status_code: "FINISHED" }, "/ig1/media_publish": { id: "m1" }, "/m1": { permalink: "https://www.instagram.com/p/x/" } };
    expect(await postStates({ "meta:instagram:c1": "2026-01-02T10:00:00" })).toEqual({
      "meta:instagram:c1": ["PUBLISHED", "https://www.instagram.com/p/x/", null] });
  });

  it("asks again when Meta cannot be reached while publishing: the post may be online all the same", async () => {
    const send = metaApi.send;
    answers = { "/c1": { status_code: "FINISHED" } };
    metaApi.send = async (url, c) => {
      if (url.endsWith("/media_publish")) throw new TypeError("fetch failed");
      return send(url, c);
    };
    expect((await postStates({ "meta:instagram:c1": "2026-01-02T10:00:00" }))["meta:instagram:c1"]?.[0]).not.toBe("ERROR");
    answers = { "/c1": { status_code: "PUBLISHED" } };
    expect((await postStates({ "meta:instagram:c1": "2026-01-02T10:00:00" }))["meta:instagram:c1"][0]).toBe("PUBLISHED");
    metaApi.send = send;
  });

  it("uploads a Reel to Instagram directly", async () => {
    const video = join(dir, "v.mp4");
    writeFileSync(video, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(20)]));
    answers = { "/ig1/media": { id: "c2", uri: "https://rupload.facebook.com/x" }, "rupload.facebook.com/ig-api-upload/v26.0/c2": { success: true } };
    expect(await sendOut("instagram", "Reel", null, video)).toBe("meta:instagram:c2");
    expect(calls[0].form).toMatchObject({ media_type: "REELS", upload_type: "resumable" });
    expect(calls[1].raw).toEqual({ Authorization: "OAuth page-token", offset: "0", file_size: "32" });
  });

  it("posts to Threads as the signed-in account and reports Meta's refusal as the post's error", async () => {
    answers = { "/7/threads": { id: "t1" } };
    expect(await sendOut("threads", "Hello")).toBe("meta:threads:t1");
    expect(calls[0].form).toEqual({ media_type: "TEXT", text: "Hello", access_token: "th-token" });
    answers = { "/t1": { status: "FINISHED" } };
    const s = await postStates({ "meta:threads:t1": "2026-01-02T10:00:00" });
    expect(s["meta:threads:t1"]).toEqual(["ERROR", null, "Threads answers 500: unknown call"]);
  });

  it("reads comments only with the rights for it, and what came after an answer is new again", async () => {
    const allowed = vi.spyOn(oauth, "allows").mockReturnValue(false);
    expect(talkPlatforms()).toEqual([]);
    allowed.mockReturnValue(true);
    expect(talkPlatforms()).toEqual(["instagram", "facebook", "threads"]);
    const said = (id: string, username: string, text: string, minute: number) => ({ id, username, text, timestamp: `2031-01-02T10:0${minute}:00+0000` });
    answers = { "/ig1/media": { data: [{ id: "m1", caption: "Soap", permalink: "https://www.instagram.com/p/x/", timestamp: "2031-01-02T09:00:00+0000", like_count: 3,
      comments_count: 4, comments: { data: [{ ...said("c1", "ann", "Price?", 1), replies: { data: [said("c4", "ann", "Thanks, shipping?", 4), said("c3", "soapworks", "9 euros", 3),
        said("c2", "bob", "Same question", 2)] } }] } }, { id: "m0", timestamp: "2030-01-01T09:00:00+0000" }] }, "/m1/insights": { data: [{ name: "views", values: [{ value: 120 }] }] } };
    const list = await talk("instagram", new Date("2031-01-01"));
    expect(list.length).toBe(1);
    expect(list[0].numbers).toEqual({ views: 120, likes: 3, comments: 4 });
    expect(list[0].comments.map((c) => [c.id, c.target, c.answered])).toEqual([["c1", "c1", true], ["c4", "c1", false]]);
    answers = { "/c1/replies": { id: "c5" } };
    await replyTo("instagram", "c1", "Free from 20 euros");
    expect(calls.at(-1)!.form).toEqual({ message: "Free from 20 euros", access_token: "page-token" });
  });

  it("reads and answers on Threads and Facebook", async () => {
    vi.spyOn(metaApi, "wait").mockResolvedValue(undefined);
    const time = "2031-01-02T10:00:00+0000";
    answers = { "/7/threads": { data: [{ id: "t1", text: "Soap", timestamp: time, permalink: "https://www.threads.net/t1" }] },
      "/t1/conversation": { data: [{ id: "r1", username: "ann", text: "Price?", timestamp: time, replied_to: { id: "t1" } },
        { id: "r2", username: "soapworks", is_reply_owned_by_me: true, replied_to: { id: "r1" } }, { id: "r3", username: "bob", text: "Hi Ann", timestamp: time, replied_to: { id: "r1" } }] } };
    const [t] = await talk("threads", new Date("2031-01-01"));
    expect([t.numbers, t.comments.map((c) => [c.id, c.answered])]).toEqual([{}, [["r1", true]]]);
    answers = { "/7/threads_publish": { id: "x" }, "/7/threads": { id: "n1" }, "/n1": { status: "FINISHED" } };
    await replyTo("threads", "r1", "Hello");
    expect(calls.find((c) => c.form.reply_to_id)?.form).toMatchObject({ reply_to_id: "r1", text: "Hello" });
    expect(calls.at(-1)!.form.creation_id).toBe("n1");
    answers = { "/p1/posts": { data: [{ id: "f1", message: "Soap", created_time: time, permalink_url: "https://www.facebook.com/f1", reactions: { summary: { total_count: 2 } },
      comments: { summary: { total_count: 1 }, data: [{ id: "q1", message: "Price?", created_time: time, from: { id: "9", name: "Ann" } }] } }] } };
    const [f] = await talk("facebook", new Date("2031-01-01"));
    expect([f.numbers, f.comments.map((c) => [c.author, c.answered])]).toEqual([{ likes: 2, comments: 1, shares: 0 }, [["Ann", false]]]);
  });

  it("ends the sign-in when Meta no longer accepts the access, and leaves other platforms to Postiz", async () => {
    vi.mocked(metaApi.send).mockResolvedValueOnce({ status: 400, body: { error: { message: "Session has expired", code: 190 } } });
    await expect(sendOut("facebook", "x")).rejects.toThrow("Session has expired");
    expect(oauth.end).toHaveBeenCalledWith("facebook");
    signedIn = {};
    await expect(sendOut("facebook", "x")).rejects.toThrow("Postiz must not be asked");
  });
});
