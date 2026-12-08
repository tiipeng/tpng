import { copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { folder, isoLocal, log, parseIso, readJson, strftime, writeJson } from "@avs/core";
import { social } from "../../integrations.js";
import type { PostState } from "@avs/social";
import type { Post } from "@avs/shared";
import { companyProjects } from "@avs/hosting";
import { config, inform, notify } from "../ceo/settings.js";
import { deliver } from "./messages.js";
import { recordOutside } from "./outside.js";
import { askFirst, closePostApproval, freedom } from "../company/freedom.js";
import { plainDoubt } from "../company/outgoing.js";
import { inbox } from "@avs/mail";
import { home, label, settings, unitNow, unitSettings } from "./settings.js";

/**
 * Posts for the company accounts: units submit drafts, the CEO decides (the founder can step in with "yes 3" or
 * "no 3" on Telegram), approved posts go to Postiz, and the shell reports whether they went online.
 */

const postsPath = () => join(home(), "posts.json");
export const posts = (): Record<string, Post> => readJson<Record<string, Post>>(postsPath(), {});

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
  const all = posts();
  const nr = String(Object.keys(all).length + 1);
  let stored = { ...post, image, video };
  if (media) {
    const goal = join(home(), "post_images", nr + extname(media).toLowerCase());
    mkdirSync(join(home(), "post_images"), { recursive: true });
    copyFileSync(media, goal);
    stored = { ...stored, [image ? "image" : "video"]: goal };
  }
  // a post the company may publish on its own that carries a key, an internal file or other people's addresses waits for
  // the founder, and so does one that shows them
  const doubt = freedom("post") === "self" ? plainDoubt(post.text, inbox.ownership.ownAddresses())
    ?? (media && post.shows_founder ? "you are seen or heard in it" : null) : null;
  all[nr] = { ...stored, source: name, status: "waiting", time: isoLocal(unitNow()), ...(doubt ? { held: true } : {}) } as Post;
  writeJson(postsPath(), all);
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
      ...later.map(([nr, p]) => `- No. ${nr} (${p.platform}) at ${dayTime(p.at ?? "")}: ${p.text}`));
  }
  return lines;
}

/** Who wrote a post: the CEO is no unit, and a unit may be gone by the time its post is online. */
const writer = (name: string): string => (name === "ceo" ? config().person || "The CEO" : settings()[1][name] ? label(settings()[1][name]) : name);

const dayTime = (iso: string) => (iso ? strftime(parseIso(iso), "%d.%m. %H:%M") : "?");

export function updatePost(nr: string, fields: Partial<Post>): void {
  const all = posts();
  Object.assign(all[String(nr)], fields);
  writeJson(postsPath(), all);
}

/** Hands an approved post to Postiz. Returns the reason if that did not work, otherwise null. */
export async function publishPost(nr: string, p: Post): Promise<string | null> {
  let postId: string;
  try {
    postId = await social.sendOut(p.platform, p.text, p.image, p.video, Boolean(p.made_with_ai));
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    log(`Post ${nr} not handed over: ${e.message}`);
    return e.message;
  }
  updatePost(nr, { status: "handed_over", postiz_id: postId, handed_over: isoLocal(unitNow()) });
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
  let states: Record<string, PostState>;
  try {
    states = await social.postStates(Object.fromEntries(open.map(([, p]) => [p.postiz_id as string, p.handed_over as string])));
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    log(`Posts: state in Postiz not readable: ${e.message}`);
    return;
  }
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
        + `itself for ${unitSettings.postFollowHours} more hours and reports when it goes online or fails; nobody has to sign in to Postiz for it`, copy];
    } else continue;
    updatePost(nr, { status, link: s ? s[1] : null });
    const text = `Post ${nr} (${p.platform}) ${short}`;
    if (status === "online") recordOutside(writer(p.source), text);
    if (status === "online") inform(text);
    else notify(text + founder, "problem");
    for (const to of new Set([p.source, "ceo"])) deliver("shell", to, text, false);
  }
}

/** Hands an approved post to Postiz now; what does not go out comes to the founder to copy. Returns the text for whoever decided. */
async function goOut(nr: string, p: Post, byCeo: boolean): Promise<string> {
  const cause = await publishPost(nr, p);
  if (!cause) return `Post ${nr} (${p.platform}) is handed over for publishing; the shell reports whether it went online.`;
  const copy = `That did not work automatically (${cause}), here to copy:\n\n${p.text}`;
  if (byCeo) {
    notify(`The CEO approved post ${nr} for ${p.platform}. ${copy}`, "you");
    return `Post ${nr} is approved; ${config().founder} got the text to copy.`;
  }
  return `Post ${nr} is approved. ${copy}`;
}

/** Approved posts whose time has come go out; the CEO is on call and is not woken for it. */
export async function releaseScheduled(): Promise<string[]> {
  const due = Object.entries(posts()).filter(([, p]) => p.status === "scheduled" && parseIso(p.at ?? "") <= unitNow());
  for (const [nr, p] of due) {
    updatePost(nr, { status: "approved" });
    log(`Post ${nr} goes out at its time`);
    await goOut(nr, p, true);
  }
  return due.map(([nr]) => nr);
}

/**
 * A decision on a post draft, by the CEO or by the founder over Telegram. With a later time (at) an approved post goes
 * out then; a post waiting for its time can be decided again. Returns the text for whoever decided.
 */
export async function postDecision(nr: string, ok: boolean, rest = "", byCeo = false, at: string | null = null): Promise<string> {
  const all = posts();
  const p = all[String(nr)];
  if (!p) return `There is no post ${nr}.`;
  if (p.status !== "waiting" && p.status !== "scheduled") return `Post ${nr} has already been decided.`;
  if (byCeo && p.held) return `Post ${nr} waits for ${config().founder}'s decision; it is not yours to decide.`;
  let when: Date | null = null;
  if (ok && at?.trim()) {
    try {
      when = parseIso(at);
    } catch {
      return `Post ${nr} not decided: "${at}" is not a time like YYYY-MM-DD HH:MM.`;
    }
    if (when <= unitNow()) when = null; // a time that has passed means now
  }
  const again = p.status === "scheduled";
  if (!byCeo) closePostApproval(String(nr), ok);
  Object.assign(p, { status: !ok ? "rejected" : when ? "scheduled" : "approved", wish: rest.trim() || p.wish || "" });
  if (when) p.at = isoLocal(when, "minutes");
  else delete p.at;
  writeJson(postsPath(), all);
  const wish = rest.trim() ? ` Wish ${byCeo ? "of the CEO" : "of " + config().founder}: ${rest.trim()}` : "";
  if (ok) {
    const later = when ? ` It goes online at ${dayTime(p.at!)}.` : "";
    if (!again) deliver("shell", p.source, `Post ${nr} (${p.platform}) is approved.${later}${wish} Learn from it how it should sound.`, false);
    if (when) return `Post ${nr} (${p.platform}) is approved and goes online at ${dayTime(p.at!)}.`;
    return goOut(nr, p, byCeo);
  }
  if (again) {
    deliver("shell", p.source, `Post ${nr} (${p.platform}) is stopped before it went online.${wish}`, true);
    return `Post ${nr} is stopped.`;
  }
  deliver("shell", p.source, `Post ${nr} (${p.platform}) is rejected.${wish} Write a better one or learn from it.`, true);
  return `Post ${nr} is rejected.`;
}
