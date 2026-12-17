import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { GRAPH, THREADS_GRAPH, oauth, type MetaPage } from "@avs/core";
import { errorAnswer, PostizError, publishing, type Comment, type OwnPost, type PostState } from "./index.js";

/**
 * Posts straight to Meta, without Postiz, once the founder signed in in HQ: with Facebook for the company's Page and the
 * Instagram account linked to it, with Threads for the Threads account. The founder chooses the Page at the sign-in
 * itself; with several Pages shared, the first is the company's.
 *
 * Facebook takes the text, image or video right away. Instagram and Threads take a container first and publish it once
 * they have fetched the media; the shell publishes it on its next look at the post (postStates). Instagram and Threads
 * fetch an image only by a public address: the shell puts it on the company's Page unpublished, for a day, and gives
 * them that address. A video goes to Instagram by direct upload; Threads gets none yet.
 *
 * The post ids carry the platform: "meta:facebook:<post>", "meta:instagram:<container>", "meta:threads:<container>".
 */

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const typeOf = (path: string) => IMAGE_TYPES[extname(path).toLowerCase()] ?? "video/mp4";
const VIDEO_GRAPH = GRAPH.replace("graph.facebook.com", "graph-video.facebook.com");

export const PREFIX = "meta:";

/** What the sign-in must allow so the shell reads comments and answers them. */
export const TALK_RIGHTS = { facebook: ["pages_read_user_content", "pages_manage_engagement"], instagram: ["instagram_manage_comments"],
  threads: ["threads_read_replies", "threads_manage_replies"] };

interface Call {
  method?: "GET" | "POST";
  form?: Record<string, string>;
  file?: { field: string; path: string };
  raw?: { path: string; headers: Record<string, string> };
}

/** The calls to Meta; tests replace them, so no test text ever lands on a real account. */
export const metaApi = {
  wait: (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms)),
  async send(url: string, c: Call): Promise<{ status: number; body: Record<string, unknown> }> {
    const method = c.method ?? "POST";
    let body: Buffer | FormData | URLSearchParams | undefined;
    let headers: Record<string, string> = {};
    if (c.raw) {
      body = readFileSync(c.raw.path);
      headers = c.raw.headers;
    } else if (method === "GET") {
      url += (url.includes("?") ? "&" : "?") + new URLSearchParams(c.form ?? {}).toString();
    } else if (c.file) {
      const f = new FormData();
      for (const [k, v] of Object.entries(c.form ?? {})) f.append(k, v);
      f.append(c.file.field, new Blob([readFileSync(c.file.path)], { type: typeOf(c.file.path) }), basename(c.file.path));
      body = f;
    } else {
      body = new URLSearchParams(c.form ?? {});
    }
    const r = await fetch(url, { method, body, headers, signal: AbortSignal.timeout(c.file || c.raw ? 600_000 : 60_000) });
    let answer: Record<string, unknown> = {};
    try {
      answer = (await r.json()) as Record<string, unknown>;
    } catch {
      // an answer without JSON only has its status
    }
    return { status: r.status, body: answer };
  },
};

/** One call; an error of Meta becomes a sentence. An ended access (code 190) ends the sign-in, so HQ asks for a new one. */
async function call(provider: "facebook" | "threads", url: string, c: Call): Promise<Record<string, unknown>> {
  let r: { status: number; body: Record<string, unknown> };
  try {
    r = await metaApi.send(url, c);
  } catch (e) {
    throw new PostizError(`Meta is not reachable (${(e as Error).name})`, { cause: e });
  }
  const error = r.body.error as { message?: unknown; code?: unknown } | undefined;
  if (r.status === 200 && !error) return r.body;
  if (error?.code === 190) oauth.end(provider);
  const name = provider === "threads" ? "Threads" : "Meta";
  throw errorAnswer(`${name} answers ${r.status}: ${String(error?.message ?? "no reason").slice(0, 200)}`, r.status);
}

