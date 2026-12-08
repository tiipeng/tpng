import { existsSync, readFileSync } from "node:fs";
import { credentials, instance, log, oauth } from "@avs/core";
import { inbox, mailFiles, outreach, signedInMailbox } from "@avs/mail";
import { BLUESKY_KEY } from "@avs/social";
import { KEY as APP_STORE_KEY } from "../agents/company/app-store.js";
import { deliver } from "../agents/units/messages.js";
import { keepConfigHistory } from "../agents/company/history.js";
import { KEY as STRIPE_KEY } from "../agents/company/stripe-sales.js";
import { social } from "../integrations.js";
import { replaceFile } from "./edits.js";

/**
 * Connecting and disconnecting from HQ, one way for every account: the founder signs in at the provider where it
 * offers that (Google, Microsoft), pastes a key once where it does not, and disconnects either in the same place. The values go
 * to the secret store and never come back to the page; the CEO hears what changed, never a value.
 */

/** The path the provider sends the founder back to; the founder registers HQ's address with it in the provider's app. */
export const CALLBACK = "/connect/callback";

/** What disconnecting a connection deletes: its sign-in, or its key entries. */
export const DISCONNECT: Record<string, { signIn?: string; keys: string[] }> = {
  "mail-gmail": { signIn: "google", keys: ["gmail"] },
  "mail-other": { keys: ["gmail"] },
  "mail-microsoft": { signIn: "microsoft", keys: [] },
  "mail-studio": { keys: ["resend"] },
  "selling-stripe": { keys: [STRIPE_KEY] },
  "selling-gumroad": { keys: ["gumroad"] },
  "selling-app-store": { keys: [APP_STORE_KEY] },
  website: { keys: ["cloudflare-pages"] },
  "social-facebook": { signIn: "facebook", keys: [] },
  "social-instagram": { signIn: "facebook", keys: [] },
  "social-threads": { signIn: "threads", keys: [] },
  "social-youtube": { signIn: "youtube", keys: [] },
  "social-bluesky": { keys: [BLUESKY_KEY] },
};

/**
 * Whether the way back from a provider needs an https page in between: Meta and YouTube return only to https addresses (and to
 * localhost while its app is in development), and HQ inside a Tailscale network is often plain http.
 */
