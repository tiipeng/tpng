import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { instance, log, paths, readJson, resolvePath, writeJson } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { deliver } from "../units/messages.js";

/**
 * The health of the company's project folders, read once a day by Cockpit, a separate tool that only reads: work that
 * exists only on this machine, changes nobody committed, keys that ended up in git, merge conflicts, agent branches
 * nobody merged. A new serious finding goes to the CEO once; HQ shows every project's findings. Cockpit lies at
 * `cockpit` in config/instance.json (its bin/cockpit.mjs), else in tools/cockpit of the installation; without it
 * nothing runs.
 */

export interface Finding { rule: string; severity: "high" | "medium" | "low"; title: string; detail?: string }
interface Report { generatedAt?: string; projects?: { path: string; name: string; attention?: string | null; findings?: Finding[] }[] }
export interface Health { attention: string | null; high: number; medium: number; low: number; findings: string[] }

const reportFile = () => join(paths.state, "cockpit.json");
const seenFile = () => join(paths.state, "cockpit_seen.json");
export const cockpitSettings = { hours: 24 };

export function cockpitBin(): string | null {
  const named = (instance.values as { cockpit?: string }).cockpit;
  const bin = named ? resolvePath(named) : join(paths.root, "tools", "cockpit", "bin", "cockpit.mjs");
  return existsSync(bin) ? bin : null;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Runs Cockpit over the project folders when its last report is a day old; tells the CEO about new serious findings. */
export function cockpitRound(now = new Date()): void {
  const bin = cockpitBin();
  const root = companyProjects.root();
  if (!bin || !existsSync(root)) return;
  const last = readJson<Report>(reportFile(), {}).generatedAt;
  if (last && now.getTime() - Date.parse(last) < cockpitSettings.hours * 3_600_000) return;
  const run = spawnSync(process.execPath, [bin, root, "--json", reportFile(), "--out", join(paths.state, "cockpit.html"), "--lang", "en", "-q"],
    { encoding: "utf8", timeout: 120_000 });
  if (run.status !== 0 && run.status !== 1) {
    log(`Cockpit failed (exit ${run.status}): ${(run.stderr || run.error?.message || "").slice(0, 300)}`);
    return;
  }
  tellNewFindings();
}

/** A serious finding the CEO has not been told about yet goes to it once, with the project it belongs to. */
function tellNewFindings(): void {
  const seen = new Set(readJson<string[]>(seenFile(), []));
  const now: string[] = [];
  const fresh: string[] = [];
  for (const p of readJson<Report>(reportFile(), {}).projects ?? []) {
    for (const f of p.findings ?? []) {
      if (f.severity !== "high") continue;
      const key = `${p.path}|${f.rule}|${f.title}`;
      now.push(key);
      if (!seen.has(key)) fresh.push(`- ${p.name}: ${f.title}${f.detail ? ` (${f.detail.slice(0, 200)})` : ""}`);
    }
  }
  writeJson(seenFile(), now); // a finding that went away and comes back is new again
  if (fresh.length) {
    deliver("shell", "ceo", ["The daily health check of the project folders found something serious:", ...fresh,
      "Have it fixed by whoever works on that project, or decide that it stays."].join("\n"));
  }
}

/** Looks up a project folder's findings in the last report; null when Cockpit has not seen the folder. */
export function cockpitHealth(): (folder: string) => Health | null {
  const out: Record<string, Health> = {};
  for (const p of readJson<Report>(reportFile(), {}).projects ?? []) {
    const fs = p.findings ?? [];
    const count = (s: string) => fs.filter((f) => f.severity === s).length;
    out[real(p.path)] = { attention: p.attention ?? null, high: count("high"), medium: count("medium"), low: count("low"),
      findings: fs.filter((f) => f.severity !== "low").map((f) => f.title).slice(0, 5) };
  }
  return (folder) => out[real(folder)] ?? null;
}
