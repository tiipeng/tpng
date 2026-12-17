import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folder, isoLocal, log, paths, readJson, readJsonLines, resolvePath, today, writeJson } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import type { AgentConfig } from "@avs/runtimes";
import { ceoConfig, type CeoState, type FounderMessage } from "@avs/shared";
import { telegram } from "@avs/telegram";

/** The CEO's files and settings; tests point them at a temporary folder and shorten the waits. */
export const ceoFiles = {
  config: join(paths.config, "ceo.json"),
  goal: join(paths.config, "GOAL.md"),
  state: join(paths.state, "ceo.json"),
  founderInbox: join(paths.state, "founder_inbox.jsonl"),
  founderArchive: join(paths.state, "founder_archive.jsonl"),
  metrics: join(paths.state, "metrics.json"),
  /** The founder's goals per project: rank, goal, deadlines (config/projects.json). */
  projects: join(paths.config, "projects.json"),
};

export const ceoSettings = {
  /** The service runs a CEO (AVS_CEO=1). */
  enabled: process.env.AVS_CEO === "1",
  mailEnabled: process.env.AVS_MAIL === "1",
  mailPollSeconds: 120,
  poll: 3,
  /** The founder often sends several messages in a row. */
  quietSeconds: 15,
  retryMinutes: [10, 30, 60, 180],
  /** This many "continue" blocks in a row without progress, then wait for the wake-up call. */
  idleLimit: 2,
  /** From this similarity to one of the last messages on, a message does not go to the founder. */
  similar: 0.8,
};

/** The shared tools folder and the company's own tools, writable for everyone. */
export const tools = (): string => folder("tools");
export const companyTools = (): string => join(tools(), "company");

export const selfService = (role: "ceo" | "unit"): string =>
  `Install tools yourselves into ${companyTools()} (for example pip install --target, npm install --prefix, free downloads); `
  + "the folder belongs to the whole company. How the shell works you can read yourselves in its code: "
  + `${paths.code} (read-only). Whatever you can find out, install or research yourselves this way is not a request `
  + "for development. You make all decisions yourselves; ask the founder only for money beyond the budget or when "
  + `a human really has to act (identity or phone check, ${role === "unit" ? "CAPTCHA, " : ""}signature, sign-in with the founder's `
  + "credentials), never for a yes or a confirmation.";

export type CeoConfig = AgentConfig;

/** The CEO's configuration with absolute folders. */
export function config(): CeoConfig {
  const c = ceoConfig.parse(JSON.parse(readFileSync(ceoFiles.config, "utf8"))) as CeoConfig;
  // the first product's folder stands in this file; once the founder brought it in again from a new place, the CEO and
  // whoever works in it are there
  const moved = c.work_folder && readJson<Record<string, string>>(companyProjects.registry(), {})[c.product];
  if (typeof moved === "string" && moved) {
    for (const u of Object.values(c.units ?? {})) if (typeof u === "object" && u.work_folder && resolvePath(u.work_folder) === resolvePath(c.work_folder)) u.work_folder = moved;
    c.work_folder = moved;
  }
  c.work_folder = c.work_folder ? resolvePath(c.work_folder) : c.work_folder; // empty stays empty, never the installation root
  c.more_folders = (c.more_folders ?? []).map(resolvePath);
  c.memory = resolvePath(c.memory || "ceo");
  c.memory_only = Boolean(c.ceo_does_not_build);
  c.connections = c.connections ?? {};
  return c;
}

/** Is the CEO working right now? Service with a CEO, active in config/ceo.json and not paused. */
export function active(): boolean {
  try {
    return Boolean(ceoSettings.enabled && config().active && !existsSync(join(paths.state, "PAUSE")));
  } catch {
    return false;
  }
}

export const state = (): CeoState => readJson<CeoState>(ceoFiles.state, {});
export const save = (st: CeoState): void => writeJson(ceoFiles.state, st);

export const founderMessages = (): FounderMessage[] => readJsonLines<FounderMessage>(ceoFiles.founderInbox);
export const dialog = (): FounderMessage[] => readJsonLines<FounderMessage>(ceoFiles.founderArchive);

export function archive(entries: FounderMessage[]): void {
  appendFileSync(ceoFiles.founderArchive, entries.map((m) => JSON.stringify(m) + "\n").join(""));
}

/** Removes exactly these messages from the inbox; whatever arrived in the meantime stays. */
export function takeFounderMessages(taken: FounderMessage[]): void {
  const rest = founderMessages().slice(taken.length);
  writeFileSync(ceoFiles.founderInbox, rest.map((m) => JSON.stringify(m) + "\n").join(""));
  archive(taken);
}

export function todayCounts(st: CeoState): NonNullable<CeoState["day"]> {
  const day = today();
  if (st.day?.day !== day) st.day = { day, linkedin: 0 };
  return st.day!;
}

/** A message to the founder; a failure is logged, never thrown. */
export const messenger = {
  /** HQ's address for the end of a message, or null; tests and installations without one leave it out. */
  zentrale: (): string | null => null,
  notify(text: string): void {
    try {
      const sent = telegram.send(text);
      if (sent && typeof (sent as Promise<unknown>).catch === "function") {
        (sent as Promise<unknown>).catch((e: Error) => log(`Message to the founder NOT sent: ${e.message}`));
      }
    } catch (e) {
      log(`Message to the founder NOT sent: ${(e as Error).message}`);
    }
  },
};

/**
 * What reaches the founder on Telegram: only what they must do or decide, what is finished for good, and what is
 * broken. Everything else is an update in HQ (inform). Both land in the updates, so nothing is lost.
 */
export type NoticeKind = "you" | "decide" | "done" | "problem" | "report";
const HEADS: Record<NoticeKind, string> = { you: "For you", decide: "Decision", done: "Done", problem: "Problem", report: "Your week" };

export const updatesFile = (): string => join(paths.state, "updates.jsonl");

/** The founder's words: a notice in the founder's language and with the AI employee's name; wired to HQ's texts. */
export const founderWords = { say: (text: string): string => text };

function record(text: string, kind: NoticeKind | "info"): void {
  try {
    appendFileSync(updatesFile(), JSON.stringify({ time: isoLocal(new Date()), kind, text: text.slice(0, 4000) }) + "\n");
  } catch (e) {
    log(`Update not kept: ${(e as Error).message}`);
  }
}

export function notify(text: string, kind: NoticeKind = "you"): void {
  const said = founderWords.say(text);
  record(said, kind);
  const link = messenger.zentrale();
  messenger.notify(`${founderWords.say(HEADS[kind])}: ${said}${link ? `\n\n${link}` : ""}`);
}

/** For HQ only: the founder sees it in the updates, Telegram stays quiet. */
export function inform(text: string): void {
  record(founderWords.say(text), "info");
}
