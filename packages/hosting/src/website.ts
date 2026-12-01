import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { addDays, credentials, expandHome, localDate, now, paths } from "@avs/core";
import { websiteConfig, type WebsiteConfig } from "@avs/shared";
import { siteCheck } from "./site-check.js";

/**
 * The website: the agents change the website repository and commit; the shell checks the committed state and
 * publishes it, as a preview under pages.dev or live. Only web files are published (config/website.json). The
 * Cloudflare token may only edit Pages and never reaches an agent. The fixed page check runs before every deployment.
 */

const WRANGLER = "wrangler@4.151.1"; // pinned, at least two weeks old
/** The preview branch; its address is the one the installation already uses. */
export const PREVIEW_BRANCH = "ceo-vorschau";

/**
 * Edge rules, run before the cache: the www host and every old domain of the website (old_domains in website.json,
 * with their www) redirect to the domain itself, path and query kept, so the site exists at one address only. Hidden paths answer 404 except /.well-known/: Pages kept files from hidden tool folders in the domain's own cache
 * (s-maxage) for up to a week despite a clean deployment, which purging the zone does not reach.
 */
function edgeRulesJs(domain: string, oldDomains: string[] = []): string {
  const away = ["www." + domain, ...oldDomains.flatMap((d) => [d, "www." + d])];
  return `const AWAY = new Set(${JSON.stringify(away)});
const HOME = ${JSON.stringify("https://" + domain)};
export async function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (AWAY.has(url.hostname)) return Response.redirect(HOME + url.pathname + url.search, 301);
  if (/\\/\\.(?!well-known\\/)/.test(url.pathname)) {
    return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  }
  return next();
}
`;
}

