import { serve } from "../service.js";

serve().then((code) => process.exit(code), (e: Error) => {
  process.stderr.write(`${e.stack ?? e}\n`);
  process.exit(1);
});
