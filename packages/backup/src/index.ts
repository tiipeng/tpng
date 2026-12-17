import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
  closeSync, copyFileSync, openSync, readSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { folder, instance, isoLocal, localDate, now, paths, resolvePath, strftime } from "@avs/core";
import { inbox } from "@avs/mail";
import { telegram } from "@avs/telegram";
import { packOldLogs } from "./logs.js";

export { packOldLogs } from "./logs.js";

/**
 * Nightly backup to private GitHub repositories, its own service, independent of the company's service.
 *
 * Company, product and website: all branches and tags. The repositories get no remote, the address is only here, so
 * no unit pushes by itself. State (memory of the CEO and the units, state/, config/): a nightly copy as a branch in the
 * company repository. Conversations and logs/ stay out, because keys may be in them.
 *
 * Before every push: the target must be private, and gitleaks checks everything new. A finding in code stops the push
 * of that repository, a finding in the state only takes that file out of the copy. Kind and file are reported, never
 * a value. The founder only hears something when something did not work.
 */

/**
 * Where the nightly copy of the state goes: a branch (instance.json backup_branch, default "state") in a repository
 * (backup_state_repo, default the code's own repository name).
 */
export const backupNames = (): { branch: string; repo: string } => {
  const v = instance.values as { backup_branch?: string; backup_state_repo?: string };
  return { branch: v.backup_branch ?? "state", repo: v.backup_state_repo ?? basename(paths.code) };
};
const RULES = fileURLToPath(new URL("../gitleaks.toml", import.meta.url));
const TIME_LIMIT = 1800;
const SIGN_IN = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];
/** This many daily copies of the project data are kept. */
const DATA_DAYS = 14;

/** This part of the backup did not run. The text never contains a value. */
export class Aborted extends Error {
  override name = "Aborted";
}

/** What the backup asks the outside world; tests replace it. */
export const backupWorld = {
  address: (name: string): string => `https://github.com/${instance.githubAccount}/${name}.git`,
  run(cmd: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): SpawnSyncReturns<string> {
    const p = spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8", timeout: TIME_LIMIT * 1000, maxBuffer: 1 << 28, ...options });
    if (p.error && (p.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      throw new Aborted(`${basename(cmd[0])} ran longer than ${TIME_LIMIT / 60} minutes`);
    }
    return p;
  },
  isPrivate(name: string): boolean {
    const p = backupWorld.run(["gh", "repo", "view", `${instance.githubAccount}/${name}`, "--json", "visibility", "--jq", ".visibility"]);
    return p.status === 0 && p.stdout.trim() === "PRIVATE";
  },
  /** How a problem reaches the founder; the service's backup command routes it like every other notice (HQ and messenger). */
  notify: (text: string): unknown => telegram.send("Problem: " + text),
  /** The conversations the CEO and each role can still resume, by log folder; the service's backup command reads them from the state. */
  conversations: (): Record<string, string[]> => ({}),
  /** Whether the installation backs up to GitHub; without an account the state copy stays on this machine. */
  remote: (): boolean => Boolean(instance.githubAccount),
};

function git(path: string, args: string[]): string {
  const p = backupWorld.run(["git", "-C", path, ...SIGN_IN, ...args]);
  // A new state branch may not have its first commit yet. An interrupted check is a failure.
  if (args[0] === "rev-parse" && p.status === 1) return "";
  if (p.status !== 0) throw new Aborted(`git ${args[0]}: ${p.status === null ? "stopped" : `exit ${p.status}`}`);
  return p.stdout ?? "";
}

/** Findings of gitleaks as [rule, file]. If the check does not run, that counts as an abort, never as clean. */
export function findings(kind: "git" | "dir", goal: string, ...extra: string[]): [string, string][] {
  const t = mkdtempSync(join(tmpdir(), "avs-leaks-"));
  try {
    const report = join(t, "report.json");
    const p = backupWorld.run(["gitleaks", kind, goal, "--config", RULES, "--redact=100", "--no-banner", "--log-level", "error",
      "--report-format", "json", "--report-path", report, ...extra]);
    if (p.status !== 0 && p.status !== 1) throw new Aborted(`The key check did not run (exit ${p.status})`);
    const data = existsSync(report) ? (JSON.parse(readFileSync(report, "utf8") || "[]") as { RuleID: string; File: string }[]) : [];
    const unique = new Map(data.map((e) => [`${e.RuleID}\0${e.File}`, [e.RuleID, e.File] as [string, string]]));
    return [...unique.values()].sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
}

export function nameFindings(hits: [string, string][]): string {
  return hits.slice(0, 5).map(([r, f]) => `${r} in ${f}`).join(", ") + (hits.length > 5 ? ` and ${hits.length - 5} more` : "");
}

/** Tags of old code kept only for reference on this Mac (archiv/…, archive/…): the backup never pushes them. */
export const LOCAL_TAGS = ["archiv/*", "archive/*"];

export function backUpRepo(name: string, path: string): void {
  if (!backupWorld.isPrivate(name)) throw new Aborted(`${name}: the target is not confirmed as private, nothing pushed`);
  const url = backupWorld.address(name);
  const there = git(path, ["ls-remote", url]).split("\n").filter((z) => z.trim()).map((z) => z.split(/\s+/)[0]);
  const known = [...new Set(there)].sort().filter((s) => backupWorld.run(["git", "-C", path, "cat-file", "-e", s]).status === 0);
  const choice = ["--branches", ...LOCAL_TAGS.map((p) => `--exclude=${p}`), "--tags", ...(known.length ? ["--not", ...known] : [])];
  if (Number(git(path, ["rev-list", "--count", ...choice]).trim() || 0)) {
    const hits = findings("git", path, "--log-opts=" + choice.join(" "));
    if (hits.length) throw new Aborted(`${name}: not pushed, possible key (${nameFindings(hits)})`);
  }
  git(path, ["push", "--no-verify", url, "refs/heads/*:refs/heads/*", "refs/tags/*:refs/tags/*", ...LOCAL_TAGS.map((p) => `^refs/tags/${p}`)]);
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    const s = lstatSync(p);
    return s.isDirectory() ? [p, ...walk(p)] : [p];
  });
}

