import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { credentials, instance, log, paths, serviceControl } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { BLUESKY_KEY } from "@avs/social";
import { KEY as APP_STORE_KEY } from "../agents/company/app-store.js";
import { deliver } from "../agents/units/messages.js";
import { keepConfigHistory } from "../agents/company/history.js";
import { inform } from "../agents/ceo/settings.js";
import { replaceFile } from "./edits.js";
import { LOGINS } from "./logins.js";

/**
 * Keys from HQ: the founder pastes a key once; the shell puts it into tpng's vault and, if asked,
 * assigns it to a project (project_secrets in instance.json), then restarts the project servers so they read it.
 * The value goes to the vault encrypted, never as a program argument, and is never logged, shown or
 * sent back; HQ only ever sees names and whether an entry exists.
 */

/** Entries the founder may set here: the installation's own prefix, never another program's entries. */
const isService = (name: string): boolean =>
  name.startsWith(instance.keychainPrefix) && /^[a-z0-9][a-z0-9-]{1,60}$/.test(name.slice(instance.keychainPrefix.length));
/** Entries the shell creates and checks itself; a pasted value there would break HQ's sign-in. */
const own = (): string[] => ["hq", "hq-push", "hq-password", LOGINS, APP_STORE_KEY, BLUESKY_KEY, "zentrale", "zentrale-push"].map(credentials.entry);
const KEY = /^[a-z0-9][a-z0-9-]{0,40}$/;
const MAX_VALUE = 8000;

/** The vault; tests replace it. */
export const keychain = {
  exists: (service: string): boolean => credentials.exists(service),
  store: (service: string, value: string): boolean => credentials.storeAs(service, value),
  /** Restarts the project servers so they read their keys again. */
  restartProjects(): void {
    serviceControl.restart("project-pages");
  },
};

export interface KeyLine { project: string; key: string; service: string; stored: boolean }

/** Every key assigned to a project, with whether its entry exists; never a value. */
export function keyLines(): KeyLine[] {
  const all = instance.values.project_secrets ?? {};
  return Object.entries(all).flatMap(([project, keys]) => Object.entries(keys).map(([key, service]) =>
    ({ project, key, service, stored: keychain.exists(service) })));
}

/** The company's projects a key can be assigned to: their folder names. */
export function keyProjects(): string[] {
  // project servers know a project by its folder directly under the projects root
  return companyProjects.projectFolders().filter((f) => dirname(f) === companyProjects.root()).map((f) => basename(f)).sort();
}

/** Writes project_secrets[project][key] = service into instance.json, keeping its indentation. */
function assign(project: string, key: string, service: string): void {
  const path = join(paths.config, "instance.json");
  const text = readFileSync(path, "utf8");
  const indent = /\n( +)"/.exec(text)?.[1].length ?? 2;
  const d = JSON.parse(text) as Record<string, unknown> & { project_secrets?: Record<string, Record<string, string>> };
  d.project_secrets ??= {};
  d.project_secrets[project] = { ...(d.project_secrets[project] ?? {}), [key]: service };
  replaceFile(path, JSON.stringify(d, null, indent) + (text.endsWith("\n") ? "\n" : ""));
  instance.reload();
}

/**
 * Stores a key the founder pasted. Returns true, or the reason in a sentence. With project and key the entry is also
 * assigned to that project; then the project servers restart, and the CEO learns which name now holds a key.
 */
