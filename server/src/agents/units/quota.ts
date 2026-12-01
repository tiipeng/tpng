import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { addDays, paths, readJson, strftime, writeJson } from "@avs/core";
import { codex } from "@avs/runtimes";
import { config } from "../ceo/settings.js";
import { unitSettings } from "./settings.js";

/** The Codex weekly quota, read from Codex' own session logs. */

export interface Quota {
  percent: number;
  reset: number | null;
}

/** [timestamp, percent, reset] of the newest reading from the most recently changed Codex sessions, or null. */
export function readRolloutLimits(): [string, number, number | null] | null {
  const days = [0, 1].map((n) => strftime(addDays(new Date(), -n), "%Y/%m/%d"));
  const sessions = codex.sessions(config()); // in the company's Codex home
  const files = days.flatMap((d) => {
    const dir = join(sessions, d);
    return existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith("rollout-") && n.endsWith(".jsonl")).map((n) => join(dir, n)) : [];
  }).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).slice(-6);
  let best: [string, number, number | null] | null = null;
  for (const path of files) {
    let text: string;
    try {
      const size = statSync(path).size;
      const start = Math.max(0, size - 300_000);
      const buf = Buffer.alloc(size - start);
      const fd = openSync(path, "r");
      try {
        readSync(fd, buf, 0, buf.length, start);
      } finally {
        closeSync(fd);
      }
      text = buf.toString("utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").reverse()) {
      if (!line.includes('"rate_limits"')) continue;
      let d: { timestamp?: string; payload?: { rate_limits?: Record<string, unknown>; info?: { rate_limits?: Record<string, unknown> } } };
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      const p = d.payload ?? {};
      const rl = p.rate_limits ?? p.info?.rate_limits ?? {};
      const primary = rl.primary as { used_percent?: number; resets_at?: number } | undefined;
      if (primary && d.timestamp) {
        if (!best || d.timestamp > best[0]) best = [d.timestamp, primary.used_percent || 0, primary.resets_at ?? null];
        break;
      }
    }
  }
  return best;
}

/** How much of the weekly quota is used: percent 0-100 and the reset as Unix time or null. */
export function quota(): Quota {
  const path = join(paths.state, "quota.json");
  let cached = readJson<{ read?: number; percent?: number; reset?: number | null }>(path, {});
  const nowSeconds = Date.now() / 1000;
  if (nowSeconds - (cached.read ?? 0) > unitSettings.quotaMinutes * 60) {
    const found = readRolloutLimits();
    cached = { read: nowSeconds, percent: found ? found[1] : (cached.percent ?? 0), reset: found ? found[2] : (cached.reset ?? null) };
    writeJson(path, cached);
  }
  if (cached.reset && cached.reset < nowSeconds) return { percent: 0, reset: null };
  return { percent: cached.percent ?? 0, reset: cached.reset ?? null };
}

export const resetText = (k: Quota): string => (k.reset ? strftime(new Date(k.reset * 1000), "%d.%m. %H:%M") : "unknown");

