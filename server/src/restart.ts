import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isoLocal, log, paths } from "@avs/core";
import { blocksRunning } from "./oversight/maintenance.js";

/**
 * A restart without cutting off a block. Whoever wants a restart (after a build) writes the request; from then on the
 * service starts no new block, and once none runs it ends itself and launchd starts it again with the new code. A
 * restart from outside instead can hit a block that started a moment after the check.
 */

const file = () => join(paths.state, "RESTART");

export function requestRestart(who: string): void {
  writeFileSync(file(), `${who} at ${isoLocal(new Date())}\n`);
}

export const restartRequested = (): boolean => existsSync(file());

/**
 * Checks the request; true when the service should end now. A block that began just before the request needs a moment
 * to show in its state, so the service ends only after two free checks in a row.
 */
export function restartRound(seen: { free: number }): boolean {
  if (!restartRequested()) {
    seen.free = 0;
    return false;
  }
  seen.free = blocksRunning() ? 0 : seen.free + 1;
  if (seen.free < 2) return false;
  rmSync(file(), { force: true });
  log("Restart requested and no block running: the service ends and launchd starts it again");
  return true;
}
