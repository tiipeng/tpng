import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expandHome, paths, readJsonLines, SERVICES, serviceLabel } from "@avs/core";
import { RUNTIMES } from "@avs/runtimes";
import { configHistory } from "@avs/server/agents/company/history";
import { ceoFiles, config } from "@avs/server/agents/ceo/settings";
import { channel } from "@avs/server/agents/units/messages";
import { humansHistory } from "@avs/server/agents/units/outside";
import { quota, resetText } from "@avs/server/agents/units/quota";
import { label, settings, unitSettings } from "@avs/server/agents/units/settings";
import {
  done, freshConversation, newProject, setDeadline, setGoal, setSwitch, setText, toCeo,
} from "@avs/server/hq/edits";
import {
  board, budget, deadlines, finance, forYou, goalText, knowledgeView, limits, postsView, projectsView, raw, readFile, replies,
  requestsView, roleFile, runsView, servicesView, settingsView, situation, thread,
} from "@avs/server/hq/views";
import { lastBeat } from "@avs/server/oversight/liveness";
import { fallbackView } from "@avs/server/agents/company/fallback";
import { hqKey, hqLinkText, hqSettings } from "@avs/server/hq/auth";
import { hqAccess } from "@avs/server/hq/tailnet";
import { routineLines } from "@avs/server/agents/company/routines";
import { skillsView } from "@avs/server/agents/company/skills";
import { checkMachine } from "../machine.js";
import { checkRuntimes } from "../runtimes.js";
import { define, helpText, type Ctx } from "./registry.js";

/** Every command of the founder: company, their work, settings, tools, info. Same functions as HQ. */

type Row = Record<string, unknown>;
const S = () => situation() as Record<string, never>;
const str = (v: unknown) => String(v ?? "");

/** Values as HQ sends them: on/off as yes/no, digits as numbers. */
export function value(text: string): string | number | boolean | null {
  if (["on", "yes", "true"].includes(text)) return true;
  if (["off", "no", "false"].includes(text)) return false;
  if (text === "default" || text === "null") return null;
  return /^\d+$/.test(text) ? Number(text) : text;
}

/** A unit by key, person or title; "ceo" for the CEO. */
export function who(text: string | undefined): string | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (t === "ceo") return "ceo";
  const [, bs] = settings();
  return Object.entries(bs).find(([k, v]) => [k, (v.person ?? "").toLowerCase(), (v.title ?? "").toLowerCase()].includes(t))?.[0] ?? null;
}

const people = () => Object.values(settings()[1]).map((v) => v.person ?? v.name).join(", ");
const unknown = (ctx: Ctx, text: string | undefined) => {
  ctx.print(`Unknown person ${text ?? ""}. Known: CEO, ${people()}.`);
  return 2;
};
const usage = (ctx: Ctx, u: string) => {
  ctx.print("Usage: tpng " + u);
  return 2;
};
async function switched(ctx: Ctx, data: Row, text: string): Promise<number> {
  let ok: true | null;
  try {
    ok = await setSwitch(data);
  } catch {
    ok = null; // the field is not in the configuration
  }
  ctx.print(ok ? `${text}. The CEO knows.` : `Not possible: ${text.toLowerCase()}.`);
  return ok ? 0 : 1;
}

// Company

define({ name: "status", group: "Company", usage: "status", help: "running or paused, team, for you, ideas, for sale, shell", run(_a, ctx) {
  const s = S();
  const shell = s.shell as { name: string; ok: boolean; text: string }[];
  const started = !shell.some((d) => d.name === SERVICES.service.title && d.text === "not set up");
  ctx.print(`${s.studio || "Company"}: ${s.paused ? "PAUSED" : started ? "running" : "not started yet (tpng services --install)"} · as of ${str(s.now).slice(11, 16)}`);
  const n = s.numbers as Record<string, number | string>;
  ctx.print(`Today: ${n.reached} reached, ${n.replies} replies, ${n.payments} paying customers · this month ${n.turnover}`);
  const k = quota();
  ctx.print(`Quota: ${Math.round(k.percent)} % (reset ${resetText(k)}) · Budget: ${(s.budget as Row).spent} € of ${(s.budget as Row).month ?? "?"} €`);
  ctx.print("");
  ctx.print("Team");
  const tasks = s.tasks as { name: string; now: { text: string } }[];
  for (const p of s.team as { name: string; title: string; active: boolean; working: boolean }[]) {
    const t = tasks.find((x) => x.name === p.name);
    ctx.print(`  ${p.active ? (p.working ? "●" : "○") : "–"} ${p.name} (${p.title}): ${p.active ? t?.now.text ?? "" : "switched off"}`);
  }
  const fy = s.for_you as { title: string }[];
  ctx.print("");
  ctx.print(`For you: ${fy.length ? fy.map((f, i) => `${i + 1}. ${f.title}`).join("  ") : "nothing"}`);
  const ideas = (s.ideas as { title: string; status: string }[]).filter((i) => i.status === "new");
  if (ideas.length) ctx.print(`Waiting for your decision: ${ideas.map((i) => i.title).join(", ")} (/ideas)`);
  const sale = s.for_sale as { name: string }[];
  if (sale.length) ctx.print(`For sale: ${sale.map((p) => p.name).join(", ")}`);
  if ((s.requests as unknown[]).length) ctx.print(`Open requests between units: ${(s.requests as unknown[]).length} (/requests)`);
  const bad = shell.filter((d) => !d.ok);
  ctx.print(`Shell: ${bad.length ? bad.map((d) => `${d.name} ${d.text}`).join(", ") : "all fine"}`);
  return 0;
} });

