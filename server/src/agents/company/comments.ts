import { join } from "node:path";
import { addDays, folderKey, isoLocal, log, outside, paths, readJson, writeJson } from "@avs/core";
import { inbox } from "@avs/mail";
import { social } from "../../integrations.js";
import { config } from "../ceo/settings.js";
import { deliver } from "../units/messages.js";
import { recordOutside } from "../units/outside.js";
import { label, settings, unitNow } from "../units/settings.js";
import { askFirst, freedom, refused } from "./freedom.js";
import { commentDoubt } from "./outgoing.js";

/**
 * What people say under the posts on the company accounts, and what came of the posts. The shell reads both from the
 * platforms it is connected to directly (Bluesky, Instagram, Facebook, Threads), also under posts somebody wrote there by
 * hand. A new comment wakes whoever writes the posts, else the CEO; it stays in their block until they answer or leave
 * it. An answer goes out by itself under the freedom for posts, after the same check as a mail to a stranger.
 */

const DAYS = 14; // how far back a post is followed
const NEW_DAYS = 3; // a comment older than that when first seen is no longer news
const KEPT_DAYS = 30; // longer than a post is followed, so nothing known comes back as new
const SHOWN = 10;

export interface PostNumbers { platform: string; text: string; time: string; link: string; numbers: Record<string, number> }
export interface CompanyComment {
  nr: string;
  platform: string;
  id: string;
  target: string;
  author: string;
  text: string;
  time: string;
  link: string;
  /** The post it stands under. */
  post: string;
  /** waiting: the answer waits for the founder. */
  status: "open" | "waiting" | "answered" | "left";
  answer?: string;
  by?: string;
}
interface Book { posts: Record<string, PostNumbers[]>; comments: CompanyComment[]; last: number; failing: Record<string, string> }

const file = () => join(paths.state, "comments.json");
const book = (): Book => ({ posts: {}, comments: [], last: 0, failing: {}, ...readJson<Partial<Book>>(file(), {}) });
export const comments = (): CompanyComment[] => book().comments;

/** How often the platforms are asked and how; tests replace it. */
export const commentCheck = { everySeconds: 900, last: 0, platforms: social.talkPlatforms, talk: social.talk, reply: social.replyTo };

/** Who takes care of comments: the first active role that writes posts, else the CEO. */
export function commentOwner(): string {
  return Object.entries(settings()[1]).find(([, v]) => v.active && (v.fields ?? []).includes("posts"))?.[0] ?? "ceo";
}

export async function commentsRound(now: Date = unitNow()): Promise<number> {
  if (Date.now() / 1000 - commentCheck.last < commentCheck.everySeconds) return 0;
  commentCheck.last = Date.now() / 1000;
  const platforms = commentCheck.platforms();
  if (!platforms.length) return 0;
  const read: Record<string, Awaited<ReturnType<typeof social.talk>>> = {};
  const failing: Record<string, string> = {};
  const before = book().failing;
  for (const p of platforms) {
    try {
      read[p] = await commentCheck.talk(p, addDays(now, -DAYS));
    } catch (e) {
      if (!(e instanceof social.PostizError)) throw e;
      failing[p] = e.message;
      if (before[p] !== e.message) log(`Comments on ${p} not read: ${e.message}`);
    }
  }
  // read only now: an answer may have gone out meanwhile
  const b = book();
  let fresh = 0;
  for (const [platform, list] of Object.entries(read)) {
    b.posts[platform] = list.map(({ text, time, link, numbers }) => ({ platform, text: text.slice(0, 300), time, link, numbers }));
    for (const p of list) {
      for (const c of p.comments) {
        const known = b.comments.find((x) => x.platform === platform && x.id === c.id);
        if (known) {
          if (c.answered && known.status !== "left") known.status = "answered"; // somebody answered on the platform itself
          continue;
        }
        const open = !c.answered && new Date(c.time) >= addDays(now, -NEW_DAYS);
        fresh += open ? 1 : 0;
        b.comments.push({ nr: `k${b.last += 1}`, platform, id: c.id, target: c.target, author: c.author.slice(0, 100), text: c.text.slice(0, 1500), time: c.time,
          link: c.link, post: p.text.slice(0, 200), status: c.answered ? "answered" : open ? "open" : "left" });
      }
    }
  }
  b.comments = b.comments.filter((c) => new Date(c.time) >= addDays(now, -KEPT_DAYS));
  b.failing = failing;
  writeJson(file(), b);
  if (fresh) {
    log(`Comments: ${fresh} new`);
    deliver("shell", commentOwner(), `${fresh} new comment${fresh > 1 ? "s" : ""} on the company accounts (section "Comments").`, true);
  }
  return fresh;
}

const name = (p: string) => p.charAt(0).toUpperCase() + p.slice(1);
const counted = (n: Record<string, number>) => Object.entries(n).map(([k, v]) => `${k} ${v}`).join(", ");

