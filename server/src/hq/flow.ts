import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { isoLocal, parseIso, paths, readJson, readJsonLines, today } from "@avs/core";
import { mask } from "@avs/runtimes";
import { openApprovals } from "../agents/company/freedom.js";
import { openFounderTasks } from "../agents/company/founder-tasks.js";
import { allRequests } from "../agents/company/requests.js";
import { config, state as ceoState } from "../agents/ceo/settings.js";
import { allIdeas } from "../agents/ideas.js";
import { channel } from "../agents/units/messages.js";
import { posts as allPosts } from "../agents/units/posts.js";
import { home, settings as unitSettingsOf, unitNow, unitState } from "../agents/units/settings.js";
import { short } from "./text.js";
import { blockUsage } from "./usage.js";
import { pictureOf } from "./views.js";

/**
 * Flow: how the company works on one day. Everyone works in blocks: they wake, work on one thing, hand it on and rest.
 * Per person the day's blocks and when the next one comes; the handoffs between them (orders, requests, messages);
 * who waits for whom right now; and what was made. A block opened shows why it started, what happened in it, which
 * files it changed and what it cost. Read only, from the logs and the state the shell keeps anyway.
 */

const BLOCK = /^\d{8}-\d{6}/;
const hm = (iso: string): string => iso.slice(11, 16);

/** "HH:MM" today, else "dd.mm. HH:MM". */
function when(iso: string, day: string): string {
  return iso.slice(0, 10) === day ? hm(iso) : `${iso.slice(8, 10)}.${iso.slice(5, 7)}. ${hm(iso)}`;
}

const blockStart = (id: string): string => `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}`;

/** The occasion a block's prompt names, in plain words: the scheduler's notes for the agent made short for the founder. */
function triggerOf(dir: string): string {
  const prompt = existsSync(join(dir, "prompt.md")) ? readFileSync(join(dir, "prompt.md"), "utf8") : "";
  return plainTrigger((/^(?:Trigger|Auslöser): (.*)$/m.exec(prompt)?.[1] ?? "").trim());
}

