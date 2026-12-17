import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { alone, folder, folderKey, isoLocal, log, parseIso, paths, readJson, strftime, writeJson } from "@avs/core";
import { social } from "../../integrations.js";
import type { PostState } from "@avs/social";
import type { Post } from "@avs/shared";
import { companyProjects } from "@avs/hosting";
import { config, inform, notify } from "../ceo/settings.js";
import { deliver } from "./messages.js";
import { recordOutside } from "./outside.js";
import { approvals, askFirst, closePostApproval, freedom, nextNumber } from "../company/freedom.js";
import { plainDoubt } from "../company/outgoing.js";
import { inbox } from "@avs/mail";
import { home, label, settings, unitNow, unitSettings } from "./settings.js";

/**
 * Posts for the company accounts: units submit drafts, the CEO decides (the founder can step in with "yes 3" or
 * "no 3" on Telegram), approved posts go to Postiz, and the shell reports whether they went online.
 */

const postsPath = () => join(home(), "posts.json");
export const posts = (): Record<string, Post> => readJson<Record<string, Post>>(postsPath(), {});

/**
 * Changes the posts as they are now: HQ and the service are two processes, and neither may undo what the other just
 * wrote. edit is short and never waits: nothing goes to a platform, and no approval is touched, while it runs.
 */
function change<T>(edit: (all: Record<string, Post>) => T): T {
  return alone(postsPath(), () => {
    const all = posts();
    const result = edit(all);
    writeJson(postsPath(), all);
    return result;
  });
}

/** Folders an image or video for a post may come from: the units' folders and the company's projects. */
export const postSources = {
  imageSources: (): string[] => [folder("units"), companyProjects.root()].map((p) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  }),
};

const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);

/** A post the founder did not allow in the last 30 days that this text is much like, however it is worded; its number or null. */
function likeRefused(text: string): string | null {
  const since = unitNow().getTime() - 30 * 86_400_000;
  const mine = words(text);
  const all = posts();
  for (const a of Object.values(approvals())) {
    if (a.kind !== "post" || a.status !== "refused" || typeof a.payload !== "string" || parseIso(a.decided ?? a.time).getTime() < since) continue;
    const old = words(all[a.payload]?.text ?? "");
    const shared = [...mine].filter((w) => old.has(w)).length;
    if (shared / (mine.size + old.size - shared || 1) >= 0.35) return a.payload;
  }
  return null;
}

/** Submits a post draft to the CEO; the shell copies an image or video on submission, so exactly what the CEO saw gets approved. */
export function offerPost(name: string, post: { platform: string; text: string; source?: string; image?: string | null; video?: string | null;
  made_with_ai?: boolean; shows_founder?: boolean }, note: string[]): number {
  const image = (post.image ?? "").trim() || null;
  const video = (post.video ?? "").trim() || null;
  const platform = post.platform.trim().toLowerCase();
  let cause = social.PLATFORMS.includes(platform) ? social.textProblem(platform, post.text) ?? social.mediaProblem(platform, image, video)
    : (image ? social.imageProblem(image) : null) ?? (video ? social.videoProblem(video) : null);
  const media = image || video;
  if (media && !cause) {
    const real = realpathSync(media);
    if (!postSources.imageSources().some((q) => inside(real, q))) cause = "an image or video must be in your folder or in a project of the company";
  }
  if (!cause && freedom("post") === "never") cause = "posting on the company accounts is not allowed in this company";
  if (cause) {
    note.push(`Post not submitted: ${cause}.`);
    return 0;
  }
  let stored = { ...post, image, video };
  if (media) {
    // under a name of its own: the post has no number yet, and a video takes too long to copy while others wait
    const goal = join(home(), "post_images", randomUUID() + extname(media).toLowerCase());
    mkdirSync(join(home(), "post_images"), { recursive: true });
    copyFileSync(media, goal);
    stored = { ...stored, [image ? "image" : "video"]: goal };
  }
  // a post the company may publish on its own that carries a key, an internal file or other people's addresses waits for
  // the founder, and so does one that shows them or is much like one they did not allow
  const like = freedom("post") === "self" ? likeRefused(post.text) : null;
  const doubt = freedom("post") === "self" ? plainDoubt(post.text, inbox.ownership.ownAddresses())
    ?? (media && post.shows_founder ? "you are seen or heard in it" : null) ?? (like ? `much like post ${like}, which you did not allow` : null) : null;
  const nr = change((all) => {
    // A surviving approval must never refer to an unrelated draft after a partial restore.
    const reserved = Object.values(approvals()).flatMap((a) => a.kind === "post" && typeof a.payload === "string" ? [a.payload] : []);
    const next = nextNumber([...Object.keys(all), ...reserved]);
    all[next] = { ...stored, source: name, status: "waiting", time: isoLocal(unitNow()), ...(doubt ? { held: true } : {}) } as Post;
    return next;
  });
  if (freedom("post") === "ask" || doubt) {
    // the founder decides instead of the CEO
    askFirst("post", name, writer(name), `post ${nr} for ${post.platform}: ${post.text.slice(0, 200)}${doubt ? ` (held: ${doubt})` : ""}`, nr);
    note.push(`Post ${nr} waits for ${config().founder}'s approval; you hear the decision.`);
    return 1;
  }
  deliver("shell", "ceo", `Post draft ${nr} for ${post.platform} is waiting for your decision (section "Open post drafts").`);
  note.push(`Post ${nr} is with the CEO for a decision.`);
  return 1;
}

