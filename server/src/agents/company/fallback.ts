import { join } from "node:path";
import { isoLocal, log, paths, readJson, writeJson } from "@avs/core";
import { RUNTIMES, type Runtime } from "@avs/runtimes";
import type { CeoConfig } from "@avs/shared";
import { config, inform, notify, state } from "../ceo/settings.js";
import { quota } from "../units/quota.js";
import { unitNow, unitState } from "../units/settings.js";

/**
 * The fallback runtime: when the preferred runtime cannot work (Codex' weekly quota is used up, or it is not signed in,
 * or its blocks keep failing), the other runtime takes over, if the founder signed it in for the agents; otherwise
 * nothing changes. Off with "runtime_fallback": false in ceo.json. Each runtime keeps its own conversation, so going
 * back continues where it was.
 */

type Name = keyof typeof RUNTIMES;

export const fallbackOn = (c: Partial<CeoConfig>): boolean => (c as { runtime_fallback?: boolean }).runtime_fallback !== false;

/** Can this runtime work right now? For Codex also: is the weekly quota below the threshold? */
export function usable(c: Partial<CeoConfig>, name: Name, quotaStop = 100, failing = false): boolean {
  if (failing || !RUNTIMES[name].ready(c)[0]) return false;
  return name !== "codex" || quota().percent < quotaStop;
}

/** The runtime to use now: the preferred one if it can work, otherwise another one that can; null if none can. */
export function usableRuntime(c: Partial<CeoConfig>, preferred: string, quotaStop = 100, failing = false): Runtime | null {
  const first = (preferred in RUNTIMES ? preferred : "codex") as Name;
  if (usable(c, first, quotaStop, failing)) return RUNTIMES[first];
  if (!fallbackOn(c)) return null;
  const other = (Object.keys(RUNTIMES) as Name[]).find((n) => n !== first && usable(c, n));
  return other ? RUNTIMES[other] : null;
}

/** The last answer of noneSignedIn and when it was found (tests reset it). */
export const signIn = { checkedAt: 0, none: false };

/**
 * A company whose runtimes have their own homes (set up by tpng start) and none of them signed in yet: nothing can
 * work, so nothing starts, instead of blocks that fail one after another. Said once in the log; checked once a minute.
 */
export function noneSignedIn(c: Partial<CeoConfig>): boolean {
  if (!c.runtimes || !Object.keys(c.runtimes).length) return false;
  if (Date.now() - signIn.checkedAt < 60_000) return signIn.none;
  signIn.checkedAt = Date.now();
  const before = signIn.none;
  signIn.none = !(Object.keys(RUNTIMES) as Name[]).some((n) => RUNTIMES[n].ready(c)[0]);
  if (signIn.none && !before) log("No AI is signed in for the team yet; nothing starts until the founder runs tpng setup.");
  return signIn.none;
}

/** Swaps the conversation when the runtime changes: every runtime keeps its own thread. */
export function switchThread(st: { thread?: string | null; threads?: Record<string, string | null>; runtime_used?: string },
  preferred: string, runtime: string): void {
  const before = st.runtime_used ?? preferred;
  if (before === runtime) {
    st.runtime_used = runtime;
    return;
  }
  st.threads = { ...(st.threads ?? {}), [before]: st.thread ?? null };
  st.thread = st.threads[runtime] ?? null;
  st.runtime_used = runtime;
}

// Include parked fallback conversations as well as the current one. A retired role cannot resume a thread.
export function conversationsGoingOn(): Record<string, string[]> {
  const of = (st: Parameters<typeof switchThread>[0]): string[] => [st.thread,
    ...Object.entries(st.threads ?? {}).filter(([runtime]) => runtime !== st.runtime_used).map(([, t]) => t)].filter((t): t is string => Boolean(t));
  try {
    const out: Record<string, string[]> = { ceo: of(state()) };
    for (const [name, v] of Object.entries(config().units ?? {})) {
      if (!name.startsWith("_") && v && typeof v === "object" && !v.retired) out[name] = of(unitState(name));
    }
    return out;
  } catch {
    // Parsing errors can include private fragments of the file in the nightly notification.
    throw new Error("Could not read the conversation state. No months were packed.");
  }
}

const file = () => join(paths.state, "fallback.json");

/** Tells the founder once when the company switches to the fallback and once when it is back. */
export function noteFallback(active: boolean, preferred: string, runtime: string): void {
  const st = readJson<{ active?: boolean; since?: string }>(file(), {});
  if (Boolean(st.active) === active) return;
  writeJson(file(), active ? { active, since: isoLocal(unitNow()) } : {});
  const text = active ? `${RUNTIMES[preferred as Name]?.title ?? preferred} cannot work right now (quota or sign-in); the company continues with `
    + `${RUNTIMES[runtime as Name]?.title ?? runtime}.` : `${RUNTIMES[preferred as Name]?.title ?? preferred} works again; the company is back on it.`;
  log("Fallback: " + text);
  if (active) notify(text, "problem");
  else inform(text);
}

/** For HQ and the console: is the fallback on, and which runtime could take over. */
export function fallbackView(c: Partial<CeoConfig>): { on: boolean; active: boolean; ready: string[] } {
  return { on: fallbackOn(c), active: Boolean(readJson<{ active?: boolean }>(file(), {}).active),
    ready: (Object.keys(RUNTIMES) as Name[]).filter((n) => RUNTIMES[n].ready(c)[0]).map((n) => RUNTIMES[n].title) };
}
