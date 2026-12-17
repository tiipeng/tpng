import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { promisify } from "node:util";
import { credentials } from "@avs/core";
import { errorAnswer, PostizError, type Comment, type OwnPost, type PostState } from "./index.js";

/**
 * Posts straight to Bluesky, without Postiz, once the founder connected the company's account in HQ with its name and an
 * app password (made in Bluesky for tpng alone, taken back there any time; it cannot change the account). Bluesky takes
 * a post right away; a video goes to its video service first, which the shell waits for. The shell chooses the post's
 * key itself, so a post whose answer got lost is looked up instead of sent twice. Comments and likes
 * are public there and read without signing in.
 *
 * The post ids are "bluesky:<account's DID>/<key>".
 */

export const BLUESKY_KEY = "bluesky";
export const BLUESKY_PREFIX = "bluesky:";
export const BLUESKY_TEXT_MAX = 300;
export const BLUESKY_IMAGE_MAX = 2_000_000;
export const BLUESKY_VIDEO_MAX = 300_000_000;
const HOME = "https://bsky.social";
const VIDEO = "https://video.bsky.app";
const PUBLIC = "https://public.api.bsky.app/xrpc";
const POST = "app.bsky.feed.post";
const WAIT_MS = 3000;
const VIDEO_TRIES = 100; // five minutes

interface Stored { handle: string; did: string; password: string }
interface Session { did: string; handle: string; token: string; server: string }
type Body = Record<string, unknown>;
const SESSION_MS = 60 * 60_000; // Bluesky's sign-ins are limited per day; one serves many searches
let held: { session: Session; at: number } | null = null;

interface Call { json?: unknown; file?: { path: string; type: string }; token?: string }

/** The calls to Bluesky; tests replace them, so no test text ever lands on a real account. */
export const blueskyApi = {
  async send(url: string, c: Call = {}): Promise<{ status: number; body: Body }> {
    const headers: Record<string, string> = c.token ? { Authorization: `Bearer ${c.token}` } : {};
    if (c.json !== undefined) headers["Content-Type"] = "application/json";
    if (c.file) headers["Content-Type"] = c.file.type;
    const body = c.file ? readFileSync(c.file.path) : c.json === undefined ? undefined : JSON.stringify(c.json);
    const r = await fetch(url, { method: body === undefined ? "GET" : "POST", headers, body, signal: AbortSignal.timeout(c.file ? 600_000 : 60_000) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Body };
  },
  wait: (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms)),
  /** Width and height of an image or video, so Bluesky shows it uncropped; null without ffprobe. */
  async size(path: string): Promise<{ width: number; height: number } | null> {
    try {
      const { stdout } = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height:stream_side_data=rotation", "-of", "json", path], { timeout: 20_000 });
      const s = (JSON.parse(stdout) as { streams?: { width?: number; height?: number; side_data_list?: { rotation?: number }[] }[] }).streams?.[0];
      if (!s?.width || !s.height) return null;
      const turned = s.side_data_list?.some((d) => Math.abs(d.rotation ?? 0) % 180 === 90);
      return turned ? { width: s.height, height: s.width } : { width: s.width, height: s.height };
    } catch {
      return null;
    }
  },
};

async function send(url: string, c?: Call): Promise<{ status: number; body: Body }> {
  try {
    return await blueskyApi.send(url, c);
  } catch (e) {
    throw new PostizError(`Bluesky is not reachable (${(e as Error).name})`, { cause: e });
  }
}

const refusal = (r: { status: number; body: Body }) =>
  errorAnswer(`Bluesky answers ${r.status}: ${String(r.body.message ?? r.body.error ?? "no reason").slice(0, 200)}`, r.status);

async function call(url: string, c?: Call): Promise<Body> {
  const r = await send(url, c);
  if (r.status !== 200) throw refusal(r);
  return r.body;
}

