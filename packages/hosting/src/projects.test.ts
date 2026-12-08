import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance, logger, paths } from "@avs/core";
import * as pages from "./project-pages.js";
import * as servers from "./project-servers.js";
import { companyProjects, projectAddress, projects } from "./projects.js";

const bwrapWorks = ["/usr/bin/bwrap", "/bin/bwrap"].some((b) => existsSync(b) && spawnSync(b, ["--ro-bind", "/", "/", "--unshare-pid", "true"]).status === 0);
const sandboxWorks = existsSync("/usr/bin/sandbox-exec") || bwrapWorks;
const realWrap = servers.serverSandbox.wrap;

// Own address per product and the servers of the company projects, without a real project.

const savedValues = instance.values;
const savedProjects = { ...companyProjects };
const savedPaths = { ...paths };

function git(repo: string, ...args: string[]) {
  const p = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  if (p.status !== 0) throw new Error(p.stderr);
}

afterEach(() => {
  instance.values = savedValues;
  Object.assign(companyProjects, savedProjects);
  Object.assign(paths, savedPaths);
});

describe("project pages", () => {
  let tmp: string;
  let repo: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "avs-pages-"));
    repo = join(tmp, "demo-app");
    mkdirSync(join(repo, "public", "app"), { recursive: true });
    writeFileSync(join(repo, "public", "index.html"), "<h1>Club</h1>");
    writeFileSync(join(repo, "public", "app", "index.html"), "App");
    writeFileSync(join(repo, "public", ".env"), "secret");
    writeFileSync(join(repo, "server.py"), "internal");
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "x");
    writeFileSync(join(repo, "public", "draft.html"), "not committed");
    companyProjects.root = () => tmp;
    companyProjects.projectFolders = () => [tmp, repo, join(repo, ".git")];
    instance.values = { ...savedValues, domain: "example.de" };
  });

  it("missing addresses are completed later, for company projects only", async () => {
    const created: string[] = [];
    const missing = await pages.followUp(async (n) => {
      created.push(n);
      return true;
    }, async () => false);
    expect([created, missing]).toEqual([["demo-app"], ["demo-app"]]);
    expect(await pages.followUp(async () => true, async () => true)).toEqual([]);
  });

  it("each project has its own address with committed public files only", () => {
    const found = pages.project("demo-app.example.de");
    expect(found).toBe(repo);
    expect(pages.file(repo, "/")).toEqual([Buffer.from("<h1>Club</h1>"), "text/html"]);
    expect(pages.file(repo, "/app/?x=1")[0]).toEqual(Buffer.from("App"));
    for (const p of ["/draft.html", "/../server.py", "/.env", "/%2e%2e/server.py", "/missing.html"]) {
      expect(pages.file(repo, p)[0], p).toBeNull();
    }
    for (const host of ["example.de", "zentrale.example.de", "demo-app.other.de", "demo-app", null]) {
      expect(pages.project(host), String(host)).toBeNull();
    }
    expect(projectAddress(repo)).toBe("https://demo-app.example.de");
  });
});

