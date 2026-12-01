import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, isoLocal, localDate, parseIso, paths, strftime } from "@avs/core";
import { updatesFile } from "../ceo/settings.js";
import { humansCounts } from "../units/outside.js";
import { settings, unitNow } from "../units/settings.js";
import { founderTasks } from "./founder-tasks.js";
import { allSales } from "./gumroad.js";
import { handoffs } from "./handoff.js";

/**
 * The company's one scoreboard: revenue since it started, days without a sale, and what that cost in blocks and in the
 * founder's help. It stands at the top of every block of the CEO and the units and in the board's situation, so every
 * agent sees first whether the company earns money.
 */

/** The first event of this company: when it started to run. */
export function companyStart(): string | null {
  if (!existsSync(updatesFile())) return null;
  const first = readFileSync(updatesFile(), "utf8").split("\n", 1)[0];
  try {
    return (JSON.parse(first) as { time?: string }).time ?? null;
  } catch {
    return null;
  }
}

/** Finished blocks of the CEO and the units since a day (YYYYMMDD), counted by their folders. */
export function blocksSince(day: string): number {
  let n = 0;
  for (const who of ["ceo", ...Object.keys(settings()[1])]) {
    const dir = join(paths.logs, who);
    if (!existsSync(dir)) continue;
    n += readdirSync(dir).filter((b) => /^\d{8}-\d{6}/.test(b) && b.slice(0, 8) >= day && existsSync(join(dir, b, "outcome.json"))).length;
  }
  return n;
}

/** How often the founder had to act since a time: live help at the Mac and tasks in the Zentrale. */
export function founderNeeded(from: string): number {
  return Object.values(handoffs()).filter((h) => h.time >= from).length
    + Object.values(founderTasks()).filter((f) => f.time >= from && !f.from_handoff).length;
}

const days = (from: Date, to: Date) => Math.max(0, Math.round((parseIso(localDate(to)).getTime() - parseIso(localDate(from)).getTime()) / 86_400_000));
const money = (sum: Record<string, number>) =>
  Object.entries(sum).map(([c, a]) => `${(a / 100).toFixed(2)} ${c.toUpperCase()}`).join(" + ") || "0";

let cache: { at: number; lines: string[] } | null = null;

/** The scoreboard for a prompt; computed at most every five minutes. */
export function scoreboardLines(): string[] {
  if (cache && Date.now() - cache.at < 300_000) return cache.lines;
  const nowTime = unitNow();
  const since = companyStart();
  const start = since ? parseIso(since) : nowTime;
  const all = Object.values(allSales());
  const sum: Record<string, number> = {};
  for (const s of all) sum[s.currency] = (sum[s.currency] ?? 0) + s.amount;
  const last = all.map((s) => s.time).sort().at(-1);
  const week = isoLocal(addDays(nowTime, -7));
  const recent = { person: 0, reply: 0 };
  for (let i = 0; i < 7; i++) {
    const z = humansCounts(localDate(addDays(nowTime, -i)));
    recent.person += z.person ?? 0;
    recent.reply += z.reply ?? 0;
  }
  const running = days(start, nowTime) + 1;
  const lines = ["", "## Scoreboard (the company is measured by its revenue)",
    `- Since ${strftime(start, "%d.%m.%Y")} (day ${running}): revenue ${money(sum)} from ${all.length} sales; `
      + (last ? `last sale ${days(parseIso(last), nowTime)} days ago.` : `${running} days without a sale.`),
    `- Last 7 days: ${all.filter((s) => s.time >= week).length} sales, ${recent.reply} replies, ${recent.person} humans reached directly.`,
    `- Cost so far: ${blocksSince(strftime(start, "%Y%m%d"))} blocks; the founder was needed ${founderNeeded(since ?? "")} times.`,
    "Whatever you do in this block should bring the next paying buyer closer."];
  cache = { at: Date.now(), lines };
  return lines;
}

/** Forgets the cached scoreboard (tests). */
export const forgetScoreboard = (): void => {
  cache = null;
};
