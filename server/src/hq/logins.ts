import { randomBytes } from "node:crypto";
import { credentials, log } from "@avs/core";

/**
 * The founder's sign-ins for the company's browser: passwords they enter in HQ and passkeys made in that browser. All of
 * them lie in one sealed entry of the vault. HQ shows only the site and the user name; a value leaves the vault only into
 * the page it belongs to, when the founder taps it there. Agents never get one: they work with the signed-in browser.
 */
export interface Login { id: string; site: string; user: string; password: string }
/** A passkey as Chromium's WebAuthn domain gives and takes it. */
export interface Passkey { credentialId: string; isResidentCredential: boolean; rpId?: string; privateKey: string; userHandle?: string;
  signCount: number; largeBlob?: string; backupEligibility?: boolean; backupState?: boolean; userName?: string; userDisplayName?: string }
interface Store { logins: Login[]; passkeys: Passkey[] }

export const LOGINS = "browser-logins";
const MAX = 300;

function read(): Store {
  const text = credentials.get(LOGINS);
  // an entry that is there but does not open must never be overwritten with an empty one
  if (!text) {
    if (credentials.has(LOGINS)) throw new Error("The saved sign-ins do not open; the vault's master key is missing or another one.");
    return { logins: [], passkeys: [] };
  }
  return JSON.parse(text) as Store;
}

function write(s: Store): true | string {
  return credentials.store(LOGINS, JSON.stringify(s)) || `The vault did not take it${credentials.storeError ? `: ${credentials.storeError}` : ""}.`;
}

/** "https://www.Shop.example/login" → "shop.example"; null when it names no site. */
export function siteOf(text: string): string | null {
  const t = text.trim();
  if (!t || !URL.canParse(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`)) return null;
  const host = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`).hostname.toLowerCase().replace(/^www\./, "");
  // a bare ending like "com" would fit every site
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !/^[\d.]+$/.test(host) ? host : null;
}

/** Does a page's host belong to the site: the same host or one below it. */
export const belongs = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

/** What HQ may show: never a password or a key. */
export function loginsView(): { logins: { id: string; site: string; user: string }[]; passkeys: { id: string; site: string; user: string }[]; problem?: string } {
  try {
    const s = read();
    return { logins: s.logins.map(({ id, site, user }) => ({ id, site, user })),
      passkeys: s.passkeys.map((p) => ({ id: p.credentialId, site: p.rpId ?? "", user: p.userName || p.userDisplayName || "" })) };
  } catch (e) {
    return { logins: [], passkeys: [], problem: (e as Error).message };
  }
}

export const loginOf = (id: string): Login | null => read().logins.find((l) => l.id === id) ?? null;
export const passkeys = (): Passkey[] => read().passkeys;

/** Saves or changes a password; an empty password keeps the old one. True, or the reason in a sentence. */
export function saveLogin(d: Record<string, unknown>): true | string {
  const site = siteOf(String(d.site ?? ""));
  const user = String(d.user ?? "").trim().slice(0, 200);
  const password = String(d.password ?? "");
  if (!site) return "Enter the website, for example shop.example.";
  if (password.length > 1000) return "The password is too long.";
  const s = read();
  const old = s.logins.find((l) => l.id === d.id);
  if (!old && !password) return "The password is missing.";
  // a saved password never moves to another site: whoever may change the site could otherwise read it there
  if (old && !password && old.site !== site) return "For another website, enter the password again.";
  if (old) Object.assign(old, { site, user, password: password || old.password });
  else if (s.logins.length >= MAX) return "There are too many saved sign-ins.";
  else s.logins.push({ id: randomBytes(6).toString("hex"), site, user, password });
  const r = write(s);
  if (r === true) log(`HQ: sign-in for ${site} saved`);
  return r;
}

export function removeLogin(id: string): boolean {
  const s = read();
  const left = { logins: s.logins.filter((l) => l.id !== id), passkeys: s.passkeys.filter((p) => p.credentialId !== id) };
  if (left.logins.length === s.logins.length && left.passkeys.length === s.passkeys.length) return false;
  return write(left) === true;
}

/** A passkey the browser made or used: new ones are added, known ones keep their latest counter. */
export function keepPasskey(p: Passkey): boolean {
  const s = read();
  const at = s.passkeys.findIndex((x) => x.credentialId === p.credentialId);
  if (at < 0 && s.passkeys.length >= MAX) return false;
  if (at >= 0) s.passkeys[at] = { ...s.passkeys[at], ...p };
  else s.passkeys.push(p);
  return write(s) === true;
}