/** The website's settings and its connections to Cloudflare; tests replace them. */
export const website = {
  configFile: join(paths.config, "website.json"),

  config(): WebsiteConfig {
    return websiteConfig.parse(JSON.parse(readFileSync(website.configFile, "utf8")));
  },

  /** Uploads a folder to Cloudflare Pages. Returns the deployment's address. */
  async deploy(directory: string, branch: string): Promise<string> {
    const token = credentials.get("cloudflare-pages");
    if (!token) throw new Error(credentials.setupHint("cloudflare-pages"));
    const c = website.config();
    const root = edgeRules(directory, c.domain, c.old_domains ?? []);
    let p;
    try {
      p = spawnSync("npx", ["--yes", WRANGLER, "pages", "deploy", resolve(directory), "--project-name", c.project, "--branch", branch,
        "--commit-dirty=true"], { encoding: "utf8", env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: c.account_id },
        timeout: 600_000, cwd: root });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    const output = ((p.stdout ?? "") + (p.stderr ?? "")).replaceAll(token, "***"); // never the token in logs
    const urls = output.match(/https:\/\/[a-z0-9.-]+\.pages\.dev/g) ?? [];
    if (p.status !== 0 || !urls.length) throw new Error(`deployment failed: ${output.slice(-400)}`);
    return urls[urls.length - 1];
  },

  /** Zone access: only read the zone, read numbers, purge the cache. */
  async zoneApi(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const token = credentials.get("cloudflare-zone");
    if (!token) throw new Error(credentials.setupHint("cloudflare-zone"));
    const r = await fetch("https://api.cloudflare.com/client/v4" + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, signal: AbortSignal.timeout(30_000) });
    const out = (await r.json()) as Record<string, unknown>;
    if (Array.isArray(out.errors) && out.errors.length) throw new Error(`Cloudflare reports: ${JSON.stringify(out.errors).slice(0, 200)}`);
    if (!r.ok) throw new Error(`Cloudflare answers ${r.status}`);
    return out;
  },

  /** Purges the zone's cache after every go-live, so old files do not linger for up to a week. */
  async purgeCache(): Promise<void> {
    await website.zoneApi("POST", `/zones/${await zoneId()}/purge_cache`, { purge_everything: true });
  },

  /** [day, page views, distinct visitors] of the last days according to Cloudflare, machines included. Read only. */
  async visitors(days = 7): Promise<[string, number, number][]> {
    const today = now();
    const question = { query: "query($z:String!,$since:Date!,$until:Date!){viewer{zones(filter:{zoneTag:$z})"
      + "{httpRequests1dGroups(filter:{date_geq:$since,date_leq:$until},limit:31,orderBy:[date_ASC])"
      + "{dimensions{date} sum{pageViews} uniq{uniques}}}}}",
    variables: { z: await zoneId(), since: localDate(addDays(today, -days)), until: localDate(today) } };
    const data = ((await website.zoneApi("POST", "/graphql", question)).data ?? {}) as { viewer?: { zones?: Record<string, unknown>[] } };
    const zones = data.viewer?.zones ?? [{}];
    const groups = (zones[0]?.httpRequests1dGroups ?? []) as { dimensions: { date: string }; sum: { pageViews: number }; uniq: { uniques: number } }[];
    return groups.map((r) => [r.dimensions.date, Math.trunc(r.sum.pageViews), Math.trunc(r.uniq.uniques)]);
  },

  /** Page loads (HTML requests from visitors, bots included) per host of the domain over the last days. Read only. */
  async visitsByHost(days = 7): Promise<Record<string, number>> {
    const until = now();
    const question = { query: "query($z:String!,$a:Time!,$b:Time!){viewer{zones(filter:{zoneTag:$z}){httpRequestsAdaptiveGroups("
      + "filter:{datetime_geq:$a,datetime_lt:$b,requestSource:\"eyeball\",edgeResponseContentTypeName:\"html\"},limit:200,"
      + "orderBy:[count_DESC]){count dimensions{clientRequestHTTPHost}}}}}",
    variables: { z: await zoneId(), a: addDays(until, -days).toISOString(), b: until.toISOString() } };
    const data = ((await website.zoneApi("POST", "/graphql", question)).data ?? {}) as { viewer?: { zones?: Record<string, unknown>[] } };
    const groups = ((data.viewer?.zones ?? [{}])[0]?.httpRequestsAdaptiveGroups ?? []) as { count: number; dimensions: { clientRequestHTTPHost: string } }[];
    const out: Record<string, number> = {};
    for (const g of groups) {
      const host = g.dimensions.clientRequestHTTPHost.toLowerCase().replace(/:\d+$/, "");
      out[host] = (out[host] ?? 0) + Math.trunc(g.count);
    }
    return out;
  },

  async productionBranch(): Promise<string> {
    const c = website.config();
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${c.account_id}/pages/projects/${c.project}`, {
      headers: { Authorization: "Bearer " + (credentials.get("cloudflare-pages") ?? "") }, signal: AbortSignal.timeout(30_000) });
    return ((await r.json()) as { result: { production_branch: string } }).result.production_branch;
  },
};

async function zoneId(): Promise<string> {
  const domain = website.config().domain;
  const result = (await website.zoneApi("GET", "/zones?name=" + domain)).result as { id: string }[];
  if (!result?.length) throw new Error(`The zone ${domain} is not visible with the read access.`);
  return result[0].id;
}

export const repo = (): string => expandHome(website.config().repo);

const git = (...args: string[]) => spawnSync("git", ["-C", repo(), ...args], { encoding: "utf8" });

/** Relative paths of all files that may go onto the website. */
export function publishable(root: string): string[] {
  const c = website.config();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const rel = normalize(relative(root, full));
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        // hidden folders and files are tools, never website
        if ((!name.startsWith(".") || name === ".well-known") && !c.do_not_publish.includes(rel)) walk(full);
        continue;
      }
      if (c.do_not_publish.includes(rel) || name.startsWith(".") || stat.isSymbolicLink()) continue;
      if (c.allowed_endings.includes(extname(name).toLowerCase()) || (c.allowed_files_without_ending ?? []).includes(name)) files.push(rel);
    }
  };
  walk(root);
  return files.sort();
}

/** Copies only publishable files into a fresh folder and versions the pages' stylesheets and scripts. */
export function staging(source: string): string {
  const out = mkdtempSync(join(tmpdir(), "avs-site-"));
  const files = publishable(source);
  for (const rel of files) {
    mkdirSync(dirname(join(out, rel)), { recursive: true });
    copyFileSync(join(source, rel), join(out, rel));
  }
  versionAssets(out, files.filter((rel) => extname(rel).toLowerCase() === ".html"));
  return out;
}

const ASSET_TAG = /<(?:link|script)\b[^>]*>/gi;
const ASSET_ATTR = /(\s(?:href|src)\s*=\s*)(["'])([^"']*)\2/i;

/**
 * Points every local stylesheet and script in the given pages at "?v=" plus a hash of its content.
 * Websites often cache assets for a year; without a version that follows the content, browsers that
 * visited once keep an old stylesheet and show new pages unstyled.
 */
export function versionAssets(root: string, pages: string[]): void {
  const hashes = new Map<string, string | null>();
  const versionOf = (file: string): string | null => {
    if (!hashes.has(file)) {
      let hash: string | null;
      try {
        hash = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 10);
      } catch {
        hash = null; // missing file: the page check reports it
      }
      hashes.set(file, hash);
    }
    return hashes.get(file) ?? null;
  };
  for (const page of pages) {
    const full = join(root, page);
    const html = readFileSync(full, "utf8");
    const next = html.replace(ASSET_TAG, (tag) =>
      tag.replace(ASSET_ATTR, (whole, before: string, quote: string, value: string) => {
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return whole; // other hosts and data: stay as they are
        const [pathAndQuery, fragment] = value.split("#", 2);
        const path = pathAndQuery.split("?", 1)[0];
        if (!/\.(?:css|js|mjs)$/i.test(path)) return whole;
        const file = resolve(path.startsWith("/") ? join(root, path) : join(root, dirname(page), path));
        if (relative(root, file).startsWith("..")) return whole;
        const hash = versionOf(file);
        if (!hash) return whole;
        return `${before}${quote}${path}?v=${hash}${fragment === undefined ? "" : "#" + fragment}${quote}`;
      }),
    );
    if (next !== html) writeFileSync(full, next);
  }
}

/** Writes _routes.json into the website folder and the edge rules into their own folder; returns that folder. */
export function edgeRules(directory: string, domain: string, oldDomains: string[] = []): string {
  writeFileSync(join(directory, "_routes.json"), JSON.stringify({ version: 1, include: ["/*"], exclude: ["/.well-known/*"] }));
  const root = mkdtempSync(join(tmpdir(), "avs-site-fn-"));
  mkdirSync(join(root, "functions"));
  writeFileSync(join(root, "functions", "_middleware.js"), edgeRulesJs(domain, oldDomains));
  return root;
}

/** Takes over only regular files of a commit; anything else (links, submodules) is refused. */
export function extractCommit(folder: string, commit: string, target: string): void {
  const listing = spawnSync("git", ["-C", folder, "ls-tree", "-r", "-z", "--full-tree", commit], { encoding: "utf8" });
  if (listing.status !== 0) throw new Error("the commit could not be listed");
  const entries = listing.stdout.split("\0").filter(Boolean).map((line) => {
    const [meta, path] = line.split("\t");
    const [mode, type, sha] = meta.split(" ");
    return { mode, type, sha, path };
  });
  for (const e of entries) {
    if (e.type !== "blob" || !["100644", "100755"].includes(e.mode) || e.path.startsWith("/") || e.path.split("/").includes("..")) {
      throw new Error(`unsafe entry in the website archive: ${e.path}`);
    }
  }
  for (const e of entries) {
    const blob = spawnSync("git", ["-C", folder, "cat-file", "blob", e.sha], { maxBuffer: 1 << 30 });
    if (blob.status !== 0) throw new Error(`file not readable: ${e.path}`);
    mkdirSync(dirname(join(target, e.path)), { recursive: true });
    writeFileSync(join(target, e.path), blob.stdout);
  }
}

/** Checks the committed state and publishes it. mode: "preview" or "live". Returns [ok, note]. */
export async function ceoPublish(mode: string): Promise<[boolean, string]> {
  const revision = git("rev-parse", "--verify", "HEAD^{commit}");
  if (revision.status !== 0) return [false, "Website not published: the commit could not be read."];
  const commit = revision.stdout.trim();
  const head = commit.slice(0, 12);
  let stage: string | null = null;
  let url: string;
  try {
    const source = mkdtempSync(join(tmpdir(), "avs-site-source-"));
    try {
      extractCommit(repo(), commit, source);
      stage = staging(source);
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
    const check = siteCheck(stage);
    if (!check.ok) return [false, `Website not published, page check failed: ${check.output.trim().slice(-600)}`];
    url = await website.deploy(stage, mode === "live" ? await website.productionBranch() : PREVIEW_BRANCH);
  } catch (e) {
    return [false, `Website not published: ${(e as Error).message}`];
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
  }
  if (mode === "live") {
    let rest = "";
    try {
      await website.purgeCache();
    } catch (e) {
      // a full cache must not hold up the go-live
      rest = ` Cache not purged (${String((e as Error).message).slice(0, 160)}); old requests may linger for up to 7 days.`;
    }
    return [true, `Website state ${head} is live at ${website.config().domain} (deployment ${url}).${rest}`];
  }
  return [true, `Preview of website state ${head}: ${url}`];
}

