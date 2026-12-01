import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { addDays, paths, strftime } from "@avs/core";

/** A block's log folder: named by its start, for example 20311102-143005 or 20311102-143005-sales-codex. */
const BLOCK = /^(\d{6})\d{2}-\d{6}/;

/**
 * Block logs of a month that ended more than `days` ago go into logs/archive/<YYYY-MM>.tar.gz and leave the log folder,
 * so it does not grow forever; nothing is lost. Returns the months it packed.
 */
export function packOldLogs(days = 30, nowTime = new Date(), root = paths.logs): string[] {
  if (!existsSync(root)) return [];
  const before = strftime(addDays(nowTime, -days), "%Y%m");
  const months: Record<string, string[]> = {};
  const take = (rel: string, name: string) => {
    const m = BLOCK.exec(name);
    if (m && m[1] < before && statSync(join(root, rel)).isDirectory()) (months[m[1]] ??= []).push(rel);
  };
  for (const name of readdirSync(root)) {
    if (name === "archive" || !statSync(join(root, name)).isDirectory()) continue;
    if (BLOCK.test(name)) take(name, name);
    else for (const block of readdirSync(join(root, name))) take(join(name, block), block);
  }
  const archive = join(root, "archive");
  const packed: string[] = [];
  for (const [month, dirs] of Object.entries(months).sort()) {
    mkdirSync(archive, { recursive: true });
    const label = `${month.slice(0, 4)}-${month.slice(4)}`;
    let file = join(archive, `${label}.tar.gz`);
    for (let i = 2; existsSync(file); i++) file = join(archive, `${label}-${i}.tar.gz`);
    const p = spawnSync("tar", ["-czf", file, "-C", root, ...dirs]);
    if (p.status !== 0 || !existsSync(file)) throw new Error(`Packing the logs of ${label} failed: ${String(p.stderr).slice(-200)}`);
    for (const d of dirs) rmSync(join(root, d), { recursive: true, force: true });
    packed.push(label);
  }
  return packed;
}
