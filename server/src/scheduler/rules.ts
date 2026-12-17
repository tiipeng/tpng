import { basename } from "node:path";
import { log, parseIso, secondsBetween } from "@avs/core";
import { freedom } from "../agents/company/freedom.js";
import { capReached } from "../agents/company/token-cap.js";
import { inbox } from "@avs/mail";
import type { CeoState, UnitState } from "@avs/shared";
import { active as ceoActive, ceoSettings, config, founderMessages, notify, state as ceoState } from "../agents/ceo/settings.js";
import { dueEntries, pipeline } from "../agents/sales.js";
import { mailboxAccess, mailboxOwner } from "../agents/units/accesses.js";
import { wakeDue } from "../agents/company/activity.js";
import { projectOf } from "../agents/company/project-goals.js";
import { forSale } from "../agents/company/products.js";
import { noneSignedIn, usableRuntime } from "../agents/company/fallback.js";
import { dueRoutine } from "../agents/company/routines.js";
import { freeForOwnWork, weeklyGoal } from "../agents/units/goals.js";
import { deliver, readInbox } from "../agents/units/messages.js";
import { missingOrderFolder, order } from "../agents/units/orders.js";
import { posts } from "../agents/units/posts.js";
import { quota, resetText } from "../agents/units/quota.js";
import {
  activeNames, isActive, label, saveUnit, settings, todayCounts, unitNow, unitSettings, unitToday, type Unit,
} from "../agents/units/settings.js";

/**
 * The scheduler: when the CEO works, when a unit does, and why. Every occasion is a named rule, and one list per role
 * sets the priority. A rule returns an occasion [kind, trigger], HALT (no block now, and no later rule either) or null
 * (go on to the next rule). A new occasion is a new rule in the right place, not another condition somewhere else.
 */

export const HALT = "halt";
export type Occasion = [string, string];
export type RuleResult = Occasion | typeof HALT | null | undefined;
export interface Rule<A extends unknown[]> {
  (...args: A): RuleResult;
}

/** [kind, trigger, rule name] of the first matching occasion, [null, null, rule name] for HALT, otherwise [null, null, null]. */
export function first<A extends unknown[]>(rules: Rule<A>[], ...args: A): [string | null, string | null, string | null] {
  for (const rule of rules) {
    const r = rule(...args);
    if (r === HALT) return [null, null, rule.name];
    if (r) return [r[0], r[1], rule.name];
  }
  return [null, null, null];
}

/** [kind, trigger] or null. */
export function due<A extends unknown[]>(rules: Rule<A>[], ...args: A): Occasion | null {
  const [kind, trigger] = first(rules, ...args);
  return kind ? [kind, trigger as string] : null;
}

/** True during the founder's night rest, unless the CEO set status "night" for this night. */
export function nightRest(c: { night_rest?: boolean; night_rest_from?: number; night_rest_until?: number }, nowTime: Date,
  st: { night_until?: string }): boolean {
  if (!c.night_rest) return false;
  const from = c.night_rest_from ?? 22;
  const until = c.night_rest_until ?? 7;
  const h = nowTime.getHours();
  const night = from > until ? h >= from || h < until : from <= h && h < until;
  return night && !(st.night_until && parseIso(st.night_until) > nowTime);
}

// CEO

function ceo_off(): RuleResult {
  return ceoActive() ? null : HALT;
}

/** No AI signed in for the team yet: no block at all. */
function ceo_signed_out(): RuleResult {
  return noneSignedIn(config()) ? HALT : null;
}

function ceo_founder(): RuleResult {
  const msgs = founderMessages();
  if (msgs.length && secondsBetween(parseIso(msgs[msgs.length - 1].time), unitNow()) >= ceoSettings.quietSeconds) {
    return ["founder", `Message from ${config().founder}`];
  }
  return null;
}

function ceo_blocked(st: CeoState): RuleResult {
  if (st.stopped || (st.retry_after && parseIso(st.retry_after) > unitNow())) return HALT;
  return null;
}

