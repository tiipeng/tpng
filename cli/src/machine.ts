import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { folder, KNOWN, credentials, neededFolders, paths, serviceControl, serviceLabel, SERVICES, supervised, wantedServices } from "@avs/core";
import { RUNTIMES, which } from "@avs/runtimes";
import { config } from "@avs/server";
import type { RuntimeName } from "@avs/shared";
import { differences, loaded, plistPath, searchPath } from "./services.js";

/**
 * Is this machine set up for the installation: tools, the AI's sign-in for the team, folders, credentials, services. Reads no secret:
 * for a credential it only asks whether its entry exists.
 */

export const TOOLS = ["node", "git", "codex", "gh", "cloudflared"];
/** Tools a company can start without: GitHub for backups, cloudflared for its own addresses. */
const LATER_TOOLS = new Set(["gh", "cloudflared"]);

/** The runtime the company chose in config/ceo.json (Codex unless it names another). */
function chosenRuntime(): string {
  try {
    const name = (JSON.parse(readFileSync(join(paths.config, "ceo.json"), "utf8")) as { runtime?: string }).runtime;
    return name === "claude" || name === "gemini" ? name : "codex";
  } catch {
    return "codex";
  }
}

export const machine = {
  /** Does the entry avs-<name> exist? The value itself is never read. */
  hasCredential(name: string): boolean {
    return credentials.has(name);
  },
  /** Is the company's own sign-in there (its agent home or key), never the founder's personal one. [ready, why] */
  signedIn(runtime: RuntimeName): [boolean, string] {
    return RUNTIMES[runtime].ready(config());
  },
};

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

/** Means a company adds when it wants them, by what they are for; the keys behind each and where to set them: --all. */
const LATER: [string, string[]][] = [["Telegram, to talk to the CEO from your phone", ["telegram-bot"]],
  ["a mailbox for the company", ["resend", "gmail"]], ["a website", ["cloudflare-pages", "cloudflare-zone"]],
  ["social media posts", ["postiz", "bluesky"]], ["sales the company sees itself", ["stripe-read", "gumroad", "app-store-connect"]]];

/** [missing points, report]. Short by default: what is needed, then what can come later; all shows every key and folder. */
const INSTALL_HINT = process.platform === "darwin" ? "install it (for example with Homebrew)" : "install it (for example with apt)";

export function checkMachine(all = false): [number, string] {
  const lines: string[] = [];
  let missing = 0;
  let later = 0;
  // later: a means the company can start without; it is named with its next step but does not count as missing
  const line = (ok: boolean, text: string, todo = "", optional = false) => {
    if (!ok && !optional) missing++;
    if (!ok && optional) later++;
    lines.push((ok ? "ok      " : optional ? "later   " : "MISSING ") + text + (ok || !todo ? "" : "\n      → " + todo));
  };
  const runtime = chosenRuntime() as RuntimeName;
  const tools = [...TOOLS.filter((t) => t !== "codex"), runtime];
  const found = tools.filter((t) => which(t, searchPath()) !== t);
  if (all) for (const t of tools) line(found.includes(t), `tool ${t}`, INSTALL_HINT, LATER_TOOLS.has(t));
  else {
    line(true, `tools: ${found.join(", ")}`);
    for (const t of tools.filter((x) => !found.includes(x))) line(false, `tool ${t}`, INSTALL_HINT, LATER_TOOLS.has(t));
  }
  if (found.includes(runtime)) {
    line(machine.signedIn(runtime)[0], `${RUNTIMES[runtime].title} signed in for the team`, "tpng setup");
  }
  const folders = neededFolders();
  if (all) for (const name of folders) line(isDir(folder(name)), `folder ${name} (${folder(name)})`, "tpng folders");
  else {
    const absent = folders.filter((name) => !isDir(folder(name)));
    line(!absent.length, absent.length ? `folders ${absent.join(", ")}` : `folders (${folders.length})`, "tpng folders");
  }
  if (all) {
    for (const [name, what] of Object.entries(KNOWN)) {
      line(machine.hasCredential(name), `credential ${what}`, credentials.setupHint(name).split("Set up: ").at(-1), true);
    }
  } else {
    const absent = LATER.filter(([, keys]) => !keys.some((k) => machine.hasCredential(k))).map(([what]) => what);
    if (absent.length) {
      later += absent.length;
      lines.push(`later   ${absent.join("; ")}\n      → tpng check --all shows the key behind each and how to add it`);
    }
  }
  const services = all ? Object.keys(SERVICES) : wantedServices();
  if (supervised()) {
    // off a Mac one process runs the services (tpng serve, a systemd service or the container): ask it, not launchd
    const status = services.map((name) => [name, serviceControl.status(name)] as const);
    if (!status.some(([, s]) => s.loaded)) line(false, "the company is not started yet", "tpng serve (as a systemd service, or the container)");
    else {
      for (const [name, s] of status) {
        // a service on a schedule (backup, watch) runs now and then; only a kept-alive one must run all the time
        const always = "KeepAlive" in SERVICES[name].scheduler;
        line(always ? s.running : s.loaded, `service ${name} ${always ? "running" : "scheduled"} under tpng serve`,
          s.lastExit !== null ? `it last ended with ${s.lastExit}; see logs/` : "");
      }
    }
  } else {
    const unset = services.filter((name) => differences(name).length);
    if (unset.length === services.length && !all) line(false, "the company is not started yet", "tpng services --install");
    else {
      for (const name of services) {
        const label = serviceLabel(name);
        const d = differences(name);
        line(!d.length, `service ${label} set up`, "tpng services --install");
        if (!d.length) lines.push("      " + (loaded(label) ? "running" : `unloaded (launchctl bootstrap gui/$(id -u) ${plistPath(label)})`));
      }
    }
  }
  lines.push("\n" + (missing ? `${missing} ${missing === 1 ? "point" : "points"} missing.` : "Everything needed is set up.")
    + (later ? ` ${later} optional means can come later.` : ""));
  return [missing, lines.join("\n")];
}
