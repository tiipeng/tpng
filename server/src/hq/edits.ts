import { randomBytes } from "node:crypto";
import { ACTION_NAMES, ACTIONS, LEVELS, PRESETS, type Action, type Level } from "../agents/company/freedom.js";
import { forgetWeekTokens } from "../agents/company/token-cap.js";
import { setCompanyChannel } from "../agents/company/social.js";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expandHome, folder, git, gitLines, isoLocal, log, parseIso, strftime, today, writeJson } from "@avs/core";
import { mailFiles, outreach } from "@avs/mail";
import { RUNTIMES } from "@avs/runtimes";
import type { RuntimeName } from "@avs/shared";
import { ceoFiles, config, save as saveCeo, state as ceoState } from "../agents/ceo/settings.js";
import { addProject, allIdeas, putIdea } from "../agents/ideas.js";
import { answerFounderTask, answerTooLong, founderTasks, readerOf, tellReader } from "../agents/company/founder-tasks.js";
import { keepConfigHistory } from "../agents/company/history.js";
import { projectFolders } from "../agents/company/products.js";
import { stopRoutine } from "../agents/company/routines.js";
import { addNote, dropNote, projectGoals, setPaused, setRank, setRepo } from "../agents/company/project-goals.js";
import { githubOf } from "../agents/company/project-folder.js";
import { accesses, distributable } from "../agents/units/accesses.js";
import { deliver, limitReached } from "../agents/units/messages.js";
import { runIdea } from "../agents/units/orders.js";
import { setFounderWeeklyGoal } from "../agents/units/goals.js";
import { home, label, resolveUnit, saveUnit, settings as unitSettingsOf, unitNow, unitSettings, unitState } from "../agents/units/settings.js";
import { allowedFolder } from "./intake.js";
import { short } from "./text.js";
import { ACTIVITY, isActivity } from "../agents/company/activity.js";
import { BUDGET, goalText, LIMIT_LINE, limitsSection, openRequests, pictures, raw, taskItems, ZENTRALE_LANGUAGES } from "./views.js";
import { TONES } from "../agents/company/tone.js";
import { MODEL_PLANS } from "../agents/company/model-plan.js";

const MODEL_PLAN_TEXT: Record<string, string> = {
  best: "everyone works with the runtime's default model.",
  balanced: "you and the roles that build and check keep the default model; routine roles use a lighter one.",
  lean: "you and the roles that build and check use a lighter model; routine roles the most affordable one.",
};

/**
 * The founder's switches and texts from HQ: always one field or one passage, the rest of a file stays
 * character for character as it is, and the CEO (or the unit) learns about every change.
 */

const REASONING_LEVELS = ["low", "medium", "high"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const IMAGE_BYTES = 6_000_000;
const ANSWER_MAX = 4000;

type Json = unknown;
const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

/** Replaces a file in one go, with the permissions of the old one. */
export function replaceFile(path: string, text: string): void {
  const tmp = join(dirname(path), `.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(tmp, text);
  chmodSync(tmp, existsSync(path) ? statSync(path).mode & 0o777 : 0o644);
  renameSync(tmp, path);
}

function walk(target: Record<string, Json>, pathParts: (string | number)[]): Record<string, Json> {
  let goal: Json = target;
  for (const k of pathParts) goal = (goal as Record<string, Json>)[k];
  return goal as Record<string, Json>;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Sets the field under pathParts in a JSON file to value. Only the text of this one value changes; afterwards the file
 * must be exactly the old JSON with this one new value, otherwise it stays unchanged. Returns false if nothing changed.
 */
export function setFieldValue(path: string, pathParts: (string | number)[], value: Json): boolean {
  const text = readFileSync(path, "utf8");
  const target = JSON.parse(text) as Record<string, Json>;
  const goal = walk(target, pathParts.slice(0, -1));
  const key = pathParts.at(-1) as string | number;
  if (!(key in goal)) throw new Error(`KeyError: ${key}`);
  if (same(goal[key], value)) return false;
  goal[key] = value;
  const pattern = new RegExp(`("${escape(String(key))}"\\s*:\\s*)(true|false|null|-?\\d+(?:\\.\\d+)?|"(?:[^"\\\\]|\\\\.)*"|\\[(?:\\s*"(?:[^"\\\\]|\\\\.)*"\\s*,?)*\\s*\\])`, "g");
  for (const m of text.matchAll(pattern)) {
    const start = (m.index ?? 0) + m[1].length;
    const updated = text.slice(0, start) + pretty(value) + text.slice(start + m[2].length);
    try {
      if (!same(JSON.parse(updated), target)) continue;
    } catch {
      continue;
    }
    replaceFile(path, updated);
    return true;
  }
  throw new Error(`field ${pathParts.join("/")} not found unambiguously`);
}

/** JSON like Python writes a single value: lists with ", " between the items. */
const pretty = (value: Json): string => (Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(", ")}]` : JSON.stringify(value));

/** Like setFieldValue; if the field is missing, it becomes the first line of its object. */
export function addField(path: string, pathParts: string[], value: Json): boolean {
  const text = readFileSync(path, "utf8");
  const target = JSON.parse(text) as Record<string, Json>;
  const goal = walk(target, pathParts.slice(0, -1));
  const key = pathParts.at(-1)!;
  if (key in goal) return setFieldValue(path, pathParts, value);
  const empty = Object.keys(goal).length === 0;
  const fresh = { [key]: value, ...goal };
  for (const k of Object.keys(goal)) delete goal[k];
  Object.assign(goal, fresh);
  let pos = 0;
  for (const k of pathParts.slice(0, -1)) {
    // find the opening brace of the object, key by key
    const m = new RegExp(`"${escape(k)}"\\s*:\\s*\\{`, "g");
    m.lastIndex = pos;
    const found = m.exec(text);
    if (!found) throw new Error(`object ${pathParts.slice(0, -1).join("/")} not found`);
    pos = found.index + found[0].length;
  }
  if (!pathParts.slice(0, -1).length) pos = text.indexOf("{") + 1;
  const line = text.slice(0, pos).split("\n").at(-1)!;
  const indent = " ".repeat(line.length - line.trimStart().length + 1);
  // in an empty object the new field is the only one: no comma after it, and the closing brace on its own line
  const rest = empty ? text.slice(pos).replace(/^\s*/, "\n" + indent.slice(1)) : text.slice(pos);
  const updated = `${text.slice(0, pos)}\n${indent}${JSON.stringify(key)}: ${JSON.stringify(value)}${empty ? "" : ","}${rest}`;
  if (!same(JSON.parse(updated), target)) throw new Error(`field ${pathParts.join("/")} cannot be added unambiguously`);
  replaceFile(path, updated);
  return true;
}

