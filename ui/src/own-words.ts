import type { DecidedMail } from "./types.js";

// What the founder writes on this device about a waiting mail: the changed text and why not. It stays while the tab is
// open, through another view, a reload and a decision made elsewhere, until it was used, the founder discards it, HQ no
// longer shows the mail or the sign-in runs out. Each mail has its own key (draft): numbers repeat in another company.

export interface OwnWords { text: string | null; no: string | null }

const NONE: OwnWords = { text: null, no: null };
const key = (draft: string): string => "tpng-own-words-" + draft;
const FOLDER = "tpng-own-folder";
let over = false;
let pageFolder: string | undefined;

// A restored page can share the tab with a newer one. A full store can also refuse the folder marker.
function ownStore(): boolean {
  try { return !pageFolder || sessionStorage.getItem(FOLDER) === pageFolder; }
  catch { return false; }
}

function stored(k: string): OwnWords | null {
  try {
    const words = JSON.parse(sessionStorage.getItem(k) ?? "null") as OwnWords | null;
    if (!words || Object.keys(words).length !== 2 || ![words.text, words.no].every((v) => v === null || typeof v === "string")) return null;
    return words;
  } catch {
    return null;
  }
}

export function ownWords(draft: string | undefined): OwnWords {
  return (draft && !over && ownStore() && stored(key(draft))) || NONE;
}

export function keepOwnWords(draft: string, words: OwnWords | null): void {
  if (over || !ownStore()) return;
  try {
    if (words && (words.text !== null || words.no !== null)) sessionStorage.setItem(key(draft), JSON.stringify(words));
    else sessionStorage.removeItem(key(draft));
  } catch {
    // without storage they last as long as the card
  }
}

/** Drops the words about every mail but these, and all that an earlier page wrote for another company's folder. */
export function retainOwnWords(drafts: (string | undefined)[], folder?: string | null): void {
  try {
    if (!ownStore()) return;
    if (folder && !pageFolder) {
      pageFolder = folder;
      if ((sessionStorage.getItem(FOLDER) ?? folder) !== folder) drafts = [];
      sessionStorage.setItem(FOLDER, folder);
    }
    const all = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!);
    for (const k of all) if (/^tpng-own-words-[\w-]{43}$/.test(k) && !drafts.some((d) => d && key(d) === k) && stored(k)) sessionStorage.removeItem(k);
  } catch {
    // nothing is kept without storage
  }
}

/** The sign-in ran out: whoever signs in next on this device finds nothing, also not what is typed until the page is gone. */
export function forgetOwnWords(): void {
  over = true;
  if (!ownStore()) return;
  retainOwnWords([]);
  try { sessionStorage.removeItem(FOLDER); } catch { /* storage is optional */ }
}

/** The founder's words on a decided mail that are still here and did not go out as far as HQ knows; unused: HQ knows it for sure. */
export function leftWords(m: Pick<DecidedMail, "draft" | "text" | "state">): { words: string; unused: boolean }[] {
  const { text, no } = ownWords(m.draft);
  return [{ words: text?.trim() ?? "", unused: m.text !== null }, { words: no?.trim() ?? "", unused: m.state !== "refused" }]
    .filter((w) => w.words && w.words !== m.text?.trim());
}