const live = (provider: string): boolean => {
  const a = oauth.account(provider);
  return Boolean(a && !a.ended);
};
const sharedPages = (): { id: string; name: string; instagram: string | null }[] => {
  const d = oauth.account("facebook")?.details;
  return Array.isArray(d) ? d as { id: string; name: string; instagram: string | null }[] : [];
};

/** The company's account on a platform through Meta, as HQ shows it, or null when Meta does not post there. */
export function metaAccount(platform: string): string | null {
  if (platform === "threads") return live("threads") ? oauth.account("threads")?.address ?? "Threads" : null;
  if (!live("facebook")) return null;
  const page = sharedPages()[0];
  if (platform === "facebook") return page?.name ?? null;
  if (platform === "instagram") return page?.instagram ? "@" + page.instagram : null;
  return null;
}

/** Whether posts for a platform go straight to Meta. */
export const metaCovers = (platform: string): boolean => metaAccount(platform) !== null;

async function access(provider: "facebook" | "threads") {
  try {
    const a = await oauth.access(provider);
    if (!a) throw new PostizError(`the ${provider === "threads" ? "Threads" : "Facebook"} sign-in has ended; the founder signs in again in HQ`);
    return a;
  } catch (e) {
    if (e instanceof PostizError) throw e;
    throw new PostizError((e as Error).message, { cause: e });
  }
}

async function companyPage(): Promise<MetaPage> {
  const pages = (await access("facebook")).extra as MetaPage[] | undefined;
  if (!pages?.[0]) throw new PostizError("no Facebook Page was shared at the sign-in");
  return pages[0];
}

/** A public address of an image, by putting it on the company's Page unpublished; Meta deletes it after a day. */
async function hostedImage(page: MetaPage, image: string): Promise<string> {
  const photo = await call("facebook", `${GRAPH}/${page.id}/photos`, { form: { published: "false", temporary: "true", access_token: page.token },
    file: { field: "source", path: image } });
  const read = await call("facebook", `${GRAPH}/${String(photo.id)}`, { method: "GET", form: { fields: "images", access_token: page.token } });
  const best = ((read.images as { source?: string; width?: number }[] | undefined) ?? []).sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.source;
  if (!best) throw new PostizError("Facebook gave no address for the image");
  return best;
}

/** Hands a post to Meta and returns its id. */
export async function metaSend(platform: string, text: string, image?: string | null, video?: string | null): Promise<string> {
  if (platform === "threads") {
    const a = await access("threads");
    const user = (a.extra as { id?: string } | undefined)?.id ?? "me";
    if (video) throw new PostizError("Threads takes a video only by a public address, which tpng cannot give yet");
    let form: Record<string, string> = { media_type: "TEXT", text };
    if (image) {
      if (!live("facebook")) throw new PostizError("Threads takes an image only by a public address: sign in with Facebook too, so tpng can give one");
      form = { media_type: "IMAGE", image_url: await hostedImage(await companyPage(), image), text };
    }
    const c = await call("threads", `${THREADS_GRAPH}/${user}/threads`, { form: { ...form, access_token: a.token } });
    return `${PREFIX}threads:${String(c.id)}`;
  }
  const page = await companyPage();
  if (platform === "facebook") {
    const form = { access_token: page.token };
    const r = await publishing(() => image ? call("facebook", `${GRAPH}/${page.id}/photos`, { form: { ...form, caption: text }, file: { field: "source", path: image } })
      : video ? call("facebook", `${VIDEO_GRAPH}/${page.id}/videos`, { form: { ...form, description: text }, file: { field: "source", path: video } })
        : call("facebook", `${GRAPH}/${page.id}/feed`, { form: { ...form, message: text } }));
    return `${PREFIX}facebook:${String(r.post_id ?? r.id)}`;
  }
  if (platform !== "instagram") throw new PostizError(`${platform} does not go through Meta`);
  if (!page.instagram) throw new PostizError("no Instagram professional account is linked to the company's Facebook Page");
  const media = `${GRAPH}/${page.instagram.id}/media`;
  if (video) {
    // a Reel by direct upload: the container first, then the file to Meta's upload address
    const c = await call("facebook", media, { form: { media_type: "REELS", upload_type: "resumable", caption: text, access_token: page.token } });
    await call("facebook", `https://rupload.facebook.com/ig-api-upload/${GRAPH.split("/").pop()}/${String(c.id)}`,
      { raw: { path: video, headers: { Authorization: `OAuth ${page.token}`, offset: "0", file_size: String(statSync(video).size) } } });
    return `${PREFIX}instagram:${String(c.id)}`;
  }
  const c = await call("facebook", media, { form: { image_url: await hostedImage(page, image ?? ""), caption: text, access_token: page.token } });
  return `${PREFIX}instagram:${String(c.id)}`;
}