define({ name: "team", group: "Company", usage: "team [person]", help: "what everyone is doing, or the current work of one person", run(a, ctx) {
  if (!a[0]) {
    const s = S();
    const tasks = s.tasks as { id: string; name: string; title: string; active: boolean; now: { text: string }; order: Row | null }[];
    for (const t of tasks) {
      ctx.print(`${t.active ? "" : "– "}${t.name} (${t.title}): ${t.active ? t.now.text : "switched off"}`);
      if (t.order && t.active) ctx.print(`   order: ${str(t.order.text).replace(/\n+/g, " ").slice(0, 160)}`);
    }
    return 0;
  }
  const id = who(a[0]);
  if (!id || id === "ceo") return unknown(ctx, a[0]);
  return threadCommand(id, ctx);
} });

function threadCommand(id: string, ctx: Ctx): number {
  const th = thread(id) as { name: string; open: boolean; items: { t: string; kind: string; who: string; text: string }[] };
  const v = settings()[1][id];
  ctx.print(`${label(v)}${v.active ? "" : " – switched off"}${th.open ? " · order open" : ""}`);
  if (!th.items.length) ctx.print("  No order and no messages yet.");
  for (const i of th.items) ctx.print(`  ${i.t} ${i.kind} ${i.who}: ${i.text.replace(/\n+/g, " ")}`);
  return 0;
}

define({ name: "thread", group: "Company", usage: "thread <person>", help: "everything about a person's current work", run(a, ctx) {
  const id = who(a[0]);
  return !id || id === "ceo" ? unknown(ctx, a[0]) : threadCommand(id, ctx);
} });

define({ name: "runs", group: "Company", usage: "runs <person|ceo>", help: "the last blocks: when, why, how long, how they ended", run(a, ctx) {
  const id = who(a[0]);
  const runs = id ? runsView(id) : null;
  if (!id || !runs) return unknown(ctx, a[0]);
  if (!runs.length) ctx.print("No block yet.");
  for (const r of runs as { t: string; minutes: number | null; end: string; ok: boolean; trigger: string }[]) {
    ctx.print(`${r.ok ? " " : "!"} ${r.t}${r.minutes !== null ? ` · ${r.minutes} min` : ""} · ${r.end} · ${r.trigger}`);
  }
  return 0;
} });

define({ name: "requests", group: "Company", usage: "requests", help: "open requests between the units", run(_a, ctx) {
  const r = requestsView() as { id: string; fromName: string; toName: string; text: string; t: string }[];
  if (!r.length) ctx.print("No open requests.");
  for (const x of r) ctx.print(`${x.id} ${x.t} ${x.fromName} → ${x.toName}: ${x.text}`);
  return 0;
} });

/** The company channel as lines, for /follow and /channel. */
export const channelLine = (m: { time: string; source: string; to: string; text: string }): string => {
  const [, bs] = settings();
  const name = (k: string) => (k === "ceo" ? "CEO" : k === "shell" ? "Shell" : bs[k]?.person ?? k);
  return `${m.time.slice(11, 16)} ${name(m.source)} → ${name(m.to)}: ${m.text.replace(/\n+/g, " ").slice(0, 300)}`;
};

define({ name: "channel", group: "Company", usage: "channel [n]", help: "the last messages in the company channel", run(a, ctx) {
  const msgs = channel().slice(-(Number(a[0]) || 15));
  if (!msgs.length) ctx.print("The channel is empty.");
  for (const m of msgs) ctx.print(channelLine(m));
  return 0;
} });

define({ name: "follow", group: "Company", usage: "follow", help: "shows the company channel live (in the console: on or off)", run(_a, ctx) {
  if (ctx.interactive) return 0; // the console switches it itself
  let seen = channel().length;
  ctx.print("Following the company channel; Ctrl+C ends.");
  setInterval(() => {
    const all = channel();
    for (const m of all.slice(seen)) ctx.print(channelLine(m));
    seen = all.length;
  }, 2000);
  return new Promise<number>(() => undefined);
} });