describe("addresses in Cloudflare", () => {
  beforeEach(() => {
    instance.values = { ...savedValues, domain: "example.de", hq_url: "https://hq.example.de" };
  });

  it("a new project gets a DNS name pointing where HQ points", async () => {
    const dns: Record<string, Record<string, unknown>[]> = { "hq.example.de": [{ type: "CNAME", content: "tunnel.example" }] };
    const created: unknown[] = [];
    const api: pages.CloudflareApi = async (method, path, data) => {
      if (path.startsWith("/zones?")) return { result: [{ id: "z1" }] };
      if (method === "GET") return { result: dns[path.split("name=")[1]] ?? [] };
      created.push(data);
      return { success: true };
    };
    expect(await pages.createDns("demo-app", api)).toBe(true);
    expect(created).toEqual([{ type: "CNAME", name: "demo-app", content: "tunnel.example", proxied: true, comment: "tpng project page" }]);
    dns["club.example.de"] = [{ type: "CNAME", content: "other" }];
    expect(await pages.createDns("club", api)).toBe(true); // an existing entry stays
    expect(created.length).toBe(1);
    delete dns["hq.example.de"];
    expect(await pages.createDns("new", api)).toBe(false);
  });

  it("the contact address forwards to the company mailbox once Cloudflare confirmed it", async () => {
    const rules: Record<string, unknown>[] = [];
    const targets: Record<string, unknown>[] = [{ email: "company@post.example", verified: null }];
    const created: Record<string, unknown>[] = [];
    const api: pages.CloudflareApi = async (method, path, data) => {
      if (path.startsWith("/zones?")) return { result: [{ id: "z1", account: { id: "a1" } }] };
      if (method === "POST") {
        created.push(data as Record<string, unknown>);
        return { success: true };
      }
      return { result: path.includes("rules") ? rules : targets };
    };
    expect(await pages.createMailRoute("club", "company@post.example", api)).toBe(false); // destination not confirmed yet
    targets[0].verified = "yes";
    expect(await pages.createMailRoute("club", "company@post.example", api)).toBe(true);
    expect(created[0].matchers).toEqual([{ type: "literal", field: "to", value: "club@example.de" }]);
    expect(created[0].actions).toEqual([{ type: "forward", value: ["company@post.example"] }]);
    rules.push({ matchers: created[0].matchers });
    expect(await pages.createMailRoute("club", "company@post.example", api)).toBe(true);
    expect(created.length).toBe(1);
  });
});

const SERVER = `const fs = require("fs"), path = require("path");
fs.appendFileSync(path.join(process.env.DATA_DIR, "starts.jsonl"), JSON.stringify(Object.fromEntries(
  ["PORT", "PUBLIC_URL", "APP_DB", "APP_ORIGIN", "APP_PASSWORD", "FOREIGN", "TMPDIR"].map((k) => [k, process.env[k] ?? null]))) + "\\n");
setTimeout(() => {}, 60000);
`;
const MANIFEST = { command: [process.execPath, "server.cjs"], cwd: "app",
  env: { APP_DB: "{data}/app.sqlite3", APP_ORIGIN: "{url}", APP_PASSWORD: "{secret:admin}", FOREIGN: "{secret:gmail}" } };

