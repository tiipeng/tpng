import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { packOldLogs } from "./logs.js";

const now = new Date("2031-12-31T12:00:00Z");
const block = (root: string, name: string, input: unknown) => {
  const dir = join(root, "sales", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), JSON.stringify({ type: "thread.started", thread_id: "A" }) + "\n");
  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ usage: { input_tokens: input } }));
  return dir;
};

it("keeps the reading HQ counts, even with later outcomes that only look numeric", () => {
  const logs = mkdtempSync(join(tmpdir(), "readings-"));
  try {
    const good = block(logs, "20311020-090000", 14000);
    for (const [i, input] of ["14100", [14200], true, 0].entries()) block(logs, `2031110${i + 1}-090000`, input);
    block(logs, "20311228-090000", 14400);
    assert.deepEqual(packOldLogs(30, now, logs), ["2031-11"]);
    assert.ok(existsSync(good));
  } finally {
    rmSync(logs, { recursive: true, force: true });
  }
});

it("keeps the original logs if a reading cannot be checked", () => {
  const logs = mkdtempSync(join(tmpdir(), "unreadable-"));
  try {
    block(logs, "20311001-090000", 5000);
    assert.deepEqual(packOldLogs(30, now, logs), ["2031-10"]);
    const archive = join(logs, "archive", "2031-10.tar.gz");
    const packed = readFileSync(archive);
    const good = block(logs, "20311020-090000", 14000);
    const later = block(logs, "20311103-090000", 14100);
    const current = block(logs, "20311228-090000", 14400);
    const events = join(current, "events.jsonl");
    rmSync(events);
    mkdirSync(events);
    assert.throws(() => packOldLogs(30, now, logs), /inspect/);
    assert.ok(existsSync(good));
    assert.ok(existsSync(later));
    assert.deepEqual(readdirSync(join(logs, "archive")), ["2031-10.tar.gz"]);
    assert.deepEqual(readFileSync(archive), packed);
  } finally {
    rmSync(logs, { recursive: true, force: true });
  }
});
