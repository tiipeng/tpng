import { join } from "node:path";
import { credentials, instance, log, paths, readJson, writeJson } from "@avs/core";
import type { Series } from "@avs/social";
import { social } from "../../integrations.js";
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
    return true;
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    log(`Social numbers not read: ${e.message}`);
    writeJson(numbersFile(), { ...readJson<object>(numbersFile(), {}), day: unitToday() }); // tomorrow again, not every round
    return false;
  }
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
