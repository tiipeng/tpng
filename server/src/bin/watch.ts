import { log } from "@avs/core";
import { watchRound } from "../oversight/liveness.js";
import { updateRound } from "../update.js";
import { wire } from "../wiring.js";

/** The sign-of-life watch, started by launchd every quarter of an hour. */
wire();
const done = [...watchRound(), ...updateRound()];
if (done.length) log(`Watch: ${done.join(", ")}`);
process.exit(0);
