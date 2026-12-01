import { join } from "node:path";
import { isoLocal, parseIso, paths, readJson, writeJson } from "@avs/core";
import { label, resolveUnit, settings, unitNow } from "../units/settings.js";

/**
 * Routines: standing tasks the CEO sets for a unit at a fixed time ("every Friday 16:00 compare the posts' reach").
 * The shell wakes the unit then with the task, whether it has an order or not. The founder sees them and can stop one.
 *
 * When: "daily 09:00", "weekly fri 16:00" or "monthly 1 08:00" (day of the month 1 to 28).
 */

export interface Routine {
  unit: string;
  text: string;
  when: string;
  since: string;
  last?: string;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const file = () => join(paths.state, "routines.json");
export const allRoutines = (): Record<string, Routine> => readJson<Record<string, Routine>>(file(), {});
const save = (r: Record<string, Routine>) => writeJson(file(), r);

type When = { kind: "daily" } | { kind: "weekly"; day: number } | { kind: "monthly"; day: number };

/** [kind, hour, minute] from "daily 09:00", "weekly fri 16:00", "monthly 1 08:00"; null if it cannot be read. */
export function parseWhen(text: string): [When, number, number] | null {
  const m = /^\s*(daily|weekly|monthly)\s+(?:(\w+)\s+)?(\d{1,2}):(\d{2})\s*$/i.exec(text);
  if (!m) return null;
  const [hour, minute] = [Number(m[3]), Number(m[4])];
  if (hour > 23 || minute > 59) return null;
  const kind = m[1].toLowerCase();
  if (kind === "daily") return m[2] ? null : [{ kind: "daily" }, hour, minute];
  if (kind === "weekly") {
    const day = DAYS.indexOf((m[2] ?? "").toLowerCase().slice(0, 3));
    return day < 0 ? null : [{ kind: "weekly", day }, hour, minute];
  }
  const day = Number(m[2]);
  return Number.isInteger(day) && day >= 1 && day <= 28 ? [{ kind: "monthly", day }, hour, minute] : null;
}

/** The last time the routine was due, at or before now. */
export function lastDue(when: string, now: Date): Date | null {
  const p = parseWhen(when);
  if (!p) return null;
  const [w, hour, minute] = p;
  const at = new Date(now);
  at.setSeconds(0, 0);
  at.setHours(hour, minute);
  if (w.kind === "daily") {
    if (at > now) at.setDate(at.getDate() - 1);
  } else if (w.kind === "weekly") {
    at.setDate(at.getDate() - ((at.getDay() - w.day + 7) % 7));
    if (at > now) at.setDate(at.getDate() - 7);
  } else {
    at.setDate(w.day);
    if (at > now) at.setMonth(at.getMonth() - 1);
  }
  return at;
}

/** Adds or replaces (same unit and text) a routine from the CEO. Returns a note for the CEO. */
export function setRoutine(toText: string, text: string, when: string): string {
  const [, bs] = settings();
  const unit = resolveUnit(toText.trim(), bs);
  if (!unit) return `Routine for ${toText} not set: no such unit.`;
  if (!parseWhen(when)) return `Routine "${text.slice(0, 60)}" not set: "${when}" is not "daily HH:MM", "weekly <day> HH:MM" or "monthly <1-28> HH:MM".`;
  const all = allRoutines();
  const same = Object.entries(all).find(([, r]) => r.unit === unit && r.text.trim() === text.trim());
  const id = same?.[0] ?? `t${Math.max(0, ...Object.keys(all).map((k) => Number(k.slice(1)) || 0)) + 1}`;
  all[id] = { unit, text: text.trim().slice(0, 1000), when: when.trim().toLowerCase(), since: same?.[1].since ?? isoLocal(unitNow()) };
  save(all);
  return `Routine ${id} for ${label(bs[unit])}: ${when.trim()}, "${text.trim().slice(0, 80)}".`;
}

/** Stops a routine; null if there is none with this id. */
export function stopRoutine(id: string): Routine | null {
  const all = allRoutines();
  const r = all[id];
  if (!r) return null;
  delete all[id];
  save(all);
  return r;
}

/** The routine of this unit that is due now; null if none. It counts as done once its block starts (markRoutine). */
export function dueRoutine(unit: string): [string, Routine] | null {
  const now = unitNow();
  for (const [id, r] of Object.entries(allRoutines())) {
    if (r.unit !== unit) continue;
    const at = lastDue(r.when, now);
    if (!at || at < parseIso(r.since) || (r.last && parseIso(r.last) >= at)) continue;
    return [id, r];
  }
  return null;
}

/** The block of a routine started. */
export function markRoutine(id: string): void {
  const all = allRoutines();
  if (!all[id]) return;
  all[id].last = isoLocal(unitNow());
  save(all);
}

/** For the CEO's block, the Zentrale and the console. */
export function routineLines(): string[] {
  const [, bs] = settings();
  return Object.entries(allRoutines()).map(([id, r]) => `${id} ${bs[r.unit] ? label(bs[r.unit]) : r.unit}, ${r.when}: ${r.text}`
    + (r.last ? ` (last ${r.last.slice(5, 16).replace("T", " ")})` : ""));
}