const number = (value: Json, lower: number, upper: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && lower <= value && value <= upper;

function forInformation(text: string): void {
  deliver("shell", "ceo", `For your information: ${text} (founder in HQ)`);
  keepConfigHistory(`Founder in HQ: ${text}`.slice(0, 200));
}

const UNIT_SWITCHES: Record<string, [(v: Json) => boolean, (who: string, v: Json) => string]> = {
  reasoning: [(w) => REASONING_LEVELS.includes(w as string), (who, v) => `${who} thinks with reasoning effort ${v} from the next block on.`],
  block_minutes: [(w) => number(w, 15, 180), (who, v) => `The blocks of ${who} now last at most ${v} minutes.`],
  quota_stop: [(w) => number(w, 10, 100), (who, v) => `${who} now pauses from ${v} % of the weekly quota.`],
  minutes_per_day: [(w) => w === null || number(w, 15, 1440),
    (who, v) => (v ? `${who} now works at most ${v} minutes a day.` : `${who} now works without a daily limit.`)],
  wake: [(w) => typeof w === "string" && Object.hasOwn(WAKE_TEXT, w), (who, v) => `${who} ${WAKE_TEXT[v as string]} from now on.`],
};

const WAKE_TEXT: Record<string, string> = {
  regular: "works in an own rhythm (wake-up calls)", order: "works only on orders and messages", on_call: "works only when called",
};

const LEVEL_TEXT = (founder: string): Record<Level, string> => ({ self: "the company does it itself", ask: `waits for ${founder}'s approval`, never: "not allowed" });

export type SwitchData = Record<string, Json> & { what?: Json; value?: Json; unit?: Json };

/** A switch from HQ. Returns null if the value is not allowed. */
export async function setSwitch(data: SwitchData): Promise<true | null> {
  const { what, value } = data;
  const [, bs] = unitSettingsOf();
  const unit = typeof data.unit === "string" && data.unit in bs ? data.unit : null;
  const cfg = ceoFiles.config;
  if (what === "reasoning" && REASONING_LEVELS.includes(value as string) && !("unit" in data)) {
    if (addField(cfg, ["reasoning"], value)) forInformation(`Your reasoning effort is ${value} from the next block on.`);
  } else if (what === "first_contacts_per_day" && number(value, 0, 50)) {
    if (addField(mailFiles.sender, ["first_contacts_per_day"], value)) forInformation(`At most ${value} first contacts a day go out now.`);
  } else if (what === "active" && unit && typeof value === "boolean") {
    if (addField(cfg, ["units", unit, "active"], value)) {
      forInformation(`${label(bs[unit])} ${value ? "works again" : "is switched off and does not work"}.`);
    }
  } else if (what === "access" && unit && typeof value === "boolean") {
    return setAccess(unit, String(data.connection ?? ""), value);
  } else if (what === "field" && unit && typeof value === "boolean" && ROLE_FIELDS.includes(data.field as string)) {
    setRoleField(unit, data.field as string, value);
  } else if (what === "board_active" && typeof value === "boolean") {
    if (addField(cfg, ["board_active"], value)) {
      forInformation(`The board ${value ? "writes its report every morning again" : "is paused and writes no report"}.`);
    }
  } else if ((what === "mail_notices" || what === "auto_update") && typeof value === "boolean") {
    addField(cfg, [what], value);
  } else if (what === "activity" && isActivity(value)) {
    if (addField(cfg, ["activity"], value)) {
      const cap = ACTIVITY[value];
      forInformation(`The company's activity is now ${value}: ${cap === null ? "agents with a wake-up call choose their pause after a block themselves"
        : `agents with a wake-up call work again at the latest ${cap >= 1 ? `${cap} hours` : `${Math.round(cap * 60)} minutes`} after their last block`}.`);
    }
  } else if (what === "night_rest" && typeof value === "boolean") {
    if (addField(cfg, ["night_rest"], value)) {
      const c = config();
      forInformation(`Night rest from ${c.night_rest_from ?? 22} to ${c.night_rest_until ?? 7} o'clock is now `
        + `${value ? "on: only urgent things at night" : "off"}.`);
    }
  } else if ((what === "night_rest_from" || what === "night_rest_until") && number(value, 0, 23)) {
    if (addField(cfg, [what], value)) forInformation(`Night rest now ${what === "night_rest_from" ? "starts" : "ends"} at ${value} o'clock.`);
  } else if (what === "freedom" && ACTIONS.includes(data.action as Action) && LEVELS.includes(value as Level)) {
    const action = data.action as Action;
    if (setFreedom(action, value as Level)) forInformation(`${ACTION_NAMES[action]}: ${LEVEL_TEXT(config().founder)[value as Level]} from now on.`);
  } else if (what === "preset" && typeof value === "string" && Object.hasOwn(PRESETS, value)) {
    const p = PRESETS[value];
    let changed = addField(cfg, ["activity"], p.activity);
    for (const k of ACTIONS) changed = setFreedom(k, p.freedom[k]) || changed;
    if (changed) {
      const levels = LEVEL_TEXT(config().founder);
      forInformation(`The founder chose the preset "${value}". Activity ${p.activity}; `
        + ACTIONS.map((k) => `${ACTION_NAMES[k].toLowerCase()}: ${levels[p.freedom[k]]}`).join("; ") + ".");
    }
  } else if (what === "picture" && typeof value === "string" && pictures().includes(value) && (unit || data.unit === "ceo")) {
    if (addField(cfg, unit ? ["units", unit, "picture"] : ["picture"], value)) keepConfigHistory(`Founder in HQ: picture of ${unit ?? "the CEO"}: ${value}`);
  } else if (what === "tone" && typeof value === "string" && value.length <= 300 && (unit || data.unit === "ceo")) {
    const who = unit ? label(bs[unit]) : "The CEO";
    if (addField(cfg, unit ? ["units", unit, "tone"] : ["tone"], value.trim())) {
      forInformation(`${who} ${value.trim() ? `writes in this voice from now on: ${(TONES[value.trim()] ?? value.trim()).replace(/\.$/, "")}` : "writes in its own voice again"}.`);
    }
  } else if (what === "model_plan" && typeof value === "string" && (MODEL_PLANS as readonly string[]).includes(value)) {
    if (addField(cfg, ["model_plan"], value)) {
      forInformation(`The team works with the model plan "${value}" from the next block on: ${MODEL_PLAN_TEXT[value]}`);
    }
  } else if (what === "zentrale_language" && typeof value === "string" && ZENTRALE_LANGUAGES.includes(value)) {
    // only the founder's view changes; the team keeps writing in its own language
    if (addField(cfg, ["zentrale_language"], value)) keepConfigHistory(`Founder in HQ: HQ in ${value}`);
  } else if (what === "weekly_report" && typeof value === "boolean") {
    if (addField(cfg, ["weekly_report"], value)) keepConfigHistory(`Founder in HQ: weekly report ${value ? "on" : "off"}`);
  } else if ((what === "weekly_report_day" && number(value, 0, 6)) || (what === "weekly_report_hour" && number(value, 0, 23))) {
    if (addField(cfg, [what], value)) {
      keepConfigHistory(what === "weekly_report_day" ? `Founder in HQ: weekly report on ${WEEKDAY_NAMES[value as number]}`
        : `Founder in HQ: weekly report from ${value} o'clock`);
    }
  } else if (what === "token_cap_week" && number(value, 0, 100_000)) {
    // in millions; 0 means no cap
    if (addField(cfg, ["token_cap_week"], value ? (value as number) * 1_000_000 : null)) {
      forgetWeekTokens();
      forInformation(value ? `The company may use at most ${value} million tokens in seven days.` : "There is no token cap any more.");
    }
  } else if (what === "ceo_block_minutes" && number(value, 15, 240)) {
    if (addField(cfg, ["block_minutes"], value)) forInformation(`Your blocks now last at most ${value} minutes.`);
  } else if (what === "idea" && ["run", "drop"].includes(value as string) && typeof data.id === "string" && data.id in allIdeas()) {
    const id = data.id;
    if (value === "drop") {
      if (allIdeas()[id].status !== "new") return null;
      putIdea(id, { status: "dropped" });
      forInformation(`The founder discarded the idea "${allIdeas()[id].title}".`);
    } else {
      const sentence = await runIdea(id);
      if (!sentence) return null;
      forInformation(`The founder ran the idea "${allIdeas()[id].title}". ${sentence}`);
    }
  } else if (what === "runtime" && typeof value === "string" && value in RUNTIMES) {
    // per role; a model belongs to its runtime
    if ("unit" in data && !unit) return null;
    const parts = unit ? ["units", unit] : [];
    if (addField(cfg, [...parts, "runtime"], value)) {
      addField(cfg, [...parts, "model"], null);
      forInformation(`${unit ? label(bs[unit]) : "The CEO"} works with ${RUNTIMES[value as RuntimeName].title} from the next block on.`);
    }
  } else if (what === "model" && (value === null || (typeof value === "string" && MODEL_NAME.test(value)))) {
    if ("unit" in data && !unit) return null;
    const parts = unit ? ["units", unit] : [];
    if (addField(cfg, [...parts, "model"], value)) {
      forInformation(`${unit ? label(bs[unit]) : "The CEO"} uses ${value ? "the model " + value : "the default model"} from the next block on.`);
    }
  } else if (what === "conversation_tokens" && (value === null || value === 0 || number(value, 10, 1000))) {
    // in thousands of tokens per step; 0: never; null: the default, for a role the company's value
    if ("unit" in data && !unit) return null;
    const parts = unit ? ["units", unit] : [];
    if (addField(cfg, [...parts, "conversation_tokens"], value === null ? null : (value as number) * 1000)) {
      const who = unit ? label(bs[unit]) : "The company";
      forInformation(value === null ? `${who} keeps conversations as long as ${unit ? "the company does" : "the shell's default"}.`
        : value ? `${who} starts a fresh conversation once its steps carry more than ${value}k tokens on average.`
          : `${who} never starts a fresh conversation because of its size.`);
    }
  } else if (typeof what === "string" && Object.hasOwn(UNIT_SWITCHES, what) && unit && UNIT_SWITCHES[what][0](value)) {
    if (addField(cfg, ["units", unit, what], value)) forInformation(UNIT_SWITCHES[what][1](label(bs[unit]), value));
  } else if (what === "country" && typeof data.country === "string" && data.country in outreach.FIRST_CONTACT_COUNTRIES
    && typeof value === "boolean") {
    const to = new Set(Object.keys(outreach.firstContactCountries()));
    if (value) to.add(data.country);
    else to.delete(data.country);
    if (addField(mailFiles.sender, ["first_contact_countries"], Object.keys(outreach.FIRST_CONTACT_COUNTRIES).filter((k) => to.has(k)))) {
      forInformation(`First contacts to ${outreach.FIRST_CONTACT_COUNTRIES[data.country].split(" (")[0]} are now ${value ? "allowed" : "off"}.`);
    }
  } else if (what === "runtime_fallback" && typeof value === "boolean") {
    if (addField(cfg, ["runtime_fallback"], value)) {
      forInformation(value ? "When Codex cannot work, the other signed-in runtime takes over." : "No fallback runtime: when Codex cannot work, the company waits.");
    }
  } else if (what === "routine_stop" && typeof data.id === "string") {
    const r = stopRoutine(data.id);
    if (!r) return null;
    forInformation(`Routine ${data.id} (${r.when}: ${r.text.slice(0, 120)}) is stopped.`);
  } else if (what === "postiz_channel" && typeof data.id === "string" && typeof value === "boolean") {
    return setCompanyChannel(data.id, value, (path, parts, v) => addField(path, parts, v as Json));
  } else if (what === "budget" && number(value, 0, 5000)) {
    return setBudget(value);
  } else {
    return null;
  }
  return true;
}

/** One freedom setting in ceo.json; true if it changed. */
function setFreedom(action: Action, level: Level): boolean {
  return config().freedom ? addField(ceoFiles.config, ["freedom", action], level) : addField(ceoFiles.config, ["freedom"], { [action]: level });
}

/** What a new role may hand to the shell besides its results. */
export const ROLE_FIELDS = ["mails", "posts", "website"];

/**
 * The founder adds a role to the team: its name and title, what it does (config/units/<id>.md) and what it may hand to
 * the shell. It works in an own rhythm with a weekly goal, in the CEO's work folder; everything else is set like any
 * role. Returns the new role's id, or an error text.
 */
export function newRole(data: Record<string, Json>): string | { error: string } {
  const title = String(data.title ?? "").trim().replace(/\s+/g, " ");
  const person = String(data.person ?? "").trim().replace(/\s+/g, " ");
  const text = String(data.text ?? "").replaceAll("\r\n", "\n").trim();
  const wanted = Array.isArray(data.fields) ? data.fields.map(String) : [];
  if (title.length < 2 || title.length > 60) return { error: "The title needs 2 to 60 characters." };
  if (!/^[\p{L}][\p{L} .'-]{0,39}$/u.test(person)) return { error: "The name needs letters, at most 40." };
  if (text.length < 20 || text.length > 30000) return { error: "Describe the role in at least 20 characters." };
  if (wanted.some((f) => !ROLE_FIELDS.includes(f))) return { error: "Unknown field." };
  const [, bs] = unitSettingsOf();
  if (resolveUnit(person, bs) || resolveUnit(title, bs)) return { error: "Someone in the team already has this name or title." };
  const file = JSON.parse(readFileSync(ceoFiles.config, "utf8")) as { units?: Record<string, Json>; work_folder?: string };
  const base = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "role";
  let id = base;
  for (let n = 2; (file.units && id in file.units) || existsSync(join(unitSettings.roles, id + ".md")); n++) id = `${base}-${n}`;
  const unit = { active: true, person, title, memory: `units/${id}`, work_folder: file.work_folder ?? "", wake: "regular", self_directed: true,
    outside_actions: true, priority: 5, fields: ROLE_FIELDS.filter((f) => wanted.includes(f)) };
  mkdirSync(unitSettings.roles, { recursive: true });
  replaceFile(join(unitSettings.roles, id + ".md"), text + "\n");
  // a picture from the gallery nobody in the team has yet, so the new person has a face from the first moment
  const taken = new Set(Object.values(file.units ?? {}).map((u) => (u && typeof u === "object" ? (u as { picture?: Json }).picture : null)));
  const picture = pictures().find((p) => !taken.has(p) && p !== "penguin");
  if (picture) (unit as Record<string, Json>).picture = picture;
  if (file.units) addField(ceoFiles.config, ["units", id], unit);
  else addField(ceoFiles.config, ["units"], { [id]: unit });
  forInformation(`The founder added ${person} (${title}) to the team. The role:\n${short(text, 1500)}\nGive ${person} a weekly goal.`);
  return id;
}

/** The founder removes a role: it stops working and leaves the team; its memory and history stay. */
export function retireRole(name: string): true | null {
  const [, bs] = unitSettingsOf();
  if (!bs[name]) return null;
  addField(ceoFiles.config, ["units", name, "active"], false);
  addField(ceoFiles.config, ["units", name, "retired"], true);
  forInformation(`The founder removed ${label(bs[name])} from the team. Its open work is not done by anyone unless you hand it on.`);
  return true;
}

/** The number in "N € a month" in GOAL.md; the sentence around it stays. Returns null if it is not unambiguous. */
export function setBudget(euro: number): true | null {
  const text = goalText();
  const hits = [...text.matchAll(BUDGET)];
  if (hits.length !== 1) return null;
  const m = hits[0];
  if (m[1] !== String(euro)) {
    const start = m.index ?? 0;
    replaceFile(ceoFiles.goal, text.slice(0, start) + String(euro) + text.slice(start + m[1].length));
    forInformation(`Your budget is now ${euro} € a month (GOAL.md, limits).`);
  }
  return true;
}

/** Changes, deletes (text empty) or adds (nr missing) a limit in GOAL.md. old: the keyword the founder saw. */
export function setLimit(data: Record<string, Json>): true | null {
  let text = goalText();
  const part = limitsSection(text);
  const what = String(data.what ?? "").split(/\s+/).filter(Boolean).join(" ");
  const fresh = String(data.text ?? "").split(/\s+/).filter(Boolean).join(" ");
  const nr = data.nr;
  if (!part || fresh.length > 3000 || (fresh && !(what.length >= 2 && what.length <= 80 && !what.includes(":")))) return null;
  const items = [...text.slice(0, part[1]).matchAll(LIMIT_LINE)].filter((m) => (m.index ?? 0) >= part[0]);
  let message: string;
  if (nr === null || nr === undefined) {
    if (!fresh || !items.length) return null;
    const last = items.at(-1)!;
    const end = (last.index ?? 0) + last[0].length;
    text = `${text.slice(0, end)}\n- ${what}: ${fresh}${text.slice(end)}`;
    message = `New limit "${what}": ${fresh}`;
  } else if (number(nr, 0, items.length - 1) && items[nr][1].trim() === String(data.old ?? "")) {
    const m = items[nr];
    const start = m.index ?? 0;
    if (fresh) {
      if (m[1].trim() === what && m[2].trim() === fresh) return true;
      text = `${text.slice(0, start)}- ${what}: ${fresh}${text.slice(start + m[0].length)}`;
      message = `Limit "${what}" now reads: ${fresh}`;
    } else {
      text = text.slice(0, start) + text.slice(start + m[0].length + 1);
      message = `Limit "${m[1].trim()}" deleted.`;
    }
  } else {
    return null;
  }
  replaceFile(ceoFiles.goal, text);
  forInformation(message + " (GOAL.md)");
  return true;
}

export function setDeadline(data: Record<string, Json>): true | null {
  const list = config().deadlines ?? [];
  const nr = data.nr;
  const until = String(data.until ?? "");
  if (!number(nr, 0, list.length - 1) || !/^\d{4}-\d\d-\d\d$/.test(until)) return null;
  const fresh = parseIso(until);
  if (Number.isNaN(fresh.getTime()) || until < today()) return null;
  const old = parseIso(list[nr].until);
  if (!setFieldValue(ceoFiles.config, ["deadlines", nr, "until"], until)) return true;
  // GOAL.md has the same deadline as a sentence: move the date there too and note the postponement
  const text = goalText();
  const oldText = strftime(old, "%d.%m.%Y");
  const lines = [...text.matchAll(new RegExp(`^- (?:Bis|By) ${escape(oldText)}:.*$`, "gm"))];
  if (lines.length === 1) {
    const m = lines[0];
    const line = m[0].replace(oldText, strftime(fresh, "%d.%m.%Y")) + ` Moved from ${strftime(old, "%d.%m.")} on ${strftime(unitNow(), "%d.%m.%Y")} in HQ.`;
    replaceFile(ceoFiles.goal, text.slice(0, m.index) + line + text.slice((m.index ?? 0) + m[0].length));
  }
  forInformation(`Deadline "${list[nr].what}" is now ${strftime(fresh, "%d.%m.%Y")} instead of ${oldText}.`);
  return true;
}

/** The changed lines between two texts, like a unified diff without context. */
export function changeDiff(old: string, fresh: string): string {
  const a = old.split("\n");
  const b = fresh.split("\n");
  // longest common subsequence, then the removed and added lines in order
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  const removed: string[] = [];
  const added: string[] = [];
  const flush = () => {
    lines.push(...removed.map((z) => "-" + z), ...added.map((z) => "+" + z));
    removed.length = 0;
    added.length = 0;
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush();
      i++;
      j++;
    } else if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) added.push(b[j++]);
    else removed.push(a[i++]);
  }
  flush();
  return lines.length > 40 ? short(lines.join("\n"), 3000) : lines.join("\n").slice(0, 3000);
}

/** The founder sets a self-directed unit's weekly goal; the CEO is told and leaves it alone for the week. */
export function setWeeklyGoalByFounder(data: Record<string, Json>): true | null {
  const [, bs] = unitSettingsOf();
  const name = typeof data.unit === "string" ? data.unit : "";
  const goal = String(data.goal ?? "").trim();
  const measured = String(data.measured_by ?? "").trim();
  if (!bs[name] || !setFounderWeeklyGoal(name, goal, measured)) return null;
  forInformation(`The founder set the weekly goal of ${label(bs[name])}: ${short(goal, 600)}${measured ? ` (measured by: ${short(measured, 300)})` : ""}. `
    + "It applies for this week; you do not replace it.");
  return true;
}

/** Replaces a unit's role (config/units/<id>.md) or "about you" (FOUNDER.md) entirely. */
export function setText(data: Record<string, Json>): true | null {
  const [, bs] = unitSettingsOf();
  const fresh = String(data.text ?? "").replaceAll("\r\n", "\n").trim() + "\n";
  if (fresh.length < 20 || fresh.length > 30000) return null;
  let path: string;
  if (data.what === "founder") path = unitSettings.founder;
  else if (data.what === "role" && typeof data.unit === "string" && data.unit in bs) path = join(unitSettings.roles, data.unit + ".md");
  else return null;
  const old = existsSync(path) ? raw(path) : "";
  if (old === null) return null;
  if (old === fresh) return true;
  replaceFile(path, fresh);
  const difference = changeDiff(old, fresh);
  if (data.what === "founder") {
    forInformation("The founder changed FOUNDER.md (how they think and decide). Changed:\n" + difference);
  } else {
    const name = data.unit as string;
    deliver("shell", name, `${config().founder} changed your role. It applies fully from your next fresh conversation; follow it already now. `
      + `Changed:\n${difference}`);
    forInformation(`The founder changed the role of ${label(bs[name])}. Changed:\n${difference}`);
  }
  return true;
}

/** Like the CEO's accesses, only from the founder; fixed connections from config/ceo.json stay as they are. */
export function setAccess(name: string, connection: string, to: boolean): true | null {
  const [c, bs] = unitSettingsOf();
  const possible = distributable(c);
  if (!(connection in possible)) return null;
  const [kind, value] = possible[connection];
  const fixed = bs[name].connections ?? {};
  if ([...Object.values(fixed.apps ?? {}), ...(fixed.mcp ?? [])].includes(value)) return null;
  const all = accesses();
  const own = (all[name] ??= {});
  if (to === connection in own) return true;
  if (to) own[connection] = { kind, value, reason: "given by the founder in HQ", since: isoLocal(unitNow()) };
  else delete own[connection];
  writeJson(join(home(), "accesses.json"), all);
  const hint = kind === "mailbox" ? " From now on new mail to the studio address appears in your block, and a new mail wakes you. Replies are written by the CEO." : "";
  if (to) {
    deliver("shell", name, `${c.founder} gave you access to ${connection}, from your next block on. The limits from GOAL.md apply: credit is `
      + `money and counts toward the budget there.${hint}`);
  } else {
    deliver("shell", name, `${c.founder} took your access to ${connection} away.`);
  }
  forInformation(`${label(bs[name])} ${to ? "now has" : "has no"} access to ${connection}.`);
  return true;
}

const FIELD_WORDS: Record<string, string> = {
  posts: "post on the company's social media accounts", mails: "send mails from the studio address", website: "change the website",
};

/**
 * The founder lets a person do a kind of outside work or takes it back (the role's answer fields): post on the company
 * accounts, send mails from the studio address, change the website. The freedom settings still apply.
 */
function setRoleField(name: string, field: string, on: boolean): void {
  const [c, bs] = unitSettingsOf();
  const now = bs[name].fields ?? [];
  if (now.includes(field) === on) return;
  addField(ceoFiles.config, ["units", name, "fields"], on ? [...now, field] : now.filter((f) => f !== field));
  deliver("shell", name, on ? `${c.founder} lets you ${FIELD_WORDS[field]} from your next block on; the freedom settings still apply.`
    : `${c.founder} took away that you ${FIELD_WORDS[field]}. Hand such work to a colleague who may, or to the CEO.`);
  forInformation(`${label(bs[name])} ${on ? "may now" : "may no longer"} ${FIELD_WORDS[field]}.`);
}

/** A person's name: a letter first, then letters, spaces, dots, apostrophes or hyphens, at most 30 characters. */
const PERSON_NAME = /^\p{L}[\p{L} .'’-]{0,29}$/u;

/**
 * Renames a person of the team. Only the name changes: the unit's id, memory, orders and work stay. The old name
 * stays as a former name, so messages and signatures with it still find the person; the picture moves along; the CEO,
 * the colleagues and the person itself are told. Null if the name is not allowed or taken.
 */
export function renamePerson(data: Record<string, Json>, images: string): true | null {
  const [, bs] = unitSettingsOf();
  const unit = typeof data.unit === "string" && data.unit in bs ? data.unit : null;
  const name = String(data.name ?? "").replace(/\s+/g, " ").trim();
  if (!unit || !PERSON_NAME.test(name)) return null;
  const v = bs[unit];
  const old = v.person ?? "";
  if (name === old) return true;
  // the name must not already mean someone else, or the CEO
  const taken = Object.entries(bs).some(([n, w]) => n !== unit && [n, w.person, w.title, ...(w.former_names ?? [])]
    .some((x) => String(x ?? "").toLowerCase() === name.toLowerCase()));
  if (taken || name.toLowerCase() === "ceo") return null;
  const cfg = ceoFiles.config;
  const former = [...new Set([...(v.former_names ?? []), ...(old ? [old] : [])])].filter((x) => x.toLowerCase() !== name.toLowerCase());
  addField(cfg, ["units", unit, "person"], name);
  if (former.length || v.former_names) addField(cfg, ["units", unit, "former_names"], former);
  // the picture is named like the person
  for (const suffix of ["", "-full"]) {
    const from = join(images, `${old.toLowerCase()}${suffix}.jpg`);
    const to = join(images, `${name.toLowerCase()}${suffix}.jpg`);
    if (old && existsSync(from) && !existsSync(to)) renameSync(from, to);
  }
  const was = `${old || unit} (${v.title ?? unit})`;
  deliver("shell", unit, `${config().founder} renamed you in HQ: you are now called ${name}, no longer ${old || unit}. `
    + "Use the new name from now on, also when you sign; your role, memory and work stay as they are.");
  for (const n of Object.keys(bs)) {
    if (n !== unit && bs[n].active) deliver("shell", n, `${was} is now called ${name}. Address them as ${name}; messages to ${old || unit} still arrive.`);
  }
  forInformation(`${was} is now called ${name}.`);
  return true;
}

export function toCeo(text: string, via = "zentrale"): void {
  appendFileSync(ceoFiles.founderInbox, JSON.stringify({ time: isoLocal(unitNow()), text, in_reply_to: null, via }) + "\n");
}

/** Stores an image from the founder's phone (PNG or JPEG) in the CEO's memory, outside git. Path or null. */
export function storeImage(dataUrl: Json): string | null {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl ?? ""));
  if (!m) return null;
  const bytes = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (bytes.length > IMAGE_BYTES || !(png || jpeg)) return null;
  const folder = join(config().memory, "from-founder");
  mkdirSync(folder, { recursive: true });
  if (!existsSync(join(folder, ".gitignore"))) writeFileSync(join(folder, ".gitignore"), "*\n");
  const path = join(folder, `${strftime(unitNow(), "%Y%m%d-%H%M%S")}-${randomBytes(2).toString("hex")}.${m[1] === "png" ? "png" : "jpg"}`);
  writeFileSync(path, bytes);
  return path;
}

