#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createFolders, credentials, folder, instance, KNOWN, paths, SERVICES, serviceLabel, wantedServices } from "@avs/core";
import { checkMachine } from "./machine.js";
import { Conflict, folderNow, loadOldInstance, migrate, oldPublicMentions, where } from "./migrate.js";
import { checkRuntimes } from "./runtimes.js";
import { differences, installService, loaded, oldServices, removeServices, stopOldServices } from "./services.js";
import { setup, storeSecret } from "./setup.js";
import { runServices } from "./supervisor.js";
import { setupPostiz } from "./postiz.js";
import { publishPublic, publishSettings } from "./publish.js";
import { runDemo } from "./demo.js";
import { init } from "./init.js";
import { askStart, guessStart, startCompany, type StartAnswers } from "./start.js";
import { terminalPrompter } from "./prompt.js";
import { runSetup, setupOpen } from "./wizard.js";
import { writeWelcome } from "./welcome.js";
import { requestRestart } from "@avs/server/restart";
import { update, updateBack } from "@avs/server/update";
import { passwordCommand } from "./password.js";
import { browserHandoff } from "@avs/runtimes";
import "./console/commands.js";
import { runConsole } from "./console/console.js";
import { findCommand, helpText } from "./console/registry.js";
import { wire } from "@avs/server/wiring";

const HELP = `tpng: work with your company and set up its installation (the company in TPNG_HOME, default ~/tpng/company)

  tpng start                 a new company from a few questions (or --answers file.json)
  tpng init                  a new company from the invented example
  tpng demo [port]           HQ with the invented Example Studio, to show tpng (nothing real is touched)
  tpng password              HQ's password for this Mac (other devices come in through Tailscale)
  tpng browser-handoff       open the shared browser profile for a manual step, then close it
  tpng setup                 log in the agents' runtimes and choose a runtime and model per role
  tpng key <name>            store a key of the company (typed hidden, or piped in); it is never shown again
  tpng setup postiz          connect Postiz (Cloud or on this Mac) for social media and choose the company's accounts
  tpng check [--no-run] [--all]  what is set up and what is missing; a short real run of the AI (--all: every key and folder)
  tpng services              what differs between this code's services and the installed ones
  tpng services --install [name ...]
                             writes the services to ~/Library/LaunchAgents and (re)loads them
  tpng services --remove     stops the company's services and archives their launchd files (start again: --install)
  tpng services --stop-old   stops the services of the Python shell and archives their launchd files
  tpng serve                 runs the company's services in the foreground, without launchd (a server, a container)
  tpng restart               the service restarts with the built code as soon as no block runs
  tpng update [--back]       installs the newest version of tpng (--back: the one before)
  tpng folders               creates missing folders
  tpng migrate [--apply]     moves an installation of the Python shell to the new names (without --apply: dry run)

tpng without anything else opens the setup in your browser while there is no company, then the console: type to the CEO,
/help lists the commands.
`;

/** Commands that work on a company; without one they say how to make one instead of failing on a missing file. */
const NEEDS_COMPANY = new Set(["password", "browser-handoff", "setup", "check", "services", "restart", "update", "key"]);

/** The hint for a folder without a company, or null when there is one. */
export function noCompany(): string | null {
  if (existsSync(join(paths.config, "ceo.json"))) return null;
  return `No company in ${paths.home} yet.

  tpng         set it up in your browser
  tpng start   set it up in the terminal
  tpng demo    look at HQ with an invented company first`;
}