/** Folders pip installed packages into (recognisable by *.dist-info). They can be reinstalled; they are not state. */
export function libraries(source: string): string[] {
  const found: string[] = [];
  for (const d of walk(source).filter((p) => p.endsWith(".dist-info") && statSync(p).isDirectory()).sort()) {
    const root = relative(source, dirname(d));
    if (!found.some((f) => root === f || root.startsWith(f + sep))) found.push(root);
  }
  return found.map((f) => `/${f.split(sep).join("/")}/`);
}

/** Copies only the matching data of the mailbox; older entries may still have content in the same JSON. */
function copyMailbox(source: string, goal: string): void {
  if (!existsSync(source) || lstatSync(source).isSymbolicLink() || !lstatSync(source).isDirectory()) return;
  mkdirSync(goal, { recursive: true });
  for (const name of readdirSync(source)) {
    const file = join(source, name);
    if (![".json", ".pending"].includes(extname(name)) || lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) continue;
    let mail: unknown;
    try {
      mail = JSON.parse(readFileSync(file, "utf8"));
      if (!mail || typeof mail !== "object" || Array.isArray(mail)) throw new Error("not a mail object");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // a pending mail was delivered during the backup
      throw new Aborted("Mailbox: an entry could not be backed up as metadata");
    }
    const m = mail as Record<string, unknown>;
    const metadata = Object.fromEntries(inbox.METADATA_FIELDS.filter((k) => k in m).map((k) => [k, m[k]]));
    writeFileSync(join(goal, name), JSON.stringify(metadata));
  }
}

/** Removes a folder even where it holds read-only folders, which rsync copies as they are. */
export function removeTree(p: string): void {
  const writable = (d: string): void => {
    chmodSync(d, 0o700);
    for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) writable(join(d, e.name));
  };
  if (existsSync(p) && lstatSync(p).isDirectory()) writable(p);
  rmSync(p, { recursive: true, force: true });
}

/** The folders of the state copy: memory of CEO and units, state, config and the company's projects. */
export function stateSources(): Record<string, string> {
  const ceo = JSON.parse(readFileSync(join(paths.config, "ceo.json"), "utf8")) as { memory?: string };
  return { "avs-ceo": resolvePath(ceo.memory || "ceo"), "avs-units": folder("units"), state: paths.state, config: paths.config,
    "avs-projects": folder("company_projects") };
}

/**
 * Copies the state and pushes it. Returns the findings that were taken out of the copy. Without a GitHub account the
 * copy is only committed here: a history of the state on this machine, and nothing leaves it, so no key check is needed.
 */
