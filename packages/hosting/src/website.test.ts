import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials } from "@avs/core";
import { ceoPublish, edgeRules, staging, website } from "./website.js";

// The website deployment without a real upload.

const sh = (cwd: string, ...args: string[]) => {
  const p = spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8" });
  if (p.status !== 0) throw new Error(p.stderr);
};
const commit = (cwd: string, message: string) => sh(cwd, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", message);
const files = (dir: string, root = dir): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p, root) : [relative(root, p)];
});

describe("website", () => {
  let tmp: string;
  let site: string;
  let deploys: [string, string[]][];
  let purged: boolean[];
  const saved = { ...website };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "avs-web-"));
    site = join(tmp, "site");
    mkdirSync(join(site, "assets"), { recursive: true });
    writeFileSync(join(site, "index.html"), '<html><body><h1>Example</h1><a href="de.html">DE</a></body></html>');
    writeFileSync(join(site, "de.html"), "<html><body>Check offers</body></html>");
    writeFileSync(join(site, "assets", "site.css"), "body{}");
    writeFileSync(join(site, "README.md"), "internal");
    mkdirSync(join(site, ".agents", "skills", "tool"), { recursive: true }); // a tool in the work folder
    writeFileSync(join(site, ".agents", "skills", "tool", "SKILL.md"), "internal");
    writeFileSync(join(site, ".note.txt"), "internal");
    sh(site, "git", "init", "-q");
    sh(site, "git", "add", "-A");
    sh(site, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "start");
    const cfg = JSON.parse(readFileSync(website.configFile, "utf8"));
    cfg.repo = site;
    writeFileSync(join(tmp, "website.json"), JSON.stringify(cfg));
    website.configFile = join(tmp, "website.json");
    purged = [];
    website.purgeCache = async () => {
      purged.push(true);
    };
    deploys = [];
    website.deploy = async (directory, branch) => {
      deploys.push([branch, files(directory).sort()]);
      return `https://${branch}.studio-website.pages.dev`;
    };
    website.productionBranch = async () => "main";
  });

  afterEach(() => {
    Object.assign(website, saved);
    vi.restoreAllMocks();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("stylesheets and scripts get a version from their content, so browsers drop old copies", () => {
    mkdirSync(join(site, "de"), { recursive: true });
    writeFileSync(join(site, "assets", "app.js"), "console.log(1)");
    writeFileSync(
      join(site, "index.html"),
      '<html><head><link rel="stylesheet" href="/assets/site.css?v=old"><script src="assets/app.js" defer></script>' +
        '<script src="https://cdn.example.com/x.js"></script><link rel="icon" href="/assets/icon.png"></head>' +
        '<body><a href="/assets/site.css">raw</a></body></html>',
    );
    writeFileSync(join(site, "de", "index.html"), "<html><head><link rel='stylesheet' href='../assets/site.css#top'></head></html>");
    const first = staging(site);
    writeFileSync(join(site, "assets", "site.css"), "body{color:red}");
    const second = staging(site);
    try {
      const en = readFileSync(join(first, "index.html"), "utf8");
      const version = /href="\/assets\/site\.css\?v=([0-9a-f]{10})"/.exec(en)?.[1];
      expect(version).toBeTruthy();
      expect(en).toMatch(/src="assets\/app\.js\?v=[0-9a-f]{10}" defer/);
      expect(en).toContain('src="https://cdn.example.com/x.js"');
      expect(en).toContain('href="/assets/icon.png"');
      expect(en).toContain('<a href="/assets/site.css">');
      expect(readFileSync(join(first, "de", "index.html"), "utf8")).toContain(`href='../assets/site.css?v=${version}#top'`);
      expect(readFileSync(join(second, "index.html"), "utf8")).not.toContain(`site.css?v=${version}`);
      expect(readFileSync(join(site, "index.html"), "utf8")).toContain("site.css?v=old"); // the work folder stays as it is
    } finally {
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
    }
  });

  it("preview and live publish only web files", async () => {
    let [ok, text] = await ceoPublish("preview");
    expect(ok, text).toBe(true);
    expect(deploys[0]).toEqual(["ceo-vorschau", ["assets/site.css", "de.html", "index.html"]]);
    [ok, text] = await ceoPublish("live");
    expect(ok, text).toBe(true);
    expect(deploys[1][0]).toBe("main");
    expect(text).toContain("live");
    expect(purged).toEqual([true]); // after the go-live the cache is purged
    expect(text).not.toContain("linger");
    website.purgeCache = saved.purgeCache; // without a token: the go-live still runs, with an honest remark
    vi.spyOn(credentials, "get").mockImplementation(() => null);
    [ok, text] = await ceoPublish("live");
    expect(ok, text).toBe(true);
    expect(text).toContain("Cache not purged");
  });

  it("a preview takes nested folders of the commit over", async () => {
    mkdirSync(join(site, "guide", "de"), { recursive: true });
    writeFileSync(join(site, "guide", "de", "index.html"), "<html>Guide</html>");
    sh(site, "git", "add", "-A");
    commit(site, "guide");
    const [ok, text] = await ceoPublish("preview");
    expect(ok, text).toBe(true);
    expect(deploys[0][1]).toContain("guide/de/index.html");
  });

  it("a committed link is refused instead of followed", async () => {
    symlinkSync("../outside", join(site, "link"));
    sh(site, "git", "add", "-A");
    commit(site, "link");
    const [ok, text] = await ceoPublish("preview");
    expect(ok).toBe(false);
    expect(text).toContain("unsafe entry");
    expect(existsSync(join(tmp, "..", "outside"))).toBe(false);
    expect(deploys).toEqual([]);
  });

  it("a dirty worktree uses only committed files", async () => {
    writeFileSync(join(site, "index.html"), "<html>half done</html>");
    writeFileSync(join(site, "extra.html"), "unversioned");
    const original = website.deploy;
    website.deploy = async (directory, branch) => {
      expect(readFileSync(join(directory, "index.html"), "utf8")).toContain("Example");
      expect(existsSync(join(directory, "extra.html"))).toBe(false);
      return original(directory, branch);
    };
    for (const mode of ["preview", "live"]) {
      const [ok, text] = await ceoPublish(mode);
      expect(ok, text).toBe(true);
    }
    expect(readFileSync(join(site, "index.html"), "utf8")).toBe("<html>half done</html>");
    expect(existsSync(join(site, "extra.html"))).toBe(true);
  });

  it("the page check blocks a broken page", async () => {
    writeFileSync(join(site, "index.html"), '<html><script src="https://cdn.example.com/x.js"></script></html>');
    commit(site, "foreign");
    const [ok, text] = await ceoPublish("live");
    expect(ok).toBe(false);
    expect(text).toContain("page check");
    expect(deploys).toEqual([]);
  });

  it("hidden paths are blocked and www redirects to the domain before the cache", async () => {
    const root = edgeRules(tmp, "site.example");
    expect(JSON.parse(readFileSync(join(tmp, "_routes.json"), "utf8")).include).toEqual(["/*"]);
    const m = await import(pathToFileURL(join(root, "functions", "_middleware.js")).href);
    const out: string[] = [];
    for (const p of ["/.agents/skills/tool/SKILL.md", "/.git/config", "/.well-known/security.txt", "/index.html", "/assets/site.css"]) {
      const r = await m.onRequest({ request: new Request("https://site.example" + p), next: async () => new Response("ok") });
      out.push(`${p} ${r.status}`);
    }
    expect(out).toEqual(["/.agents/skills/tool/SKILL.md 404", "/.git/config 404", "/.well-known/security.txt 200",
      "/index.html 200", "/assets/site.css 200"]);
    const www = await m.onRequest({ request: new Request("https://www.site.example/de/?a=1"), next: async () => new Response("ok") });
    expect([www.status, www.headers.get("location")]).toEqual([301, "https://site.example/de/?a=1"]);
    rmSync(root, { recursive: true, force: true });
    // after a move, the old domain and its www lead to the new one, path and query kept
    const moved = edgeRules(tmp, "new.example", ["old.example"]);
    const mm = await import(pathToFileURL(join(moved, "functions", "_middleware.js")).href + "?moved");
    for (const host of ["old.example", "www.old.example", "www.new.example"]) {
      const r = await mm.onRequest({ request: new Request(`https://${host}/log/?utm_source=x`), next: async () => new Response("ok") });
      expect([r.status, r.headers.get("location")]).toEqual([301, "https://new.example/log/?utm_source=x"]);
    }
    expect((await mm.onRequest({ request: new Request("https://new.example/"), next: async () => new Response("ok") })).status).toBe(200);
    rmSync(moved, { recursive: true, force: true });
  });
});
