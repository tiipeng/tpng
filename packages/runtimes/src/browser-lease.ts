/**
 * Chrome lets one process at a time use a profile, and blocks run side by side. The first block to start the signed-in
 * browser uses the profile itself; every other one gets a copy of its sign-ins for as long as its browser runs. Without
 * this the second block was turned away with "Browser is already in use".
 *
 * Run as `node browser-lease.js <program> ... --user-data-dir <profile> ...`: it starts the program with the profile or
 * with a copy, and removes the copy when the program ends.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync,
  writeSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { profileCopies } from "@avs/tools";

const lease = (profile: string) => profile + ".lease";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A running Chrome holds the profile: its lock names this host and a live process, or cannot be read as such. */
export function chromeHolds(profile: string): boolean {
  let target: string;
  try {
    target = readlinkSync(join(profile, "SingletonLock"));
  } catch {
    return false;
  }
  const m = /^(.+)-(\d+)$/.exec(target);
  return !m || m[1] !== hostname().split(".")[0] || alive(Number(m[2]));
}

/**
 * On Linux the browser starts through the company's script, which holds `<profile>.lock` while it runs: then that lock
 * says whether the profile is in use. Chrome's own lock cannot, since in the script's cage it always names process 2.
 * Null where there is no such lock.
 */
export function scriptHolds(profile: string): boolean | null {
  const lock = profile + ".lock";
  if (!existsSync(lock)) return null;
  const p = spawnSync("flock", ["-n", lock, "true"], { stdio: "ignore", timeout: 5_000 });
  return p.error ? null : p.status !== 0;
}

/** True if this process may use the profile itself; then it holds the lease until `releaseProfile`. */
export function takeProfile(profile: string, pid = process.pid): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lease(profile), "wx", 0o600);
      writeSync(fd, String(pid));
      closeSync(fd);
      const script = scriptHolds(profile);
      if (script === false) {
        // nobody runs the browser: what a hard stop left behind would turn the profile away
        for (const n of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) rmSync(join(profile, n), { force: true });
        return true;
      }
      if (script === null && !chromeHolds(profile)) return true;
      releaseProfile(profile, pid);
      return false;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return false;
      let holder = 0;
      try { holder = Number(readFileSync(lease(profile), "utf8")); } catch { /* removed meanwhile */ }
      if (holder && alive(holder)) return false;
      rmSync(lease(profile), { force: true }); // left by a block that is gone
    }
  }
  return false;
}

export function releaseProfile(profile: string, pid = process.pid): void {
  try {
    if (readFileSync(lease(profile), "utf8") === String(pid)) rmSync(lease(profile), { force: true });
  } catch { /* already gone */ }
}

/**
 * The sign-ins without Chrome's locks and caches, in a folder only this user can read, next to the profile where the
 * browser's cage lets it in. Copies a stopped block could not remove go after a day.
 */
export function copyProfile(profile: string, now = Date.now()): string {
  const root = profileCopies(profile);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const old of readdirSync(root)) {
    try {
      if (now - statSync(join(root, old)).mtimeMs > 24 * 60 * 60_000) rmSync(join(root, old), { recursive: true, force: true });
    } catch { /* removed meanwhile */ }
  }
  const dir = mkdtempSync(join(root, "block-"));
  try {
    cpSync(profile, dir, { recursive: true, filter: (src) => src === profile || !/^Singleton|Cache/i.test(basename(src)) });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return dir;
}

export function runWithProfile(argv: string[]): void {
  const at = argv.indexOf("--user-data-dir") + 1;
  const profile = at ? argv[at] : undefined;
  const own = profile ? takeProfile(profile) : false;
  let copy: string | null = null;
  if (profile && !own) {
    try {
      copy = copyProfile(profile);
      argv = argv.with(at, copy);
    } catch { /* the profile itself, as before */ }
  }
  const child = spawn(process.execPath, argv, { stdio: "inherit" });
  const end = () => {
    if (own && profile) releaseProfile(profile);
    if (copy) rmSync(copy, { recursive: true, force: true });
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  child.on("error", () => { end(); process.exit(1); });
  child.on("exit", (code) => { end(); process.exit(code ?? 1); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runWithProfile(process.argv.slice(2));
