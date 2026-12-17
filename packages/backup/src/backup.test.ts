import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync,
  truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { inbox, mailFiles } from "@avs/mail";
import { Aborted, backUpData, backUpRepo, backUpState, backupRun, backupWorld, dataCopy, findings, packOldLogs } from "./index.js";

// Put together at run time, so the check does not report this test file itself as a finding.
const KEY = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const SHA = "0123456789abcdef".repeat(4);
const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function git(path: string, ...args: string[]) {
  const p = spawnSync("git", ["-C", path, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  if (p.status !== 0) throw new Error(p.stderr);
  return p.stdout;
}

const saved = { ...backupWorld };
const savedRun = { ...backupRun };
const savedCopy = { ...dataCopy };
const savedEnv = { ...process.env };
afterEach(() => {
  Object.assign(backupWorld, saved);
  Object.assign(backupRun, savedRun);
  Object.assign(dataCopy, savedCopy);
  process.env = { ...savedEnv };
});

const hasGitleaks = spawnSync("which", ["gitleaks"]).status === 0;

describe.skipIf(!hasGitleaks)("key check before the backup", () => {
  let t: string;
  let goal: string;
  let isPrivate: boolean;
  beforeEach(() => {
    t = mkdtempSync(join(tmpdir(), "avs-backup-"));
    goal = join(t, "goal.git");
    spawnSync("git", ["init", "-q", "--bare", goal]);
    isPrivate = true;
    backupWorld.isPrivate = () => isPrivate;
    backupWorld.address = () => goal;
    Object.assign(process.env, IDENT);
  });

  const repo = (content: string) => {
    const r = join(t, "repo");
    mkdirSync(r);
    git(r, "init", "-q", "-b", "main");
    writeFileSync(join(r, "file.txt"), content);
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "one");
    return r;
  };
  const branches = () => spawnSync("git", ["-C", goal, "for-each-ref", "--format=%(refname)"], { encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean);
  const tree = () => git(goal, "ls-tree", "-r", "--name-only", "state").split(/\s+/).filter(Boolean);

  it("a clean repository is pushed without adding a remote", () => {
    const r = repo("harmless\n");
    backUpRepo("x", r);
    expect(branches()).toEqual(["refs/heads/main"]);
    expect(git(r, "remote")).toBe("");
  });

  it("tags of old code stay on this Mac, other tags are pushed", () => {
    const r = repo("harmless\n");
    git(r, "tag", "v1");
    git(r, "tag", "archiv/old-shell");
    git(r, "tag", "archive/old-ui");
    backUpRepo("x", r);
    expect(branches()).toEqual(["refs/heads/main", "refs/tags/v1"]);
  });

  it("a key stops the push and the report names no value", () => {
    const r = repo(`token = ${KEY}\n`);
    let error: Error | undefined;
    try {
      backUpRepo("x", r);
    } catch (e) {
      error = e as Error;
    }
    expect(error).toBeInstanceOf(Aborted);
    expect(branches()).toEqual([]);
    expect(error!.message).toContain("file.txt");
    expect(error!.message).not.toContain(KEY);
  });

  it("only new commits are checked", () => {
    const r = repo("harmless\n");
    backUpRepo("x", r);
    writeFileSync(join(r, "two.txt"), `token = ${KEY}\n`);
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "two");
    expect(() => backUpRepo("x", r)).toThrow(Aborted);
  });

  it("a checksum is no finding", () => {
    const r = repo(`{"api_key_sha256": "${SHA}"}\n`);
    backUpRepo("x", r);
    expect(branches()).toEqual(["refs/heads/main"]);
  });

  it("not private means no push", () => {
    const r = repo("harmless\n");
    isPrivate = false;
    expect(() => backUpRepo("x", r)).toThrow(Aborted);
    expect(branches()).toEqual([]);
  });

  it("the state leaves out a file with a key and the git folder", () => {
    const source = join(t, "source");
    mkdirSync(join(source, ".git"), { recursive: true });
    writeFileSync(join(source, ".git", "HEAD"), "x");
    writeFileSync(join(source, "LESSONS.md"), "Learned.\n");
    writeFileSync(join(source, "touchy.md"), `token = ${KEY}\n`);
    const hits = backUpState(join(t, "copy"), { ceo: source }, "x");
    expect(hits.map(([, d]) => d)).toEqual(["ceo/touchy.md"]);
    expect(branches()).toEqual(["refs/heads/state"]);
    expect(tree()).toEqual(["ceo/LESSONS.md"]);
  });

  it("folders of an earlier layout leave the copy", () => {
    const source = join(t, "source");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "LESSONS.md"), "Learned.\n");
    const copy = join(t, "copy");
    mkdirSync(join(copy, "old-units", "locked"), { recursive: true });
    writeFileSync(join(copy, "old-units", "locked", "x.md"), "x\n");
    chmodSync(join(copy, "old-units", "locked"), 0o555); // read-only folders come along from the sources
    backUpState(copy, { ceo: source }, "x");
    expect(existsSync(join(copy, "old-units"))).toBe(false);
    expect(tree()).toEqual(["ceo/LESSONS.md"]);
  });

  it("block logs of months long past are packed into the log archive", () => {
    const logs = join(t, "logs");
    for (const d of ["20310105-101010-kpi-codex", "sales/20310110-090000", "sales/20310301-090000", "board"]) mkdirSync(join(logs, d), { recursive: true });
    writeFileSync(join(logs, "sales", "20310110-090000", "prompt.md"), "x\n");
    writeFileSync(join(logs, "service.log"), "x\n");
    expect(packOldLogs(30, new Date("2031-03-15T12:00:00Z"), logs)).toEqual(["2031-01"]);
    expect(existsSync(join(logs, "archive", "2031-01.tar.gz"))).toBe(true);
    expect(existsSync(join(logs, "sales", "20310110-090000"))).toBe(false);
    expect(existsSync(join(logs, "20310105-101010-kpi-codex"))).toBe(false);
    expect(existsSync(join(logs, "sales", "20310301-090000"))).toBe(true); // this month stays
    const list = spawnSync("tar", ["-tzf", join(logs, "archive", "2031-01.tar.gz")], { encoding: "utf8" }).stdout;
    expect(list).toContain("sales/20310110-090000/prompt.md");
    expect(packOldLogs(30, new Date("2031-03-15T12:00:00Z"), logs)).toEqual([]);
  });

  it("installed libraries stay out", () => {
    const source = join(t, "source");
    const lib = join(source, "case", "deps");
    mkdirSync(join(lib, "package-1.0.dist-info"), { recursive: true });
    mkdirSync(join(lib, "package"));
    writeFileSync(join(lib, "package", "consts.py"), `api_key = '${KEY}'\n`);
    writeFileSync(join(source, "case", "REPORT.md"), "Checked.\n");
    const copy = join(t, "copy");
    mkdirSync(join(copy, "ceo", "case", "deps"), { recursive: true });
    writeFileSync(join(copy, "ceo", "case", "deps", "old.py"), "x\n");
    expect(backUpState(copy, { ceo: source }, "x")).toEqual([]);
    expect(tree()).toEqual(["ceo/case/REPORT.md"]);
  });

  it("the mailbox backup holds only assignment data", () => {
    const state = join(t, "state");
    const mailbox = join(state, "mailbox");
    mkdirSync(mailbox, { recursive: true });
    const mail = { id: "fakecase", from: "customer@example.com", to: ["studio@example.com"], created_at: "2031-11-12T08:00:00Z",
      message_id: "<fakecase@example.com>" };
    const content = { ...mail, subject: "FAKE-SUBJECT", text: "FAKE-TEXT", attachments: [{ name: "FAKE-FILE.pdf" }], other_kinds: "FAKE-EXTRA" };
    const old = "2031-11-12T08-00-00_fakecase.json";
    const pending = "2031-11-12T08-01-00_pending.pending";
    writeFileSync(join(mailbox, old), JSON.stringify(content));
    writeFileSync(join(mailbox, pending), JSON.stringify({ ...content, id: "pending" }));
    writeFileSync(join(mailbox, "interim.tmp"), "FAKE-TEMP");
    writeFileSync(join(state, "mail_unread.json"), '["fakecase", "pending"]');
    mkdirSync(join(state, "units"));
    for (const path of ["approvals.json", "units/posts.json"]) {
      writeFileSync(join(state, path), "{}");
      for (const suffix of [".lock", ".lock.left", ".lock.left.left"]) symlinkSync("123", join(state, path + suffix));
    }
    mkdirSync(join(state, "hq-tls"), { recursive: true });
    writeFileSync(join(state, "hq-tls", "cert.pem"), "FAKE-CERT"); // HQ's certificate stays out
    const copy = join(t, "copy");
    mkdirSync(join(copy, "state", "mailbox"), { recursive: true });
    writeFileSync(join(copy, "state", "mailbox", "old-state.json"), JSON.stringify(content));
    backUpState(copy, { state }, "x");
    const restore = join(t, "restore");
    spawnSync("git", ["clone", "-q", "-b", "state", goal, restore]);
    const restored = join(restore, "state", "mailbox");
    expect(JSON.parse(readFileSync(join(restored, old), "utf8"))).toEqual(mail);
    expect(JSON.parse(readFileSync(join(restored, pending), "utf8"))).toEqual({ ...mail, id: "pending" });
    expect(readdirSync(restored).sort()).toEqual([old, pending].sort());
    expect(JSON.parse(readFileSync(join(restore, "state", "mail_unread.json"), "utf8"))).toEqual(["fakecase", "pending"]);
    expect(readdirSync(join(restore, "state")).filter((n) => n.startsWith("approvals.json"))).toEqual(["approvals.json"]);
    expect(readdirSync(join(restore, "state", "units"))).toEqual(["posts.json"]);
    expect(existsSync(join(restore, "state", "hq-tls"))).toBe(false);
    expect(JSON.parse(readFileSync(join(mailbox, old), "utf8"))).toEqual(content);
    const live = { ...mailFiles };
    Object.assign(mailFiles, { mailbox: restored, unread: join(restore, "state", "mail_unread.json") });
    mailFiles.files = join(restore, "mail_files");
    try {
      expect(inbox.unread()).toEqual(["fakecase"]);
      expect(inbox.situation().join("\n")).toContain("Mail content is not available");
    } finally {
      Object.assign(mailFiles, live);
    }
  });

  it("a missing check never counts as clean", () => {
    backupWorld.run = () => ({ status: 2, stdout: "", stderr: "", pid: 0, output: [], signal: null });
    expect(() => findings("dir", t)).toThrow(Aborted);
  });
});

