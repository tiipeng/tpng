import type { CeoConfig, RuntimeName } from "@avs/shared";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { gemini } from "./gemini.js";
import type { Runtime } from "./runtime.js";

export * from "./agent-config.js";
export * from "./browser-handoff.js";
export * from "./claude.js";
export * from "./codex.js";
export * from "./codex-chrome.js";
export * from "./environment.js";
export * from "./events.js";
export * from "./gemini.js";
export * from "./oversight.js";
export * from "./process.js";
export * from "./seatbelt.js";
export type { Runtime } from "./runtime.js";

export const DEFAULT_RUNTIME = "codex";
export const RUNTIMES: Record<RuntimeName, Runtime> = { codex, claude, gemini };

/** The runtime for an agent configuration (the CEO's or a unit's); unknown names fall back to Codex. */
export function runtimeOf(a: Pick<CeoConfig, "runtime"> | { runtime?: unknown }): Runtime {
  const name = (a.runtime as string) || DEFAULT_RUNTIME;
  return Object.hasOwn(RUNTIMES, name) ? RUNTIMES[name as RuntimeName] : RUNTIMES.codex;
}