/**
 * When a scheduled post goes out, or null if its entry does not name a day and a time that exist. Such a post waits and
 * stays in the CEO's list: no guess sends it, and it does not hold up the others.
 */
function timeOf(value: unknown, choices?: string[]): Date | null {
  if (typeof value !== "string") return null;
  const at = value.trim().replace(" ", "T");
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:?[0-5]\d)?$/i.exec(at);
  if (!parts) return null;
  // Stored local times can span UTC-12:00 through UTC+14:00. Date accepts even +23:59.
  if (parts[2] && parts[2].length > 1) {
    const hhmm = Number(parts[2].replace(":", ""));
    if (hhmm < -1200 || hhmm > 1400) return null;
  }
  try {
    const time = parseIso(at);
    const written = parts[1].toUpperCase();
    // Check the written calendar day. Only a time without an offset must also exist on the local clock.
    const actual = parts[2] ? new Date(written + "Z").toISOString() : isoLocal(time, "minutes");
    if (!actual.startsWith(written)) return null;
    // During a backward clock change an unqualified time can name two instants.
    // Only hold it if the later instant really shows the same local date and time.
    if (!parts[2]) {
      const shift = new Date(time.getTime() + 86_400_000).getTimezoneOffset() - time.getTimezoneOffset();
      if (shift > 0) {
        const later = new Date(time.getTime() + shift * 60_000);
        if (isoLocal(later, "minutes").startsWith(written)) {
          choices?.push(at + isoLocal(time).slice(-6), at + isoLocal(later).slice(-6));
          return null;
        }
      }
    }
    // Date drops digits after the third. Wait for the next millisecond if any of them was nonzero.
    return /\.\d{3}0*[1-9]/.test(at) ? new Date(time.getTime() + 1) : time;
  } catch {
    return null;
  }
}

const timeChoice = (choices: string[]) => `This local time occurs twice. Choose ${choices.join(" or ")}`;

/** Keep whole minutes as before. Rounding down a later time could send a post early. */
function scheduledTime(time: Date): string {
  const ms = time.getMilliseconds();
  if (!ms) return isoLocal(time, time.getSeconds() ? "seconds" : "minutes");
  const stamp = isoLocal(time);
  return `${stamp.slice(0, -6)}.${String(ms).padStart(3, "0")}${stamp.slice(-6)}`;
}