/** Publishes a container Meta has finished; a refusal is the post's error, not a failed look. */
async function publish(provider: "facebook" | "threads", url: string, creation: string, token: string, permalink: (id: string) => Promise<string | null>,
  fallback: string): Promise<PostState> {
  let id: string;
  try {
    id = String((await call(provider, url, { form: { creation_id: creation, access_token: token } })).id);
  } catch (e) {
    // no clear answer: it may have published all the same, so the next look asks for the state again
    if (!(e instanceof PostizError) || e.cause) throw e;
    return ["ERROR", null, e.message];
  }
  return ["PUBLISHED", (await permalink(id).catch(() => null)) ?? fallback, null];
}

/** [state, link, error] of posts handed to Meta, in Postiz's words; one that cannot be read now is missing. */
export async function metaStates(ids: string[]): Promise<Record<string, PostState>> {
  const out: Record<string, PostState> = {};
  for (const full of ids) {
    const [, platform, ref] = full.split(":");
    try {
      if (platform === "facebook") {
        const page = await companyPage();
        const r = await call("facebook", `${GRAPH}/${ref}`, { method: "GET", form: { fields: "permalink_url", access_token: page.token } }).catch(() => ({}));
        const link = String((r as { permalink_url?: string }).permalink_url ?? `https://www.facebook.com/${ref}`);
        out[full] = ["PUBLISHED", link.startsWith("/") ? "https://www.facebook.com" + link : link, null];
      } else if (platform === "instagram") {
        const page = await companyPage();
        const ig = page.instagram;
        if (!ig) continue;
        const s = String((await call("facebook", `${GRAPH}/${ref}`, { method: "GET", form: { fields: "status_code", access_token: page.token } })).status_code);
        const profile = `https://www.instagram.com/${ig.username}/`;
        if (s === "FINISHED") {
          out[full] = await publish("facebook", `${GRAPH}/${ig.id}/media_publish`, ref, page.token, async (id) => {
            const r = await call("facebook", `${GRAPH}/${id}`, { method: "GET", form: { fields: "permalink", access_token: page.token } });
            return typeof r.permalink === "string" ? r.permalink : null;
          }, profile);
        } else if (s === "PUBLISHED") out[full] = ["PUBLISHED", profile, null];
        else if (s === "ERROR" || s === "EXPIRED") out[full] = ["ERROR", null, `Instagram did not take the media (${s})`];
        else out[full] = ["QUEUE", null, null];
      } else if (platform === "threads") {
        const a = await access("threads");
        const user = (a.extra as { id?: string } | undefined)?.id ?? "me";
        const r = await call("threads", `${THREADS_GRAPH}/${ref}`, { method: "GET", form: { fields: "status,error_message", access_token: a.token } });
        const profile = `https://www.threads.net/${a.account ?? ""}`;
        if (r.status === "FINISHED") {
          out[full] = await publish("threads", `${THREADS_GRAPH}/${user}/threads_publish`, ref, a.token, async (id) => {
            const p = await call("threads", `${THREADS_GRAPH}/${id}`, { method: "GET", form: { fields: "permalink", access_token: a.token } });
            return typeof p.permalink === "string" ? p.permalink : null;
          }, profile);
        } else if (r.status === "PUBLISHED") out[full] = ["PUBLISHED", profile, null];
        else if (r.status === "ERROR" || r.status === "EXPIRED") out[full] = ["ERROR", null, `Threads did not take it: ${String(r.error_message ?? r.status)}`];
        else out[full] = ["QUEUE", null, null];
      }
    } catch (e) {
      if (!(e instanceof PostizError)) throw e;
      // read again on the next look
    }
  }
  return out;
}

