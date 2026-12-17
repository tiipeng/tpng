import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDir } from "../company/project-folder.js";
import { plannedModel } from "../company/model-plan.js";
import { basename, join } from "node:path";
import { addMinutes, gitLines, isoLocal, log, outage, outageOver, parseIso, paths, secondsBetween, sleep, strftime, writeJson, writeJsonLines } from "@avs/core";
import { inbox, mailFiles } from "@avs/mail";
import { BROWSER_MCP, cleanBrowserUsage, codexChromeUsage, DEFAULT_RUNTIME, interrupt, killGroup, readEvents, rules, runtimeError, runtimeOf, startAgent, type AgentConfig, type OversightEvent } from "@avs/runtimes";
import { ceoAnswerSchema, type CeoAnswer, type CeoState, type FounderMessage } from "@avs/shared";
import { CEO, due as scheduledDue } from "../../scheduler/rules.js";
import { restoreInbox } from "../units/messages.js";
import { recordOutside } from "../units/outside.js";
import { ceoSeeds } from "../units/service.js";
import { unitNow, unitSettings } from "../units/settings.js";
import { applyAnswer } from "./answer.js";
import { agentEnv, fileHash, holdPaidApps, progressMark, workFolders } from "./means.js";
import { commitMemory, ensureCeoMemory, newConversation } from "./memory.js";
import { afterBlock, coldConversation, conversationLimit, lastBlockNote, ownInput, dropLostConversation } from "../company/conversation.js";
import { forgetWeekTokens } from "../company/token-cap.js";
import { blockPrompt, firstPrompt } from "./prompt.js";
import { commitKnowledge, ensureKnowledge } from "../company/knowledge.js";
import { announceSkills, countSkillUse, ensureSkillLibrary, ensureSkillRequests, provideSkillsTo, takeSkillRequests } from "../company/skills.js";
import { noteFallback, switchThread, usableRuntime } from "../company/fallback.js";
import { memoryHygiene } from "../company/memory-limits.js";
import { refreshObserved } from "../company/observed.js";
import { openAgentTools } from "../company/shell-tools.js";
import { restartRequested } from "../../restart.js";
import { ceoFiles, ceoSettings, config, founderMessages, inform, notify, save, state, takeFounderMessages, type CeoConfig } from "./settings.js";

/** One block of the CEO: prompt, runtime under oversight, interruption by the founder, then its answer. */

/** [occasion, trigger] for the next block or null; the rules and their order are in the scheduler. */
export const ceoDue = (st: CeoState): [string, string] | null => scheduledDue(CEO, st);

/** The folder the runtime runs in; whoever does not build runs in its memory. */
const workDir = (c: CeoConfig) => (c.memory_only ? c.memory : c.work_folder);

/** A block that never began has not seen the input: back into the inbox. */
function restore(msgs: FounderMessage[], mails: string[]): void {
  writeJsonLines(ceoFiles.founderInbox, [...msgs, ...founderMessages()]);
  if (mails.length) writeJson(mailFiles.unread, [...mails, ...inbox.unread().filter((m) => !mails.includes(m))]);
}

