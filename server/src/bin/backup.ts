import { backupRun } from "@avs/backup";
import { wire } from "../wiring.js";

/** The nightly backup: project data, the repositories and the state, each checked for secrets first. */
wire();
backupRun.main().then((code) => process.exit(code), (e: Error) => {
  process.stderr.write(`${e.stack ?? e}\n`);
  process.exit(1);
});