/** If the CEO is only on call, an urgent message from a unit or the shell wakes it, for example when a strand needs a decision. */
function ceo_call(): RuleResult {
  if (config().ceo_on_call) {
    const urgent = readInbox("ceo").filter((m) => m.wake);
    if (urgent.length) return ["on_call", `${urgent[0].source} asks you (message in the section "Your company").`];
  }
  return null;
}

/**
 * The CEO conducts the company, also when it is on call otherwise: once a week it plans every active strand and sets
 * each a weekly goal, and a self-directed strand without a current weekly goal wakes it once a day. So no strand waits
 * for orders that never come.
 */
function ceo_conduct(st: CeoState): RuleResult {
  if (nightRest(config(), unitNow(), st) || (activeNames().length && quota().percent >= unitSettings.ceoStop)) return null;
  const [, bs] = settings();
  const own = Object.entries(bs).filter(([, v]) => v.active && v.self_directed).map(([n]) => n);
  if (!own.length) return null;
  const days = (iso: string | undefined) => (iso ? (unitNow().getTime() - parseIso(iso).getTime()) / 86_400_000 : Infinity);
  if (days(st.week_planned) >= unitSettings.weeklyGoalDays) {
    return ["week", 'Weekly planning: look at every active strand (section "Your company") and set each a weekly goal (field weekly_goals).'];
  }
  const missing = own.filter((n) => !weeklyGoal(n).goal || days(weeklyGoal(n).since) >= unitSettings.weeklyGoalDays);
  if (missing.length && st.goals_checked !== unitToday()) {
    return ["week", `No current weekly goal for ${missing.map((n) => label(bs[n])).join(", ")}: set one (field weekly_goals).`];
  }
  return null;
}

/** On call, the CEO works only for the founder and when a strand asks it: no mails, no continuing, no wake-up call. */
function ceo_on_call(): RuleResult {
  return config().ceo_on_call ? HALT : null;
}

function ceo_mail(): RuleResult {
  return inbox.wakes(inbox.unread()) ? ["mail", "New mail to the studio address"] : null;
}

function ceo_quota(): RuleResult {
  // only for the founder and for requests, unless the fallback runtime can take over
  if (activeNames().length && quota().percent >= unitSettings.ceoStop && !usableRuntime(config(), "codex", unitSettings.ceoStop)) return HALT;
  return null;
}

/** The founder's weekly token cap: only the founder and requests, no other block, not even for a mail; otherwise a full mailbox would cost without end. */
function ceo_tokens(): RuleResult {
  return capReached() ? HALT : null;
}

/** At night only urgent things (founder, mail): no wake-up calls, no continuing. */
function ceo_night(st: CeoState): RuleResult {
  return nightRest(config(), unitNow(), st) ? HALT : null;
}

/** A new post draft wakes the CEO: submitted after the last tour in which the CEO saw the drafts. */
function ceo_post(st: CeoState): RuleResult {
  if (freedom("post") !== "self") return null; // the founder decides the drafts
  if (Object.values(posts()).some((p) => p.status === "waiting" && (p.time ?? "") > (st.tour_until ?? ""))) {
    return ["post", "A new post draft is waiting for your decision."];
  }
  return null;
}

function ceo_continue(st: CeoState): RuleResult {
  return st.continue ? ["continue", "You wanted to continue."] : null;
}

function ceo_wake_up(st: CeoState): RuleResult {
  if (wakeDue(config(), st.next_due, st.last_end, unitNow(), st.rested)) return ["wake_up", "Wake-up call. Continue where it brings the most."];
  return null;
}

export const CEO: Rule<[CeoState]>[] = [ceo_off, ceo_signed_out, ceo_founder, ceo_blocked, ceo_call, ceo_conduct, ceo_tokens, ceo_on_call, ceo_mail, ceo_quota, ceo_night,
  ceo_post, ceo_continue, ceo_wake_up];

// Units

function u_off(_name: string, v: Unit): RuleResult {
  return isActive(v) ? null : HALT;
}

function u_signed_out(): RuleResult {
  return noneSignedIn(config()) ? HALT : null;
}

