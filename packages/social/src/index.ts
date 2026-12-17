import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { credentials, instance, paths, readJson, writeJson } from "@avs/core";
import { BLUESKY_IMAGE_MAX, BLUESKY_PREFIX, BLUESKY_TEXT_MAX, BLUESKY_VIDEO_MAX, blueskyAccount, blueskyReply, blueskySend, blueskyStates, blueskyTalk } from "./bluesky.js";
import { PREFIX, metaAccount, metaCovers, metaReply, metaSend, metaStates, metaTalk, metaTalks } from "./meta.js";
import { YOUTUBE_PREFIX, titleOf, youtubeAccount, youtubeSend, youtubeStates, youtubeTalk } from "./youtube.js";

export { youtubeAccount, youtubeApi } from "./youtube.js";
export { BLUESKY_KEY, BLUESKY_SEARCH_MAX, blueskyAccount, blueskyApi, blueskyLogin, blueskySearch, blueskyStore, forgetBlueskySession, type FoundPost } from "./bluesky.js";
export { metaAccount, metaCovers, metaTalks } from "./meta.js";

/**
 * Publishes approved posts through the company's Postiz: one on this Mac (the default) or Postiz Cloud, set in
 * config/instance.json (postiz: url, app, requests_per_hour).
 *
 * Only the shell talks to Postiz, over loopback or https. It takes the key from the keychain; agents never get it. The
 * shell keeps to an hourly budget of calls (Postiz Cloud allows only a few) and reads the channel list at most every
 * ten minutes. Posts go only
 * to the company accounts from config/instance.json (postiz_accounts); other accounts connected in Postiz, such as the
 * founder's private ones, the shell never uses. Threads and Facebook take text with or without an image or video,
 * Instagram only with one (a video becomes a Reel), TikTok and YouTube only with a video. The shell uploads the file to
 * Postiz, Postiz makes it public for the platform.
 *
 * Facebook, Instagram and Threads go straight to Meta instead once the founder signed in with them in HQ (meta.ts).
 * YouTube goes straight to the channel once the founder signed in with it (youtube.ts). Bluesky never goes through Postiz (bluesky.ts).
 */

/** This Mac's own Postiz, as installations had it before the address was configurable. */
export const LOCAL_URL = "http://127.0.0.1:8786/api/public/v1";
/** Postiz Cloud's public API and the app where its users connect channels. */
export const CLOUD_URL = "https://api.postiz.com/public/v1";
export const CLOUD_APP = "https://platform.postiz.com";
/** Calls an hour when the founder set none and Postiz is not on this Mac; Postiz Cloud names 30 to 100. */
export const REMOTE_CALLS_PER_HOUR = 25;

const loopback = (u: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);

/** Whether an address may carry the key: https anywhere, plain http only to this Mac. */
export function safeAddress(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && loopback(u));
  } catch {
    return false;
  }
}

/** The address of the company's Postiz API. */
export function postizUrl(): string {
  const url = (instance.values.postiz?.url ?? LOCAL_URL).replace(/\/+$/, "");
  if (!safeAddress(url)) throw new PostizError("the Postiz address must be https, or http on this Mac");
  return url;
}

/** Where the founder connects channels in Postiz, or null when not set. */
export const postizApp = (): string | null => {
  const app = instance.values.postiz?.app ?? null;
  return app && safeAddress(app) ? app : null;
};

/** Calls an hour the shell makes at most, or null for no limit (Postiz on this Mac). */
export function callsPerHour(): number | null {
  const set = instance.values.postiz?.requests_per_hour;
  if (typeof set === "number" && set >= 1) return Math.floor(set);
  try {
    return loopback(new URL(postizUrl())) ? null : REMOTE_CALLS_PER_HOUR;
  } catch {
    return REMOTE_CALLS_PER_HOUR;
  }
}

/** How often the shell reads the state of handed-over posts: every minute on this Mac, else every ten. */
export const checkSeconds = (): number => (callsPerHour() === null ? 60 : 600);

/** Is Postiz set up for this company: a key and at least one company account. */
export const postizReady = (): boolean => Object.keys(accounts()).length > 0 && Boolean(credentials.get("postiz"));

const callsFile = () => join(paths.state, "postiz_calls.json");

/**
 * Takes one call from the hourly budget, shared by every process of the installation. Reading may use at most 60 %
 * of it, so publishing always finds room. Throws when nothing is left.
 */
