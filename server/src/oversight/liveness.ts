import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, parseIso, paths, readJson, serviceControl, writeJson } from "@avs/core";
import { notify } from "../agents/ceo/settings.js";
import { deliver } from "../agents/units/messages.js";
import { quota } from "../agents/units/quota.js";
import { activeNames, unitNow, unitSettings, unitToday } from "../agents/units/settings.js";

/**
 * The sign-of-life watch: a small service of its own, without AI, that looks every quarter of an hour whether the
 * company is alive. It restarts a company service that hangs, tells the founder when every block fails (for example
 * when the runtime is logged out), and wakes the CEO once when the whole company has been quiet for a day; the CEO
 * then decides whether to rest or what comes next. It works even when the runtime does not.
 */

export const livenessSettings = {
  /** The company service writes a sign of life every round; older than this, it counts as hanging. */
  staleMinutes: 30,
  /** A restart at most this often. */
  restartMinutes: 60,
  /** This many failed blocks in a row without one answer: the founder hears of it. */
  failedBlocks: 3,
  failedHours: 6,
  /** No block anywhere for this long while units are on: the CEO is woken. */
  quietHours: 24,
};

/** What the watch does to the machine; tests replace it. */
export const livenessWorld = {
  /** Leave a deliberately stopped service alone. Give a new process time for its first heartbeat. */
  loaded: (): boolean => {
    const service = serviceControl.status("service");
    return service.loaded && minutesSince(service.started) > livenessSettings.staleMinutes;
  },
  restart: (): boolean => serviceControl.restart("service"),
};

const heartbeatFile = () => join(paths.state, "heartbeat.json");
const memoryFile = () => join(paths.state, "liveness.json");

interface Memory {
  restarted?: string;
  failed_told?: string;
  quiet_day?: string;
}

/** Written by the company service in every round of its loop. */
export function beat(): void {
  writeJson(heartbeatFile(), { time: isoLocal(unitNow()), pid: process.pid });
}

export const lastBeat = (): string | null => readJson<{ time?: string }>(heartbeatFile(), {}).time ?? null;

const minutesSince = (iso: string | null | undefined) => (iso ? (unitNow().getTime() - parseIso(iso).getTime()) / 60_000 : Infinity);

interface Outcome {
  time: string;
  reply: boolean;
  dir: string;
}

/** The blocks of the last hours of the CEO and every unit, newest first. */
export function recentBlocks(hours: number): Outcome[] {
  const out: Outcome[] = [];
  if (!existsSync(paths.logs)) return out;
  for (const who of readdirSync(paths.logs)) {
    const dir = join(paths.logs, who);
    if (!statSync(dir).isDirectory()) continue;
    for (const block of readdirSync(dir)) {
      const file = join(dir, block, "outcome.json");
      if (!existsSync(file)) continue;
      const time = statSync(file).mtime;
      if ((unitNow().getTime() - time.getTime()) / 3_600_000 > hours) continue;
      out.push({ time: isoLocal(time), reply: Boolean(readJson<{ reply?: boolean }>(file, {}).reply), dir: join(dir, block) });
    }
  }
  return out.sort((a, b) => parseIso(b.time).getTime() - parseIso(a.time).getTime());
}

/** The time a block last started anywhere in the company (its folder), or null. */
function lastBlockStart(): string | null {
  let newest = 0;
  if (!existsSync(paths.logs)) return null;
  for (const who of readdirSync(paths.logs)) {
    const dir = join(paths.logs, who);
    if (!statSync(dir).isDirectory() || who === "probes" || who === "maintenance" || who === "board") continue;
    for (const block of readdirSync(dir)) {
      const p = join(dir, block);
      const st = statSync(p);
      // a block's folder is made at its start; the earlier of creation and last change is that start on every system
      // (Linux keeps the real creation time, macOS moves it back with the change time)
      if (st.isDirectory()) newest = Math.max(newest, Math.min(st.birthtimeMs || st.mtimeMs, st.mtimeMs));
    }
  }
  return newest ? isoLocal(new Date(newest)) : null;
}

/** One round of the watch. Returns what it did, for its log. */
export function watchRound(): string[] {
  const done: string[] = [];
  const mem = readJson<Memory>(memoryFile(), {});
  const paused = existsSync(join(paths.state, "PAUSE"));

  // 1. the company service hangs: restart it, at most once an hour
  const beatAge = minutesSince(lastBeat());
  if (beatAge > livenessSettings.staleMinutes && minutesSince(mem.restarted) > livenessSettings.restartMinutes && livenessWorld.loaded()) {
    const ok = livenessWorld.restart();
    mem.restarted = isoLocal(unitNow());
    const since = Number.isFinite(beatAge) ? `for ${Math.round(beatAge)} minutes` : "at all";
    // A successful signal does not prove that a replacement has started.
    const action = ok ? "I requested a restart." : "I could not request a restart.";
    notify(`The company service has shown no sign of life ${since}. ${action}`, "problem");
    done.push(`restart (${ok ? "requested" : "failed"})`);
  }

  // 2. every recent block failed: the runtime is probably logged out or unreachable
  const blocks = recentBlocks(livenessSettings.failedHours);
  const lastN = blocks.slice(0, livenessSettings.failedBlocks);
  if (lastN.length === livenessSettings.failedBlocks && lastN.every((b) => !b.reply) && minutesSince(mem.failed_told) > livenessSettings.failedHours * 60) {
    notify(`The last ${lastN.length} blocks in the company ended without an answer (newest in ${lastN[0].dir}). The runtime may be logged `
      + "out or unreachable; `tpng check` shows it.", "problem");
    mem.failed_told = isoLocal(unitNow());
    done.push("blocks failing");
  }

  // 3. the whole company is quiet: the CEO decides, once a day, whether to rest or what comes next
  if (!paused && activeNames().length && quota().percent < unitSettings.ceoStop && mem.quiet_day !== unitToday()
    && minutesSince(lastBlockStart()) > livenessSettings.quietHours * 60) {
    deliver("shell", "ceo", `The whole company has been quiet for ${livenessSettings.quietHours} hours: no block anywhere. Decide `
      + "consciously: let it rest (say why and until when), or start the next step (an order, a weekly goal, a message).", true);
    mem.quiet_day = unitToday();
    done.push("quiet company");
  }
  writeJson(memoryFile(), mem);
  return done;
}
