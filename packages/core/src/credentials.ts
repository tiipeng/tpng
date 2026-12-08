import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { instance } from "./instance.js";
import { paths } from "./paths.js";

/**
 * The one place where the shell asks for credentials. They live in tpng's own vault, the same on every system: one file
 * per entry in the installation's secrets folder, readable only by its owner and encrypted (AES-256-GCM) with a master
 * key that lies outside the installation, so a copy, a backup or a shared folder of the installation shows no value.
 * The master key comes from TPNG_MASTER_KEY (a hosted machine passes it in) or from a key file, by default
 * ~/.config/tpng/master.key. Entries an installation kept before (in the macOS keychain, or as plain files) move into
 * the vault the first time they are read; TPNG_SECRETS=vault leaves the keychain out entirely (a server, the tests), and
 * TPNG_SECRETS=keychain keeps an installation on the keychain instead. Agents
 * never get credentials; only the shell calls get(). The entry names stay as the installation created them.
 */

/** Where this installation keeps its secrets: its own vault, unless TPNG_SECRETS=keychain keeps the macOS keychain. */
export function secretStore(): "keychain" | "vault" {
  return process.env.TPNG_SECRETS === "keychain" ? "keychain" : "vault";
}

/** The folder of the vault: TPNG_SECRETS_DIR, or secrets/ under the installation root. */
export const secretsFolder = (): string => process.env.TPNG_SECRETS_DIR || join(paths.root, "secrets");

/** The file of the master key: TPNG_MASTER_KEY_FILE, or tpng/master.key in the user's configuration folder. */
export const masterKeyFile = (): string => process.env.TPNG_MASTER_KEY_FILE
  || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tpng", "master.key");

const ENTRY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
/** How an encrypted entry begins; a file without it is a plain entry from before the vault. */
const SEALED = "tpng-vault-1:";

/** The file of an entry; null for a name that could leave the folder. */
function secretFile(service: string): string | null {
  return ENTRY.test(service) ? join(secretsFolder(), service) : null;
}

/** The master key, made the first time something is stored; null when there is none (yet). Throws with a sentence. */
function masterKey(create: boolean): Buffer | null {
  const given = process.env.TPNG_MASTER_KEY;
  if (given) {
    const key = Buffer.from(given.trim(), "base64");
    if (key.length !== 32) throw new Error("TPNG_MASTER_KEY is not a key of 32 bytes in base64.");
    return key;
  }
  const file = masterKeyFile();
  if (existsSync(file)) {
    const key = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
    if (key.length !== 32) throw new Error(`The master key in ${file} is damaged.`);
    return key;
  }
  if (!create) return null;
  // a vault that already has entries needs the key they were sealed with; a new one would make them unreadable
  const sealed = existsSync(secretsFolder()) && readdirSync(secretsFolder()).some((n) => {
    const f = secretFile(n);
    return f !== null && readFileSync(f, "utf8").startsWith(SEALED);
  });
  if (sealed) throw new Error(`The master key ${file} is missing; put it back, the vault's entries need it.`);
  const key = randomBytes(32);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, key.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  return key;
}

/** Encrypts a value for one entry; the entry's name is bound to it, so a file moved to another name does not open. */
function seal(service: string, value: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(service));
  const data = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return SEALED + [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(":");
}

