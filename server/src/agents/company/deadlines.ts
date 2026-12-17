import { localDate, parseIso, readJson, strftime } from "@avs/core";
import { ceoFiles } from "../ceo/settings.js";
import { allDeadlines } from "./project-goals.js";
import { unitNow } from "../units/settings.js";

/**
 * A deadline from GOAL.md whose metric is still short in its last week: the CEO names the biggest brake and what it
 * would need the founder to loosen, and the founder reads it. Once a week before a deadline, with 0 buyer conversations,
 * the CEO reported "nothing is needed from the CEO" while the founder's own limits held the team back.
 */

export const RISK_DAYS = 7;
/** Once named, the brake is asked again only after this many days. */
const ASK_AGAIN_DAYS = 2;

export interface AtRisk { what: string; until: string; metric: string; value: number; target: number; days: number; project: string }

export function deadlinesAtRisk(now = unitNow()): AtRisk[] {
  const values = readJson<Record<string, { value?: number }>>(ceoFiles.metrics, {});
  return allDeadlines().flatMap((d) => {
    if (!d.metric) return [];
    const days = Math.round((parseIso(d.until).getTime() - parseIso(localDate(now)).getTime()) / 86_400_000);
    const target = Number(/at least (\d+)/.exec(d.what)?.[1] ?? 1);
    const value = values[d.metric]?.value ?? 0;
    if (days < 0 || days > RISK_DAYS || value >= target) return [];
    return [{ what: d.what.replace(/ \(`.*$/, ""), until: d.until, metric: d.metric, value, target, days, project: d.project }];
  });
}

/** Deadlines at risk whose brake the CEO has not named in the last days. */
export function brakeDue(brakeAt: string | undefined, now = unitNow()): AtRisk[] {
  if (brakeAt && now.getTime() - parseIso(brakeAt).getTime() < ASK_AGAIN_DAYS * 86_400_000) return [];
  return deadlinesAtRisk(now);
}

const line = (r: AtRisk) =>
  `${r.project}: ${r.what}: in ${r.days} days (${strftime(parseIso(r.until), "%d.%m.")}), ${r.metric} ${r.value} of ${r.target}`;

/** The section of the CEO's block; empty when no deadline is at risk or the brake was named lately. */
export function brakeLines(brakeAt: string | undefined): string[] {
  const risk = brakeDue(brakeAt);
  if (!risk.length) return [];
  return ["", "## Deadline at risk", ...risk.map((r) => `- ${line(r)}.`),
    "Answer brake: the one thing that most holds back this metric now, and which limit or decision of the founder (GOAL.md, "
    + "DECISIONS.md) you would need loosened for it, or \"none\". Concretely, with what it changes. The founder reads it."];
}

/** The founder's message about the brake the CEO named. */
export function brakeText(brake: { brake: string; founder_limit: string }, brakeAt: string | undefined): string | null {
  const risk = brakeDue(brakeAt);
  if (!risk.length || !brake.brake.trim()) return null;
  const limit = brake.founder_limit.trim();
  return `Deadline at risk: ${risk.map(line).join("; ")}.\nBiggest brake: ${brake.brake.trim()}`
    + (limit && !/^none\.?$/i.test(limit) ? `\nIt would need from you: ${limit}` : "");
}
