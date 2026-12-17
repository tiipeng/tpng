import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromeHolds, copyProfile, releaseProfile, takeProfile } from "./browser-lease.js";

describe("the lease on the signed-in browser profile", () => {
  const dirs: string[] = [];
  const profile = () => {
    const root = mkdtempSync(join(tmpdir(), "avs-lease-"));
    dirs.push(root);
    const p = join(root, "profile");
    mkdirSync(join(p, "Default", "Cache"), { recursive: true });
    writeFileSync(join(p, "Default", "Cookies"), "c");
    writeFileSync(join(p, "Default", "Cache", "data_0"), "x");
    return p;
  };
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("the first block uses the profile itself, a second one at the same time does not", () => {
    const p = profile();
    expect(takeProfile(p)).toBe(true);
    expect(takeProfile(p)).toBe(false);
    releaseProfile(p);
    expect(takeProfile(p)).toBe(true);
  });

  it("a lease left by a block that is gone does not block the next one", () => {
    const p = profile();
    writeFileSync(p + ".lease", "999999999");
    expect(takeProfile(p)).toBe(true);
  });

  it("a running Chrome that holds the profile counts, one that is gone does not", () => {
    const p = profile();
    const host = hostname().split(".")[0];
    symlinkSync(`${host}-${process.pid}`, join(p, "SingletonLock"));
    expect(chromeHolds(p)).toBe(true);
    expect(takeProfile(p)).toBe(false);
    expect(existsSync(p + ".lease")).toBe(false);
    rmSync(join(p, "SingletonLock"));
    symlinkSync(`${host}-999999999`, join(p, "SingletonLock"));
    expect(chromeHolds(p)).toBe(false);
  });

  it.skipIf(spawnSync("flock", ["-V"]).error)("where the browser's script locks the profile, its lock counts, and a dead Chrome's lock goes", () => {
    const p = profile();
    writeFileSync(p + ".lock", "");
    symlinkSync(`${hostname().split(".")[0]}-${process.pid}`, join(p, "SingletonLock")); // in the cage always process 2
    expect(takeProfile(p)).toBe(true);
    expect(existsSync(join(p, "SingletonLock"))).toBe(false);
  });

  it("the copy has the sign-ins without Chrome's locks and caches", () => {
    const p = profile();
    symlinkSync(`${hostname()}-1`, join(p, "SingletonLock"));
    const copy = copyProfile(p);
    expect(copy.startsWith(p + ".copies/")).toBe(true); // where the browser's cage lets it in
    expect(existsSync(join(copy, "Default", "Cookies"))).toBe(true);
    expect(readdirSync(join(copy, "Default"))).not.toContain("Cache");
    expect(readdirSync(copy)).not.toContain("SingletonLock");
  });

  it("a copy a stopped block left behind goes after a day", () => {
    const p = profile();
    const left = copyProfile(p);
    const day = new Date(Date.now() - 25 * 60 * 60_000);
    utimesSync(left, day, day);
    const fresh = copyProfile(p);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
});
