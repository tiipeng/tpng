import { join } from "node:path";
import { credentials, instance, isoLocal, log, paths, readJson, writeJson } from "@avs/core";
import type { Series } from "@avs/social";
import { social } from "../../integrations.js";
import { ceoFiles } from "../ceo/settings.js";
import { keepConfigHistory } from "./history.js";
import { deliver } from "../units/messages.js";
import { unitNow, unitSettings, unitToday } from "../units/settings.js";

/**
 * The company's social media through Postiz, as the founder and the agents see it: which connected channels are the
 * company's own (the founder assigns them in the Zentrale), and what Postiz measured on them, read once a day and kept
 * in state/social_numbers.json for the weekly report and the agents that post.
 */

interface Numbers {
  day: string;
  time: string;
  sources: [string, Series][];
}

const numbersFile = () => join(paths.state, "social_numbers.json");

/** Reads the company accounts' numbers once a day, from the morning on; nothing when Postiz is not set up. */
export async function socialNumbersRound(now: Date = unitNow()): Promise<boolean> {
  if (now.getHours() < unitSettings.wakeHour || readJson<Partial<Numbers>>(numbersFile(), {}).day === unitToday()) return false;
  if (!social.postizReady()) {
    writeJson(numbersFile(), { ...readJson<object>(numbersFile(), {}), day: unitToday() }); // asked once a day, not every round
    return false;
  }
  try {
    const sources = await social.numbers({}, 7);
    writeJson(numbersFile(), { day: unitToday(), time: now.toISOString(), sources });
    takeMetrics(sources, now);
    return true;
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    log(`Social numbers not read: ${e.message}`);
    writeJson(numbersFile(), { ...readJson<object>(numbersFile(), {}), day: unitToday() }); // tomorrow again, not every round
    return false;
  }
}

/**
 * Fills in the metrics postiz_metrics in instance.json names, from the numbers just read: per metric its labels added up
 * over every company account. A metric no account measures stays as it is.
 */
export function takeMetrics(sources: [string, Series][], now: Date = unitNow()): void {
  const wanted = Object.entries(instance.values.postiz_metrics ?? {}).filter(([metric]) => !metric.startsWith("_"));
  if (!wanted.length) return;
  const metrics = readJson<Record<string, { value: number; evidence: string; since: string }>>(ceoFiles.metrics, {});
  for (const [metric, rule] of wanted) {
    const labels = new Set(rule.labels.map((l) => l.toLowerCase()));
    const parts: string[] = [];
    let value = 0;
    for (const [name, series] of sources) {
      for (const [label, days] of series.filter(([l]) => labels.has(l.toLowerCase()))) {
        const newest = Object.keys(days).sort().at(-1);
        const v = rule.take === "last" ? (newest ? days[newest] : 0) : Object.values(days).reduce((s, x) => s + x, 0);
        value += v;
        parts.push(`${name} ${label.toLowerCase()} ${v}`);
      }
    }
    if (!parts.length) continue;
    const old = metrics[metric];
    metrics[metric] = { value, evidence: `Postiz, ${rule.take === "last" ? "newest day" : "last seven days"}: ${parts.join("; ")}`,
      since: old?.value === value ? old.since : isoLocal(now, "minutes") };
  }
  writeJson(ceoFiles.metrics, metrics);
}

/** One line per company account with the sums of the last seven days Postiz measured, for example "Instagram, whole account: impressions 1.240, likes 85". */
export function numbersLines(): string[] {
  const n = readJson<Partial<Numbers>>(numbersFile(), {});
  return (n.sources ?? []).map(([name, series]) => {
    const sums = series.map(([label, days]) => `${label.toLowerCase()} ${Object.values(days).reduce((s, v) => s + v, 0)}`);
    return `${name}: ${sums.join(", ") || "no numbers yet"}`;
  });
}

/** The Zentrale's view of Postiz: where it is, the budget and every connected channel. Never the key. */
export async function socialView(fresh = false): Promise<Record<string, unknown>> {
  const key = Boolean(credentials.get("postiz"));
  let url: string | null = null;
  let error: string | null = null;
  try {
    url = social.postizUrl();
  } catch (e) {
    error = (e as Error).message;
  }
  const base = { key, host: url ? new URL(url).host : null, cloud: url === social.CLOUD_URL, app: social.postizApp(), per_hour: social.callsPerHour(),
    numbers: numbersLines() };
  if (!key || error) return { ...base, channels: null, error: error ?? (key ? null : "no key") };
  try {
    return { ...base, channels: await social.channelLines(fresh), error: null };
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    return { ...base, channels: null, error: e.message };
  }
}

/**
 * The founder makes a connected channel the company's account for its platform, or takes it back (instance.json,
 * postiz_accounts). One account per platform; the agents and the CEO hear it.
 */
export async function setCompanyChannel(id: string, on: boolean, edit: (path: string, parts: string[], value: unknown) => boolean): Promise<true | null> {
  const line = (await social.channelLines()).find((c) => c.id === id);
  if (!line?.supported || !(line.profile || line.name)) return null;
  const file = join(paths.config, "instance.json");
  const value = on ? line.profile || line.name : "";
  if (!on && !line.company) return true;
  const changed = instance.values.postiz_accounts ? edit(file, ["postiz_accounts", line.platform], value) : edit(file, ["postiz_accounts"], { [line.platform]: value });
  if (changed) {
    social.forgetChannels();
    const text = on ? `${line.platform} posts now go to ${value} (connected in Postiz).` : `${line.platform} has no company account any more; posts there go to nobody.`;
    keepConfigHistory(`Founder in the Zentrale: ${text}`.slice(0, 200));
    deliver("shell", "ceo", `For your information: ${text} (founder in the Zentrale)`);
  }
  return true;
}