/** The answer is already in the CEO's inbox. Another writer can have moved or replaced the request in the meantime. */
function checkOff(version: string, status: string): void {
  const path = join(config().memory, "REQUESTS.md");
  try {
    const parts = readFileSync(path, "utf8").split("\n## ");
    const match = openRequests(parts).find(({ item }) => item.version === version);
    if (!match) return;
    parts[match.nr] = parts[match.nr].replace(/^- Status: .*$/m, () => "- Status: " + status);
    replaceFile(path, parts.join("\n## "));
  } catch {
    log("Founder answer delivered, but the status in REQUESTS.md could not be updated.");
  }
}

const OUT_OF_DATE = "This card is out of date. Check the current request first.";

/** The founder's answer to what waits for them. True, false if it cannot be one, or why nothing was sent; it then still waits. */
export function done(data: Record<string, Json>): boolean | string {
  const title = String(data.title ?? "").trim().slice(0, 300);
  if (!title) return false;
  const no = data.no === true;
  if (data.task) return taskDone(String(data.task), no, data);
  // whole or not at all: whoever reads a cut answer cannot see that its end is missing
  const text = String(data.text ?? "").trim();
  if (text.length > ANSWER_MAX) return answerTooLong(text.length - ANSWER_MAX);
  // the card the founder answered; a page from before these changes does not say its day or its version
  const name = String(data.title).trim();
  const named = openRequests().filter(({ item }) => item.title === name);
  const meant = named.filter(({ item }) => (data.since === undefined || item.since === data.since)
    && (data.version === undefined || item.version === data.version));
  if ((data.since !== undefined || data.version !== undefined) && meant.length === 0) return OUT_OF_DATE;
  // A title alone would leave the CEO guessing which request the answer belongs to.
  const selected = named.length > 1 && meant.length === 1 ? meant[0] : null;
  const reference = selected ? "\nREQUESTS.md, section " + selected.nr + " when answered: "
    + short(selected.item.parts.filter(([k]) => k !== "Status").map(([, v]) => v).join(" / ") || selected.item.since) : "";
  // a question about the task: it goes to the CEO and the task stays open
  if (data.question === true) {
    const path = text && data.image ? storeImage(data.image) : "";
    if (!text || path === null) return false;
    toCeo(`Question about "${title}": ${text}${reference}${path && `\nImage: ${path}`}`, data.via === "cli" ? "cli" : "zentrale");
    return true;
  }
  const parts = [`${no ? "Not possible" : "Done"}: ${title}`];
  if (text) parts.push(text);
  if (data.image) {
    const path = storeImage(data.image);
    if (!path) return false;
    parts.push(`Image: ${path}`);
  }
  const via = data.via === "cli" ? "cli" : "zentrale";
  if (meant.length > 1) parts.push(`(${meant.length} open requests have this name, so HQ closed none of them. Find out which one is meant and set its status in REQUESTS.md.)`);
  toCeo(parts.join("\n") + reference, via);
  if (meant.length === 1) checkOff(meant[0].item.version!, `${no ? "not possible" : "done"} (${strftime(unitNow(), "%d.%m.%Y")}, ${config().founder || "Founder"} ${via === "cli" ? "in the terminal" : "in HQ"})`);
  return true;
}