/** Open post drafts for the CEO's block; they stay there until the CEO has decided. Approved posts with a time follow. */
export function openPostsText(c: { founder: string }): string[] {
  const all = Object.entries(posts());
  // with "ask" the founder decides the drafts, not the CEO
  const waiting = freedom("post") === "self" ? all.filter(([, p]) => p.status === "waiting" && !p.held) : [];
  const later = all.filter(([, p]) => p.status === "scheduled");
  const lines: string[] = [];
  if (waiting.length) {
    lines.push(`Open post drafts for the company accounts. ${c.founder} has handed the approval to you: decide in the field `
      + "posts (nr, ok, wish, at) the way they would. An approved post for Threads, Facebook, Instagram, TikTok, YouTube or Bluesky "
      + `goes online by itself (through Meta, Bluesky or Postiz), with its image or video if there is one (look at it): right away, or at the time in at (local time, `
      + `YYYY-MM-DD HH:MM). For other platforms it goes to ${c.founder} for copying. Before every yes ask yourself: would `
      + "a stranger stop for this? Correct and compliant is not enough; reject what is merely correct, and say in the field "
      + "wish what is missing:",
    ...waiting.map(([nr, p]) => `- No. ${nr} (${p.platform}, from ${p.source}${p.image ? `, image: ${p.image}` : ""}`
      + `${p.video ? `, video: ${p.video}` : ""}${p.made_with_ai ? ", made with AI" : ""}): ${p.text}`));
  }
  if (later.length) {
    lines.push("Approved posts that go online later; decide one again in the field posts to change its time or stop it:",
      ...later.map(([nr, p]) => {
        const choices: string[] = [];
        const time = timeOf(p.at, choices);
        const when = time ? `at ${scheduledTime(time).replace("T", " ")}`
          : choices.length ? `is on hold. ${timeChoice(choices)}` : "has no readable time and waits until you decide it again";
        return `- No. ${nr} (${p.platform}) ${when}: ${p.text}`;
      }));
  }
  return lines;
}

/** Who wrote a post: the CEO is no unit, and a unit may be gone by the time its post is online. */
const writer = (name: string): string => (name === "ceo" ? config().person || "The CEO" : settings()[1][name] ? label(settings()[1][name]) : name);

const dayTime = (time: string | Date) => (time ? strftime(typeof time === "string" ? parseIso(time) : time, "%d.%m. %H:%M") : "?");

export function updatePost(nr: string, fields: Partial<Post>): void {
  change((all) => void Object.assign(all[String(nr)], fields));
}

/**
 * Hands an approved post to Postiz. Returns the reason if that did not work, otherwise null. With another folder in the
 * company's place by then nothing is noted: no field tells the same post in a copy from another company's that looks alike.
 */
export async function publishPost(nr: string, p: Post): Promise<string | null> {
  const at = folderKey();
  const note = (fields: Partial<Post>) => void (folderKey() === at && updatePost(nr, fields));
  let postId: string;
  try {
    postId = await social.sendOut(p.platform, p.text, p.image, p.video, Boolean(p.made_with_ai));
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    const unclear = e instanceof social.UnclearError;
    log(`Post ${nr} ${unclear ? "unclear" : "not handed over"}: ${e.message}`);
    note(unclear ? { status: "unclear" } : { status: "approved", sending: undefined });
    return e.message;
  }
  note({ status: "handed_over", postiz_id: postId, handed_over: isoLocal(unitNow()), sending: undefined });
  log(`Post ${nr} handed over to ${p.platform}`);
  return null;
}

/** When the shell last asked Postiz; tests reset it. */
export const postCheck = { last: 0 };

/** Postiz publishes only after the handover. Tells everyone what became of a handed-over post. */
export async function checkPosts(): Promise<void> {
  // a post still unclear is followed for a day more: Postiz may send it late, and nobody has to look in Postiz for it
  const followed = (p: Post) => p.status === "unclear" && p.handed_over
    && (unitNow().getTime() - parseIso(p.handed_over).getTime()) / 3_600_000 < unitSettings.postFollowHours;
  const open = Object.entries(posts()).filter(([, p]) => p.status === "handed_over" || followed(p));
  // a Postiz elsewhere (Postiz Cloud) allows only a few calls an hour: then the shell looks every ten minutes, all posts in one call
  const every = social.checkSeconds() > 60 ? Math.max(unitSettings.postCheckSeconds, social.checkSeconds()) : unitSettings.postCheckSeconds;
  if (!open.length || Date.now() / 1000 - postCheck.last < every) return;
  postCheck.last = Date.now() / 1000;
  const at = folderKey();
  let states: Record<string, PostState>;
  try {
    states = await social.postStates(Object.fromEntries(open.map(([, p]) => [p.postiz_id as string, p.handed_over as string])));
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    log(`Posts: state in Postiz not readable: ${e.message}`);
    return;
  }
  if (folderKey() !== at) return; // another company's posts; asked again once the first one is back
  for (const [nr, p] of open) {
    const s = states[p.postiz_id as string] ?? null;
    const copy = `\n\nHere to copy:\n\n${p.text}`;
    let status: string;
    let short: string;
    let founder: string;
    if (s && s[0] === "PUBLISHED") [status, short, founder] = ["online", `is online: ${s[1]}`, `\n\n${p.text}`];
    else if (s && s[0] === "ERROR") [status, short, founder] = ["failed_post", `could not be published by Postiz: ${s[2]}`, copy];
    else if (p.status === "unclear") continue; // already reported; only a change is news
    else if ((unitNow().getTime() - parseIso(p.handed_over as string).getTime()) / 1000 > unitSettings.postWaitMinutes * 60) {
      const where = s ? `Postiz shows it as ${s[0]}` : "Postiz does not list it";
      [status, short, founder] = ["unclear", `is not online after ${unitSettings.postWaitMinutes} minutes: ${where}. The shell reads its state `
        + `itself for ${unitSettings.postFollowHours} more hours and reports when it goes online or fails; nobody has to sign in to Postiz for it`,
      `\nIt may still go online, so please do not post it by hand.\n\n${p.text}`];
    } else continue;
    updatePost(nr, { status, link: s ? s[1] : null });
    const text = `Post ${nr} (${p.platform}) ${short}`;
    if (status === "online") recordOutside(writer(p.source), text);
    if (status === "online") inform(text);
    else notify(text + founder, "problem");
    for (const to of new Set([p.source, "ceo"])) deliver("shell", to, text, false);
  }
}