export function needsRelay(provider: string, origin: string): boolean {
  if (!oauth.provider(provider)?.https) return false;
  const u = new URL(origin);
  return u.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

/** The relay page set in config/instance.json (sign_in_relay), when it is https. */
export const relayAddress = (): string | null => {
  const r = instance.values.sign_in_relay ?? "";
  return /^https:\/\/[^\s?#]+$/.test(r) ? r : null;
};

/** What a sign-in changes for the company, as the CEO hears it. */
const WHAT: Record<string, string> = {
  google: "; the company's mailbox now goes through this sign-in",
  microsoft: "; the company's mailbox now goes through this sign-in",
  facebook: "; approved posts for the Facebook Page and its Instagram account now go straight to Meta",
  youtube: "; approved videos for YouTube now go straight to this channel",
  threads: "; approved Threads posts now go straight to Threads",
};

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i;

/** Where to send the founder to sign in, or the reason why not; origin is HQ's address as the page sees it. */
export function startSignIn(d: Record<string, unknown>): { url: string } | string {
  const provider = String(d.provider ?? "");
  const origin = String(d.origin ?? "");
  if (!oauth.provider(provider)) return "There is no such provider.";
  if (!ORIGIN.test(origin)) return "HQ's address is not valid.";
  const relay = needsRelay(provider, origin) ? relayAddress() : null;
  if (needsRelay(provider, origin) && !relay) {
    return "The provider sends you back only to an https address, and HQ runs on http here. Set an https page for the way back (sign_in_relay).";
  }
  try {
    // the relay page reads HQ's address from the state and passes the answer on to it
    return { url: relay ? oauth.start(provider, relay, origin) : oauth.start(provider, origin + CALLBACK) };
  } catch (e) {
    return (e as Error).message;
  }
}

/** Stores the client ID and secret of the installation's own app at the provider. */
export function setSignInApp(d: Record<string, unknown>): true | string {
  const provider = String(d.provider ?? "");
  const r = oauth.setApp(provider, String(d.client_id ?? ""), String(d.client_secret ?? ""));
  if (r !== true) return r;
  log(`HQ: the ${provider} app for the sign-in was stored`);
  keepConfigHistory(`Founder in HQ: ${provider} app for the sign-in`);
  return true;
}

const page = (title: string, body: string, goOn: boolean) => '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1">'
  + (goOn ? '<meta http-equiv="refresh" content="0;url=/#connections">' : "")
  + `<title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1f}`
  + `a{color:inherit}</style></head><body><h1 style="font-size:1.4rem;font-weight:600">${title}</h1><p>${body}</p>`
  + '<p><a href="/#connections">Back to HQ</a></p></body></html>';

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * The provider's answer. HQ's cookie does not come along on this way back (it is strict), so the state proves the
 * sign-in: HQ made it for the signed-in founder a few minutes ago, and it is good for one answer only.
 */
export async function finishSignIn(q: { state?: string; code?: string; error?: string }): Promise<[number, string]> {
  if (q.error) {
    const why = q.error === "access_denied" ? "You did not allow the access." : `The provider said: ${q.error}.`;
    return [400, page("Not connected", escape(why), false)];
  }
  try {
    const r = await oauth.finish(q.state ?? "", q.code ?? "");
    const name = oauth.provider(r.provider)?.name ?? r.provider;
    log(`HQ: signed in with ${name}${r.account ? ` as ${r.account}` : ""}`);
    deliver("shell", "ceo", `For your information: the founder connected ${name}${r.account ? ` (${r.account})` : ""} in HQ`
      + `${WHAT[r.provider] ?? ""}. Nobody sees the access itself.`);
    keepConfigHistory(`Founder in HQ: signed in with ${name}`);
    return [200, page("Connected", escape(`${name}${r.account ? `, ${r.account}` : ""}. Back to HQ.`), true)];
  } catch (e) {
    return [400, page("Not connected", escape((e as Error).message), false)];
  }
}

/**
 * The founder connects the company's Gmail mailbox with its address and an app password, for an HQ Google does not send
 * anyone back to (plain http). Gmail is asked once; then the password goes into the vault and the address into
 * sender.json. True, or the reason.
 */
export async function connectMailbox(d: Record<string, unknown>): Promise<true | string> {
  const address = String(d.address ?? "").trim().toLowerCase();
  const password = String(d.password ?? "").replace(/\s/g, "");
  if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(address)) return "This is not a mail address.";
  if (d.imap !== undefined) return connectOtherMailbox(address, String(d.password ?? ""), host(d.imap), host(d.smtp));
  if (!/^[a-z]{16}$/i.test(password)) return "An app password has 16 letters. It is not the password of the Google account.";
  if (signedInMailbox()) return "A mailbox is already signed in. Disconnect it first.";
  try {
    const m = await inbox.mailNetwork.gmailConnect(address, { password });
    await m.logout().catch(() => undefined);
  } catch (e) {
    const refused = (e as { authenticationFailed?: boolean }).authenticationFailed === true;
    log(`HQ: the mailbox was not connected (${refused ? "refused" : (e as Error).name})`);
    return refused ? "Google does not accept this: check the address and the app password." : "Gmail does not answer right now. Try again.";
  }
  return keepMailbox({ address }, password);
}

const host = (v: unknown) => String(v ?? "").trim().toLowerCase();

/**
 * A mailbox at any other provider, with its ordinary password and its servers (IMAP with TLS on 993, SMTP with STARTTLS on
 * 587). The provider is asked for reading and for sending, so a reply does not fail weeks later.
 */
async function connectOtherMailbox(address: string, password: string, imap: string, smtp: string): Promise<true | string> {
  if (!password) return "The password is missing.";
  if (![imap, smtp].every((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h))) return "The servers for incoming and outgoing mail are missing.";
  if (signedInMailbox()) return "A mailbox is already signed in. Disconnect it first.";
  let way = "reading";
  try {
    const m = await inbox.mailNetwork.gmailConnect(address, { password }, imap);
    await m.logout().catch(() => undefined);
    way = "sending";
    await outreach.transport.smtpCheck(address, { password }, smtp);
  } catch (e) {
    const { authenticationFailed, code } = e as { authenticationFailed?: boolean; code?: string };
    const refused = authenticationFailed === true || code === "EAUTH";
    log(`HQ: the mailbox was not connected (${way}: ${refused ? "refused" : code ?? (e as Error).name})`);
    if (refused) return "The provider does not accept this: check the address and the password. Some providers first need IMAP switched on, or a password for apps.";
    return way === "reading" ? "The server for incoming mail does not answer. Check its name." : "The server for outgoing mail does not answer. Check its name.";
  }
  return keepMailbox({ address, hosts: { imap, smtp } }, password);
}

/** The password goes into the vault, the address and its servers into sender.json. */
function keepMailbox(box: { address: string; hosts?: { imap: string; smtp: string } }, password: string): true | string {
  const { address } = box;
  if (!credentials.store("gmail", password)) return "The vault did not take it.";
  const s = existsSync(mailFiles.sender) ? JSON.parse(readFileSync(mailFiles.sender, "utf8")) as Record<string, unknown> : {};
  const before = s.gmail as { address?: string; hosts?: unknown } | undefined;
  if (before?.address?.toLowerCase() !== address) s.gmail = box;
  else s.gmail = { ...before, hosts: box.hosts };
  // without a checked studio address the mailbox is the company's only sender
  if (!s.receiving_checked) Object.assign(s, { from: address, reply_to: address, receiving_checked: true });
  replaceFile(mailFiles.sender, JSON.stringify(s, null, 1) + "\n");
  log(`HQ: mailbox ${address} connected`);
  deliver("shell", "ceo", `For your information: the founder connected the company's mailbox ${address} in HQ. New mail there reaches you from now on. Nobody sees the access itself.`);
  return true;
}

/**
 * The founder connects the company's Bluesky account with its name and an app password. Bluesky is asked once; only then
 * the vault keeps both. True, or the reason.
 */
export async function connectBluesky(d: Record<string, unknown>): Promise<true | string> {
  const typed = String(d.handle ?? "").trim().replace(/^@/, "").toLowerCase();
  const handle = typed.includes(".") ? typed : `${typed}.bsky.social`;
  const password = String(d.password ?? "").trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(handle)) return "This is not a Bluesky name.";
  if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/.test(password)) return "An app password looks like xxxx-xxxx-xxxx-xxxx. It is not the password of the Bluesky account.";
  let account: string;
  try {
    const s = await social.blueskyLogin(handle, password);
    if (!s) return "Bluesky does not accept this: check the name and the app password.";
    if (!social.blueskyStore({ handle: s.handle, did: s.did, password })) return "The vault did not take it.";
    account = "@" + s.handle;
  } catch (e) {
    if (!(e instanceof social.PostizError)) throw e;
    log(`HQ: Bluesky was not connected (${e.message})`);
    return "Bluesky does not answer right now. Try again.";
  }
  log(`HQ: Bluesky ${account} connected`);
  deliver("shell", "ceo", `For your information: the founder connected the company's Bluesky account ${account} in HQ; approved Bluesky posts now go online there by themselves. Nobody sees the access itself.`);
  keepConfigHistory("Founder in HQ: Bluesky connected");
  return true;
}

/** Disconnects a connection: ends its sign-in at the provider and deletes its entries. True, or the reason. */
export async function disconnect(d: Record<string, unknown>): Promise<true | string> {
  const id = String(d.id ?? "");
  const what = DISCONNECT[id];
  if (!what) return "This connection is not disconnected here.";
  if (what.signIn && !(await oauth.disconnect(what.signIn))) return "The sign-in could not be deleted.";
  for (const k of what.keys) if (credentials.has(k) && !credentials.remove(k)) return `The entry ${credentials.entry(k)} could not be deleted.`;
  log(`HQ: ${id} disconnected`);
  deliver("shell", "ceo", `For your information: the founder disconnected ${id} in HQ. What needs it stops until it is connected again.`);
  keepConfigHistory(`Founder in HQ: ${id} disconnected`);
  return true;
}
