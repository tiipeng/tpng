import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, renameSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { folder, folderKey, OTHER_FOLDER, strftime } from "@avs/core";
import { unitNow } from "../agents/units/settings.js";

/**
 * Files the founder gives the team from HQ, a video from the phone as well as an old quote: written to from-founder/ as
 * they arrive, never held in memory. Every agent reads that folder, none writes there, and the nightly backup leaves it
 * out. HQ itself never serves these files.
 */
export const uploads = { most: 2_000_000_000, keepFree: 5_000_000_000,
  free: (dir: string): number => {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } };

/** The name as the founder's device gave it, safe as a file name. */
const safeName = (name: string): string => name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+/, "").slice(-80) || "file";

/** Stores one file; its path, or "large" or "full" when it does not fit. A cut-off upload leaves nothing behind. */
export async function storeUpload(name: string, size: number, body: ReadableStream): Promise<{ path: string } | "large" | "full"> {
  if (size > uploads.most) return "large";
  const dir = folder("from_founder");
  const home = folderKey();
  mkdirSync(dir, { recursive: true });
  if (uploads.free(dir) - size < uploads.keepFree) return "full";
  const path = join(dir, `${strftime(unitNow(), "%Y%m%d-%H%M%S")}-${randomBytes(2).toString("hex")}-${safeName(name)}`);
  const part = path + ".part";
  let written = 0;
  const limit = new Transform({ transform(chunk: Buffer, _enc, next) {
    written += chunk.length;
    // the announced size is what was checked against the disk
    next(written > size ? new Error("more than announced") : null, chunk);
  } });
  try {
    await pipeline(Readable.fromWeb(body), limit, createWriteStream(part, { flags: "wx" }));
    if (written !== size) throw new Error("less than announced");
    // a copy made meanwhile has the half of it under the same name
    if (folderKey() !== home) throw new Error(OTHER_FOLDER);
    renameSync(part, path);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
  return { path };
}
