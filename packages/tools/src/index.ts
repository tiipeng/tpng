import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Browser and screenshot helpers for agents. The service puts them into the installation's tools folder, next to
 * the shared Playwright and Chromium.
 */
export const TOOL_FILES = ["browser.cjs", "screenshot.cjs"].map((name) => ({
  name,
  source: fileURLToPath(new URL(`../files/${name}`, import.meta.url)),
}));

export * from "./chromium.js";

/** The browser connection of the agents (Playwright's MCP server), in its own folder: it brings its own Playwright. */
const MCP = "@playwright/mcp@0.0.86";
export const browserMcp = (folder: string): string => join(folder, "mcp", "node_modules", "@playwright", "mcp", "cli.js");

/** Whether the tools folder has Playwright and its Chromium. */
export function browserReady(folder: string): boolean {
  const browsers = join(folder, "browsers");
  return existsSync(join(folder, "node_modules", "playwright", "package.json"))
    && existsSync(browsers) && readdirSync(browsers).some((n) => n.startsWith("chromium"));
}

/** The commands that bring Playwright and its Chromium into the tools folder: what is there already is skipped. */
export function browserSteps(folder: string): [string, string[]][] {
  const steps: [string, string[]][] = [];
  if (!existsSync(join(folder, "node_modules", "playwright", "package.json"))) {
    steps.push(["npm", ["install", "--prefix", folder, "--no-save", "--no-audit", "--no-fund", "playwright"]]);
  }
  if (!browserReady(folder)) steps.push([process.execPath, [join(folder, "node_modules", "playwright", "cli.js"), "install", "chromium"]]);
  if (!existsSync(browserMcp(folder))) steps.push(["npm", ["install", "--prefix", join(folder, "mcp"), "--no-save", "--no-audit", "--no-fund", MCP]]);
  return steps;
}

let installing = false;

/**
 * The helpers in the tools folder, as the agents' instructions name them, and once Playwright with its Chromium (a
 * download, in the background). Returns at once; log hears how the installation went.
 */
export function ensureBrowserTools(folder: string, log: (line: string) => void, report: (s: BrowserState) => void = () => undefined): void {
  mkdirSync(join(folder, "mcp"), { recursive: true });
  for (const f of TOOL_FILES) {
    const goal = join(folder, f.name);
    const text = readFileSync(f.source, "utf8");
    if (!existsSync(goal) || readFileSync(goal, "utf8") !== text) writeFileSync(goal, text);
  }
  if (installing) return;
  if (!browserSteps(folder).length) return void browserCheck(folder).then(report);
  installing = true;
  report({ ok: false, text: "installing" });
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(folder, "browsers") };
  const steps = browserSteps(folder);
  const next = (): void => {
    const step = steps.shift();
    if (!step) {
      installing = false;
      log("Browser for the agents: Playwright and Chromium are in " + folder);
      void browserCheck(folder).then((r) => {
        if (!r.ok) log("Browser for the agents: " + r.text);
        report(r);
      });
      return;
    }
    const child = spawn(step[0], step[1], { cwd: folder, env, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr?.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-400)));
    child.on("error", (e) => {
      installing = false;
      log(`Browser for the agents: ${step[0]} could not start (${e.message})`);
      report({ ok: false, text: "installation failed" });
    });
    child.on("close", (code) => {
      if (code === 0) return next();
      installing = false;
      log(`Browser for the agents: ${step[0]} ${step[1][0]} failed (${code}): ${err.trim().split("\n").at(-1) ?? ""}`);
      report({ ok: false, text: "installation failed" });
    });
  };
  log("Browser for the agents: installing Playwright and Chromium in " + folder);
  next();
}

/** Whether the agents' Chromium runs, in words for HQ. */
export interface BrowserState {
  ok: boolean;
  text: string;
}

/** Starts Chromium once through browser.cjs, as an agent would. */
export function browserCheck(folder: string): Promise<BrowserState> {
  const script = `require(${JSON.stringify(join(folder, "browser.cjs"))}).launch().then((b) => b.close())`;
  return new Promise((done) => {
    const child = spawn(process.execPath, ["-e", script], { cwd: folder, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr?.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => done({ ok: false, text: `does not start: ${e.message}` }));
    child.on("close", (code) => done(code === 0 ? { ok: true, text: "ready" } : { ok: false, text: browserProblem(folder, err) }));
  });
}

/** The reason Chromium did not start, with the one command that fixes missing system libraries on Linux. */
export function browserProblem(folder: string, err: string): string {
  if (/error while loading shared libraries/.test(err)) {
    return `system libraries missing; in the terminal: sudo ${join(folder, "node_modules", ".bin", "playwright")} install-deps chromium`;
  }
  const line = err.split("\n").map((l) => l.trim()).find((l) => /Error|error/.test(l)) ?? err.trim().split("\n")[0] ?? "";
  return `does not start: ${line.slice(0, 160)}`;
}
