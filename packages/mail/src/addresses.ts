/** [display name, address] of every address in a mail header like From or To (as Python's email.utils.getaddresses). */
export function getAddresses(header: string): [string, string][] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let angle = 0;
  for (const ch of header) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "<") angle++;
    if (!quoted && ch === ">") angle = Math.max(0, angle - 1);
    if (ch === "," && !quoted && angle === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((part) => {
    const p = part.trim();
    const m = /^(.*?)<([^>]*)>\s*$/.exec(p);
    if (m) return [m[1].trim().replace(/^"(.*)"$/, "$1"), m[2].trim()];
    const withoutComments = p.replace(/\([^)]*\)/g, "").replace(/"[^"]*"/g, "").trim();
    return ["", withoutComments.split(/\s+/).join("")];
  });
}

/** The bare address of a header with a single address, lower case; "" if there is none. */
export function addressOf(header: string): string {
  const found = getAddresses(header);
  return found.length ? found[0][1].toLowerCase() : "";
}

/** HTML entities in attribute values and text. */
export function unescapeHtml(text: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return named[e.toLowerCase()] ?? all;
  });
}
