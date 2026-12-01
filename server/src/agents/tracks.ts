import { join } from "node:path";
import { addDays, isoLocal, localDate, now, paths, readJson, writeJson } from "@avs/core";
import type { z } from "zod";
import type { tracks as tracksSchema } from "@avs/shared";
import { humansCounts } from "./units/outside.js";

/**
 * Two fixed tracks: customers and product run at the same time, each with its own weekly goal and number. Customers
 * means humans reached, replies, payments; product means a visible improvement or a small product live every week.
 * The CEO chooses the content. The shell keeps both, shows them in every block, asks for them while one is missing,
 * and says after seven days that they must be set again. For the customer track it shows the measured number of the
 * last seven days.
 */

export const TRACKS: Record<string, string> = {
  customers: "Customers: humans reached, replies, payments",
  product: "Product: a visible improvement or a small product live every week",
};
export const DAYS = 7;

type Tracks = z.infer<typeof tracksSchema>;
const file = () => join(paths.state, "tracks.json");
export const readTracks = (): Tracks => readJson<Tracks>(file(), {});

/** From the CEO. Returns [notes to the CEO, text to the founder or null]. */
export function putTracks(items: { track?: string; goal?: string; number?: string; state?: string }[]): [string[], string | null] {
  const all = readTracks();
  const texts: string[] = [];
  const added: string[] = [];
  for (const s of items ?? []) {
    const track = String(s.track ?? "").trim().toLowerCase();
    if (!(track in TRACKS)) {
      texts.push(`Track "${track}" not set: there are only ${Object.keys(TRACKS).join(" and ")}.`);
      continue;
    }
    if (!String(s.goal ?? "").trim() || !String(s.number ?? "").trim()) {
      texts.push(`Track ${track} not set: goal and number are required.`);
      continue;
    }
    const old = all[track] ?? {};
    const same = old.goal === s.goal!.trim();
    const stamp = isoLocal(now(), "minutes");
    all[track] = { goal: s.goal!.trim(), number: s.number!.trim(), state: String(s.state ?? "").trim(),
      since: same && old.since ? old.since : stamp, updated: stamp };
    texts.push(`Track ${track} is set.`);
    if (!same) added.push(`${track.charAt(0).toUpperCase() + track.slice(1)}: ${all[track].goal} (counted: ${all[track].number})`);
  }
  writeJson(file(), all);
  return [texts, added.length ? "New weekly goal of the CEO:\n" + added.map((n) => "- " + n).join("\n") : null];
}

/** Humans reached and replies of the last seven days from the board's metric. */
export function customersMeasured(): string {
  const total = { person: 0, public: 0, reply: 0 };
  for (let i = 0; i < DAYS; i++) {
    const z = humansCounts(localDate(addDays(now(), -i)));
    for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += z[k] ?? 0;
  }
  return `measured in 7 days: ${total.person} humans directly, ${total.public} publicly, ${total.reply} replies`;
}
