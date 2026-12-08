import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFolders, folder, paths } from "@avs/core";
import { killGroup } from "@avs/runtimes";
import { lock } from "./service.js";
import { setUpCompany, type TestCompany } from "./testing/company.js";

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany();
});
afterEach(() => t.restore());

describe("a process number from before a reboot", () => {
  it("does not keep the service from starting when another program has it now", async () => {
    const other = spawn("sleep", ["30"]);
    const service = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "x/bin/service.js"]);
    try {
      await new Promise((r) => setTimeout(r, 300));
      writeFileSync(join(paths.state, "service.lock"), String(service.pid));
      expect(lock()).toBe(false);
      writeFileSync(join(paths.state, "service.lock"), String(other.pid));
      expect(lock()).toBe(true);
    } finally {
      other.kill();
      service.kill();
    }
  });

  it("does not end whatever has it now; a block left from a crash is ended", async () => {
    const left = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    const ended = new Promise((r) => left.on("exit", (_, signal) => r(signal)));
    killGroup(left.pid!, new Date(0));
    await new Promise((r) => setTimeout(r, 200));
    expect(left.signalCode).toBeNull();
    killGroup(left.pid!, new Date());
    expect(await ended).toBe("SIGKILL");
  });
});

it("a folder an update brings is created, the founder's own project folder is not", () => {
  rmSync(folder("added_skills"), { recursive: true, force: true });
  expect(createFolders()).toContain(folder("added_skills"));
  expect(existsSync(folder("added_skills"))).toBe(true);
  expect(createFolders()).toEqual([]);
});
