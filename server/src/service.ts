import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { log, paths } from "@avs/core";
import { pollForever, telegram } from "@avs/telegram";
import { recoverCeo, serveCeo } from "./agents/ceo/block.js";
import { ceoSettings } from "./agents/ceo/settings.js";
import { recoverUnits, serveUnits } from "./agents/units/service.js";
import { maybeRunBoard } from "./oversight/board.js";
import { maybeLookAtProducts } from "./oversight/product-view.js";
import { wire } from "./wiring.js";
import { beat } from "./oversight/liveness.js";
import { restartRound } from "./restart.js";

/**
 * The permanent service: starts the Telegram bot, the CEO and the units and keeps them running.
 * Pause: create the file state/PAUSE; deleting it resumes. Restart: `tpng restart` (state/RESTART) once no block runs.
 */

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** One service per installation: the lock file names the running one. */
function lock(): boolean {
  const path = join(paths.state, "service.lock");
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, "utf8").trim());
    if (pid && pid !== process.pid && alive(pid)) return false;
  }
  const fd = openSync(path, "w");
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  return true;
}

export async function serve(): Promise<number> {
  mkdirSync(paths.state, { recursive: true });
  mkdirSync(paths.logs, { recursive: true });
  if (!lock()) {
    log("The service is already running, exiting.");
    return 1;
  }
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      log(`Signal ${signal}: stopping`);
      stopping = true;
      process.exit(0);
    });
  }
  log(`Service started (pid ${process.pid})`);
  const seen = { free: 0 };
  setInterval(() => {
    if (restartRound(seen)) process.exit(0); // launchd keeps the service alive and starts the new code
  }, 5000);
  wire();
  if (telegram.chat) void pollForever(log);
  recoverCeo();
  recoverUnits();
  if (ceoSettings.enabled) {
    // the CEO answers the founder while the units work; the units' loop writes the sign of life
    void serveCeo(() => stopping);
    void serveUnits({ board: maybeRunBoard, products: maybeLookAtProducts }, () => stopping);
  } else {
    beat();
    setInterval(beat, 60_000);
  }
  await new Promise<never>(() => undefined);
  return 0;
}
