import type { OpenedFile, Situation, ToolsView } from "./types.js";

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
      alert(r.status === 413 ? "The image is too large" : why || `That did not work (${r.status}).`);
    }
    return r.ok;
  } catch {
    alert("No connection to HQ");
    return false;
  }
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
    return { name, text: "No connection to HQ" };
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
