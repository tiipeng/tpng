import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addField } from "../../hq/edits.js";
import { ceoFiles, config, inform } from "../ceo/settings.js";
import { label, resolveUnit, settings, unitSettings, type Unit } from "./settings.js";

/**
 * A company starts with its CEO alone; the roles of a team lie prepared in config/units and work only once the CEO
 * brings them in. The CEO decides that itself, within the means the founder set (each role works in its own blocks
 * and uses the AI plan like the CEO), and switches a role off again when the work no longer needs it. The founder
 * reads both in HQ's updates.
 */

/** The prepared roles nobody does yet; not one that carries the CEO's own name (an employee for one job). */
function openRoles(): [string, Unit][] {
  const own = (config().person ?? "").toLowerCase();
  return Object.entries(settings()[1]).filter(([, v]) => !v.active && !(own && String(v.person ?? "").toLowerCase() === own));
}

/** What a role does: the first line of its role file after the title. */
function roleLine(name: string): string {
  const f = join(unitSettings.roles, name + ".md");
  if (!existsSync(f)) return "";
  return readFileSync(f, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
}

/** The roles the CEO can bring in, for its block; nothing when every role works. */
export function hiringText(): string[] {
  const open = openRoles();
  if (!open.length) return [];
  return ["", "## Roles you can bring in",
    "Prepared roles nobody does yet. When the work needs more than you can do well alone, bring one in with the field hires "
    + "(role, why); it then works in its own blocks, uses the AI plan like you, and gets its work from you (an order or a weekly "
    + "goal). releases (role, why) switches a role off again; its memory stays.",
    ...open.map(([n, v]) => `- ${n}: ${label(v)}${roleLine(n) ? ` - ${roleLine(n)}` : ""}`)];
}

/** Brings a prepared role in (on) or switches it off: the answer for the CEO, and whether it happened. The founder reads it in HQ. */
export function staff(role: string, why: string, on: boolean): [string, boolean] {
  const [, bs] = settings();
  const name = resolveUnit(role, bs);
  if (!name) return [`There is no role "${role}"; the roles are in the section "Roles you can bring in".`, false];
  const v = bs[name];
  if (Boolean(v.active) === on) return [`${label(v)} ${on ? "already works" : "is already off"}.`, false];
  if (on && !openRoles().some(([n]) => n === name)) return [`${label(v)} cannot be brought in.`, false];
  addField(ceoFiles.config, ["units", name, "active"], on);
  const reason = why.trim() ? ` Why: ${why.trim()}` : "";
  inform(on ? `The CEO brought in ${label(v)}.${reason}` : `The CEO switched off ${label(v)}.${reason}`);
  return [on ? `${label(v)} works from now on. Give an order or a weekly goal.` : `${label(v)} is switched off; its memory stays.`, true];
}
