import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, log, paths, readJsonLines } from "@avs/core";
import { mask } from "@avs/runtimes";
import type { ChannelMessage } from "@avs/shared";
import { home, resolveUnit, settings, unitNow, unitSettings, unitToday } from "./settings.js";

/** Messages between the CEO and the units: one inbox per recipient, every message also in channel.jsonl. */

export const inboxPath = (name: string): string => join(home(), name + "_inbox.jsonl");
export const channelPath = (): string => join(paths.state, "channel.jsonl");

export const readInbox = (name: string): ChannelMessage[] => readJsonLines<ChannelMessage>(inboxPath(name));

export function takeInbox(name: string): ChannelMessage[] {
  const taken = readInbox(name);
  if (taken.length) writeFileSync(inboxPath(name), "");
  return taken;
}

/** A block that ended without an answer has not processed its messages: back into the inbox. */
export function restoreInbox(name: string, messages: ChannelMessage[] | undefined): void {
  if (!messages?.length) return;
  const rest = readInbox(name);
  writeFileSync(inboxPath(name), [...messages, ...rest].map((m) => JSON.stringify(m) + "\n").join(""));
}

export const channel = (): ChannelMessage[] => (existsSync(channelPath()) ? readJsonLines<ChannelMessage>(channelPath()) : []);
export const logChannel = (entry: ChannelMessage): void => appendFileSync(channelPath(), JSON.stringify(entry) + "\n");

/** Has this sender written to this recipient as often today as one pair may? The shell has no limit. */
export function limitReached(source: string, to: string): boolean {
  if (source === "shell") return false;
  const day = unitToday();
  return channel().filter((m) => m.time.startsWith(day) && m.source === source && m.to === to).length >= unitSettings.pairLimit;
}

const TEXT_MAX = 4000;
/** By how many characters a text is longer than a message can be. deliver cuts it there, so what may lose nothing asks first. */
export const tooLongBy = (text: string): number => Math.max(0, mask(text.trim()).length - TEXT_MAX);

/** Delivers a message. Returns [ok, note for the sender]. */
export function deliver(source: string, toText: string, text: string, wake = false, onLogFailure?: "warn"): [boolean, string] {
  const [, bs] = settings();
  const asked = toText.trim();
  const to = asked.toLowerCase() === "ceo" ? "ceo" : resolveUnit(asked, bs);
  if (to !== "ceo" && (!to || !bs[to].active)) {
    return [false, `Message to ${asked} not delivered: this unit does not exist or is switched off. Possible: ceo, `
      + `${Object.entries(bs).filter(([, v]) => v.active).map(([n]) => n).join(", ")}.`];
  }
  if (to === source) return [false, "Message to yourself not delivered."];
  const entry: ChannelMessage = { time: isoLocal(unitNow()), source, to, text: mask(text.trim()).slice(0, TEXT_MAX), wake: Boolean(wake) };
  if (limitReached(source, to)) {
    return [false, `Message to ${to} not delivered: daily limit of ${unitSettings.pairLimit} messages to this recipient reached.`];
  }
  appendFileSync(inboxPath(to), JSON.stringify(entry) + "\n");
  // An accepted founder answer or assessment must not be sent again just because its log entry failed.
  try { logChannel(entry); } catch (error) {
    if (onLogFailure !== "warn") throw error;
    log(`Message delivered to ${to}, but channel.jsonl could not be updated.`);
  }
  return [true, `Message to ${to} delivered.`];
}
