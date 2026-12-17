import { useCallback, useEffect, useState } from "react";
import { connectionsOf, send, signInAt } from "../api.js";
import { t } from "../i18n.js";
import { Avatar, Empty, Icon, ICONS, Section, Segmented, Toggle } from "../parts.js";
import { useUi } from "../state.js";
import { dayMonth } from "../text.js";
import type { Connection, ConnectionsView, Done } from "../types.js";
import { Vault } from "./Browser.js";
import { TeamTools } from "./Tools.js";
import { useLogos } from "../logos.js";

// Connections: every outside account the team works with, like the apps of a chat assistant. On top the connected
// ones, each with what was last done through it and who works with it; below the ones still to connect, by kind.
// Opened: what was done, who may use it, how far the team may go there on its own, and how it is connected.

const GROUPS: [Connection["group"], string][] = [["social", "Social media"], ["mail", "Mail"], ["apps", "Apps and tools"],
  ["selling", "Selling"], ["website", "Website"]];

const COLORS: Record<string, string> = {
  instagram: "#D62976", facebook: "#1877F2", threads: "#1D1D1F", tiktok: "#1D1D1F", youtube: "#E62117", gmail: "#D93025",
  stripe: "#635BFF", gumroad: "#1D1D1F", website: "#1D1D1F",
};

const ACTION_NAME: Record<string, string> = {
  mail: "Sending mails", contact: "Writing to new people", post: "Posting", publish: "Putting pages live", spend: "Spending money",
};

const FIELD_HINT: Record<string, string> = {
  posts: "Who may post. The same people post on every company account.",
  mails: "Who may send mails from the studio address.",
  website: "Who may change the website.",
};

/** A brand colour light enough to vanish on a white tile is drawn in ink instead. */
const visible = (hex: string): string => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? "var(--ink)" : hex;
};

function Mark({ c, small }: { c: Connection; small?: boolean }) {
  const logo = useLogos()[c.name.toLowerCase()];
  // the company's own means have no brand: a plain line icon
  const own = c.id === "website" ? ICONS.globe : c.id === "mail-studio" || c.line.startsWith("Reads the mail") ? ICONS.mail
    : c.line === "Browser with sign-ins" ? ICONS.browser : null;
  if (own) return <span className={"cn-mark logo" + (small ? " small" : "")} aria-hidden="true"><Icon d={own} className="ic own" /></span>;
  if (logo) {
    return (
      <span className={"cn-mark logo" + (small ? " small" : "")} aria-hidden="true">
        <svg viewBox="0 0 24 24" style={{ fill: visible(logo[0]) }}><path d={logo[1]} /></svg>
      </span>
    );
  }
  const color = COLORS[c.name.toLowerCase()];
  const letters = c.name.replace(/[^\p{L}\p{N} ]/gu, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w.charAt(0)).join("").toUpperCase();
  return <span className={"cn-mark" + (small ? " small" : "") + (color ? "" : " plain")} style={color ? { background: color } : undefined} aria-hidden="true">{letters || "·"}</span>;
}

function State({ c }: { c: Connection }) {
  // a passable app or tool is ready to hand out; whether its sign-in still holds, only the founder's own AI knows
  if (c.state === "on") return <span className="cn-state on"><i />{t(c.who.kind === "access" ? "Available" : "Connected")}</span>;
  if (c.state === "off") return <span className="cn-state off"><i />{t("Not in use")}</span>;
  return <span className="cn-state">{t("Not connected")}</span>;
}

