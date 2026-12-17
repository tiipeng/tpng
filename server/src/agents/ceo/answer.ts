import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { addHours, credentials, instance, isoLocal, log, readJson, SERVICES, strftime, today, writeJson } from "@avs/core";
import { inbox, outreach } from "@avs/mail";
import { mask } from "@avs/runtimes";
import type { CeoAnswer, CeoState } from "@avs/shared";
import { telegram } from "@avs/telegram";
import { ceoPublish } from "@avs/hosting";
import { similarity } from "../../text/similarity.js";
import { addIdea, allIdeas, putIdea } from "../ideas.js";
import { setRoutine, stopRoutine } from "../company/routines.js";
import { takeOver } from "../plans.js";
import { putTracks } from "../tracks.js";
import { access, checkExchange } from "../units/accesses.js";
import { staff } from "../units/hiring.js";
import { deliver } from "../units/messages.js";
import { assign } from "../units/orders.js";
import { recordOutside } from "../units/outside.js";
import { offerPost, postDecision } from "../units/posts.js";
import { answerComments } from "../company/comments.js";
import { askFirst, freedom, holdMail, refused } from "../company/freedom.js";
import { setWeeklyGoal } from "../units/goals.js";
import { brakeText } from "../company/deadlines.js";
import { projectMetrics } from "../company/project-goals.js";
import { askFounder } from "../company/founder-tasks.js";
import { assignCompanyKey } from "../../hq/keys.js";
import { askForBrowserHelp, askForHelp, statusAfterHelp } from "../company/handoff.js";
import { unitNow } from "../units/settings.js";
import { founderFiles } from "./files.js";
import { nightEnd } from "./prompt.js";
import { archive, ceoFiles, ceoSettings, config, dialog, founderMessages, founderWords, inform, notify, todayCounts, type CeoConfig } from "./settings.js";

/** The CEO's answer: the shell carries out every field it has. */

const LOCAL_PATH = /(?<![\w.])\/(?:Users|home|private|tmp)\/[^\s)]*[^\s).,;:!?]/g;

/** The actions with the shell's keys the CEO can trigger; tests replace them. */
export const ceoActions = {
  ceoMail: (m: outreach.OutgoingMail): Promise<[boolean, string]> => outreach.ceoMail(m, true),
  publishWebsite: (mode: string): Promise<[boolean, string]> => ceoPublish(mode),
  sendFile: (path: string, caption: string): Promise<number | null> => telegram.sendFile(path, caption),
};

const norm = (s: string) => s.split(/\s+/).filter(Boolean).join(" ").toLowerCase();

/** The metrics GOAL.md names, written in backticks like `paying_customers`, and those the projects' deadlines name. */
export function goalMetrics(): Set<string> {
  const text = existsSync(ceoFiles.goal) ? readFileSync(ceoFiles.goal, "utf8") : "";
  return new Set([...[...text.matchAll(/`([a-z][a-z0-9_]*)`/g)].map((m) => m[1]), ...projectMetrics()]);
}

/** True if a quote in „…“ or "…" (at least 10 characters) comes verbatim from a founder message. */
export function quotesFounder(evidence: string): boolean {
  const said = [...founderMessages(), ...dialog()].filter((m) => m.source !== "ceo").map((m) => norm(m.text));
  const quotes = [...evidence.matchAll(/„([^“]{10,})“|"([^"]{10,})"/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean) as string[];
  return quotes.some((q) => said.some((s) => s.includes(norm(q))));
}

export const mailEvidence = (evidence: string): boolean =>
  [...evidence.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)].some((m) => inbox.mail(m[0]) !== null);

/** Links to local files become their name, paths are dropped: the founder reads on the phone. */
export function founderText(text: string): string {
  return text.replace(/\[([^\]]+)\]\((\/[^)]+)\)/g, "$1 (attached)").replace(LOCAL_PATH, "(file attached)");
}

/** True if the text is almost the same as one of the CEO's last three messages. */
export function repeats(text: string): boolean {
  const recent = dialog().filter((m) => m.source === "ceo").map((m) => norm(m.text)).slice(-3);
  return recent.some((r) => similarity(norm(text), r) >= ceoSettings.similar);
}

async function sendFiles(files: string[]): Promise<void> {
  for (const file of files) {
    try {
      await ceoActions.sendFile(file, basename(file));
    } catch (e) {
      log(`Attachment NOT sent: ${(e as Error).message}`);
    }
  }
}

/** Carries out the answer. Returns how many actions reaching the outside succeeded. */
/** The first sentence of a text, for a short message. */
const firstSentence = (t: string): string => /^[\s\S]*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t;

