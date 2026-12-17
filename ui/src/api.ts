import { t } from "./i18n.js";
import { forgetOwnWords, retainOwnWords } from "./own-words.js";
import { atRest } from "./state.js";
import { toast } from "./toast.js";
import type { BrowserFrame, BrowserView, ConnectionsView, OpenedFile, Situation, ToolsView } from "./types.js";

// The calls to the hq server. Every change goes as POST with the header X-HQ, which a foreign page cannot set.

// Answers can overtake each other: a situation counts only if it was asked for after the one shown and the last decision.
let asked = 0;
let known = 0;
let latest: Situation | null = null;
let over = false;
/** How long the page waits for a situation, less than it takes to ask again: requests that stay open use up the browser's few connections to HQ. */
const GIVE_UP_MS = 15_000;
/** The company's folder this page was loaded with: what is written here is for that one, also when a copy takes its place. */
let home: string | null | undefined;
let other: string | null | undefined;
const named = (): Record<string, string> => (home ? { "X-HQ-Folder": home } : {});

/** The sign-in ran out: the page asks for the link again, and nothing that still arrives before that counts. */
function signedOut(): void {
  over = true;
  forgetOwnWords();
  location.reload();
}

export async function situation(onOtherFolder?: () => void): Promise<Situation | null> {
  const turn = ++asked;
  const r = await fetch("/situation", { cache: "no-store", signal: AbortSignal.timeout?.(GIVE_UP_MS) });
  if (r.status === 401) signedOut();
  const s = r.ok ? atRest((await r.json()) as Situation) : null;
  if (!s || over) return null;
  if (latest && turn <= known) {
    if (other === undefined) return latest;
    onOtherFolder?.();
    return null;
  }
  known = turn;
  home ??= s.folder;
  if (home && s.folder !== home) {
    // another company's cards and recipients never stand around what was written here: the page stays as it was
    if (onOtherFolder) onOtherFolder();
    else if ((s.folder ?? null) !== other) toast(t("The company's folder was exchanged or is missing, so nothing was sent. Copy your text, then reload this page."));
    other = s.folder ?? null;
    return null;
  }
  other = undefined;
  latest = s;
  retainOwnWords([...s.for_you, ...(s.decided_mails ?? [])].map((x) => x.draft), home);
  return s;
}

export async function send(path: string, data: unknown = {}): Promise<boolean> {
  try {
    const r = await fetch(path, { method: "POST", headers: { "X-HQ": "1", "Content-Type": "application/json", ...named() }, body: JSON.stringify(data) });
    if (r.status === 401) signedOut();
    else if (!r.ok) {
      const why = r.status === 400 ? (await r.text()).trim() : "";
      toast(r.status === 413 ? t("The image is too large") : t(why) || t("That did not work ({code}).", { code: r.status }));
    }
    return r.ok;
  } catch {
    toast(t("No connection to HQ"));
    return false;
  } finally {
    if (path === "/approval") known = asked; // one asked for before HQ answered may still show it as open
  }
}

/** Gives the team a file, however large, with its progress in percent; its path there, or null. */
export function upload(file: File, progress: (percent: number) => void): Promise<string | null> {
  return new Promise((ok) => {
    const x = new XMLHttpRequest(); // fetch does not say how far an upload is
    const failed = (text: string) => { toast(text); ok(null); };
    x.open("POST", "/upload?name=" + encodeURIComponent(file.name));
    for (const [k, v] of Object.entries({ "X-HQ": "1", ...named() })) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => progress(Math.floor((e.loaded / e.total) * 100));
    x.onload = () => (x.status === 200 ? ok((JSON.parse(x.responseText) as { path: string }).path)
      : failed(x.status === 413 ? t("The file is too large") : x.status === 507 ? t("The disk is too full for this file") : (x.status === 400 && t(x.responseText.trim())) || t("That did not work ({code}).", { code: x.status })));
    x.onerror = () => failed(t("No connection to HQ"));
    x.send(file);
  });
}

/** Keep the information loaded on opening a view with the company shown on this page. */
const blocked = () => over || other !== undefined;
async function detail<T>(path: string): Promise<T | null> {
  if (blocked()) return null;
  const r = await fetch(path, { cache: "no-store", headers: named() });
  const data = r.ok ? (await r.json()) as T : null;
  return blocked() ? null : data;
}

export async function unitFile<T>(id: string): Promise<T | null> {
  return detail("/files/" + encodeURIComponent(id));
}

/** The thread of a unit's current work. */
export async function threadOf<T>(id: string): Promise<T | null> {
  return detail("/thread/" + encodeURIComponent(id));
}

/** The last blocks of the CEO or a unit. */
export async function runsOf<T>(id: string): Promise<T | null> {
  return detail("/runs/" + encodeURIComponent(id));
}

export async function companyFile(ref: string): Promise<OpenedFile> {
  const name = ref.split("/").pop() ?? ref;
  try {
    return await detail<OpenedFile>("/file?p=" + encodeURIComponent(ref)) ?? { name, text: "HQ cannot show this file." };
  } catch {
    return { name, text: t("No connection to HQ") };
  }
}