/** "today hh:mm", "yesterday hh:mm" or "dd.mm." from a local ISO time, against HQ's now. */
function when(iso: string, now: string): string {
  const time = iso.slice(11, 16);
  if (iso.slice(0, 10) === now.slice(0, 10)) return t("today {time}", { time });
  const yesterday = new Date(Date.parse(now.slice(0, 10) + "T12:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  if (iso.slice(0, 10) === yesterday) return t("yesterday {time}", { time });
  return dayMonth(iso);
}

/** What was done, in a few words. */
function doneText(d: Done): string {
  if (d.kind === "post") return t("Posted");
  if (d.kind === "live") return t("Put the website live");
  if (d.kind === "sale") return d.detail ? t("Sale of {amount}", { amount: d.detail }) : t("A sale");
  return d.detail ? t("Mail to {to}", { to: d.detail }) : t("Sent a mail");
}

const byWhom = (d: Done): string => d.who ?? "tpng";

function Faces({ c }: { c: Connection }) {
  const on = c.people.filter((p) => p.on);
  if (c.who.kind === "shell") return <span className="lbl">{t("The shell itself")}</span>;
  if (!on.length) return <span className="lbl">{t("Nobody uses it yet")}</span>;
  return (
    <span className="cn-faces" title={on.map((p) => p.name).join(", ")}>
      <span className="cn-stack">{on.slice(0, 3).map((p) => <Avatar key={p.id} p={p} small />)}</span>
      <span className="lbl">{on.length === 1 ? on[0].name : t("{n} people", { n: on.length })}</span>
    </span>
  );
}

/** A connected account: what was last done through it and who works with it. */
function ConnectedRow({ c, now, open }: { c: Connection; now: string; open: () => void }) {
  const last = c.recent[0];
  return (
    <button className="cn-row" onClick={open} aria-label={t("Open {name}", { name: t(c.name) })}>
      <span className="cn-head"><Mark c={c} /><span className="cn-title"><b>{t(c.name)}</b><span className="lbl">{c.account ?? t(c.line)}</span></span></span>
      <span className="cn-last">
        {last ? <><b>{doneText(last)}</b><span className="lbl">{byWhom(last) + " · " + when(last.time, now)}</span></>
          : <><b className="quiet">{t(c.who.kind === "access" ? "Ready to hand out" : "Nothing done through it yet")}</b>
            {c.note && <span className="lbl">{t(c.note)}</span>}</>}
      </span>
      <span className="cn-who"><Faces c={c} /></span>
      <Icon d={ICONS.chevron} className="ic cn-chev" />
    </button>
  );
}

/** An account not connected yet, in the catalog; or an app the CEO may hand out, with how many work with it. */
function AddTile({ c, open }: { c: Connection; open: () => void }) {
  const app = c.group === "apps" && c.state === "on";
  const users = c.people.filter((p) => p.on).length;
  return (
    <button className="cn-add" onClick={open} aria-label={t(app ? "Open {name}" : "Connect {name}", { name: t(c.name) })}>
      <Mark c={c} small />
      <span className="cn-title"><b>{t(c.name)}</b><span className="lbl">{t(c.note ?? c.line)}</span></span>
      {app ? <span className="lbl cn-count">{users ? t("{n} of {m}", { n: users, m: c.people.length }) : t("Nobody yet")}</span>
        : <span className="cn-pill">{t(c.state === "off" ? "Choose" : "Connect")}</span>}
    </button>
  );
}

/** A key pasted once: it goes straight into tpng's vault under the entry the shell reads. */
function KeyForm({ entry, what, done }: { entry: string; what: string; done: () => Promise<void> }) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(false);
  const save = async () => {
    if (await send("/key", { service: entry, value })) {
      setValue("");
      setSaved(true);
      await done();
    }
  };
  return (
    <form className="sheet keyform cn-key" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>{t(what)}
        <input type="password" value={value} autoComplete="new-password" spellCheck={false} onChange={(e) => setValue(e.target.value)} />
      </label>
      <div className="row">
        <button type="submit" className="pillbtn pri" disabled={!value.trim()}>{t("Connect")}</button>
        {saved && <span className="lbl">{t("Stored. Nobody sees it again.")}</span>}
      </div>
      <p className="lbl">{t("It goes straight into tpng's vault as {entry}, encrypted; neither HQ nor the team ever shows or sends it.", { entry })}</p>
    </form>
  );
}

type SignInWay = Extract<NonNullable<Connection["connect"]>, { kind: "signin" }>;

/** The installation's own app at the provider, made once: where to make it, the address to register, the two values. */
function AppForm({ k, done }: { k: SignInWay; done: () => Promise<void> }) {
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  // Meta and YouTube return only to https (or localhost): an HQ on plain http registers the relay page instead of its own address
  const relayed = k.relay !== undefined;
  const youtube = k.provider === "youtube";
  const meta = relayed && !youtube;
  const plain = location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const callback = relayed && plain ? k.relay ?? "" : location.origin + k.callback;
  const microsoft = k.provider === "microsoft";
  const save = async () => {
    if (await send("/connect/app", { provider: k.provider, client_id: id, client_secret: secret })) {
      setId("");
      setSecret("");
      await done();
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(callback);
      setCopied(true);
    } catch {
      // the address stays visible to copy by hand
    }
  };
  const copyable = (
    <span className="cn-uri"><code>{callback}</code><button type="button" className="pillbtn" onClick={() => void copy()}>{copied ? t("Copied") : t("Copy")}</button></span>
  );
  return (
    <form className="sheet keyform cn-key cn-app" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p>{t("Sign-in with {name} goes through an app of your own at {name}, made once. tpng never sees your password.", { name: k.name })}</p>
      {relayed && !callback ? (
        <p className="lbl">{t("The provider sends you back only to an https address, and HQ runs on http here. It needs an https page for the way back first (sign_in_relay in config/instance.json).")}</p>
      ) : k.provider === "threads" ? (
        <ol className="cn-ol">
          <li>{t("On developers.facebook.com, add the use case Access the Threads API to your app, with threads_basic, threads_content_publish, threads_read_replies, threads_manage_replies and threads_manage_insights.")}</li>
          <li>{t("In its settings, add this address as the redirect callback URL:")}{copyable}</li>
          <li>{t("Add the company's Threads account as a Threads tester and accept the invitation in Threads (Settings, Account, Website permissions).")}</li>
          <li>{t("Paste the Threads app ID and the Threads app secret here.")}</li>
        </ol>
      ) : meta ? (
        <ol className="cn-ol">
          <li>{t("On developers.facebook.com, make an app of the type Business with the use cases for managing a Page and for Instagram content.")}</li>
          <li>{t("In both use cases, add the permissions for comments and numbers: pages_read_user_content, pages_manage_engagement, instagram_manage_comments and instagram_manage_insights.")}</li>
          <li>{t("Under Facebook Login for Business, Settings, add this address as a valid OAuth redirect URI:")}{copyable}</li>
          <li>{t("Link the company's Instagram professional account to its Facebook Page. While the app is in development, you sign in yourself, with a role in the app; that is all tpng needs.")}</li>
          <li>{t("Paste the app ID and the app secret (App settings, Basic) here.")}</li>
        </ol>
      ) : microsoft ? (
        <ol className="cn-ol">
          <li>{t("In the Microsoft Entra admin center, register an app for accounts in any organization and personal Microsoft accounts.")}</li>
          <li>{t("Add the platform Mobile and desktop applications with this redirect URI:")}{copyable}</li>
          <li>{t("Under API permissions add IMAP.AccessAsUser.All, SMTP.Send and offline_access.")}</li>
          <li>{t("Paste the application (client) ID here; it needs no secret.")}</li>
        </ol>
      ) : (
        <ol className="cn-ol">
          <li>{youtube ? t("In the Google Cloud console, make a project, switch on the YouTube Data API v3 and make an OAuth client of the type Web application.")
            : t("In the Google Cloud console, make a project, switch on the Gmail API and make an OAuth client of the type Web application.")}</li>
          <li>{t("Add this address as an authorized redirect URI:")}{copyable}</li>
          <li>{youtube ? t("On the consent screen publish the app, so the sign-in does not end after a week. At the sign-in Google then warns that it has not checked the app; it is your own.")
            : t("On the consent screen choose Internal for a Google Workspace account; otherwise publish the app, so the sign-in does not end after a week.")}</li>
          <li>{t("Paste the client ID and the client secret here.")}</li>
        </ol>
      )}
      <label>{meta ? t("App ID") : t("Client ID")}
        <input value={id} spellCheck={false} autoComplete="off" onChange={(e) => setId(e.target.value)} />
      </label>
      {!microsoft && (
        <label>{meta ? t("App secret") : t("Client secret")}
          <input type="password" value={secret} autoComplete="new-password" spellCheck={false} onChange={(e) => setSecret(e.target.value)} />
        </label>
      )}
      <div className="row">
        <button type="submit" className="pillbtn pri" disabled={!id.trim() || (!microsoft && !secret.trim())}>{t("Save")}</button>
      </div>
    </form>
  );
}

function SignIn({ c, k, reload }: { c: Connection; k: SignInWay; reload: () => Promise<void> }) {
  const [changing, setChanging] = useState(false);
  const go = async () => {
    const url = await signInAt(k.provider);
    if (url) location.href = url;
  };
  const connected = c.state === "on";
  return (
    <Section title={connected ? "Connection" : "Connect"} label={t("sign in with {name}", { name: k.name })}>
      <div className="list">
        {(!k.app || changing) ? <AppForm k={k} done={async () => { setChanging(false); await reload(); }} /> : (
          <div className="cn-steps">
            <p>{connected && c.account ? t("Signed in as {account}. The team sends and reads with this access; nobody sees it.", { account: c.account })
              : t("You sign in at {name} itself. tpng never sees your password; you can end the access here any time.", { name: k.name })}</p>
            <div className="row">
              <button type="button" className={"pillbtn" + (connected ? "" : " pri")} onClick={() => void go()}>
                {connected ? t("Sign in again") : t("Sign in with {name}", { name: k.name })}
              </button>
              <button type="button" className="pillbtn" onClick={() => setChanging(true)}>{t("Change the {name} app", { name: k.name })}</button>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

/** Disconnecting, with one question first: what needs it stops until it is connected again. */
function Disconnect({ c, close, reload }: { c: Connection; close: () => void; reload: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (!c.disconnect) return null;
  const really = async () => {
    if (await send("/disconnect", { id: c.id })) {
      await reload();
      close();
    }
  };
  return (
    <div className="cn-off">
      {asking ? (
        <>
          <p className="lbl">{t("Disconnect {name}? The access is deleted here; the team cannot use it until you connect it again.", { name: c.name })}</p>
          <div className="row">
            <button type="button" className="pillbtn danger" onClick={() => void really()}>{t("Disconnect")}</button>
            <button type="button" className="pillbtn" onClick={() => setAsking(false)}>{t("Cancel")}</button>
          </div>
        </>
      ) : <button type="button" className="pillbtn danger" onClick={() => setAsking(true)}>{t("Disconnect")}</button>}
    </div>
  );
}

/** App Store Connect: a key that reads sales and nothing else, instead of the founder's Apple account. */
function AppStore({ c, reload }: { c: Connection; reload: () => Promise<void> }) {
  const [f, setF] = useState({ issuer: "", key_id: "", vendor: "", app: "", p8: "" });
  const [busy, setBusy] = useState(false);
  const field = (k: "issuer" | "key_id" | "vendor" | "app", label: string, digits = false) => (
    <label>{t(label)}<input value={f[k]} inputMode={digits ? "numeric" : undefined} autoCapitalize="off" autoComplete="off" spellCheck={false} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  const save = async () => {
    setBusy(true);
    if (await send("/connect/appstore", f)) {
      setF({ issuer: "", key_id: "", vendor: "", app: "", p8: "" });
      await reload();
    }
    setBusy(false);
  };
  return (
    <Section title={c.state === "missing" ? "Connect" : "Renew"} label={t("a key, once")}>
      <div className="list">
        <form className="sheet keyform cn-key cn-app" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <p>{t("This key only reads sales numbers. Your Apple account, contracts and bank details stay with you.")}</p>
          <ol className="cn-ol">
            <li><a href="https://appstoreconnect.apple.com/access/integrations/api" target="_blank" rel="noopener noreferrer">{t("Open Users and Access, Integrations in App Store Connect")}</a></li>
            <li>{t("Under Team Keys, make a key with the access Sales and Reports. Download the file; Apple offers it only once.")}</li>
            <li>{t("The vendor number stands under Payments and Financial Reports, the app's Apple ID under App Information.")}</li>
          </ol>
          <label>{t("Key file (AuthKey_….p8)")}
            <input type="file" onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file || file.size > 5000) return setF({ ...f, p8: "" });
              const p8 = await file.text();
              setF((x) => ({ ...x, p8, key_id: /AuthKey_([A-Z0-9]+)/.exec(file.name)?.[1] ?? x.key_id }));
            }} />
          </label>
          {field("key_id", "Key ID")}
          {field("issuer", "Issuer ID")}
          {field("vendor", "Vendor number", true)}
          {field("app", "Apple ID of the app", true)}
          <div className="row"><button type="submit" className="pillbtn pri" disabled={busy || Object.values(f).some((x) => !x.trim())}>{t(busy ? "Asking Apple …" : "Connect")}</button></div>
        </form>
      </div>
    </Section>
  );
}

/** The company's Gmail with an app password: works in every HQ, also where Google's own sign-in cannot come back. */
function Mailbox({ c, k, reload }: { c: Connection; k: SignInWay; reload: () => Promise<void> }) {
  const [address, setAddress] = useState(c.account ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  if (google) return <SignIn c={c} k={k} reload={reload} />;
  const save = async () => {
    setBusy(true);
    if (await send("/connect/mailbox", { address, password })) {
      setPassword("");
      await reload();
    }
    setBusy(false);
  };
  return (
    <Section title={c.state === "missing" ? "Connect" : "Renew"} label={t("an app password, once")}>
      <div className="list">
        <form className="sheet keyform cn-key cn-app" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <p>{t("The team reads new mail in this mailbox and answers from it. Nobody sees the password.")}</p>
          <ol className="cn-ol">
            <li><a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">{t("Open Google's app passwords")}</a>{" "}{t("and sign in with the company's mailbox.")}</li>
            <li>{t("Make one with the name tpng and copy the 16 letters. Google offers this only with 2-Step Verification on.")}</li>
          </ol>
          <label>{t("Mail address")}<input type="email" value={address} autoCapitalize="off" autoComplete="off" spellCheck={false} onChange={(e) => setAddress(e.target.value)} /></label>
          <label>{t("App password")}<input type="password" value={password} autoComplete="new-password" spellCheck={false} onChange={(e) => setPassword(e.target.value)} /></label>
          <div className="row">
            <button type="submit" className="pillbtn pri" disabled={busy || !address.trim() || !password.trim()}>{t(busy ? "Asking Google …" : "Connect")}</button>
            <button type="button" className="pillbtn" onClick={() => setGoogle(true)}>{t("Use your own Google app")}</button>
          </div>
        </form>
      </div>
    </Section>
  );
}

/** Incoming and outgoing server of common providers; every other one the founder types. */
const PROVIDERS: Record<string, [string, string]> = {
  IONOS: ["imap.ionos.de", "smtp.ionos.de"], Strato: ["imap.strato.de", "smtp.strato.de"], GMX: ["imap.gmx.net", "mail.gmx.net"],
  "WEB.DE": ["imap.web.de", "smtp.web.de"], "T-Online": ["secureimap.t-online.de", "securesmtp.t-online.de"],
  iCloud: ["imap.mail.me.com", "smtp.mail.me.com"], Hostinger: ["imap.hostinger.com", "smtp.hostinger.com"],
};

/** A mailbox at any other provider: address, password and its servers. */
function OtherMailbox({ c, reload }: { c: Connection; reload: () => Promise<void> }) {
  const [provider, setProvider] = useState("IONOS");
  const [own, setOwn] = useState<[string, string]>(["", ""]);
  const [address, setAddress] = useState(c.account ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [imap, smtp] = PROVIDERS[provider] ?? own;
  const save = async () => {
    setBusy(true);
    if (await send("/connect/mailbox", { address, password, imap, smtp })) {
      setPassword("");
      await reload();
    }
    setBusy(false);
  };
  return (
    <Section title={c.state === "missing" ? "Connect" : "Renew"} label={t("address and password, once")}>
      <div className="list">
        <form className="sheet keyform cn-key cn-app" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <p>{t("The team reads new mail in this mailbox and answers from it. Nobody sees the password.")}</p>
          <label>{t("Provider")}<select value={provider} onChange={(e) => setProvider(e.target.value)}>
            {Object.keys(PROVIDERS).map((p) => <option key={p}>{p}</option>)}<option value="">{t("Another provider")}</option></select></label>
          {!PROVIDERS[provider] && <>
            <label>{t("Server for incoming mail (IMAP)")}<input value={own[0]} placeholder="imap.example.com" autoCapitalize="off" spellCheck={false} onChange={(e) => setOwn([e.target.value, own[1]])} /></label>
            <label>{t("Server for outgoing mail (SMTP)")}<input value={own[1]} placeholder="smtp.example.com" autoCapitalize="off" spellCheck={false} onChange={(e) => setOwn([own[0], e.target.value])} /></label>
          </>}
          <label>{t("Mail address")}<input type="email" value={address} autoCapitalize="off" autoComplete="off" spellCheck={false} onChange={(e) => setAddress(e.target.value)} /></label>
          <label>{t("Password of the mailbox")}<input type="password" value={password} autoComplete="new-password" spellCheck={false} onChange={(e) => setPassword(e.target.value)} /></label>
          <p className="lbl">{t("GMX and WEB.DE need IMAP switched on in their settings; T-Online and iCloud need a password for mail programs.")}</p>
          <div className="row"><button type="submit" className="pillbtn pri" disabled={busy || !address.trim() || !password || !imap.trim() || !smtp.trim()}>{t(busy ? "Asking the provider …" : "Connect")}</button></div>
        </form>
      </div>
    </Section>
  );
}

/** The company's Bluesky account: its name and an app password made for tpng alone. */
function Bluesky({ c, reload }: { c: Connection; reload: () => Promise<void> }) {
  const [handle, setHandle] = useState(c.account ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    if (await send("/connect/bluesky", { handle, password })) {
      setPassword("");
      await reload();
    }
    setBusy(false);
  };
  return (
    <Section title={c.state === "missing" ? "Connect" : "Renew"} label={t("an app password, once")}>
      <div className="list">
        <form className="sheet keyform cn-key cn-app" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <p>{t("Approved posts go online on this account. Use the company's account, not your private one. Nobody sees the password.")}</p>
          <ol className="cn-ol">
            <li><a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener noreferrer">{t("Open Bluesky's app passwords")}</a>{" "}{t("and sign in with the company's account.")}</li>
            <li>{t("Make one with the name tpng and copy it. Access to direct messages stays off.")}</li>
          </ol>
          <label>{t("Bluesky name")}<input value={handle} placeholder="name.bsky.social" autoCapitalize="off" autoComplete="off" spellCheck={false} onChange={(e) => setHandle(e.target.value)} /></label>
          <label>{t("App password")}<input type="password" value={password} autoComplete="new-password" spellCheck={false} onChange={(e) => setPassword(e.target.value)} /></label>
          <div className="row"><button type="submit" className="pillbtn pri" disabled={busy || !handle.trim() || !password.trim()}>{t(busy ? "Asking Bluesky …" : "Connect")}</button></div>
        </form>
      </div>
    </Section>
  );
}

function HowToConnect({ c, reload }: { c: Connection; reload: () => Promise<void> }) {
  const k = c.connect;
  if (!k) return null;
  if (k.kind === "signin" && c.id === "mail-gmail" && !k.app) return <Mailbox c={c} k={k} reload={reload} />;
  if (k.kind === "signin") return <SignIn c={c} k={k} reload={reload} />;
  if (k.kind === "mailbox") return <OtherMailbox c={c} reload={reload} />;
  if (k.kind === "bluesky") return <Bluesky c={c} reload={reload} />;
  if (k.kind === "appstore") return <AppStore c={c} reload={reload} />;
  if (k.kind === "postiz") {
    return (
      <Section title="Connect" label={t("through Postiz")}>
        <div className="list">
          {(c.channels ?? []).map((ch) => (
            <div className="kv" key={ch.id}>
              <span>{ch.name}{ch.disabled && <span className="lbl" style={{ display: "block" }}>{t("disabled in Postiz, reconnect it there")}</span>}</span>
              <Toggle on={ch.company} label={t("{name} is the company's account", { name: ch.name })}
                onClick={async () => { if (await send("/setting", { what: "postiz_channel", id: ch.id, value: !ch.company })) await reload(); }} />
            </div>
          ))}
          <div className="cn-steps">
            <p>{t("You sign in at {name} itself, in Postiz. tpng never sees your password.", { name: c.name })}</p>
            <p className="lbl">{t("Then switch on the account the company posts with. Other accounts connected in Postiz are never used.")}</p>
            {k.url ? <a className="pillbtn pri" href={k.url} target="_blank" rel="noopener noreferrer">{t("Connect in Postiz")}</a>
              : <span className="lbl">{t("in the terminal: tpng setup postiz")}</span>}
          </div>
        </div>
      </Section>
    );
  }
  if (k.kind === "chatgpt") {
    return (
      <Section title="Connect">
        <div className="list"><div className="cn-steps">
          <p>{t("Connected in ChatGPT under Settings, Apps. The team uses it through your Codex, only the people you choose.")}</p>
        </div></div>
      </Section>
    );
  }
  return (
    <Section title={c.state === "missing" ? "Connect" : "Renew"} label={t("a key, once")}>
      <div className="list"><KeyForm entry={k.entry} what={k.what} done={reload} /></div>
    </Section>
  );
}

function Recent({ c, now }: { c: Connection; now: string }) {
  if (!c.recent.length) return null;
  return (
    <Section title="Recently" label={t("what was done through it")}>
      <div className="list">
        {c.recent.map((d, i) => (
          <div className="kv" key={i}>
            <span><b className="cn-done">{doneText(d)}</b><span className="lbl" style={{ display: "block" }}>{byWhom(d)}</span></span>
            <span>{when(d.time, now)}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

function Detail({ c, freedom, groupNote, now, close, reload }:
  { c: Connection; freedom: Record<string, string>; groupNote: string | null; now: string; close: () => void; reload: () => Promise<void> }) {
  const flip = async (id: string, on: boolean) => {
    const data = c.who.kind === "field" ? { what: "field", unit: id, field: c.who.field, value: on }
      : c.who.kind === "access" ? { what: "access", unit: id, connection: c.who.name, value: on } : null;
    if (data && await send("/setting", data)) await reload();
  };
  const connected = c.state === "on";
  const who = c.who.kind === "shell" ? (
    <Section title="Who may use it">
      <div className="list"><div className="cn-steps"><p className="lbl">{t("Nobody on the team holds this key. The shell uses it itself and tells everyone what it found.")}</p></div></div>
    </Section>
  ) : (
    <Section title="Who may use it" label={t("{n} of {m}", { n: c.people.filter((p) => p.on).length, m: c.people.length })}>
      <div className="list">
        {c.who.kind === "field" && <p className="lbl cn-hint">{t(FIELD_HINT[c.who.field] ?? "")}</p>}
        {c.people.length ? c.people.map((p) => (
          <div className="kv cn-person" key={p.id}>
            <span className="cn-who-row"><Avatar p={p} small /><span>{p.name}{p.fixed && <span className="lbl">{" · " + t("fixed")}</span>}</span></span>
            <Toggle on={p.on} disabled={p.fixed} label={t("{name} may use {what}", { name: p.name, what: c.name })} onClick={() => void flip(p.id, !p.on)} />
          </div>
        )) : <Empty>{t("Only the CEO itself; nobody else on the team yet")}</Empty>}
      </div>
    </Section>
  );
  const rules = c.freedom.length > 0 && (
    <Section title="What the team may do" label={t("for every account of this kind")}>
      <div className="list">
        {c.freedom.map((a) => (
          <div className="kv rule2 cn-rule" key={a}>
            <span><b>{t(ACTION_NAME[a] ?? a)}</b></span>
            <Segmented options={[["self", "On its own"], ["ask", "Ask me"], ["never", "Never"]]} value={freedom[a] ?? "self"}
              put={async (w) => { if (await send("/setting", { what: "freedom", action: a, value: w })) await reload(); }} />
          </div>
        ))}
      </div>
    </Section>
  );
  return (
    <div className="overlay" onClick={close}>
      <div className="dsheet cn-sheet" role="dialog" aria-modal="true" aria-label={c.name} onClick={(e) => e.stopPropagation()}>
        <div className="dhead"><b>{t("Connections")}</b><button className="textbtn" onClick={close}>{t("Close")}</button></div>
        <div className="cn-body">
          <div className="cn-head cn-top">
            <Mark c={c} />
            <span className="cn-title"><b>{t(c.name)}</b><span className="lbl">{[c.account, t(c.line)].filter(Boolean).join(" · ")}</span></span>
            <State c={c} />
          </div>
          {c.note && <p className="cn-note">{t(c.note)}</p>}
          {/* the group's note is about Postiz; a connection signed in at the provider does not go through it */}
          {groupNote && c.connect?.kind === "postiz" && <p className="cn-note">{t(groupNote)}</p>}
          {connected ? <><Recent c={c} now={now} />{who}{rules}<HowToConnect c={c} reload={reload} /><Disconnect c={c} close={close} reload={reload} /></>
            : <><HowToConnect c={c} reload={reload} />{who}{rules}</>}
        </div>
      </div>
    </div>
  );
}

const CHIPS: [Connection["group"] | "all", string][] = [["all", "All"], ...GROUPS];

export function Connections() {
  const { situation, go } = useUi();
  const [v, setV] = useState<ConnectionsView | null>(null);
  const [failed, setFailed] = useState(false);
  // "#connections/<id>" opens one, as Today's card links to it
  const [openId, setOpenId] = useState<string | null>(() => /^#connections\/([\w-]+)$/.exec(location.hash)?.[1] ?? null);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<Connection["group"] | "all">("all");
  const load = useCallback(async (fresh = false) => {
    const r = await connectionsOf(fresh).catch(() => null);
    setFailed(!r);
    if (r) setV(r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const all = v?.connections ?? [];
  const q = query.trim().toLowerCase();
  const fits = (c: Connection) => !q || [c.name, t(c.name), c.line, t(c.line), c.account ?? ""].some((x) => x.toLowerCase().includes(q));
  // the apps and tools the CEO may hand out are always there: they get their own place below the accounts
  const on = all.filter((c) => c.state === "on" && c.group !== "apps");
  const apps = all.filter((c) => c.state === "on" && c.group === "apps");
  const rest = all.filter((c) => c.state !== "on");
  const shown = on.filter(fits);
  const appsShown = apps.filter(fits);
  const add = rest.filter((c) => fits(c) && (group === "all" || c.group === group));
  const groupsWithRest = new Set(rest.map((c) => c.group));
  const users = new Set([...on, ...apps].flatMap((c) => c.people.filter((p) => p.on).map((p) => p.id)));
  const opened = all.find((c) => c.id === openId);
  return (
    <>
      {/* on a phone the connections open from the settings list, and go back to it */}
      <button className="setback" onClick={() => go("settings")}><Icon d={ICONS.back} />{t("Settings")}</button>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{t("Connect an account once. Your team works with it, only the people you choose, and only as far as you allow.")}</p>
          <h1 className="h1">{t("Connections")}</h1>
        </div>
        <div className="cn-tools">
          <label className="cn-find">
            <Icon d={ICONS.search} />
            <span className="vh">{t("Find a service")}</span>
            <input type="search" placeholder={t("Find a service")} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <button className="pillbtn" onClick={() => void load(true)}>{t("Refresh")}</button>
        </div>
      </header>
      {!v ? <Empty>{failed ? t("HQ could not read the connections.") : t("Loading …")}</Empty> : <>
        <section className="sect">
          <div className="sh cn-sh"><h2 className="h2">{t("Connected")}</h2>
            <span className="lbl">{t(on.length === 1 ? "1 account · {m} on the team work with them" : "{n} accounts · {m} on the team work with them", { n: on.length, m: users.size })}</span></div>
          {shown.length ? <div className="list">{shown.map((c) => <ConnectedRow key={c.id} c={c} now={situation.now} open={() => setOpenId(c.id)} />)}</div>
            : <Empty>{t(on.length ? "Nothing connected fits the search." : "Nothing connected yet.")}</Empty>}
        </section>
        <Vault />
        {appsShown.length > 0 && (
          <section className="sect">
            <div className="sh cn-sh"><h2 className="h2">{t("Apps and tools")}</h2><span className="lbl">{t("the CEO hands them to whoever needs them")}</span></div>
            <div className="cn-grid">{appsShown.map((c) => <AddTile key={c.id} c={c} open={() => setOpenId(c.id)} />)}</div>
          </section>
        )}
        {rest.length > 0 && (
          <section className="sect">
            <div className="sh cn-sh"><h2 className="h2">{t("Add")}</h2><span className="lbl">{t("{n} more", { n: rest.length })}</span></div>
            {v.notes.social && (group === "all" || group === "social") && <p className="cn-note">{t(v.notes.social)}</p>}
            <div className="cn-chips" role="group" aria-label={t("Kind of account")}>
              {CHIPS.filter(([g]) => g === "all" || groupsWithRest.has(g)).map(([g, name]) => (
                <button key={g} className={"cn-chip" + (group === g ? " on" : "")} aria-pressed={group === g} onClick={() => setGroup(g)}>{t(name)}</button>
              ))}
            </div>
            {add.length ? <div className="cn-grid">{add.map((c) => <AddTile key={c.id} c={c} open={() => setOpenId(c.id)} />)}</div>
              : <Empty>{t("Nothing found. Missing a service? Tell the CEO.")}</Empty>}
          </section>
        )}
        <section className="sect" id="tools">
          <div className="sh cn-sh"><h2 className="h2">{t("Tools")}</h2><span className="lbl">{t("what each person on the team can do")}</span></div>
          <TeamTools />
        </section>
        <p className="cn-trust"><Icon d={ICONS.shield} />{t("Keys stay with the shell, encrypted in tpng's own vault. The team works through the shell and never sees one; switch anyone off at any time.")}</p>
      </>}
      {opened && v && <Detail c={opened} freedom={v.freedom} groupNote={v.notes[opened.group] ?? null} now={situation.now}
        close={() => setOpenId(null)} reload={() => load()} />}
    </>
  );
}
