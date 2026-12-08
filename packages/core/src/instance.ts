import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { instanceConfig, oversightConfig, type InstanceConfig, type OversightConfig } from "@avs/shared";
import { paths, resolvePath } from "./paths.js";

/**
 * Binding of this installation to person, machine and accounts. The code stays generic; what another installation
 * would have differently (folders, domain, account, names of services) is in config/instance.json, the oversight's
 * prohibitions in config/oversight.json. Only the founder changes both. instance.json is read again when it changed (the
 * founder assigns accounts in HQ while the service runs); tests may replace the values, which then stay.
 */
let values: InstanceConfig | undefined;
let readAt = 0;
let pinned = false;
let oversight: OversightConfig | undefined;

/** Default folders under the installation root; instance.json names only deviations. */
export const DEFAULT_FOLDERS: Record<string, string> = {
  tools: "tools", units: "units", mail_files: "mail", lab: "lab", signed_in_browser: "browser/google", data: "data",
  backups: "backups", archive: "archive", knowledge: "knowledge", learned_skills: "skills", skill_requests: "skills-asked", added_skills: "skills-added",
  from_founder: "from-founder",
  projects: "~/Projects", company_projects: "projects",
};

/** The ports of an installation; instance.json (ports) names only deviations. */
export const DEFAULT_PORTS = { hq: 8790, hq_tailnet: 8790, project_pages: 8793, project_servers_from: 8800 };

/** The start of the keychain entries when instance.json names none. */
export const DEFAULT_KEYCHAIN_PREFIX = "avs-";

export const instance = {
  get values(): InstanceConfig {
    if (pinned && values) return values;
    const file = join(paths.config, "instance.json");
    const changed = statSync(file).mtimeMs;
    if (!values || changed !== readAt) {
      values = instanceConfig.parse(JSON.parse(readFileSync(file, "utf8")));
      readAt = changed;
    }
    return values;
  },
  set values(v: InstanceConfig) {
    values = v;
    pinned = true;
  },
  get oversight(): OversightConfig {
    oversight ??= oversightConfig.parse(JSON.parse(readFileSync(join(paths.config, "oversight.json"), "utf8")));
    return oversight;
  },
  set oversight(v: OversightConfig) {
    oversight = v;
  },
  get domain(): string {
    return instance.values.domain;
  },
  get githubAccount(): string {
    return instance.values.github_account;
  },
  get servicePrefix(): string {
    return instance.values.service_prefix;
  },
  /** The start of this installation's keychain entries, for example "avs-" in avs-telegram-bot. */
  get keychainPrefix(): string {
    return instance.values.keychain_prefix || DEFAULT_KEYCHAIN_PREFIX;
  },
  /** One of this installation's ports. */
  port(name: keyof typeof DEFAULT_PORTS): number {
    return instance.values.ports?.[name] ?? DEFAULT_PORTS[name];
  },
  /** Reads the files again (tests that point paths at another company). */
  reload(): void {
    values = undefined;
    pinned = false;
    oversight = undefined;
  },
};

/** A folder of the installation: from instance.json, otherwise the default; relative paths start at the root. */
export function folder(name: string): string {
  return resolvePath(instance.values.folders?.[name] || DEFAULT_FOLDERS[name]);
}

/** Folders only the founder's accounts may read. */
const PRIVATE = new Set(["signed_in_browser", "mail_files"]);

/** The folders a company needs; "projects", the founder's own ones outside the installation, only a backup looks for. */
export const neededFolders = (): string[] => Object.keys(DEFAULT_FOLDERS).filter((name) => name !== "projects");

/** Creates missing folders, private ones only for the owner. Returns the new ones. */
export function createFolders(): string[] {
  const absent = neededFolders().filter((name) => !existsSync(folder(name)));
  for (const name of absent) mkdirSync(folder(name), { recursive: true, mode: PRIVATE.has(name) ? 0o700 : 0o755 });
  return absent.map((name) => folder(name));
}