const PLAIN: [RegExp, string][] = [
  [/^New order( from [^(]+?)?\s*\(ORDER\.md\)\.?$/, "New order$1"],
  [/^Wake-up call\. No open order: work on your weekly goal on your own\.?$/, "Wake-up call: weekly goal"],
  [/^Wake-up call\. Continue where it brings the most for the order\.?$/, "Wake-up call: the order"],
  [/^Wake-up call\. Continue where it brings the most\.?$/, "Wake-up call"],
  [/^Request (r\d+ )?from ([^:.]+?)[:.].*$/s, "Request from $2"],
  [/^New mail to the studio address\.?$/, "New mail"],
];
export const plainTrigger = (text: string): string => PLAIN.reduce((s, [re, to]) => s.replace(re, to), text).trim();

interface Person { id: string; name: string; title: string; image: string | null; wake: string; active: boolean }

export function people(): Person[] {
  const c = config();
  const [, bs] = unitSettingsOf();
  return [{ id: "ceo", name: c.person || "CEO", title: c.person ? "Your AI employee" : "Leads the company", image: pictureOf("ceo", c.picture), wake: c.ceo_on_call ? "on_call" : "regular", active: true },
    ...Object.entries(bs).filter(([, v]) => v.active).map(([id, v]) => ({ id, name: v.person || v.title || id, title: v.title || id,
      image: pictureOf(v.person, v.picture), wake: String(v.wake ?? "order"), active: true }))];
}

export interface FlowBlock { id: string; start: string; end: string | null; minutes: number | null; trigger: string; state: "done" | "running" | "failed" }

/** The blocks of a person that began on the day (YYYY-MM-DD), oldest first. */
function blocksOf(who: string, day: string, running: string | undefined): FlowBlock[] {
  const dir = join(paths.logs, who);
  if (!existsSync(dir)) return [];
  const prefix = day.replaceAll("-", "");
  return readdirSync(dir).filter((b) => BLOCK.test(b) && b.startsWith(prefix)).sort().map((id) => {
    const out = join(dir, id, "outcome.json");
    const start = blockStart(id);
    if (!existsSync(out)) {
      const live = id === running;
      return { id, start: hm(start), end: null, minutes: live ? Math.max(0, Math.round((unitNow().getTime() - parseIso(start).getTime()) / 60_000)) : null,
        trigger: short(triggerOf(join(dir, id)), 160), state: live ? "running" : "failed" };
    }
    const o = readJson<{ reply?: boolean; stopped?: string | null; reason?: string | null }>(out, {});
    const endTime = statSync(out).mtime;
    return { id, start: hm(start), end: hm(isoLocal(endTime)), minutes: Math.max(0, Math.round((endTime.getTime() - parseIso(start).getTime()) / 60_000)),
      trigger: short(triggerOf(join(dir, id)), 160), state: o.reply && !o.stopped && !o.reason ? "done" : "failed" };
  });
}

/** When a person works next: a time, or what wakes them. */
function nextOf(p: Person, st: { next_due?: string; block?: unknown }, day: string): { at: string | null; why: string; due?: string } {
  if (st.block) return { at: null, why: "working now" };
  // paused, nobody starts a block, whatever time was planned
  if (existsSync(join(paths.state, "PAUSE"))) return { at: null, why: "paused" };
  if (p.wake === "regular" && st.next_due) return { at: when(st.next_due, day), why: p.id === "ceo" ? "wake-up call" : "own rhythm", due: st.next_due };
  if (p.wake === "on_call") return { at: null, why: "on call" };
  return { at: null, why: p.id === "ceo" ? "when a message comes" : "on a new order" };
}

export interface Handoff { t: string; from: string; to: string; kind: "order" | "request" | "message" | "result"; text: string; state: string }

/** Who gave what to whom on the day: the CEO's orders and messages, messages between units, requests and their answers. */
function handoffs(day: string, ids: Set<string>): Handoff[] {
  const out: Handoff[] = [];
  for (const m of channel()) {
    if (!m.time.startsWith(day) || !ids.has(m.source) || !(ids.has(m.to) || m.to === "founder")) continue;
    if (/^Request r\d+ from /.test(m.text)) continue; // the request itself comes from the requests below
    const order = m.source === "ceo" && /^(?:New )?order\b|^Order:/i.test(m.text);
    out.push({ t: hm(m.time), from: m.source, to: m.to, kind: order ? "order" : "message", text: short(mask(m.text), 200),
      state: order && m.to !== "ceo" ? (unitState(m.to).order_open ? "open" : "done") : "" });
  }
  for (const r of Object.values(allRequests())) {
    if (r.time.startsWith(day) && ids.has(r.from) && ids.has(r.to)) {
      out.push({ t: hm(r.time), from: r.from, to: r.to, kind: "request", text: short(mask(r.text), 200),
        state: r.status === "open" ? "open" : r.status === "done" ? `answered ${r.done ? when(r.done, day) : ""}`.trim() : "closed" });
    }
    if (r.done?.startsWith(day) && r.answer && ids.has(r.from) && ids.has(r.to)) {
      out.push({ t: hm(r.done), from: r.to, to: r.from, kind: "result", text: short(mask(r.answer), 200), state: "" });
    }
  }
  return out.sort((a, b) => b.t.localeCompare(a.t));
}

export interface Wait { who: string; on: string; what: string; since: string }

/** Who waits for whom now: open requests between units, and anyone waiting for the founder's task, approval or decision on an idea. */
function waits(day: string): Wait[] {
  const out: Wait[] = Object.values(allRequests()).filter((r) => r.status === "open")
    .map((r) => ({ who: r.from, on: r.to, what: short(mask(r.text), 160), since: when(r.time, day) }));
  const ideas = Object.values(allIdeas()).filter((i) => i.status === "new");
  const founder = [...openFounderTasks().map((f) => ({ who: f.who, what: f.title, since: f.time })),
    ...openApprovals().map((a) => ({ who: a.who, what: a.summary, since: a.time })), ...ideas.map((i) => ({ who: "ceo", what: i.title, since: i.time }))];
  for (const f of founder) out.push({ who: f.who || "ceo", on: "you", what: short(f.what, 160), since: f.since ? when(f.since, day) : "" });
  return out;
}

export interface Output { t: string; who: string; kind: "result" | "idea" | "post"; title: string; detail: string }

/** What was made on the day: results with their evidence, ideas and posts. */
function outputs(day: string, ids: Set<string>): Output[] {
  const out: Output[] = [];
  for (const who of ids) {
    if (who === "ceo") continue;
    for (const e of readJsonLines<{ time: string; what: string; evidence?: string }>(join(home(), who + "_results.jsonl"), true)) {
      if (e.time?.startsWith(day)) out.push({ t: hm(e.time), who, kind: "result", title: short(mask(e.what), 140), detail: short(mask(e.evidence ?? ""), 200) });
    }
  }
  for (const i of Object.values(allIdeas())) {
    if (i.time?.startsWith(day)) out.push({ t: hm(i.time), who: String(i.source ?? "ceo"), kind: "idea", title: short(i.title, 140), detail: short(i.idea, 200) });
  }
  for (const p of Object.values(allPosts())) {
    if (p.time?.startsWith(day) && p.status === "online") {
      out.push({ t: hm(p.time), who: String(p.source ?? "ceo"), kind: "post", title: p.platform, detail: short(mask(p.text), 200) });
    }
  }
  return out.sort((a, b) => b.t.localeCompare(a.t));
}

/** The whole day: people with their blocks and next block, handoffs, waits, outputs and the counts above them. */
export function flowView(dayWanted?: string): Record<string, unknown> {
  const day = dayWanted && /^\d{4}-\d{2}-\d{2}$/.test(dayWanted) ? dayWanted : today();
  const c = config();
  const all = people();
  const ids = new Set(all.map((p) => p.id));
  const rows = all.map((p) => {
    const st = p.id === "ceo" ? ceoState() : unitState(p.id);
    const blocks = blocksOf(p.id, day, (st.block as { id?: string } | undefined)?.id);
    return { id: p.id, name: p.name, title: p.title, image: p.image, blocks, next: nextOf(p, st, today()) };
  });
  const coming = rows.filter((r) => r.next.at && r.next.due).sort((a, b) => parseIso(a.next.due!).getTime() - parseIso(b.next.due!).getTime())[0];
  const h = handoffs(day, ids);
  const w = waits(today()); // who waits is always now, whatever day is shown
  const blocks = rows.flatMap((r) => r.blocks);
  return {
    day, today: day === today(), now: hm(isoLocal(unitNow())), paused: existsSync(join(paths.state, "PAUSE")),
    night: c.night_rest ? { from: c.night_rest_from ?? 22, until: c.night_rest_until ?? 7 } : null,
    people: rows, handoffs: h, waits: w, outputs: outputs(day, ids),
    counts: { blocks: blocks.length, running: blocks.filter((b) => b.state === "running").length, minutes: blocks.reduce((a, b) => a + (b.minutes ?? 0), 0),
      handoffs: h.length, open: h.filter((x) => x.state === "open").length, waits: w.length, you: w.filter((x) => x.on === "you").length },
    next: coming ? { who: coming.id, name: coming.name, at: coming.next.at, why: coming.next.why } : null,
  };
}

export interface Step { kind: "said" | "files" | "search" | "work" | "failed"; text: string; count?: number; failed?: number }

/** One block in full: why it started, what happened in it in order, the files it changed and what it used. Null if unknown. */
export function flowBlock(who: string, id: string): Record<string, unknown> | null {
  if (!BLOCK.test(id) || !people().some((p) => p.id === who)) return null;
  const dir = join(paths.logs, who, basename(id));
  if (!existsSync(dir)) return null;
  const p = people().find((x) => x.id === who)!;
  const st = who === "ceo" ? ceoState() : unitState(who);
  const day = blockStart(id).slice(0, 10);
  const block = blocksOf(who, day, (st.block as { id?: string } | undefined)?.id).find((b) => b.id === id);
  const steps: Step[] = [];
  const files = new Map<string, string>();
  let commands = 0;
  let failed = 0;
  const flush = () => {
    if (commands) {
      steps.push({ kind: failed ? "failed" : "work", text: failed ? `${commands} commands, ${failed} of them failed` : `${commands} commands`, count: commands,
        ...(failed ? { failed } : {}) });
    }
    commands = 0;
    failed = 0;
  };
  const roots = [paths.root, process.env.HOME ?? ""].filter(Boolean);
  const shown = (path: string) => {
    let s = path;
    for (const r of roots) if (s.startsWith(r + "/")) s = s.slice(r.length + 1);
    return s.split("/").slice(-3).join("/");
  };
  for (const line of existsSync(join(dir, "events.jsonl")) ? readFileSync(join(dir, "events.jsonl"), "utf8").split("\n") : []) {
    let e: { type?: string; item?: Record<string, unknown> };
    try {
      e = JSON.parse(line) as typeof e;
    } catch {
      continue;
    }
    const it = e.item;
    if (e.type !== "item.completed" || !it) continue;
    if (it.type === "command_execution") {
      commands++;
      if (it.status === "failed" || (it.exit_code !== undefined && String(it.exit_code) !== "0")) failed++;
      continue;
    }
    flush();
    if (it.type === "agent_message" && String(it.text ?? "").trim()) steps.push({ kind: "said", text: short(mask(String(it.text)), 400) });
    else if (it.type === "file_change") {
      const changed = ((it.changes as { path: string; kind: string }[] | undefined) ?? []).map((ch) => {
        files.set(shown(ch.path), ch.kind);
        return shown(ch.path);
      });
      if (changed.length) steps.push({ kind: "files", text: changed.join(", "), count: changed.length });
    } else if (it.type === "web_search") steps.push({ kind: "search", text: short(mask(String(it.query ?? "")), 200) });
  }
  flush();
  const o = readJson<{ usage?: { turns?: number } }>(join(dir, "outcome.json"), {});
  const own = blockUsage(who, id);
  return { who, name: p.name, title: p.title, image: p.image, id, day, ...(block ?? { start: hm(blockStart(id)), end: null, minutes: null, trigger: "", state: "failed" }),
    steps, files: [...files].map(([path, kind]) => ({ path, kind })),
    usage: own ? { tokens: own.input + own.output, fresh: Math.max(0, own.input - own.cached), turns: o.usage?.turns ?? null } : null };
}

/** Who works next and when, for the sidebar: the earliest time today, or null. Reads only the state, not the logs. */
export function nextBlock(): { name: string; at: string } | null {
  const day = today();
  // the earliest wake-up, also one on a later day
  const next = people().map((p) => ({ p, n: nextOf(p, p.id === "ceo" ? ceoState() : unitState(p.id), day) }))
    .filter((x) => x.n.at && x.n.due).sort((a, b) => parseIso(a.n.due!).getTime() - parseIso(b.n.due!).getTime())[0];
  return next ? { name: next.p.name, at: String(next.n.at) } : null;
}