/**
 * Sales works on its own only while a product is for sale (accepted by requirements); once the CEO has given it an
 * order or a weekly goal it works like everyone else, also for a business that sells without a product in tpng.
 */
function u_nothing_to_sell(name: string, v: Unit): RuleResult {
  return v.pipeline && !Object.keys(forSale()).length && !order(name).text && !weeklyGoal(name).goal ? HALT : null;
}

function u_blocked(name: string, _v: Unit, st: UnitState): RuleResult {
  if (st.retry_after && parseIso(st.retry_after) > unitNow()) return HALT;
  if (st.stopped && !order(name).new) return HALT;
  return null;
}

/**
 * The folder of the project it works on is gone, such as one that moved before the founder told HQ. A block would bring
 * the old place back empty, and HQ would then refuse the new one. So the order waits as it is, the CEO hears it once, and
 * the unit goes on as soon as the folder is back or HQ knows the new one.
 */
function u_folder_gone(name: string, v: Unit, st: UnitState): RuleResult {
  const job = order(name);
  const gone = job.new || st.order_open ? missingOrderFolder(job) : undefined;
  if (gone === st.folder_gone) return gone ? HALT : null;
  st.folder_gone = gone;
  if (gone) {
    const project = projectOf(job) ?? basename(gone);
    log(`Unit ${name} waits: the folder ${gone} is gone`);
    deliver("shell", "ceo", `${label(v)} cannot go on with ${project}: its folder ${gone} is not there any more. It was probably moved, `
      + `renamed or deleted. The order waits as it is, and the shell makes no empty folder in its place. Only ${config().founder} can `
      + "put this right, so ask them to put the folder back, or to bring the project in again from where it is now: in HQ under Work, "
      + `"Add a project", "Existing project", with the same name "${project}", then "Take in". After that ${v.person ?? name} goes on without `
      + "a new order.", true);
  } else (st.notes ??= []).push(`The folder of your project was gone for a while. You work in ${v.work_folder ?? v.memory} now.`);
  saveUnit(name, st);
  return gone ? HALT : null;
}

/** The founder's weekly token cap stops every unit. */
function u_tokens(): RuleResult {
  return capReached() ? HALT : null;
}

/** Codex' weekly quota only affects units on Codex. */
function u_quota(name: string, v: Unit, st: UnitState): RuleResult {
  if ((v.runtime || "codex") !== "codex") return null;
  const k = quota();
  if (k.percent >= v.quota_stop && !usableRuntime(config(), "codex", v.quota_stop)) {
    if (!st.braked) {
      st.braked = true;
      saveUnit(name, st);
      log(`Unit ${name} paused: quota at ${Math.trunc(k.percent)} %`);
      notify(`The Codex quota is at ${Math.trunc(k.percent)} %: ${label(v)} is paused until the reset on ${resetText(k)}.`, "problem");
    }
    return HALT;
  }
  if (st.braked) {
    delete st.braked;
    saveUnit(name, st);
  }
  return null;
}

function u_daily_limit(name: string, v: Unit, st: UnitState): RuleResult {
  const counts = todayCounts(st);
  if ((counts.blocks ?? 0) >= v.blocks_per_day) {
    if (!counts.limit) {
      counts.limit = true;
      saveUnit(name, st);
      log(`Unit ${name}: daily limit of ${v.blocks_per_day} blocks reached`);
    }
    return HALT;
  }
  if (v.minutes_per_day && (counts.minutes ?? 0) >= v.minutes_per_day) return HALT;
  return null;
}

function u_order(name: string): RuleResult {
  const job = order(name);
  if (job.new) return ["order", `New order ${job.source === "shell" ? "from the shell" : "from the CEO"} (ORDER.md).`];
  return null;
}

/**
 * Messages wake every unit, whatever its wake mode: a message with wake right away, the others once the oldest has
 * waited a short gathering time, so several are read in one block; at night only those with wake. Work handed from one
 * colleague to the next so never waits for a wake-up call, the CEO or the founder.
 */
