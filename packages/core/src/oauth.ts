import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { credentials } from "./credentials.js";
import { readJson, writeJson } from "./files.js";
import { instance } from "./instance.js";
import { paths } from "./paths.js";

/**
 * Sign-in with a provider (OAuth 2 with PKCE), one way for every account that offers it: the founder signs in at the
 * provider itself, the provider sends HQ a code, the shell trades it for tokens and keeps them in the installation's
 * secret store. Nobody types a password into tpng and no agent ever sees a token; the shell lends a fresh access token
 * to the part of itself that needs it (the mailbox over IMAP and SMTP, the posts to Facebook, Instagram and Threads). The
 * app at the provider is tpng's own (from config/instance.json, sign_in_apps), or the installation's own, made once by
 * the founder and stored like any key.
 *
 * Meta signs in its own way: no PKCE and no refresh token; the shell trades the short access for a lasting one right
 * away. With Facebook that is one access per Page the founder shared (with the Instagram account linked to it), which
 * does not run out; with Threads an access for sixty days that the shell renews in time.
 */

export interface Provider {
  name: string;
  auth: string;
  token: string;
  revoke: string | null;
  scopes: string[];
  params: Record<string, string>;
  /** Sends the founder back only to https addresses and localhost, so an HQ on plain http needs the relay page. */
  https?: boolean;
  /** A sign-in of Meta's kind (see above). */
  meta?: "facebook" | "threads";
}

/** The version of Meta's Graph API the shell speaks. */
export const GRAPH = "https://graph.facebook.com/v26.0";
export const THREADS_GRAPH = "https://graph.threads.net/v1.0";

export const PROVIDERS: Record<string, Provider> = {
  google: {
    name: "Google",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: "https://oauth2.googleapis.com/revoke",
    // the address of the account, and the mailbox over IMAP and SMTP
    scopes: ["openid", "email", "https://mail.google.com/"],
    params: { access_type: "offline", prompt: "consent" },
  },
  microsoft: {
    name: "Microsoft",
    // "common": work and school accounts as well as personal ones (Outlook.com, Hotmail)
    auth: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    revoke: null,
    // the address of the account, and the mailbox over IMAP and SMTP
    scopes: ["openid", "email", "offline_access", "https://outlook.office.com/IMAP.AccessAsUser.All", "https://outlook.office.com/SMTP.Send"],
    params: { prompt: "select_account" },
  },
  facebook: {
    name: "Facebook",
    auth: "https://www.facebook.com/v26.0/dialog/oauth",
    token: `${GRAPH}/oauth/access_token`,
    revoke: null,
    // the Pages the founder shares and the Instagram accounts linked to them: post there, read what came of it and answer comments
    scopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic",
      "instagram_content_publish", "pages_read_user_content", "pages_manage_engagement", "instagram_manage_comments", "instagram_manage_insights"],
    params: {},
    https: true,
    meta: "facebook",
  },
  threads: {
    name: "Threads",
    auth: "https://threads.net/oauth/authorize",
    token: "https://graph.threads.net/oauth/access_token",
    revoke: null,
    scopes: ["threads_basic", "threads_content_publish", "threads_read_replies", "threads_manage_replies", "threads_manage_insights"],
    params: {},
    https: true,
    meta: "threads",
  },
  // a sign-in of its own: the channel is often another account than the mailbox, and Google asks which channel
  youtube: {
    name: "YouTube",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: "https://oauth2.googleapis.com/revoke",
    // upload videos and read what came of them
    scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
    params: { access_type: "offline", prompt: "consent select_account" },
    https: true,
  },
};

/** Providers whose app needs no secret: an app of the installed kind proves itself with PKCE alone. */
const PUBLIC_APPS = ["microsoft"];

/** An app at the provider; one of the installed kind has no secret or one that is not secret. */
interface App { client_id: string; client_secret?: string }
interface Tokens { account: string | null; refresh_token: string; access_token: string; expires_at: number; scope: string; extra?: unknown }
/**
 * Who is signed in where, without any token: the mail code and HQ read it without asking the secret store. details is
 * what else the provider named that is no secret, such as the Facebook Pages shared; rights is what a sign-in at Meta asked for.
 */
