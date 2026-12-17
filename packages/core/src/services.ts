import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readJson } from "./files.js";
import { instance } from "./instance.js";
import { paths, resolvePath } from "./paths.js";

/** How launchd starts a service: keep it alive, or on an interval or a time of day. */
export interface Scheduler {
  RunAtLoad?: boolean;
  KeepAlive?: boolean;
  ThrottleInterval?: number;
  StartInterval?: number;
  StartCalendarInterval?: { Hour: number; Minute: number };
}

export interface ServiceDefinition {
  /** The script relative to the code folder, run with Node; or a program of its own. */
  script?: string;
  args?: string[];
  program?: string[];
  log: string;
  scheduler: Scheduler;
  env?: Record<string, string>;
  /** Whether this installation needs the service; without it, always. The others are installed only by name. */
  wanted?: () => boolean;
  /** Shown in HQ. */
  title: string;
}

const keepAlive: Scheduler = { RunAtLoad: true, KeepAlive: true, ThrottleInterval: 30 };

/** The services of an installation: what runs, how often, where it logs. */
export const SERVICES: Record<string, ServiceDefinition> = {
  service: { script: "server/dist/bin/service.js", log: "service.log", scheduler: keepAlive, env: { AVS_CEO: "1", AVS_MAIL: "1" },
    title: "Company" },
  /** Codex repairs the shell's own code: only for whoever develops it (maintenance: true in instance.json), never a user's copy. */
  maintenance: { script: "server/dist/bin/maintenance.js", log: "maintenance.log", scheduler: { StartInterval: 900 }, title: "Maintenance",
    wanted: () => (instance.values as { maintenance?: boolean }).maintenance === true },
  backup: { script: "server/dist/bin/backup.js", log: "backup.log", scheduler: { StartCalendarInterval: { Hour: 5, Minute: 30 } },
    title: "Backup" },
  /** The sign-of-life watch, without AI: restarts a hanging service, reports failing blocks and a quiet company. */
  watch: { script: "server/dist/bin/watch.js", log: "watch.log", scheduler: { StartInterval: 900 }, title: "Watch" },
  /** The founder's window, only on 127.0.0.1. */
  hq: { script: "server/dist/bin/hq.js", log: "hq.log", scheduler: keepAlive, title: "HQ" },
  /** Every project's page and server under its own address, through HQ's tunnel. */
  "project-pages": { script: "server/dist/bin/project-pages.js", get args(): string[] {
    return [String(instance.port("project_pages"))];
  }, log: "project-pages.log", scheduler: keepAlive, title: "Project pages", wanted: () => Boolean(instance.values.domain) },
  /**
   * HQ's way outside: its own Cloudflare tunnel. Its configuration file is outside the code; instance.json may
   * name it (hq_tunnel.config).
   */
  "hq-tunnel": {
    get program(): string[] {
      const config = (instance.values as { hq_tunnel?: { config?: string } }).hq_tunnel?.config ?? join("~", ".cloudflared", "avs-hq.yml");
      return [findProgram("cloudflared"), "tunnel", "--no-autoupdate", "--config", resolvePath(config), "run"];
    },
    log: "hq-tunnel.log", scheduler: keepAlive, title: "Outside access",
    wanted: () => Boolean(instance.values.hq_url || (instance.values as { hq_tunnel?: { config?: string } }).hq_tunnel?.config),
  },
};

/** The services this installation needs: the company, its watch, backup and HQ, and the rest once it is configured. */
export const wantedServices = (): string[] => Object.entries(SERVICES).filter(([, d]) => !d.wanted || d.wanted()).map(([n]) => n);

/** A program in the usual places of a Mac, or its bare name. */
export function findProgram(name: string): string {
  return ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), "/usr/bin"].map((d) => join(d, name)).find((p) => existsSync(p)) ?? name;
}

export const serviceLabel = (name: string): string => `${instance.servicePrefix}.${name}`;

/**
 * Who runs the services: launchd on a Mac, or one supervisor process (tpng serve) on a server or in a container. The
 * supervisor marks its children with TPNG_SUPERVISOR=1, so a Mac can run it too.
 */
export const supervised = (): boolean => process.env.TPNG_SUPERVISOR === "1" || process.platform !== "darwin";

/** The supervisor's account of its services: its own pid and, per service, the running child and how the last run ended. */
export interface SupervisorState {
  pid: number;
  started: string;
  services: Record<string, { pid?: number; started?: string; exit?: number | null; ended?: string }>;
}

export const supervisorFile = (): string => join(paths.state, "supervisor.json");

const alive = (pid?: number): boolean => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The command line of a running process, or "" when there is none with that number. */
export const processCommand = (pid: number): string => spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() ?? "";

export interface ServiceStatus {
  /** Set up: loaded in launchd, or run by a living supervisor. */
  loaded: boolean;
  running: boolean;
  /** Start of the current process when the foreground supervisor knows it. */
  started?: string;
  /** How the last run ended, if known. */
  lastExit: number | null;
}

/** Asks about and restarts a service, wherever it runs; read-only except restart. Tests replace it. */
export const serviceControl = {
  status(name: string): ServiceStatus {
    if (supervised()) {
      const s = readJson<SupervisorState | null>(supervisorFile(), null);
      const own = s && alive(s.pid) ? s.services[name] : undefined;
      if (!own) return { loaded: false, running: false, lastExit: null };
      return { loaded: true, running: alive(own.pid), lastExit: own.exit ?? null,
        ...(own.pid && own.started ? { started: own.started } : {}) };
    }
    const r = spawnSync("launchctl", ["list", serviceLabel(name)], { encoding: "utf8" });
    if (r.status !== 0) return { loaded: false, running: false, lastExit: null };
    const exit = /"LastExitStatus" = (-?\d+)/.exec(r.stdout);
    return { loaded: true, running: /"PID" = \d+/.test(r.stdout), lastExit: exit ? Number(exit[1]) : null };
  },

  /** Ends a running service so that it starts again (the supervisor and launchd keep it alive). */
  restart(name: string): boolean {
    if (process.env.AVS_DEMO) return true; // the demo has no services; their number there is the demo itself
    if (supervised()) {
      const pid = readJson<SupervisorState | null>(supervisorFile(), null)?.services[name]?.pid;
      if (!alive(pid)) return false;
      process.kill(pid as number, "SIGTERM");
      return true;
    }
    return spawnSync("launchctl", ["kickstart", "-k", `gui/${process.getuid?.() ?? 0}/${serviceLabel(name)}`], { timeout: 20_000 }).status === 0;
  },
};