const chatLines = () => readJsonLines<{ time?: string; source?: string; text?: string }>(ceoFiles.founderArchive, true);
export const chatLine = (m: { time?: string; source?: string; text?: string }): string =>
  `${str(m.time).slice(5, 16).replace("T", " ")} ${m.source === "ceo" ? "CEO" : "You"}: ${m.text ?? ""}`;
export const chatCount = (): number => chatLines().length;
export const newChat = (from: number): string[] => chatLines().slice(from).filter((m) => m.source === "ceo").map(chatLine);

define({ name: "history", group: "Company", usage: "history [n]", help: "the conversation with the CEO", run(a, ctx) {
  const rows = chatLines().slice(-(Number(a[0]) || 15));
  if (!rows.length) ctx.print("No conversation yet.");
  for (const m of rows) ctx.print(chatLine(m));
  const waiting = readJsonLines<{ text?: string }>(ceoFiles.founderInbox, true);
  if (waiting.length) ctx.print(`(${waiting.length} message${waiting.length === 1 ? "" : "s"} not read by the CEO yet)`);
  return 0;
} });

define({ name: "chat", group: "Company", usage: "chat <message>", help: "a message to the CEO (in the console: just type)", run(a, ctx) {
  if (!a.length) return usage(ctx, "chat <message>");
  toCeo(a.join(" "), "cli");
  ctx.print("Sent to the CEO.");
  return 0;
} });

define({ name: "new", group: "Company", usage: "new [person]", help: "a fresh conversation for the CEO or a person (memory stays)", run(a, ctx) {
  const id = a[0] ? who(a[0]) : "ceo";
  if (!id) return unknown(ctx, a[0]);
  const text = freshConversation(id);
  ctx.print(text ?? "Not now: it is working. Try again after its block.");
  return text ? 0 : 1;
} });

define({ name: "pause", group: "Company", usage: "pause", help: "pauses the whole company (and maintenance)", run(_a, ctx) {
  writeFileSync(join(paths.state, "PAUSE"), "Founder in the terminal\n");
  ctx.print("The company is paused. /resume continues.");
  return 0;
} });

define({ name: "resume", group: "Company", usage: "resume", help: "the company works again", aliases: ["start"], run(_a, ctx) {
  if (existsSync(join(paths.state, "PAUSE"))) rmSync(join(paths.state, "PAUSE"));
  ctx.print("The company works again.");
  return 0;
} });

define({ name: "board", group: "Company", usage: "board", help: "the last report of the board", run(_a, ctx) {
  const b = board() as { date: string; text: string } | null;
  ctx.print(b ? `Board report of ${b.date}\n\n${b.text}` : "No board report yet.");
  return 0;
} });

// Your work

define({ name: "todo", group: "Your work", usage: "todo", help: "what waits for you, numbered", run(_a, ctx) {
  const items = forYou();
  if (!items.length) ctx.print("Nothing waits for you.");
  items.forEach((f, i) => {
    ctx.print(`${i + 1}. ${f.title}${f.since ? ` (since ${f.since})` : ""}`);
    for (const [k, v] of f.parts) ctx.print(`   ${k}: ${v.replace(/\n+/g, " ")}`);
  });
  return 0;
} });

define({ name: "done", group: "Your work", usage: "done <nr> [answer] [--no]", help: "marks it done for the CEO (--no: not possible)", run(a, ctx) {
  const no = a.includes("--no");
  const [nr, ...answer] = a.filter((x) => x !== "--no");
  const f = forYou()[Number(nr) - 1];
  if (!f) return usage(ctx, "done <nr> [answer] [--no]   (the number from /todo)");
  if (f.approval || f.browser) {
    ctx.print(`${f.title}: this one waits for your decision in HQ (tpng hq).`);
    return 2;
  }
  const r = done({ title: f.title, task: f.task, since: f.since, text: answer.join(" "), no, via: "cli" });
  if (r !== true) {
    ctx.print(r || "That did not work.");
    return 1;
  }
  ctx.print(`${no ? "Not possible" : "Done"}: ${f.title}. ${f.to ?? f.from ?? "The CEO"} knows.`);
  return 0;
} });

define({ name: "ideas", group: "Your work", usage: "ideas", help: "ideas and projects waiting for your decision", run(_a, ctx) {
  const ideas = S().ideas as Row[];
  if (!ideas.length) ctx.print("No ideas or projects.");
  for (const i of ideas) {
    ctx.print(`${i.id} · ${i.title} · ${i.existing ? "existing project, " : ""}${i.status}${i.project ? " · " + i.project : ""}`);
    ctx.print(`   ${i.idea}`);
    ctx.print(`   CEO: ${i.ceo_note || (i.status === "new" ? "assessment follows" : "no assessment")}`);
  }
  return 0;
} });

