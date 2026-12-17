import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { isoLocal, paths, SERVICES, supervisorFile, type SupervisorState, wantedServices, writeJson } from "@avs/core";
import { service } from "./services.js";

/**
 * tpng serve: the installation's services under one process in the foreground, where there is no launchd (a Linux server,
 * a container). It keeps the company, HQ and the project pages alive, runs the watch and the backup on their
 * schedule, writes each one's output to its log and tells the others through state/supervisor.json what runs. A stop
 * signal ends every service, then the supervisor.
 */

/** What the supervisor does to the machine; tests replace it. */
export const supervisorWorld = {
  start(name: string): ChildProcess {
    const s = service(name);
    const [program, ...args] = s.ProgramArguments as string[];
    const env = s.EnvironmentVariables as Record<string, string>;
    mkdirSync(paths.logs, { recursive: true });
    const out = openSync(s.StandardOutPath as string, "a");
    try {
      return spawn(program, args, { cwd: s.WorkingDirectory as string, stdio: ["ignore", out, out],
        env: { ...process.env, ...env, PATH: `${env.PATH}:${process.env.PATH ?? ""}`, TPNG_SUPERVISOR: "1" } });
    } finally {
      closeSync(out);
    }
  },
  now: (): Date => new Date(),
};

interface Run {
  child?: ChildProcess;
  started?: Date;
  exit?: number | null;
  ended?: Date;
}

export class Supervisor {
  readonly runs: Record<string, Run> = {};
  private readonly since: Date;
  private last: Date;
  private stopping = false;

  constructor(readonly names: string[] = wantedServices(), private readonly print: (line: string) => void = console.log) {
    this.since = supervisorWorld.now();
    this.last = this.since;
    for (const n of names) this.runs[n] = {};
  }

  /** Starts every service that is due now: a kept-alive one that is down (not more often than its throttle), an
   * interval one whose interval has passed, a daily one whose time of day came since the last tick. */
  tick(): void {
    if (this.stopping) return;
    const now = supervisorWorld.now();
    for (const name of this.names) {
      const run = this.runs[name];
      if (run.child) continue;
      const s = SERVICES[name].scheduler;
      const lastStart = run.started ?? this.since;
      let due = false;
      if (s.KeepAlive) due = !run.started || now.getTime() - run.started.getTime() >= (s.ThrottleInterval ?? 10) * 1000;
      else if (s.StartInterval) due = now.getTime() - lastStart.getTime() >= s.StartInterval * 1000;
      else if (s.StartCalendarInterval) {
        const at = new Date(now);
        at.setHours(s.StartCalendarInterval.Hour, s.StartCalendarInterval.Minute, 0, 0);
        due = at > this.last && at <= now;
      }
      if (due) this.begin(name, now);
    }
    this.last = now;
  }

  private begin(name: string, now: Date): void {
    const run = this.runs[name];
    run.started = now;
    const failed = (e: unknown) => this.print(`${name} could not start: ${e instanceof Error ? e.message : e}`);
    let child: ChildProcess | undefined;
    try {
      child = supervisorWorld.start(name);
    } catch (e) {
      failed(e);
    }
    child?.on("error", failed);
    // A failed spawn has no pid and may never emit exit. Never signal or wait for it.
    if (!child?.pid) {
      Object.assign(run, { exit: 1, ended: supervisorWorld.now() });
      this.save();
      return;
    }
    run.child = child;
    child.on("exit", (code, signal) => {
      Object.assign(run, { child: undefined, exit: code ?? (signal ? 128 : null), ended: supervisorWorld.now() });
      if (!this.stopping && SERVICES[name].scheduler.KeepAlive) this.print(`${name} ended (${code ?? signal}); it starts again`);
      this.save();
    });
    this.save();
  }

  /** Tells the rest of the installation what runs. */
  save(): void {
    const services = Object.fromEntries(Object.entries(this.runs).map(([n, r]) => [n, {
      ...(r.child?.pid ? { pid: r.child.pid } : {}), ...(r.started ? { started: isoLocal(r.started) } : {}),
      ...(r.exit !== undefined ? { exit: r.exit } : {}), ...(r.ended ? { ended: isoLocal(r.ended) } : {}) }]));
    mkdirSync(paths.state, { recursive: true });
    writeJson(supervisorFile(), { pid: process.pid, started: isoLocal(this.since), services } satisfies SupervisorState);
  }

  /** Ends every service: first asked to (SIGTERM), after graceMs forced. */
  async stop(graceMs = 20_000): Promise<void> {
    this.stopping = true;
    const running = Object.values(this.runs).map((r) => r.child).filter((c): c is ChildProcess => Boolean(c));
    const ended = running.map((c) => new Promise<void>((done) => c.once("exit", () => done())));
    for (const c of running) c.kill("SIGTERM");
    const late = setTimeout(() => running.forEach((c) => c.exitCode === null && c.kill("SIGKILL")), graceMs);
    await Promise.all(ended);
    clearTimeout(late);
    rmSync(supervisorFile(), { force: true });
  }
}

/** Runs the services until a stop signal; returns the exit code. */
export async function runServices(print: (line: string) => void = console.log, names = wantedServices()): Promise<number> {
  const s = new Supervisor(names, print);
  print(`tpng runs ${paths.home}: ${names.map((n) => SERVICES[n].title).join(", ")}. Logs in ${paths.logs}.`);
  s.tick();
  const timer = setInterval(() => s.tick(), 5000);
  await new Promise<void>((done) => {
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => done());
  });
  clearInterval(timer);
  print("Stopping …");
  await s.stop();
  return 0;
}
