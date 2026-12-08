import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { oauth } from "@avs/core";
import { postStates, sendOut, talk, youtubeApi } from "./index.js";
import { titleOf } from "./youtube.js";

describe("videos straight to YouTube", () => {
  let dir: string;
  let video: string;
  let calls: { url: string; json?: unknown; file?: string; token: string }[];
  let answers: ({ status?: number; body?: Record<string, unknown>; location?: string } | Error)[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tpng-youtube-"));
    video = join(dir, "clip.mp4");
    writeFileSync(video, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(40)]));
    calls = [];
    answers = [];
    vi.spyOn(oauth, "account").mockImplementation((id) => (id === "youtube" ? { address: "Soap Works", ended: false } : null));
    vi.spyOn(oauth, "access").mockResolvedValue({ account: "Soap Works", token: "yt-1" });
    vi.spyOn(youtubeApi, "send").mockImplementation(async (url, c) => {
      calls.push({ url, json: c.json, file: c.file, token: c.token });
      const a = answers.shift() ?? { status: 500 };
      if (a instanceof Error) throw a;
      return { status: a.status ?? 200, body: a.body ?? {}, location: a.location ?? null };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("uploads the video public, with the first line as title, and reports it once YouTube processed it", async () => {
    answers = [{ location: "https://www.googleapis.com/upload/1" }, { body: { id: "v1" } }];
    const id = await sendOut("YouTube", "How soap <sets>\n\nFour weeks on a shelf.", null, video, true);
    expect(id).toBe("youtube:v1");
    expect(calls[0].json).toEqual({ snippet: { title: "How soap sets", description: "How soap sets\n\nFour weeks on a shelf." },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false, containsSyntheticMedia: true } });
    expect(calls[1]).toMatchObject({ url: "https://www.googleapis.com/upload/1", file: video, token: "yt-1" });
    const state = async (status: Record<string, string>) => {
      answers = [{ body: { items: [{ id: "v1", status }] } }];
      return (await postStates({ [id]: "2031-01-02T10:00:00" }))[id];
    };
    expect(await state({ uploadStatus: "uploaded", privacyStatus: "public" })).toEqual(["QUEUE", null, null]);
    expect(await state({ uploadStatus: "processed", privacyStatus: "public" })).toEqual(["PUBLISHED", "https://www.youtube.com/watch?v=v1", null]);
    expect((await state({ uploadStatus: "processed", privacyStatus: "private" }))[2]).toContain("keeps the video private");
    expect((await state({ uploadStatus: "rejected", rejectionReason: "duplicate" }))[2]).toContain("duplicate");
  });

  it("says when the answer to an upload got lost, so the video is not sent twice", async () => {
    answers = [{ location: "https://www.googleapis.com/upload/1" }, new Error("cut off")];
    await expect(sendOut("youtube", "Soap", null, video)).rejects.toThrow("look at the channel");
    answers = [{ location: "https://elsewhere.example/upload" }];
    await expect(sendOut("youtube", "Soap", null, video)).rejects.toThrow("no address");
    answers = [{ status: 403, body: { error: { message: "The quota is <a>used up</a>" } } }];
    await expect(sendOut("youtube", "Soap", null, video)).rejects.toThrow("YouTube answers 403: The quota is used up");
  });

  it("reads the channel's newest videos with their numbers", async () => {
    answers = [{ body: { items: [{ contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] } },
      { body: { items: [{ contentDetails: { videoId: "v2" } }, { contentDetails: { videoId: "v1" } }] } },
      { body: { items: [{ id: "v2", snippet: { title: "New", publishedAt: "2031-01-05T10:00:00Z" }, statistics: { viewCount: "12", likeCount: "3" } },
        { id: "v1", snippet: { title: "Old", publishedAt: "2030-01-05T10:00:00Z" }, statistics: {} }] } }];
    expect(await talk("youtube", new Date("2031-01-01T00:00:00Z"))).toEqual([{ platform: "youtube", text: "New", time: "2031-01-05T10:00:00Z",
      link: "https://www.youtube.com/watch?v=v2", comments: [], numbers: { views: 12, likes: 3, comments: 0 } }]);
  });

  it("gives every video a title", () => {
    expect(titleOf("\n\n" + "a".repeat(150))).toHaveLength(100);
    expect(titleOf("!")).toBe("Video");
  });
});