for (const [name, decision] of [["run", "run"], ["discard", "drop"]] as const) {
  define({ name, group: "Your work", usage: `${name} <id>`, help: name === "run" ? "runs an idea (an existing project is taken in)" : "discards an idea",
    async run(a, ctx) {
      if (!a[0]) return usage(ctx, `${name} <id>   (the id from /ideas)`);
      const ok = await setSwitch({ what: "idea", id: a[0], value: decision });
      ctx.print(ok ? `${name === "run" ? "Started" : "Discarded"}: ${a[0]}.` : `Not possible: ${a[0]} is no new idea.`);
      return ok ? 0 : 1;
    } });
}

define({ name: "project", group: "Your work", usage: "project new <name> <what> | add <name> <folder> <what>",
  help: "brings a project in; the CEO assesses it, then /run", run(a, ctx) {
    const [kind, name, ...more] = a;
    const existing = kind === "add";
    if (!["new", "add"].includes(kind) || !name || more.length < (existing ? 2 : 1)) {
      return usage(ctx, 'project new "<name>" <what it should be>\n       tpng project add "<name>" <folder> <what it is>');
    }
    // in the terminal a relative folder means one from where the command runs
    const r = newProject({ title: name, folder: existing ? resolve(expandHome(more[0])) : null, text: (existing ? more.slice(1) : more).join(" ") });
    ctx.print(r === true ? `${name} waits for the CEO's assessment; then /run.` : `Not taken: ${r}`);
    return r === true ? 0 : 1;
  } });

define({ name: "projects", group: "Your work", usage: "projects", help: "the company's projects: building or selling, progress, sales, folder, page", run(_a, ctx) {
  const projects = projectsView() as Row[];
  if (!projects.length) ctx.print("No project yet: /project new or /project add.");
  for (const p of projects) {
    ctx.print(`${p.name} · ${p.phase === "selling" ? "selling since " + p.for_sale : "building: " + p.step}`);
    if (p.phase === "selling") {
      ctx.print(`   ${p.visits ?? 0} visits in 7 days · ${p.sales} sales (${p.turnover}) · ${p.posts} posts`
        + `${p.homepage === null ? "" : p.homepage ? " · on the homepage" : " · not on the homepage"}`);
    } else if (p.stories) ctx.print(`   ${p.done} of ${p.stories} stories, ${p.reviewed} of ${p.milestones} milestones reviewed`);
    ctx.print(`   ${p.folder}${p.page ? " · " + p.page : ""}`);
  }
  return 0;
} });

define({ name: "plan", group: "Your work", usage: "plan <project>", help: "the build plan of a project", run(a, ctx) {
  const projects = projectsView() as Row[];
  const p = projects.find((x) => str(x.name).toLowerCase() === a.join(" ").toLowerCase()) ?? (projects.length === 1 && !a.length ? projects[0] : null);
  if (!p) return usage(ctx, `plan <project>   (${projects.map((x) => x.name).join(", ") || "no project yet"})`);
  const f = p.plan ? readFile(p.plan) : null;
  ctx.print(f ? f.text : `${p.name} has no build plan yet (${p.stage}).`);
  return 0;
} });

// Settings

define({ name: "config", group: "Settings", usage: "config", help: "all settings at a glance", run(_a, ctx) {
  const e = settingsView() as Row & { runtimes: Row[]; countries: Row[] };
  const b = budget() as Row;
  ctx.print(`CEO: ${e.runtime}${e.model ? " " + e.model : ""}, reasoning ${e.reasoning}, blocks up to ${e.block_minutes} min`);
  ctx.print(`Night rest: ${e.night_rest ? `on, ${e.night_rest_from}–${e.night_rest_until} h` : "off"} · Board: ${e.board_active ? "on" : "off"}`);
  ctx.print(`Budget: ${b.month ?? "?"} € a month · First contacts: ${e.first_contacts_per_day} a day to ${e.countries.filter((c) => c.to).map((c) => c.code).join(", ") || "nobody"}`);
  ctx.print(`Sign-in: ${e.runtimes.map((r) => `${r.title} ${r.ready ? "ready" : "missing"}`).join(", ")}`);
  ctx.print("");
  for (const [k, v] of Object.entries(settings()[1])) {
    ctx.print(`${v.active ? "●" : "–"} ${label(v)} [${k}]: ${v.runtime || "codex"}${v.model ? " " + v.model : ""}, reasoning ${v.reasoning}, `
      + `blocks ${v.block_minutes} min, pauses from ${v.quota_stop} % quota, wakes ${v.wake}`);
  }
  return 0;
} });

