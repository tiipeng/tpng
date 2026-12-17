import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { packOldLogs } from "./logs.js";

const now = new Date("2031-12-31T12:00:00Z"), old = "20311020-090000";

it("never packs or removes blocks through a linked role folder", () => {
  const home = mkdtempSync(join(tmpdir(), "role-link-"));
  try {
    const logs = join(home, "logs"), other = join(home, "other");
    mkdirSync(logs);
    mkdirSync(join(other, old), { recursive: true });
    writeFileSync(join(other, old, "marker"), "outside");
    symlinkSync(other, join(logs, "sales"));
    assert.deepEqual(packOldLogs(30, now, logs), []);
    assert.ok(existsSync(join(other, old, "marker")));
    assert.throws(() => packOldLogs(30, now, join(logs, "sales")), /directory/);
    assert.throws(() => packOldLogs(30, now, join(logs, "sales") + "/"), /directory/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("refuses an archive link and skips a destination already occupied by a dangling link", () => {
  const home = mkdtempSync(join(tmpdir(), "archive-link-"));
  try {
    const logs = join(home, "logs"), other = join(home, "other"), archive = join(logs, "archive");
    mkdirSync(join(logs, old), { recursive: true });
    mkdirSync(other);
    symlinkSync(other, archive);
    assert.throws(() => packOldLogs(30, now, logs), /directory/);
    assert.ok(existsSync(join(logs, old)));
    rmSync(archive);
    mkdirSync(archive);
    symlinkSync(join(other, "outside"), join(archive, "2031-10.tar.gz"));
    assert.deepEqual(packOldLogs(30, now, logs), ["2031-10"]);
    assert.ok(!existsSync(join(other, "outside")));
    assert.ok(existsSync(join(archive, "2031-10-2.tar.gz")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("passes folder names to tar as paths, even when they start with selectors", () => {
  const logs = mkdtempSync(join(tmpdir(), "log-paths-"));
  try {
    for (const name of ["-west", "@east"]) mkdirSync(join(logs, name, old), { recursive: true });
    assert.deepEqual(packOldLogs(30, now, logs), ["2031-10"]);
    const listing = spawnSync("tar", ["-tzf", join(logs, "archive", "2031-10.tar.gz")], { encoding: "utf8", timeout: 5000 });
    assert.equal(listing.status, 0);
    for (const name of ["-west", "@east"]) assert.ok(listing.stdout.includes(name + "/" + old));
  } finally {
    rmSync(logs, { recursive: true, force: true });
  }
});
