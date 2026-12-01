import { addDays, isoLocal, readJson, readText } from "@avs/core";
import type { OutsideEntry } from "@avs/shared";
import { kind, serviceLog } from "../impact.js";
import { ceoFiles } from "../ceo/settings.js";
import { outsideActions, REACHED, replyMails, whom } from "../units/outside.js";
import { label, unitNow, type Unit } from "../units/settings.js";
import { founderTasks } from "./founder-tasks.js";
import { handoffs } from "./handoff.js";
import { allSales } from "./gumroad.js";
import { salesLine } from "./stripe-sales.js";

/**
 * Where the effort of the last days went, by channel: what reached humans there and how often the founder was needed
 * for it, next to the blocks of each strand. The CEO decides with it which channel is worth it; the shell judges none.
 */

export const CHANNEL_DAYS = 7;
const BLOCK = /^(\S+) (?:Unit (\w+), Block|CEO block) \S+ \(/; // only the start of a block

/** The channel of an outside action: the site it names (fiverr, threads, …), mail, or other. */
export function channelOf(e: OutsideEntry): string {
  if (kind(e.text) === "mail") return "mail";
  const host = /https?:\/\/(?:www\.)?([\w-]+(?:\.[\w-]+)+)/.exec(e.text)?.[1];
  return host ? host.split(".").at(-2)! : "other";
}

export type ChannelEffort = { channel: string; actions: number; needed: number; expired: number };

/** Per channel in the last days: actions that reached humans, how often the founder was needed, live links that expired. */
export function channelEffort(days = CHANNEL_DAYS): ChannelEffort[] {
  const since = isoLocal(addDays(unitNow(), -days));
  const reached = outsideActions(null, since).filter((e) => REACHED.includes(String(whom(e))));
  const channels: Record<string, { actions: number; needed: number; expired: number }> = {};
  const at = (c: string) => (channels[c] ??= { actions: 0, needed: 0, expired: 0 });
  for (const e of reached) at(channelOf(e)).actions++;
  // the founder's help counts for the channel its text names
  const named = (text: string) => Object.keys(channels).find((c) => c !== "other" && c !== "mail" && text.toLowerCase().includes(c)) ?? "other";
  for (const h of Object.values(handoffs()).filter((x) => x.time >= since)) {
    const c = at(named(h.reason));
    c.needed++;
    if (h.status === "expired") c.expired++;
  }
  // a task from an expired live request is the same need, already counted with its request
  for (const f of Object.values(founderTasks()).filter((x) => x.time >= since && !x.from_handoff)) at(named(`${f.title} ${f.link} ${f.why}`)).needed++;
  return Object.entries(channels).sort(([, a], [, b]) => b.actions + b.needed - a.actions - a.needed)
    .map(([channel, v]) => ({ channel, ...v }));
}

export function channelLine(names: string[], bs: Record<string, Unit>, days = CHANNEL_DAYS): string {
  const since = isoLocal(addDays(unitNow(), -days));
  const parts = channelEffort(days).map((v) => `${v.channel}: ${v.actions} actions reaching humans, founder needed ${v.needed} times`
    + (v.expired ? ` (${v.expired} live links expired unused)` : ""));
  const blocks: Record<string, number> = {};
  for (const z of readText(serviceLog()).split("\n")) {
    const m = BLOCK.exec(z);
    if (m && m[1] >= since) blocks[m[2] || "ceo"] = (blocks[m[2] || "ceo"] ?? 0) + 1;
  }
  const replies = replyMails(days).length;
  const paying = readJson<Record<string, { value?: number }>>(ceoFiles.metrics, {}).paying_customers?.value ?? 0;
  return `Last ${days} days by channel (where the effort went; you decide what is worth it): ${parts.join("; ") || "nothing reached humans"}. `
    + `Replies by mail: ${replies}, ${salesLine(since, allSales(), "Sales")}, paying customers: ${paying}. Blocks: CEO ${blocks.ceo ?? 0}, `
    + `${names.map((n) => `${label(bs[n])} ${blocks[n] ?? 0}`).join(", ")}.`;
}