/** Whether the shell may read and answer comments on a platform: signed in, with the rights for it. */
export const metaTalks = (platform: string): boolean => metaCovers(platform)
  && (TALK_RIGHTS[platform as keyof typeof TALK_RIGHTS] ?? []).every((r) => oauth.allows(platform === "threads" ? "threads" : "facebook", r));

interface Said { id: string; text: string; time: string; own: boolean; author: string; link: string }

/** Comments of one thread with two levels (Facebook, Instagram): the first one, and what came after an answer of ours. */
function twoLevels(first: Said, answers: Said[]): Comment[] {
  const all = [first, ...answers.sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())];
  return all.flatMap((c, i) => (c.own || (i && !all.slice(0, i).some((x) => x.own)) ? []
    : [{ id: c.id, target: first.id, author: c.author, text: c.text, time: c.time, link: c.link, answered: all.slice(i + 1).some((x) => x.own) }]));
}

type Row = Record<string, unknown>;
const rows = (x: unknown): Row[] => ((x as { data?: Row[] } | undefined)?.data ?? []);
const text = (x: unknown): string => (typeof x === "string" ? x : "");
const total = (x: unknown): number => Number((x as { summary?: { total_count?: number } } | undefined)?.summary?.total_count ?? 0);

/** What Meta counts for a post; nothing when it does not say (too new, or the right is missing). */
async function insights(provider: "facebook" | "threads", url: string, metric: string, token: string): Promise<Record<string, number>> {
  const r = await call(provider, url, { method: "GET", form: { metric, access_token: token } }).catch(() => ({}));
  return Object.fromEntries(rows(r).map((m) => [text(m.name), Number((m.values as { value?: number }[] | undefined)?.[0]?.value ?? 0)]));
}

