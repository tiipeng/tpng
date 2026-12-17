import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { folder, instance, paths, SERVICES, serviceLabel } from "@avs/core";
import { parsePlist, toPlist, type PlistValue } from "./plist.js";

/**
 * The installation's services under launchd: what each launchd file must contain, what differs on this machine, and
 * installing them. Today macOS only.
 */

/** The services of the Python shell, replaced by SERVICES when an installation moves to this code. */
export const OLD_SERVICES = ["worker", "zentrale", "zentrale-tunnel", "projektseiten", "wartung", "sicherung"];

/**
 * Homebrew's Node names itself by its version's folder (…/Cellar/node/22.1.0/bin/node), which the next "brew upgrade"
 * removes, and the company would not start any more; Homebrew's link to the current version stays.
 */
export function lastingNode(path: string, exists = existsSync): string {
  const m = /^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(path);
  const link = m ? join(m[1], "opt", m[2], "bin", "node") : path;
  return exists(link) ? link : path;
}

export const launchd = {
  agents: join(homedir(), "Library", "LaunchAgents"),
  /** Runs launchctl; tests replace it. */
  run(args: string[]): { status: number; stderr: string } {
    const r = spawnSync("launchctl", args, { encoding: "utf8" });
    return { status: r.status ?? 1, stderr: (r.stderr ?? "").trim() };
  },
  /** Node for the services: the one running this command. */
  node: lastingNode(process.execPath),
  /** Waits that long (tests make it instant). */
  pause(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
};

export const searchPath = (): string =>
  [...new Set([dirname(launchd.node), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"])]
    .join(":");

/** The content of a service's launchd file. */
export function service(name: string): Record<string, PlistValue> {
  const d = SERVICES[name];
  const log = join(paths.logs, d.log);
  const program = d.program ?? [launchd.node, join(paths.code, d.script ?? ""), ...(d.args ?? [])];
  return {
    Label: serviceLabel(name), ProgramArguments: program, WorkingDirectory: paths.code, ...(d.scheduler as Record<string, PlistValue>),
    EnvironmentVariables: { PATH: searchPath(), LANG: "en_US.UTF-8", ...(d.env ?? {}), AVS_TELEGRAM_CHAT: String(instance.values.telegram_chat ?? ""),
      AVS_HOME: paths.home },
    StandardOutPath: log, StandardErrorPath: log,
  };
}

export const plistPath = (label: string): string => join(launchd.agents, label + ".plist");

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const show = (v: unknown) => (v === undefined ? "None" : JSON.stringify(v));

/** Empty if the installed service already looks like this; otherwise one line per key. */
export function differences(name: string): string[] {
  const target = service(name);
  let actual: Record<string, PlistValue>;
  try {
    actual = parsePlist(readFileSync(plistPath(serviceLabel(name)), "utf8")) as Record<string, PlistValue>;
  } catch {
    return ["not installed"];
  }
  const env = (actual.EnvironmentVariables ?? {}) as Record<string, PlistValue>;
  return [
    ...[...new Set([...Object.keys(target), ...Object.keys(actual)])].sort()
      .filter((k) => k !== "EnvironmentVariables" && !same(actual[k], target[k]))
      .map((k) => `${k}: is ${show(actual[k])}, should be ${show(target[k])}`),
    ...Object.entries(target.EnvironmentVariables as Record<string, PlistValue>).filter(([k, v]) => !same(env[k], v))
      .map(([k, v]) => `environment ${k}: is ${show(env[k])}, should be ${show(v)}`),
  ];
}

const domain = () => `gui/${process.getuid?.() ?? 0}`;

/** The company folder another installation's launchd file under this label runs, or null. */
export function otherCompany(label: string): string | null {
  try {
    const env = (parsePlist(readFileSync(plistPath(label), "utf8")) as Record<string, PlistValue>).EnvironmentVariables as
      Record<string, PlistValue> | undefined;
    return env?.AVS_HOME && env.AVS_HOME !== paths.home ? String(env.AVS_HOME) : null;
  } catch {
    return null;
  }
}

/**
 * Writes the launchd file and (re)loads the service. A running company block ends cleanly on the way. A file of
 * another installation under the same label stays untouched: two companies on one Mac need their own service_prefix.
 */
export function installService(name: string): string {
  const label = serviceLabel(name);
  const other = otherCompany(label);
  if (other) {
    return `${label}: belongs to the company in ${other}; nothing changed. Give this installation its own service_prefix in `
      + "instance.json.";
  }
  mkdirSync(launchd.agents, { recursive: true });
  mkdirSync(paths.logs, { recursive: true });
  writeFileSync(plistPath(label), toPlist(service(name)));
  launchd.run(["bootout", `${domain()}/${label}`]);
  return bootstrap(label);
}

function bootstrap(label: string): string {
  // bootout returns before the old process has ended; until then launchd refuses the new one (error 5)
  let r = launchd.run(["bootstrap", domain(), plistPath(label)]);
  for (let i = 0; r.status !== 0 && i < 20; i++) {
    launchd.pause(500);
    r = launchd.run(["bootstrap", domain(), plistPath(label)]);
  }
  return r.status === 0 ? `${label} installed` : `${label}: ${r.stderr}`;
}

export const loaded = (label: string): boolean => launchd.run(["list", label]).status === 0;

/** Only jobs started by this setup attempt belong to its rollback. */
export class SetupServices {
  private readonly jobs = new Map<string, { created: boolean; started: boolean }>();

  start(name: string): void {
    const label = serviceLabel(name);
    const file = plistPath(label);
    const existing = existsSync(file);
    const active = loaded(label);
    if ((existing || active) && differences(name).length) throw new Error(`${label} is already in use. Check it with tpng services.`);
    if (active) return;
    mkdirSync(launchd.agents, { recursive: true });
    mkdirSync(paths.logs, { recursive: true });
    if (!existing) writeFileSync(file, toPlist(service(name)), { flag: "wx" });
    const job = { created: !existing, started: false };
    this.jobs.set(name, job);
    const result = bootstrap(label);
    if (result !== `${label} installed`) throw new Error(result);
    job.started = true;
  }

  rollback(): string[] {
    const left: string[] = [];
    let archive: string | undefined;
    for (const [name, job] of [...this.jobs].reverse()) {
      const label = serviceLabel(name);
      try {
        if (differences(name).length) { left.push(label); continue; }
        if (loaded(label) && (!job.started || launchd.run(["bootout", `${domain()}/${label}`]).status !== 0)) {
          left.push(label);
          continue;
        }
        if (job.created) {
          mkdirSync(folder("archive"), { recursive: true });
          archive ??= mkdtempSync(join(folder("archive"), "setup-services-"));
          renameSync(plistPath(label), join(archive, label + ".plist"));
        }
      } catch {
        left.push(label);
      }
    }
    return left;
  }
}

/** The old services that are still loaded or installed on this machine. */
export const oldServices = (): string[] =>
  OLD_SERVICES.filter((n) => existsSync(plistPath(`${instance.servicePrefix}.${n}`)) || loaded(`${instance.servicePrefix}.${n}`));

/** Stops this installation's services and moves their launchd files into the archive folder (nothing is deleted). */
export function removeServices(archive: string): string[] {
  const out: string[] = [];
  for (const name of Object.keys(SERVICES)) {
    const label = serviceLabel(name);
    if (!existsSync(plistPath(label)) && !loaded(label)) continue;
    // a launchd file under this label that runs another company stays where it is
    if (otherCompany(label)) continue;
    launchd.run(["bootout", `${domain()}/${label}`]);
    if (existsSync(plistPath(label))) {
      mkdirSync(archive, { recursive: true });
      renameSync(plistPath(label), join(archive, label + ".plist"));
    }
    out.push(`${label} stopped and removed`);
  }
  return out;
}

/** Stops the old services and moves their launchd files into the archive folder (nothing is deleted). */
export function stopOldServices(archive: string): string[] {
  const out: string[] = [];
  for (const n of oldServices()) {
    const label = `${instance.servicePrefix}.${n}`;
    launchd.run(["bootout", `${domain()}/${label}`]);
    if (existsSync(plistPath(label))) {
      mkdirSync(archive, { recursive: true });
      renameSync(plistPath(label), join(archive, label + ".plist"));
    }
    out.push(`${label} stopped${existsSync(join(archive, label + ".plist")) ? ", launchd file in " + archive : ""}`);
  }
  return out;
}