export async function runCeoBlock(kind: string, trigger: string): Promise<void> {
  const c = config();
  const st = state();
  // the folder it builds in was there and is gone, such as one that moved: it works from its memory, and the old place stays gone
  if (!isDir(c.work_folder)) c.memory_only = true;
  ensureCeoMemory(c, ceoSeeds);
  let blockId = strftime(unitNow(), "%Y%m%d-%H%M%S");
  while (existsSync(join(paths.logs, "ceo", blockId))) blockId += "b"; // two blocks in the same second
  const runDir = join(paths.logs, "ceo", blockId);
  mkdirSync(runDir, { recursive: true });
  const msgs = founderMessages();
  const mails = inbox.unread();
  if (newConversation(c, st)) {
    // the new conversation builds its situation report itself
    for (const key of ["situation_report", "challenged", "challenge"]) delete (st as Record<string, unknown>)[key];
  }
  // the other runtime takes over while the preferred one cannot work
  const preferred = c.runtime || DEFAULT_RUNTIME;
  const usableNow = usableRuntime(c, preferred, unitSettings.ceoStop, (st.errors ?? 0) >= 3);
  if (usableNow && usableNow.name !== preferred) Object.assign(c, { runtime: usableNow.name, model: null });
  c.model = plannedModel(c, "ceo", c.runtime || DEFAULT_RUNTIME, c.model);
  (c as AgentConfig).compact_tokens = conversationLimit(c);
  switchThread(st, preferred, c.runtime || DEFAULT_RUNTIME);
  if (preferred === DEFAULT_RUNTIME) noteFallback((c.runtime || DEFAULT_RUNTIME) !== preferred, preferred, c.runtime || DEFAULT_RUNTIME);
  const cold = coldConversation(st, conversationLimit(c), unitNow());
  if (cold) (st.notes ??= []).push(cold);
  const thread = st.thread ?? null;
  const lastNote = lastBlockNote(st, thread);
  if (lastNote) (st.notes ??= []).push(lastNote);
  if (kind === "founder" && st.stopped) {
    (st.notes ??= []).push(`The shell had stopped you: ${st.stopped}. ${c.founder} has written now.`);
    delete st.stopped;
  }
  if (!thread) delete st.company_introduced;
  const rt = runtimeOf(c);
  const [env, hints] = agentEnv(c);
  hints.push(...holdPaidApps(c));
  Object.assign(env, rt.env(c));
  const mark = progressMark(c);
  const journal = fileHash(join(c.memory, "JOURNAL.md"));
  // a resumed block does not read its means again: the browsers are named each time
  const chromeHint = thread && (c.runtime || DEFAULT_RUNTIME) === DEFAULT_RUNTIME && isDir(rules.signedIn)
    ? [codexChromeUsage(BROWSER_MCP), cleanBrowserUsage()].filter(Boolean).join("\n\n") || null : null;
  refreshObserved();
  const prompt = (thread ? "" : firstPrompt(c)) + blockPrompt(c, st, trigger, msgs, mails, blockId, hints)
    + (chromeHint ? `\n\n${chromeHint}` : "");
  writeFileSync(join(runDir, "prompt.md"), prompt);
  takeFounderMessages(msgs);
  inbox.markRead(mails);
  st.notes = [];
  delete st.continue;
  log(`CEO block ${blockId} (${trigger})${thread ? "" : ", new conversation"}`);
  const schema = join(runDir, "ceo.schema.json");
  writeFileSync(schema, JSON.stringify(ceoAnswerSchema()));
  await using _shellTools = await openAgentTools(c as AgentConfig, env);
  let proc;
  try {
    // The folder may have moved while the tools opened. Keep the unread input for a fresh prompt.
    if (!isDir(workDir(c))) {
      restore(msgs, mails);
      return;
    }
    provideSkillsTo(workDir(c), "ceo");
    mkdirSync(mailFiles.files, { recursive: true, mode: 0o700 });
    // the CEO works in the browser with the founder's sign-ins and may write its profile
    const browser = isDir(rules.signedIn) ? [rules.signedIn] : [];
    proc = startAgent(rt.command(c, thread, runDir, prompt, schema, [mailFiles.files, ...browser, ensureKnowledge(), ensureSkillLibrary(), ensureSkillRequests("ceo")]), { cwd: workDir(c), env,
      stdout: join(runDir, "events.jsonl"), stderr: join(runDir, "stderr.log") });
  } catch (e) {
    restore(msgs, mails);
    throw e;
  }
  st.block = { id: blockId, pid: proc.pid, start: isoLocal(unitNow()), occasion: kind };
  save(st);
  const watch = rt.watcher(c, thread, runDir);
  let reason: string | null = null;
  let stop: string | null = null;
  let linkedinSeen = false;
  let outward = 0;
  let browserUse = 0;
  const leaked: string[] = [];
  const deadline = Date.now() + (c.block_minutes ?? 90) * 60_000;
  const handle = (events: OversightEvent[]) => {
    for (const [level, text] of events) {
      if (level === "stop" && !stop) stop = text;
      else if (level === "report") {
        outward++;
        inform(`The CEO just ${text}`);
        recordOutside("CEO", text);
      } else if (level === "key") {
        leaked.push(text);
        notify(`The CEO's conversation just contained ${text}. It is now in the runtime's history file on this Mac. A test key is `
          + "harmless; a real key should be renewed.", "problem");
      } else if (level === "signed_in") browserUse++;
      else if (level === "linkedin") linkedinSeen = true;
    }
  };
  while (proc.exitCode() === null) {
    await sleep(ceoSettings.poll);
    if (!watch.thread) {
      const started = rt.thread(runDir);
      if (started) watch.follow(started);
    }
    handle(watch.poll());
    const waiting = founderMessages();
    if (stop) reason = "stop";
    else if (existsSync(join(paths.state, "PAUSE"))) reason = "pause";
    else if (waiting.length && secondsBetween(parseIso(waiting[waiting.length - 1].time), unitNow()) >= ceoSettings.quietSeconds) reason = "founder";
    else if (Date.now() > deadline) reason = "at_time";
    if (reason) {
      await interrupt(proc);
      break;
    }
  }
  const code = await proc.done;
  rt.finish(runDir);
  if (!watch.thread) watch.follow(rt.thread(runDir) ?? "");
  handle(watch.poll());
  if (stop && reason !== "stop") reason = "stop";
  await finish(c, blockId, runDir, thread, reason, stop, msgs, mails, linkedinSeen, code, kind, mark, journal, outward, leaked, browserUse);
}