export function spendCall(kind: "read" | "write", now = Date.now()): void {
  const limit = callsPerHour();
  if (limit === null) return;
  const hour = readJson<{ t: number; kind: string }[]>(callsFile(), []).filter((c) => now - c.t < 3_600_000);
  const reads = hour.filter((c) => c.kind === "read").length;
  if (hour.length >= limit || (kind === "read" && reads >= Math.max(1, Math.floor(limit * 0.6)))) {
    const free = new Date(Math.min(...hour.map((c) => c.t)) + 3_600_000);
    throw new PostizError(`the hourly budget of ${limit} Postiz calls is used up; free again at ${free.toTimeString().slice(0, 5)}`);
  }
  hour.push({ t: now, kind });
  writeJson(callsFile(), hour);
}
const IDENTS: Record<string, string[]> = { threads: ["threads"], facebook: ["facebook"], instagram: ["instagram-standalone", "instagram"],
  tiktok: ["tiktok", "tiktok-business"], youtube: ["youtube"] };
export const PLATFORMS = ["threads", "facebook", "instagram", "tiktok", "youtube", "bluesky"];
export const NEEDS_IMAGE = ["instagram"];
export const NEEDS_VIDEO = ["tiktok", "youtube"];
const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const MEDIA_TYPES: Record<string, string> = { ...IMAGE_TYPES, ".mp4": "video/mp4" };
export const IMAGE_MAX = 8 * 1024 * 1024; // Instagram's limit
export const VIDEO_MAX = 300 * 1024 * 1024; // within what Instagram, TikTok and YouTube take through their APIs

/**
 * Something did not work with Postiz. The text is for humans and never contains the key. With a cause there was no clear
 * answer: none came, it could not be read, or the server itself failed (5xx).
 */
export class PostizError extends Error {
  override name = "PostizError";
}

/**
 * A post that may be online although nothing says so: it was handed over, and no clear answer came. Nobody sends it
 * again, by hand either, before someone has looked.
 */
export class UnclearError extends PostizError {}

/** An answer that is an error. A server that failed may have done so after it published, so a 5xx is no clear no. */
export const errorAnswer = (text: string, status: number): PostizError => new PostizError(text, status >= 500 ? { cause: status } : undefined);

const NO_CONNECTION = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"];

/** The one call that publishes a post. A clear no stays one, and so does what failed before the platform was reached: no connection, or a file here. lost: what to say when no clear answer came. */
export async function publishing<T>(call: () => Promise<T>, lost?: string): Promise<T> {
  try {
    return await call();
  } catch (e) {
    const cause = e instanceof PostizError ? e.cause : e;
    const first = ((cause as Error | undefined)?.cause ?? cause) as { code?: string; path?: string } | undefined;
    if (!first || first.path || NO_CONNECTION.includes(first.code ?? "")) throw e;
    const { message } = e as Error;
    throw new UnclearError(lost ? `${lost} (${message})` : message, { cause: e });
  }
}

export interface Integration {
  id: string;
  identifier: string;
  disabled: boolean;
  profile?: string;
  name?: string;
}

/** platform → name or profile of the company account in Postiz. */
export const accounts = (): Record<string, string> =>
  Object.fromEntries(Object.entries(instance.values.postiz_accounts ?? {}).filter(([, v]) => v));

const iso = (d: Date) => d.toISOString();

/** The calls to Postiz; tests replace them so no test text ever lands on a real account. */
export const postizApi = {
  async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const key = credentials.get("postiz");
    if (!key) throw new PostizError("the Postiz key is missing");
    let r: Response;
    try {
      r = await fetch(postizUrl() + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { Authorization: key, "Content-Type": "application/json" }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new PostizError(`Postiz is not reachable (${(e as Error).name})`, { cause: e });
    }
    if (!r.ok) throw errorAnswer(`Postiz answers ${r.status}: ${(await r.text()).slice(0, 200)}`, r.status);
    try {
      return await r.json();
    } catch (e) {
      throw new PostizError(`Postiz is not reachable (${(e as Error).name})`, { cause: e });
    }
  },

  /** Uploads an image or video and returns {id, path} for the post; path is public, so the platform can fetch it. */
  async upload(path: string): Promise<{ id: string; path: string }> {
    const key = credentials.get("postiz");
    if (!key) throw new PostizError("the Postiz key is missing");
    const type = MEDIA_TYPES[extname(path).toLowerCase()];
    const form = new FormData();
    form.append("file", new Blob([readFileSync(path)], { type }), basename(path));
    let r: Response;
    try {
      r = await fetch(postizUrl() + "/upload", { method: "POST", body: form, headers: { Authorization: key },
        signal: AbortSignal.timeout(type.startsWith("video/") ? 600_000 : 60_000) });
    } catch (e) {
      throw new PostizError(`image not uploaded (${(e as Error).name})`, { cause: e });
    }
    if (!r.ok) throw new PostizError(`Postiz does not accept the image (${r.status}): ${(await r.text()).slice(0, 200)}`);
    try {
      const reply = (await r.json()) as { id: string; path: string };
      if (!reply.id || !reply.path) throw new TypeError("id or path missing");
      return { id: reply.id, path: reply.path };
    } catch (e) {
      throw new PostizError(`image not uploaded (${(e as Error).name})`, { cause: e });
    }
  },
};

