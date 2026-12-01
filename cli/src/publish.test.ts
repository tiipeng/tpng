import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishPublic, publishSettings, type PublishSettings } from "./publish.js";

// Publishing brings only checked, committed code into the public repository, without history and without private
// words or keys, as one commit with the publisher's name.

let t: string;
let code: string;
let target: string;
let lines: string[];
const git = (dir: string, ...args: string[]) => {
  const p = spawnSync("git", ["-C", dir, "-c", "user.name=Dev", "-c", "user.email=dev@private.example", ...args], { encoding: "utf8" });
  if (p.status) throw new Error(p.stderr);
  return p.stdout;
};
const hasGitleaks = spawnSync("gitleaks", ["version"]).status === 0;

beforeEach(() => {
  t = mkdtempSync(join(tmpdir(), "avs-publish-test-"));
  lines = [];
  // the public repository with its first commit
  target = join(t, "public.git");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", target]);
  const seed = join(t, "seed");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "README.md"), "first\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "first");
  git(seed, "push", "-q", target, "main");
  // the private code
  code = join(t, "code");
  mkdirSync(code);
  git(code, "init", "-q", "-b", "main");
  writeFileSync(join(code, "README.md"), "a tool\n");
  writeFileSync(join(code, "notes.txt"), "kept local\n");
  writeFileSync(join(code, ".gitignore"), "notes.txt\n");
  git(code, "add", "-A");
  git(code, "commit", "-q", "-m", "A tool that helps");
});
afterEach(() => rmSync(t, { recursive: true, force: true }));

const settings = (more: Partial<PublishSettings> = {}): PublishSettings =>
  ({ repo: target, author: "Robin Example <robin@public.example>", check: "true", private_words: ["private.example"], ...more });
const publish = (more: Partial<PublishSettings> = {}, dryRun = false) => publishPublic(code, settings(more), { dryRun, print: (l) => lines.push(l) });
const published = (...args: string[]) => git(target, ...args);

describe.skipIf(!hasGitleaks)("avs publish", () => {
  it("publishes the committed files as one commit with the publisher's name, and only once", async () => {
    expect(await publish()).toBe(0);
    expect(published("log", "-1", "--format=%an <%ae>|%cn <%ce>")).toBe("Robin Example <robin@public.example>|Robin Example <robin@public.example>\n");
    expect(published("show", "main:README.md")).toBe("a tool\n");
    expect(() => published("show", "main:notes.txt")).toThrow(); // not tracked, not published
    const source = git(code, "rev-parse", "HEAD").trim();
    expect(published("log", "-1", "--format=%B")).toContain(`Source: ${source}`);
    expect(await publish()).toBe(0);
    expect(lines.at(-1)).toContain("already has this version");
    expect(published("rev-list", "--count", "main")).toBe("2\n");

    writeFileSync(join(code, "README.md"), "a better tool\n");
    git(code, "commit", "-q", "-am", "The tool explains itself");
    expect(await publish()).toBe(0);
    expect(published("log", "-1", "--format=%B")).toMatch(/^The tool explains itself\n\n- The tool explains itself\n\nSource: [0-9a-f]{40}/);
  });

  it("stops for a failed check, uncommitted changes, private words or a key, and a dry run pushes nothing", async () => {
    expect(await publish({ check: "false" })).toBe(1);
    expect(lines.at(-1)).toContain("did not pass");

    writeFileSync(join(code, "README.md"), "changed\n");
    expect(await publish()).toBe(1);
    expect(lines.at(-1)).toContain("Commit your changes first");
    git(code, "checkout", "README.md");

    writeFileSync(join(code, "contact.md"), "Write to dev@private.example\n");
    git(code, "add", "-A");
    git(code, "commit", "-q", "-m", "contact");
    expect(await publish()).toBe(1);
    expect(lines.at(-1)).toContain("contact.md (private.example)");

    writeFileSync(join(code, "contact.md"), "Write to us through the website\n");
    writeFileSync(join(code, "token.txt"), `token = ${"ghp_" + "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5"}\n`);
    git(code, "add", "-A");
    git(code, "commit", "-q", "-m", "token");
    expect(await publish()).toBe(1);
    expect(lines.at(-1)).toContain("Possible keys");
    expect(lines.at(-1)).not.toContain("aB3dE5");

    git(code, "rm", "-q", "token.txt");
    git(code, "commit", "-q", "-m", "no token");
    expect(await publish({}, true)).toBe(0);
    expect(lines.at(-1)).toContain("Dry run");
    expect(published("rev-list", "--count", "main")).toBe("1\n");
  });

  it("reads its settings next to the code", () => {
    expect(publishSettings(code)).toContain("publish.local.json is missing");
    writeFileSync(join(code, "publish.local.json"), JSON.stringify({ repo: target, author: "Robin" }));
    expect(publishSettings(code)).toContain("needs repo and author");
    writeFileSync(join(code, "publish.local.json"), JSON.stringify({ repo: target, author: "Robin Example <robin@public.example>" }));
    expect(publishSettings(code)).toMatchObject({ repo: target });
  });
});