define({ name: "set", group: "Settings", usage: "set <what> <value> [--unit <person>]", help: "any switch of HQ", run(a, ctx) {
  const i = a.indexOf("--unit");
  const unit = i >= 0 ? who(a[i + 1]) : null;
  const [what, raw] = i >= 0 ? [...a.slice(0, i), ...a.slice(i + 2)] : a;
  if (!what || raw === undefined) return usage(ctx, "set <what> <value> [--unit <person>]");
  return switched(ctx, { what, value: value(raw), ...(unit ? { unit } : {}) }, `${what} is ${raw}${unit ? ` for ${unit}` : ""}`);
} });

/** /model, /runtime, /reasoning: for the CEO, or for a person when one is named first. */
for (const what of ["model", "runtime", "reasoning"] as const) {
  const choices = what === "runtime" ? Object.keys(RUNTIMES).join("|") : what === "reasoning" ? "low|medium|high" : "<model>|default";
  define({ name: what, group: "Settings", usage: `${what} [person] ${choices}`, help: `${what} of the CEO or a person`, run(a, ctx) {
    const id = a.length > 1 ? who(a[0]) : "ceo";
    if (!id) return unknown(ctx, a[0]);
    const v = a.at(-1);
    if (!v) return usage(ctx, `${what} [person] ${choices}`);
    return switched(ctx, { what, value: value(v), ...(id !== "ceo" ? { unit: id } : {}) }, `${what} is ${v}${id !== "ceo" ? ` for ${id}` : " for the CEO"}`);
  } });
}

define({ name: "unit", group: "Settings", usage: "unit on|off <person>", help: "switches a person on or off", run(a, ctx) {
  const id = who(a[1]);
  if (!["on", "off"].includes(a[0]) || !id || id === "ceo") return usage(ctx, "unit on|off <person>");
  return switched(ctx, { what: "active", unit: id, value: a[0] === "on" }, `${a[1]} is ${a[0]}`);
} });

define({ name: "access", group: "Settings", usage: "access <person> <access> on|off", help: "gives or takes an access", run(a, ctx) {
  const id = who(a[0]);
  const onOff = a.at(-1);
  const connection = a.slice(1, -1).join(" ");
  if (!id || id === "ceo" || !connection || !["on", "off"].includes(onOff ?? "")) return usage(ctx, 'access <person> "<access>" on|off   (see /connections)');
  return switched(ctx, { what: "access", unit: id, connection, value: onOff === "on" }, `${connection} for ${a[0]} is ${onOff}`);
} });

define({ name: "budget", group: "Settings", usage: "budget <euro>", help: "the monthly budget in GOAL.md", run(a, ctx) {
  if (!/^\d+$/.test(a[0] ?? "")) return usage(ctx, "budget <euro>");
  return switched(ctx, { what: "budget", value: Number(a[0]) }, `The budget is ${a[0]} € a month`);
} });

define({ name: "night", group: "Settings", usage: "night on|off | from <hour> | until <hour>", help: "night rest", run(a, ctx) {
  if (["on", "off"].includes(a[0])) return switched(ctx, { what: "night_rest", value: a[0] === "on" }, `Night rest is ${a[0]}`);
  if (["from", "until"].includes(a[0]) && /^\d+$/.test(a[1] ?? "")) {
    return switched(ctx, { what: `night_rest_${a[0]}`, value: Number(a[1]) }, `Night rest ${a[0]} ${a[1]} o'clock`);
  }
  return usage(ctx, "night on|off | from <hour> | until <hour>");
} });

define({ name: "countries", group: "Settings", usage: "countries [code on|off]", help: "where first contacts may go", run(a, ctx) {
  const e = settingsView() as { countries: { code: string; name: string; to: boolean }[] };
  if (a.length === 2) return switched(ctx, { what: "country", country: a[0].toUpperCase(), value: a[1] === "on" }, `First contacts to ${a[0].toUpperCase()} are ${a[1]}`);
  for (const c of e.countries) ctx.print(`${c.to ? "●" : "○"} ${c.code} ${c.name}`);
  return 0;
} });

define({ name: "limits", group: "Settings", usage: "limits", help: "the limits from GOAL.md (edit with /goal)", run(_a, ctx) {
  limits().forEach((l, i) => ctx.print(`${i + 1}. ${l.what}: ${l.text.replace(/\n+/g, " ")}`));
  return 0;
} });

define({ name: "deadlines", group: "Settings", usage: "deadlines", help: "the deadlines (move with /deadline)", run(_a, ctx) {
  const d = deadlines() as { i: number; what: string; until: string; days: number }[];
  if (!d.length) ctx.print("No deadlines.");
  for (const t of d) ctx.print(`${t.i + 1}. ${t.what}: until ${t.until} (${t.days} days)`);
  return 0;
} });