export function backUpState(goal = join(folder("backups"), backupNames().branch), sources?: Record<string, string>, repo = backupNames().repo): [string, string][] {
  const BRANCH = backupNames().branch;
  const remote = backupWorld.remote();
  if (remote && !backupWorld.isPrivate(repo)) throw new Aborted(`${repo}: the target is not confirmed as private, state not pushed`);
  mkdirSync(goal, { recursive: true });
  if (!existsSync(join(goal, ".git"))) git(goal, ["init", "-q", "-b", BRANCH]);
  const all = sources ?? stateSources();
  // what is no longer a source (folders of an earlier layout) leaves the copy; git still has its history
  for (const name of readdirSync(goal)) if (name !== ".git" && !(name in all)) removeTree(join(goal, name));
  for (const [name, source] of Object.entries(all)) {
    if (!existsSync(source) || !statSync(source).isDirectory()) {
      rmSync(join(goal, name), { recursive: true, force: true });
      continue;
    }
    mkdirSync(join(goal, name), { recursive: true });
    const command = ["rsync", "-a", "--delete", "--delete-excluded", "--exclude", ".git", "--exclude", "node_modules",
      "--exclude", "loop.lock", "--exclude", "service.lock", "--max-size=50m"];
    for (const root of libraries(source)) command.push("--exclude", root);
    if (name === "state" || name === "queue") {
      command.push("--filter=H /mailbox"); // hide only on the sending side, so rsync rebuilds the mailbox
      // A restored file must not inherit the old process lock or its temporary cleanup guards.
      for (const lock of ["/approvals.json.lock", "/units/posts.json.lock"]) {
        command.push("--exclude", lock, "--exclude", lock + ".left", "--exclude", lock + ".left.*");
      }
    }
    // HQ's certificate: Tailscale renews it every day, and its private key belongs in no copy
    if (name === "state") command.push("--exclude", "/hq-tls");
    const p = backupWorld.run([...command, source + "/", join(goal, name) + "/"]);
    if (p.status !== 0 && p.status !== 24) throw new Aborted(`Copy of ${name}: ${(p.stderr ?? "").trim().slice(-200)}`); // 24: a file vanished
    if (name === "state" || name === "queue") copyMailbox(join(source, "mailbox"), join(goal, name, "mailbox"));
  }
  const hits = remote ? findings("dir", goal).filter(([, f]) => !f.includes("/.git/")) : [];
  for (const [, file] of hits) rmSync(file, { force: true });
  git(goal, ["add", "-A"]);
  if (git(goal, ["status", "--porcelain"]).trim()) git(goal, ["commit", "-q", "--no-verify", "-m", "State " + strftime(now(), "%d.%m.%Y %H:%M")]);
  if (remote && git(goal, ["rev-parse", "--verify", "-q", "HEAD"]).trim()) {
    git(goal, ["push", "--no-verify", backupWorld.address(repo), `${BRANCH}:refs/heads/${BRANCH}`]);
  }
  return hits.map(([r, d]) => [r, d.startsWith(goal) ? relative(goal, d) : d]);
}

const isLink = (p: string): boolean => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** The start of a file: SQLite's name for its own files and, at 18, whether the database is in WAL mode (2). */
function header(file: string): Buffer {
  const head = Buffer.alloc(20);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  return head;
}

/** A SQLite database, whatever its name; one of the usual names is enough, so that a damaged one is noticed. */
const isDatabase = (file: string): boolean =>
  [".sqlite3", ".sqlite", ".db"].includes(extname(file)) || header(file).toString("latin1", 0, 16) === "SQLite format 3\0";

/** One of the files SQLite keeps beside a database; what is in them comes along with the database. */
function besideDatabase(file: string): boolean {
  const db = file.replace(/-(wal|shm|journal)$/, "");
  return db !== file && Boolean(lstatSync(db, { throwIfNoEntry: false })?.isFile()) && isDatabase(db);
}

