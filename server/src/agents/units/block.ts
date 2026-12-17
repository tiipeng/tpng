import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { plannedModel } from "../company/model-plan.js";
import { basename, join } from "node:path";
import { addHours, addMinutes, addSeconds, gitLines, isoLocal, parseIso, log, paths, sleep, strftime, writeJson } from "@avs/core";
import { ceoPublish } from "@avs/hosting";
import { outreach } from "@avs/mail";
import { BROWSER_MCP, cleanBrowserUsage, codexChromeUsage, DEFAULT_RUNTIME, interrupt, mask, readEvents, rules, runtimeError, runtimeOf, startAgent, type OversightEvent } from "@avs/runtimes";
import { unitsAnswerSchema, type UnitAnswer, type UnitState } from "@avs/shared";
import { commitMemory, newConversation } from "../ceo/memory.js";
import { agentEnv, holdPaidApps } from "../ceo/means.js";
import { ceoSettings, inform, notify, type CeoConfig } from "../ceo/settings.js";
import { frameSchema } from "../frame.js";
import { addIdea, askAssessment, book } from "../ideas.js";
import { commitKnowledge } from "../company/knowledge.js";
import { allRequests, answerRequest, closeRequest, openRequest } from "../company/requests.js";
import { updatePipeline, type NewEntry } from "../sales.js";
import { due as scheduledDue, UNIT } from "../../scheduler/rules.js";
import { channel, deliver, restoreInbox, takeInbox } from "./messages.js";
import { buildNext, goalStatus, missingOrderFolder, order, planNext, startQueued, writeOrder } from "./orders.js";
import { ONLY_OUTSIDE, outsideSinceOrder, recordOutside, WHOM } from "./outside.js";
import { offerPost } from "./posts.js";
import { answerComments } from "../company/comments.js";
import { askFirst, freedom, holdMail, refused } from "../company/freedom.js";
import { agentConfig, blockPrompt, currentRole, ensureMemory, EXCHANGE_HEAD, firstPrompt, hasFrame, publish } from "./prompts.js";
import { home as settingsHome, label, saveUnit, settings, todayCounts, unitNow, unitState, unitToday, type Unit } from "./settings.js";
import { announceSkills, countSkillUse, provideSkillsTo, takeSkillRequests } from "../company/skills.js";
import { noteFallback, switchThread, usableRuntime } from "../company/fallback.js";
import { markRoutine } from "../company/routines.js";
import { askFounder } from "../company/founder-tasks.js";
import { askForBrowserHelp, askForHelp, statusAfterHelp } from "../company/handoff.js";
import { browserProfile, hasGoogleAdmin } from "./accesses.js";
import { refreshGoogleAdmin } from "../company/google-admin.js";
import { refreshObserved } from "../company/observed.js";
import { openUnitChrome } from "./chrome.js";
import { openAgentTools } from "../company/shell-tools.js";
import { reviewDone } from "../buildplan.js";
import { afterBlock, coldConversation, conversationLimit, lastBlockNote, ownInput, dropLostConversation } from "../company/conversation.js";
import { forgetWeekTokens } from "../company/token-cap.js";
import { doneCheck } from "../company/done-check.js";
import { memoryHygiene } from "../company/memory-limits.js";

/** One block of a unit: prompt, runtime under oversight, then the shell carries out the answer. */

/** The actions with the shell's keys that units can trigger; tests replace them. */
export const unitActions = {
  ceoMail: (m: outreach.OutgoingMail): Promise<[boolean, string]> => outreach.ceoMail(m),
  publishWebsite: (mode: string): Promise<[boolean, string]> => ceoPublish(mode),
};

/** How the service starts a unit's block; tests replace it. */
export const unitRunner = { runBlock: (name: string, kind: string, trigger: string): Promise<void> => runBlock(name, kind, trigger) };

