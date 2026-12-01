import { parseIso, strftime } from "@avs/core";
import { config, state } from "./settings.js";

/** For the status question over Telegram. */
export function status(): string {
  let c;
  try {
    c = config();
  } catch {
    return "The CEO is not set up.";
  }
  const st = state();
  if (!c.active) return "The CEO is not active.";
  if (st.block) return `The CEO is working right now (since ${st.block.start.slice(11, 16)}).`;
  if (st.stopped) return `The CEO is stopped until you write to it: it tried ${st.stopped}.`;
  const when = st.next_due;
  return `The CEO is waiting. Next wake-up call ${when ? strftime(parseIso(when), "%d.%m. %H:%M") : "soon"}, earlier if you write to it.`;
}