/** A call within the hourly budget: GET reads, everything else writes. */
async function api(method: string, path: string, body?: unknown): Promise<unknown> {
  spendCall(method === "GET" ? "read" : "write");
  return postizApi.call(method, path, body);
}

let channelCache: { at: number; list: Integration[] } | null = null;

/** The channels connected in Postiz, read at most every ten minutes unless fresh. */
export async function channels(fresh = false): Promise<Integration[]> {
  if (!fresh && channelCache && Date.now() - channelCache.at < 600_000) return channelCache.list;
  const list = (await api("GET", "/integrations")) as Integration[];
  if (!Array.isArray(list)) throw new PostizError("Postiz answered unexpectedly");
  channelCache = { at: Date.now(), list };
  return list;
}

export const forgetChannels = (): void => {
  channelCache = null;
};

/** The platform tpng posts to for a Postiz channel kind, or null when it does not post there yet. */
export const platformOf = (identifier: string): string | null =>
  Object.entries(IDENTS).find(([, ids]) => ids.includes(identifier))?.[0] ?? null;

/** One line of HQ's channel list. */
export interface ChannelLine {
  id: string;
  platform: string;
  supported: boolean;
  name: string;
  profile: string;
  disabled: boolean;
  company: boolean;
}

/** Every channel connected in Postiz and whether it is the company's account; the founder assigns them. */
export async function channelLines(fresh = false): Promise<ChannelLine[]> {
  const list = await channels(fresh);
  const own = accounts();
  return list.map((k) => {
    const platform = platformOf(k.identifier);
    const profile = k.profile ?? "";
    return { id: k.id, platform: platform ?? k.identifier, supported: platform !== null, name: k.name ?? profile, profile,
      disabled: Boolean(k.disabled), company: platform !== null && [profile, k.name].includes(own[platform]) };
  });
}

/** platform → the company's account there, however it is connected; nobody is asked for it. */
export const connectedAccounts = (): Record<string, string> => Object.fromEntries(PLATFORMS.map((p) =>
  [p, (p === "bluesky" ? blueskyAccount() : metaAccount(p)) ?? (postizReady() ? accounts()[p] : null)]).filter(([, a]) => a) as [string, string][]);

/** The active Postiz channel of the company account for a platform, or null. Private accounts never count. */
export function companyChannel(platform: string, integrations: Integration[]): Integration | null {
  const account = accounts()[platform];
  if (!account) return null;
  return integrations.find((k) => (IDENTS[platform] ?? []).includes(k.identifier) && !k.disabled
    && [k.profile, k.name].includes(account)) ?? null;
}

/** Reason why an image cannot go into a post, or null. */
export function imageProblem(path: string): string | null {
  const type = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!type) return "an image must be PNG or JPEG";
  if (!existsSync(path) || !statSync(path).isFile()) return `the image ${path} does not exist`;
  if (statSync(path).size > IMAGE_MAX) return "the image is larger than 8 MB";
  const ident = type === "image/png" ? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) : Buffer.from([0xff, 0xd8, 0xff]);
  const head = Buffer.alloc(ident.length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, head, 0, ident.length, 0);
  } finally {
    closeSync(fd);
  }
  return head.equals(ident) ? null : `${basename(path)} is not a PNG or JPEG matching its file ending`;
}

/** Reason why a video cannot go into a post, or null. */
export function videoProblem(path: string): string | null {
  if (extname(path).toLowerCase() !== ".mp4") return "a video must be MP4";
  if (!existsSync(path) || !statSync(path).isFile()) return `the video ${path} does not exist`;
  if (statSync(path).size > VIDEO_MAX) return "the video is larger than 300 MB";
  const head = Buffer.alloc(8);
  const fd = openSync(path, "r");
  try {
    readSync(fd, head, 0, 8, 0);
  } finally {
    closeSync(fd);
  }
  return head.subarray(4, 8).toString("latin1") === "ftyp" ? null : `${basename(path)} is not an MP4 video`;
}

