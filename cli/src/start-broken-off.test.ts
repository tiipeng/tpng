import { existsSync, mkdirSync, readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paths, resolvePath, serviceLabel, wantedServices } from "@avs/core";
import { ceoFiles } from "@avs/server/agents/ceo/settings";
import { toPlist } from "./plist.js";
import { machine } from "./neighbours.js";
import { HOMES } from "./runtimes.js";
import { launchd, plistPath, service } from "./services.js";
import { launch, makeCompany, setupOpen } from "./wizard.js";

// A start that breaks off leaves nothing running: the setup page still says the employee starts only when told to, HQ is
// not there yet, and tpng has to open the setup again.

let root: string;
/** The services launchd runs, and the one it refuses. */
let running: Set<string>;
let refused: string;
let attempts: string[];
const saved = { launchd: { ...launchd }, machine: { ...machine }, paths: { ...paths }, config: ceoFiles.config };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avs-broken-off-"));
  const home = join(root, "company");
  Object.assign(paths, { root, home, config: join(home, "config"), state: join(home, "state"), logs: join(home, "logs"), personal: join(root, "founder") });
  ceoFiles.config = join(home, "config", "ceo.json");
  Object.assign(machine, { portBusy: () => false, keychainUsed: () => false });
  running = new Set();
  attempts = [];
  refused = "";
  vi.stubGlobal("fetch", async () => Response.json({ name: "HQ", start_url: "/" }));
  vi.stubEnv("AVS_HQ_PORT", "18999");
  vi.stubEnv("AVS_HQ_KEY", "of-the-tests");
  // never this Mac's own launchd
  Object.assign(launchd, { agents: join(root, "LaunchAgents"), pause: () => undefined, run: ([what, , file = ""]: string[]) => {
    const name = wantedServices().find((n) => file.endsWith(`${serviceLabel(n)}.plist`));
    if (what === "bootstrap" && name) attempts.push(name);
    if (what === "bootstrap" && name === refused) return { status: 5, stderr: "Bootstrap failed: 5: Input/output error" };
    if (what === "bootstrap" && name) running.add(name);
    return { status: 0, stderr: "" };
  } });
  const run = launchd.run;
  launchd.run = (args) => {
    if (args[0] === "list") return { status: [...running].some((n) => args[1] === serviceLabel(n)) ? 0 : 1, stderr: "" };
    if (args[0] === "bootout") for (const n of [...running]) if (args[1].endsWith("/" + serviceLabel(n))) running.delete(n);
    return run(args);
  };
  makeCompany({ company: "Sample Bakery", what: "sourdough bread", jobs: ["mails"], runtime: "codex", detail: { describe: "orders" } });
  // signed in, with the welcome already written: no AI runs here
  mkdirSync(resolvePath(HOMES.codex), { recursive: true });
  writeFileSync(join(resolvePath(HOMES.codex), "auth.json"), "{}");
  mkdirSync(paths.state, { recursive: true });
  writeFileSync(join(paths.state, "welcome.json"), JSON.stringify({ greeting: "Hi", intros: {}, written: "2031-01-01T09:00:00Z", by: "prepared" }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Object.assign(launchd, saved.launchd);
  Object.assign(machine, saved.machine);
  Object.assign(paths, saved.paths);
  ceoFiles.config = saved.config;
  rmSync(root, { recursive: true, force: true });
});

it.each(["service", "watch", "hq", "backup"])("when launchd refuses %s, the services already started are stopped and the setup stays open", async (name) => {
  refused = name;
  await expect(launch(async () => undefined)).rejects.toThrow("Bootstrap failed: 5");
  expect([...running]).toEqual([]);
  expect(readdirSync(launchd.agents)).toEqual([]);
  expect(existsSync(join(root, "archive"))).toBe(true);
  expect(setupOpen()).toBe(true);

  // the next try starts everything
  refused = "";
  expect((await launch(async () => undefined)).zentrale).toBe("http://127.0.0.1:18999/signin?t=of-the-tests");
  expect(running).toEqual(new Set(wantedServices()));
  expect(setupOpen()).toBe(false);
});