function u_message(name: string): RuleResult {
  const messages = readInbox(name);
  const urgent = messages.filter((m) => m.wake);
  if (urgent.length) return ["message", `New message from ${urgent[0].source}.`];
  if (messages.length && !nightRest(config(), unitNow(), ceoState())) {
    const age = secondsBetween(parseIso(messages[0].time), unitNow());
    if (age >= unitSettings.quietMinutes * 60) return ["message", `New message from ${messages[0].source}.`];
  }
  return null;
}

/** If the CEO gave the unit the company mailbox, a new mail wakes it, for example the confirmation of a company account. */
/** New mail wakes one unit only, the mailbox owner; the others read it in their next block. */
function u_mailbox(name: string, v: Unit, st: UnitState): RuleResult {
  return mailboxOwner() === name && inbox.wakes(mailboxAccess.newMailboxMails(v, st)) ? ["mailbox", "New mail to the studio address."] : null;
}

/** A routine the CEO set is due: the unit does it, with or without an order. */
function u_routine(name: string): RuleResult {
  const r = dueRoutine(name);
  return r ? ["routine", `Routine ${r[0]} (${r[1].when}): ${r[1].text}`] : null;
}

/** At night a unit works only on an order or call from the CEO or for a new mail. */
function u_night(): RuleResult {
  return nightRest(config(), unitNow(), ceoState()) ? HALT : null;
}

/** Without an order only self-directed units work. */
function u_without_order(name: string, v: Unit): RuleResult {
  return !order(name).text && !v.self_directed ? HALT : null;
}

/** A quarter of the day stays for orders, messages and due things; otherwise continuing uses up everything in the morning. */
function spare(v: Unit, st: UnitState): boolean {
  return (todayCounts(st).blocks ?? 0) < v.blocks_per_day - Math.max(1, Math.floor(v.blocks_per_day / 4));
}

function u_reserve(name: string, v: Unit, st: UnitState): RuleResult {
  const counts = todayCounts(st);
  if (!spare(v, st) && !counts.reserve) {
    counts.reserve = true;
    saveUnit(name, st);
    log(`Unit ${name}: rest of the day only for orders, messages and due things`);
  }
  return null;
}

function u_continue(_name: string, v: Unit, st: UnitState): RuleResult {
  return st.continue && spare(v, st) ? ["continue", "You wanted to continue."] : null;
}

function u_due(_name: string, v: Unit, st: UnitState): RuleResult {
  if (v.pipeline) {
    const waiting = dueEntries(pipeline(), unitToday());
    if (waiting.length && unitNow().getHours() >= unitSettings.wakeHour && st.due_woken !== unitToday()) {
      return ["due", `Due today: ${waiting.slice(0, 10).map((e) => `${e.name} (${e.next_step})`).join("; ")}.`];
    }
  }
  return null;
}

/** What was left of the open order has its time now, whatever the unit's wake mode; before that no wake-up call disturbs it. */
function u_order_due(_name: string, _v: Unit, st: UnitState): RuleResult {
  if (!st.order_open || !st.order_due) return null;
  return parseIso(st.order_due) <= unitNow() ? ["wake_up", "The time you named for your order has come."] : HALT;
}

/** A unit that said nothing it can do moves its work sleeps through its wake-up calls; anything new still wakes it. */
function u_asleep(_name: string, _v: Unit, st: UnitState): RuleResult {
  return st.asleep ? HALT : null;
}

function u_wake_up(_name: string, v: Unit, st: UnitState): RuleResult {
  if (v.wake === "regular" && spare(v, st) && wakeDue(config(), st.next_due, st.last_end, unitNow(), st.rested)) {
    if (freeForOwnWork(v, st)) return ["wake_up", "Wake-up call. No open order: work on your weekly goal on your own."];
    return ["wake_up", "Wake-up call. Continue where it brings the most for the order."];
  }
  return null;
}

export const UNIT: Rule<[string, Unit, UnitState]>[] = [u_off, u_signed_out, u_nothing_to_sell, u_blocked, u_folder_gone, u_tokens, u_quota, u_daily_limit, u_order, u_message, u_mailbox,
  u_routine, u_night, u_without_order, u_reserve, u_continue, u_due, u_order_due, u_asleep, u_wake_up];
