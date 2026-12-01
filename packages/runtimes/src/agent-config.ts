import { resolvePath } from "@avs/core";
import type { CeoConfig, Connections } from "@avs/shared";

/**
 * Everything a runtime needs to start one agent's block: the CEO's configuration, or a unit's derived from it
 * (work folder, memory, connections and limits of that unit). Folders are absolute.
 */
export type AgentConfig = CeoConfig & {
  work_folder: string;
  memory: string;
  more_folders: string[];
  memory_only?: boolean;
  no_subagents?: boolean;
  connections: Connections;
  chromeSessionUrl?: string;
  write_dirs?: string[];
  docker_host?: string;
};

export interface RuntimeSettings {
  home?: string | null;
  login?: "subscription" | "api";
}

export function runtimeSettings(c: Pick<CeoConfig, "runtimes">, name: string): RuntimeSettings {
  return c.runtimes?.[name] ?? {};
}

/** The runtime's own config folder for agents, or null for the user's default. */
export function runtimeHome(c: Pick<CeoConfig, "runtimes">, name: string): string | null {
  const home = runtimeSettings(c, name).home;
  return home ? resolvePath(home) : null;
}
