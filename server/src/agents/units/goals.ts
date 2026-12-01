import { join } from "node:path";
import { isoLocal, parseIso, readJson, writeJson } from "@avs/core";
import { mask } from "@avs/runtimes";
import type { UnitState, WeeklyGoal } from "@avs/shared";
import { logChannel } from "./messages.js";
import { order } from "./orders.js";
import { home, label, resolveUnit, saveUnit, settings, unitNow, unitSettings, unitState, type Unit } from "./settings.js";

/** Weekly goals: whoever is self-directed works toward one without an order. */

const goalPath = (name: string) => join(home(), name + "_weekly_goal.json");
export const weeklyGoal = (name: string): Partial<WeeklyGoal> => readJson<Partial<WeeklyGoal>>(goalPath(name), {});

/** Self-directed and without an open order right now: then the weekly goal is the measure. */
export const freeForOwnWork = (v: Unit, st: UnitState): boolean =>
  Boolean(v.self_directed) && !st.order_open && !order(v.name).new;

const ageDays = (w: Partial<WeeklyGoal>) => (w.since ? (unitNow().getTime() - parseIso(w.since).getTime()) / 86_400_000 : Infinity);

/** A goal the founder set and that is still current: the CEO leaves it alone. */
export const founderGoal = (name: string): boolean => {
  const w = weeklyGoal(name);
  return w.by === "founder" && Boolean(w.goal) && ageDays(w) < unitSettings.weeklyGoalDays;
};

function writeGoal(name: string, goal: string, measuredBy: string, by: "ceo" | "founder"): void {
  const [, bs] = settings();
  const since = isoLocal(unitNow(), "minutes");
  // how often the goal changed shows to the CEO next to it; only the last week counts
  const history = [...(weeklyGoal(name).history ?? []), since].filter((s) => ageDays({ since: s }) < unitSettings.weeklyGoalDays);
  writeJson(goalPath(name), { goal: goal.trim(), measured_by: measuredBy.trim(), since, by, history });
  const st = unitState(name);
  if (freeForOwnWork(bs[name], st)) {
    delete st.next_due;
    saveUnit(name, st);
  }
  logChannel({ time: isoLocal(unitNow()), source: by === "founder" ? "founder" : "ceo", to: name, wake: false,
    text: `Weekly goal: ${mask(goal.trim()).slice(0, 1000)} (measured by: ${measuredBy.trim().slice(0, 300)})` });
}

/** The units a weekly goal can be set for: active and self-directed. */
const ownUnits = (): string[] => Object.entries(settings()[1]).filter(([, v]) => v.active && v.self_directed).map(([n]) => n);

/** From the CEO. Returns the note for the CEO. A new goal wakes the unit if it is free right now. */
export function setWeeklyGoal(asked: string, goal: string, measuredBy: string): string {
  const [, bs] = settings();
  const name = resolveUnit(asked.trim(), bs);
  const own = ownUnits();
  if (!name || !own.includes(name)) return `Weekly goal for ${asked} not set: weekly goals exist only for ${own.join(", ") || "nobody"}.`;
  if (founderGoal(name)) {
    return `Weekly goal for ${label(bs[name])} not set: the founder set it on ${String(weeklyGoal(name).since).slice(5, 10)}; it applies for this week.`;
  }
  writeGoal(name, goal, measuredBy, "ceo");
  return `The weekly goal of ${label(bs[name])} is set.`;
}

/** From the founder in the Zentrale: replaces the weekly goal; the unit starts on it right away if it is free. */
export function setFounderWeeklyGoal(name: string, goal: string, measuredBy: string): boolean {
  if (!ownUnits().includes(name) || goal.trim().length < 5) return false;
  writeGoal(name, goal.slice(0, 2000), measuredBy.slice(0, 1000), "founder");
  return true;
}

/** Day, month and time of an ISO stamp. */
const stamp = (s: unknown) => { const t = String(s); return `${t.slice(8, 10)}.${t.slice(5, 7)}. ${t.slice(11, 16)}`; };

export function weeklyGoalText(name: string): string {
  const w = weeklyGoal(name);
  if (!w.goal) return "none set yet";
  const old = ageDays(w) >= unitSettings.weeklyGoalDays;
  const by = w.by === "founder" ? ", set by the founder" : "";
  const recent = (w.history ?? []).filter((s) => ageDays({ since: s }) < unitSettings.weeklyGoalDays);
  const changes = recent.length > 1 ? `, goal ${recent.length} within a week, the first since ${stamp(recent[0])}` : "";
  return `${w.goal} (measured by: ${w.measured_by || "not given"}; since ${String(w.since).slice(5, 10)}${by}${changes}`
    + `${old ? ", older than a week: set it again" : ""})`;
}