type SignIns = Record<string, { account: string | null; ended: boolean; details?: unknown; rights?: string[] }>;

/** Where the shell notes the connected accounts; tests point it at a temporary folder. */
export const oauthFiles = { signIns: join(paths.state, "signins.json") };

const signIns = (): SignIns => readJson<SignIns>(oauthFiles.signIns, {});
function note(provider: string, value: SignIns[string] | null): void {
  const all = signIns();
  if (value) all[provider] = value;
  else delete all[provider];
  writeJson(oauthFiles.signIns, all);
}

const appEntry = (provider: string) => `${provider}-oauth-app`;
const tokenEntry = (provider: string) => `${provider}-oauth`;
const PENDING_MS = 10 * 60_000;
const MARGIN_MS = 60_000;
/** A Threads access is renewed when less than this is left of its sixty days. */
const THREADS_EARLY_MS = 10 * 86_400_000;

/** The calls to the provider; tests replace them. */
export const oauthNetwork = {
  async post(url: string, form: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
    const r = await fetch(url, { method: "POST", body: new URLSearchParams(form),
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(30_000) });
    let body: Record<string, unknown> = {};
    try {
      body = (await r.json()) as Record<string, unknown>;
    } catch {
      // an answer without JSON only has its status
    }
    return { status: r.status, body };
  },
  async get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    let body: Record<string, unknown> = {};
    try {
      body = (await r.json()) as Record<string, unknown>;
    } catch {
      // an answer without JSON only has its status
    }
    return { status: r.status, body };
  },
  now: (): number => Date.now(),
};

/** Sign-ins started in HQ and not yet back, by their state; only this process knows them. */
const pending = new Map<string, { provider: string; verifier: string; redirect: string; at: number }>();

const b64url = (b: Buffer): string => b.toString("base64url");

function parse<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** The founder's own app first, else the one tpng brings along. */
function appOf(provider: string): App | null {
  const own = parse<App>(credentials.get(appEntry(provider)));
  if (own) return own;
  const shipped = instance.values.sign_in_apps?.[provider];
  return shipped?.client_id ? { client_id: shipped.client_id, client_secret: shipped.client_secret } : null;
}
/** The app's fields for a call to the token endpoint: without a secret when it has none. */
const client = (app: App): Record<string, string> => (app.client_secret ? { client_id: app.client_id, client_secret: app.client_secret }
  : { client_id: app.client_id });
const tokensOf = (provider: string): Tokens | null => parse<Tokens>(credentials.get(tokenEntry(provider)));

/** The address in an ID token. The token came straight from the provider over TLS, so its signature is not checked. */
function emailOf(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown; preferred_username?: unknown };
    // Microsoft names the address in preferred_username unless the app asks for the email claim
    const address = typeof claims.email === "string" ? claims.email : typeof claims.preferred_username === "string" ? claims.preferred_username : "";
    return address.includes("@") ? address.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** A scope by its last part: "https://mail.google.com/" is "mail.google.com", Microsoft's resource scopes their name. */
const scopeName = (x: string): string => (x.replace(/\/+$/, "").split("/").pop() ?? "").toLowerCase();

function reason(body: Record<string, unknown>): string {
  // Meta answers {error: {message}}
  const e = body.error as { message?: unknown } | string | undefined;
  return String(body.error_description ?? (typeof e === "object" && e ? e.message : e) ?? "no answer");
}