/** The account's newest posts since a time, with their numbers and comments. */
export async function metaTalk(platform: string, since: Date, most: number): Promise<OwnPost[]> {
  const fresh = (list: Row[], time: string) => list.filter((p) => new Date(text(p[time])) >= since).slice(0, most);
  const out: OwnPost[] = [];
  if (platform === "threads") {
    const a = await access("threads");
    const get = (path: string, fields: string) => call("threads", `${THREADS_GRAPH}/${path}`, { method: "GET", form: { fields, limit: "50", access_token: a.token } });
    const list = rows(await get(`${(a.extra as { id?: string } | undefined)?.id ?? "me"}/threads`, "id,text,timestamp,permalink,media_type"));
    for (const p of fresh(list.filter((x) => x.media_type !== "REPOST_FACADE"), "timestamp")) {
      const said = rows(await get(`${text(p.id)}/conversation`, "id,text,timestamp,permalink,username,is_reply_owned_by_me,replied_to"));
      const to = (r: Row) => text((r.replied_to as { id?: string } | undefined)?.id);
      const ours = new Set([text(p.id), ...said.filter((r) => r.is_reply_owned_by_me).map((r) => text(r.id))]);
      const n = await insights("threads", `${THREADS_GRAPH}/${text(p.id)}/insights`, "views,likes,replies,reposts,quotes", a.token);
      out.push({ platform, text: text(p.text), time: text(p.timestamp), link: text(p.permalink),
        numbers: "likes" in n ? { views: n.views ?? 0, likes: n.likes, comments: n.replies ?? 0, shares: (n.reposts ?? 0) + (n.quotes ?? 0) } : {},
        comments: said.filter((r) => !r.is_reply_owned_by_me && ours.has(to(r))).map((r) => ({ id: text(r.id), target: text(r.id), author: "@" + text(r.username),
          text: text(r.text), time: text(r.timestamp), link: text(r.permalink), answered: said.some((x) => x.is_reply_owned_by_me && to(x) === r.id) })) });
    }
    return out;
  }
  const page = await companyPage();
  const get = (path: string, fields: string) => call("facebook", `${GRAPH}/${path}`, { method: "GET", form: { fields, limit: "25", access_token: page.token } });
  if (platform === "facebook") {
    const inner = "id,message,created_time,permalink_url,from";
    const list = rows(await get(`${page.id}/posts`, "id,message,created_time,permalink_url,shares,reactions.limit(0).summary(total_count),"
      + `comments.limit(50).summary(total_count){${inner},comments.limit(25){${inner}}}`));
    const said = (c: Row): Said => {
      const who = c.from as { id?: string; name?: string } | undefined;
      return { id: text(c.id), text: text(c.message), time: text(c.created_time), own: who?.id === page.id, author: who?.name ?? "someone", link: text(c.permalink_url) };
    };
    return fresh(list, "created_time").map((p) => ({ platform, text: text(p.message), time: text(p.created_time), link: text(p.permalink_url),
      numbers: { likes: total(p.reactions), comments: total(p.comments), shares: Number((p.shares as { count?: number } | undefined)?.count ?? 0) },
      comments: rows(p.comments).flatMap((c) => twoLevels(said(c), rows(c.comments).map(said))) }));
  }
  const ig = page.instagram;
  if (!ig) return [];
  const inner = "id,text,timestamp,username";
  const list = rows(await get(`${ig.id}/media`, `id,caption,permalink,timestamp,like_count,comments_count,comments.limit(50){${inner},replies.limit(25){${inner}}}`));
  for (const p of fresh(list, "timestamp")) {
    const said = (c: Row): Said => ({ id: text(c.id), text: text(c.text), time: text(c.timestamp), own: c.username === ig.username,
      author: "@" + (text(c.username) || "someone"), link: text(p.permalink) });
    const n = await insights("facebook", `${GRAPH}/${text(p.id)}/insights`, "views", page.token);
    out.push({ platform, text: text(p.caption), time: text(p.timestamp), link: text(p.permalink),
      numbers: { ...n, likes: Number(p.like_count ?? 0), comments: Number(p.comments_count ?? 0) },
      comments: rows(p.comments).flatMap((c) => twoLevels(said(c), rows(c.replies).map(said))) });
  }
  return out;
}

/** Answers a comment from the company's account. */
export async function metaReply(platform: string, target: string, message: string): Promise<void> {
  if (platform !== "threads") {
    const page = await companyPage();
    await call("facebook", `${GRAPH}/${target}/${platform === "instagram" ? "replies" : "comments"}`, { form: { message, access_token: page.token } });
    return;
  }
  const a = await access("threads");
  const user = `${THREADS_GRAPH}/${(a.extra as { id?: string } | undefined)?.id ?? "me"}`;
  const c = String((await call("threads", `${user}/threads`, { form: { media_type: "TEXT", text: message, reply_to_id: target, access_token: a.token } })).id);
  for (let i = 0; i < 10; i++) {
    const s = await call("threads", `${THREADS_GRAPH}/${c}`, { method: "GET", form: { fields: "status,error_message", access_token: a.token } });
    if (s.status === "ERROR" || s.status === "EXPIRED") throw new PostizError(`Threads did not take it: ${String(s.error_message ?? s.status)}`);
    if (s.status === "FINISHED") {
      await call("threads", `${user}/threads_publish`, { form: { creation_id: c, access_token: a.token } });
      return;
    }
    await metaApi.wait(3000);
  }
  throw new PostizError("Threads did not finish the answer in time");
}
