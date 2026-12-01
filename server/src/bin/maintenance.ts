import { wire } from "../wiring.js";
import { maintenanceMain } from "../oversight/maintenance.js";

wire();
maintenanceMain().then(() => process.exit(0), (e: Error) => {
  process.stderr.write(`${e.stack ?? e}\n`);
  process.exit(1);
});