async function finish(c: CeoConfig, blockId: string, runDir: string, thread: string | null, reason: string | null, stop: string | null,
  msgs: FounderMessage[], mails: string[], linkedinSeen: boolean, code: number | null, kind: string, mark: string, journal: string | null,
  outward: number, leaked: string[], browserUse: number): Promise<void> {
  const st = state();
  delete st.block;
  st.thread = thread || runtimeOf(c).thread(runDir);
  st.last_block = blockId;
  st.last_end = isoLocal(unitNow());
  const firmMessages = st.company_inbox ?? [];
  delete st.company_inbox;
  let answer: CeoAnswer | null = null;
  try {
    answer = JSON.parse(readFileSync(join(runDir, "answer.json"), "utf8"));
  } catch {
    // no answer
  }
  const events = readEvents(join(runDir, "events.jsonl"));
  const usage = runtimeOf(c).usage(events, runDir);
  const own = ownInput(usage, st.tokens_total);
  st.tokens_total = usage?.input_tokens ?? 0;
  afterBlock(st, conversationLimit(c), own, usage?.turns);
  const note = (st.notes ??= []);
  if (stop) {
    st.stopped = stop;
    notify(`I stopped the CEO: it tried ${stop}. The call may already have run. It only continues when you write to it.`, "problem");
    log(`CEO block ${blockId} stopped: ${stop}`);
  } else if (reason === "founder") note.push(`Your last block was interrupted because ${c.founder} wrote.`);
  else if (reason === "pause") {
    note.push(`Your last block was interrupted because ${c.founder} paused.`);
    st.continue = true;
  } else if (reason === "at_time") {
    note.push(`Your last block was interrupted after ${c.block_minutes ?? 90} minutes (block limit). Continue there.`);
    st.continue = true;
  }
  let acted = 0;
  if (answer) {
    delete st.retry_after;
    st.errors = 0;
    acted = await applyAnswer(c, st, answer, blockId, kind);
  } else if (!reason) {
    // a block without an answer and without interruption: runtime error. Put the input back, retry later.
    st.errors = (st.errors ?? 0) + 1;
    const retry = ceoSettings.retryMinutes;
    const wait = retry[Math.min(st.errors, retry.length) - 1];
    st.retry_after = isoLocal(addMinutes(unitNow(), wait));
    const error = runtimeError(events, runDir);
    dropLostConversation(st, error);
    log(`CEO block ${blockId} without answer (exit ${code}): ${error}; retry in ${wait} min`);
    restore(msgs, mails); // the block did not answer them
    restoreInbox("ceo", firmMessages);
    if (st.errors === 3) notify(`The CEO is stuck right now: its last three blocks ended without an answer (${error.slice(0, 200)}). I keep trying.`, "problem");
  }
  if (linkedinSeen && !answer?.linkedin_actions) note.push("The shell saw LinkedIn calls; count connection requests and messages in linkedin_actions.");
  for (const kindOfKey of new Set(leaked)) {
    note.push(`Your last block contained ${kindOfKey} in a call or an output. Never output keys. Tell ${c.founder} whether it must be renewed and how.`);
  }
  checkWork(c, st, note, answer, reason, mark, journal, outward + acted + browserUse); // the browser counts
  if (answer) st.rested = kind === "wake_up" && !st.continue;
  delete (st as Record<string, unknown>).outside_in_block;
  (st.notes ??= []).push(...memoryHygiene(c.memory));
  save(st);
  commitMemory(c.memory, `Block ${blockId}`);
  commitKnowledge("CEO", `Block ${blockId}`);
  countSkillUse(runDir, "ceo");
  announceSkills("the CEO");
  takeSkillRequests("ceo", "The CEO");
  writeJson(join(runDir, "outcome.json"), { block: blockId, reason, stopped: stop, exit: code, reply: Boolean(answer), usage });
  forgetWeekTokens();
  log(`CEO block ${blockId} finished${reason ? ` (${reason})` : ""}`);
}

