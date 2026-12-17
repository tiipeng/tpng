import { backupRun, backupWorld } from "@avs/backup";
import { notify } from "../agents/ceo/settings.js";
import { conversationsGoingOn } from "../agents/company/fallback.js";
import { wire } from "../wiring.js";

/** The nightly backup: project data, the repositories and the state, each checked for secrets first. */
wire();
// a problem lands in HQ's updates and goes out like every other notice, also where no Telegram chat is set up
backupWorld.notify = (text) => notify(text, "problem");
// the log packing keeps the last reading of every conversation that can still go on
backupWorld.conversations = conversationsGoingOn;
backupRun.main().then((code) => process.exit(code), (e: Error) => {
  process.stderr.write(`${e.stack ?? e}\n`);
  process.exit(1);
});
