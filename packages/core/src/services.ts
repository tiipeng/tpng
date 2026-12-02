import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { instance } from "./instance.js";
import { resolvePath } from "./paths.js";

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
  /** Shown in the Zentrale. */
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
  hq: { script: "server/dist/bin/hq.js", log: "hq.log", scheduler: keepAlive, title: "Zentrale" },
  /** Every project's page and server under its own address, through the Zentrale's tunnel. */
  "project-pages": { script: "server/dist/bin/project-pages.js", get args(): string[] {
    return [String(instance.port("project_pages"))];
  }, log: "project-pages.log", scheduler: keepAlive, title: "Project pages", wanted: () => Boolean(instance.values.domain) },
  /**
   * The Zentrale's way outside: its own Cloudflare tunnel. Its configuration file is outside the code; instance.json may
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

/** The services this installation needs: the company, its watch, backup and Zentrale, and the rest once it is configured. */
export const wantedServices = (): string[] => Object.entries(SERVICES).filter(([, d]) => !d.wanted || d.wanted()).map(([n]) => n);

/** A program in the usual places of a Mac, or its bare name. */
export function findProgram(name: string): string {
  return ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), "/usr/bin"].map((d) => join(d, name)).find((p) => existsSync(p)) ?? name;
}

export const serviceLabel = (name: string): string => `${instance.servicePrefix}.${name}`;