function open(service: string, text: string, key: Buffer): string | null {
  const [iv, tag, data] = text.slice(SEALED.length).split(":").map((p) => Buffer.from(p, "base64"));
  try {
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(Buffer.from(service));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Whether entries of the keychain from before the vault are still looked for: on a Mac, unless TPNG_SECRETS says vault. */
const keychainBefore = (): boolean => keychain.present() && !["vault", "files"].includes(process.env.TPNG_SECRETS ?? "");

/** The macOS keychain: the store of installations from before the vault, and of those that keep it. Tests replace it. */
export const keychain = {
  present: (): boolean => process.platform === "darwin",
  read(service: string, account?: string, timeoutMs?: number): string | null {
    const p = spawnSync("security", ["find-generic-password", ...(account ? ["-a", account] : []), "-s", service, "-w"],
      { encoding: "utf8", timeout: timeoutMs });
    if (p.error || p.status !== 0) return null;
    return p.stdout.trim() || null;
  },
  /** Whether an entry exists, without reading its value. */
  has(service: string, account?: string): boolean {
    return spawnSync("security", ["find-generic-password", ...(account ? ["-a", account] : []), "-s", service], { timeout: 10_000 }).status === 0;
  },
  /** Stores a value through standard input, never as a program argument. Error text or "". */
  write(service: string, value: string): string {
    const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const p = spawnSync("security", ["-i"], { input: `add-generic-password -U -a avs -s ${quote(service)} -w ${quote(value)}\n`,
      encoding: "utf8", timeout: 20_000 });
    if (p.status === 0 && !p.stderr.trim()) return "";
    return (p.stderr || String(p.error ?? "")).trim() || `security ended with ${p.status}`;
  },
  remove(service: string): boolean {
    spawnSync("security", ["delete-generic-password", "-a", "avs", "-s", service], { timeout: 10_000 });
    return !keychain.has(service, "avs");
  },
};

/** The vault: one sealed file per entry. */
const vault = {
  /** The value, or null; a plain entry from before the vault is sealed on the way. */
  read(service: string): string | null {
    const file = secretFile(service);
    if (!file || !existsSync(file)) return null;
    const text = readFileSync(file, "utf8").trim();
    if (!text) return null;
    if (!text.startsWith(SEALED)) {
      vault.write(service, text);
      return text;
    }
    const key = masterKey(false);
    return key ? open(service, text, key) : null;
  },
  has(service: string): boolean {
    const file = secretFile(service);
    return file !== null && existsSync(file);
  },
  /** Seals and stores a value. Error text or "". */
  write(service: string, value: string): string {
    const file = secretFile(service);
    if (!file) return `not a valid entry name: ${service}`;
    try {
      const key = masterKey(true)!;
      mkdirSync(secretsFolder(), { recursive: true, mode: 0o700 });
      chmodSync(secretsFolder(), 0o700);
      const part = `${file}.${process.pid}.part`;
      writeFileSync(part, seal(service, value.trim(), key) + "\n", { mode: 0o600 });
      renameSync(part, file);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  },
  remove(service: string): boolean {
    const file = secretFile(service);
    if (!file) return false;
    rmSync(file, { force: true });
    return true;
  },
};

/** The secrets themselves, by entry name; one store per installation. Never logs a value. */
const store = {
  read(service: string, account?: string, timeoutMs?: number): string | null {
    if (secretStore() === "keychain") return keychain.read(service, account, timeoutMs);
    const value = vault.read(service);
    if (value !== null) return value;
    // an entry the installation kept in the keychain before: it moves into the vault
    const before = keychainBefore() ? keychain.read(service, account, timeoutMs) : null;
    if (before !== null) vault.write(service, before);
    return before;
  },
  /** Whether an entry exists, without reading or opening its value. */
  has(service: string, account?: string): boolean {
    if (secretStore() === "keychain") return keychain.has(service, account);
    return vault.has(service) || (keychainBefore() && keychain.has(service, account));
  },
  /** Stores a value. Error text or "". */
  write(service: string, value: string): string {
    return secretStore() === "keychain" ? keychain.write(service, value) : vault.write(service, value);
  },
  /** Deletes an entry, also its copy from before the vault; true when it is gone afterwards (also when it never existed). */
  remove(service: string): boolean {
    if (secretStore() === "keychain") return keychain.remove(service);
    return vault.remove(service) && (!keychainBefore() || keychain.remove(service));
  },
};
export const KNOWN: Record<string, string> = {
  "telegram-bot": "Telegram bot token",
  resend: "Resend API key",
  "cloudflare-pages": "Cloudflare token (edit Pages only)",
  postiz: "Postiz API key",
  gmail: "Gmail app password of the company mailbox",
  hq: "sign-in key of HQ (HQ creates it itself)",
  "hq-push": "key for HQ's phone notifications (HQ creates it itself)",
  "browser-logins": "passwords and passkeys for the company's browser (HQ stores them itself)",
  "cloudflare-zone": "Cloudflare token (read zone, read traffic numbers, purge cache)",
  "anthropic-api": "Anthropic API key for Claude Code",
  "openai-api": "OpenAI API key for Codex",
  "gemini-api": "Gemini API key for Gemini CLI",
  "chrome-extension": "token of the Playwright Extension in the founder's Chrome (the agents then use that Chrome)",
  "stripe-read": "restricted Stripe key that may only read Checkout Sessions (sales the shell sees itself)",
  "app-store-connect": "team key of App Store Connect for sales and reports (HQ stores it under Connections)",
  bluesky: "name and app password of the company's Bluesky account (HQ stores it under Connections)",
  gumroad: "Gumroad access token of the company's seller account (the shell creates products there and reads their sales)",
  "google-oauth-app": "client ID and secret of the installation's own Google app (sign-in with Google)",
  "google-oauth": "sign-in with Google: the tokens of the connected account (HQ stores them itself)",
  "google-admin": "JSON key of a Google service account with read-only domain-wide delegation (Google admin view)",
};

/** Names installations created before the keys were renamed; read when the new name is missing. */
export const LEGACY_NAMES: Record<string, string> = { hq: "zentrale", "hq-push": "zentrale-push" };

export const credentials = {
  /** The entry of a means in this installation, for example avs-telegram-bot. */
  entry(name: string): string {
    return instance.keychainPrefix + name;
  },

  /** Credentials for a means, or null if it is not set up. */
  get(name: string): string | null {
    return store.read(credentials.entry(name), "avs")
      ?? (LEGACY_NAMES[name] ? store.read(credentials.entry(LEGACY_NAMES[name]), "avs") : null);
  },

  /** Does a means' entry exist? Its value is not read. */
  has(name: string): boolean {
    return store.has(credentials.entry(name), "avs") || (name in LEGACY_NAMES && store.has(credentials.entry(LEGACY_NAMES[name]), "avs"));
  },

  setupHint(name: string): string {
    return secretStore() === "vault"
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

  /** Does an entry with this full name exist? Its value is not read. */
  exists(service: string): boolean {
    return store.has(service);
  },

  /** Stores a means' value (keys the shell creates itself, like HQ's sign-in key). */
  store(name: string, value: string): boolean {
    return credentials.storeAs(credentials.entry(name), value);
  },

  /** Stores a value under a full entry name (a project's key the founder pastes in HQ). */
  storeAs(service: string, value: string): boolean {
    credentials.storeError = store.write(service, value);
    return credentials.storeError === "";
  },

  /** Deletes a means' entry (the founder disconnects it); true when it is gone. */
  remove(name: string): boolean {
    return store.remove(credentials.entry(name));
  },

  /** Deletes an entry by its full name. */
  removeAs(service: string): boolean {
    return store.remove(service);
  },

  /** Why the last store failed, as the store said it (never contains the value). */
  storeError: "",
};
