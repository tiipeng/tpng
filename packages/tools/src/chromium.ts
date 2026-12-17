import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The company's browser with the sign-ins: one Chromium, one profile. The agents use it through their browser
 * connection, the founder takes it over in HQ. On Linux it starts through a script that locks the profile (one user at a
 * time) and puts Chromium in a cage: it sees the system, its profile and the folders named here, never the rest of the
 * user folder or the vault. Many servers forbid Chromium's own sandbox, and a page must not reach the company's keys.
 */

export const BROWSER_SCRIPT = "company-browser.sh";
/** The script's exit code when someone else uses the profile. */
export const PROFILE_BUSY = 21;
/** Next to the profile: the copies of its sign-ins a block gets while another one uses the profile. */
export const profileCopies = (profile: string) => profile + ".copies";

const PLACES: Record<string, string[]> = {
  linux: ["chrome-linux64/chrome", "chrome-linux/chrome"],
  darwin: ["chrome-mac-arm64", "chrome-mac-x64", "chrome-mac"].flatMap((d) =>
    [`${d}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, `${d}/Chromium.app/Contents/MacOS/Chromium`]),
};

/** The newest full Chromium in the tools folder, or null. */
export function chromiumPath(tools: string, platform: string = process.platform): string | null {
  const root = join(tools, "browsers");
  if (!existsSync(root)) return null;
  const found = readdirSync(root).filter((n) => /^chromium-\d+$/.test(n)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  for (const dir of found) {
    const path = (PLACES[platform] ?? []).map((p) => join(root, dir, p)).find((p) => existsSync(p));
    if (path) return path;
  }
  return null;
}

export interface Cage {
  chromium: string;
  profile: string;
  /** Folders hidden from the browser: the user folder, the installation, the vault, the master key. */
  hidden: string[];
  /** Folders inside the hidden ones the browser may read, for files an agent uploads. */
  readable: string[];
}

const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * The script. TPNG_SCREEN=1 gives Chromium an invisible screen of its own (Xvfb inside the cage, with a private /tmp, so
 * no other program sees it): the founder then drives an ordinary window.
 */
export function browserScript(c: Cage, caged: boolean): string {
  const copies = profileCopies(c.profile);
  const lines = ["#!/bin/sh", "# Written by tpng; changes are overwritten when the service starts.",
    // a copy of the sign-ins belongs to one block alone and needs no lock
    "copy=", `for a do case "$a" in --user-data-dir=${q(copies)}/*) copy=1;; esac; done`,
    `if [ -z "$copy" ]; then`,
    `  exec 9>${q(c.profile + ".lock")}`,
    `  flock -n 9 || { echo "the browser is in use" >&2; exit ${PROFILE_BUSY}; }`,
    // whoever holds the lock is alone: what a crash left behind would only block the start
    `  rm -f ${["SingletonLock", "SingletonSocket", "SingletonCookie"].map((n) => q(join(c.profile, n))).join(" ")}`, "fi"];
  if (!caged) return [...lines, `[ "$TPNG_SCREEN" = 1 ] && set -- --headless=new "$@"`, `exec ${q(c.chromium)} "$@"`, ""].join("\n");
  const browser = join(c.chromium, "..", "..", "..");
  const cage = (tmp: string) => ["--ro-bind / /", "--dev /dev", "--proc /proc", "--tmpfs /run", "--ro-bind-try /run/systemd/resolve /run/systemd/resolve", tmp,
    ...c.hidden.map((p) => `--tmpfs ${q(p)}`), ...c.readable.map((p) => `--ro-bind-try ${q(p)} ${q(p)}`),
    `--bind ${q(c.profile)} ${q(c.profile)}`, `--bind-try ${q(copies)} ${q(copies)}`, `--ro-bind ${q(browser)} ${q(browser)}`, "--unshare-pid --unshare-ipc --die-with-parent --new-session"].join(" ");
  const screen = 'Xvfb :9 -screen 0 1400x1000x24 -nolisten tcp -nolisten local >/dev/null 2>&1 3<&- 4>&- 9>&- & '
    + 'n=0; while [ ! -e /tmp/.X11-unix/X9 ] && [ $n -lt 50 ]; do sleep 0.1; n=$((n+1)); done; DISPLAY=:9 exec "$0" "$@"';
  return [...lines,
    `if [ "$TPNG_SCREEN" = 1 ] && command -v Xvfb >/dev/null; then`,
    `  exec bwrap ${cage("--tmpfs /tmp --dir /tmp/.X11-unix")} sh -c ${q(screen)} ${q(c.chromium)} --no-sandbox "$@"`,
    "fi",
    `[ "$TPNG_SCREEN" = 1 ] && set -- --headless=new "$@"`,
    `exec bwrap ${cage("--bind /tmp /tmp")} ${q(c.chromium)} --no-sandbox "$@"`, ""].join("\n");
}

/** Whether this system lets a program build the cage. */
const canCage = (): boolean => spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-pid", "true"], { stdio: "ignore", timeout: 10_000 }).status === 0;

/** Writes the script on Linux; its path, or null where the browser starts directly or is not installed yet. */
export function ensureBrowserScript(tools: string, cage: Omit<Cage, "chromium">): string | null {
  const chromium = process.platform === "linux" ? chromiumPath(tools) : null;
  if (!chromium) return null;
  const path = join(tools, BROWSER_SCRIPT);
  const text = browserScript({ ...cage, chromium }, canCage());
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}
