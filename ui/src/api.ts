import { t } from "./i18n.js";
import { toast } from "./toast.js";
import type { BrowserFrame, BrowserView, ConnectionsView, OpenedFile, Situation, ToolsView } from "./types.js";

// The calls to the hq server. Every change goes as POST with the header X-HQ, which a foreign page cannot set.

export async function situation(): Promise<Situation | null> {
  const r = await fetch("/situation", { cache: "no-store" });
  if (r.status === 401) {
    location.reload(); // the sign-in ran out: the page asks for the link again
    return null;
  }
  return (await r.json()) as Situation;
}

export async function send(path: string, data: unknown = {}): Promise<boolean> {
  try {
    const r = await fetch(path, { method: "POST", headers: { "X-HQ": "1", "Content-Type": "application/json" }, body: JSON.stringify(data) });
    if (!r.ok) {
      const why = r.status === 400 ? (await r.text()).trim() : "";
      toast(r.status === 413 ? t("The image is too large") : t(why) || t("That did not work ({code}).", { code: r.status }));
    }
    return r.ok;
  } catch {
    toast(t("No connection to HQ"));
    return false;
  }
}

/** Gives the team a file, however large, with its progress in percent; its path there, or null. */
export function upload(file: File, progress: (percent: number) => void): Promise<string | null> {
  return new Promise((ok) => {
    const x = new XMLHttpRequest(); // fetch does not say how far an upload is
    const failed = (text: string) => { toast(text); ok(null); };
    x.open("POST", "/upload?name=" + encodeURIComponent(file.name));
    x.setRequestHeader("X-HQ", "1");
    x.upload.onprogress = (e) => progress(Math.floor((e.loaded / e.total) * 100));
    x.onload = () => (x.status === 200 ? ok((JSON.parse(x.responseText) as { path: string }).path)
      : failed(x.status === 413 ? t("The file is too large") : x.status === 507 ? t("The disk is too full for this file") : t("That did not work ({code}).", { code: x.status })));
    x.onerror = () => failed(t("No connection to HQ"));
    x.send(file);
  });
}

export async function unitFile<T>(id: string): Promise<T | null> {
  const r = await fetch("/files/" + encodeURIComponent(id), { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

/** The thread of a unit's current work. */
export async function threadOf<T>(id: string): Promise<T | null> {
  const r = await fetch("/thread/" + encodeURIComponent(id), { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

/** The last blocks of the CEO or a unit. */
export async function runsOf<T>(id: string): Promise<T | null> {
  const r = await fetch("/runs/" + encodeURIComponent(id), { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

export async function companyFile(ref: string): Promise<OpenedFile> {
  const name = ref.split("/").pop() ?? ref;
  try {
    const r = await fetch("/file?p=" + encodeURIComponent(ref), { cache: "no-store" });
    return r.ok ? ((await r.json()) as OpenedFile) : { name, text: "HQ cannot show this file." };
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
  const r = await fetch("/postiz" + (fresh ? "?fresh=1" : ""), { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

/** The keys assigned to projects and the projects a key can be assigned to; names only, never a value. */
/** The folders in a folder of the company's computer (only inside its home folder), for picking a project's folder. */
export interface FolderList { path: string; parent: string | null; allowed: boolean; folders: { name: string; path: string; allowed: boolean }[] }
export async function foldersOf(p?: string): Promise<FolderList | null> {
  const r = await fetch("/folders" + (p ? "?p=" + encodeURIComponent(p) : ""), { cache: "no-store" });
  return r.ok ? ((await r.json()) as FolderList) : null;
}

export async function keysOf<T>(): Promise<T | null> {
  const r = await fetch("/keys", { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

/** Token use of the CEO and the units over the last days: who, what project, which day, the largest blocks. */
export async function usageOf<T>(days: number): Promise<T | null> {
  const r = await fetch("/usage?days=" + days, { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

export async function flowOf<T>(day?: string): Promise<T | null> {
  const r = await fetch("/flow" + (day ? "?day=" + encodeURIComponent(day) : ""), { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

export async function blockOf<T>(who: string, id: string): Promise<T | null> {
  const r = await fetch("/flow/" + encodeURIComponent(who) + "/" + encodeURIComponent(id), { cache: "no-store" });
  return r.ok ? ((await r.json()) as T) : null;
}

/** The team's tools: per person what they have, what they could get and what they ask for. */
export async function toolsOf(): Promise<ToolsView | null> {
  const r = await fetch("/tools", { cache: "no-store" });
  return r.ok ? ((await r.json()) as ToolsView) : null;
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
  const r = await fetch("/connections" + (fresh ? "?fresh=1" : ""), { cache: "no-store" });
  return r.ok ? ((await r.json()) as ConnectionsView) : null;
}

/** The company's browser: whether it can open, and the saved sign-ins by name. */
export async function browserOf(): Promise<BrowserView | null> {
  const r = await fetch("/browser", { cache: "no-store" });
  return r.ok ? ((await r.json()) as BrowserView) : null;
}

/** The browser's page once something changed since `after`. */
export async function browserFrame(after: number): Promise<BrowserFrame> {
  const r = await fetch("/browser/frame?after=" + after, { cache: "no-store", headers: { "X-HQ": "1" } });
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()) as BrowserFrame;
}
