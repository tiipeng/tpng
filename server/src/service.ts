import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createFolders, folder, log, masterKeyFile, paths, processCommand, secretsFolder } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { pollForever, telegram } from "@avs/telegram";
import { recoverCeo, serveCeo, serveMail } from "./agents/ceo/block.js";
import { ceoSettings, config, tools } from "./agents/ceo/settings.js";
import { ensureBrowserScript, ensureBrowserTools } from "@avs/tools";
import { recoverUnits, serveUnits } from "./agents/units/service.js";
import { maybeRunBoard } from "./oversight/board.js";
import { maybeLookAtProducts } from "./oversight/product-view.js";
import { noteVersion } from "./update.js";
import { wire } from "./wiring.js";
import { beat } from "./oversight/liveness.js";
import { restartRound } from "./restart.js";
import { settleCutOff } from "./agents/company/freedom.js";

/**
 * The permanent service: starts the Telegram bot, the CEO and the units and keeps them running.
 * Pause: create the file state/PAUSE; deleting it resumes. Restart: `tpng restart` (state/RESTART) once no block runs.
 */

/** One service per installation: the lock file names the running one. After a reboot its number may belong to another program. */
export function lock(): boolean {
  const path = join(paths.state, "service.lock");
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, "utf8").trim());
    if (pid && pid !== process.pid && /\bbin\/service\.js\b/.test(processCommand(pid))) return false;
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
  noteVersion();
  const seen = { free: 0 };
  setInterval(() => {
    if (restartRound(seen)) process.exit(0); // launchd keeps the service alive and starts the new code
  }, 5000);
  setInterval(settleCutOff, 60_000);
  for (const p of createFolders()) log(`Folder created: ${p}`); // an update may bring a new one
  wire();
  // the helpers the agents' instructions name, with Playwright and Chromium; HQ shows whether that Chromium runs
  ensureBrowserTools(tools(), log, (r) => {
    writeFileSync(join(paths.state, "browser.json"), JSON.stringify(r) + "\n");
    // the browser with the sign-ins sees of this installation only what an agent may upload
    ensureBrowserScript(tools(), { profile: folder("signed_in_browser"),
      hidden: [...new Set([homedir(), paths.root, dirname(masterKeyFile()), secretsFolder()])].filter((p) => existsSync(p)),
      readable: [config().memory, companyProjects.root(), ...["units", "knowledge", "data", "lab"].map(folder)] });
  });
  if (telegram.chat) void pollForever(log);
  recoverCeo();
  recoverUnits();
  if (ceoSettings.enabled) {
    // the CEO answers the founder while the units work; the units' loop writes the sign of life
    void serveCeo(() => stopping);
    if (ceoSettings.mailEnabled) void serveMail(() => stopping);
    void serveUnits({ board: maybeRunBoard, products: maybeLookAtProducts }, () => stopping);
  } else {
    beat();
    setInterval(beat, 60_000);
  }
  await new Promise<never>(() => undefined);
  return 0;
}
