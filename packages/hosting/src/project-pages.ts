import { spawnSync } from "node:child_process";
import { createServer, request as httpRequest, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { basename, dirname, extname, posix } from "node:path";
import { credentials, instance } from "@avs/core";
import { target } from "./project-servers.js";
import { companyProjects } from "./projects.js";

/**
 * Own address per product: every project the company creates is reachable right away at https://<folder name>.<domain>.
 * Only what is committed in the project under public/ is served; index.html is the start page. One service for all
 * projects, behind the Zentrale's tunnel (wildcard *.domain). If a project has a server.json in its last commit, the
 * address belongs to its server; this service passes every request on to it. Old addresses are redirected according
 * to "redirects" in instance.json (old-name -> new-name).
 */

export const PUBLIC_FOLDER = "public";
const AT_MOST = 20 * 1024 * 1024;
/** New addresses point to the same target as the Zentrale (its host from hq_url in instance.json), that is its tunnel. */
const templateHost = (domain: string): string => (instance.values.hq_url ? new URL(instance.values.hq_url).hostname : `hq.${domain}`);
const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers",
  "transfer-encoding", "upgrade", "content-length"]);
const TYPES: Record<string, string> = {
  ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/vnd.microsoft.icon",
  ".txt": "text/plain", ".xml": "application/xml", ".csv": "text/csv", ".md": "text/markdown", ".pdf": "application/pdf",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".map": "application/json",
};

export const mimeType = (path: string): string => TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";

export type CloudflareApi = (method: string, path: string, data?: unknown) => Promise<Record<string, unknown>>;

/** The Cloudflare API with the zone token from the keychain (it may change DNS of the company's domain). */
export const cloudflare: CloudflareApi = async (method, path, data) => {
  const token = spawnSync("security", ["find-generic-password", "-s", credentials.entry("cloudflare-zone"), "-w"], { encoding: "utf8" }).stdout.trim();
  const r = await fetch("https://api.cloudflare.com/client/v4" + path, { method, body: data ? JSON.stringify(data) : undefined,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, signal: AbortSignal.timeout(30_000) });
  return (await r.json()) as Record<string, unknown>;
};

type Rows = Record<string, unknown>[];
const result = (r: Record<string, unknown>) => (r.result ?? []) as Rows;

/** Creates name.<domain> in DNS with the same target as the Zentrale; true if the entry exists afterwards. */
export async function createDns(name: string, api: CloudflareApi = cloudflare): Promise<boolean> {
  const domain = instance.domain;
  const zone = result(await api("GET", `/zones?name=${domain}`))[0].id as string;
  if (result(await api("GET", `/zones/${zone}/dns_records?name=${name}.${domain}`)).length) return true; // an existing entry stays
  const template = result(await api("GET", `/zones/${zone}/dns_records?name=${templateHost(domain)}`));
  if (!template.length || template[0].type !== "CNAME") return false;
  const r = await api("POST", `/zones/${zone}/dns_records`, { type: "CNAME", name, content: template[0].content, proxied: true,
    comment: "tpng project page" });
  return Boolean(r.success);
}

/**
 * Contact address name@<domain>, forwarded to the company mailbox, one per product. True if it exists afterwards;
 * false as long as Cloudflare has not confirmed the mailbox as a destination.
 */
export async function createMailRoute(name: string, goal: string | null | undefined, api: CloudflareApi = cloudflare): Promise<boolean> {
  if (!goal) return false;
  const domain = instance.domain;
  const zone = result(await api("GET", `/zones?name=${domain}`))[0] as { id: string; account: { id: string } };
  const address = `${name}@${domain}`;
  const rules = result(await api("GET", `/zones/${zone.id}/email/routing/rules?per_page=100`));
  if (rules.some((r) => ((r.matchers ?? []) as Rows).some((m) => m.value === address))) return true;
  const targets = result(await api("GET", `/accounts/${zone.account.id}/email/routing/addresses`));
  if (!targets.some((z) => String(z.email).toLowerCase() === goal.toLowerCase() && z.verified)) return false;
  const r = await api("POST", `/zones/${zone.id}/email/routing/rules`, { name: `tpng ${name}`, enabled: true,
    matchers: [{ type: "literal", field: "to", value: address }], actions: [{ type: "forward", value: [goal] }] });
  return Boolean(r.success);
}

/** Project folder for the host name, only for projects the shell created for the company. */
export function project(host: string | null | undefined): string | null {
  const name = (host ?? "").split(":")[0].toLowerCase();
  const domain = instance.domain;
  if (!name.endsWith("." + domain)) return null;
  const short = name.slice(0, -domain.length - 1);
  return companyProjects.projectFolders().find((o) => basename(o) === short && dirname(o) === companyProjects.root()) ?? null;
}