/** Runs a command; returns the exit code. */
export async function main(args: string[], print: (line: string) => void = console.log): Promise<number> {
  const [cmd, ...rest] = args;
  loadOldInstance();
  const macOnly = () => {
    if (process.platform === "darwin") return false;
    print(`This setup only knows macOS so far (launchd for the services); not ${process.platform}.`);
    return true;
  };
  if (cmd === "init") {
    const lines = init(paths.home);
    print(lines ? lines.join("\n") : `${paths.home} already holds a company (config/); nothing changed.`);
    return lines ? 0 : 1;
  }
  if (cmd === "start") {
    let answers: StartAnswers;
    const file = rest[rest.indexOf("--answers") + 1];
    const p = process.stdin.isTTY ? terminalPrompter() : null;
    if (rest.includes("--answers") && file) {
      answers = JSON.parse(readFileSync(file, "utf8")) as StartAnswers;
    } else if (p) {
      answers = await askStart(p, print, guessStart());
    } else {
      print("Run tpng start in a terminal, or pass the answers: tpng start --answers answers.json");
      return 1;
    }
    const lines = startCompany(paths.home, answers);
    if (!lines) {
      print(`${paths.home} already holds a company (config/); nothing changed.`);
      return 1;
    }
    const next = lines.indexOf("Next:");
    print("\n" + lines.slice(0, next).join("\n"));
    // in a terminal it goes on: sign in the AI, then start the company, each after a yes
    if (!p || macOnly() || !(await p.confirm("Sign in your AI plan now?", true))) {
      print(lines.slice(next).join("\n"));
      return 0;
    }
    print("");
    if (await setup(p)) {
      print("\nWhen it works, run tpng setup again; then tpng services --install starts the company.");
      return 1;
    }
    if (!(await p.confirm("Start the company now?", true))) {
      print("Start it later with tpng services --install; then tpng to talk to your CEO.");
      return 0;
    }
    print("Your CEO is writing you a welcome …");
    await writeWelcome();
    for (const name of wantedServices()) print(installService(name));
    print("\nThe company runs. Your CEO's welcome waits in HQ: tpng hq. Talk to your CEO: tpng.");
    return 0;
  }
  if (cmd === "demo") return runDemo(print, Number(rest[0]) || 8799);
  // tpng alone in a terminal on a Mac: the setup opens in the browser until the company runs
  if (!cmd && process.stdin.isTTY && print === console.log && process.platform === "darwin" && setupOpen()) return runSetup(print);
  const c = cmd && cmd !== "help" ? findCommand(cmd) : undefined;
  const missing = !cmd || NEEDS_COMPANY.has(cmd) || c ? noCompany() : null;
  if (missing) {
    print(missing);
    return 1;
  }
  if (cmd === "password") return passwordCommand(print);
  if (cmd === "key") return keyCommand(rest[0], print);
  if (cmd === "serve") {
    // a fresh container has no company yet: it waits until tpng start made one, instead of ending and starting again
    if (noCompany()) {
      print(`${noCompany()}\n\ntpng serve starts the company as soon as there is one.`);
      while (noCompany()) await new Promise((r) => setTimeout(r, 3000));
    }
    const underLaunchd = process.platform === "darwin" ? wantedServices().filter((n) => loaded(serviceLabel(n))) : [];
    if (underLaunchd.length) {
      print(`launchd already runs this company (${underLaunchd.join(", ")}). Stop it first: tpng services --remove`);
      return 1;
    }
    return runServices(print);
  }
  if (cmd === "browser-handoff") {
    if (macOnly()) return 1;
    if (!process.stdin.isTTY || rest.length) {
      print("Run tpng browser-handoff without arguments in an interactive terminal on this Mac.");
      return 1;
    }
    return browserHandoff(print);
  }
  if (cmd === "publish") {
    // for whoever publishes this code under their own name; settings in publish.local.json next to the code
    const settings = publishSettings(paths.code);
    if (typeof settings === "string") {
      print(settings);
      return 1;
    }
    const m = rest.indexOf("-m");
    return publishPublic(paths.code, settings, { dryRun: rest.includes("--dry-run"), message: m >= 0 ? rest[m + 1] : undefined, print });
  }
  if (cmd === "setup") {
    if (rest[0] === "postiz") return macOnly() ? 1 : setupPostiz(print);
    return setup(terminalPrompter());
  }
  if (cmd === "check") {
    const [missing, text] = checkMachine(rest.includes("--all"));
    print(text + "\n");
    const ok = await checkRuntimes(!rest.includes("--no-run"), print);
    return missing || !ok ? 1 : 0;
  }
  if (cmd === "services") {
    if (macOnly()) return 1;
    if (rest.includes("--remove")) {
      const out = removeServices(join(folderNow("archive"), "services"));
      print(out.length ? out.join("\n") : "No service of this company is installed.");
      return 0;
    }
    if (rest.includes("--stop-old")) {
      const out = stopOldServices(join(folderNow("archive"), "services"));
      print(out.length ? out.join("\n") : "No old service is installed.");
      return 0;
    }
    const names = rest.filter((a) => !a.startsWith("--"));
    const unknown = names.filter((n) => !(n in SERVICES));
    if (unknown.length) {
      print(`Unknown service: ${unknown.join(", ")}. Known: ${Object.keys(SERVICES).join(", ")}`);
      return 2;
    }
    for (const name of names.length ? names : wantedServices()) {
      if (rest.includes("--install")) print(installService(name));
      else {
        const d = differences(name);
        print(`${serviceLabel(name)}:${d.length ? "\n  " + d.join("\n  ") : loaded(serviceLabel(name)) ? " as installed, running" : " as installed"}`);
      }
    }
    return 0;
  }
  if (cmd === "update") {
    const [ok, text] = await (rest.includes("--back") ? updateBack() : update());
    print(text);
    return ok ? 0 : 1;
  }
  if (cmd === "restart") {
    requestRestart("tpng restart");
    print("Restart requested: the service starts no new block and restarts as soon as none runs.");
    return 0;
  }
  if (cmd === "folders") {
    const out = createFolders();
    print(out.length ? out.map((p) => `created: ${p}`).join("\n") : "Every folder exists.");
    return 0;
  }
  if (cmd === "migrate") {
    const apply = rest.includes("--apply");
    if (apply) {
      const running = [...oldServices().filter((n) => loaded(`${instance.servicePrefix}.${n}`)),
        ...Object.keys(SERVICES).filter((n) => loaded(serviceLabel(n)))];
      if (running.length) {
        print(`Stop the services first (tpng services --stop-old): ${running.join(", ")} still run.`);
        return 1;
      }
    }
    where.projects = () => {
      try {
        return folder("company_projects");
      } catch {
        return null;
      }
    };
    let steps;
    try {
      steps = migrate(apply);
    } catch (e) {
      if (e instanceof Conflict) {
        print(e.message);
        return 1;
      }
      throw e;
    }
    print(steps.length ? steps.map((s) => `${s.kind.padEnd(8)} ${s.detail}\n         ${s.path}`).join("\n")
      : `Nothing to move: ${paths.home} already has the new names.`);
    const mentions = oldPublicMentions();
    if (mentions.length) print("\nThese project files still name the old public folder:\n  " + mentions.join("\n  "));
    if (steps.length) print(apply ? `\nDone: ${steps.length} steps. Copies of changed files and the list are in the backups folder (migration-…).`
      : `\nDry run: ${steps.length} steps. Nothing changed; tpng migrate --apply carries them out.`);
    return 0;
  }
  if (!cmd && process.stdin.isTTY && print === console.log) return runConsole();
  if (c) {
    wire();
    return c.run(rest, { print, interactive: false, edit: async () => null });
  }
  print(HELP + "\nWorking with the company (also inside the console as /command):\n" + helpText());
  return cmd && cmd !== "help" && cmd !== "--help" ? 2 : 0;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file://").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e: Error) => {
    console.error(e.message);
    process.exit(1);
  });
}

/** tpng key <name>: stores a means' key, typed hidden in a terminal or piped in (for a server set up by a script). */
export async function keyCommand(name: string | undefined, print: (line: string) => void, input: NodeJS.ReadableStream = process.stdin): Promise<number> {
  if (!name || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) {
    print(`tpng key <name> stores a key of the company. Known names: ${Object.keys(KNOWN).join(", ")}.`);
    return 1;
  }
  print(KNOWN[name] ?? name);
  let ok: boolean;
  if ((input as NodeJS.ReadStream).isTTY) ok = await storeSecret(name);
  else {
    let value = "";
    for await (const chunk of input) value += String(chunk);
    ok = Boolean(value.trim()) && credentials.store(name, value.trim());
  }
  print(ok ? "Stored." : `Not stored${credentials.storeError ? `: ${credentials.storeError}` : ""}.`);
  return ok ? 0 : 1;
}
