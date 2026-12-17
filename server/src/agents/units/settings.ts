import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { folder, now, paths, readJson, resolvePath, today, writeJson } from "@avs/core";
import type { UnitConfig, UnitState } from "@avs/shared";
import { active as ceoActive, config, type CeoConfig } from "../ceo/settings.js";
import { isDir } from "../company/project-folder.js";
import { hasOrder, order } from "./orders.js";

/**
 * Units: one agent conversation per unit with its role file (config/units/<name>.md), its own folder and only the
 * connections it needs. The CEO gives orders; everyone writes to each other through messages, the shell delivers and
 * wakes. The same shell, the same limits (config/GOAL.md) and the same oversight apply as for the CEO.
 */

/** The 400 blocks only protect against endless loops; they are not a measure of work. */
export const DEFAULTS = { active: false, block_minutes: 45, blocks_per_day: 400, minutes_per_day: null as number | null,
  wake: "order", priority: 5, quota_stop: 100, reasoning: "high", self_directed: false };

/** Tunables and files of the units; tests change them. */
export const unitSettings = {
  /** After this many days the CEO is told that the weekly goal must be set again. */
  weeklyGoalDays: 7,
  /** At most this many units at once: production services run on this machine. */
  atOnce: 3,
  /** Due entries wake once a day from this hour on. */
  wakeHour: 8,
  /** The daily overview to the founder. */
  digestHour: 20,
  /** Messages per day from one unit to the same recipient, against ping-pong. */
  pairLimit: 20,
  /** Messages without "wake" wait at most this long, so several are read in one block. */
  quietMinutes: 15,
  /** The quota reading may be this old. */
  quotaMinutes: 5,
  /** The CEO does not pause because of the quota; at 100 % Codex stops by itself. */
  ceoStop: 100,
  postCheckSeconds: 60,
  postWaitMinutes: 30,
  /** How long after the hand-over the shell keeps reading the state of a post that was not online in time. */
  postFollowHours: 24,
  /** How far back a unit sees on its first look into the company mailbox, and how many mails per block. */
  mailboxHours: 48,
  mailboxMails: 10,
  roles: join(paths.config, "units"),
  founder: join(paths.personal, "FOUNDER.md"),
  handbook: join(paths.config, "HANDBOOK.md"),
};

/** The company mailbox for reading, as an access the CEO hands out. */
export const MAILBOX_ACCESS = "Company mailbox";
/** The read-only view of the Google Workspace admin data, as an access the CEO hands out. */
export const GOOGLE_ADMIN_ACCESS = "Google admin (read)";

/** A unit's configuration with the defaults, its name and absolute folders. */
export type Unit = UnitConfig & typeof DEFAULTS & { name: string; memory: string; work_folder?: string; quota_stop: number;
  blocks_per_day: number; block_minutes: number; priority: number; reasoning: string; wake: string };

export const unitNow = (): Date => now();
export const unitToday = (): string => today();

/** The state of the units in the state folder. */
export function home(): string {
  const d = join(paths.state, "units");
  mkdirSync(d, { recursive: true });
  return d;
}

/** [CEO configuration, {name: unit}] in order of priority. */
export function settings(): [CeoConfig, Record<string, Unit>] {
  const c = config();
  const raw = Object.entries(c.units ?? {}).filter(([k, v]) => !k.startsWith("_") && typeof v === "object" && !v.retired) as [string, UnitConfig][];
  raw.sort(([a, x], [b, y]) => (x.priority ?? 5) - (y.priority ?? 5) || (a < b ? -1 : a > b ? 1 : 0));
  const out: Record<string, Unit> = {};
  for (const [name, v] of raw) {
    const m = { ...DEFAULTS, ...v, name } as Unit;
    m.memory = resolvePath(m.memory || join(folder("units"), name));
    const job = order(name); // the project comes with the order, not from the configuration
    const [project, own] = [job.project, m.work_folder].map((f) => (f ? resolvePath(f) : undefined));
    // a folder that was there and is gone, such as one that moved, must not come back empty: once its order is over the
    // unit works in its own folder again, and without that one in its memory
    m.work_folder = project && (isDir(project) || hasOrder(name)) ? project
      : own && isDir(own) ? own : undefined;
    out[name] = m;
  }
  return [c, out];
}

export const label = (v: Pick<Unit, "name" | "person" | "title">): string => `${v.person ?? v.name} (${v.title ?? v.name})`;

/** Unit for "sales", "Alex", "Alex (Sales)" or "Legal and finance" (name, person, title or label), or null. */
export function resolveUnit(text: string, bs: Record<string, Unit>): string | null {
  const wanted = text.trim().toLowerCase().replace(/\s+/g, " ");
  for (const [name, v] of Object.entries(bs)) {
    const names = [name, String(v.person ?? "").toLowerCase(), String(v.title ?? "").toLowerCase(), label(v).toLowerCase(),
      ...(v.former_names ?? []).map((n) => n.toLowerCase())];
    if (names.includes(wanted)) return name;
  }
  return null;
}

export const isActive = (v: Unit): boolean => Boolean(v.active && ceoActive());

export function activeNames(): string[] {
  try {
    return Object.entries(settings()[1]).filter(([, v]) => isActive(v)).map(([n]) => n);
  } catch {
    return [];
  }
}

export const unitState = (name: string): UnitState => readJson<UnitState>(join(home(), name + ".json"), {});
export const saveUnit = (name: string, st: UnitState): void => writeJson(join(home(), name + ".json"), st);

export function todayCounts(st: UnitState): NonNullable<UnitState["day"]> {
  if (st.day?.day !== unitToday()) st.day = { day: unitToday(), blocks: 0, minutes: 0, tokens: 0 };
  return st.day!;
}
