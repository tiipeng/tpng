import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, paths, readJsonLines } from "@avs/core";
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

/** Delivers a message. Returns [ok, note for the sender]. */
export function deliver(source: string, toText: string, text: string, wake = false): [boolean, string] {
  const [, bs] = settings();
  const asked = toText.trim();
  const to = asked.toLowerCase() === "ceo" ? "ceo" : resolveUnit(asked, bs);
  if (to !== "ceo" && (!to || !bs[to].active)) {
    return [false, `Message to ${asked} not delivered: this unit does not exist or is switched off. Possible: ceo, `
      + `${Object.entries(bs).filter(([, v]) => v.active).map(([n]) => n).join(", ")}.`];
  }
  if (to === source) return [false, "Message to yourself not delivered."];
  const day = unitToday();
  const entry: ChannelMessage = { time: isoLocal(unitNow()), source, to, text: mask(text.trim()).slice(0, 4000), wake: Boolean(wake) };
  if (source !== "shell" && channel().filter((m) => m.time.startsWith(day) && m.source === source && m.to === to).length
    >= unitSettings.pairLimit) {
    return [false, `Message to ${to} not delivered: daily limit of ${unitSettings.pairLimit} messages to this recipient reached.`];
  }
  appendFileSync(inboxPath(to), JSON.stringify(entry) + "\n");
  logChannel(entry);
  return [true, `Message to ${to} delivered.`];
}