/** Content of the file from the last commit under public/, or null. Subfolders serve their index.html. */
export function file(repo: string, path: string): [Buffer | null, string | null] {
  const parts = posix.normalize("/" + path.split("?")[0].split("#")[0]).split("/").filter(Boolean);
  if (parts.some((t) => t.startsWith("."))) return [null, null];
  let goal = [PUBLIC_FOLDER, ...parts].join("/");
  const kind = spawnSync("git", ["-C", repo, "cat-file", "-t", "HEAD:" + goal], { encoding: "utf8" }).stdout.trim();
  if (kind === "tree" || !parts.length) goal += "/index.html";
  const p = spawnSync("git", ["-C", repo, "cat-file", "blob", "HEAD:" + goal], { maxBuffer: AT_MOST * 2 });
  if (p.status || p.stdout.length > AT_MOST) return [null, null];
  return [p.stdout, mimeType(goal)];
}

/** Where a request to an old address goes, or null. */
export function redirect(host: string | null | undefined, url = "/"): string | null {
  const name = (host ?? "").split(":")[0].toLowerCase();
  const domain = instance.domain;
  if (!name.endsWith("." + domain)) return null;
  const goal = instance.values.redirects?.[name.slice(0, -domain.length - 1)];
  if (!goal) return null;
  // a path ("/" or "/somewhere/") sends a retired project's address to that page of the main website
  return goal.startsWith("/") ? `https://${domain}${goal}` : `https://${goal}.${domain}${url}`;
}

function simple(req: IncomingMessage, res: ServerResponse, code: number, text: string, place?: string): void {
  const content = Buffer.from(text);
  const headers: Record<string, string | number> = { "Content-Type": "text/plain; charset=utf-8", "Content-Length": content.length };
  if (place) headers.Location = place;
  res.writeHead(code, headers);
  res.end(req.method === "HEAD" ? undefined : content);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** The request to the project server and its answer back, fully read (no websockets, no streams). */
async function passOn(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
  const length = Number(req.headers["content-length"] ?? 0);
  if (length > AT_MOST) return simple(req, res, 413, "Too large.");
  const body = length ? await readBody(req) : undefined;
  const head: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase()) && v !== undefined) head[k] = String(v);
  head["X-Forwarded-Proto"] = "https";
  head["X-Forwarded-For"] = String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "");
  if (body) head["Content-Length"] = String(body.length);
  let answer: { status: number; headers: [string, string][]; content: Buffer };
  try {
    answer = await new Promise((resolve, reject) => {
      const out = httpRequest({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: head, timeout: 60_000 }, (r) => {
        readBody(r).then((content) => {
          const headers: [string, string][] = [];
          for (let i = 0; i < r.rawHeaders.length; i += 2) headers.push([r.rawHeaders[i], r.rawHeaders[i + 1]]);
          resolve({ status: r.statusCode ?? 502, headers, content });
        }, reject);
      });
      out.on("error", reject);
      out.on("timeout", () => out.destroy(new Error("timeout")));
      out.end(body);
    });
  } catch {
    return simple(req, res, 502, "The server of this project is not answering right now.");
  }
  for (const [k, v] of answer.headers) if (!HOP.has(k.toLowerCase())) res.appendHeader(k, v);
  res.setHeader("Content-Length", answer.content.length);
  res.writeHead(answer.status);
  res.end(req.method === "HEAD" ? undefined : answer.content);
}

/** The request handler of the project pages. */
export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host;
  const goal = redirect(host, req.url ?? "/");
  if (goal) return simple(req, res, 301, `Moved to ${goal}`, goal);
  const repo = project(host);
  const port = repo ? target(basename(repo)) : null;
  if (port) return passOn(req, res, port);
  if (req.method !== "GET" && req.method !== "HEAD") return simple(req, res, 405, "Only pages for reading here.");
  let [content, mime] = repo ? file(repo, req.url ?? "/") : [null, null];
  let status = 200;
  if (content === null) {
    content = Buffer.from("Nothing here.");
    mime = "text/plain; charset=utf-8";
    status = 404;
  }
  if (mime!.startsWith("text/") && !mime!.includes("charset")) mime += "; charset=utf-8";
  res.writeHead(status, { "Content-Type": mime!, "Content-Length": content.length, "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache" });
  res.end(req.method === "GET" ? content : undefined);
}

export function pagesServer(): HttpServer {
  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) simple(req, res, 500, "Error.");
    });
  });
}

/**
 * Creates missing addresses and contact addresses for all of the company's projects, for example when Cloudflare
 * confirmed the mailbox only later. Returns the names where something is still missing.
 */
export async function followUp(dns: (name: string) => Promise<boolean>, mail: (name: string) => Promise<boolean>): Promise<string[]> {
  const missing: string[] = [];
  for (const o of companyProjects.projectFolders()) {
    if (dirname(o) !== companyProjects.root()) continue;
    try {
      if (!((await dns(basename(o))) && (await mail(basename(o))))) missing.push(basename(o));
    } catch {
      missing.push(basename(o));
    }
  }
  return missing;
}
