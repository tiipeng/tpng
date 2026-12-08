import { credentials, instance, oauth, parseIso } from "@avs/core";
import { mailFiles, outreach, sender, signedInGmail, signedInMailbox } from "@avs/mail";
import type { OutsideEntry } from "@avs/shared";
import { kind } from "../agents/impact.js";
import { appStoreTitle, KEY as APP_STORE_KEY } from "../agents/company/app-store.js";
import { allSales } from "../agents/company/gumroad.js";
import { sales as stripeBook } from "../agents/company/stripe-sales.js";
import { outsidePath } from "../agents/units/outside.js";
import { config } from "../agents/ceo/settings.js";
import { ACTIONS, freedom, type Action, type Level } from "../agents/company/freedom.js";
import { socialView } from "../agents/company/social.js";
import { KEY as STRIPE_KEY } from "../agents/company/stripe-sales.js";
import { accesses, distributable } from "../agents/units/accesses.js";
import { settings as unitSettingsOf } from "../agents/units/settings.js";
import { social } from "../integrations.js";
import { CALLBACK, DISCONNECT, relayAddress } from "./connect.js";
import { jsonlTail } from "./text.js";
import { pictureOf } from "./views.js";

/**
 * Connections in HQ: every outside account the team works with, in one place, like the apps of a chat assistant. Per
 * connection whether it is connected, how the founder connects it (signing in at the provider, in Postiz, in ChatGPT, or
 * a key pasted into the secret store), who on the team may use it and how far the team may go there on its own (the freedom of its kind of
 * action). Built only from what the shell already uses: the Postiz channels, the CEO's passable connections, the
 * answer fields of the roles and the vault entries; never a key's value.
 */

export type Field = "posts" | "mails" | "website";
export const FIELDS: Field[] = ["posts", "mails", "website"];

export interface ConnectionPerson { id: string; name: string; image: string | null; on: boolean; fixed: boolean }

export interface Connection {
  id: string;
  group: "social" | "mail" | "apps" | "selling" | "website";
  name: string;
  line: string;
  account: string | null;
  state: "on" | "off" | "missing";
  note: string | null;
  connect: { kind: "postiz"; url: string | null } | { kind: "key"; name: string; entry: string; what: string } | { kind: "chatgpt" } | { kind: "appstore" } | { kind: "bluesky" } | { kind: "mailbox" }
    | { kind: "signin"; provider: string; name: string; app: boolean; callback: string; relay?: string | null } | null;
  /** Whether the founder can disconnect it here. */
  disconnect: boolean;
  channels?: { id: string; name: string; company: boolean; disabled: boolean }[];
  who: { kind: "field"; field: Field } | { kind: "access"; name: string } | { kind: "shell" };
  people: ConnectionPerson[];
  freedom: Action[];
  /** What the team last did through it, newest first. */
  recent: Done[];
}

/** One thing done through a connection: who (a person's name, "CEO", or null for the shell itself), when, and to whom. */
export interface Done { kind: "post" | "mail" | "live" | "sale"; who: string | null; time: string; detail: string | null }

const RECENT = 5;
const MAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;

/** "Milo (Social media)" → "Milo"; the shell is nobody on the team. */
const person = (who: string): string | null => (/^shell$/i.test(who) ? null : who.replace(/\s*\(.*\)$/, "").trim() || null);

const minutesApart = (a: string, b: string): number => {
  try {
    return Math.abs(parseIso(a).getTime() - parseIso(b).getTime()) / 60_000;
  } catch {
    return Infinity;
  }
};

/**
 * What the team last did through each connection, from the shell's own records: posts that went online, mails that
 * went out (through Gmail when the sent mail says so, else from the studio address), the website going live, and sales.
 */
export function recentByConnection(): Record<string, Done[]> {
  const out: Record<string, Done[]> = {};
  const add = (id: string, d: Done) => (out[id] ??= []).push(d);
  const sent = outreach.lines<{ time?: string; to?: string; gmail_id?: string }>(mailFiles.sent);
  for (const e of jsonlTail<OutsideEntry>(outsidePath(), 2000)) {
    const k = kind(e.text);
    const who = person(e.who);
    if (k === "post") {
      const platform = /^Post \d+ \(([^)]+)\)/.exec(e.text)?.[1];
      if (platform) add("social-" + platform.toLowerCase(), { kind: "post", who, time: e.time, detail: null });
    } else if (k === "live") {
      add("website", { kind: "live", who, time: e.time, detail: null });
    } else if (k === "mail") {
      const to = MAIL.exec(e.text)?.[0] ?? null;
      const line = to ? sent.find((z) => String(z.to ?? "").toLowerCase() === to.toLowerCase() && minutesApart(String(z.time ?? ""), e.time) <= 15) : null;
      add(line?.gmail_id ? (sender()?.gmail?.hosts ? "mail-other" : "mail-gmail") : "mail-studio", { kind: "mail", who, time: e.time, detail: to });
    }
  }
  const stripe = stripeBook();
  for (const [id, s] of Object.entries(allSales())) {
    add(id in stripe ? "selling-stripe" : id.startsWith("appstore-") ? "selling-app-store" : "selling-gumroad", { kind: "sale", who: null, time: s.time, detail: `${s.amount} ${s.currency}` });
  }
  for (const id of Object.keys(out)) out[id] = out[id].sort((a, b) => b.time.localeCompare(a.time)).slice(0, RECENT);
  return out;
}

