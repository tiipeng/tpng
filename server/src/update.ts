import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, log, ownNode, paths, readJson, serviceControl, writeJson } from "@avs/core";
import { config, inform, notify } from "./agents/ceo/settings.js";
import { hqSettings } from "./hq/auth.js";
import { requestRestart } from "./restart.js";

/**
 * Updates of an installed tpng (the installer's folder, not a checkout somebody develops in). The new version is built
 * and tried next to the running one, then the two folders change places; the version before stays in "previous". HQ
 * starts with the new one at once and has to answer, otherwise the old one comes back; the company restarts as soon as
 * no block runs. Several companies may share the code: each one's watch sees that the code changed and restarts it.
 */

export interface UpdateState {
  /** Last look at the repository. */
  checked?: string;
  /** The newest version, if it is not the installed one. */
  available?: string | null;
  installed?: string;
  /** A version that did not work, and why; it is not tried again by itself. */
  failed?: { version: string; why: string } | null;
}

const at = (name: string): string => join(updateWorld.code(), "..", name);
const stateFile = (): string => at("update.json");
const git = (folder: string, ...args: string[]) => spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", timeout: 120_000 });

/** What an update does to the machine; tests replace it. */
export const updateWorld = {
  code: (): string => paths.code,
  /** Does the installer look after this code? */
  installed: (): boolean => Boolean(ownNode()) && existsSync(join(paths.code, ".git")),
  version: (): string => git(paths.code, "rev-parse", "HEAD").stdout?.trim() ?? "",
  /** The repository's newest version when it continues the installed one, "" when there is none, null when it cannot be reached. */
  newest(): string | null {
    const branch = git(paths.code, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
    if (git(paths.code, "fetch", "--quiet", "origin", branch).status !== 0) return null;
    if (git(paths.code, "merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD").status !== 0) return "";
    const sha = git(paths.code, "rev-parse", "FETCH_HEAD").stdout.trim();
    return sha === updateWorld.version() ? "" : sha;
  },
  /** Gets and builds that version in the folder next; throws with the reason. */
  prepare(version: string, next: string): void {
    const run = (what: string, r: { status: number | null; stderr: string }) => {
      if (r.status === 0) return;
      const lines = (r.stderr || "no answer").trim().split("\n");
      throw new Error(`${what}: ${(lines.find((l) => /^(\w*Error|fatal|tpng):/.test(l)) ?? lines.at(-1))!.slice(0, 300)}`);
    };
    const branch = git(paths.code, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
    const origin = git(paths.code, "remote", "get-url", "origin").stdout.trim();
    run("the new version could not be fetched", spawnSync("git", ["clone", "--quiet", "--branch", branch, origin, next], { encoding: "utf8", timeout: 600_000 }));
    run("the new version could not be fetched", git(next, "reset", "--quiet", "--hard", version));
    run("the new version could not be built", spawnSync("sh", [join(next, "install.sh")], { encoding: "utf8", timeout: 1_800_000,
      env: { ...process.env, TPNG_DIR: join(next, ".."), TPNG_PREPARE: next } }));
    // it has to read this company before it may run it
    run("the new version does not start", spawnSync(join(next, "..", "node", "bin", "node"), [join(next, "cli", "dist", "main.js"), "status"],
      { encoding: "utf8", timeout: 120_000, env: { ...process.env, AVS_HOME: paths.home } }));
  },
  /** Restarts HQ; true when it answers afterwards, or when it does not run here at all. */
  async hqAnswers(): Promise<boolean> {
    if (!serviceControl.status("hq").loaded) return true;
    serviceControl.restart("hq");
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if (i > 2 && await fetch(`http://127.0.0.1:${hqSettings.port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) return true;
    }
    return false;
  },
};

export const updateState = (): UpdateState => readJson<UpdateState>(stateFile(), {});
const keep = (s: Partial<UpdateState>): void => writeJson(stateFile(), { ...updateState(), ...s });

/** Looks for a new version; returns it, or null. */
export function checkUpdate(): string | null {
  const newest = updateWorld.newest();
  if (newest === null) return updateState().available ?? null;
  keep({ checked: isoLocal(new Date()), available: newest || null });
  return newest || null;
}

/** Changes the places of the running code and the folder other; the running one goes to "to". */
function swap(other: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  renameSync(updateWorld.code(), to);
  renameSync(other, updateWorld.code());
}

/** Only one update at a time; a lock from a crash counts for two hours. */
function lock(): boolean {
  const dir = at("update.lock");
  if (existsSync(dir) && Date.now() - statSync(dir).mtimeMs > 2 * 3_600_000) rmSync(dir, { recursive: true, force: true });
  try {
    mkdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/** Installs the newest version. [ok, what happened] */
export async function update(): Promise<[boolean, string]> {
  if (!updateWorld.installed()) return [false, "This tpng was not set up by the installer; update it the way you installed it."];
  if (!lock()) return [false, "An update is already running."];
  const next = at("next");
  try {
    const version = checkUpdate();
    if (!version) return [true, "tpng is up to date."];
    rmSync(next, { recursive: true, force: true });
    try {
      updateWorld.prepare(version, next);
    } catch (e) {
      return fail(version, (e as Error).message);
    }
    swap(next, at("previous"));
    if (!(await updateWorld.hqAnswers())) {
      swap(at("previous"), next);
      await updateWorld.hqAnswers();
      return fail(version, "HQ did not answer with the new version");
    }
    requestRestart("update");
    keep({ available: null, installed: isoLocal(new Date()), failed: null });
    inform("tpng was updated.");
    return [true, "tpng was updated."];
  } finally {
    rmSync(next, { recursive: true, force: true });
    rmSync(at("update.lock"), { recursive: true, force: true });
  }
}

function fail(version: string, why: string): [boolean, string] {
  log(`Update: ${why}`);
  if (updateState().failed?.version !== version) notify("An update of tpng did not work. Your company runs on with the version it had.", "problem");
  keep({ failed: { version, why } });
  return [false, `The update did not work, the version before runs on: ${why}.`];
}

/** Back to the version before the last update; updates by themselves leave the one that was left alone. [ok, what happened] */
export async function updateBack(): Promise<[boolean, string]> {
  if (!updateWorld.installed() || !existsSync(at("previous"))) return [false, "There is no version before this one."];
  if (!lock()) return [false, "An update is already running."];
  try {
    const left = updateWorld.version();
    renameSync(at("previous"), at("next"));
    swap(at("next"), at("previous"));
    keep({ available: left, failed: { version: left, why: "taken back" } });
    await updateWorld.hqAnswers();
    requestRestart("update taken back");
    return [true, "The version before runs again."];
  } finally {
    rmSync(at("update.lock"), { recursive: true, force: true });
  }
}

/** Starts the update on its own, so it outlives the HQ or the watch that asked for it. */
export const updateStart = {
  run(): void {
    mkdirSync(paths.logs, { recursive: true });
    const out = openSync(join(paths.logs, "update.log"), "a");
    spawn(process.execPath, [join(paths.code, "cli", "dist", "main.js"), "update"], { detached: true, stdio: ["ignore", out, out],
      cwd: paths.home, env: { ...process.env, AVS_HOME: paths.home } }).unref();
    closeSync(out);
  },
};

const runningFile = (): string => join(paths.state, "code.json");

/** The company's service notes which version it runs. */
export const noteVersion = (): void => {
  if (updateWorld.installed()) writeJson(runningFile(), { version: updateWorld.version() });
};

/**
 * The watch's part, every quarter of an hour: a company still on the code from before an update restarts; once a night
 * a new version is installed, unless the founder switched that off or this version already failed. Returns what it did.
 */
export function updateRound(now = new Date()): string[] {
  if (!updateWorld.installed()) return [];
  const running = readJson<{ version?: string }>(runningFile(), {}).version;
  const version = updateWorld.version();
  if (running && version && running !== version && !existsSync(at("update.lock"))) {
    writeJson(runningFile(), { version });
    requestRestart("new code");
    serviceControl.restart("hq");
    return ["restart for new code"];
  }
  const s = updateState();
  if (now.getTime() - Date.parse(s.checked ?? "1970-01-01") < 20 * 3_600_000 || now.getHours() < 3 || now.getHours() >= 5) return [];
  const available = checkUpdate();
  if (!available || config().auto_update === false || updateState().failed?.version === available) return [];
  updateStart.run();
  return ["update started"];
}

/** For HQ's settings; null where the installer does not look after the code. */
export function updateView(): { available: boolean; auto: boolean; running: boolean; failed: boolean; since: string | null } | null {
  if (!updateWorld.installed()) return null;
  const s = updateState();
  return { available: Boolean(s.available), auto: config().auto_update !== false, running: existsSync(at("update.lock")),
    failed: Boolean(s.failed && s.failed.version === s.available), since: s.installed ?? null };
}
