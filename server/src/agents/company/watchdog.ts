import { addDays, gitLines, isoLocal, parseIso, paths, readJson, writeJson } from "@avs/core";
import { join } from "node:path";
import { deliver } from "../units/messages.js";
import { order } from "../units/orders.js";
import { projectStatuses, stillSettings } from "./products.js";
import { allSales as sales } from "./gumroad.js";
import { label, saveUnit, settings, unitNow, unitState, unitToday } from "../units/settings.js";

/**
 * The watchdog for stopped work: an order that is open but has not moved for a long time. It does not do the work
 * itself; it wakes the CEO with what it sees, and the CEO checks the claims against the evidence and decides (a new
 * order, a message, or the order is really done). Once a day per unit at most.
 */

export const watchdogSettings = { hours: 24 };

/** The units whose open order has not moved; each is reported to the CEO once a day. Returns their names. */
export function watchdogRound(): string[] {
  const [, bs] = settings();
  const reported: string[] = [];
  for (const [name, v] of Object.entries(bs)) {
    const st = unitState(name);
    const job = order(name);
    const waiting = job.new && st.folder_gone;
    if (!v.active || (!st.order_open && !waiting) || st.block || st.braked || st.order_due || st.watchdog === unitToday() || !job.text) continue;
    const last = waiting ? job.since : st.last_end ?? job.since;
    if (!last || (unitNow().getTime() - parseIso(last).getTime()) / 3_600_000 < watchdogSettings.hours) continue;
    const why = st.folder_gone ? `the folder of its project, ${st.folder_gone}, is gone` : st.stopped ? `the shell stopped it (${st.stopped})` : st.retry_after ? "its runtime keeps failing"
      : st.continue === false ? "it said it is waiting" : "nothing started it again";
    deliver("shell", "ceo", `Watchdog: ${label(v)} has an open order since ${String(job.since).slice(0, 16).replace("T", " ")} and no `
      + `block for ${watchdogSettings.hours} hours; ${why}. Order: ${job.text.slice(0, 300)}\nCheck what it claims against the evidence `
      + "(its results, the channel, the files) and decide: a new or clearer order, a message, or the order is done.", true);
    st.watchdog = unitToday();
    saveUnit(name, st);
    reported.push(name);
  }
  return reported;
}

const projectWatchFile = () => join(paths.state, "project_watch.json");

/**
 * The watchdog for projects nobody moves: one being built without a commit for days, or one for sale without an open
 * step in any plan. It wakes the CEO once per such stretch, also when it is only on call, and the CEO decides: continue
 * (an order or a plan step), or leave it paused on purpose. A commit or a plan step ends the stretch. Returns the names.
 */
export function projectRound(): string[] {
  const seen = readJson<Record<string, string>>(projectWatchFile(), {});
  const next: Record<string, string> = {};
  const reported: string[] = [];
  for (const p of projectStatuses(sales(), isoLocal(addDays(unitNow(), -7)))) {
    const stands = p.phase === "building" && p.still_days !== null && p.still_days >= stillSettings.days;
    if (!stands && !p.no_plan) continue;
    const key = stands ? `still since ${gitLines(p.folder, "log", "-1", "--format=%cI")[0]}` : "no plan";
    next[p.folder] = key;
    if (seen[p.folder] === key) continue;
    const what = stands ? `is being built (${p.done} of ${p.stories} stories), but nobody has committed to it for ${p.still_days} days`
      : "is for sale, but no plan has an open step for it";
    deliver("shell", "ceo", `Project watch: ${p.name} ${what}. Folder: ${p.folder}\nDecide: continue it (an order or a plan step `
      + "with who does it), or leave it paused on purpose and say so in your plan. The founder sees it in HQ.", true);
    reported.push(p.name);
  }
  writeJson(projectWatchFile(), next);
  return reported;
}