/** Signs in with a name (or DID) and an app password; null when Bluesky refuses them. */
export async function blueskyLogin(identifier: string, password: string): Promise<Session | null> {
  const r = await send(`${HOME}/xrpc/com.atproto.server.createSession`, { json: { identifier, password } });
  if (r.status === 401) return null;
  if (r.status !== 200 || typeof r.body.did !== "string" || typeof r.body.accessJwt !== "string") throw refusal(r);
  const services = (r.body.didDoc as { service?: { id?: string; serviceEndpoint?: unknown }[] } | undefined)?.service ?? [];
  const own = services.find((s) => s.id?.endsWith("#atproto_pds"))?.serviceEndpoint;
  return { did: r.body.did, handle: String(r.body.handle ?? identifier), token: r.body.accessJwt,
    server: typeof own === "string" && own.startsWith("https://") ? own.replace(/\/+$/, "") : HOME };
}

function stored(): Stored | null {
  try {
    const s = JSON.parse(credentials.get(BLUESKY_KEY) ?? "null") as Stored | null;
    return s?.did && s.password ? s : null;
  } catch {
    return null;
  }
}

/** Keeps the connected account in the vault. */
export const blueskyStore = (s: Stored): boolean => {
  held = null; // a sign-in of the account before must not search for the new one
  return credentials.store(BLUESKY_KEY, JSON.stringify({ handle: s.handle, did: s.did, password: s.password }));
};

/** The company's Bluesky account as HQ shows it, or null when none is connected. */
export const blueskyAccount = (): string | null => {
  const s = stored();
  return s ? "@" + s.handle : null;
};

