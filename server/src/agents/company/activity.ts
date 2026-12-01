import { addHours, parseIso } from "@avs/core";
import type { CeoConfig } from "@avs/shared";

/**
 * How busy the founder wants the company (config/ceo.json: activity). Agents with a regular wake-up call choose when
 * they work again; the level caps that pause after their last block. "calm" leaves it to them (up to a day and more),
 * "active" wakes them again after two hours at the latest, "full" after half an hour. Night rest, the CEO's on call and
 * units that only work on orders stay as they are.
 */
export const ACTIVITY = { calm: null, active: 2, full: 0.5 } as const;
export type Activity = keyof typeof ACTIVITY;

export const isActivity = (v: unknown): v is Activity => typeof v === "string" && Object.hasOwn(ACTIVITY, v);

export const activity = (c: Pick<CeoConfig, "activity">): Activity => (isActivity(c.activity) ? c.activity : "calm");

/** The longest pause after a block in hours, or null when the agents choose it themselves. */
export const wakeCapHours = (c: Pick<CeoConfig, "activity">): number | null => ACTIVITY[activity(c)];

/** Whether a regular wake-up call is due: at the time the agent chose, or at the latest the cap after its last block. */
export function wakeDue(c: Pick<CeoConfig, "activity">, nextDue: string | undefined, lastEnd: string | undefined, now: Date): boolean {
  if (!nextDue || parseIso(nextDue) <= now) return true;
  const cap = wakeCapHours(c);
  return cap !== null && Boolean(lastEnd) && addHours(parseIso(lastEnd as string), cap) <= now;
}

/** The sentence for an agent's prompt when the founder wants the company busier, otherwise "". */
export function activityText(c: Pick<CeoConfig, "activity">): string {
  const cap = wakeCapHours(c);
  if (cap === null) return "";
  const pause = cap >= 1 ? `${cap} hours` : `${Math.round(cap * 60)} minutes`;
  return `The founder wants the company busy: the shell wakes you again at the latest ${pause} after your block, `
    + "whatever next_wake_up_hours says. Use every block for a real step toward your goal.";
}