it("does not remove an existing job or overwrite an older archive after a failed start", async () => {
  mkdirSync(launchd.agents, { recursive: true });
  const existing = plistPath(serviceLabel("backup"));
  writeFileSync(existing, toPlist(service("backup")));
  running.add("backup");
  const archive = join(root, "archive", "services");
  mkdirSync(archive, { recursive: true });
  const old = join(archive, serviceLabel("hq") + ".plist");
  writeFileSync(old, "from a previous attempt");
  refused = "hq";
  await expect(launch(async () => undefined)).rejects.toThrow("Bootstrap failed: 5");
  expect([...running]).toEqual(["backup"]);
  expect(readFileSync(existing, "utf8")).toBe(toPlist(service("backup")));
  expect(readFileSync(old, "utf8")).toBe("from a previous attempt");
});

it("does not leave a new worker behind after a file error", async () => {
  mkdirSync(plistPath(serviceLabel("hq")), { recursive: true });
  await expect(launch(async () => undefined)).rejects.toThrow();
  expect([...running]).toEqual([]);
  expect(existsSync(plistPath(serviceLabel("hq")))).toBe(true);
  expect(setupOpen()).toBe(true);
});

it.each(["unavailable", "wrong page"])("does not hand out an HQ link when the local HQ is %s", async (why) => {
  vi.stubGlobal("fetch", async () => why === "unavailable" ? new Response("", { status: 503 }) : new Response("unrelated page"));
  await expect(launch(async () => undefined)).rejects.toThrow(/HQ/);
  expect([...running]).toEqual([]);
  expect(setupOpen()).toBe(true);
});

it("keeps a previously unloaded backup file and restores its original state", async () => {
  mkdirSync(launchd.agents, { recursive: true });
  const file = plistPath(serviceLabel("backup"));
  const original = toPlist(service("backup"));
  writeFileSync(file, original);
  refused = "hq";
  await expect(launch(async () => undefined)).rejects.toThrow();
  expect(readFileSync(file, "utf8")).toBe(original);
  expect([...running]).toEqual([]);
});

it("waits for HQ before starting any company work, even on a second click", async () => {
  let probes = 0;
  vi.stubGlobal("fetch", async () => {
    probes++;
    expect(attempts).toEqual(["hq"]);
    return probes === 1 ? new Response("", { status: 503 }) : Response.json({ name: "HQ", start_url: "/" });
  });
  const [one, two] = await Promise.all([launch(async () => undefined), launch(async () => undefined)]);
  expect(one).toEqual(two);
  expect(probes).toBe(2);
  expect(attempts.at(-1)).toBe("service");
  expect(attempts).toHaveLength(wantedServices().length);
});

it("leaves an unrelated job and its file alone", async () => {
  mkdirSync(launchd.agents, { recursive: true });
  const file = plistPath(serviceLabel("watch"));
  writeFileSync(file, "unrecognised");
  running.add("watch");
  await expect(launch(async () => undefined)).rejects.toThrow();
  expect([...running]).toEqual(["watch"]);
  expect(readFileSync(file, "utf8")).toBe("unrecognised");
});

it("keeps an active job visible if launchd refuses to stop it", async () => {
  const run = launchd.run;
  launchd.run = (args) => args[0] === "bootout" && args[1].endsWith(".hq") ? { status: 1, stderr: "refused" } : run(args);
  refused = "service";
  await expect(launch(async () => undefined)).rejects.toThrow(/hq/);
  expect([...running]).toEqual(["hq"]);
  expect(existsSync(plistPath(serviceLabel("hq")))).toBe(true);
  expect(setupOpen()).toBe(true);
});

it("does not stop a job that another process loaded while our bootstrap failed", async () => {
  const run = launchd.run;
  refused = "watch";
  launchd.run = (args) => {
    if (args[0] === "bootstrap" && args[2].endsWith(".watch.plist")) running.add("watch");
    return run(args);
  };
  await expect(launch(async () => undefined)).rejects.toThrow();
  expect([...running]).toEqual(["watch"]);
  expect(existsSync(plistPath(serviceLabel("watch")))).toBe(true);
  expect(setupOpen()).toBe(true);
});

it("rejects a different site's manifest even when its name is HQ", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ name: "HQ", start_url: "/another-site" }));
  await expect(launch(async () => undefined)).rejects.toThrow(/HQ/);
  expect([...running]).toEqual([]);
  expect(setupOpen()).toBe(true);
});
