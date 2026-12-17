/**
 * HQ's dark appearance, made when the app is built: every light rule that writes a fixed colour gets a twin inside
 * `@media (prefers-color-scheme:dark)` under the same media conditions, with only its colour declarations mapped to
 * dark values. Rules that use the variables flip through the dark :root below. So styles.css is written once, in
 * light, and the dark side can never fall behind it.
 */

/** The variables of the dark appearance; the light ones are in styles.css. */
const DARK_ROOT = ":root{color-scheme:dark;--ink:#F5F5F7;--ink2:#D1D1D6;--mut:#98989D;--line:#38383A;"
  + "--hair:rgba(255,255,255,.1);--bg:#000;--card:#1C1C1E;--blue:#409CFF;--fill:#3A3A3C;--soft:#2C2C2E;"
  + "--green:#30D158;--green-ink:#30D158;--you:rgba(255,159,10,.18);--you-ink:#FFB340;--red:#FF6961;"
  + "--shadow:0 0 0 1px rgba(255,255,255,.07)}";
/** What no single colour can say: a service's logo keeps its light tile, since many logos are black. */
const DARK_EXTRA = ".cn-mark.logo{background:#F5F5F7}.cn-mark.logo .own{color:#3A3A3C}"
  // the red reads as text on dark; under white text it needs to be deeper
  + ".badge,.lnowtag{background:#D70015}.pillbtn.danger{color:#FF8D85}"
  // a project's colour marks thin bars on the dark fill, so it turns bright, and the rank on it dark (.pj-rank is on ink)
  + ".pj-c0{--pc:#409CFF}.pj-c1{--pc:#3FC1D4}.pj-c2{--pc:#D08CFF}.pj-c3{--pc:#FFB340}.pj-c4{--pc:#30D158}.pj-card.paused,.pj-page.paused{--pc:#98989D}";

/** Selectors on the ink colour: their white text turns dark, since the ink turns light. */
const ON_INK = new Set([".pillbtn.pri", ".bub.you", ".send button", ".msg.me .bubble", ".pf.on", ".msg.me .ltext",
  ".msg.me .ltext .textbtn", ".bub.you .ltext .textbtn", ".sx-pill.on", ".mark", ".round.on", ".cn-chip.on",
  ".sx-next", ".sx-next kbd", ".sx-choice.on kbd", ".pj-rank", ".pj-chip.on"]);
/** A chosen segment or item lifted from its track. */
const RAISED = new Set([".seg button.on", ".segsm button.on", ".areas button.on", ".sx-lang button.on",
  ".sx-seg button.on", ".seg2 button.on", ".nav.on", ".hlnum", ".subnav button", ".choice", ".addic", ".lnext"]);
/** Surfaces that float above the cards. */
const ELEVATED = new Set([".palette", ".alert", ".paper", ".sx-card", ".wl-card", ".bfile"]);
/** White that stays white: a switch's knob, a page's screenshot. */
const KEEP_WHITE = new Set([".sw::after", ".bw-img"]);
/** Platform colours stay as they are. */
const BRAND = new Set(["#101010", "#111", "#1877F2", "#D62976", "#FF0000", "#1185FE"]);

const TEXT: Record<string, string> = {
  "#8E8E93": "#98989D", "#AEAEB2": "#AEAEB2", "#C7C7CC": "#636366", "#C93400": "#FF9F0A", "#FF3B30": "#FF6961",
  "#0B5CAD": "#64A8FF", "#1E7A3A": "#30D158", "#248A3D": "#30D158", "#1F5F3A": "#30D158", "#B42318": "#FF6961",
  "#6B3FA0": "#D08CFF", "#5B2E91": "#D08CFF", "#0B4A8F": "#64A8FF", "#A15C00": "#FFB340", "#3A3A3C": "#D1D1D6",
  "#F5F5F7": "#F5F5F7", "#B4B4BA": "#636366", "#FF9500": "#FF9F0A",
};
const SURFACE: Record<string, string> = {
  "#F2F2F4": "#2C2C2E", "#FAFAFB": "#2C2C2E", "#F5F5F7": "#2C2C2E", "#F7F7F9": "#2C2C2E", "#F6F6F8": "#2C2C2E",
  "#F4F4F6": "#2C2C2E", "#EFEFF3": "#3A3A3C", "#EDEDF1": "#3A3A3C", "#EDEDF0": "#3A3A3C", "#ECECF0": "#2C2C2E",
  "#EBEBEF": "#2C2C2E", "#E9E9ED": "#2C2C2E", "#E9E9EB": "#3A3A3C", "#E6E6EA": "#3A3A3C", "#E5E5EA": "#38383A",
  "#E4E4E9": "#3A3A3C", "#E2E2E7": "#3A3A3C", "#D2D2D7": "#48484A", "#C7C7CC": "#636366", "#AEAEB2": "#636366",
  "#3A3A3C": "#636366", "#000": "#FFFFFF", "#E8F1FB": "rgba(10,132,255,.2)", "#EAF1FB": "rgba(10,132,255,.2)",
  "#DCE7F7": "rgba(10,132,255,.24)", "#F3ECFB": "rgba(191,90,242,.2)", "#FDECEC": "rgba(255,69,58,.2)",
  "#E8F5EC": "rgba(48,209,88,.18)", "#EAF6EC": "rgba(48,209,88,.18)", "#EAF5EE": "rgba(48,209,88,.18)",
  "#FFE8CC": "rgba(255,159,10,.24)", "#FFF4E5": "rgba(255,159,10,.2)", "#34C759": "#30D158", "#FF9500": "#FF9F0A",
  "#E08A00": "#FF9F0A", "#FF3B30": "#FF453A",
};

