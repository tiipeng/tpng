import { existsSync } from "node:fs";
import { join } from "node:path";
import { addDays, isoLocal, log, parseIso, paths, writeJson } from "@avs/core";
import { hasOwnAddresses, isCompanyProject, projectAddress } from "@avs/hosting";
import { fill } from "../agents/frame.js";
import { forSale, outsideViews, outsideViewsFile } from "../agents/company/products.js";
import { deliver } from "../agents/units/messages.js";
import { unitNow } from "../agents/units/settings.js";
import { outsideModel, PROMPT } from "./outside-view.js";

/**
 * Weekly outside view of every product for sale: a model without company knowledge lands on the product's page like a
 * prospect, compares it with how others solve the same problem and asks the uncomfortable questions. The CEO gets the
 * text as a message; the project overview says when it last looked. It proposes nothing: what to change the CEO decides.
 */

export const productViewSettings = {
  /** How often each product page is looked at. */
  days: 7,
  /** After an attempt that did not come about (for example the subscription's limit), wait this long. */
  retryHours: 6,
};

const tried = new Map<string, number>();
let running: Promise<void> | null = null;

/** The product whose outside view is due, or null. */
export function dueProduct(nowTime: Date): { name: string; folder: string } | null {
  const views = outsideViews();
  if (!hasOwnAddresses()) return null; // without a domain no product has a page a stranger could land on
  for (const p of Object.values(forSale())) {
    if (!isCompanyProject(p.folder)) continue;
    const last = views[p.folder]?.time;
    if (last && parseIso(last) > addDays(nowTime, -productViewSettings.days)) continue;
    if (nowTime.getTime() - (tried.get(p.folder) ?? 0) < productViewSettings.retryHours * 3_600_000) continue;
    return p;
  }
  return null;
}

export async function lookAtProduct(p: { name: string; folder: string }, nowTime: Date): Promise<boolean> {
  tried.set(p.folder, nowTime.getTime());
  const url = projectAddress(p.folder);
  const text = await outsideModel.question(fill(PROMPT, { date: isoLocal(nowTime).slice(0, 10), url }), { who: "Outside view of a product" });
  if (!text) return false;
  const views = outsideViews();
  views[p.folder] = { time: isoLocal(nowTime, "minutes"), text };
  writeJson(outsideViewsFile(), views);
  log(`Outside view of ${p.name}: ${text.length} characters to the CEO`);
  deliver("shell", "ceo", `Outside view of ${p.name} (${url}): a stranger without knowledge of the company landed on the page and `
    + `compared it with what else there is. What you make of it you decide.\n\n${text}`, false);
  return true;
}

/** From the units' round: one product at a time, in the background, so nothing waits. */
export async function maybeLookAtProducts(): Promise<void> {
  if (running || existsSync(join(paths.state, "PAUSE"))) return;
  const nowTime = unitNow();
  const p = dueProduct(nowTime);
  if (!p) return;
  running = lookAtProduct(p, nowTime).then(() => undefined, (e) => log(`Outside view of ${p.name} failed: ${(e as Error).message}`))
    .finally(() => {
      running = null;
    });
}

/** Tests start from a clean slate. */
export function resetProductViews(): void {
  tried.clear();
}