// If the state folder changes during a handoff, only the original may keep publishing automatically until restart.
// The replacement may still be missing when the answer arrives, or another copy may appear later.
const original = new Map<string, string | null>();
const paused = (key: string | null) => original.has(paths.state) && original.get(paths.state) !== key;

/** Nobody heard whether a post went out: the founder is told once, and not to post it by hand unseen. Returns what happened. */
function tellUnclear(nr: string, p: Post): string {
  const text = `Post ${nr} (${p.platform}) was on its way out, and nobody heard how it ended.\n`
    + `It began on ${dayTime(p.sending!)} and may have gone out, so it is not done a second time.`;
  notify(`${text}\nPlease look at the account before you post it by hand.\n\n${p.text}`, "problem");
  for (const to of new Set([p.source, "ceo"])) deliver("shell", to, `${text} Do not submit it again.`, false);
  return text;
}

/**
 * Hands an approved post to Postiz now; what does not go out comes to the founder to copy, but not what may be online.
 * Returns the text for whoever decided.
 */
async function goOut(nr: string, p: Post, byCeo: boolean): Promise<string> {
  const at = folderKey();
  const cause = await publishPost(nr, p);
  if (folderKey() !== at) {
    if (!original.has(paths.state)) original.set(paths.state, at);
    log("The company's folder was exchanged while a post was on its way: posts wait there until the service starts again");
    return `Post ${nr} (${p.platform}) was on its way when the company's folder was exchanged, so it may be online.`;
  }
  if (!cause) return `Post ${nr} (${p.platform}) is handed over for publishing; the shell reports whether it went online.`;
  if (posts()[nr].status === "unclear") return tellUnclear(nr, p);
  const copy = `That did not work automatically (${cause}), here to copy:\n\n${p.text}`;
  if (byCeo) {
    notify(`The CEO approved post ${nr} for ${p.platform}. ${copy}`, "you");
    return `Post ${nr} is approved; ${config().founder} got the text to copy.`;
  }
  return `Post ${nr} is approved. ${copy}`;
}

/** Approved posts whose time has come go out; the CEO is on call and is not woken for it. */
export async function releaseScheduled(): Promise<string[]> {
  const due = (p: Post) => p.status === "scheduled" && (timeOf(p.at) ?? Infinity) <= unitNow();
  const out: string[] = [];
  const at = folderKey();
  if (paused(at)) return out;
  for (const nr of Object.entries(posts()).filter(([, p]) => due(p)).map(([nr]) => nr)) {
    if (folderKey() !== at) break; // these numbers are the first company's
    if (existsSync(join(paths.state, "PAUSE"))) break; // what is due waits until the founder resumes; their own yes still sends it
    // looked at again: it may have been stopped, moved or sent while the one before was on its way
    const p = change((all) => (due(all[nr]) ? Object.assign(all[nr], { status: "approved", sending: isoLocal(unitNow()) }) : null));
    if (!p) continue;
    log(`Post ${nr} goes out at its time`);
    await goOut(nr, p, true);
    out.push(nr);
  }
  return out;
}

