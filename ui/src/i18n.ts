// The Zentrale's own words in the installation's language. The texts come from the installation
// (config/zentrale-texts.json), keyed by the English text; what has no translation stays English.

export interface Texts {
  locale?: string;
  texts?: Record<string, string>;
}

let words: Record<string, string> = {};
let lang = "en-GB";
/** Keys with {name} parts also translate a finished sentence from the server, for example "From {who}" → "From Ben". */
let patterns: [RegExp, string[], string][] = [];

/** Takes the installation's texts; called before the screens render. */
export function setTexts(t: Texts | null | undefined): void {
  words = t?.texts ?? {};
  lang = t?.locale || "en-GB";
  patterns = Object.entries(words).filter(([k]) => /\{\w+\}/.test(k)).map(([k, own]) => {
    const names = [...k.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    const source = k.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)");
    return [new RegExp(`^${source}$`, "s"), names, own];
  });
}

/** The locale for dates and numbers. */
export const locale = (): string => lang;

/** The text in the installation's language; {name} is replaced by vars.name. */
export function t(text: string, vars?: Record<string, string | number>): string {
  let out = words[text];
  if (out === undefined && !vars) {
    for (const [re, names, own] of patterns) {
      const m = re.exec(text);
      if (m) return names.reduce((s, n, i) => s.split(`{${n}}`).join(m[i + 1]), own);
    }
  }
  out ??= text;
  for (const [k, v] of Object.entries(vars ?? {})) out = out.split(`{${k}}`).join(String(v));
  return out;
}
