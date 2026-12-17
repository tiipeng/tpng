import { locale, t } from "./i18n.js";
import type { Build, Money } from "./types.js";

// Pure helpers for the screens: file references in texts, Markdown without marks, numbers and dates.

/** The longest message to the CEO that HQ takes (MESSAGE_MAX in server/src/hq/app.ts); the page says so before it sends one. */
export const MESSAGE_MAX = 4000;

/** The short weekday of an ISO date in the installation's language: "Mo", "Tu" … */
export const dayName = (iso: string): string =>
  new Date(iso).toLocaleDateString(locale(), { weekday: "short" }).replace(/\.$/, "").slice(0, 2);

/**
 * A file of the company named in a text: a short path (ceo/…, units/…, projects/…, also the older folder names) or
 * an absolute path to one of them. The server decides whether it shows the file.
 */
export const FILE_REF = /(?:(?<![\w~.])(?:\/[\w.-]+)*\/(?:avs-)?)?(?:ceo|units|projects|knowledge|bereiche|projekte)\/[\w./-]*?[\w-]\.(?:md|txt|csv)\b/g;

export type Piece = string | { ref: string; name: string };

/** The text in pieces: plain text and file references (shown as links that open the file). */
export function withFiles(text: unknown): Piece[] {
  const s = String(text ?? "");
  const out: Piece[] = [];
  let i = 0;
  for (const m of s.matchAll(FILE_REF)) {
    out.push(s.slice(i, m.index), { ref: m[0], name: m[0].split("/").pop() ?? m[0] });
    i = (m.index ?? 0) + m[0].length;
  }
  out.push(s.slice(i));
  return out.filter((p) => p !== "");
}

/** Markdown without marks, line by line: headings bold, ** removed, list dashes become dots. */
export function readable(md: unknown): { heading: boolean; text: string }[] {
  return String(md ?? "").split("\n").map((line) => {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const text = (heading ? heading[1] : line).replace(/\*\*(.+?)\*\*/g, "$1").replace(/^(\s*)[-*]\s+/, "$1• ");
    return { heading: Boolean(heading), text };
  });
}

/** The first line of a file that is neither empty nor a heading. */
export const firstLine = (text: string | null): string =>
  text ? (text.split("\n").find((z) => z.trim() && !z.startsWith("#")) ?? "") : "missing";

export const euro = (x: number): string => x.toLocaleString(locale(), { maximumFractionDigits: 2 }) + " €";

export const money = (o: Money): string =>
  Object.entries(o).map(([w, b]) => b.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " " + w).join(" · ") || "0";

export const longDate = (iso: string): string =>
  new Date(iso).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });

/** "dd.mm." from an ISO date. */
export const dayMonth = (iso: string): string => iso.slice(8, 10) + "." + iso.slice(5, 7) + ".";

export const capital = (s: string): string => s.replace(/^./, (c) => c.toUpperCase());

/** The state of a build plan in one line. */
export function buildLine(b: Build): string {
  if (b.finished) return t("{project}: done, everything reviewed", { project: b.project });
  if (!b.exists) return t("{project}: writing the build plan", { project: b.project });
  return t("{project}: {done} of {stories} stories, {reviewed} of {milestones} milestones reviewed", { project: b.project, done: b.done,
    stories: b.stories, reviewed: b.reviewed, milestones: b.milestones }) + (b.to_review.length ? " · " + t("{m} in review", { m: b.to_review[0] }) : "");
}

/** The bar height of a day in a week chart, in percent. */
export const barHeight = (value: number, max: number): number => (value ? Math.max(8, Math.round((100 * value) / Math.max(1, max))) : 4);

/** A VAPID key (base64url) as bytes for the push subscription. */
export function b64u8(t: string): Uint8Array<ArrayBuffer> {
  const s = atob((t + "=".repeat((4 - (t.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