describe("project servers", () => {
  let tmp: string;
  let repo: string;
  let secret: servers.SecretSource;
  const commit = (text: string, manifest?: unknown) => {
    writeFileSync(join(repo, "state.txt"), text);
    if (manifest !== undefined) writeFileSync(join(repo, "server.json"), JSON.stringify(manifest));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", text);
  };
  const starts = async (n: number) => {
    const f = join(tmp, "data", "club", "starts.jsonl");
    for (let i = 0; i < 100 && !(existsSync(f) && readFileSync(f, "utf8").trim().split("\n").length >= n); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "avs-project-servers-"));
    repo = join(tmp, "projects", "club");
    mkdirSync(join(repo, "app"), { recursive: true });
    writeFileSync(join(repo, "app", "server.cjs"), SERVER);
    mkdirSync(join(repo, "public"));
    writeFileSync(join(repo, "public", "index.html"), "<h1>Club</h1>");
    git(repo, "init", "-q");
    commit("one");
    paths.state = join(tmp, "state");
    paths.logs = join(tmp, "logs");
    mkdirSync(paths.state);
    mkdirSync(paths.logs);
    instance.values = { ...savedValues, domain: "example.de", folders: { data: join(tmp, "data") },
      project_secrets: { club: { admin: "avs-club-test" } }, redirects: { old: "club", retired: "/" } };
    companyProjects.root = () => join(tmp, "projects");
    companyProjects.projectFolders = () => [join(tmp, "projects"), repo];
    // where this machine has no working sandbox (Linux without user namespaces) the manager is tested without one;
    // the sandboxes have tests of their own
    if (!sandboxWorks) servers.serverSandbox.wrap = (command) => command;
    secret = (name, key) => (instance.values.project_secrets?.[name]?.[key] ? "fake-" + key : "");
  });

  afterEach(async () => {
    servers.serverSandbox.wrap = realWrap;
    await servers.stopAll();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("no committed server.json, no server", async () => {
    writeFileSync(join(repo, "server.json"), JSON.stringify(MANIFEST)); // not committed
    await servers.round(projects(), secret);
    expect(servers.target("club")).toBeNull();
  });

  it("starts with data folder, address and only the assigned secrets", async () => {
    commit("server", MANIFEST);
    await servers.round(projects(), secret);
    const start = (await starts(1))[0];
    const port = servers.target("club");
    expect(port).toBe(servers.FIRST_PORT);
    expect(start.PORT).toBe(String(port));
    expect(start.PUBLIC_URL).toBe("https://club.example.de");
    expect(start.APP_ORIGIN).toBe("https://club.example.de");
    expect(start.APP_DB).toBe(join(tmp, "data", "club", "app.sqlite3"));
    expect(start.APP_PASSWORD).toBe("fake-admin");
    expect(start.FOREIGN, "a project gets only keys the company assigned to it").toBe("");
  });

  it("a new commit restarts, a removed manifest stops", async () => {
    commit("server", MANIFEST);
    await servers.round(projects(), secret);
    await starts(1);
    await servers.round(projects(), secret);
    expect((await starts(1)).length, "no restart without a new commit").toBe(1);
    commit("two");
    await servers.round(projects(), secret);
    expect((await starts(2)).length).toBe(2);
    git(repo, "rm", "-q", "server.json");
    git(repo, "commit", "-q", "-m", "without server");
    await servers.round(projects(), secret);
    expect(servers.target("club")).toBeNull();
  });

  it("a server left over from a restart is ended before a new start", async () => {
    commit("server", MANIFEST);
    await servers.round(projects(), secret);
    await starts(1);
    const old = servers.SERVERS.get("club")!; // the service restarts and forgets its servers
    servers.SERVERS.delete("club");
    await servers.round(projects(), secret);
    expect((await starts(2)).length).toBe(2);
    for (let i = 0; i < 50 && !old.exited; i++) await new Promise((r) => setTimeout(r, 50));
    expect(old.exited, "the old server has ended").toBe(true);
    expect(JSON.parse(readFileSync(join(paths.state, "project_servers.json"), "utf8")).club).toBe(servers.SERVERS.get("club")!.proc!.pid);
  });

  it("a cwd outside the project is refused", async () => {
    commit("server", { ...MANIFEST, cwd: "../.." });
    await servers.round(projects(), secret);
    expect(servers.target("club")).toBeNull();
  });

  it.skipIf(!existsSync("/usr/bin/sandbox-exec"))("a server reads only its project and writes only its data; the rest of the user folder is closed", () => {
    const home = join(tmp, "home");
    const project = join(home, "projects", "club");
    const data = join(home, "data", "club");
    for (const d of [project, data, join(home, "projects", "other")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, ".zshrc"), "");
    writeFileSync(join(home, "projects", "other", "notes.txt"), "");
    writeFileSync(join(project, "server.py"), "");
    const run = (script: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", servers.serverProfile(project, data, home), "/bin/sh", "-c", script],
      { encoding: "utf8" }).status;
    expect(run(`cat "${project}/server.py"`), "its own project").toBe(0);
    expect(run(`touch "${data}/db" && cat "${data}/db"`), "its data folder").toBe(0);
    expect(run(`cat "${home}/.zshrc"`), "the user folder").not.toBe(0);
    expect(run(`cat "${home}/projects/other/notes.txt"`), "another project").not.toBe(0);
    expect(run(`touch "${project}/x"`), "writing its own code").not.toBe(0);
    expect(run("/usr/bin/security list-keychains"), "the keychain").not.toBe(0);
    expect(run("/bin/launchctl list"), "starting programs outside").not.toBe(0);
  });

  it("on Linux bubblewrap hides the user folder and the installation, and gives back only the project and its data", () => {
    const home = join(tmp, "home");
    const project = join(tmp, "projects", "club");
    const data = join(tmp, "data", "club");
    for (const d of [home, join(home, ".npm"), project, data]) mkdirSync(d, { recursive: true });
    const args = servers.linuxSandbox(project, data, home, [tmp]).join(" ");
    const at = (s: string) => args.indexOf(s);
    expect(args).toMatch(/^--ro-bind \/ \/ /);
    expect(at(`--tmpfs ${realpathSync(home)}`)).toBeGreaterThan(0);
    expect(at(`--tmpfs ${realpathSync(tmp)}`)).toBeGreaterThan(0);
    // what comes back is mounted after the hiding, so it lies on top
    expect(at(`--ro-bind ${realpathSync(project)} ${realpathSync(project)}`)).toBeGreaterThan(at(`--tmpfs ${realpathSync(tmp)}`));
    expect(at(`--bind ${realpathSync(data)} ${realpathSync(data)}`)).toBeGreaterThan(at(`--tmpfs ${realpathSync(tmp)}`));
    expect(at(`--ro-bind ${realpathSync(join(home, ".npm"))}`)).toBeGreaterThan(at(`--tmpfs ${realpathSync(home)}`));
    expect(args).toContain("--unshare-pid");
    expect(args).toContain("--die-with-parent");
  });

  it.skipIf(!bwrapWorks)("on Linux a server reads only its project and writes only its data", () => {
    const home = join(tmp, "home");
    const project = join(tmp, "inst", "projects", "club");
    const data = join(tmp, "inst", "data", "club");
    for (const d of [home, project, data, join(tmp, "inst", "projects", "other"), join(tmp, "inst", "secrets")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, ".profile"), "");
    writeFileSync(join(tmp, "inst", "projects", "other", "notes.txt"), "");
    writeFileSync(join(tmp, "inst", "secrets", "openai"), "x");
    writeFileSync(join(project, "server.py"), "");
    const bwrap = ["/usr/bin/bwrap", "/bin/bwrap"].find(existsSync)!;
    const run = (script: string) => spawnSync(bwrap, [...servers.linuxSandbox(project, data, home, [join(tmp, "inst")]), "--", "/bin/sh", "-c", script],
      { encoding: "utf8" }).status;
    expect(run(`cat "${project}/server.py"`), "its own project").toBe(0);
    expect(run(`touch "${data}/db" && cat "${data}/db"`), "its data folder").toBe(0);
    expect(run(`cat "${home}/.profile"`), "the user folder").not.toBe(0);
    expect(run(`cat "${tmp}/inst/projects/other/notes.txt"`), "another project").not.toBe(0);
    expect(run(`cat "${tmp}/inst/secrets/openai"`), "the vault").not.toBe(0);
    expect(run(`touch "${project}/x"`), "writing its own code").not.toBe(0);
    // its own process namespace: a handful of processes, and the test's own process is not among them
    expect(run(`[ $(ls /proc | grep -cE '^[0-9]+$') -le 8 ] && [ ! -e /proc/${process.pid}/cmdline ] || [ ${process.pid} -le 8 ]`),
      "only its own processes").toBe(0);
  });

  it("without a sandbox a server does not start, and says so once per commit", async () => {
    const saved = servers.serverSandbox.wrap;
    const savedLog = logger.log;
    const said: string[] = [];
    servers.serverSandbox.wrap = () => null;
    logger.log = (m) => void said.push(m);
    try {
      commit("server", MANIFEST);
      await servers.round(projects(), secret);
      await servers.round(projects(), secret);
      expect(servers.target("club")).toBeNull();
      expect(said.filter((m) => m.includes("no sandbox on this system"))).toHaveLength(1);
    } finally {
      servers.serverSandbox.wrap = saved;
      logger.log = savedLog;
    }
  });

  it("the started server runs in its sandbox with its temporary files in the data folder", async () => {
    let wrapped: string[] = [];
    const saved = servers.serverSandbox.wrap;
    servers.serverSandbox.wrap = (command, project, data) => {
      wrapped = [project, data];
      return command;
    };
    try {
      commit("server", MANIFEST);
      await servers.round(projects(), secret);
      const start = (await starts(1))[0];
      expect(wrapped).toEqual([repo, join(tmp, "data", "club")]);
      expect(start.TMPDIR).toBe(join(tmp, "data", "club", ".tmp"));
    } finally {
      servers.serverSandbox.wrap = saved;
    }
  });

  it("each project keeps its port", () => {
    expect([servers.port("a"), servers.port("b"), servers.port("a")]).toEqual([8800, 8801, 8800]);
  });

  describe("passing requests on", () => {
    let pagesServer: Server;
    const inquiry = (host: string, method = "GET", path = "/", body?: string) => new Promise<[number, Record<string, unknown>, Buffer]>(
      (resolve, reject) => {
        const port = (pagesServer.address() as AddressInfo).port;
        const r = request({ host: "127.0.0.1", port, method, path, headers: { Host: host } }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve([res.statusCode ?? 0, res.headers, Buffer.concat(chunks)]));
        });
        r.on("error", reject);
        r.end(body);
      });

    beforeEach(async () => {
      pagesServer = pages.pagesServer();
      await new Promise<void>((r) => pagesServer.listen(0, "127.0.0.1", () => r()));
    });
    afterEach(() => new Promise<void>((r) => pagesServer.close(() => r())));

    it("static pages without a server, and reading only", async () => {
      expect((await inquiry("club.example.de"))[2].toString()).toBe("<h1>Club</h1>");
      expect((await inquiry("club.example.de", "POST", "/", "x"))[0]).toBe(405);
    });

    it("requests go to the project server", async () => {
      const echo = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.stringify({ method: req.method, path: req.url, host: req.headers.host,
            proto: req.headers["x-forwarded-proto"], body: Buffer.concat(chunks).toString() });
          res.writeHead(201, { "Content-Type": "application/json", "Set-Cookie": "s=1; Secure" });
          res.end(body);
        });
      });
      await new Promise<void>((r) => echo.listen(0, "127.0.0.1", () => r()));
      const s = new servers.Server("club", repo);
      s.proc = {} as never;
      s.port = (echo.address() as AddressInfo).port;
      servers.SERVERS.set("club", s);
      const [status, head, content] = await inquiry("club.example.de", "POST", "/api/visit?x=1", '{"points": 10}');
      const reply = JSON.parse(content.toString());
      expect(status).toBe(201);
      expect(head["set-cookie"]).toEqual(["s=1; Secure"]);
      expect([reply.method, reply.path, reply.host, reply.proto, reply.body])
        .toEqual(["POST", "/api/visit?x=1", "club.example.de", "https", '{"points": 10}']);
      await new Promise<void>((r) => echo.close(() => r()));
      expect((await inquiry("club.example.de"))[0]).toBe(502);
      servers.SERVERS.delete("club");
    });

    it("an old address redirects", async () => {
      const [status, head] = await inquiry("old.example.de", "GET", "/menu?guest=1");
      expect([status, head.location]).toEqual([301, "https://club.example.de/menu?guest=1"]);
      // a retired project's address goes to the main website's page, whatever was asked for
      const [code, to] = await inquiry("retired.example.de", "GET", "/en/checkout");
      expect([code, to.location]).toEqual([301, "https://example.de/"]);
    });
  });
});
