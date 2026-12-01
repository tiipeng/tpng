import type { z } from "zod";
import { ceoConfig, instanceConfig, oversightConfig, senderConfig, websiteConfig } from "./config.js";
import { stateFiles, stateLines } from "./state.js";

/** Every JSON file in the config folder by name. */
export const configFiles = {
  "ceo.json": ceoConfig,
  "instance.json": instanceConfig,
  "oversight.json": oversightConfig,
  "website.json": websiteConfig,
} as const;

/** The founder's personal files. */
export const founderFiles = { "sender.json": senderConfig } as const;

function matches(pattern: string, path: string): boolean {
  const re = new RegExp("^" + pattern.replace(/[.]/g, "\\.").replace("*", "[^/]+") + "$");
  return re.test(path);
}

/** The schema of a state file by its path relative to the state folder (first matching pattern), or undefined. */
export function stateSchema(path: string): z.ZodType | undefined {
  const table: Record<string, z.ZodType> = path.endsWith(".jsonl") ? stateLines : stateFiles;
  const key = Object.keys(table).find((pattern) => matches(pattern, path));
  return key ? table[key] : undefined;
}
