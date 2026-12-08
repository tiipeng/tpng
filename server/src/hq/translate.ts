/**
 * The shell's English sentences in the founder's language, line by line, with HQ's words (keyed by the English text):
 * a line that is a key, or that fits a key with {parts}; the key with the longest fixed start first, then the one with the
 * most own words, so "Goal: {goal}" wins over "{n} a week". A line without a translation stays English. A part named
 * {why} or {tried} is the shell's own words (a reason, what an agent tried) and is translated as well; other parts are
 * names and quotes and stay as they are.
 */
const OWN_WORDS = new Set(["why", "tried"]);

/** A key open at both ends around a short word, like "{a} and {b}", would match any sentence with that word in it. */
const loose = (k: string): boolean => /^\{\w+\}.*\{\w+\}$/s.test(k) && k.replace(/\{\w+\}/g, "").trim().length < 12;

export function translator(words: Record<string, string>): (text: string) => string {
  const patterns = Object.entries(words).filter(([k]) => /\{\w+\}/.test(k) && !loose(k)).map(([k, own]) => {
    const names = [...k.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    const source = k.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)");
    return { re: new RegExp(`^${source}$`, "s"), names, own, head: k.split("{")[0].length, weight: k.replace(/\{\w+\}/g, "").length };
  }).sort((a, b) => b.head - a.head || b.weight - a.weight);
  const line = (l: string): string => {
    if (words[l] !== undefined) return words[l];
    for (const p of patterns) {
      const m = p.re.exec(l);
      if (m) return p.names.reduce((s, n, i) => s.split(`{${n}}`).join(OWN_WORDS.has(n) ? line(m[i + 1]) : m[i + 1]), p.own);
    }
    return l;
  };
  return (text) => text.split("\n").map(line).join("\n");
}