/** Links and hashtags in a text, as Bluesky needs them to make them clickable: by their place in bytes. */
export function facets(text: string): Body[] {
  const at = (i: number) => Buffer.byteLength(text.slice(0, i));
  const out: Body[] = [];
  const add = (start: number, what: string, feature: Body) =>
    out.push({ index: { byteStart: at(start), byteEnd: at(start + what.length) }, features: [feature] });
  for (const m of text.matchAll(/https?:\/\/[^\s<>"„“”]+/g)) {
    let uri = m[0].replace(/[.,;:!?'’]+$/, "");
    if (uri.endsWith(")") && !uri.includes("(")) uri = uri.slice(0, -1);
    add(m.index, uri, { $type: "app.bsky.richtext.facet#link", uri });
  }
  for (const m of text.matchAll(/(^|\s)(#(?=[\p{L}\p{N}_]*\p{L})[\p{L}\p{N}_]{1,64})/gu)) {
    add(m.index + m[1].length, m[2], { $type: "app.bsky.richtext.facet#tag", tag: m[2].slice(1) });
  }
  return out;
}

/** A new post key (TID): the time in microseconds and a random clock number, in Bluesky's sortable base 32. */
export function newKey(now = Date.now()): string {
  let n = (BigInt(now) * 1000n << 10n) | BigInt(Math.floor(Math.random() * 1024));
  let out = "";
  for (let i = 0; i < 13; i++, n >>= 5n) out = "234567abcdefghijklmnopqrstuvwxyz"[Number(n & 31n)] + out;
  return out;
}

/** Hands a video to Bluesky's video service and waits until it is ready for the post. */
async function videoBlob(s: Session, path: string): Promise<unknown> {
  const q = new URLSearchParams({ aud: `did:web:${new URL(s.server).hostname}`, lxm: "com.atproto.repo.uploadBlob",
    exp: String(Math.floor(Date.now() / 1000) + 1800) });
  const auth = await call(`${s.server}/xrpc/com.atproto.server.getServiceAuth?${q}`, { token: s.token });
  const up = await send(`${VIDEO}/xrpc/app.bsky.video.uploadVideo?${new URLSearchParams({ did: s.did, name: newKey() + ".mp4" })}`,
    { token: String(auth.token), file: { path, type: "video/mp4" } });
  type Job = { jobId?: string; state?: string; blob?: unknown; error?: string; message?: string };
  let job = (up.body.jobStatus ?? up.body) as Job;
  // a video Bluesky already knows is answered with an error that names its finished job
  if (up.status !== 200 && !job.jobId) throw refusal(up);
  for (let i = 0; i < VIDEO_TRIES; i++) {
    if (job.blob) return job.blob;
    if (i && job.state === "JOB_STATE_FAILED") throw new PostizError(`Bluesky did not take the video: ${(job.message || job.error || "no reason").slice(0, 200)}`);
    if (i) await blueskyApi.wait(WAIT_MS);
    const next = await send(`${VIDEO}/xrpc/app.bsky.video.getJobStatus?${new URLSearchParams({ jobId: job.jobId ?? "" })}`).catch(() => null);
    if (next?.status === 200) job = { jobId: job.jobId, ...(next.body.jobStatus as Job) };
  }
  throw new PostizError("Bluesky did not finish the video within five minutes");
}

async function signIn(): Promise<Session> {
  const a = stored();
  if (!a) throw new PostizError("Bluesky is not connected; the founder connects it in HQ under Connections");
  const s = await blueskyLogin(a.did, a.password);
  if (!s) throw new PostizError("Bluesky no longer accepts the app password; the founder connects Bluesky again in HQ");
  return s;
}

function newRecord(text: string): Body {
  const found = facets(text);
  return { $type: POST, text, createdAt: new Date().toISOString(), ...(found.length ? { facets: found } : {}) };
}

/** Puts a post online under a key of our own; lost when no clear answer came and it may be online all the same. */
async function put(s: Session, record: Body): Promise<{ id: string; lost: boolean }> {
  const rkey = newKey();
  const id = `${BLUESKY_PREFIX}${s.did}/${rkey}`;
  try {
    await call(`${s.server}/xrpc/com.atproto.repo.createRecord`, { token: s.token, json: { repo: s.did, collection: POST, rkey, record } });
    return { id, lost: false };
  } catch (e) {
    if (!(e instanceof PostizError) || !e.cause) throw e;
    return { id, lost: true };
  }
}

/** Publishes a post on the company's account and returns its id. */
export async function blueskySend(text: string, image?: string | null, video?: string | null): Promise<string> {
  const s = await signIn();
  const record = newRecord(text);
  const media = image || video;
  if (media) {
    const size = await blueskyApi.size(media);
    const shape = size ? { aspectRatio: size } : {};
    if (image) {
      const type = extname(image).toLowerCase() === ".png" ? "image/png" : "image/jpeg";
      const { blob } = await call(`${s.server}/xrpc/com.atproto.repo.uploadBlob`, { token: s.token, file: { path: image, type } });
      record.embed = { $type: "app.bsky.embed.images", images: [{ image: blob, alt: "", ...shape }] };
    } else {
      record.embed = { $type: "app.bsky.embed.video", video: await videoBlob(s, media), ...shape };
    }
  }
  // when the answer got lost, the next look asks for the post by its key
  return (await put(s, record)).id;
}

/** [state, link, error] of posts on Bluesky, in Postiz's words; one that cannot be read now is missing. */
export async function blueskyStates(ids: string[]): Promise<Record<string, PostState>> {
  const out: Record<string, PostState> = {};
  for (const id of ids) {
    const [repo, rkey] = id.slice(BLUESKY_PREFIX.length).split("/");
    const r = await send(`${HOME}/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo, collection: POST, rkey })}`).catch(() => null);
    if (r?.status === 200) out[id] = ["PUBLISHED", `https://bsky.app/profile/${repo}/post/${rkey}`, null];
    else if (r?.body.error === "RecordNotFound") out[id] = ["ERROR", null, "Bluesky does not have the post"];
  }
  return out;
}

interface View {
  uri: string;
  cid: string;
  author: { did: string; handle: string };
  record: { text?: string; createdAt?: string; reply?: { root: { uri: string; cid: string } } };
  indexedAt: string;
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
  quoteCount?: number;
}
interface Thread { post?: View; replies?: Thread[] }

const linkOf = (v: View) => `https://bsky.app/profile/${v.author.did}/post/${v.uri.split("/").pop()}`;

/** Answers to the account's own posts and answers, anywhere in a thread; what others say to each other is not ours. */
function commentsIn(t: Thread, did: string): Comment[] {
  const replies = (t.replies ?? []).filter((r): r is Thread & { post: View } => Boolean(r.post?.author));
  const toUs = t.post?.author.did === did ? replies.filter((r) => r.post.author.did !== did) : [];
  return [...toUs.map((r) => ({ id: r.post.uri, target: r.post.uri, author: "@" + r.post.author.handle, text: r.post.record.text ?? "", time: r.post.indexedAt,
    link: linkOf(r.post), answered: (r.replies ?? []).some((x) => x.post?.author?.did === did) })), ...replies.flatMap((r) => commentsIn(r, did))];
}

/** The account's newest posts since a time, with their numbers and comments. */
export async function blueskyTalk(since: Date, most: number): Promise<OwnPost[]> {
  const did = stored()?.did;
  if (!did) return [];
  const feed = (await call(`${PUBLIC}/app.bsky.feed.getAuthorFeed?${new URLSearchParams({ actor: did, filter: "posts_no_replies", limit: "30" })}`))
    .feed as { post: View; reason?: unknown }[];
  const own = feed.filter((f) => !f.reason && f.post.author.did === did && new Date(f.post.indexedAt) >= since).slice(0, most).map((f) => f.post);
  const out: OwnPost[] = [];
  for (const p of own) {
    const thread = p.replyCount ? (await call(`${PUBLIC}/app.bsky.feed.getPostThread?${new URLSearchParams({ uri: p.uri, depth: "10" })}`)).thread as Thread : {};
    out.push({ platform: "bluesky", text: p.record.text ?? "", time: p.indexedAt, link: linkOf(p), comments: commentsIn(thread, did),
      numbers: { likes: p.likeCount ?? 0, comments: p.replyCount ?? 0, shares: (p.repostCount ?? 0) + (p.quoteCount ?? 0) } });
  }
  return out;
}

/** A post found by a search, in the words an agent reads. */
export interface FoundPost { author: string; name: string; text: string; time: string; link: string; replies: number; likes: number; reposts: number }

export const BLUESKY_SEARCH_MAX = 50;

/** Searches all of Bluesky as the company's account: Bluesky answers searches only to a signed-in account. */
export async function blueskySearch(query: string, o: { limit?: number; sort?: "latest" | "top"; since?: string; lang?: string } = {}): Promise<FoundPost[]> {
  const q = new URLSearchParams({ q: query, limit: String(Math.max(1, Math.min(BLUESKY_SEARCH_MAX, o.limit ?? 25))), sort: o.sort ?? "latest" });
  if (o.since) q.set("since", new Date(o.since).toISOString());
  if (o.lang) q.set("lang", o.lang);
  for (let fresh = false; ; fresh = true) {
    if (fresh || !held || Date.now() - held.at > SESSION_MS) held = { session: await signIn(), at: Date.now() };
    const r = await send(`${held.session.server}/xrpc/app.bsky.feed.searchPosts?${q}`, { token: held.session.token });
    // an expired sign-in is answered with 400 or 401; once more with a new one
    if (!fresh && (r.status === 401 || /expired/i.test(String(r.body.error ?? "")))) continue;
    if (r.status !== 200) throw refusal(r);
    return ((r.body.posts ?? []) as (View & { author: { displayName?: string } })[]).map((p) => ({ author: "@" + p.author.handle,
      name: p.author.displayName ?? "", text: p.record.text ?? "", time: p.record.createdAt ?? p.indexedAt, link: linkOf(p),
      replies: p.replyCount ?? 0, likes: p.likeCount ?? 0, reposts: (p.repostCount ?? 0) + (p.quoteCount ?? 0) }));
  }
}

/** Forgets the held sign-in; for tests and after the founder connects another account. */
export const forgetBlueskySession = (): void => {
  held = null;
};

/** Answers a comment from the company's account. */
export async function blueskyReply(uri: string, text: string): Promise<void> {
  const s = await signIn();
  const to = ((await call(`${PUBLIC}/app.bsky.feed.getPosts?${new URLSearchParams({ uris: uri })}`)).posts as View[])[0];
  if (!to) throw new PostizError("the comment is no longer there");
  const parent = { uri: to.uri, cid: to.cid };
  const r = await put(s, { ...newRecord(text), reply: { root: to.record.reply?.root ?? parent, parent } });
  if (r.lost && (await blueskyStates([r.id]))[r.id]?.[0] !== "PUBLISHED") throw new PostizError("Bluesky is not reachable; whether the answer is online is open");
}
