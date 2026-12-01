import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { browserHandoff, browserHandoffWorld, browserProfileBusy, browserProfileOwner } from "@avs/runtimes";

const original = { ...browserHandoffWorld };
const temp = mkdtempSync(join(tmpdir(), "avs-browser-handoff-"));
const profile = join(temp, "profile");
mkdirSync(profile);
afterEach(() => {
  Object.assign(browserHandoffWorld, original);
  rmSync(join(profile, "SingletonLock"), { force: true });
});
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));

it("hands the real profile to a matching visible browser and waits for it to close", () => {
  const calls: [string, string[]][] = [];
  browserHandoffWorld.profile = () => profile;
  browserHandoffWorld.candidates = () => ["incompatible", "matching"];
  browserHandoffWorld.version = (path) => path === "matching" || path === "headless" ? "156.0.1.2" : "158.0.0.1";
  browserHandoffWorld.headless = () => "headless";
  browserHandoffWorld.run = (path, args) => { calls.push([path, args]); return 0; };
  expect(browserHandoff(() => {})).toBe(0);
  expect(calls).toEqual([["matching", [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"]]]);
});

it("does not launch when the profile is in use or no matching visible browser exists", () => {
  browserHandoffWorld.profile = () => profile;
  browserHandoffWorld.headless = () => "headless";
  browserHandoffWorld.candidates = () => ["other"];
  browserHandoffWorld.version = (path) => path === "headless" ? "156.0.1.2" : "158.0.0.1";
  browserHandoffWorld.run = () => { throw new Error("must not launch"); };
  const messages: string[] = [];
  expect(browserHandoff((line) => messages.push(line))).toBe(1);
  expect(messages.join(" ")).toContain("matching visible browser");
  symlinkSync("owner", join(profile, "SingletonLock"));
  messages.length = 0;
  expect(browserHandoff((line) => messages.push(line))).toBe(1);
  expect(messages.join(" ")).toContain("in use");
});

it("finds a visible browser installed by the company", () => {
  browserHandoffWorld.tools = () => temp;
  const binary = join(temp, "company", "browsers", "chromium-1234", "chrome-mac-arm64",
    "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
  mkdirSync(join(binary, ".."), { recursive: true });
  writeFileSync(binary, "synthetic");
  expect(browserHandoffWorld.candidates()).toContain(binary);
});

it("a lock left by a browser that is gone does not hold the profile", () => {
  // a crashed or hard-stopped Chrome leaves its lock; the agent would otherwise wait for ever
  browserHandoffWorld.profile = () => profile;
  const host = hostname().split(".")[0];
  symlinkSync(`${host}-2147483646`, join(profile, "SingletonLock"));
  expect(browserProfileBusy()).toBe(false);
  rmSync(join(profile, "SingletonLock"));
  symlinkSync(`${host}-${process.pid}`, join(profile, "SingletonLock"));
  expect(browserProfileBusy(), "a running browser holds it").toBe(true);
  expect(browserProfileOwner()).toBe(process.pid);
  rmSync(join(profile, "SingletonLock"));
  symlinkSync("othermac-2147483646", join(profile, "SingletonLock"));
  expect(browserProfileBusy(), "another computer's lock is not judged").toBe(true);
  expect(browserProfileOwner()).toBeNull();
});