define({ name: "deadline", group: "Settings", usage: "deadline <nr> <YYYY-MM-DD>", help: "moves a deadline", run(a, ctx) {
  const ok = setDeadline({ nr: Number(a[0]) - 1, until: a[1] ?? "" });
  ctx.print(ok ? `Deadline ${a[0]} is now ${a[1]}. The CEO knows.` : "Not possible: /deadline <nr from /deadlines> <YYYY-MM-DD in the future>.");
  return ok ? 0 : 1;
} });

/** Opens a text in the editor and saves it through the function HQ uses. */
async function editText(ctx: Ctx, path: string, name: string, save: (text: string) => true | null): Promise<number> {
  const before = existsSync(path) ? raw(path) : "";
  if (before === null) {
    ctx.print(`${name} holds something that would have to be masked; change it in the file itself.`);
    return 1;
  }
  const after = await ctx.edit(before, name);
  if (after === null) {
    ctx.print("Nothing changed.");
    return 0;
  }
  const ok = save(after);
  ctx.print(ok ? `${name} saved. The CEO knows.` : `${name} not saved: too short or too long.`);
  return ok ? 0 : 1;
}

define({ name: "role", group: "Settings", usage: "role <person>", help: "shows a role; in the console it opens in your editor", async run(a, ctx) {
  const id = who(a[0]);
  if (!id || id === "ceo") return unknown(ctx, a[0]);
  const path = join(unitSettings.roles, id + ".md");
  if (!ctx.interactive) {
    ctx.print(existsSync(path) ? readFileSync(path, "utf8") : "No role yet.");
    return 0;
  }
  return editText(ctx, path, `role of ${a[0]}`, (text) => setText({ what: "role", unit: id, text }));
} });

define({ name: "about", group: "Settings", usage: "about", help: "your profile (how you think and decide); in the console: edit", async run(_a, ctx) {
  if (!ctx.interactive) {
    ctx.print(existsSync(unitSettings.founder) ? readFileSync(unitSettings.founder, "utf8") : "No profile yet.");
    return 0;
  }
  return editText(ctx, unitSettings.founder, "your profile", (text) => setText({ what: "founder", text }));
} });

define({ name: "goal", group: "Settings", usage: "goal", help: "GOAL.md (goal, means, limits); in the console: edit", async run(_a, ctx) {
  if (!ctx.interactive) {
    ctx.print(goalText() || "No GOAL.md yet.");
    return 0;
  }
  return editText(ctx, ceoFiles.goal, "GOAL.md", setGoal);
} });

// Tools

define({ name: "knowledge", group: "Tools", usage: "knowledge [file]", help: "the shared knowledge, or one file of it", run(a, ctx) {
  const files = knowledgeView() as { name: string; path: string; line: string; t: string }[];
  if (a[0]) {
    const f = files.find((x) => x.name === a[0] || x.name === a[0] + ".md");
    const text = f ? readFile(f.path) : null;
    ctx.print(text ? text.text : `No file ${a[0]}. Files: ${files.map((x) => x.name).join(", ") || "none"}`);
    return text ? 0 : 2;
  }
  if (!files.length) ctx.print("Nothing written down yet.");
  for (const f of files) ctx.print(`${f.name} · ${f.t} · ${f.line}`);
  return 0;
} });

define({ name: "skills", group: "Tools", usage: "skills", help: "the company's skills and the ones the agents learned", run(_a, ctx) {
  const list = skillsView();
  if (!list.length) ctx.print("No skills yet.");
  for (const k of list) {
    ctx.print(`${k.kind === "learned" ? "learned" : "given  "} ${k.name}${k.kind === "learned" ? ` (used ${k.uses ?? 0}×${k.last ? ", last " + k.last.slice(5, 10) : ""})` : ""}: ${k.description.slice(0, 140)}`);
  }
  return 0;
} });

define({ name: "routines", group: "Tools", usage: "routines", help: "the standing tasks the CEO set", run(_a, ctx) {
  const lines = routineLines();
  if (!lines.length) ctx.print("No routines yet; the CEO sets them.");
  for (const l of lines) ctx.print(l);
  return 0;
} });

define({ name: "routine", group: "Tools", usage: "routine stop <id>", help: "stops a routine", run(a, ctx) {
  if (a[0] !== "stop" || !a[1]) return usage(ctx, "routine stop <id>   (the id from /routines)");
  return switched(ctx, { what: "routine_stop", id: a[1] }, `Routine ${a[1]} is stopped`);
} });

define({ name: "fallback", group: "Settings", usage: "fallback [on|off]", help: "whether another signed-in runtime takes over when Codex cannot work",
  run(a, ctx) {
    if (["on", "off"].includes(a[0])) return switched(ctx, { what: "runtime_fallback", value: a[0] === "on" }, `The fallback runtime is ${a[0]}`);
    const f = fallbackView(config());
    ctx.print(`Fallback: ${f.on ? "on" : "off"}${f.active ? ", working now" : ""} · signed in: ${f.ready.join(", ") || "nothing"}`);
    return 0;
  } });

