// launchd files (XML property lists) for the values a service needs: dictionaries, lists, text, numbers, yes/no.

export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function write(v: PlistValue, indent: string): string {
  if (typeof v === "string") return `${indent}<string>${escape(v)}</string>`;
  if (typeof v === "boolean") return `${indent}<${v}/>`;
  if (typeof v === "number") return Number.isInteger(v) ? `${indent}<integer>${v}</integer>` : `${indent}<real>${v}</real>`;
  if (Array.isArray(v)) return [`${indent}<array>`, ...v.map((x) => write(x, indent + "\t")), `${indent}</array>`].join("\n");
  // keys sorted like Python's plistlib, so a file written by either looks the same
  const keys = Object.keys(v).sort();
  return [`${indent}<dict>`, ...keys.flatMap((k) => [`${indent}\t<key>${escape(k)}</key>`, write(v[k], indent + "\t")]), `${indent}</dict>`].join("\n");
}

export function toPlist(v: PlistValue): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0">\n${write(v, "")}\n</plist>\n`;
}

/** Reads what toPlist (or Python's plistlib) writes. Throws on anything else. */
export function parsePlist(xml: string): PlistValue {
  const tokens = [...xml.replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->/g, "")
    .matchAll(/<(\/?)(\w+)[^>]*?(\/?)>|([^<]+)/g)].filter((m) => m[4] === undefined || m[4].trim() !== "");
  let i = 0;
  const next = () => {
    const t = tokens[i++];
    if (!t) throw new Error("the launchd file ends too early");
    return t;
  };
  const text = (tag: string): string => {
    const t = next();
    if (t[1] === "/" && t[2] === tag) return "";
    const close = next();
    if (close[1] !== "/" || close[2] !== tag) throw new Error(`<${tag}> is not closed`);
    return unescape(t[4] ?? "");
  };
  const value = (): PlistValue => {
    const t = next();
    if (t[4] !== undefined) throw new Error("text outside of a value");
    const tag = t[2];
    if (t[3] === "/") {
      if (tag === "true" || tag === "false") return tag === "true";
      if (tag === "string") return "";
      if (tag === "array") return [];
      if (tag === "dict") return {};
      throw new Error(`unknown <${tag}/>`);
    }
    if (tag === "string") return text("string");
    if (tag === "integer" || tag === "real") return Number(text(tag));
    if (tag === "array") {
      const out: PlistValue[] = [];
      while (!(tokens[i]?.[1] === "/" && tokens[i]?.[2] === "array")) out.push(value());
      i++;
      return out;
    }
    if (tag === "dict") {
      const out: Record<string, PlistValue> = {};
      while (!(tokens[i]?.[1] === "/" && tokens[i]?.[2] === "dict")) {
        const k = next();
        if (k[2] !== "key") throw new Error("a dictionary entry without <key>");
        out[text("key")] = value();
      }
      i++;
      return out;
    }
    throw new Error(`unknown <${tag}>`);
  };
  const open = next();
  if (open[2] !== "plist") throw new Error("not a launchd file");
  return value();
}
