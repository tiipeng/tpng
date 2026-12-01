import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { folder } from "@avs/core";

/** The human uses a browser matching the agent's version; tests replace the process boundary. */
export const browserHandoffWorld = {
  profile: () => folder("signed_in_browser"),
  tools: () => folder("tools"),
  /** The agents' headless browser (the same path as in codex.ts, which maintenance may not change). */
  headless(): string | null {
    const shell = join(this.tools(), "browsers", "chromium_headless_shell-1248", "chrome-headless-shell-mac-arm64", "chrome-headless-shell");
    return existsSync(shell) ? shell : null;
  },
  candidates(): string[] {
    const roots = [join(this.tools(), "browsers"), join(this.tools(), "company", "browsers")];
    const installed = roots.flatMap((root) => existsSync(root)
      ? readdirSync(root).filter((name) => /^chromium-\d+$/.test(name)).map((name) => join(root, name)) : []);
    return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ...installed.flatMap((path) => {
      const root = join(path, "chrome-mac-arm64");
      return [join(root, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        join(root, "Chromium.app", "Contents", "MacOS", "Chromium")];
    })].filter((path) => existsSync(path));
  },
  version(path: string): string | null {
    const p = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 10_000 });
    return p.status === 0 ? /\b(\d+\.\d+\.\d+\.\d+)\b/.exec(p.stdout)?.[1] ?? null : null;
  },
  run(path: string, args: string[]): number {
    return spawnSync(path, args, { stdio: "inherit" }).status ?? 1;
  },
};

/** The local Chrome pid named by the profile lock, or null if ownership cannot be established. */
export function browserProfileOwner(): number | null {
  const profile = browserHandoffWorld.profile();
  let target: string;
  try {
    target = readlinkSync(join(profile, "SingletonLock"));
  } catch {
    return null;
  }
  const m = /^(.+)-(\d+)$/.exec(target);
  if (!m || m[1] !== hostname().split(".")[0]) return null;
  const pid = Number(m[2]);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
}

/** A lock left by a browser that is gone (a crash, a hard stop). */
function staleLock(): boolean {
  const pid = browserProfileOwner();
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export function browserProfileBusy(): boolean {
  const profile = browserHandoffWorld.profile();
  if (staleLock()) return false;
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    try {
      lstatSync(join(profile, name));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return false;
}

/** Resolve without opening anything; the same plan is used by the CLI and the human handoff. */
export function browserHandoffPlan(print: (line: string) => void): [string, string[]] | null {
  const profile = browserHandoffWorld.profile();
  if (!existsSync(profile) || !statSync(profile).isDirectory()) {
    print("The signed-in browser profile does not exist; nothing was opened.");
    return null;
  }
  if (browserProfileBusy()) {
    print("The signed-in browser profile may be in use; close the browser first. Nothing was opened.");
    return null;
  }
  const headless = browserHandoffWorld.headless();
  const version = headless && browserHandoffWorld.version(headless);
  const executable = version && browserHandoffWorld.candidates().find((path) => browserHandoffWorld.version(path) === version);
  if (!executable) {
    print("No matching visible browser is installed; nothing was opened.");
    return null;
  }
  return [executable, [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"]];
}

export function browserHandoff(print: (line: string) => void): number {
  const plan = browserHandoffPlan(print);
  if (!plan) return 1;
  print("The shared profile is opening. Complete the manual step, then close every browser window before the agent continues.");
  return browserHandoffWorld.run(...plan);
}