const SOCIAL_LINES: Record<string, string> = {
  instagram: "Posts with an image, Reels", facebook: "Posts on the company page", threads: "Short posts",
  tiktok: "Videos", youtube: "Videos", bluesky: "Short posts",
};

const PLATFORM_NAMES: Record<string, string> = { tiktok: "TikTok", youtube: "YouTube", linkedin: "LinkedIn", x: "X" };
const cap = (s: string): string => PLATFORM_NAMES[s] ?? s.charAt(0).toUpperCase() + s.slice(1);
/** The platforms in the order a founder looks for them. */
const SOCIAL_ORDER = ["instagram", "facebook", "threads", "bluesky", "tiktok", "youtube"];

/** The platforms Meta posts to directly, and the sign-in each goes through. */
const META_SIGNIN: Record<string, "facebook" | "threads"> = { facebook: "facebook", instagram: "facebook", threads: "threads" };

const signInWay = (provider: string, name: string): Connection["connect"] => ({ kind: "signin", provider, name, app: oauth.hasApp(provider),
  callback: CALLBACK, ...(oauth.provider(provider)?.https ? { relay: relayAddress() } : {}) });

/** What the founder should know about a platform that goes through a sign-in with Meta. */
function metaNote(platform: string, provider: "facebook" | "threads"): string | null {
  const a = oauth.account(provider);
  const name = provider === "threads" ? "Threads" : "Facebook";
  if (a?.ended) return `${name} ended the sign-in: sign in again`;
  const deaf = social.metaCovers(platform) && !social.metaTalks(platform) ? `Sign in with ${name} again, so the team can read and answer comments` : null;
  if (provider === "threads") return deaf;
  const pages = Array.isArray(a?.details) ? a.details as { name: string; instagram: string | null }[] : [];
  if (platform === "instagram") {
    if (!a) return "Instagram goes through the Facebook Page it is linked to: sign in with Facebook";
    if (!pages[0]?.instagram) return "The shared Page has no Instagram professional account linked: link it in Instagram, then sign in with Facebook again";
  }
  if (platform === "facebook" && pages.length > 1) {
    return "Several Pages were shared; tpng posts to the first. To change that, sign in again and share only the company's Page";
  }
  return deaf;
}

/** The active roles with their answer fields and accesses, as people a connection can be given to. */
function team(): { id: string; name: string; image: string | null; fields: string[]; given: Set<string>; fixed: Set<string> }[] {
  const [, bs] = unitSettingsOf();
  const given = accesses();
  return Object.entries(bs).filter(([, v]) => v.active !== false && !v.retired).map(([id, v]) => ({
    id, name: v.person || v.title || id, image: pictureOf(v.person, v.picture), fields: v.fields ?? [],
    given: new Set(Object.keys(given[id] ?? {})),
    fixed: new Set([...Object.values(v.connections?.apps ?? {}), ...(v.connections?.mcp ?? [])]),
  }));
}

function byField(field: Field): ConnectionPerson[] {
  return team().map((p) => ({ id: p.id, name: p.name, image: p.image, on: p.fields.includes(field), fixed: false }));
}

function byAccess(name: string, value: string): ConnectionPerson[] {
  return team().map((p) => ({ id: p.id, name: p.name, image: p.image, on: p.given.has(name) || p.fixed.has(value), fixed: p.fixed.has(value) }));
}

const key = (name: string, what: string): Connection["connect"] => ({ kind: "key", name, entry: credentials.entry(name), what });