export function storeKey(data: Record<string, unknown>): true | string {
  const service = String(data.service ?? "").trim();
  const value = String(data.value ?? "").trim();
  const project = String(data.project ?? "").trim();
  const key = String(data.key ?? "").trim();
  if (!isService(service)) {
    return `The name must start with ${instance.keychainPrefix} and contain only small letters, digits and hyphens.`;
  }
  if (own().includes(service)) return "This entry belongs to HQ itself and cannot be set here.";
  if (!value) return "The key is empty.";
  if (value.length > MAX_VALUE || /[\r\n]/.test(value)) return "The key must be one line of at most 8000 characters.";
  if (project && !keyProjects().includes(project)) return "There is no such project.";
  if (project && !KEY.test(key)) return "The assignment needs a name of small letters, digits and hyphens.";
  if (!project && key) return "Choose the project for the assignment.";
  if (!keychain.store(service, value)) return `The vault did not take the key${credentials.storeError ? `: ${credentials.storeError}` : ""}.`;
  log(`HQ: key ${service} stored${project ? ` for ${project} (${key})` : ""}`);
  if (project) {
    assign(project, key, service);
    keychain.restartProjects();
  }
  const what = project ? `${service}, assigned to ${project} as ${key}; the project servers restarted` : service;
  deliver("shell", "ceo", `For your information: the founder stored the key ${what} in HQ. Its value is in the vault; `
    + "nobody sees it.");
  keepConfigHistory(`Founder in HQ: key ${service}${project ? ` for ${project} (${key})` : ""}`.slice(0, 200));
  return true;
}

/**
 * Vault entries the company already uses for one of its projects. The CEO may give such a key to another of the
 * company's projects itself; a key the company does not hold yet only the founder stores. Entries of other programs on
 * this Mac never appear here, because nobody assigned them to a project.
 */
export function companyKeys(): string[] {
  return [...new Set(Object.values(instance.values.project_secrets ?? {}).flatMap((keys) => Object.values(keys)))].sort();
}

/** The names a project's server.json asks for with {secret:<name>}. */
function wantedKeys(project: string): string[] {
  const path = join(companyProjects.root(), project, "server.json");
  if (!existsSync(path)) return [];
  try {
    const env = (JSON.parse(readFileSync(path, "utf8")) as { env?: Record<string, unknown> }).env ?? {};
    return Object.values(env).map(String).filter((v) => v.startsWith("{secret:") && v.endsWith("}")).map((v) => v.slice(8, -1));
  } catch {
    return [];
  }
}

/** For the CEO's block: the company's keys by name and what a project asks for but has not got; [] when neither. */
export function keysText(founder: string): string[] {
  const all = instance.values.project_secrets ?? {};
  const missing = keyProjects().flatMap((p) => wantedKeys(p).filter((k) => !all[p]?.[k]).map((k) => `${p} (${k})`));
  const keys = companyKeys();
  if (!keys.length && !missing.length) return [];
  return [`Keys (names only; nobody sees a value): the company holds ${keys.join(", ") || "none yet"} in the vault.`
    + (missing.length ? ` Asked for in server.json but not assigned: ${missing.join(", ")}.` : "")
    + ` Give one of the company's keys to a project yourself in the field project_keys; only a key the company does not hold yet is for ${founder}.`];
}

/** The CEO gives a key the company already holds to one of its projects. Returns the note for the CEO. */
export function assignCompanyKey(project: string, key: string, service: string): string {
  if (!keyProjects().includes(project)) return `Key not assigned: there is no project folder ${project}.`;
  if (!KEY.test(key)) return `Key not assigned: ${key} must be small letters, digits and hyphens, as in {secret:${key}}.`;
  if (!companyKeys().includes(service)) {
    return `Key not assigned: ${service} is not a key the company already uses for a project. A new key is stored by the founder (means_requests).`;
  }
  if (!keychain.exists(service)) return `Key not assigned: ${service} is not in the vault (any more). The founder stores it (means_requests).`;
  if ((instance.values.project_secrets ?? {})[project]?.[key] === service) return `${project} already has ${service} as ${key}.`;
  assign(project, key, service);
  keychain.restartProjects();
  log(`CEO: key ${service} assigned to ${project} (${key})`);
  keepConfigHistory(`CEO: key ${service} for ${project} (${key})`.slice(0, 200));
  inform(`For your information: the CEO gave the company's key ${service} to ${project} as ${key}; the project servers restarted.`);
  return `${project} has ${service} as ${key} now; the project servers restarted and read it.`;
}