/** The founder's answer to an agent's prepared task: a question keeps it open, done or not possible closes it. */
function taskDone(id: string, no: boolean, data: Record<string, Json>): boolean | string {
  const t = founderTasks()[id];
  if (!t || t.status !== "open") return data.version === undefined ? false : OUT_OF_DATE;
  // the agent changed the task or put another one in its place while the founder answered the one on the card
  if (String(data.title).trim() !== t.title || (data.version !== undefined && data.version !== taskItems().find((f) => f.task === id)?.version)) return OUT_OF_DATE;
  const via = data.via === "cli" ? "cli" : "zentrale";
  const parts = [String(data.text ?? "").trim()].filter(Boolean);
  // a unit's inbox takes less than that, with what it is told around the answer: tellReader says by how much
  if (readerOf(t) === "ceo" && parts.join().length > ANSWER_MAX) return answerTooLong(parts.join().length - ANSWER_MAX);
  const path = data.image ? storeImage(data.image) : "";
  if (path === null) return false;
  if (path) parts.push(`Image: ${path}`);
  if (data.question === true && !parts.length) return false;
  const sent = data.question === true ? tellReader(t, `Question about your task "${t.title}": ${parts.join("\n")}`, via)
    : answerFounderTask(id, !no, parts.join("\n"), via);
  if (typeof sent === "string" && path) rmSync(path, { force: true }); // nobody was told about it, and the founder still has it
  return sent;
}