/** The title of the channel a YouTube sign-in reaches. Throws with a sentence when there is none. */
async function channelOf(token: string): Promise<string> {
  const r = await oauthNetwork.get("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { Authorization: `Bearer ${token}` });
  if (r.status !== 200) throw new Error(`YouTube did not name the channel: ${reason(r.body)}`);
  const title = (r.body.items as { snippet?: { title?: unknown } }[] | undefined)?.[0]?.snippet?.title;
  if (typeof title !== "string") throw new Error("This Google account has no YouTube channel. Make one on YouTube or choose another account.");
  return title;
}

const query = (q: Record<string, string>): string => new URLSearchParams(q).toString();

interface Lasting { access_token: string; expires_at: number; account: string | null; extra: unknown; details: unknown }

/** A Page the founder shared at the Facebook sign-in, with its access and the Instagram account linked to it. */
export interface MetaPage { id: string; name: string; token: string; instagram: { id: string; username: string } | null }

/** Trades Meta's short access for a lasting one and names what it reaches. Throws with a sentence. */
async function lasting(kind: "facebook" | "threads", app: App, short: string): Promise<Lasting> {
  if (kind === "threads") {
    const long = await oauthNetwork.get("https://graph.threads.net/access_token?"
      + query({ grant_type: "th_exchange_token", client_secret: app.client_secret ?? "", access_token: short }));
    if (long.status !== 200 || typeof long.body.access_token !== "string") throw new Error(`Threads gave no lasting access: ${reason(long.body)}`);
    const token = long.body.access_token;
    const me = await oauthNetwork.get(`${THREADS_GRAPH}/me?${query({ fields: "id,username", access_token: token })}`);
    if (me.status !== 200 || typeof me.body.id !== "string") throw new Error(`Threads did not name the account: ${reason(me.body)}`);
    return { access_token: token, expires_at: oauthNetwork.now() + Number(long.body.expires_in ?? 5_184_000) * 1000,
      account: typeof me.body.username === "string" ? "@" + me.body.username : null, extra: { id: me.body.id }, details: null };
  }
  const long = await oauthNetwork.get(`${GRAPH}/oauth/access_token?`
    + query({ grant_type: "fb_exchange_token", client_id: app.client_id, client_secret: app.client_secret ?? "", fb_exchange_token: short }));
  if (long.status !== 200 || typeof long.body.access_token !== "string") throw new Error(`Facebook gave no lasting access: ${reason(long.body)}`);
  const pages = await oauthNetwork.get(`${GRAPH}/me/accounts?`
    + query({ fields: "id,name,access_token,instagram_business_account{id,username}", access_token: long.body.access_token }));
  if (pages.status !== 200 || !Array.isArray(pages.body.data)) throw new Error(`Facebook did not name the Pages: ${reason(pages.body)}`);
  const list: MetaPage[] = (pages.body.data as Record<string, unknown>[]).filter((x) => typeof x.id === "string" && typeof x.access_token === "string")
    .map((x) => {
      const ig = x.instagram_business_account as { id?: unknown; username?: unknown } | undefined;
      return { id: String(x.id), name: String(x.name ?? x.id), token: String(x.access_token),
        instagram: typeof ig?.id === "string" ? { id: ig.id, username: String(ig.username ?? "") } : null };
    });
  if (!list.length) throw new Error("No Facebook Page was shared with tpng. Sign in again and choose the company's Page.");
  // a Page's access made from a lasting one does not run out; Meta ends it only when the founder takes it back
  return { access_token: long.body.access_token, expires_at: Number.MAX_SAFE_INTEGER, account: list[0].name, extra: list,
    details: list.map((x) => ({ id: x.id, name: x.name, instagram: x.instagram?.username || null })) };
}

export const oauth = {
  provider: (id: string): Provider | null => PROVIDERS[id] ?? null,

  /** Whether there is an app to sign in with: tpng's own or one the founder stored (on a Mac without reading the value). */
  hasApp: (id: string): boolean => Boolean(instance.values.sign_in_apps?.[id]?.client_id) || credentials.has(appEntry(id)),

  /** Stores the app's client ID and secret (Microsoft's apps of the installed kind have none). True, or the reason in a sentence. */
  setApp(id: string, clientId: string, clientSecret: string): true | string {
    if (!PROVIDERS[id]) return "There is no such provider.";
    const fields = [clientId.trim(), clientSecret.trim()];
    if (!fields[0] || (!fields[1] && !PUBLIC_APPS.includes(id))) return "Both the client ID and the client secret are needed.";
    if (fields.some((f) => f.length > 500 || /\s/.test(f))) return "The client ID and secret are each one word without spaces.";
    const app: App = fields[1] ? { client_id: fields[0], client_secret: fields[1] } : { client_id: fields[0] };
    if (!credentials.store(appEntry(id), JSON.stringify(app))) {
      return `The secret store did not take it: ${credentials.storeError}`;
    }
    return true;
  },

  /** The connected account: its address (or name), whether the provider ended the sign-in, what else it named; null when nobody signed in. */
  account(id: string): { address: string | null; ended: boolean; details?: unknown } | null {
    const s = signIns()[id];
    return s ? { address: s.account, ended: s.ended, ...(s.details ? { details: s.details } : {}) } : null;
  },

  /** Whether the sign-in was made with a right; one from before tpng asked for it was not. */
  allows: (id: string, right: string): boolean => signIns()[id]?.rights?.includes(right) ?? false,

  /** Notes that the provider ended the access (it said so on a call); only a new sign-in helps. */
  end(id: string): void {
    const s = signIns()[id];
    if (s) note(id, { ...s, ended: true });
  },

  /**
   * The address to send the founder to; the provider sends them back to redirect. carry rides in the state, readable,
   * for a page on the way back that needs it (HQ's own address). Throws with a sentence.
   */
  start(id: string, redirect: string, carry?: string): string {
    const p = PROVIDERS[id];
    if (!p) throw new Error("There is no such provider.");
    const app = appOf(id);
    if (!app) throw new Error(`The ${p.name} app is not set up yet.`);
    const now = oauthNetwork.now();
    for (const [k, v] of pending) if (now - v.at > PENDING_MS) pending.delete(k);
    const state = (carry ? b64url(Buffer.from(carry)) + "." : "") + b64url(randomBytes(24));
    const verifier = b64url(randomBytes(48));
    pending.set(state, { provider: id, verifier, redirect, at: now });
    const pkce: Record<string, string> = p.meta ? {} : { code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" };
    const q = new URLSearchParams({ client_id: app.client_id, redirect_uri: redirect, response_type: "code",
      scope: p.scopes.join(p.meta ? "," : " "), state, ...pkce, ...p.params });
    return `${p.auth}?${q}`;
  },

  /** Takes the provider's code back, trades it for tokens and stores them. Throws with a sentence. */
  async finish(state: string, code: string): Promise<{ provider: string; account: string | null }> {
    const s = pending.get(state);
    pending.delete(state);
    if (!s || oauthNetwork.now() - s.at > PENDING_MS) throw new Error("This sign-in is not known or took too long. Start it again in HQ.");
    const p = PROVIDERS[s.provider];
    const app = appOf(s.provider);
    if (!app) throw new Error(`The ${p.name} app is not set up anymore.`);
    const form = { grant_type: "authorization_code", code, redirect_uri: s.redirect, ...client(app) };
    // Facebook takes the code by GET, Threads by POST, both without PKCE
    const r = p.meta === "facebook" ? await oauthNetwork.get(`${p.token}?${query(form)}`)
      : await oauthNetwork.post(p.token, p.meta ? form : { ...form, code_verifier: s.verifier });
    const b = r.body;
    if (r.status !== 200 || typeof b.access_token !== "string") throw new Error(`${p.name} did not give access: ${reason(b)}`);
    if (p.meta) {
      const l = await lasting(p.meta, app, b.access_token);
      const tokens: Tokens = { account: l.account, refresh_token: "", access_token: l.access_token, expires_at: l.expires_at,
        scope: p.scopes.join(","), extra: l.extra };
      if (!credentials.store(tokenEntry(s.provider), JSON.stringify(tokens))) throw new Error(`The secret store did not take it: ${credentials.storeError}`);
      note(s.provider, { account: l.account, ended: false, rights: p.scopes, ...(l.details ? { details: l.details } : {}) });
      return { provider: s.provider, account: l.account };
    }
    if (typeof b.refresh_token !== "string") throw new Error(`${p.name} gave no lasting access. Remove tpng's access in the account and sign in again.`);
    // Microsoft names a granted scope with or without its resource ("IMAP.AccessAsUser.All")
    const granted = String(b.scope ?? "").split(" ").map(scopeName);
    const missing = p.scopes.filter((x) => x.startsWith("https://") && !granted.includes(scopeName(x)));
    if (missing.length) throw new Error(`Not everything was allowed. Sign in again and tick every box.`);
    const tokens: Tokens = { account: s.provider === "youtube" ? await channelOf(b.access_token) : emailOf(b.id_token), refresh_token: b.refresh_token, access_token: b.access_token,
      expires_at: oauthNetwork.now() + Number(b.expires_in ?? 3600) * 1000, scope: String(b.scope ?? "") };
    if (!credentials.store(tokenEntry(s.provider), JSON.stringify(tokens))) throw new Error(`The secret store did not take it: ${credentials.storeError}`);
    note(s.provider, { account: tokens.account, ended: false });
    return { provider: s.provider, account: tokens.account };
  },

  /**
   * A valid access token and the account, renewed when it is about to run out; null when not connected or ended. extra
   * is what else the sign-in holds, such as the accesses of the Facebook Pages.
   */
  async access(id: string): Promise<{ account: string | null; token: string; extra?: unknown } | null> {
    const p = PROVIDERS[id];
    if (!p || oauth.account(id)?.ended !== false) return null;
    const t = tokensOf(id);
    if (!t) return null;
    const now = oauthNetwork.now();
    const have = { account: t.account, token: t.access_token, extra: t.extra };
    if (t.expires_at - (p.meta === "threads" ? THREADS_EARLY_MS : MARGIN_MS) > now) return have;
    const app = appOf(id);
    if (!app) return null;
    if (p.meta) {
      const r = await oauthNetwork.get("https://graph.threads.net/refresh_access_token?"
        + query({ grant_type: "th_refresh_token", access_token: t.access_token }));
      if (r.status === 200 && typeof r.body.access_token === "string") {
        const next: Tokens = { ...t, access_token: r.body.access_token, expires_at: now + Number(r.body.expires_in ?? 5_184_000) * 1000 };
        credentials.store(tokenEntry(id), JSON.stringify(next));
        return { ...have, token: next.access_token };
      }
      if (t.expires_at > now) return have; // renewed on a later call; this access still holds
      oauth.end(id);
      throw new Error(`${p.name} did not renew the access: ${reason(r.body)}`);
    }
    const r = await oauthNetwork.post(p.token, { grant_type: "refresh_token", refresh_token: t.refresh_token, ...client(app),
      // Microsoft wants the scopes again on renewal
      ...(id === "microsoft" ? { scope: p.scopes.join(" ") } : {}) });
    const b = r.body;
    if (r.status !== 200 || typeof b.access_token !== "string") {
      // the founder removed the access, changed the password or the app was deleted: only a new sign-in helps
      if (b.error === "invalid_grant") note(id, { account: t.account, ended: true });
      throw new Error(`${p.name} did not renew the access: ${reason(b)}`);
    }
    const next: Tokens = { ...t, access_token: b.access_token, expires_at: oauthNetwork.now() + Number(b.expires_in ?? 3600) * 1000,
      refresh_token: typeof b.refresh_token === "string" ? b.refresh_token : t.refresh_token };
    credentials.store(tokenEntry(id), JSON.stringify(next));
    return { account: next.account, token: next.access_token };
  },

  /** Ends the sign-in: asks the provider to forget the access, then deletes the tokens. True when they are gone. */
  async disconnect(id: string): Promise<boolean> {
    const p = PROVIDERS[id];
    if (!p) return false;
    const t = tokensOf(id);
    if (t && p.revoke) {
      try {
        await oauthNetwork.post(p.revoke, { token: t.refresh_token });
      } catch {
        // the tokens go anyway; the founder can also remove the access in the account
      }
    }
    const gone = credentials.remove(tokenEntry(id));
    if (gone) note(id, null);
    return gone;
  },
};
