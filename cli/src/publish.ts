import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Aborted, findings, nameFindings } from "@avs/backup";

/**
 * tpng publish: brings the checked state of this code into a public repository, for those who publish AVS under their
 * own name. Only when the tree is committed and `npm run check` passes; then it exports the tracked files (no history),
 * lets gitleaks and a list of private words look at every file, and commits them on top of the public repository as one
 * commit with the publisher's name. It never forces a push. The settings are in publish.local.json next to the code
 * (not checked in): {repo, branch?, author: "Name <address>", private_words?: [...], check?}.
 */

export interface PublishSettings {
  /** The public repository, for example https://github.com/<account>/<name>.git */
  repo: string;
  branch?: string;
  /** "Name <address>", the author and committer of the public commits. */
  author: string;
  /** Words that must not appear in the public files or the message, for example a private address. */
  private_words?: string[];
  /** The check that must pass first; default npm run check. */
  check?: string;
}

export interface PublishOptions {
  dryRun?: boolean;
  message?: string;
  print?: (line: string) => void;
}

/** Signs in to GitHub through gh for https addresses; local paths need nothing. */
const SIGN_IN = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];

function run(cmd: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv): { status: number; out: string; err: string } {
  const p = spawnSync(cmd, args, { cwd, env: env ? { ...process.env, ...env } : process.env, encoding: "utf8", maxBuffer: 1 << 28 });
  return { status: p.status ?? 1, out: p.stdout ?? "", err: (p.stderr ?? "").trim() };
}

function git(dir: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const r = run("git", ["-C", dir, ...SIGN_IN, ...args], undefined, env);
  if (r.status) throw new Aborted(`git ${args[0]}: ${r.err.slice(-300)}`);
  return r.out;
}

/** The settings from publish.local.json in the code folder, or null with the reason. */
export function publishSettings(code: string): PublishSettings | string {
  const file = join(code, "publish.local.json");
  if (!existsSync(file)) return `${file} is missing: {"repo": "https://github.com/<account>/<name>.git", "author": "Name <address>"}`;
  const s = JSON.parse(readFileSync(file, "utf8")) as Partial<PublishSettings>;
  if (!s.repo || !s.author || !/^[^<>]+ <[^<>@\s]+@[^<>\s]+>$/.test(s.author)) return `${file} needs repo and author ("Name <address>")`;
  return s as PublishSettings;
}

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === ".git") continue;
    if (statSync(p).isDirectory()) out.push(...files(p));
    else out.push(p);
  }
  return out;
}

/** The files (relative) and the message parts that contain a private word; case does not matter. */
export function privateHits(dir: string, words: string[], message = ""): string[] {
  const wanted = words.map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (!wanted.length) return [];
  const hits: string[] = [];
  for (const f of files(dir)) {
    const text = readFileSync(f).toString("latin1").toLowerCase();
    const word = wanted.find((w) => text.includes(w));
    if (word) hits.push(`${relative(dir, f)} (${word})`);
  }
  const inMessage = wanted.find((w) => message.toLowerCase().includes(w));
  if (inMessage) hits.push(`the commit message (${inMessage})`);
  return hits;
}

export async function publishPublic(code: string, s: PublishSettings, o: PublishOptions = {}): Promise<number> {
  const print = o.print ?? console.log;
  const branch = s.branch ?? "main";
  const [, name, address] = /^(.+?) <(.+)>$/.exec(s.author)!;
  const tmp = mkdtempSync(join(tmpdir(), "avs-publish-"));
  try {
    if (git(code, ["status", "--porcelain", "--untracked-files=no"]).trim()) {
      print("Commit your changes first; only committed code is published.");
      return 1;
    }
    const source = git(code, ["rev-parse", "HEAD"]).trim();
    print(`Checking ${source.slice(0, 8)} (${s.check ?? "npm run check"}) …`);
    if (run("/bin/sh", ["-c", s.check ?? "npm run check"], code).status) {
      print("The check did not pass; nothing is published.");
      return 1;
    }

    const exported = join(tmp, "export");
    mkdirSync(exported);
    git(code, ["archive", "--format=tar", "-o", join(tmp, "code.tar"), source]);
    if (run("tar", ["-xf", join(tmp, "code.tar"), "-C", exported]).status) throw new Aborted("the export could not be unpacked");
    const leaks = findings("dir", exported);
    if (leaks.length) {
      print(`Possible keys, nothing is published: ${nameFindings(leaks)}`);
      return 1;
    }

    const target = join(tmp, "public");
    git(tmp, ["clone", "--quiet", "--branch", branch, s.repo, target]);
    const last = /^Source: ([0-9a-f]{40})$/m.exec(git(target, ["log", "-1", "--format=%B"]))?.[1];
    const known = last && run("git", ["-C", code, "cat-file", "-e", `${last}^{commit}`]).status === 0;
    const subjects = known ? git(code, ["log", "--reverse", "--format=%s", `${last}..${source}`]).split("\n").filter(Boolean) : [];
    const message = (o.message ?? (subjects.length ? `${subjects.length === 1 ? subjects[0] : `Update: ${subjects.length} changes`}\n\n`
      + subjects.map((x) => `- ${x}`).join("\n") : "Update")) + `\n\nSource: ${source}`;
    const words = privateHits(exported, s.private_words ?? [], message);
    if (words.length) {
      print(`Private words found, nothing is published: ${words.slice(0, 10).join(", ")}`);
      return 1;
    }

    for (const entry of readdirSync(target)) if (entry !== ".git") rmSync(join(target, entry), { recursive: true, force: true });
    cpSync(exported, target, { recursive: true });
    git(target, ["add", "-A"]);
    const changed = git(target, ["status", "--porcelain"]).trim();
    if (!changed) {
      print(`The public repository already has this version (${source.slice(0, 8)}).`);
      return 0;
    }
    const who = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: address, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: address };
    git(target, ["commit", "--quiet", "--no-verify", "-m", message], who);
    print(git(target, ["show", "--stat", "--format=%an <%ae>%n%s", "HEAD"]).split("\n").slice(0, 40).join("\n").trimEnd());
    if (o.dryRun) {
      print(`Dry run: this would go to ${s.repo} (${branch}); nothing is pushed.`);
      return 0;
    }
    git(target, ["push", "--quiet", "origin", `HEAD:${branch}`]);
    print(`Published to ${s.repo} (${branch}).`);
    return 0;
  } catch (e) {
    if (!(e instanceof Aborted)) throw e;
    print(`Not published: ${e.message}`);
    return 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