/** An image the founder attaches, at most 1600 pixels on the long side, as a JPEG data URL. */
export function shrinkImage(file: File): Promise<string> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => {
      const f = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * f);
      c.height = Math.round(img.height * f);
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      ok(c.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = fail;
    img.src = URL.createObjectURL(file);
  });
}

/** The company's Postiz: where it is, its call budget, the connected channels and what it measured; never the key. */
export async function postizOf<T>(fresh = false): Promise<T | null> {
  return detail("/postiz" + (fresh ? "?fresh=1" : ""));
}

/** The keys assigned to projects and the projects a key can be assigned to; names only, never a value. */
/** The folders in a folder of the company's computer (only inside its home folder), for picking a project's folder. */
export interface FolderList { path: string; parent: string | null; allowed: boolean; folders: { name: string; path: string; allowed: boolean }[] }
export async function foldersOf(p?: string): Promise<FolderList | null> {
  return detail("/folders" + (p ? "?p=" + encodeURIComponent(p) : ""));
}

export async function keysOf<T>(): Promise<T | null> {
  return detail("/keys");
}

export interface PasskeysView { origin: string | null; keys: { id: string; name: string; created: string; used?: string }[] }
export async function passkeysOf(): Promise<PasskeysView | null> {
  return detail("/passkeys");
}

const fromB64 = (s: string): ArrayBuffer => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)).buffer;
const toB64 = (b: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The options for a new passkey, fetched before the tap: Safari only asks for Face ID straight from a tap. */
export async function passkeyOptions(): Promise<Record<string, unknown> | null> {
  const r = await fetch("/passkey/new", { method: "POST", headers: { "X-HQ": "1" } });
  return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
}

/** Makes a passkey on this device with the options and hands HQ its public key. */
export async function addPasskey(o: Record<string, unknown>): Promise<boolean> {
  const user = o.user as { id: string };
  const publicKey = { ...o, challenge: fromB64(o.challenge as string), user: { ...user, id: fromB64(user.id) },
    excludeCredentials: (o.excludeCredentials as { type: "public-key"; id: string }[]).map((c) => ({ ...c, id: fromB64(c.id) })) } as unknown as PublicKeyCredentialCreationOptions;
  let c: PublicKeyCredential;
  try {
    c = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential;
  } catch (e) {
    toast(t((e as Error).name === "InvalidStateError" ? "This device has a passkey for HQ already." : "No passkey was made."));
    return false;
  }
  const r = c.response as AuthenticatorAttestationResponse;
  const key = r.getPublicKey();
  if (!key) {
    toast(t("No passkey was made."));
    return false;
  }
  return send("/passkey/add", { id: c.id, clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.getAuthenticatorData()),
    publicKey: toB64(key), alg: r.getPublicKeyAlgorithm() });
}

/** Token use of the CEO and the units over the last days: who, what project, which day, the largest blocks. */
export async function usageOf<T>(days: number): Promise<T | null> {
  return detail("/usage?days=" + days);
}

export async function flowOf<T>(day?: string): Promise<T | null> {
  return detail("/flow" + (day ? "?day=" + encodeURIComponent(day) : ""));
}

export async function blockOf<T>(who: string, id: string): Promise<T | null> {
  return detail("/flow/" + encodeURIComponent(who) + "/" + encodeURIComponent(id));
}

/** The team's tools: per person what they have, what they could get and what they ask for. */
export async function toolsOf(): Promise<ToolsView | null> {
  return detail("/tools");
}

/** Every outside account the team works with: connected or not, who may use it, how far the team may go there. */
/** Where to sign in at a provider; HQ's own address goes along as the way back. Null after an alert. */
export async function signInAt(provider: string): Promise<string | null> {
  try {
    const r = await fetch("/connect/start", { method: "POST", headers: { "X-HQ": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ provider, origin: location.origin }) });
    if (!r.ok) {
      toast(t((r.status === 400 ? (await r.text()).trim() : "")) || t("That did not work ({code}).", { code: r.status }));
      return null;
    }
    return ((await r.json()) as { url: string }).url;
  } catch {
    toast(t("No connection to HQ"));
    return null;
  }
}

export async function connectionsOf(fresh = false): Promise<ConnectionsView | null> {
  return detail("/connections" + (fresh ? "?fresh=1" : ""));
}

/** The company's browser: whether it can open, and the saved sign-ins by name. */
export async function browserOf(): Promise<BrowserView | null> {
  return detail("/browser");
}

/** The browser's page once something changed since `after`. */
export async function browserFrame(after: number): Promise<BrowserFrame> {
  if (blocked()) throw new Error("409");
  const r = await fetch("/browser/frame?after=" + after, { cache: "no-store", headers: { "X-HQ": "1", ...named() } });
  if (!r.ok) throw new Error(String(r.status));
  const frame = (await r.json()) as BrowserFrame;
  if (blocked()) throw new Error("409");
  return frame;
}