/** The copy step of one file; tests replace it to simulate an interruption. */
export const dataCopy = {
  copy(source: string, staged: string): void {
    copyFileSync(source, staged);
  },
  sqlite(source: string, staged: string): void {
    // SQLite reads these before the file walk reaches them.
    if (["-wal", "-shm", "-journal"].some((suffix) => isLink(source + suffix))) {
      throw new Error("Project data must not contain symlinks");
    }
    // In WAL mode a reader needs both files beside the database, and creates a missing one there or fails. They are
    // missing when no server has the database open, so it is read from a copy of its own; a change meanwhile is an error.
    const wal = source + "-wal";
    const own = staged + "-source";
    const alone = header(source)[18] === 2 && !(existsSync(wal) && existsSync(source + "-shm"));
    try {
      if (alone) {
        const state = () => [source, wal].map((f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs).join();
        const before = state();
        dataCopy.copy(source, own);
        if (existsSync(wal)) dataCopy.copy(wal, own + "-wal");
        if (state() !== before) throw new Error("SQLite backup failed: the database was opened meanwhile");
      }
      // run in the folder of the copy, so its path needs no quoting
      const from = alone ? [basename(own)] : ["-readonly", resolve(source)];
      const p = spawnSync("sqlite3", [...from, `.backup '${basename(staged)}'`], { cwd: dirname(staged), encoding: "utf8" });
      if (p.status !== 0 || /^Error/m.test(p.stderr ?? "")) throw new Error(`SQLite backup failed: ${(p.stderr ?? "").trim().slice(0, 200)}`);
    } finally {
      for (const end of ["", "-wal", "-shm"]) rmSync(own + end, { force: true });
    }
  },
};

/**
 * Daily copy of the project data (<data>/<project>) on this machine, not to GitHub: it may hold real customer data.
 * SQLite files through SQLite's backup function, so the copy is right even while the server runs. Returns the number
 * of copied files.
 */
export function backUpData(source = folder("data"), goal = join(folder("backups"), "data"), today?: string): number {
  if (isLink(source) || isLink(goal)) throw new Error("Project data and backup roots must not be symlinks");
  if (!existsSync(source) || !statSync(source).isDirectory()) return 0;
  const day = today ?? localDate(now());
  const dayDir = join(goal, day);
  if (isLink(dayDir)) throw new Error("Project backup day must not be a symlink");
  mkdirSync(dayDir, { recursive: true, mode: 0o700 });
  chmodSync(dayDir, 0o700);
  let n = 0;
  for (const file of walk(source).sort()) {
    if (lstatSync(file).isSymbolicLink()) throw new Error("Project data must not contain symlinks");
    if (!lstatSync(file).isFile() || besideDatabase(file)) continue;
    const rel = relative(source, file);
    const target = join(dayDir, rel);
    let parent = dayDir;
    for (const part of rel.split(sep).slice(0, -1)) {
      parent = join(parent, part);
      if (isLink(parent)) throw new Error("Project backup folder must not be a symlink");
      mkdirSync(parent, { mode: 0o700, recursive: true });
    }
    if (isLink(target)) throw new Error("Project backup file must not be a symlink");
    const staged = join(dirname(target), `.avs-backup-${process.pid}-${Math.random().toString(36).slice(2)}`);
    try {
      if (isDatabase(file)) dataCopy.sqlite(file, staged);
      else dataCopy.copy(file, staged);
      chmodSync(staged, 0o600);
      renameSync(staged, target);
    } finally {
      rmSync(staged, { force: true });
    }
    n++;
  }
  const days: string[] = [];
  for (const name of readdirSync(goal)) {
    const candidate = join(goal, name);
    if (lstatSync(candidate).isSymbolicLink() || !lstatSync(candidate).isDirectory()) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    const d = new Date(name + "T00:00:00Z");
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== name || name > day) continue;
    days.push(name);
  }
  for (const old of days.sort().slice(0, -DATA_DAYS)) rmSync(join(goal, old), { recursive: true, force: true });
  return n;
}

/** The repositories to back up: the code itself and the named projects. */
export function repositories(): Record<string, string> {
  const main = paths.code;
  return Object.fromEntries((instance.values.backup_repos ?? []).map((n) => [n, n === basename(main) ? main : join(folder("projects"), n)]));
}

/** The whole nightly backup; returns the exit code. */
export const backupRun = {
  backUpData: () => backUpData(),
  backUpRepo,
  backUpState: () => backUpState(),
  async main(): Promise<number> {
    const errors: string[] = [];
    try {
      const packed = packOldLogs(30, now(), paths.logs, backupWorld.conversations());
      if (packed.length) process.stdout.write(`${isoLocal(now())} Logs packed into logs/archive: ${packed.join(", ")}\n`);
    } catch (e) {
      errors.push(String((e as Error).message).slice(0, 200));
    }
    try {
      backupRun.backUpData();
    } catch (e) {
      errors.push(`Project data: ${String((e as Error).message).slice(0, 200)}`);
    }
    for (const [name, path] of Object.entries(repositories())) {
      try {
        backupRun.backUpRepo(name, path);
      } catch (e) {
        if (!(e instanceof Aborted)) throw e;
        errors.push(e.message);
      }
    }
    try {
      const hits = backupRun.backUpState();
      if (hits.length) errors.push(`State: taken out of the copy, possible key (${nameFindings(hits)})`);
    } catch (e) {
      if (!(e instanceof Aborted)) throw e;
      errors.push(`State: ${e.message}`);
    }
    const where = backupWorld.remote() ? "" : " (on this machine only: no GitHub account set)";
    process.stdout.write(`${isoLocal(now())} Backup ${errors.length ? "with problems: " + errors.join(" | ") : "done" + where}\n`);
    if (errors.length) {
      await backupWorld.notify("The nightly backup did not get everything done:\n\n" + errors.map((f) => "- " + f).join("\n"));
    }
    return errors.length ? 1 : 0;
  },
};