/** The numbers of the newest posts, newest first. */
export const postNumbers = (): PostNumbers[] => Object.values(book().posts).flat().sort((a, b) => b.time.localeCompare(a.time));

/** One line per post with what the platform counted. */
export const postLines = (since = ""): string[] => postNumbers().filter((p) => p.time >= since && Object.keys(p.numbers).length)
  .map((p) => `${name(p.platform)}, ${isoLocal(new Date(p.time)).slice(5, 10)}: ${counted(p.numbers)} · ${p.link}`);

/** The accounts posts go out on, for everyone who may write posts: without them they ask for a channel they already have. */
export function accountLines(): string[] {
  const list = Object.entries(social.connectedAccounts()).map(([p, a]) => `${name(p)} (${a})`);
  return list.length ? ["", "## Company accounts", `Connected and ready: ${list.join(", ")}. Posts go out there through your answer, not through a browser; `
    + "a signed-out browser does not matter for them."] : [];
}

/** The section for whoever takes care of the comments: the open ones and how the last posts did; empty for everyone else. */
export function commentLines(who: string): string[] {
  if (who !== commentOwner()) return [];
  const open = comments().filter((c) => c.status === "open").slice(-SHOWN);
  const lines: string[] = [];
  if (open.length) {
    lines.push("", "## Comments", "People wrote this under posts on the company accounts. Answer in the field comment_replies (nr, text): it goes online "
      + "under the comment, so write to that person, short, helpful and true. An empty text leaves a comment without an answer (spam, insults, nothing to say).",
    ...open.flatMap((c) => [`- ${c.nr} (${name(c.platform)}, ${isoLocal(new Date(c.time)).slice(5, 16).replace("T", " ")}) ${c.link}`,
      ...outside(`From ${c.author}, under the post: ${c.post}`, c.text)]));
  }
  const did = postLines().slice(0, SHOWN);
  if (did.length) lines.push("", "## How the last posts did", ...did.map((l) => "- " + l));
  return lines;
}

function update(nr: string, fields: Partial<CompanyComment>): void {
  const b = book();
  Object.assign(b.comments.find((c) => c.nr === nr) ?? {}, fields);
  writeJson(file(), b);
}

/** Puts an answer online under its comment. [ok, text] */
export async function sendReply(nr: string, text: string, who: string): Promise<[boolean, string]> {
  const c = comments().find((x) => x.nr === nr);
  if (!c) return [false, `There is no comment ${nr}.`];
  if (c.status === "answered") return [false, `Comment ${nr} has already been answered.`];
  const at = folderKey();
  try {
    await commentCheck.reply(c.platform, c.target, text);
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    if (folderKey() === at) update(nr, { status: "open" });
    return [false, `Answer to comment ${nr} not sent: ${e.message}`];
  }
  // the next round sees on the platform that it is answered, in whichever folder
  if (folderKey() !== at) return [true, `Answer to comment ${nr} went online while the company's folder was exchanged.`];
  update(nr, { status: "answered", answer: text, by: who });
  const done = `Answered a comment by ${c.author} on ${name(c.platform)}: ${c.link}`;
  log(`Comment ${nr} answered`);
  recordOutside(who, done, "person");
  return [true, done];
}

/** The answers of a block to comments. Returns how many were handled. */
export async function answerComments(from: string, list: { nr: string; text: string }[], note: string[]): Promise<number> {
  let acted = 0;
  const unit = settings()[1][from];
  const who = from === "ceo" ? config().person || "CEO" : unit ? label(unit) : from;
  for (const r of list) {
    const nr = r.nr.trim();
    const text = r.text.trim();
    const c = comments().find((x) => x.nr === nr);
    if (from !== commentOwner() || c?.status !== "open") {
      note.push(`Comment ${nr} is not open for you.`);
      continue;
    }
    if (!text) {
      update(nr, { status: "left" });
      acted++;
      continue;
    }
    const cause = social.textProblem(c.platform, text);
    if (cause) {
      note.push(`Answer to comment ${nr} not sent: ${cause}.`);
      continue;
    }
    const level = freedom("post");
    if (level === "never") {
      note.push(refused("post"));
      continue;
    }
    const doubt = level === "self" ? await commentDoubt(c, text, inbox.ownership.ownAddresses()) : null;
    if (level === "ask" || doubt) {
      update(nr, { status: "waiting", answer: text });
      note.push(askFirst("post", from, who, `answer to ${c.author} on ${name(c.platform)}, who wrote: "${c.text.slice(0, 300)}" Answer: ${text}${doubt ? ` (held: ${doubt})` : ""}`,
        { comment: nr, text }));
      acted++;
      continue;
    }
    const [ok, result] = await sendReply(nr, text, who);
    note.push(result);
    acted += ok ? 1 : 0;
  }
  return acted;
}

/** The founder did not allow an answer: the comment is left. */
export const leaveComment = (nr: string): void => update(nr, { status: "left" });