/**
 * The founder brings a project into the company: a new one (title and what it should be) or an existing folder in
 * their home folder, outside the installation and this code. A bare name is a folder in the company's projects
 * folder. The CEO assesses it, then the founder runs it. True, or the reason it was refused.
 */
export function newProject(data: Record<string, Json>): true | string {
  const title = String(data.title ?? "").trim();
  const text = String(data.text ?? "").trim();
  if (title.length < 2 || !text) return "A name and what it is are needed.";
  if (title.length > 120) return `The name is too long, so the project was not taken in. Characters too many: ${title.length - 120}.`;
  if (text.length > 4000) return `The description is too long, so the project was not taken in. Characters too many: ${text.length - 4000}.`;
  let f: string | null = null;
  if (data.folder) {
    const given = expandHome(String(data.folder).trim());
    f = resolve(folder("company_projects"), given);
    if (!existsSync(f) || !statSync(f).isDirectory()) {
      return `There is no folder ${f} on the computer the company runs on. The folder must be there, not on the device you are using.`;
    }
    if (!allowedFolder(f)) return `${f} cannot be a project: only a folder inside your home folder, outside the company and its code.`;
  }
  const [id, why] = addProject(title, text, f, isoLocal(unitNow()));
  return id ? true : why;
}

/** GOAL.md from the founder: goal, means and limits. Refused if it would write masked secrets back. */
export function setGoal(text: string): true | null {
  const fresh = String(text ?? "").replaceAll("\r\n", "\n").trim() + "\n";
  if (fresh.length < 20 || fresh.length > 30000) return null;
  const old = existsSync(ceoFiles.goal) ? raw(ceoFiles.goal) : "";
  if (old === null) return null;
  if (old === fresh) return true;
  replaceFile(ceoFiles.goal, fresh);
  forInformation("The founder changed GOAL.md. Changed:\n" + changeDiff(old, fresh));
  return true;
}