/** Reason why a text does not fit a platform, or null. */
export function textProblem(platform: string, text: string): string | null {
  if (platform !== "bluesky") return null;
  const length = [...new Intl.Segmenter().segment(text)].length;
  return length > BLUESKY_TEXT_MAX ? `Bluesky takes at most ${BLUESKY_TEXT_MAX} characters, links included; this text has ${length}` : null;
}

/** What a platform needs besides text, or null: Instagram an image or video, TikTok and YouTube a video. */
export function mediaProblem(platform: string, image?: string | null, video?: string | null): string | null {
  const title = platform.charAt(0).toUpperCase() + platform.slice(1);
  if (image && video) return "a post takes an image or a video, not both";
  if (NEEDS_VIDEO.includes(platform) && !video) return `${title} needs a video (field video, MP4)`;
  if (NEEDS_IMAGE.includes(platform) && !image && !video) return `${title} needs an image or a video (field image or video)`;
  const cause = (image ? imageProblem(image) : null) ?? (video ? videoProblem(video) : null);
  if (cause || platform !== "bluesky") return cause;
  if (image && statSync(image).size > BLUESKY_IMAGE_MAX) return "Bluesky takes an image of at most 2 MB: make it smaller or save it as JPEG";
  return video && statSync(video).size > BLUESKY_VIDEO_MAX ? "Bluesky takes a video of at most 300 MB" : null;
}

/** What Postiz needs per platform besides the media. */
function settingsFor(platform: string, identifier: string, text: string, video: string | null, aiMade: boolean): Record<string, unknown> {
  if (platform === "instagram") return { __type: identifier, post_type: "post" }; // a video becomes a Reel
  if (platform === "tiktok") {
    return { __type: identifier, privacy_level: "PUBLIC_TO_EVERYONE", duet: false, stitch: false, comment: true, autoAddMusic: "no",
      brand_content_toggle: false, brand_organic_toggle: false, content_posting_method: "DIRECT_POST", video_made_with_ai: aiMade };
  }
  if (platform === "youtube" && video) {
    return { __type: identifier, title: titleOf(text), type: "public", selfDeclaredMadeForKids: "no" };
  }
  return { __type: identifier };
}

const unexpected = (e: unknown) => {
  if (e instanceof PostizError) return e;
  return new PostizError("Postiz answered unexpectedly", { cause: e });
};

/**
 * Hands text and, if given, an image or a video to Postiz right away and returns the post id; publishing happens in
 * Postiz. aiMade marks a video made with AI where the platform asks for it (TikTok). Throws a PostizError when nothing
 * went online, an UnclearError when that is not known.
 */
export async function sendOut(platformName: string, text: string, image?: string | null, video?: string | null, aiMade = false): Promise<string> {
  const platform = platformName.trim().toLowerCase();
  if (!PLATFORMS.includes(platform)) throw new PostizError(`${platform} does not work automatically yet`);
  const cause = textProblem(platform, text) ?? mediaProblem(platform, image, video);
  if (cause) throw new PostizError(cause);
  try {
    if (platform === "bluesky") return await blueskySend(text, image, video);
    if (platform === "youtube" && video && youtubeAccount()) return await youtubeSend(text, video, aiMade);
    if (metaCovers(platform)) return await metaSend(platform, text, image, video);
    const channel = companyChannel(platform, await channels());
    if (!channel) throw new PostizError(`the company account ${accounts()[platform] ?? "(none named)"} for ${platform} is not connected in Postiz`);
    const media = image || video;
    if (media) spendCall("write");
    const images = media ? [await postizApi.upload(media)] : [];
    const settings = settingsFor(platform, channel.identifier, text, video ?? null, aiMade);
    return await publishing(async () => {
      const reply = (await api("POST", "/posts", { type: "now", date: iso(new Date()), shortLink: false, tags: [],
        posts: [{ integration: { id: channel.id }, value: [{ content: text, image: images }], settings }] })) as { postId: string }[];
      if (!reply[0]?.postId) throw new TypeError("postId");
      return reply[0].postId;
    });
  } catch (e) {
    throw unexpected(e);
  }
}

export type PostState = [string, string | null, string | null];

/**
 * [state, link, error text] of handed-over posts {post id: handed over at}, read with one call; a post Postiz does not
 * know is missing from the answer.
 */
