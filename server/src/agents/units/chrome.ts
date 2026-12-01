import { existsSync } from "node:fs";
import { join } from "node:path";
import { paths } from "@avs/core";
import { rules, type AgentConfig } from "@avs/runtimes";
import { CHROME_BLOCK_TOKEN, chromeProgramArgs } from "@avs/runtimes/chrome-session";
import { ChromeTasks } from "@avs/runtimes/chrome-task";
import type { UnitOrder, UnitState } from "@avs/shared";
import { browserProfile } from "./accesses.js";
import { order } from "./orders.js";
import { isActive, settings, unitState } from "./settings.js";

const sessions = new ChromeTasks();
const orderKey = (job: Partial<UnitOrder>) => job.since ? JSON.stringify([job.since, job.text, job.source, job.project]) : null;

export async function openUnitChrome(name: string, a: AgentConfig, state: UnitState, job: Partial<UnitOrder>, env: Record<string, string>) {
  if ((a.runtime || "codex") !== "codex" || !a.write_dirs?.includes(rules.signedIn) || !existsSync(rules.signedIn)) return;
  const args = chromeProgramArgs(a);
  if (!args.length) return;
  const key = state.order_open && a.connections.chrome_reuse_for_order ? orderKey(job) : null;
  const block = await sessions.begin(name, key, args, () => {
    if (existsSync(join(paths.state, "PAUSE"))) return false;
    const v = settings()[1][name];
    if (!v || !isActive(v) || v.memory !== a.memory || !browserProfile(v).includes(rules.signedIn)
      || JSON.stringify(v.connections?.chrome_origins) !== JSON.stringify(a.connections.chrome_origins)) return false;
    const current = order(name);
    const live = unitState(name);
    return !current.new && !live.stopped && (!key || (v.connections?.chrome_reuse_for_order === true && live.order_open === true && orderKey(current) === key));
  }, job.new === true);
  a.chromeSessionUrl = block.url;
  env[CHROME_BLOCK_TOKEN] = block.token;
  return block;
}
