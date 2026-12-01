import { mkdtempSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileOps, writeJson } from "./files.js";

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
