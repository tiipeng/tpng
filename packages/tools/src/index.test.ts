import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserMcp, browserProblem, browserScript, chromiumPath, browserReady, browserSteps, ensureBrowserTools, TOOL_FILES } from "./index.js";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the agents' browser helpers", () => {
  it("land in the tools folder the instructions name, and nothing is installed twice", () => {
    dir = mkdtempSync(join(tmpdir(), "tools-"));
    // Playwright and Chromium already there: only the helpers are written, nothing is downloaded
    mkdirSync(join(dir, "node_modules", "playwright"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "playwright", "package.json"), "{}");
    mkdirSync(join(dir, "browsers", "chromium-1"), { recursive: true });
    mkdirSync(join(browserMcp(dir), ".."), { recursive: true });
    writeFileSync(browserMcp(dir), "");
    const lines: string[] = [];
    ensureBrowserTools(dir, (l) => lines.push(l), () => undefined);
    for (const f of TOOL_FILES) expect(readFileSync(join(dir, f.name), "utf8")).toBe(readFileSync(f.source, "utf8"));
    expect(browserReady(dir)).toBe(true);
    expect(lines).toEqual([]);
  });

  it("installs only what is missing", () => {
    dir = mkdtempSync(join(tmpdir(), "tools-"));
    expect(browserSteps(dir).map(([cmd, args]) => cmd + " " + args.slice(-2).join(" "))).toEqual([
      "npm --no-fund playwright", process.execPath + " install chromium", "npm --no-fund @playwright/mcp@0.0.86"]);
    mkdirSync(join(dir, "node_modules", "playwright"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "playwright", "package.json"), "{}");
    expect(browserSteps(dir)).toHaveLength(2);
    expect(browserReady(dir)).toBe(false);
  });

  it("the company's browser on Linux locks its profile and sees neither the user folder nor the vault", () => {
    dir = mkdtempSync(join(tmpdir(), "tools-"));
    for (const n of ["chromium-9", "chromium-12"]) {
      mkdirSync(join(dir, "browsers", n, "chrome-linux64"), { recursive: true });
      writeFileSync(join(dir, "browsers", n, "chrome-linux64", "chrome"), "");
    }
    const chromium = chromiumPath(dir, "linux")!;
    expect(chromium).toBe(join(dir, "browsers", "chromium-12", "chrome-linux64", "chrome"));
    const cage = { chromium, profile: "/home/sam/t/browser/it's", hidden: ["/home/sam", "/home/sam/t/secrets"], readable: ["/home/sam/t/units"] };
    const text = browserScript(cage, true);
    expect(text).toContain("--tmpfs '/home/sam' --tmpfs '/home/sam/t/secrets' --ro-bind-try '/home/sam/t/units'");
    expect(text).toContain("flock -n 9");
    expect(text).toContain(`exec 9>'/home/sam/t/browser/it'\\''s.lock'`);
    // a block's copy of the sign-ins starts without the lock, and the cage lets it in
    expect(text).toContain(`case "$a" in --user-data-dir='/home/sam/t/browser/it'\\''s.copies'/*) copy=1;; esac`);
    expect(text).toContain(`--bind-try '/home/sam/t/browser/it'\\''s.copies' '/home/sam/t/browser/it'\\''s.copies'`);
    expect(browserScript(cage, false)).not.toContain("--no-sandbox"); // without the cage Chromium keeps its own sandbox
  });

  it("names the one command when Linux lacks Chromium's system libraries", () => {
    expect(browserProblem("/srv/tools", "chrome-headless-shell: error while loading shared libraries: libatk-1.0.so.0: cannot open"))
      .toBe("system libraries missing; in the terminal: sudo /srv/tools/node_modules/.bin/playwright install-deps chromium");
    expect(browserProblem("/srv/tools", "Error: Cannot find module 'playwright'\n    at x")).toBe("does not start: Error: Cannot find module 'playwright'");
  });
});