/** Longer than a video takes to YouTube, the slowest way out (15 minutes for the file alone). */
const SEND_MINUTES = 20;

/**
 * A post whose sending a restart or a crash cut off may be online: it becomes unclear, is never sent again, and the
 * founder hears it once, here or through its approval (freedom.ts).
 */
export function settlePosts(): void {
  const cutOff = (p: Post) => p.status === "approved" && p.sending && unitNow().getTime() - parseIso(p.sending).getTime() >= SEND_MINUTES * 60_000;
  if (!Object.values(posts()).some(cutOff)) return;
  const told = new Set(Object.values(approvals()).filter((a) => a.kind === "post" && a.status === "unclear").map((a) => String(a.payload)));
  for (const [nr, p] of change((all) => Object.entries(all).filter(([, q]) => cutOff(q) && Object.assign(q, { status: "unclear" })))) {
    log(`Post ${nr} unclear`);
    if (!told.has(nr)) tellUnclear(nr, p);
  }
}

/**
 * A decision on a post draft, by the CEO or by the founder over Telegram. With a later time (at) an approved post goes
 * out then; a post waiting for its time can be decided again. approval: freedom.ts carries out a decision on the post's
 * approval. Returns the text for whoever decided.
 */
export async function postDecision(nr: string, ok: boolean, rest = "", byCeo = false, at: string | null = null, approval = false): Promise<string> {
  let p = posts()[String(nr)];
  if (!p) return `There is no post ${nr}.`;
  if (p.status !== "waiting" && p.status !== "scheduled") return `Post ${nr} has already been decided.`;
  if (byCeo && p.held) return `Post ${nr} waits for ${config().founder}'s decision; it is not yours to decide.`;
  let when: Date | null = null;
  if (ok && at !== null) {
    const choices: string[] = [];
    when = timeOf(at, choices);
    if (choices.length) {
      const previous = p.status === "scheduled" ? " The previous schedule is unchanged." : "";
      return `Post ${nr} not decided. ${timeChoice(choices)}. A time that has passed means now.${previous}`;
    }
    if (!when) return `Post ${nr} not decided. That is not a time like YYYY-MM-DD HH:MM. Use null to publish now.`;
    if (when <= unitNow()) when = null; // a time that has passed means now
  }
  if (byCeo && ok && !when && paused(folderKey())) return `Post ${nr} not decided: the company's folder was exchanged, so posts wait until the service starts again.`;
  let again = p.status === "scheduled";
  if (!byCeo && !approval && !closePostApproval(String(nr), ok) && !again) return `Post ${nr} has already been decided.`;
  // whoever takes it out of "waiting" or "scheduled" decides it; everyone after that comes too late
  const taken = change((all) => {
    const q = all[String(nr)];
    if (q.status !== "waiting" && q.status !== "scheduled") return false;
    [p, again] = [q, q.status === "scheduled"];
    Object.assign(q, { status: !ok ? "rejected" : when ? "scheduled" : "approved", wish: rest.trim() || q.wish || "" });
    if (when) q.at = scheduledTime(when);
    else delete q.at;
    if (ok && !when) q.sending = isoLocal(unitNow());
    return true;
  });
  if (!taken) return `Post ${nr} has already been decided.`;
  const wish = rest.trim() ? ` Wish ${byCeo ? "of the CEO" : "of " + config().founder}: ${rest.trim()}` : "";
  if (ok) {
    const time = when && p.at!.replace("T", " ");
    const later = time ? ` It goes online at ${time}.` : "";
    if (!again) deliver("shell", p.source, `Post ${nr} (${p.platform}) is approved.${later}${wish} Learn from it how it should sound.`, false);
    if (when) return `Post ${nr} (${p.platform}) is approved and goes online at ${time}.`;
    return goOut(nr, p, byCeo);
  }
  if (again) {
    deliver("shell", p.source, `Post ${nr} (${p.platform}) is stopped before it went online.${wish}`, true);
    return `Post ${nr} is stopped.`;
  }
  deliver("shell", p.source, `Post ${nr} (${p.platform}) is rejected.${wish} Write a better one or learn from it.`, true);
  return `Post ${nr} is rejected.`;
}