export async function postStates(all: Record<string, string>): Promise<Record<string, PostState>> {
  const direct = Object.keys(all).filter((id) => id.startsWith(PREFIX));
  const bluesky = Object.keys(all).filter((id) => id.startsWith(BLUESKY_PREFIX));
  const youtube = Object.keys(all).filter((id) => id.startsWith(YOUTUBE_PREFIX));
  const handed = Object.fromEntries(Object.entries(all).filter(([id]) => ![PREFIX, BLUESKY_PREFIX, YOUTUBE_PREFIX].some((p) => id.startsWith(p))));
  const times = Object.values(handed).map((h) => new Date(h).getTime());
  const own = { ...(direct.length ? await metaStates(direct) : {}), ...(bluesky.length ? await blueskyStates(bluesky) : {}),
    ...(youtube.length ? await youtubeStates(youtube) : {}) };
  if (!times.length) return own;
  const span = new URLSearchParams({ startDate: iso(new Date(Math.min(...times) - 86_400_000)), endDate: iso(new Date(Math.max(...times) + 86_400_000)) });
  try {
    const list = ((await api("GET", "/posts?" + span.toString())) as { posts: Record<string, unknown>[] }).posts;
    const out: Record<string, PostState> = { ...own };
    for (const p of list) {
      if (typeof p.id === "string" && p.id in handed) out[p.id] = [p.state as string, (p.releaseURL as string) ?? null, (p.error as string) ?? null];
    }
    return out;
  } catch (e) {
    throw unexpected(e);
  }
}

/** Something said to the company under one of its posts. target is what an answer goes to; answered: the company already did. */
export interface Comment {
  id: string;
  target: string;
  author: string;
  text: string;
  time: string;
  link: string;
  answered: boolean;
}

/** A post on a company account, whoever wrote it, with what the platform counts (views, likes, comments, shares). */
export interface OwnPost {
  platform: string;
  text: string;
  time: string;
  link: string;
  numbers: Record<string, number>;
  comments: Comment[];
}

/** The platforms where the shell reads what came of the posts and answers comments: connected directly, with the rights for it. YouTube gives only numbers. */
export const talkPlatforms = (): string[] => [...(blueskyAccount() ? ["bluesky"] : []), ...(youtubeAccount() ? ["youtube"] : []), ...["instagram", "facebook", "threads"].filter(metaTalks)];

/** The account's newest posts since a time, at most so many, with their numbers and comments. */
export async function talk(platform: string, since: Date, most = 10): Promise<OwnPost[]> {
  try {
    if (platform === "youtube") return await youtubeTalk(since, most);
    return platform === "bluesky" ? await blueskyTalk(since, most) : await metaTalk(platform, since, most);
  } catch (e) {
    throw e instanceof PostizError ? e : new PostizError(`${platform} answered unexpectedly`, { cause: e });
  }
}

/** Answers a comment (its target) from the company's account. */
export async function replyTo(platform: string, target: string, text: string): Promise<void> {
  const cause = textProblem(platform, text);
  if (cause) throw new PostizError(cause);
  try {
    await (platform === "bluesky" ? blueskyReply(target, text) : metaReply(platform, target, text));
  } catch (e) {
    throw e instanceof PostizError ? e : new PostizError(`${platform} answered unexpectedly`, { cause: e });
  }
}

export type Series = [string, Record<string, number>][];

/**
 * What Postiz measures in views and reactions, read only: [name, [label, {day: value}]]. Only the company accounts and
 * the given posts {name: post id}; other accounts connected in Postiz do not belong to the company.
 */
export async function numbers(posts: Record<string, string>, days = 7): Promise<[string, Series][]> {
  try {
    const integrations = await channels();
    const sources: [string, string][] = [];
    for (const name of Object.keys(accounts())) {
      const k = companyChannel(name, integrations);
      if (k) sources.push([`${name.charAt(0).toUpperCase() + name.slice(1)}, whole account`, `/analytics/${k.id}`]);
    }
    for (const [name, id] of Object.entries(posts)) sources.push([name, `/analytics/post/${id}`]);
    const out: [string, Series][] = [];
    for (const [name, path] of sources) {
      const rows = (await api("GET", `${path}?date=${days}`)) as { label: string; data: { date: string; total: string | number }[] }[];
      out.push([name, rows.map((r) => [r.label, Object.fromEntries(r.data.map((d) => {
        const v = Math.trunc(Number(d.total));
        if (Number.isNaN(v)) throw new TypeError("total");
        return [d.date, v];
      }))])]);
    }
    return out;
  } catch (e) {
    throw unexpected(e);
  }
}
