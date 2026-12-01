import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, relative } from "node:path";

/**
 * Fixed page check for the website, independent of the agents' own checks: start page present, every HTML page
 * readable, internal links and files present, nothing is loaded from foreign servers (the page deliberately loads
 * nothing from outside). Returns the report and whether everything passed.
 */

/** Cloudflare Pages answers a link without an ending, like /imprint, from imprint.html. */
const servedByPages = (target: string) => existsSync(target) || (extname(target) === "" && existsSync(target + ".html"));

interface Refs {
  loads: string[];
  links: string[];
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
};

function references(html: string): Refs {
  const out: Refs = { loads: [], links: [] };
  for (const m of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g)) {
    const day = m[1].toLowerCase();
    const tag = m[2];
    const src = attr(tag, "src");
    if (["script", "img", "iframe", "source", "audio", "video"].includes(day) && src) out.loads.push(src);
    const href = attr(tag, "href");
    if (day === "link" && href) {
      (["stylesheet", "icon", "preload", "manifest"].includes(attr(tag, "rel") ?? "") ? out.loads : out.links).push(href);
    }
    if (day === "a" && href) out.links.push(href);
  }
  return out;
}

function htmlPages(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const p = join(folder, name);
    if (statSync(p).isDirectory()) return p.includes("/.git") ? [] : htmlPages(p);
    return name.endsWith(".html") ? [p] : [];
  });
}

const hasScheme = (ref: string) => /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(ref);

export function siteCheck(ws: string): { ok: boolean; output: string } {
  const lines: string[] = [];
  const failures: string[] = [];
  const check = (name: string, ok: boolean, detail = "") => {
    lines.push(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`);
    if (!ok) failures.push(name);
  };
  const localTarget = (page: string, rawRef: string): string | null => {
    const ref = rawRef.split("#")[0].split("?")[0];
    if (!ref) return null;
    const base = ref.startsWith("/") ? ws : dirname(page);
    let decoded = ref.replace(/^\/+/, "");
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // keep as written
    }
    const path = normalize(join(base, decoded));
    return (existsSync(path) && statSync(path).isDirectory()) || ref.endsWith("/") ? join(path, "index.html") : path;
  };
  check("start page", existsSync(join(ws, "index.html")) && statSync(join(ws, "index.html")).isFile());
  const pages = htmlPages(ws);
  const external: string[] = [];
  const broken: string[] = [];
  for (const page of pages) {
    let refs: Refs;
    try {
      refs = references(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(page)));
    } catch (e) {
      broken.push(`${relative(ws, page)} not readable: ${(e as Error).message}`);
      continue;
    }
    for (const ref of refs.loads) {
      if (/^https?:/i.test(ref) || ref.startsWith("//")) {
        external.push(`${relative(ws, page)} loads ${ref}`);
      } else if (!ref.startsWith("data:")) {
        const target = localTarget(page, ref);
        if (target && !existsSync(target)) broken.push(`${relative(ws, page)} → ${ref}`);
      }
    }
    for (const ref of refs.links) {
      if (hasScheme(ref) || ["#", "mailto:", "tel:", "//"].some((p) => ref.startsWith(p))) continue;
      const target = localTarget(page, ref);
      if (target && !servedByPages(target)) broken.push(`${relative(ws, page)} → ${ref}`);
    }
  }
  check("pages found", pages.length > 0, `${pages.length} HTML pages`);
  check("nothing from foreign servers", !external.length, external.slice(0, 5).join("; "));
  check("internal links and files present", !broken.length, broken.slice(0, 5).join("; "));
  lines.push(`RESULT: ${failures.length ? "not passed: " + failures.join(", ") : "passed"}`);
  return { ok: !failures.length, output: lines.join("\n") };
}