/**
 * A fresh conversation for the CEO or a unit: the next block starts without the old thread (memory and files stay).
 * Refused while it is working. Returns a sentence or null.
 */
export function freshConversation(who: string): string | null {
  const [, bs] = unitSettingsOf();
  if (who === "ceo") {
    const st = ceoState();
    if (st.block) return null;
    delete st.thread;
    saveCeo(st);
    return "The CEO starts a fresh conversation in its next block.";
  }
  if (!bs[who]) return null;
  const st = unitState(who);
  if (st.block) return null;
  delete st.thread;
  saveUnit(who, st);
  return `${label(bs[who])} starts a fresh conversation in its next block.`;
}

/** The founder gives a project its rank; rank 1 comes first in every unit's queue. */
export function setProjectRank(data: Record<string, Json>): true | null {
  const name = String(data.name ?? "");
  if (!number(data.rank, 1, 1000) || !setRank(name, data.rank as number)) return null;
  forInformation(`Projects in the founder's order now: ${projectGoals().map((p) => `${p.rank}. ${p.name}`).join(", ")}.`);
  return true;
}

/**
 * The founder links a project to its repository on GitHub, or removes the link with an empty one. A folder without a
 * remote gets it as origin, so whoever may push knows where to; one with its own origin keeps it.
 */