/** Every connection, grouped, with the people and the freedom that belong to it. */
export async function connectionsView(fresh = false): Promise<Record<string, unknown>> {
  const c = config();
  const out: Omit<Connection, "recent" | "disconnect">[] = [];

  // social media through Postiz: one line per platform tpng posts to, and the other channels connected there
  const s = await socialView(fresh) as { key: boolean; app: string | null; error: string | null;
    channels: { id: string; platform: string; supported: boolean; name: string; disabled: boolean; company: boolean }[] | null };
  const posters = byField("posts");
  const postizNote = !s.key ? "TikTok goes through Postiz, which is not set up yet: in the terminal, tpng setup postiz" : s.error;
  const platforms = [...social.PLATFORMS].sort((a, b) => (SOCIAL_ORDER.indexOf(a) + 1 || 99) - (SOCIAL_ORDER.indexOf(b) + 1 || 99));
  for (const platform of platforms) {
    if (platform === "bluesky") {
      const account = social.blueskyAccount();
      out.push({ id: "social-bluesky", group: "social", name: "Bluesky", line: SOCIAL_LINES.bluesky, account, state: account ? "on" : "missing",
        note: null, connect: { kind: "bluesky" }, who: { kind: "field", field: "posts" }, people: posters, freedom: ["post"] });
      continue;
    }
    const mine = (s.channels ?? []).filter((k) => k.platform === platform);
    const company = mine.find((k) => k.company && !k.disabled);
    // YouTube goes straight to the channel once signed in; a channel connected in Postiz stays until then
    const channel = platform === "youtube" ? social.youtubeAccount() : null;
    if (platform === "youtube" && (channel || !mine.length)) {
      out.push({ id: "social-youtube", group: "social", name: "YouTube", line: SOCIAL_LINES.youtube, account: channel, state: channel ? "on" : "missing",
        note: oauth.account("youtube")?.ended ? "YouTube ended the sign-in: sign in again" : null, connect: signInWay("youtube", "YouTube"),
        who: { kind: "field", field: "posts" }, people: posters, freedom: ["post"] });
      continue;
    }
    // Facebook, Instagram and Threads go straight to Meta once signed in; channels connected in Postiz stay until then
    const provider = META_SIGNIN[platform];
    const direct = provider ? social.metaAccount(platform) : null;
    if (provider && (direct || !mine.length)) {
      out.push({ id: "social-" + platform, group: "social", name: cap(platform), line: SOCIAL_LINES[platform] ?? "Posts", account: direct,
        state: direct ? "on" : "missing", note: metaNote(platform, provider), connect: signInWay(provider, provider === "threads" ? "Threads" : "Facebook"),
        who: { kind: "field", field: "posts" }, people: posters, freedom: ["post"] });
      continue;
    }
    out.push({
      id: "social-" + platform, group: "social", name: cap(platform), line: SOCIAL_LINES[platform] ?? "Posts",
      account: company?.name ?? null, state: company ? "on" : mine.length ? "off" : "missing",
      note: mine.length && !company ? "Connected in Postiz, but not yet the company's account" : null,
      connect: { kind: "postiz", url: s.app }, channels: mine.map((k) => ({ id: k.id, name: k.name, company: k.company, disabled: k.disabled })),
      who: { kind: "field", field: "posts" }, people: posters, freedom: ["post"],
    });
  }
  for (const k of (s.channels ?? []).filter((x) => !x.supported)) {
    out.push({ id: "social-" + k.id, group: "social", name: cap(k.platform), line: "Connected in Postiz", account: k.name, state: "off",
      note: "tpng does not post there yet", connect: null, who: { kind: "field", field: "posts" }, people: posters, freedom: ["post"] });
  }

  // mail: the studio address sends and receives through Resend, a company Gmail mailbox if set up
  const studio = sender();
  out.push({
    id: "mail-studio", group: "mail", name: "Studio address", line: "Mails to customers and first contacts",
    account: studio?.reply_to ?? null, state: credentials.has("resend") ? "on" : "missing",
    note: studio ? null : "No sender set up yet: in the terminal, tpng setup mail",
    connect: key("resend", "Resend API key"), who: { kind: "field", field: "mails" }, people: byField("mails"), freedom: ["mail", "contact"],
  });
  const possible = distributable(c);
  // Gmail: signed in with Google, or (installations from before) the address in sender.json with an app password
  const google = oauth.account("google");
  const signedIn = signedInGmail();
  const elsewhere = !signedInMailbox() && studio?.gmail?.hosts ? studio.gmail.address : null;
  const gmail = signedIn ?? (elsewhere ? null : studio?.gmail?.address ?? null);
  out.push({ id: "mail-gmail", group: "mail", name: "Gmail", line: "The company's Gmail mailbox", account: gmail,
    state: signedIn || (gmail && credentials.has("gmail")) ? "on" : "missing",
    note: google?.ended ? "Google ended the sign-in: sign in again" : null,
    connect: signInWay("google", "Google"),
    who: { kind: "field", field: "mails" }, people: byField("mails"), freedom: ["mail", "contact"] });
  // Outlook, Hotmail and Microsoft 365: the same mailbox way, signed in with Microsoft
  const microsoft = oauth.account("microsoft");
  out.push({ id: "mail-microsoft", group: "mail", name: "Outlook", line: "The company's Outlook or Microsoft 365 mailbox",
    account: microsoft?.address ?? null, state: microsoft && !microsoft.ended ? "on" : "missing",
    note: microsoft?.ended ? "Microsoft ended the sign-in: sign in again" : null,
    connect: signInWay("microsoft", "Microsoft"),
    who: { kind: "field", field: "mails" }, people: byField("mails"), freedom: ["mail", "contact"] });
  // any other provider: the mailbox's address, password and servers
  out.push({ id: "mail-other", group: "mail", name: "Another mailbox", line: "IONOS, Strato, GMX, WEB.DE and every mailbox with IMAP", account: elsewhere,
    state: elsewhere && credentials.has("gmail") ? "on" : "missing", note: null, connect: { kind: "mailbox" },
    who: { kind: "field", field: "mails" }, people: byField("mails"), freedom: ["mail", "contact"] });
  // the company mailbox reads what a connected mailbox receives: without one there is nothing to read, so it is not "connected"
  const mailOn = out.some((x) => x.group === "mail" && x.state === "on");
  for (const [name, [kind, value]] of Object.entries(possible).filter(([, [k]]) => k === "mailbox" || k === "google_admin")) {
    const empty = kind === "mailbox" && !mailOn;
    out.push({ id: "access-" + name, group: "mail", name, line: kind === "mailbox" ? "Reads the mail to the studio address along"
      : "Users, licenses and storage of Google Workspace, read only", account: null, state: empty ? "missing" : "on",
    note: empty ? "Works once a mailbox above is connected" : null, connect: null,
    who: { kind: "access", name }, people: byAccess(name, value), freedom: [] });
  }

  // apps of the CEO's AI (ChatGPT apps in Codex), tools (MCP) and the browser with sign-ins the CEO may pass on
  for (const [name, [kind, value]] of Object.entries(possible).filter(([, [k]]) => k === "apps" || k === "mcp" || k === "browser")) {
    const paid = Object.values(c.paid_apps ?? {}).includes(value);
    const blocked = (c.connections?.blocked ?? []).includes(value);
    out.push({ id: "access-" + name, group: "apps", name, line: kind === "apps" ? "App in ChatGPT" : kind === "mcp" ? "Tool" : "Browser with sign-ins",
      account: null, state: blocked ? "off" : "on", note: blocked ? "Off while the budget holds paid means back" : paid ? "Costs money from the budget" : null,
      connect: kind === "apps" ? { kind: "chatgpt" } : null, who: { kind: "access", name }, people: byAccess(name, value),
      freedom: paid ? ["spend"] : [] });
  }

  // selling: the shell reads sales itself, nobody on the team holds the keys
  const stripeOther = instance.values.stripe_sales_key;
  out.push({ id: "selling-stripe", group: "selling", name: "Stripe", line: "The shell reads paid checkouts and books them",
    account: null, state: credentials.has(STRIPE_KEY) || (stripeOther ? credentials.exists(stripeOther.service) : false) ? "on" : "missing",
    note: null, connect: key(STRIPE_KEY, "Restricted Stripe key that may only read Checkout Sessions"), who: { kind: "shell" }, people: [], freedom: [] });
  out.push({ id: "selling-gumroad", group: "selling", name: "Gumroad", line: "Sells to buyers in every country, handles VAT",
    account: null, state: credentials.has("gumroad") ? "on" : "missing", note: null,
    connect: key("gumroad", "Gumroad access token of the company's seller account"), who: { kind: "shell" }, people: [], freedom: [] });

  out.push({ id: "selling-app-store", group: "selling", name: "App Store Connect", line: "The shell reads the app's sales every day",
    account: appStoreTitle(), state: credentials.has(APP_STORE_KEY) ? "on" : "missing", note: null, connect: { kind: "appstore" },
    who: { kind: "shell" }, people: [], freedom: [] });

  // the website through Cloudflare Pages
  out.push({ id: "website", group: "website", name: "Website", line: "Pages and changes people can see", account: instance.values.domain || null,
    state: credentials.has("cloudflare-pages") ? "on" : "missing", note: null, connect: key("cloudflare-pages", "Cloudflare token (edit Pages only)"),
    who: { kind: "field", field: "website" }, people: byField("website"), freedom: ["publish"] });

  const level: Record<string, Level> = Object.fromEntries(ACTIONS.map((a) => [a, freedom(a, c)]));
  const recent = recentByConnection();
  const connections = out.map((x) => ({ ...x, recent: recent[x.id] ?? [], disconnect: x.id in DISCONNECT && x.state === "on"
    && x.connect?.kind !== "postiz" }));
  return { connections, freedom: level, notes: { social: postizNote }, jobs: c.jobs ?? null };
}