export async function applyAnswer(c: CeoConfig, st: CeoState, a: CeoAnswer, _blockId: string, kind: string | null = null): Promise<number> {
  const note = (st.notes ??= []);
  let acted = 0;
  if (kind === "week") {
    // planned this week; a strand still without a goal wakes it again tomorrow at the earliest
    st.week_planned = isoLocal(unitNow());
    st.goals_checked = today();
  }
  let outsideCount = 0; // what a stranger can see; orders to our own people do not count here
  const counts = todayCounts(st);
  counts.linkedin = (counts.linkedin ?? 0) + (a.linkedin_actions || 0);
  for (const m of a.mails ?? []) {
    const held = await holdMail(m, "ceo", "The CEO");
    if (held) {
      note.push(held);
      continue;
    }
    const [ok, text] = await ceoActions.ceoMail(m);
    note.push(text);
    if (ok) {
      acted++;
      outsideCount++;
      recordOutside("CEO", text);
      inform(`The CEO just sent a mail from the studio address: ${text.replace("Mail ", "")}`);
    }
  }
  if (a.website && c.memory_only) note.push("Marketing publishes the website now. Give that unit an order.");
  else if (a.website === "live" && freedom("publish") !== "self") {
    note.push(freedom("publish") === "never" ? refused("publish") : askFirst("publish", "ceo", "The CEO", "put the website live", "live"));
  } else if (a.website) {
    const [ok, text] = await ceoActions.publishWebsite(a.website);
    note.push(text);
    acted += ok ? 1 : 0;
    if (ok && a.website === "live") {
      outsideCount++;
      recordOutside("CEO", text);
    }
    inform(ok ? text : `The CEO wanted to publish the website: ${text}`);
  }
  const metrics = readJson<Record<string, { value: number; evidence: string; since: string }>>(ceoFiles.metrics, {});
  const named = goalMetrics();
  for (const m of a.metrics ?? []) {
    if (!named.has(m.metric)) {
      note.push(`Metric ${m.metric} not taken over: GOAL.md names no such metric.`);
      continue;
    }
    if (m.metric in (instance.values.postiz_metrics ?? {})) {
      note.push(`Metric ${m.metric} not taken over: the shell reads it from Postiz every day.`);
      continue;
    }
    const old = metrics[m.metric]?.value ?? 0;
    if (m.value > old && !(quotesFounder(m.evidence) || mailEvidence(m.evidence))) {
      note.push(`Metric ${m.metric} at ${m.value} not taken over: the evidence neither quotes ${c.founder} verbatim nor names a received mail.`);
      continue;
    }
    metrics[m.metric] = { value: m.value, evidence: m.evidence, since: isoLocal(unitNow(), "minutes") };
  }
  writeJson(ceoFiles.metrics, metrics);
  for (const e of a.decisions ?? []) {
    if (!quotesFounder(`„${e.quote}“`)) {
      note.push(`Decision "${e.decision}" not recorded: the quote is not verbatim from ${c.founder}.`);
      continue;
    }
    appendFileSync(join(c.memory, "DECISIONS.md"), `- **${e.decision}** „${e.quote}“ (${strftime(unitNow(), "%d.%m.%Y")})\n`);
  }
  if (st.exchange) checkExchange(st, a, note);
  if (a.plan) {
    const [texts, founder] = await takeOver(a.plan);
    note.push(...texts);
    if (founder) inform(founder);
  }
  if (a.tracks?.length) {
    const [texts, founder] = putTracks(a.tracks);
    note.push(...texts);
    if (founder) inform(founder);
  }
  for (const w of a.weekly_goals ?? []) {
    const text = setWeeklyGoal(w.to, w.goal, w.measured_by);
    note.push(text);
    acted += text.startsWith("The weekly goal") ? 1 : 0;
  }
  for (const n of a.idea_assessments ?? []) {
    // the CEO's assessment of an idea from research; the founder sees it next to the idea and decides
    const idea = allIdeas()[n.id];
    if (!idea) {
      note.push(`Assessment for idea ${n.id} not taken: there is no such idea.`);
      continue;
    }
    putIdea(n.id, { ceo_note: n.assessment.trim().slice(0, 6000), ceo_note_time: isoLocal(unitNow()) });
    notify(`New idea "${idea.title}". CEO: ${firstSentence(n.assessment.trim()).slice(0, 300)} Run or discard it in HQ.`, "decide");
    acted++;
  }
  for (const p of a.proposals ?? []) {
    // a new project the CEO proposes; the founder runs or discards it in HQ
    const id = addIdea("ceo", p, isoLocal(unitNow()));
    if (!id) {
      note.push(`Proposal "${p.title}" not taken: without a title or already open.`);
      continue;
    }
    putIdea(id, { ceo_note: "My own proposal.", ceo_note_time: isoLocal(unitNow()) });
    notify(`The CEO proposes a new project: "${p.title.trim()}". ${firstSentence(p.idea.trim()).slice(0, 300)} Run or discard it in HQ.`, "decide");
    note.push(`Proposal "${p.title}" waits for ${c.founder}.`);
    acted++;
  }
  for (const r of a.routines ?? []) {
    note.push(setRoutine(r.to, r.text, r.when));
    acted++;
  }
  for (const id of a.stop_routines ?? []) note.push(stopRoutine(id) ? `Routine ${id} stopped.` : `There is no routine ${id}.`);
  if (a.founder_task) note.push(askFounder("ceo", "CEO", a.founder_task));
  if (a.human_help?.reason) {
    note.push(a.human_help.browser ? await askForBrowserHelp("ceo", "CEO", a.human_help.reason, a.human_help.page)
      : askForHelp("ceo", "CEO", a.human_help.reason));
    a.status = statusAfterHelp("ceo", a.status ?? "continue");
  }
  // whom the CEO brings in or lets go comes before the orders it gives them
  for (const [h, on] of [...(a.hires ?? []).map((x) => [x, true] as const), ...(a.releases ?? []).map((x) => [x, false] as const)]) {
    const [text, done] = staff(h.role, h.why, on);
    note.push(text);
    acted += done ? 1 : 0;
  }
  for (const z of a.accesses ?? []) {
    // the CEO hands out its access itself, before the orders
    note.push(access(z.to, z.connection, z.give, z.reason));
    acted++;
  }
  for (const k of a.project_keys ?? []) {
    const text = assignCompanyKey(k.project, k.key, k.service);
    note.push(text);
    acted += text.startsWith("Key not assigned") ? 0 : 1;
  }
  for (const job of a.orders ?? []) {
    const text = assign(job.to, `${job.text}\n\nDone when: ${job.done_when}`, { serves: job.project });
    note.push(text);
    acted += /^Your order is with|waits in its queue/.test(text) ? 1 : 0;
  }
  for (const m of a.messages ?? []) {
    const [ok, text] = deliver("ceo", m.to, m.text, m.wake);
    if (!ok) note.push(text);
    acted += ok ? 1 : 0;
  }
  // posts the CEO wrote itself wait like a unit's: for the founder's yes or for the CEO's own decision
  for (const p of a.post_drafts ?? []) acted += offerPost("ceo", p, note);
  if (a.comment_replies?.length) acted += await answerComments("ceo", a.comment_replies, note);
  for (const d of freedom("post") === "self" ? a.posts ?? [] : []) {
    // the CEO approves posts itself
    note.push(await postDecision(d.nr, d.ok, d.wish ?? "", true, d.at ?? null));
    acted++;
    outsideCount += d.ok ? 1 : 0;
  }
  for (const m of a.means_requests ?? []) {
    appendFileSync(join(c.memory, "REQUESTS.md"), `\n## ${m.what} (${strftime(unitNow(), "%d.%m.%Y")})\n- Who: `
      + `${m.who === "development" ? "Development" : c.founder}\n- What for: ${m.what_for}\n- Cost: ${m.cost}\n- Steps: ${m.steps}\n- Status: open\n`);
  }
  let parts = a.message ? [a.message.trim()] : [];
  if (parts.length && kind !== "founder" && repeats(founderText(parts[0]))) {
    note.push(`I did not send your message to ${c.founder}: it says almost the same as one of the last ones.`);
    parts = [];
  }
  for (const m of a.means_requests ?? []) {
    // only what the founder can do personally appears as a task
    if (m.who === "development") {
      parts.push(founderWords.say(`To development${SERVICES.maintenance.wanted!() ? " (nothing for you to do)" : ""}: ${m.what.replace(/[. ]+$/, "")}. What for: ${m.what_for.replace(/[. ]+$/, "")}. `
        + (SERVICES.maintenance.wanted!() ? "It sees this at the maintenance round or when you talk to it."
          : "It is in HQ under \"For you\", to pass on to whoever looks after tpng.")));
    } else {
      parts.push(founderWords.say(`I need from you: ${m.what}\nWhat for: ${m.what_for}\nCost: ${m.cost}\nYour steps: ${m.steps}`));
    }
  }
  const brake = a.brake ? brakeText(a.brake, st.brake_at) : null;
  if (brake) {
    parts.push(founderWords.say(brake));
    st.brake_at = isoLocal(unitNow());
  }
  if (a.daily_report) {
    parts.push("Daily report\n" + a.daily_report.trim());
    st.last_report_day = today();
  }
  if (parts.length) {
    const linked = (a.message ?? "").match(LOCAL_PATH) ?? [];
    const text = mask(founderText(parts.join("\n\n———\n\n")));
    // HQ offers them with the message, so a founder without Telegram gets them too
    const files = founderFiles(c, [...new Set([...(a.attachments ?? []), ...linked])].slice(0, 5));
    archive([{ time: isoLocal(unitNow()), source: "ceo", text, ...(files.length ? { files } : {}) }]);
    // Telegram only when the founder wrote or must act; everything else waits in the CEO chat of HQ
    const needed = Boolean(brake) || (a.means_requests ?? []).some((m) => m.who !== "development");
    if (kind === "founder" || needed) {
      notify(text, "you");
      if (files.length && credentials.has("telegram-bot")) await sendFiles(files);
    } else inform("CEO: " + text);
  }
  st.continue = ["continue", "night"].includes(a.status);
  if (a.status === "night") st.night_until = isoLocal(nightEnd(config(), unitNow()));
  st.next_due = isoLocal(addHours(unitNow(), a.next_wake_up_hours));
  (st as Record<string, unknown>).outside_in_block = outsideCount;
  return acted;
}