export function setProjectRepo(data: Record<string, Json>): true | null {
  const name = String(data.name ?? "");
  const given = String(data.repo ?? "").trim();
  const repo = given ? githubOf(given) : null;
  if ((given && !repo) || !setRepo(name, repo)) return null;
  const f = projectGoals().find((p) => p.name === name)?.folder;
  if (repo && f && existsSync(join(f, ".git")) && !gitLines(f, "remote").length) git(f, "remote", "add", "origin", repo + ".git");
  forInformation(repo ? `The founder linked ${name} to its repository ${repo}.` : `The founder removed the repository link of ${name}.`);
  return true;
}

/**
 * The founder tells the people working on a project something directly, not only through the CEO: it reaches each of
 * them and wakes them, and the CEO learns what was said, since it gives the orders. Kept, it holds for the project from
 * now on: it stands in the order of everyone who works on it and in the CEO's list of projects. While one of them cannot
 * get it, nobody does, so sending it again to the others never reaches anyone twice. The page also says what it showed on
 * the click (folder, readers): a role can have gone to someone else since, and the name to another folder. A page from
 * before that says neither, and its note is taken as it was. True, or the reason.
 */
export function projectNote(data: Record<string, Json>): true | string {
  const name = String(data.name ?? "");
  const text = String(data.text ?? "").trim().slice(0, 2000);
  const keep = data.keep === true;
  const [, bs] = unitSettingsOf();
  const to = [...new Set(Array.isArray(data.to) ? data.to.map(String) : [])];
  if (!projectGoals().some((p) => p.name === name)) return "There is no such project.";
  if (data.folder !== undefined || data.readers !== undefined) {
    const folders = projectFolders();
    if (typeof data.folder !== "string" || folders[name] !== data.folder || Object.values(folders).filter((f) => f === data.folder).length !== 1) {
      return "This project cannot be identified. Check its name and folder before sending.";
    }
    const readers = data.readers;
    if (!Array.isArray(readers) || readers.length !== to.length || to.some((id) => !readers.some((r) => r?.id === id))) {
      return "This card is out of date. Check the current request first.";
    }
  }
  if (text.length < 2) return "Write what they should know.";
  if (!to.length && !keep) return "Choose who should read it.";
  const names = (who: string[]) => who.map((u) => bs[u]?.person ?? u).join(", ");
  const seen = (Array.isArray(data.readers) ? data.readers : []) as { id: string; name: string; title?: string }[];
  const changed = seen.filter(({ id, name, title }) => !bs[id] || (bs[id].person || bs[id].title) !== name || bs[id].title !== title);
  if (changed.length) {
    return `The assignment for ${changed.map((r) => (r.title ? `${r.name} (${r.title})` : r.name)).join(", ")} changed or is no longer available. `
      + "Check the recipients before sending.";
  }
  const off = to.filter((u) => !bs[u]?.active);
  if (off.length) return `Nothing was sent. Switched off: ${names(off)}.`;
  const full = to.filter((u) => limitReached("founder", u));
  if (full.length) return `Nothing was sent. Already at the limit of ${unitSettings.pairLimit} messages from you today: ${names(full)}.`;
  const founder = config().founder;
  for (const u of to) {
    const [ok, why] = deliver("founder", u, `${founder} writes to you about ${name}: ${text}\n`
      + (keep ? `This holds for ${name} from now on; it stands in your ORDER.md whenever you work on it. ` : "")
      + `It comes from ${founder}, so it goes before your order where the two differ; tell the CEO what it changes for your work.`, true);
    if (!ok) return why;
  }
  if (keep) addNote(name, text, isoLocal(unitNow()));
  const who = to.map((u) => label(bs[u])).join(", ");
  deliver("shell", "ceo", (who ? `${founder} wrote to ${who} about ${name}: ${text}` : `${founder} added a note to ${name}: ${text}`)
    + (keep ? `\nIt holds for ${name} from now on, until ${founder} takes it back.` : "") + "\nKeep your orders for it in line with this.");
  return true;
}

/** The founder takes back a note they kept for a project. */
export function dropProjectNote(data: Record<string, Json>): true | null {
  const name = String(data.name ?? "");
  const note = projectGoals().find((p) => p.name === name)?.notes.find((n) => n.time === String(data.time ?? ""));
  if (!note || !dropNote(name, note.time)) return null;
  deliver("shell", "ceo", `${config().founder} took back their note for ${name}: ${note.text}`);
  return true;
}

/** The founder pauses a project, or lets it go on: a paused project gets no orders. */
export function setProjectPaused(data: Record<string, Json>): true | null {
  const name = String(data.name ?? "");
  if (typeof data.paused !== "boolean" || !setPaused(name, data.paused)) return null;
  forInformation(data.paused ? `${name} is paused: give it no orders until the founder lets it go on.` : `${name} goes on again.`);
  return true;
}
