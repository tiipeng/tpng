import { existsSync, readFileSync } from "node:fs";
import { mask } from "@avs/runtimes";

/** Short texts for the founder's phone. */

export function jsonlTail<T>(path: string, n?: number): T[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l !== "");
  const out: T[] = [];
  for (const z of n ? lines.slice(-n) : lines) {
    try {
      out.push(JSON.parse(z) as T);
    } catch {
      // a broken line is skipped
    }
  }
  return out;
}

export function short(text: unknown, n = 160): string {
  const t = mask(String(text ?? "")).split(/\s+/).filter(Boolean).join(" ");
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  return (cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut) + " …";
}

/** Like short, but with paragraphs (for files and mails). */
export function long(text: unknown, n = 20000): string {
  const t = mask(String(text ?? "")).trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  return (cut.includes("\n") ? cut.slice(0, cut.lastIndexOf("\n")) : cut) + "\n…";
}

export function firstSentence(text: unknown): string {
  const t = String(text ?? "").split(/\s+/).filter(Boolean).join(" ");
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  return short(m ? m[1] : t);
}

/** The first sentence that says something: a short greeting like "Hi Sam!" before more text is skipped. */
export function leadSentence(text: unknown): string {
  const t = String(text ?? "").split(/\s+/).filter(Boolean).join(" ");
  const greeting = /^[^.!?\s]+(?: [^.!?\s]+){0,2}! (?=\S)/.exec(t);
  return firstSentence(greeting ? t.slice(greeting[0].length) : t);
}

export const dayTime = (iso: string): string => `${iso.slice(8, 10)}.${iso.slice(5, 7)}. ${iso.slice(11, 16)}`;

const HASH = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g; // commit ids
export const LINK = /https?:\/\/\S+/g;

/**
 * For the founder: the first sentence without commit ids, addresses and list number, at most n characters. A dot
 * after a day and month (dd.mm.) does not end a sentence. The details are in the files.
 */
export function brief(text: unknown, n = 110): string {
  let t = mask(String(text ?? "")).replace(HASH, "").replace(LINK, "").split(/\s+/).filter(Boolean).join(" ");
  t = t.replace(/[,;]?\s*\bCommit\b\s*(?=[.,;)]|$)/g, "");
  t = t.replace(/\s+([.,;:)])/g, "$1").replace(/^\d+[:.)]\s+/, "").replace(/^[ ,;]+|[ ,;]+$/g, "");
  const m = /^(.+?[.!?])(?=\s+[A-ZÄÖÜ„"]|\s*$)/.exec(t);
  t = m ? m[1] : t;
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  return (cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut).replace(/[ ,;:]+$/, "") + " …";
}
