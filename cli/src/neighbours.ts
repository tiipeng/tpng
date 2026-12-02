import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_KEYCHAIN_PREFIX, DEFAULT_PORTS } from "@avs/core";
import { parsePlist, type PlistValue } from "./plist.js";
import { launchd } from "./services.js";

/**
 * Other AVS installations on this Mac, so a new company gets what is still free: its own service names, keychain
 * entries and ports. Found through their launchd files (<prefix>.service.plist with AVS_HOME); each one's instance.json
 * names its keychain prefix and ports.
 */

/** Project servers of one installation take ports from its first one upwards; this many are kept free for each. */
export const SERVER_PORTS = 100;

export interface Neighbour {
  home: string;
  prefix: string;
  keychain: string;
  ports: { hq: number; hq_tailnet: number; project_pages: number; project_servers_from: number };
}

/** What a new installation is given; ports and keychain only where the defaults are taken. */
export interface Placement {
  service_prefix: string;
  keychain_prefix?: string;
  ports?: Neighbour["ports"];
}

/** What start asks this Mac; tests replace it. */
export const machine = {
  /** Is something listening on this port on this Mac? */
  portBusy(port: number): boolean {
    return spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).status === 0;
  },
  /** Does the keychain have an installation's entries under this prefix? Checks only that they exist, never a value. */
  keychainUsed(prefix: string): boolean {
    return ["hq", "telegram-bot", "resend"].some((n) => spawnSync("security", ["find-generic-password", "-a", "avs", "-s", prefix + n]).status === 0);
  },
};

export function neighbours(agents = launchd.agents): Neighbour[] {
  if (!existsSync(agents)) return [];
  const out: Neighbour[] = [];
  for (const file of readdirSync(agents).filter((f) => f.endsWith(".service.plist"))) {
    const prefix = file.slice(0, -".service.plist".length);
    let home: string | null;
    try {
      const env = (parsePlist(readFileSync(join(agents, file), "utf8")) as Record<string, PlistValue>).EnvironmentVariables as Record<string, PlistValue> | undefined;
      home = env?.AVS_HOME ? String(env.AVS_HOME) : null;
    } catch {
      continue; // not one of ours
    }
    if (!home) continue;
    let values: { keychain_prefix?: string; ports?: Partial<Neighbour["ports"]> } = {};
    try {
      values = JSON.parse(readFileSync(join(home, "config", "instance.json"), "utf8"));
    } catch {
      // unreadable: count it with the defaults, which it then uses
    }
    out.push({ home, prefix, keychain: values.keychain_prefix || DEFAULT_KEYCHAIN_PREFIX, ports: { ...DEFAULT_PORTS, ...(values.ports ?? {}) } });
  }
  return out;
}

/** The first of base, base2, base3 … that taken does not contain. */
function firstFree(base: string, taken: (candidate: string) => boolean, join2: (base: string, n: number) => string): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(join2(base, n))) return join2(base, n);
}

/**
 * Service names, keychain prefix and ports for a new company called name (its slug). The defaults stay as long as no
 * other installation uses them; otherwise the first free ones: hq, pages and tailnet in a block of ten from 8800, the
 * project servers in a block of a hundred from 9100.
 */
export function placement(name: string, others: Neighbour[], world = machine): Placement {
  const compact = /^[a-z]/.test(name.replace(/-/g, "")) ? name.replace(/-/g, "") : "c" + name.replace(/-/g, "");
  const service_prefix = firstFree(`${compact}.tpng`, (p) => others.some((o) => o.prefix === p), (b, n) => b.replace(/\.tpng$/, `${n}.tpng`));
  const out: Placement = { service_prefix };
  const keychainTaken = (k: string) => others.some((o) => o.keychain === k) || world.keychainUsed(k);
  if (keychainTaken(DEFAULT_KEYCHAIN_PREFIX)) out.keychain_prefix = firstFree(`${compact}-`, keychainTaken, (b, n) => b.replace(/-$/, `${n}-`));

  const single = new Set(others.flatMap((o) => [o.ports.hq, o.ports.hq_tailnet, o.ports.project_pages]));
  const ranges = others.map((o) => [o.ports.project_servers_from, o.ports.project_servers_from + SERVER_PORTS] as const);
  const inRange = (p: number) => ranges.some(([a, b]) => p >= a && p < b);
  const free = (p: number) => !single.has(p) && !inRange(p) && !world.portBusy(p);
  const d = DEFAULT_PORTS;
  const defaultsFree = [d.hq, d.project_pages].every(free) && !inRange(d.project_servers_from) && !single.has(d.project_servers_from);
  if (defaultsFree) return out;
  let base = 8800;
  while (![base, base + 1, base + 2].every(free) || ranges.some(([a, b]) => base < b && base + 10 > a)) base += 10;
  let from = 9100;
  while (ranges.some(([a, b]) => from < b && from + SERVER_PORTS > a) || [...single].some((p) => p >= from && p < from + SERVER_PORTS)
    || (base >= from && base < from + SERVER_PORTS) || world.portBusy(from)) from += SERVER_PORTS;
  out.ports = { hq: base, project_pages: base + 1, hq_tailnet: base + 2, project_servers_from: from };
  return out;
}
