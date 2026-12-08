import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, localDate, log, parseIso, paths, strftime } from "@avs/core";
import { config, notify } from "../ceo/settings.js";
import { bookings } from "../ideas.js";
import { weeklyGoal } from "../units/goals.js";
import { humansHistory } from "../units/outside.js";
import { settings, unitNow } from "../units/settings.js";
import { founderNeeded } from "./scoreboard.js";
import { founderTasks } from "./founder-tasks.js";
import { postLines } from "./comments.js";
import { numbersLines } from "./social.js";
import { allSales } from "./gumroad.js";

/**
 * The founder's weekly report: one short message every Monday morning that can be read in two minutes. It is put
 * together by the shell from what is recorded (sales, ledger, reach, blocks, founder tasks, weekly goals), so it costs
 * no tokens and says nothing the records do not show. It goes to Telegram and HQ's updates and is kept in
 * logs/reports.
 */

export const weeklySettings = {
  /** 1 = Monday; the report covers the seven days before that day. */
  weekday: 1,
  hour: 8,
  folder: () => join(paths.logs, "reports"),
};

const money = (sum: Record<string, number>, cents = false) =>
  Object.entries(sum).map(([c, a]) => `${(cents ? a / 100 : a).toFixed(2)} ${c.toUpperCase()}`).join(" + ");
const day = (d: Date) => localDate(d);

/** The report for the seven days before the given day (default: today). */
export function weekReport(today: Date = unitNow()): string {
  const to = day(today);
  const from = day(addDays(today, -7));
  const inWeek = (t: string) => t.slice(0, 10) >= from && t.slice(0, 10) < to;
  const label = `${strftime(parseIso(from), "%d.%m.")} to ${strftime(addDays(today, -1), "%d.%m.")}`;
  const lines = [`Week report, ${label}`];

  if (existsSync(join(paths.state, "PAUSE"))) lines.push("", "The company is paused. Nothing works and nothing is spent until you resume it.");

  // money
  const all = Object.values(allSales());
  const week = all.filter((s) => inWeek(s.time));
  const revenue: Record<string, number> = {};
  for (const s of week) revenue[s.currency] = (revenue[s.currency] ?? 0) + s.amount;
  const last = all.map((s) => s.time).sort().at(-1);
  const month = to.slice(0, 7);
  const spent: Record<string, number> = {};
  for (const b of bookings()) if (b.kind === "expense" && b.date.startsWith(month)) spent[b.currency] = (spent[b.currency] ?? 0) + b.amount;
  lines.push("", "Money");
  lines.push(week.length ? `- Revenue: ${money(revenue, true)} from ${week.length} sale${week.length > 1 ? "s" : ""}`
    : `- No sale this week${last ? `; the last one was on ${strftime(parseIso(last), "%d.%m.")}` : "; none yet"}`);
  lines.push(`- Spent this month: ${money(spent) || "nothing booked"}`);

  // reach
  const history = humansHistory(8);
  const sum = (k: string) => Object.entries(history).filter(([d]) => d >= from && d < to).reduce((s, [, v]) => s + (v[k] ?? 0), 0);
  lines.push("", "Reach", `- ${sum("person")} people written to directly, ${sum("reply")} replies, ${sum("public")} public posts`);
  for (const l of numbersLines()) lines.push(`- ${l} (Postiz, seven days)`);
  for (const l of postLines(from)) lines.push(`- ${l}`);

  // work
  const [, units] = settings();
  const names = ["ceo", ...Object.keys(units)];
  const counts = names.map((who) => {
    const dir = join(paths.logs, who);
    const n = existsSync(dir) ? readdirSync(dir).filter((b) => /^\d{8}-\d{6}/.test(b) && inWeek(`${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)}`)
      && existsSync(join(dir, b, "outcome.json"))).length : 0;
    return [who === "ceo" ? "CEO" : String(units[who]?.person ?? who), n] as const;
  }).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const blocks = counts.reduce((s, [, n]) => s + n, 0);
  lines.push("", "Work", blocks ? `- ${blocks} blocks of work: ${counts.map(([w, n]) => `${w} ${n}`).join(", ")}` : "- No block of work this week");

  // the founder
  const open = Object.values(founderTasks()).filter((t) => t.status === "open");
  const needed = founderNeeded(`${from}T00:00`);
  lines.push("", "You", `- Needed ${needed} time${needed === 1 ? "" : "s"} this week`);
  if (open.length) {
    lines.push(`- ${open.length} task${open.length > 1 ? "s" : ""} waiting for you:`);
    for (const t of open.slice(0, 3)) lines.push(`  · ${t.title}`);
  } else lines.push("- Nothing waits for you");

  // next
  const goals = Object.entries(units).filter(([, v]) => v.active).map(([n, v]) => [String(v.person ?? n), weeklyGoal(n).goal] as const)
    .filter(([, g]) => g).slice(0, 4);
  if (goals.length) {
    lines.push("", "This week's goals");
    for (const [who, g] of goals) lines.push(`- ${who}: ${String(g).slice(0, 140)}`);
  }
  return lines.join("\n");
}

/** Sends the report once a week, on the founder's weekday after their hour (ceo.json); true if it went out now. */
export function weeklyReportRound(nowTime: Date = unitNow()): boolean {
  const c = config();
  if (c.weekly_report === false) return false;
  // a value the founder typed by hand that is no weekday or hour counts as not set
  const whole = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : null);
  const weekday = whole(c.weekly_report_day, 6) ?? weeklySettings.weekday;
  const hour = whole(c.weekly_report_hour, 23) ?? weeklySettings.hour;
  if (nowTime.getDay() !== weekday || nowTime.getHours() < hour) return false;
  const folder = weeklySettings.folder();
  const file = join(folder, `week-${day(nowTime)}.md`);
  if (existsSync(file)) return false;
  const text = weekReport(nowTime);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, text + "\n");
  notify(text, "report");
  log(`Weekly report sent (${file})`);
  return true;
}
