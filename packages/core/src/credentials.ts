import { spawnSync } from "node:child_process";
import { instance } from "./instance.js";

/**
 * The one place where the shell asks for credentials. Today they are in the macOS keychain under avs-<name>
 * (account "avs"); a second installation on the same Mac names its own start in instance.json (keychain_prefix). If another source comes later, only this file changes. Agents never get credentials; only the
 * shell calls get(). The entry names stay as the installation created them.
 */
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

function find(args: string[], timeoutMs?: number): string | null {
  const p = spawnSync("security", ["find-generic-password", ...args, "-w"], { encoding: "utf8", timeout: timeoutMs });
  if (p.error || p.status !== 0) return null;
  const value = p.stdout.trim();
  return value || null;
}

/** Names installations created before the keys were renamed; read when the new name is missing. */
export const LEGACY_NAMES: Record<string, string> = { hq: "zentrale", "hq-push": "zentrale-push" };

export const credentials = {
  /** The keychain entry of a means in this installation, for example avs-telegram-bot. */
  entry(name: string): string {
    return instance.keychainPrefix + name;
  },

  /** Credentials for a means, or null if it is not set up. */
  get(name: string): string | null {
    return find(["-a", "avs", "-s", credentials.entry(name)])
      ?? (LEGACY_NAMES[name] ? find(["-a", "avs", "-s", credentials.entry(LEGACY_NAMES[name])]) : null);
  },

  setupHint(name: string): string {
    return `${KNOWN[name] ?? name} is missing. Set up: security add-generic-password -a avs -s ${credentials.entry(name)} -w`;
  },

  /** A keychain entry the founder created for a product (for example a Stripe test key), or null. If macOS asks for
   * approval, the shell waits no longer than 10 seconds. */
  keychain(service: string, account: string): string | null {
    return find(["-s", service, "-a", account], 10_000);
  },

  /** Stores a value in the keychain (keys the shell creates itself, like the Zentrale's sign-in key). */
  store(name: string, value: string): boolean {
    const p = spawnSync("security", ["add-generic-password", "-U", "-a", "avs", "-s", credentials.entry(name), "-w", value], { encoding: "utf8" });
    credentials.storeError = p.status === 0 ? "" : (p.stderr || String(p.error ?? "")).trim() || `security ended with ${p.status}`;
    return p.status === 0;
  },

  /** Why the last store() failed, as the keychain said it (never contains the value). */
  storeError: "",
};