define({ name: "connections", group: "Tools", usage: "connections [person]", help: "which accesses each person has", run(a, ctx) {
  const ids = a[0] ? [who(a[0])] : Object.keys(settings()[1]);
  if (ids.includes(null)) return unknown(ctx, a[0]);
  for (const id of ids as string[]) {
    const f = roleFile(id) as { name: string; accesses: { name: string; to: boolean; fixed: boolean }[] } | null;
    if (!f) continue;
    const on = f.accesses.filter((z) => z.to).map((z) => z.name + (z.fixed ? " (fixed)" : ""));
    ctx.print(`${f.name}: ${on.join(", ") || "none"}`);
  }
  if (!a[0]) ctx.print("Give or take one with /access <person> \"<access>\" on|off.");
  return 0;
} });

// Info

define({ name: "usage", group: "Info", usage: "usage", help: "quota, budget and reported costs", run(_a, ctx) {
  const k = quota();
  const b = budget() as { month: number | null; spent: number; items: { t: string; euro: number; what: string }[] };
  ctx.print(`Codex quota: ${Math.round(k.percent)} % used this week, reset ${resetText(k)}`);
  ctx.print(`Budget: ${b.spent} € of ${b.month ?? "?"} € this month`);
  for (const i of b.items) ctx.print(`   ${i.t} ${i.euro} € ${i.what}`);
  const c = config();
  ctx.print(`Sign-in: ${Object.values(RUNTIMES).map((r) => `${r.title} ${r.ready(c)[0] ? "ready" : "missing"}`).join(", ")}`);
  return 0;
} });