/** After the block: commit note, journal, idle brake. */
function checkWork(c: CeoConfig, st: CeoState, note: string[], answer: CeoAnswer | null, reason: string | null, mark: string,
  journal: string | null, acted: number): void {
  for (const d of workFolders(c)) {
    const dirty = gitLines(d, "status", "--porcelain");
    if (dirty.length) {
      note.push(`The folder ${basename(d)} has ${dirty.length} uncommitted changes. Save your state in traceable commits (or put `
        + "files that don't belong in the repository into .gitignore).");
    }
  }
  if (answer && !reason && journal !== null && fileHash(join(c.memory, "JOURNAL.md")) === journal) {
    note.push("You did not add to JOURNAL.md in your last block.");
  }
  if (!answer) return;
  if (!st.continue || acted || progressMark(c) !== mark) {
    st.idle = 0;
    return;
  }
  st.idle = (st.idle ?? 0) + 1;
  if (st.idle >= ceoSettings.idleLimit) {
    st.continue = false;
    st.idle = 0;
    note.push(`Your last ${ceoSettings.idleLimit} blocks with "continue" brought no commit, no file change, no order, no action `
      + `reaching the outside and no work in the signed-in browser. I will wake you again at the wake-up call, on a message from ${c.founder} or a new mail.`);
    log("CEO: idle, waiting for the wake-up call");
  }
}

/** After a hard abort of the shell: end the orphaned block; the next one resumes the conversation. */
export function recoverCeo(): void {
  const st = state();
  const b = st.block;
  if (!b) return;
  delete st.block;
  killGroup(b.pid, parseIso(b.start));
  log(`Orphaned CEO block ${b.id} ended`);
  (st.notes ??= []).push(`Your block ${b.id} was aborted by a restart of the shell.`);
  st.continue = true;
  save(st);
}

/** New mail comes in beside the CEO's blocks, so a customer's mail or the founder's yes does not wait until one ends. */
export async function serveMail(stopped: () => boolean = () => false): Promise<void> {
  while (!stopped()) {
    try {
      await inbox.fetchMail(log);
      outageOver("mailbox", "Mailbox");
    } catch (e) {
      outage("mailbox", `Mailbox not reachable: ${(e as Error).message}`); // short gaps are normal
    }
    await sleep(ceoSettings.mailPollSeconds);
  }
}

/** The CEO's own loop in the service. */
export async function serveCeo(stopped: () => boolean = () => false): Promise<void> {
  while (!stopped()) {
    try {
      // a requested restart waits for the running blocks, so no new one starts
      const trigger = restartRequested() ? null : ceoDue(state());
      if (trigger) await runCeoBlock(trigger[0], trigger[1]);
    } catch (e) {
      // an error in the CEO must not stop the service
      log(`CEO block aborted: ${(e as Error).stack ?? e}`);
      const st = state();
      delete st.block;
      st.retry_after = isoLocal(addMinutes(unitNow(), 10));
      save(st);
    }
    await sleep(ceoSettings.poll);
  }
}
