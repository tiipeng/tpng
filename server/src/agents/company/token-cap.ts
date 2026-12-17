import { join } from "node:path";
import { addDays, log, paths, readJson, strftime, writeJson } from "@avs/core";
import type { CeoConfig } from "@avs/shared";
import { usageBlocks } from "../../hq/usage.js";
import { config, inform, notify } from "../ceo/settings.js";
import { unitNow } from "../units/settings.js";

/**
 * The founder's cap on tokens: "token_cap_week" in ceo.json, the tokens (read and written) of all blocks in the last
 * seven days. Once reached, no agent starts a block until the week's use falls below it again; the founder can still
 * write to the CEO. The founder hears it once when the cap is reached and once when work goes on.
 */

export const tokenCapSettings = { cacheSeconds: 300 };
let cached: { at: number; since: string; tokens: number } | null = null;

/** Tokens of all blocks in the last seven days (today included). */
export function weekTokens(now: Date = unitNow()): number {
  const since = strftime(addDays(now, -6), "%Y%m%d");
  if (cached?.since === since && Date.now() - cached.at < tokenCapSettings.cacheSeconds * 1000) return cached.tokens;
  const tokens = usageBlocks(since).reduce((s, b) => s + b.input + b.output, 0);
  cached = { at: Date.now(), since, tokens };
  return tokens;
}

export const forgetWeekTokens = (): void => {
  cached = null;
};

export const tokenCap = (c: Partial<CeoConfig> = config()): number | null => {
  const v = (c as { token_cap_week?: unknown }).token_cap_week;
  return typeof v === "number" && v > 0 ? v : null;
};

const file = () => join(paths.state, "token_cap.json");
const millions = (n: number) => `${Math.round(n / 100_000) / 10} million`;

/** True while the cap is reached; tells the founder when that changes. */
export function capReached(c: Partial<CeoConfig> = config()): boolean {
  const cap = tokenCap(c);
  const before = Boolean(readJson<{ reached?: boolean }>(file(), {}).reached);
  const used = cap ? weekTokens() : 0;
  const reached = cap !== null && used >= cap;
  if (reached !== before) {
    writeJson(file(), reached ? { reached, since: new Date().toISOString() } : {});
    if (reached) {
      log(`Token cap reached: ${used} of ${cap} in seven days`);
      notify(`The company used ${millions(used)} tokens in the last seven days, your cap is ${millions(cap)}. No agent starts a block `
        + "until the week's use falls below it; you can still write to the CEO. Raise the cap in HQ if it should go on now.", "problem");
    } else inform("The week's token use is below your cap again; the company works again.");
  }
  return reached;
}