describe("git results for the state copy", () => {
  it.each([
    ["rev-parse", null], ["rev-parse", 128], ["push", null], ["push", 1], ["rev-parse", 1],
  ] as const)("handles git %s returning %s", (command, status) => {
    const dir = mkdtempSync(join(tmpdir(), "avs-state-result-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    backupWorld.remote = () => true;
    backupWorld.isPrivate = () => true;
    backupWorld.address = () => join(dir, "remote");
    let pushed = false;
    backupWorld.run = (args) => {
      if (args.includes("push")) pushed = true;
      const code = args.includes(command) ? status : 0;
      const stdout = args.includes("rev-parse") && code === 0 ? SHA : "";
      return { status: code, stdout, stderr: "private diagnostic", pid: 0, output: [], signal: code === null ? "SIGTERM" : null };
    };
    const copy = () => backUpState(join(dir, "copy"), {}, "test");
    if (command === "rev-parse" && status === 1) expect(copy()).toEqual([]); // no commit yet
    else expect(copy).toThrow(new RegExp(`^git ${command}: (?:exit \\d+|stopped)$`));
    expect(pushed).toBe(command === "push");
  });
});

describe("state copy without a GitHub account", () => {
  it("is kept with its history on this machine, asks GitHub nothing and is no problem", () => {
    const t = mkdtempSync(join(tmpdir(), "avs-backup-local-"));
    const source = join(t, "source");
    mkdirSync(source);
    writeFileSync(join(source, "LESSONS.md"), "Learned.\n");
    const asked: string[] = [];
    backupWorld.remote = () => false;
    backupWorld.isPrivate = (name) => {
      asked.push(name);
      return false;
    };
    Object.assign(process.env, IDENT);
    const copy = join(t, "copy");
    expect(backUpState(copy, { ceo: source }, "x")).toEqual([]);
    writeFileSync(join(source, "LESSONS.md"), "Learned more.\n");
    backUpState(copy, { ceo: source }, "x");
    expect(asked).toEqual([]);
    expect(git(copy, "log", "--format=%s").trim().split("\n")).toHaveLength(2);
    expect(readFileSync(join(copy, "ceo", "LESSONS.md"), "utf8")).toBe("Learned more.\n");
    expect(git(copy, "remote").trim()).toBe("");
  });
});

describe("message to the founder", () => {
  it("the founder hears only about problems", async () => {
    const sent: string[] = [];
    backupWorld.notify = (text) => sent.push(text);
    backupRun.backUpData = () => 0;
    backupRun.backUpRepo = () => undefined;
    backupRun.backUpState = () => [];
    expect(await backupRun.main()).toBe(0);
    expect(sent).toEqual([]);
    backupRun.backUpRepo = () => {
      throw new Aborted("broken");
    };
    expect(await backupRun.main()).toBe(1);
    expect(sent[0]).toContain("broken");
  });
});

describe("daily copy of the project data", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "avs-data-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  });
  const write = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const sqlite = (db: string, sql: string) => {
    const p = spawnSync("sqlite3", [db, sql], { encoding: "utf8" });
    if (p.status !== 0) throw new Error(p.stderr);
    return p.stdout;
  };

  it("refuses symlinked roots", () => {
    const source = join(root, "data");
    write(join(source, "synthetic.txt"), "synthetic");
    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(source, join(root, "data-link"));
    symlinkSync(outside, join(root, "backup-link"));
    expect(() => backUpData(join(root, "data-link"), join(root, "backup"), "2031-11-19")).toThrow();
    expect(existsSync(join(root, "backup"))).toBe(false);
    expect(() => backUpData(source, join(root, "backup-link"), "2031-11-19")).toThrow();
    expect(readdirSync(outside)).toEqual([]);
  });

  it("the retention ignores non-date directories and symlinks", () => {
    write(join(root, "data", "project", "synthetic.txt"), "synthetic");
    const backup = join(root, "backup");
    for (let day = 1; day <= 15; day++) mkdirSync(join(backup, `2031-10-${String(day).padStart(2, "0")}`), { recursive: true });
    for (const name of ["000-unrelated", "2031-99-99", "2099-01-01"]) write(join(backup, name, "keep.txt"), "keep");
    const outside = join(root, "outside");
    write(join(outside, "keep.txt"), "keep");
    symlinkSync(outside, join(backup, "000-link"));
    expect(backUpData(join(root, "data"), backup, "2031-11-19")).toBe(1);
    for (const name of ["000-unrelated", "2031-99-99", "2099-01-01"]) expect(readFileSync(join(backup, name, "keep.txt"), "utf8")).toBe("keep");
    expect(lstatSync(join(backup, "000-link")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(backup, "2031-10-01"))).toBe(false);
    expect(existsSync(join(backup, "2031-10-02"))).toBe(false);
    expect(statSync(join(backup, "2031-10-03")).isDirectory()).toBe(true);
  });

  it("refuses a symlink in the source", () => {
    mkdirSync(join(root, "data", "project"), { recursive: true });
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "private synthetic content");
    symlinkSync(outside, join(root, "data", "project", "linked.txt"));
    expect(() => backUpData(join(root, "data"), join(root, "backup"), "2031-11-19")).toThrow();
    expect(existsSync(join(root, "backup", "2031-11-19", "project", "linked.txt"))).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("private synthetic content");
  });

  it("a failed daily copy preserves the previous backup", () => {
    write(join(root, "data", "project", "synthetic.txt"), "new synthetic content");
    const backup = join(root, "backup", "2031-11-19", "project", "synthetic.txt");
    write(backup, "previous backup");
    dataCopy.copy = (_source, staged) => {
      writeFileSync(staged, "partial");
      throw new Error("synthetic interruption");
    };
    expect(() => backUpData(join(root, "data"), join(root, "backup"), "2031-11-19")).toThrow("synthetic interruption");
    expect(readFileSync(backup, "utf8")).toBe("previous backup");
    expect(readdirSync(join(backup, ".."))).toEqual(["synthetic.txt"]);
  });

  it("the daily copy does not overwrite a hard-linked file", () => {
    write(join(root, "data", "project", "synthetic.txt"), "new synthetic content");
    const backup = join(root, "backup", "2031-11-19", "project", "synthetic.txt");
    mkdirSync(join(backup, ".."), { recursive: true });
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "must remain unchanged");
    linkSync(outside, backup);
    expect(backUpData(join(root, "data"), join(root, "backup"), "2031-11-19")).toBe(1);
    expect(readFileSync(outside, "utf8")).toBe("must remain unchanged");
    expect(readFileSync(backup, "utf8")).toBe("new synthetic content");
  });

  it("a failed SQLite backup preserves the previous backup", () => {
    write(join(root, "data", "project", "synthetic.sqlite3"), "not a database");
    const backup = join(root, "backup", "2031-11-19", "project", "synthetic.sqlite3");
    write(backup, "previous backup");
    expect(() => backUpData(join(root, "data"), join(root, "backup"), "2031-11-19")).toThrow();
    expect(readFileSync(backup, "utf8")).toBe("previous backup");
    expect(readdirSync(join(backup, ".."))).toEqual(["synthetic.sqlite3"]);
  });

  it("the daily project backup directory is private", () => {
    write(join(root, "data", "project", "synthetic.txt"), "synthetic");
    const day = join(root, "backup", "2031-11-19");
    mkdirSync(day, { recursive: true, mode: 0o755 });
    expect(backUpData(join(root, "data"), join(root, "backup"), "2031-11-19")).toBe(1);
    expect(statSync(day).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(day, "project", "synthetic.txt"), "utf8")).toBe("synthetic");
  });

  it("refuses a symlinked day", () => {
    write(join(root, "data", "project", "synthetic.txt"), "synthetic");
    mkdirSync(join(root, "backup"));
    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(root, "backup", "2031-11-19"));
    expect(() => backUpData(join(root, "data"), join(root, "backup"), "2031-11-19")).toThrow();
    expect(readdirSync(outside)).toEqual([]);
  });

  it("the daily local copy of project data keeps 14 days", () => {
    mkdirSync(join(root, "data", "club"), { recursive: true });
    const db = join(root, "data", "club", "app.sqlite3");
    sqlite(db, "create table guest (name text); insert into guest values ('Synthetic guest');");
    writeFileSync(join(root, "data", "club", "note.txt"), "x");
    for (let i = 0; i < 15; i++) mkdirSync(join(root, "backups", `2031-10-${String(i + 1).padStart(2, "0")}`), { recursive: true });
    expect(backUpData(join(root, "data"), join(root, "backups"), "2031-11-18")).toBe(2);
    expect(sqlite(join(root, "backups", "2031-11-18", "club", "app.sqlite3"), "select name from guest").trim()).toBe("Synthetic guest");
    const days = readdirSync(join(root, "backups")).sort();
    expect([days.length, days[days.length - 1]]).toEqual([14, "2031-11-18"]);
  });

  describe("SQLite", () => {
    const DAY = "2031-11-19";
    const GUEST = "create table guest (name text); insert into guest values ('Synthetic guest');";
    const ROWS = "with recursive c(n) as (select 1 union all select n + 1 from c where n < 3000) insert into t select hex(randomblob(200)) from c;";
    const backUp = () => backUpData(join(root, "data"), join(root, "backup"), DAY);
    const source = (...path: string[]) => {
      const file = join(root, "data", ...path);
      mkdirSync(join(file, ".."), { recursive: true });
      return file;
    };
    const copied = (...path: string[]) => join(root, "backup", DAY, ...path);
    const guests = (db: string) => sqlite(db, "pragma integrity_check; select name from guest;").trim();
    /** Every file below a folder with its content, to see that nothing was added or changed. Every reader writes its mark into a -shm. */
    const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()
      .map((f) => [f, statSync(join(dir, f)).isFile() && !f.endsWith(".db3-shm") && !f.endsWith(".sqlite3-shm") ? readFileSync(join(dir, f), "base64") : ""]);
    const writer = async (db: string, sql: string) => {
      const server = spawn("sqlite3", [db], { stdio: ["pipe", "pipe", "inherit"] });
      onTestFinished(() => { if (!server.killed) server.kill("SIGKILL"); });
      server.stdin.write(`${sql}\n.print ready\n`);
      await new Promise<void>((ready, reject) => {
        server.once("error", reject);
        server.stdout.on("data", (d: Buffer) => d.includes("ready") && ready());
      });
      return () => new Promise<void>((done) => {
        server.once("exit", () => done());
        server.kill("SIGKILL");
      });
    };
    /** A database in WAL mode whose last row is only in its -wal, open in another process. */
    const open = async (db: string) => {
      const crash = await writer(db, `pragma journal_mode=wal; pragma wal_autocheckpoint=0; ${GUEST}`);
      expect(statSync(db + "-wal").size).toBeGreaterThan(0);
      return crash;
    };

    it.each([["project", "app.db3"], ["project", "store"], ["project", "trips-journal"], ["project", "app.sqlite3"],
      ["Kim's guest list", "app.sqlite3"], ["Kim's guest list", "Kim's \"new\" \\ data.db3"]])("in WAL mode and open is copied complete: %s/%s", async (project, name) => {
      const db = source(project, name);
      await open(db);
      const before = readdirSync(source(project)).sort();
      expect(before).toEqual([name, `${name}-shm`, `${name}-wal`]);
      expect(backUp()).toBe(1);
      expect(readdirSync(copied(project))).toEqual([name]);
      expect(guests(copied(project, name))).toBe("ok\nSynthetic guest");
      expect(readdirSync(source(project)).sort()).toEqual(before);
    });

    it.each(["app.db3", "app.sqlite3"].flatMap((name) => [
      [name, "closed properly", true, []], [name, "closed, an empty -wal left", true, ["-wal"]], [name, "closed, only the -shm left", true, ["-shm"]],
      [name, "after a crash", false, ["-shm", "-wal"]], [name, "after a crash, the -shm lost", false, ["-wal"]],
    ] as [string, string, boolean, string[]][]))("in WAL mode, %s is copied complete and its folder stays as it was: %s", async (name, _state, closed, left) => {
      const db = source("project", name);
      const crash = await open(db);
      const shm = readFileSync(db + "-shm");
      await crash();
      if (closed) {
        sqlite(db, "pragma wal_checkpoint(truncate);");
        for (const end of ["-wal", "-shm"]) rmSync(db + end, { force: true });
        for (const end of left) writeFileSync(db + end, end === "-shm" ? shm : "");
      } else if (!left.includes("-shm")) rmSync(db + "-shm");
      const before = files(join(root, "data"));
      expect(before.map(([f]) => f)).toEqual(["project", ...["", ...left].map((end) => join("project", name + end))]);
      expect(backUp()).toBe(1);
      expect(files(join(root, "data"))).toEqual(before);
      expect(readdirSync(copied("project"))).toEqual([name]);
      expect(guests(copied("project", name))).toBe("ok\nSynthetic guest");
    });

    it("ordinary files are copied as they are, also when they are named like SQLite's own", () => {
      sqlite(source("project", "app.db3"), GUEST);
      mkdirSync(source("project", "photos"));
      const names = ["photos-journal", "trip", "trip-journal", "notes-wal", "list-shm", "empty.db3", "text.db3"];
      for (const name of names) writeFileSync(source("project", name), name === "empty.db3" ? "" : `SQLite is mentioned in ${name}`);
      const before = files(join(root, "data"));
      expect(backUp()).toBe(8);
      expect(files(join(root, "data"))).toEqual(before);
      for (const name of names) expect(readFileSync(copied("project", name))).toEqual(readFileSync(source("project", name)));
      expect(guests(copied("project", "app.db3"))).toBe("ok\nSynthetic guest");
    });

    it.each(["-wal", "-shm", "-journal"])("rejects a linked %s before replacing a good database copy", (suffix) => {
      const db = source("project", "store.db3");
      sqlite(db, GUEST);
      const previous = copied("project", "store.db3");
      write(previous, "previous backup");
      write(join(root, "other"), "");
      symlinkSync(join(root, "other"), db + suffix);
      expect(backUp).toThrow("symlinks");
      expect(readFileSync(previous, "utf8")).toBe("previous backup");
    });

    const broken: [string, (db: string) => unknown][] = [
      ["cut short", (db) => {
        sqlite(db, `create table t (v); ${ROWS}`);
        truncateSync(db, 4096 * 20);
      }],
      ["only its header left", (db) => writeFileSync(db, Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(5000, 9)]))],
      ["only its header left, in WAL mode", (db) => writeFileSync(db, Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(5000, 2)]))],
      ["its server killed while it changed rows", async (db) => {
        sqlite(db, `create table t (v); ${ROWS}`);
        // With a small cache the writer has to flush pages before the end of the transaction.
        const crash = await writer(db, `pragma cache_size=2; pragma cache_spill=2; begin; update t set v = hex(randomblob(200)); ${ROWS}`);
        await crash();
        expect(readFileSync(db + "-journal").toString("hex", 0, 4)).toBe("d9d505f9"); // needed to undo it
      }],
      ["sqlite3 killed", (db) => {
        sqlite(db, GUEST);
        const bin = mkdtempSync(join(root, "avs-bin-"));
        writeFileSync(join(bin, "sqlite3"), "#!/bin/sh\nkill -9 $$\n", { mode: 0o755 });
        process.env.PATH = `${bin}:${process.env.PATH}`;
      }],
      ["sqlite3 not installed", (db) => {
        sqlite(db, GUEST);
        process.env.PATH = mkdtempSync(join(root, "avs-bin-"));
      }],
      ["locked by a writer", (db) => writer(db, `${GUEST}\nbegin exclusive;`)],
    ];
    it.each(["app.db3", "app.sqlite3"].flatMap((name) => broken.map(([state, make]) => [name, state, make] as const)))("that cannot be copied is an error and the earlier copy stays: %s, %s", async (name, _state, make) => {
      await make(source("project", name));
      write(copied("project", name), "previous backup");
      const before = files(join(root, "data"));
      expect(() => backUp()).toThrow("SQLite backup failed");
      expect(files(join(root, "data"))).toEqual(before);
      expect(files(join(root, "backup", DAY))).toEqual([["project", ""], [join("project", name), Buffer.from("previous backup").toString("base64")]]);
    });

    it("in WAL mode, closed and write-protected is copied complete", () => {
      const db = source("project", "app.db3");
      sqlite(db, `pragma journal_mode=wal; ${GUEST} pragma wal_checkpoint(truncate);`);
      for (const end of ["-wal", "-shm"]) rmSync(db + end, { force: true });
      chmodSync(db, 0o444);
      expect(backUp()).toBe(1);
      expect(guests(copied("project", "app.db3"))).toBe("ok\nSynthetic guest");
      expect(statSync(copied("project", "app.db3")).mode & 0o777).toBe(0o600);
    });

    it("opened by its server while a closed one is read is an error", () => {
      const db = source("project", "app.db3");
      sqlite(db, `pragma journal_mode=wal; ${GUEST} pragma wal_checkpoint(truncate);`);
      for (const end of ["-wal", "-shm"]) rmSync(db + end, { force: true });
      dataCopy.copy = (from, to) => {
        savedCopy.copy(from, to);
        writeFileSync(db + "-wal", "new rows");
      };
      expect(() => backUp()).toThrow("SQLite backup failed");
      expect(readdirSync(copied("project"))).toEqual([]);
    });
  });
});
