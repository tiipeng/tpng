import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readJson, serviceControl, supervisorFile, type SupervisorState } from "@avs/core";
import { setUpCompany, type TestCompany } from "@avs/server/testing/company";
import { Supervisor, supervisorWorld } from "./supervisor.js";

/** A child that only pretends to run; kill() ends it. */
class FakeChild extends EventEmitter {
  static next = 50_000;
  pid = FakeChild.next++;
  exitCode: number | null = null;
  signals: string[] = [];
  kill(signal = "SIGTERM"): boolean {
    this.signals.push(signal);
    this.end(signal === "SIGKILL" ? 137 : 0);
    return true;
  }
  end(code: number): void {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

describe("tpng serve", () => {
  let t: TestCompany;
  let now: Date;
  let started: [string, FakeChild][];
  const saved = { ...supervisorWorld };
  beforeEach(() => {
    t = setUpCompany();
    now = new Date(2030, 0, 7, 5, 0, 0);
    started = [];
    supervisorWorld.now = () => new Date(now);
    supervisorWorld.start = (name) => {
      const c = new FakeChild();
      started.push([name, c]);
      return c as unknown as ChildProcess;
    };
  });
  afterEach(() => {
    Object.assign(supervisorWorld, saved);
    vi.unstubAllEnvs();
    t.restore();
  });
  const later = (minutes: number) => {
    now = new Date(now.getTime() + minutes * 60_000);
  };
  const names = () => started.map(([n]) => n);

  it("keeps the company and HQ alive, not more often than their throttle", () => {
    const s = new Supervisor(["service", "hq"], () => undefined);
    s.tick();
    expect(names()).toEqual(["service", "hq"]);
    s.tick();
    expect(names()).toHaveLength(2);
    started[0][1].end(1); // the company ends at once
    s.tick();
    expect(names()).toHaveLength(2); // within its throttle
    later(1);
    s.tick();
    expect(names()).toEqual(["service", "hq", "service"]);
  });

  it("runs the watch on its interval and the backup once at its time of day", () => {
    const s = new Supervisor(["watch", "backup"], () => undefined);
    s.tick();
    expect(names()).toEqual([]);
    later(15);
    s.tick();
    expect(names()).toEqual(["watch"]);
    started[0][1].end(0);
    later(16); // 05:31: the backup's 05:30 came
    s.tick();
    expect(names()).toEqual(["watch", "watch", "backup"]);
    started[2][1].end(0);
    later(1);
    s.tick();
    expect(names().filter((n) => n === "backup")).toHaveLength(1);
  });

  it("retries a failed spawn after the throttle even when there was no exit event", async () => {
    const start = supervisorWorld.start;
    const failed = new EventEmitter();
    supervisorWorld.start = () => failed as ChildProcess;
    const s = new Supervisor(["service"], () => undefined);
    s.tick();
    failed.emit("error", new Error("missing program"));
    failed.emit("close", -2, null);
    expect(readJson<SupervisorState | null>(supervisorFile(), null)?.services.service.exit).toBe(1);
    supervisorWorld.start = start;
    s.tick();
    expect(names()).toEqual([]);
    later(1);
    s.tick();
    expect(names()).toEqual(["service"]);
    await s.stop(10);
    expect(existsSync(supervisorFile())).toBe(false);
  });

  it("still starts HQ when opening another service's log fails", async () => {
    const start = supervisorWorld.start;
    supervisorWorld.start = (name) => {
      if (name === "service") throw new Error("cannot open log");
      return start(name);
    };
    const s = new Supervisor(["service", "hq"], () => undefined);
    s.tick();
    expect(names()).toEqual(["hq"]);
    expect(readJson<SupervisorState | null>(supervisorFile(), null)?.services.service.exit).toBe(1);
    await s.stop(10);
  });

  it("tells the installation what runs, restarts a service on request and ends them all on stop", async () => {
    vi.stubEnv("TPNG_SUPERVISOR", "1");
    const s = new Supervisor(["service", "hq"], () => undefined);
    s.tick();
    const state = readJson<SupervisorState | null>(supervisorFile(), null);
    expect(state?.pid).toBe(process.pid);
    expect(Object.keys(state?.services ?? {})).toEqual(["service", "hq"]);
    expect(state?.services.hq.pid).toBe(started[1][1].pid);
    // fake pids do not live, so the status shows them stopped, but set up
    expect(serviceControl.status("hq").loaded).toBe(true);
    expect(serviceControl.status("project-pages").loaded).toBe(false);
    await s.stop(10);
    expect(started.map(([, c]) => c.signals[0])).toEqual(["SIGTERM", "SIGTERM"]);
    expect(existsSync(supervisorFile())).toBe(false);
    later(5);
    s.tick();
    expect(names()).toHaveLength(2); // nothing starts again after a stop
  });
});
