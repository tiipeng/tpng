import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { instance } from "./instance.js";
import { paths } from "./paths.js";

/**
 * The one place where the shell asks for credentials. On a Mac they are in the keychain under avs-<name> (account
 * "avs"); a second installation on the same Mac names its own start in instance.json (keychain_prefix). Elsewhere (a
 * Linux server, a container) each entry is one file, readable only by its owner, in the installation's secrets folder.
 * Agents never get credentials; only the shell calls get(). The entry names stay as the installation created them.
 */

/** Where this installation keeps its secrets: TPNG_SECRETS=files|keychain decides, otherwise the keychain on a Mac. */
export function secretStore(): "keychain" | "files" {
  const chosen = process.env.TPNG_SECRETS;
  if (chosen === "files" || chosen === "keychain") return chosen;
  return process.platform === "darwin" ? "keychain" : "files";
}

/** The folder of the file store: TPNG_SECRETS_DIR, or secrets/ under the installation root. */
export const secretsFolder = (): string => process.env.TPNG_SECRETS_DIR || join(paths.root, "secrets");

const ENTRY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

/** The file of an entry; null for a name that could leave the folder. */
function secretFile(service: string): string | null {
  return ENTRY.test(service) ? join(secretsFolder(), service) : null;
}

/** The secrets themselves, by entry name; one store per installation. Never logs a value. */
const store = {
  read(service: string, account?: string, timeoutMs?: number): string | null {
    if (secretStore() === "files") {
      const file = secretFile(service);
      if (!file || !existsSync(file)) return null;
      return readFileSync(file, "utf8").trim() || null;
    }
    const p = spawnSync("security", ["find-generic-password", ...(account ? ["-a", account] : []), "-s", service, "-w"],
      { encoding: "utf8", timeout: timeoutMs });
    if (p.error || p.status !== 0) return null;
    return p.stdout.trim() || null;
  },
  /** Whether an entry exists; on a Mac without reading its value. */
  has(service: string, account?: string): boolean {
    if (secretStore() === "files") return store.read(service) !== null;
    return spawnSync("security", ["find-generic-password", ...(account ? ["-a", account] : []), "-s", service], { timeout: 10_000 }).status === 0;
  },
  /** Stores a value; the keychain gets it through standard input, never as a program argument. Error text or "". */
  write(service: string, value: string): string {
    if (secretStore() === "files") {
      const file = secretFile(service);
      if (!file) return `not a valid entry name: ${service}`;
      try {
        mkdirSync(secretsFolder(), { recursive: true, mode: 0o700 });
        chmodSync(secretsFolder(), 0o700);
        const part = `${file}.${process.pid}.part`;
        writeFileSync(part, value.trim() + "\n", { mode: 0o600 });
        renameSync(part, file);
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    }
    const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const p = spawnSync("security", ["-i"], { input: `add-generic-password -U -a avs -s ${quote(service)} -w ${quote(value)}\n`,
      encoding: "utf8", timeout: 20_000 });
    if (p.status === 0 && !p.stderr.trim()) return "";
    return (p.stderr || String(p.error ?? "")).trim() || `security ended with ${p.status}`;
  },
};
export const KNOWN: Record<string, string> = {
  "telegram-bot": "Telegram bot token",
  resend: "Resend API key",
  "cloudflare-pages": "Cloudflare token (edit Pages only)",
  postiz: "Postiz API key",
  gmail: "Gmail app password of the company mailbox",
  hq: "sign-in key of the Zentrale (the Zentrale creates it itself)",
  "hq-push": "key for the Zentrale's phone notifications (the Zentrale creates it itself)",
  "cloudflare-zone": "Cloudflare token (read zone, read traffic numbers, purge cache)",
  "claude-token": "Claude Code token for agents from the subscription (claude setup-token)",
  "anthropic-api": "Anthropic API key for Claude Code",
  "openai-api": "OpenAI API key for Codex",
  "gemini-api": "Gemini API key for Gemini CLI",
  "chrome-extension": "token of the Playwright Extension in the founder's Chrome (the agents then use that Chrome)",
  "stripe-read": "restricted Stripe key that may only read Checkout Sessions (sales the shell sees itself)",
  gumroad: "Gumroad access token of the company's seller account (the shell creates products there and reads their sales)",
  "google-admin": "JSON key of a Google service account with read-only domain-wide delegation (Google admin view)",
};

/** Names installations created before the keys were renamed; read when the new name is missing. */
export const LEGACY_NAMES: Record<string, string> = { hq: "zentrale", "hq-push": "zentrale-push" };

export const credentials = {
  /** The keychain entry of a means in this installation, for example avs-telegram-bot. */
  entry(name: string): string {
    return instance.keychainPrefix + name;
  },

  /** Credentials for a means, or null if it is not set up. */
  get(name: string): string | null {
    return store.read(credentials.entry(name), "avs")
      ?? (LEGACY_NAMES[name] ? store.read(credentials.entry(LEGACY_NAMES[name]), "avs") : null);
  },

  /** Does a means' entry exist? On a Mac the value itself is not read. */
  has(name: string): boolean {
    return store.has(credentials.entry(name), "avs") || (name in LEGACY_NAMES && store.has(credentials.entry(LEGACY_NAMES[name]), "avs"));
  },

  setupHint(name: string): string {
    return secretStore() === "files"
      ? `${KNOWN[name] ?? name} is missing. Set up: tpng key ${name}`
      : `${KNOWN[name] ?? name} is missing. Set up: security add-generic-password -a avs -s ${credentials.entry(name)} -w`;
  },

  /** An entry the founder created for a product (for example a Stripe test key), or null. If macOS asks for
   * approval, the shell waits no longer than 10 seconds. */
  keychain(service: string, account?: string): string | null {
    return store.read(service, account, 10_000);
  },

  /** An entry by its full name (a project's key, assigned in instance.json), or null. */
  read(service: string): string | null {
    return store.read(service);
  },

  /** Does an entry with this full name exist? On a Mac the value itself is not read. */
  exists(service: string): boolean {
    return store.has(service);
  },

  /** Stores a means' value (keys the shell creates itself, like the Zentrale's sign-in key). */
  store(name: string, value: string): boolean {
    return credentials.storeAs(credentials.entry(name), value);
  },

  /** Stores a value under a full entry name (a project's key the founder pastes in the Zentrale). */
  storeAs(service: string, value: string): boolean {
    credentials.storeError = store.write(service, value);
    return credentials.storeError === "";
  },

  /** Why the last store failed, as the store said it (never contains the value). */
  storeError: "",
};
