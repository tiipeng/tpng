import { readFileSync, statSync } from "node:fs";
import { oauth } from "@avs/core";
import { errorAnswer, PostizError, publishing, type OwnPost, type PostState } from "./index.js";

/**
 * Videos straight to the company's YouTube channel, without Postiz, once the founder signed in with YouTube in HQ and
 * chose the channel there. The post's first line is the title, the whole text the description. An upright video of up to
 * three minutes becomes a Short by itself. The post ids are "youtube:<video>".
 */

export const YOUTUBE_PREFIX = "youtube:";
const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";

type Body = Record<string, unknown>;
interface Call { token: string; json?: unknown; file?: string; headers?: Record<string, string> }

/** The calls to YouTube; tests replace them, so no test video ever lands on a real channel. */
export const youtubeApi = {
  async send(url: string, c: Call): Promise<{ status: number; body: Body; location: string | null }> {
    const headers: Record<string, string> = { Authorization: `Bearer ${c.token}`, ...c.headers };
    if (c.json !== undefined) headers["Content-Type"] = "application/json; charset=UTF-8";
    if (c.file) headers["Content-Type"] = "video/mp4";
    const r = await fetch(url, { method: c.file ? "PUT" : c.json !== undefined ? "POST" : "GET", headers,
      body: c.file ? readFileSync(c.file) : c.json !== undefined ? JSON.stringify(c.json) : undefined, signal: AbortSignal.timeout(c.file ? 900_000 : 60_000) });
    let body: Body = {};
    try {
      body = (await r.json()) as Body;
    } catch {
      // the start of an upload answers with its address only
    }
    return { status: r.status, body, location: r.headers.get("location") };
  },
};

async function access(): Promise<string> {
  let token: string | undefined;
  try {
    token = (await oauth.access("youtube"))?.token;
  } catch (e) {
    throw new PostizError((e as Error).message, { cause: e });
  }
  if (!token) throw new PostizError("YouTube is not connected; the founder signs in with YouTube in HQ under Connections");
  return token;
}

async function call(url: string, c: Partial<Call>): Promise<{ body: Body; location: string | null }> {
  const token = c.token ?? await access();
  let r: Awaited<ReturnType<typeof youtubeApi.send>>;
  try {
    r = await youtubeApi.send(url, { ...c, token });
  } catch (e) {
    throw new PostizError(`YouTube is not reachable (${(e as Error).name})`, { cause: e });
  }
  if (r.status === 200 || r.status === 201) return r;
  throw errorAnswer(`YouTube answers ${r.status}: ${String((r.body.error as { message?: unknown } | undefined)?.message ?? "no reason").replace(/<[^>]+>/g, "").slice(0, 200)}`, r.status);
}

/** The company's YouTube channel as HQ shows it, or null when nobody signed in. */
export const youtubeAccount = (): string | null => {
  const a = oauth.account("youtube");
  return a && !a.ended ? a.address ?? "YouTube" : null;
};

/** YouTube takes no angle brackets in title and description, and 5,000 bytes at most. */
function description(text: string): string {
  let out = text.replace(/[<>]/g, "");
  while (Buffer.byteLength(out) > 5000) out = [...out].slice(0, -50).join("");
  return out;
}

/** The title YouTube needs besides the text: its first line, at most 100 characters. */
export function titleOf(text: string): string {
  const title = [...(text.split("\n").find((l) => l.trim()) ?? "").replace(/[<>]/g, "").trim()].slice(0, 100).join("").trim();
  return title.length >= 2 ? title : "Video";
}

/** Uploads a video, public at once, and returns its id. aiMade marks realistic pictures made with AI, as YouTube asks for. */
export async function youtubeSend(text: string, video: string, aiMade: boolean): Promise<string> {
  const start = await call(UPLOAD, { headers: { "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": String(statSync(video).size) },
    json: { snippet: { title: titleOf(text), description: description(text) },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false, containsSyntheticMedia: aiMade } } });
  if (!start.location?.startsWith("https://www.googleapis.com/")) throw new PostizError("YouTube named no address for the upload");
  const address = start.location;
  const token = await access(); // before the upload: a sign-in that ended has sent nothing
  return publishing(async () => {
    const done = await call(address, { file: video, token });
    if (typeof done.body.id !== "string") throw new TypeError("YouTube named no video");
    return YOUTUBE_PREFIX + done.body.id;
  }, "YouTube's answer to the upload got lost; look at the channel before sending the video again");
}

interface Video { id: string; snippet?: { title?: string; publishedAt?: string }; status?: { uploadStatus?: string; privacyStatus?: string; rejectionReason?: string; failureReason?: string };
  statistics?: Record<string, string>; contentDetails?: { relatedPlaylists?: { uploads?: string }; videoId?: string } }
const items = async (path: string, q: Record<string, string>): Promise<Video[]> =>
  ((await call(`${API}/${path}?${new URLSearchParams(q)}`, {})).body.items ?? []) as Video[];
const link = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/** [state, link, error] of uploaded videos, in Postiz's words; nothing when YouTube cannot be read now. */
export async function youtubeStates(ids: string[]): Promise<Record<string, PostState>> {
  const out: Record<string, PostState> = {};
  let found: Video[];
  try {
    found = await items("videos", { part: "status", id: ids.map((x) => x.slice(YOUTUBE_PREFIX.length)).join(",") });
  } catch (e) {
    if (e instanceof PostizError) return out;
    throw e;
  }
  for (const v of found) {
    const s = v.status ?? {};
    out[YOUTUBE_PREFIX + v.id] = s.uploadStatus === "rejected" || s.uploadStatus === "failed"
      ? ["ERROR", null, `YouTube did not take the video (${s.rejectionReason ?? s.failureReason ?? s.uploadStatus})`]
      : s.uploadStatus !== "processed" ? ["QUEUE", null, null]
        : s.privacyStatus === "public" ? ["PUBLISHED", link(v.id), null] : ["ERROR", null, `YouTube keeps the video ${s.privacyStatus ?? "hidden"}: ${link(v.id)}`];
  }
  return out;
}

/** The channel's newest videos since a time with their numbers; comments are not read yet. */
export async function youtubeTalk(since: Date, most: number): Promise<OwnPost[]> {
  const uploads = (await items("channels", { part: "contentDetails", mine: "true" }))[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];
  const ids = (await items("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: String(most) })).map((x) => x.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return [];
  return (await items("videos", { part: "snippet,statistics", id: ids.join(",") }))
    .filter((v) => new Date(v.snippet?.publishedAt ?? 0) >= since)
    .map((v) => ({ platform: "youtube", text: v.snippet?.title ?? "", time: v.snippet?.publishedAt ?? "", link: link(v.id), comments: [],
      numbers: { views: Number(v.statistics?.viewCount ?? 0), likes: Number(v.statistics?.likeCount ?? 0), comments: Number(v.statistics?.commentCount ?? 0) } }));
}
