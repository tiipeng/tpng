import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { addMinutes, isoLocal, log, parseIso, paths } from "@avs/core";
import { killGroup } from "@avs/runtimes";
import { ceoFiles, ceoSettings, config, state as ceoState, type CeoConfig } from "../ceo/settings.js";
import { nightRest } from "../../scheduler/rules.js";
import { unitDue, unitRunner } from "./block.js";
import { restoreInbox } from "./messages.js";
import { checkPosts, releaseScheduled } from "./posts.js";
import { appStoreRound } from "../company/app-store.js";
import { gumroadRound } from "../company/gumroad.js";
import { weeklyReportRound } from "../company/weekly-report.js";
import { checkSales } from "../company/stripe-sales.js";
import { refreshProductStats } from "../company/products.js";
import { digestIfDue } from "./overview.js";
import { saveUnit, settings, unitNow, unitSettings, unitState } from "./settings.js";
import { keepConfigHistory } from "../company/history.js";
import { projectRound, watchdogRound } from "../company/watchdog.js";
import { cockpitRound } from "../company/cockpit.js";
import { beat } from "../../oversight/liveness.js";
import { curate } from "../company/skills.js";
import { handoffRound } from "../company/handoff.js";
import { commentsRound } from "../company/comments.js";
import { socialNumbersRound } from "../company/social.js";
import { restartRequested } from "../../restart.js";

/** The units' loop in the service: at most a few units at once, new orders and messages first. */

/** Handbook (belongs to the CEO from the start) and founder profile in the CEO's memory. */
export function ceoSeeds(c: CeoConfig): void {
  if (existsSync(unitSettings.founder)) copyFileSync(unitSettings.founder, join(c.memory, "FOUNDER.md"));
  if (existsSync(unitSettings.handbook) && !existsSync(join(c.memory, "HANDBOOK.md"))) copyFileSync(unitSettings.handbook, join(c.memory, "HANDBOOK.md"));
}

/** After a hard abort of the shell: end orphaned blocks; the next one resumes the conversation. */
export function recoverUnits(): void {
  if (!existsSync(ceoFiles.config)) return;
  for (const name of Object.keys(settings()[1])) {
    const st = unitState(name);
    const b = st.block;
    if (!b) continue;
    delete st.block;
    killGroup(b.pid, parseIso(b.start));
    restoreInbox(name, b.messages);
    (st.notes ??= []).push(`Your block ${b.id} was aborted by a restart of the shell.`);
    st.continue = true;
    saveUnit(name, st);
    log(`Unit ${name}, Block ${b.id} aborted (restart)`);
  }
}

async function safeBlock(name: string, kind: string, trigger: string): Promise<void> {
  try {
    await unitRunner.runBlock(name, kind, trigger);
  } catch (e) {
    // an error in one unit must stop neither the CEO nor other units
    log(`Unit ${name}, Block aborted: ${(e as Error).stack ?? e}`);
    const st = unitState(name);
    delete st.block;
    st.retry_after = isoLocal(addMinutes(unitNow(), 10));
    saveUnit(name, st);
  }
}

/** One round: new orders and messages go first, then priority; otherwise a continuing unit takes the place of a new order. */
export function tick(running: Map<string, Promise<void>>): void {
  if (running.size >= unitSettings.atOnce || restartRequested()) return;
  const [, bs] = settings();
  const waiting: [boolean, string, [string, string]][] = [];
  for (const [name, v] of Object.entries(bs)) {
    if (running.has(name)) continue;
    const trigger = unitDue(name, v, unitState(name));
    if (trigger) waiting.push([!["order", "message"].includes(trigger[0]), name, trigger]);
  }
  waiting.sort((a, b) => Number(a[0]) - Number(b[0]));
  for (const [, name, [kind, trigger]] of waiting.slice(0, unitSettings.atOnce - running.size)) {
    const block = safeBlock(name, kind, trigger).finally(() => running.delete(name));
    running.set(name, block);
  }
}

export interface UnitLoopHooks {
  board(): Promise<void>;
  /** The weekly outside view of every product for sale. */
  products?(): Promise<void>;
}

/** The units' own loop in the service, next to the CEO's. */
/** What runs beside the blocks every few minutes: the watchdog and the history of the configuration. */
export const companyRounds = { minutes: 10, last: 0 };

export function companyRound(): void {
  if (Date.now() - companyRounds.last < companyRounds.minutes * 60_000) return;
  companyRounds.last = Date.now();
  keepConfigHistory();
  curate();
  if (!existsSync(join(paths.state, "PAUSE"))) {
    const stalled = watchdogRound();
    if (stalled.length) log(`Watchdog: open orders without progress: ${stalled.join(", ")}`);
    // not at night: the CEO on call would wake for it
    const still = nightRest(config(), unitNow(), ceoState()) ? [] : projectRound();
    if (still.length) log(`Project watch: reported to the CEO: ${still.join(", ")}`);
    cockpitRound();
  }
}

export async function serveUnits(hooks: UnitLoopHooks, stopped: () => boolean = () => false): Promise<void> {
  const running = new Map<string, Promise<void>>();
  while (!stopped()) {
    try {
      tick(running);
      beat();
      companyRound();
      await digestIfDue();
      await releaseScheduled();
      await checkPosts();
      await checkSales();
      await gumroadRound();
      await appStoreRound();
      await socialNumbersRound();
      await commentsRound();
      weeklyReportRound();
      await refreshProductStats();
      handoffRound();
      await hooks.board();
      await hooks.products?.();
    } catch (e) {
      log(`Units: round aborted: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, ceoSettings.poll * 1000));
  }
}