/** Blocks per person in the last days, with failures and minutes. */
function blockCounts(days: number): Record<string, { blocks: number; failed: number; minutes: number }> {
  const out: Record<string, { blocks: number; failed: number; minutes: number }> = {};
  for (const id of ["ceo", ...Object.keys(settings()[1])]) {
    const runs = (runsView(id, 500) ?? []) as { id: string; minutes: number | null; ok: boolean }[];
    const since = Date.now() - days * 86_400_000;
    const recent = runs.filter((r) => {
      const d = r.id;
      return new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:00`).getTime() >= since;
    });
    out[id] = { blocks: recent.length, failed: recent.filter((r) => !r.ok).length, minutes: recent.reduce((s, r) => s + (r.minutes ?? 0), 0) };
  }
  return out;
}

define({ name: "insights", group: "Info", usage: "insights [days]", help: "people reached, replies, blocks and failures per person", run(a, ctx) {
  const days = Number(a[0]) || 7;
  ctx.print(`Last ${days} days`);
  for (const [day, z] of Object.entries(humansHistory(days))) {
    ctx.print(`  ${day.slice(5)}  reached ${(z.person ?? 0) + (z.public ?? 0)}  replies ${z.reply ?? 0}  outside ${z.outside ?? 0}`);
  }
  ctx.print("");
  const [, bs] = settings();
  for (const [id, c] of Object.entries(blockCounts(days))) {
    if (!c.blocks) continue;
    ctx.print(`  ${id === "ceo" ? "CEO" : label(bs[id])}: ${c.blocks} blocks, ${c.failed} failed, ${c.minutes} min`);
  }
  return 0;
} });

define({ name: "finance", group: "Info", usage: "finance", help: "income and costs per month, running costs", run(_a, ctx) {
  const f = finance() as { months: { month: string; income: Row; expenses: Row }[]; running_costs: { what: string; amount: number; currency: string; how: string }[] };
  const money = (o: Row) => Object.entries(o).map(([c, v]) => `${v} ${c}`).join(", ") || "0";
  if (!f.months.length) ctx.print("No entries yet.");
  for (const m of f.months) ctx.print(`${m.month}: income ${money(m.income)} · costs ${money(m.expenses)}`);
  for (const r of f.running_costs) ctx.print(`   ${r.what}: ${r.amount} ${r.currency} ${r.how}`);
  return 0;
} });

define({ name: "replies", group: "Info", usage: "replies", help: "replies to our mails", run(_a, ctx) {
  const r = replies() as { t: string; source: string; subject: string; text: string | null }[];
  if (!r.length) ctx.print("No reply to our mails yet.");
  for (const m of r) ctx.print(`${m.t} ${m.source}: ${m.subject}\n   ${(m.text ?? "(confidential)").replace(/\n+/g, " ").slice(0, 300)}`);
  return 0;
} });

define({ name: "posts", group: "Info", usage: "posts", help: "what was published recently", run(_a, ctx) {
  const p = postsView() as { t: string; platform: string; text: string; link: string | null }[];
  if (!p.length) ctx.print("Nothing published yet.");
  for (const x of p) ctx.print(`${x.t} ${x.platform}: ${x.text.replace(/\n+/g, " ").slice(0, 200)}${x.link ? " · " + x.link : ""}`);
  return 0;
} });

define({ name: "changes", group: "Info", usage: "changes", help: "the history of roles and settings", run(_a, ctx) {
  const h = configHistory(20);
  if (!h.length) ctx.print("No changes recorded yet.");
  for (const x of h) ctx.print(`${x.time.slice(5, 16).replace("T", " ")} ${x.message} · ${x.files.join(", ")}`);
  return 0;
} });

define({ name: "shell", group: "Info", usage: "shell", help: "the services and the sign of life", run(_a, ctx) {
  for (const d of servicesView.list() as { name: string; ok: boolean; text: string }[]) ctx.print(`${d.ok ? "●" : "!"} ${d.name}: ${d.text}`);
  ctx.print(`Sign of life: ${lastBeat() ?? "none yet"}`);
  return 0;
} });

define({ name: "logs", group: "Info", usage: "logs [service] [n]", help: `the log of a service (${Object.keys(SERVICES).join(", ")})`, run(a, ctx) {
  const name = a[0] && a[0] in SERVICES ? a[0] : "service";
  const n = Number(a.find((x) => /^\d+$/.test(x))) || 30;
  const path = join(paths.logs, SERVICES[name].log);
  if (!existsSync(path)) {
    ctx.print(`${serviceLabel(name)} has no log yet.`);
    return 0;
  }
  const size = statSync(path).size;
  const text = readFileSync(path, "utf8").slice(size > 400_000 ? -400_000 : 0);
  for (const line of text.trimEnd().split("\n").slice(-n)) ctx.print(line);
  return 0;
} });

define({ name: "doctor", group: "Info", usage: "doctor", help: "checks tools, folders, credentials, services and logins (no real run)", async run(_a, ctx) {
  const [missing, text] = checkMachine();
  ctx.print(text);
  ctx.print("");
  const ok = await checkRuntimes(false, ctx.print);
  return missing || !ok ? 1 : 0;
} });

/**
 * Where the sign-in link of tpng hq points: the address HQ listens on when TPNG_HQ_HOST names one (a server in the
 * founder's Tailscale network), otherwise this machine.
 */
export function hqSignInBase(host = process.env.TPNG_HQ_HOST ?? ""): string {
  const own = host && !["0.0.0.0", "::", "[::]"].includes(host) ? host : "127.0.0.1";
  return `http://${own.includes(":") && !own.startsWith("[") ? `[${own}]` : own}:${hqSettings.port}`;
}

/** Opens HQ in this Mac's browser, signed in; off a Mac it prints the link for the founder's devices. "zentrale" is its earlier name. */
export function openHq(ctx: { print: (line: string) => void }, mac = process.platform === "darwin"): number {
  if (hqAccess() === "tailscale") {
    ctx.print(hqLinkText());
    return 0;
  }
  // the sign-in link of this installation, only to the browser of this Mac; it is never printed unless it cannot open
  const url = `${hqSignInBase()}/signin?t=${encodeURIComponent(hqKey.key())}`;
  if (mac && spawnSync("open", [url]).status === 0) ctx.print("HQ opens in your browser, signed in on this Mac.");
  else ctx.print(`Open this link in your browser (it signs that device in; don't pass it on):\n${url}`);
  return 0;
}

define({ name: "hq", group: "Info", usage: "hq", help: "opens HQ in this Mac's browser, signed in; on a server it prints the sign-in link", run: (_a, ctx) => openHq(ctx) });
define({ name: "zentrale", group: "Info", usage: "zentrale", help: "the same as hq", run: (_a, ctx) => openHq(ctx) });

define({ name: "version", group: "Info", usage: "version", help: "the version of tpng", run(_a, ctx) {
  const r = spawnSync("git", ["-C", paths.code, "log", "-1", "--format=%h %cd %s", "--date=format:%Y-%m-%d %H:%M"], { encoding: "utf8" });
  ctx.print(`tpng ${r.stdout.trim() || "(no git)"} · code in ${paths.code} · company in ${paths.home}`);
  return 0;
} });

define({ name: "help", group: "Info", usage: "help [word]", help: "all commands, or those that mention a word", run(a, ctx) {
  ctx.print(helpText(a.join(" ") || undefined));
  return 0;
} });

export const ACTIVE_NOW = (): string => {
  const s = S();
  const working = (s.team as { name: string; working: boolean }[]).filter((p) => p.working).map((p) => p.name);
  const k = quota();
  const started = !(s.shell as { name: string; text: string }[]).some((d) => d.name === SERVICES.service.title && d.text === "not set up");
  return `${s.paused ? "paused" : started ? "running" : "not started"} · ${working.length ? working.join(", ") + " working" : "nobody working"} · quota ${Math.round(k.percent)} %`;
};