/** Whole pages on the page colour; every other use of it is a field inside a card, which in dark sits a step above the card. */
const PAGES = new Set(["body", ".sx", ".bw"]);
const INSET = "#2C2C2E";

const COLOR = /#[0-9A-Fa-f]{3,8}\b|rgba\([^)]*\)/g;
const alpha = (a: number): string => String(Math.round(a * 100) / 100).replace(/^0\./, ".");

/** The dark value of one light colour, by the property it sits in and the rule's selector. */
export function darkColour(c: string, prop: string, sel: string): string {
  const u = c.toUpperCase();
  const text = prop === "color" || prop === "fill" || prop === "stroke" || prop === "caret-color";
  if (BRAND.has(u)) return c;
  if (u === "#FFF" || u === "#FFFFFF") {
    if (KEEP_WHITE.has(sel)) return c;
    if (text) return ON_INK.has(sel) ? "#1D1D1F" : c;
    if (prop === "box-shadow") return "#1C1C1E";
    if (RAISED.has(sel)) return sel.includes("button") && sel.includes(".on") ? "#5A5A5E" : "#2C2C2E";
    if (ELEVATED.has(sel)) return "#2C2C2E";
    return "#1C1C1E";
  }
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i.exec(c);
  if (m) {
    const rgb = `${m[1]},${m[2]},${m[3]}`;
    const a = Number(m[4]);
    if (rgb === "29,29,31") return sel.includes("palette-wrap") ? "rgba(0,0,0,.55)" : `rgba(255,255,255,${alpha(Math.min(0.3, a * 1.6))})`;
    if (rgb === "0,0,0") return prop.startsWith("border") ? "rgba(255,255,255,.1)" : prop === "background" ? "rgba(0,0,0,.6)" : c;
    if (rgb === "245,245,247" || rgb === "249,249,249") return a > 0.5 ? `rgba(22,22,24,${m[4]})` : `rgba(0,0,0,${m[4]})`;
    if (rgb === "255,255,255") return ON_INK.has(sel) || sel.includes(".msg.me") ? `rgba(29,29,31,${m[4]})` : c;
    if (rgb === "0,102,204") return `rgba(10,132,255,${m[4]})`;
    if (rgb === "46,158,91") return `rgba(48,209,88,${m[4]})`;
    return c;
  }
  if (text) return TEXT[u] ?? c;
  return SURFACE[u] ?? c;
}

interface Rule { kind: "rule"; header: string; body: string }
interface At { kind: "at"; header: string; items: Item[] }
type Item = Rule | At;

/** The rules of a stylesheet, with @media and @supports nested; other at-rules (keyframes, fonts) are left out. */
function parse(s: string, from = 0): { items: Item[]; end: number } {
  const items: Item[] = [];
  let i = from;
  while (i < s.length) {
    const gap = /(?:\s|\/\*[\s\S]*?\*\/)*/y;
    gap.lastIndex = i;
    gap.exec(s);
    i = gap.lastIndex;
    if (i >= s.length) break;
    if (s[i] === "}") return { items, end: i + 1 };
    const open = s.indexOf("{", i);
    if (open < 0) break;
    const header = s.slice(i, open).replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (/^@(media|supports)\b/.test(header)) {
      const sub = parse(s, open + 1);
      items.push({ kind: "at", header, items: sub.items });
      i = sub.end;
    } else if (header.startsWith("@")) {
      let depth = 1;
      let k = open + 1;
      for (; k < s.length && depth; k++) depth += s[k] === "{" ? 1 : s[k] === "}" ? -1 : 0;
      i = k;
    } else {
      const close = s.indexOf("}", open);
      items.push({ kind: "rule", header, body: s.slice(open + 1, close) });
      i = close + 1;
    }
  }
  return { items, end: i };
}

function twins(items: Item[]): string[] {
  const out: string[] = [];
  for (const it of items) {
    if (it.kind === "at") {
      const inner = twins(it.items);
      if (inner.length) out.push(`${it.header}{${inner.join("")}}`);
      continue;
    }
    if (it.header === ":root") continue;
    const decls: string[] = [];
    for (const d of it.body.split(";")) {
      const colon = d.indexOf(":");
      if (colon < 0) continue;
      const prop = d.slice(0, colon).trim();
      const value = d.slice(colon + 1);
      let changed = value.replace(COLOR, (c) => darkColour(c, prop, it.header));
      if (!PAGES.has(it.header)) changed = changed.replace(/var\(--bg\)/g, INSET);
      if (changed !== value) decls.push(`${prop}:${changed.trim()}`);
    }
    if (decls.length) out.push(`${it.header}{${decls.join(";")}}`);
  }
  return out;
}

/** The dark appearance for a light stylesheet, to append to it. */
export function darkTwin(css: string): string {
  return `\n@media (prefers-color-scheme:dark){${DARK_ROOT}${twins(parse(css).items).join("")}${DARK_EXTRA}}\n`;
}
