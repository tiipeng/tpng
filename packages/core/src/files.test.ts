import { spawn, spawnSync } from "node:child_process";
import { lutimesSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { alone, fileOps, readJson, writeJson } from "./files.js";

describe("state files without a running service", () => {
  afterEach(() => {
    fileOps.rename = renameSync;
  });

  it("overlapping writes use separate temporary files", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-files-"));
    const target = join(tmp, "quota.json");
    let innerWritten = false;
    fileOps.rename = (source, destination) => {
      if (!innerWritten) {
        innerWritten = true;
        writeJson(target, { percent: 30 });
        expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ percent: 30 });
      }
      renameSync(source, destination);
    };
    writeJson(target, { percent: 31 });
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ percent: 31 });
    expect(readdirSync(tmp)).toEqual(["quota.json"]);
  });

  it("a failed replace preserves the snapshot and removes the temporary file", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-files-"));
    const target = join(tmp, "quota.json");
    writeJson(target, { percent: 30 });
    fileOps.rename = () => {
      throw new Error("write failed");
    };
    expect(() => writeJson(target, { percent: 31 })).toThrow("write failed");
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ percent: 30 });
    expect(readdirSync(tmp)).toEqual(["quota.json"]);
  });
});

describe("a file two processes change", () => {
  const fresh = () => join(mkdtempSync(join(tmpdir(), "avs-files-")), "count.json");
  const count = (path: string) => alone(path, () => writeJson(path, { n: readJson(path, { n: 0 }).n + 1 }));

  it("loses nothing of what either wrote", async () => {
    const path = fresh();
    const script = `import { alone, readJson, writeJson } from ${JSON.stringify(new URL("./files.ts", import.meta.url).href)};
      for (let i = 0; i < 300; i++) alone(process.argv[1], () => writeJson(process.argv[1], { n: readJson(process.argv[1], { n: 0 }).n + 1 }));`;
    const run = () => new Promise((ok) => spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script, path],
      { stdio: "inherit" }).on("exit", ok));
    expect(await Promise.all([run(), run()])).toEqual([0, 0]);
    expect(readJson(path, { n: 0 }).n).toBe(600);
    expect(readdirSync(join(path, ".."))).toEqual(["count.json"]);
  });

  it("the first attempt recovers even when the process cleaning up after a crash also died", () => {
    const path = fresh();
    const gone = String(spawnSync(process.execPath, ["-e", ""]).pid);
    for (const suffix of [".lock", ".lock.left", ".lock.left.left"]) symlinkSync(gone, path + suffix);
    count(path);
    expect(readJson(path, { n: 0 }).n).toBe(1);
    expect(readdirSync(join(path, ".."))).toEqual(["count.json"]);
  });

  it.each([process.pid, process.ppid])("never takes a lock from a worker or a paused live process (pid %i)", (pid) => {
    const path = fresh();
    symlinkSync(String(pid), path + ".lock");
    const old = new Date(Date.now() - 11 * 60_000);
    if (pid !== process.pid) lutimesSync(path + ".lock", old, old);
    expect(() => count(path)).toThrow("in use by another process");
    expect(readJson(path, { n: 0 }).n).toBe(0);
    expect(readlinkSync(path + ".lock")).toBe(String(pid));
  });

  it("an error inside lets the next one in", () => {
    const path = fresh();
    expect(() => alone(path, () => { throw new Error("no"); })).toThrow("no");
    count(path);
    expect(readJson(path, { n: 0 }).n).toBe(1);
  });
});
