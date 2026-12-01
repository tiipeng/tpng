import { join } from "node:path";
import { addDays, localDate, now, parseIso, paths, readJsonLines, readText } from "@avs/core";
import { website } from "@avs/hosting";
import { inbox } from "@avs/mail";
import type { OutsideEntry } from "@avs/shared";

/**
 * Outside effect: what the company moves per day, from the shell's facts, without a language model.
 * Effort: working minutes of all blocks according to the service log. Outside: mails to third parties, posts,
 * go-lives of the website; previews and mails to us or the founder do not count, even if they are in outside.jsonl.
 * Back: mails from outside, distinct website visitors according to Cloudflare (machines included).
 */

const BLOCK = /^(\S+) (CEO block|Unit \w+, Block) (\d{8}-\d{6}) (\(|finished)/;
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** These reach third parties. */
const OUT = ["mail", "post", "live"];
/** In outside.jsonl, but these reach nobody outside. */
export const NOT_COUNTED = ["preview", "mail_internal"];

export const serviceLog = (): string => join(paths.logs, "service.log");

function days(n: number): string[] {
  return Array.from({ length: n }, (_, i) => localDate(addDays(now(), -(n - 1 - i))));
}

/** Classifies an entry from outside.jsonl. */
export function kind(text: string): string {
  if (text.startsWith("Preview")) return "preview";
  if (text.includes(" is live at ")) return "live";
  if (/^Post \d+ .*is online/.test(text)) return "post";
  const addresses = text.match(ADDRESS) ?? [];
  if (addresses.length) {
    const own = inbox.ownership.ownAddresses().map((e) => e.toLowerCase());
    return addresses.some((a) => !own.some((e) => a.toLowerCase().includes(e))) ? "mail" : "mail_internal";
  }
  return "fallback";
}

/** Does this entry reach someone outside? */
export const countsOutside = (text: string): boolean => OUT.includes(kind(text));

/** {day: minutes} of all finished blocks (CEO and units), counted on the day they started. */
export function workMinutes(): Record<string, number> {
  const start = new Map<string, Date>();
  const minutes: Record<string, number> = {};
  for (const line of readText(serviceLog()).split("\n")) {
    const m = BLOCK.exec(line);
    if (!m) continue;
    const [, at, who, nr, what] = m;
    let t: Date;
    try {
      t = parseIso(at);
    } catch {
      continue;
    }
    const key = `${who}|${nr}`;
    if (what === "(") start.set(key, t);
    else if (start.has(key)) {
      const s = start.get(key)!;
      start.delete(key);
      const day = localDate(s);
      minutes[day] = (minutes[day] ?? 0) + (t.getTime() - s.getTime()) / 60_000;
    }
  }
  return minutes;
}

/** {day: {kind: count}} from outside.jsonl. */
function actions(): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const e of readJsonLines<OutsideEntry>(join(paths.state, "units", "outside.jsonl"))) {
    const day = (out[e.time.slice(0, 10)] ??= {});
    const k = kind(e.text);
    day[k] = (day[k] ?? 0) + 1;
  }
  return out;
}

/** {day: distinct visitors} or null if Cloudflare does not answer right now. */
async function visitors(n: number): Promise<Record<string, number> | null> {
  try {
    return Object.fromEntries((await website.visitors(n)).map(([day, , uniq]) => [day, uniq]));
  } catch {
    return null; // measuring must never stop anything
  }
}

export interface DayEffect {
  day: string;
  minutes: number;
  mail: number;
  post: number;
  live: number;
  not_counted: number;
  mails_in: number;
  visitors: number | null;
}

export async function measure(n = 7, withVisitors = true): Promise<DayEffect[]> {
  const minutes = workMinutes();
  const outbound = actions();
  const inbound: Record<string, number> = {};
  for (const d of inbox.foreignMailDays(n)) inbound[d] = (inbound[d] ?? 0) + 1;
  const people = withVisitors ? await visitors(n) : null;
  return days(n).map((t) => {
    const o = outbound[t] ?? {};
    return { day: t, minutes: Math.round(minutes[t] ?? 0), mail: o.mail ?? 0, post: o.post ?? 0, live: o.live ?? 0,
      not_counted: NOT_COUNTED.reduce((s, a) => s + (o[a] ?? 0), 0), mails_in: inbound[t] ?? 0,
      visitors: people === null ? null : (people[t] ?? 0) };
  });
}

export function effectLine(d: DayEffect): string {
  const v = d.visitors === null ? "" : `, ${d.visitors} visitors`;
  return `${d.day.slice(8, 10)}.${d.day.slice(5, 7)}.: ${d.minutes} working minutes · outside: ${d.mail} mails to third parties, `
    + `${d.post} posts, ${d.live} go-lives (${d.not_counted} not counted) · back: ${d.mails_in} mails from outside${v}`;
}

/** One line for the CEO: effort against effect of the last days. */
export async function totalText(n = 7): Promise<string> {
  const ds = await measure(n, false);
  const s = (k: keyof DayEffect) => ds.reduce((sum, d) => sum + (d[k] as number), 0);
  return `Effort and effect of the last ${n} days according to the shell: ${s("minutes")} working minutes; outside ${s("mail")} mails `
    + `to third parties, ${s("post")} posts, ${s("live")} go-lives; back ${s("mails_in")} mails from outside. Previews and mails to `
    + `ourselves (${s("not_counted")}) do not count.`;
}