/** [occasion, trigger] for the next block or null; the rules and their order are in the scheduler. */
export const unitDue = (name: string, v: Unit, st: UnitState): [string, string] | null => scheduledDue(UNIT, name, v, st);

/**
 * The messages a unit sent for its order, as the done-check's evidence: they reach their recipients through the shell,
 * so "has arrived at X" is shown by them. Those sent since the order began and those of this answer, without doubles.
 */
export function deliveredText(name: string, since: string | undefined, fresh: { to: string; text: string }[] = []): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  const earlier = since ? channel().filter((m) => m.source === name && m.time >= since) : [];
  for (const m of [...earlier, ...fresh]) {
    const key = `${m.to}\n${m.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`- to ${m.to}: ${m.text.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  return lines.length ? `\nDelivered by the shell for this order (these messages have arrived):\n${lines.slice(-12).join("\n")}` : "";
}

function headOf(a: { work_folder: string }): string | null {
  const lines = existsSync(join(a.work_folder, ".git")) ? gitLines(a.work_folder, "rev-parse", "HEAD") : [];
  return lines[0] ?? null;
}

export async function runBlock(name: string, kind: string, trigger: string): Promise<void> {
  const [c, bs] = settings();
  const v = bs[name];
  const st = unitState(name);
  const job = order(name);
  // A move can happen between scheduling and starting. Leave the order untouched for the next tick.
  if ((job.new || st.order_open) && missingOrderFolder(job)) return;
  const a = agentConfig(c, v);
  newConversation(c, st);
  ensureMemory(v);
  if (job.new) {
    delete st.stopped;
    delete st.order_due;
    st.order_open = true;
    // one second earlier, so an action in the same second counts (comparison with "after")
    st.order_since = isoLocal(addSeconds(unitNow(), -1));
    // one order, one conversation, one goal: a fresh conversation re-reads role and means and carries no old orders along
    delete st.thread;
    delete st.threads;
    delete st.tokens_total;
    writeOrder(name, { ...job, new: false });
  }
  publish(v);
  provideSkillsTo(a.work_folder, name);
  let blockId = strftime(unitNow(), "%Y%m%d-%H%M%S");
  while (existsSync(join(paths.logs, name, blockId))) blockId += "b";
  const runDir = join(paths.logs, name, blockId);
  mkdirSync(runDir, { recursive: true });
  // the other runtime takes over while the preferred one cannot work
  const preferred = a.runtime || DEFAULT_RUNTIME;
  const usableNow = usableRuntime(c, preferred, v.quota_stop, (st.errors ?? 0) >= 3);
  if (usableNow && usableNow.name !== preferred) Object.assign(a, { runtime: usableNow.name, model: plannedModel(c, name, usableNow.name, null) });
  const using = a.runtime || DEFAULT_RUNTIME;
  switchThread(st, preferred, using);
  if (preferred === DEFAULT_RUNTIME) noteFallback(using !== preferred, preferred, using);
  const cold = coldConversation(st, conversationLimit(c, v), unitNow());
  if (cold) (st.notes ??= []).push(cold);
  const thread = st.thread ?? null;
  const lastNote = lastBlockNote(st, thread);
  if (lastNote) (st.notes ??= []).push(lastNote);
  const rt = runtimeOf(a);
  const [env, keyNotes] = agentEnv(a);
  keyNotes.push(...holdPaidApps(a));
  Object.assign(env, rt.env(c));
  if (keyNotes.length) (st.notes ??= []).push(...keyNotes);
  const counts = todayCounts(st);
  counts.blocks = (counts.blocks ?? 0) + 1;
  const messages = takeInbox(name);
  if (hasGoogleAdmin(v)) await refreshGoogleAdmin();
  refreshObserved();
  // a resumed block does not read its means again: the browsers are named each time
  const chromeHint = thread && using === DEFAULT_RUNTIME && a.write_dirs?.includes(rules.signedIn)
    ? [codexChromeUsage(BROWSER_MCP), cleanBrowserUsage()].filter(Boolean).join("\n\n") || null : null;
  const prompt = (thread ? currentRole(c, v) : firstPrompt(c, v, bs)) + blockPrompt(v, st, kind, trigger, blockId, messages)
    + (chromeHint ? `\n\n${chromeHint}` : "");
  writeFileSync(join(runDir, "prompt.md"), prompt);
  st.notes = [];
  delete st.continue;
  if (kind === "due") st.due_woken = unitToday();
  if (kind === "routine") markRoutine(/^Routine (\w+)/.exec(trigger)?.[1] ?? "");
  const head = headOf(a);
  log(`Unit ${name}, Block ${blockId} (${trigger.slice(0, 80)})${thread ? "" : ", new conversation"}`);
  const started = Date.now();
  let schema: string;
  if (hasFrame(v)) schema = frameSchema(v, runDir);
  else {
    schema = join(runDir, "units.schema.json");
    writeFileSync(schema, JSON.stringify(unitsAnswerSchema()));
  }
  await using chrome = await openUnitChrome(name, a, st, job, env);
  await using _shellTools = await openAgentTools(a, env);
  const proc = startAgent(rt.command(a, thread, runDir, prompt, schema, a.write_dirs ?? []), { cwd: a.work_folder, env,
    stdout: join(runDir, "events.jsonl"), stderr: join(runDir, "stderr.log") });
  // for recovery after a restart: otherwise the messages are lost
  st.block = { id: blockId, pid: proc.pid, start: isoLocal(unitNow()), occasion: kind, messages };
  saveUnit(name, st);
  const watch = rt.watcher(c, thread, runDir);
  let reason: string | null = null;
  let stop: string | null = null;
  let outward = 0;
  let minutes = v.block_minutes;
  if (v.minutes_per_day) minutes = Math.max(1, Math.min(minutes, v.minutes_per_day - (counts.minutes ?? 0)));
  const deadline = Date.now() + minutes * 60_000;
  const handle = (events: OversightEvent[]) => {
    for (const [level, text] of events) {
      if (level === "stop" && !stop) stop = text;
      else if (level === "report") {
        outward++;
        recordOutside(label(v), text);
      } else if (level === "key") {
        notify(`The conversation of ${label(v)} just contained ${text}. It is now in the runtime's history file on this Mac. A `
          + "test key is harmless; a real key should be renewed.", "problem");
      } else if (level === "signed_in") outward++; // work in the signed-in browser is not idling
      else if (level === "linkedin") recordOutside(label(v), "opened a LinkedIn address");
    }
  };
  while (proc.exitCode() === null) {
    await sleep(ceoSettings.poll);
    if (!watch.thread) {
      const begun = rt.thread(runDir);
      if (begun) watch.follow(begun);
    }
    handle(watch.poll());
    if (stop) reason = "stop";
    else if (existsSync(join(paths.state, "PAUSE"))) reason = "pause";
    else if (Date.now() > deadline) reason = "at_time";
    if (reason) {
      await interrupt(proc);
      break;
    }
  }
  const code = await proc.done;
  await chrome?.[Symbol.asyncDispose]();
  rt.finish(runDir);
  if (!watch.thread) watch.follow(rt.thread(runDir) ?? "");
  handle(watch.poll());
  if (stop) reason = "stop";
  await finish(c, v, name, a, blockId, runDir, thread, reason, stop, code, outward, messages, head, (Date.now() - started) / 60_000);
}

async function finish(c: CeoConfig, v: Unit, name: string, a: ReturnType<typeof agentConfig>, blockId: string, runDir: string,
  thread: string | null, reason: string | null, stop: string | null, code: number | null, outward: number,
  messages: ReturnType<typeof takeInbox>, head: string | null, minutes: number): Promise<void> {
  const st = unitState(name);
  const kind = st.block?.occasion;
  delete st.block;
  st.thread = thread || runtimeOf(a).thread(runDir);
  let answer: (UnitAnswer & Record<string, unknown>) | null = null;
  try {
    answer = JSON.parse(readFileSync(join(runDir, "answer.json"), "utf8"));
  } catch {
    // no answer
  }
  const events = readEvents(join(runDir, "events.jsonl"));
  const usage = runtimeOf(a).usage(events, runDir);
  const counts = todayCounts(st);
  counts.minutes = (counts.minutes ?? 0) + minutes;
  const own = ownInput(usage, st.tokens_total);
  counts.tokens = (counts.tokens ?? 0) + own;
  st.tokens_total = usage?.input_tokens ?? 0;
  afterBlock(st, conversationLimit(c, v), own, usage?.turns);
  const note = (st.notes ??= []);
  if (reason === "pause") {
    note.push("Your last block was interrupted because the company was paused.");
    st.continue = true;
  } else if (reason === "at_time") {
    note.push("Your last block hit its time limit. Continue where you were.");
    st.continue = true;
  }
  let acted = 0;
  if (head !== null && headOf(a) !== head) acted++;
  if (answer) {
    delete st.retry_after;
    st.errors = 0;
    acted += await apply(c, v, name, st, answer, note);
    st.continue = answer.status === "continue";
    const hours = Math.min(answer.next_wake_up_hours ?? 24, v.exchange_ceo_hours ?? 24);
    st.next_due = isoLocal(addHours(unitNow(), hours));
    if (readFileSync(join(runDir, "prompt.md"), "utf8").includes(EXCHANGE_HEAD)
      && (answer.results?.length || answer.outside_actions?.length) // with nothing new it may stay silent
      && !(answer.messages ?? []).some((m) => m.to.trim().toLowerCase() === "ceo")) {
      note.push("Your report to the CEO is still missing. Make up for it in this block.");
    }
    const goal = st.order_open ? goalStatus(answer) : null;
    if (goal === "active") st.continue = true; // the goal is open, so it goes on, even if the answer says "waiting"
    const job = order(name);
    const build = Boolean(job.buildplan && st.order_open);
    const planning = Boolean((job.plan_for || job.acceptance) && st.order_open);
    // the rest of the order has its time: it stays open without empty rounds, and a block for a message in between changes nothing
    const later = Boolean(st.order_open) && !(build || planning)
      && (goal === "later" || (goal === null && st.order_due !== undefined && parseIso(st.order_due) > unitNow()));
    if (later) {
      if (goal === "later") st.order_due = isoLocal(addHours(unitNow(), answer.next_wake_up_hours ?? 24));
      st.next_due = st.order_due;
      st.continue = false;
    } else delete st.order_due;
    let finished = !later && (goal === "complete" || (goal !== "active" && answer.status !== "continue"));
    const lacksOutside = !(build || planning) && finished && goal !== "blocked" && v.outside_actions && st.order_open && !outsideSinceOrder(name, v, st);
    if (lacksOutside) st.continue = true;
    let stuck = false;
    if (st.continue && (lacksOutside || (!acted && !outward && !reason))) {
      st.idle = (st.idle ?? 0) + 1;
      if (st.idle >= ceoSettings.idleLimit) {
        st.continue = false;
        st.idle = 0;
        stuck = true;
        note.push(lacksOutside ? `Your last ${ceoSettings.idleLimit} completion reports did not include the required outward action. `
          + "The shell stopped the loop until the next event."
          : `Your last ${ceoSettings.idleLimit} blocks with "continue" brought no result, message or commit. The shell stopped `
          + "the loop until the next event.");
        log(`Unit ${name}: idle, waiting`);
      }
    } else st.idle = 0;
    // whoever leads must learn when work is done or stuck, instead of waiting for the next wake-up call
    if (build) await buildNext(c, v, name, st, goal, stuck, answer, note);
    else if (planning) await planNext(c, v, name, st, goal, stuck, answer, note);
    if (lacksOutside) {
      finished = false; // a reasoned no is not a completion
      if (!stuck) note.push(ONLY_OUTSIDE);
    }
    if (!(build || planning) && finished && goal === "complete" && st.order_open) {
      // an independent check reads the evidence against "Done when" before the order counts as done; a review order of
      // the shell is checked in the build plan itself, where its result must stand
      const results = (answer.results ?? []).map((e) => `- ${e.what} (evidence: ${e.evidence})`).join("\n");
      const reviewed = /^Review milestone (M\d+) /.exec(job.source === "shell" && job.project ? job.text ?? "" : "");
      const inPlan = reviewed ? reviewDone(job.project!, reviewed[1]) : null;
      const verdict = inPlan !== null ? { done: inPlan, missing: `Below "## ${reviewed![1]}" in docs/STORIES.md there is neither `
        + `"Reviewed: yes (date, evidence)" nor a recorded defect as a story with status todo.` }
        : await doneCheck.check(c, order(name).text ?? "", `${answer.goal?.proof ?? ""}\n${results}${deliveredText(name, st.order_since, answer.messages)}`.trim());
      if (!verdict.done) {
        finished = false;
        st.continue = true;
        note.push(`An independent check does not accept the order as done yet: ${verdict.missing} Finish it, or show the evidence.`);
        log(`Unit ${name}: done-check refused (${verdict.missing.slice(0, 120)})`);
      }
    }
    // waiting for a colleague's answer to a request opened for this order is not stuck: the answer wakes the unit,
    // and the CEO is not woken in between
    const waitingOn = st.order_open && !(build || planning) && (goal === "blocked" || (stuck && !finished))
      ? Object.entries(allRequests()).filter(([, r]) => r.status === "open" && r.from === name
        && r.time.slice(0, 16) >= (st.order_since ?? "").slice(0, 16)).map(([id]) => id)
      : [];
    if (waitingOn.length) {
      st.continue = false;
      note.push(`Your order stays open while you wait for the answer to ${waitingOn.join(", ")}; it wakes you. The CEO is `
        + "not woken for it. If only the CEO or the founder can remove the obstacle, write to the CEO yourself.");
      log(`Unit ${name}: waits for ${waitingOn.join(", ")}, order stays open`);
    } else if (st.order_open && !(build || planning) && (finished || stuck || goal === "blocked")) {
      delete st.order_open;
      st.continue = false;
      const results = (answer.results ?? []).map((e) => `${e.what.replace(/\.+$/, "")} (evidence: ${e.evidence})`).join("; ");
      const proof = (answer.goal?.proof ?? "").trim();
      const reported = proof ? `Evidence: ${mask(proof).slice(0, 1500)}` : results ? `Reported: ${mask(results).slice(0, 1500)}`
        : "No result was reported in this block.";
      const to = order(name).report_to || "ceo"; // orders from the shell report to the unit that waits
      const next = startQueued(name);
      const after = next ? ` ${next}` : "";
      if (finished && goal !== "blocked") {
        st.orders_done = (st.orders_done ?? 0) + 1;
        deliver("shell", to, `${label(v)} finished the order${to === "ceo" && !next ? " and is waiting for you" : ""}. ${reported}${after}`, true);
      } else {
        deliver("shell", "ceo", `${label(v)} is stuck on the order and waiting for you; the goal is not met. ${reported}${after}`, true);
      }
    }
  } else if (!reason) {
    restoreInbox(name, messages);
    st.errors = (st.errors ?? 0) + 1;
    const retry = ceoSettings.retryMinutes;
    const wait = retry[Math.min(st.errors, retry.length) - 1];
    st.retry_after = isoLocal(addMinutes(unitNow(), wait));
    const error = runtimeError(events, runDir);
    dropLostConversation(st, error);
    log(`Unit ${name}, Block ${blockId} without answer (exit ${code}): ${error}; retry in ${wait} min`);
    if (st.errors === 3) {
      deliver(name, "ceo", `My last three blocks ended without an answer (${error.slice(0, 200)}). The shell keeps trying.`, true);
    }
  }
  if (v.work_folder) {
    const dirty = gitLines(a.work_folder, "status", "--porcelain");
    if (dirty.length) note.push(`${basename(a.work_folder)} has ${dirty.length} uncommitted changes. Commit your work in clear commits.`);
  }
  if (stop) {
    st.stopped = stop;
    st.continue = false;
    notify(`I stopped ${label(v)}: the unit tried ${stop}. The call may already have run. It only continues when the CEO gives it a new order.`, "problem");
    deliver(name, "ceo", `The shell stopped me: I tried ${stop}. I only continue with a new order.`, true);
    log(`Unit ${name}, Block ${blockId} stopped: ${stop}`);
  }
  if (answer) {
    st.rested = kind === "wake_up" && !st.continue;
    st.asleep = answer.status === "asleep" && !st.continue;
    // a unit that finds nothing to do tends to ask for the next hour again and again: after the second empty wake-up call
    // the pause doubles, up to a working day's half; anything else that wakes it, or a result, starts over
    const empty = st.rested && !st.order_due && !answer.results?.length && !answer.outside_actions?.length && (head === null || headOf(a) === head);
    st.empty_wakes = empty ? (st.empty_wakes ?? 0) + 1 : 0;
    if (st.empty_wakes > 1 && st.next_due) {
      const pause = isoLocal(addHours(unitNow(), Math.min(8, 2 ** (st.empty_wakes - 1))));
      if (parseIso(pause) > parseIso(st.next_due)) st.next_due = pause;
    }
  }
  st.last_end = isoLocal(unitNow());
  note.push(...memoryHygiene(v.memory));
  saveUnit(name, st);
  publish(v);
  commitMemory(v.memory, `Block ${blockId}`);
  commitKnowledge(label(v), `Block ${blockId}`);
  countSkillUse(runDir, name);
  announceSkills(label(v));
  takeSkillRequests(name, label(v));
  writeJson(join(runDir, "outcome.json"), { block: blockId, reason, stopped: stop, exit: code, reply: Boolean(answer), usage });
  forgetWeekTokens();
  log(`Unit ${name}, Block ${blockId} finished${reason ? ` (${reason})` : ""}`);
}

/** Carries out the answer. Returns the number of actions that count as progress. */
export async function apply(_c: CeoConfig, v: Unit, name: string, st: UnitState, a: Partial<UnitAnswer>, note: string[]): Promise<number> {
  let acted = 0;
  const allowed = v.fields ?? [];
  if (a.founder_task) note.push(askFounder(name, label(v), a.founder_task));
  if (a.human_help?.reason) {
    if (a.human_help.browser && !browserProfile(v).includes(rules.signedIn)) {
      note.push("Human help not requested: this unit does not have access to the shared browser.");
    } else {
      note.push(a.human_help.browser ? await askForBrowserHelp(name, label(v), a.human_help.reason, a.human_help.page)
        : askForHelp(name, label(v), a.human_help.reason));
    }
    a.status = statusAfterHelp(name, a.status ?? "continue");
  }
  if (a.pipeline?.length) {
    if (v.pipeline) {
      const [changed, problems] = updatePipeline(a.pipeline as NewEntry[], unitToday());
      note.push(...problems);
      acted += changed;
    } else note.push("The field pipeline belongs to sales.");
  }
  for (const i of a.ideas ?? []) {
    // ideas from research; the founder decides in HQ
    if (!allowed.includes("ideas")) {
      note.push("The field ideas belongs to research.");
      break;
    }
    const id = addIdea(name, i, isoLocal(unitNow()));
    if (id) {
      acted++;
      inform(`New business idea from ${label(v)}: ${i.title}\n${(i.idea ?? "").slice(0, 500)}\nThe CEO adds an assessment; you can run or discard it in HQ.`);
      askAssessment(label(v), id, String(i.title));
    } else note.push(`Idea "${i.title ?? ""}" not taken: without a title or already open.`);
  }
  if (a.bookings?.length) {
    // costs and income from finance
    if (!allowed.includes("bookings")) note.push("The field bookings belongs to finance.");
    else {
      const fresh = a.bookings.filter((b) => book(name, b as unknown as Record<string, unknown>, isoLocal(unitNow()))).length;
      acted += fresh;
      if (fresh < a.bookings.length) {
        note.push(`${a.bookings.length - fresh} entries not taken: duplicate or without a valid date, type or amount.`);
      }
    }
  }
  for (const m of a.messages ?? []) {
    const [ok, text] = deliver(name, m.to, m.text, Boolean(m.wake));
    if (!ok) note.push(text);
    acted += ok ? 1 : 0;
  }
  for (const r of a.requests ?? []) {
    note.push(openRequest(name, r.to, r.text));
    acted++;
  }
  for (const r of a.answers ?? []) {
    const text = answerRequest(name, r.id, r.text);
    note.push(text);
    acted += text.includes("answered.") ? 1 : 0;
  }
  for (const r of a.close_requests ?? []) {
    const text = closeRequest(name, r.id, r.why);
    note.push(text);
    acted += text.includes("closed;") ? 1 : 0;
  }
  for (const e of a.results ?? []) {
    appendFileSync(join(settingsHome(), name + "_results.jsonl"), JSON.stringify({ time: isoLocal(unitNow()), what: mask(e.what),
      evidence: mask(e.evidence) }) + "\n");
    st.results = (st.results ?? 0) + 1;
    acted++;
  }
  for (const e of a.outside_actions ?? []) {
    // the shell does not see forms and ads in the browser itself
    recordOutside(label(v), `Reported: ${e.what.trim()} (${e.where.trim()}; evidence: ${e.evidence.trim()})`,
      e.whom in WHOM ? e.whom : "entry", e.euro);
    acted++;
  }
  if (a.daily_report) {
    deliver(name, "ceo", "Daily report: " + a.daily_report.trim());
    st.last_report_day = unitToday();
  }
  for (const m of a.mails ?? []) {
    if (!allowed.includes("mails")) {
      note.push("Mails from the studio address are sent by sales.");
      break;
    }
    const held = await holdMail(m, name, label(v));
    if (held) {
      note.push(held);
      continue;
    }
    acted += await execute(label(v), name, "mail", m, note);
  }
  if (a.website) {
    if (!allowed.includes("website")) note.push("The website is published by marketing.");
    else if (a.website === "live" && freedom("publish") !== "self") {
      note.push(freedom("publish") === "never" ? refused("publish") : askFirst("publish", name, label(v), "put the website live", "live"));
    } else acted += await execute(label(v), name, "website", a.website, note);
  }
  for (const p of a.posts ?? []) {
    if (!allowed.includes("posts")) {
      note.push("Posts are written by marketing.");
      break;
    }
    acted += offerPost(name, p, note);
  }
  if (a.comment_replies?.length) acted += await answerComments(name, a.comment_replies, note);
  return acted;
}

/** Carries out an action with the shell's keys; there is no pre-check. Returns 1 on success. */
async function execute(who: string, _name: string, kind: string, content: unknown, note: string[]): Promise<number> {
  let ok: boolean;
  let text: string;
  if (kind === "mail") [ok, text] = await unitActions.ceoMail(content as outreach.OutgoingMail);
  else if (kind === "website") [ok, text] = await unitActions.publishWebsite(content as string);
  else [ok, text] = [false, `Unknown action ${kind}.`];
  note.push(text);
  if (ok) recordOutside(who, text);
  return ok ? 1 : 0;
}

