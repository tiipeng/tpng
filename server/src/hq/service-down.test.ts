import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clock, isoLocal, now, paths, serviceControl, supervisorFile } from "@avs/core";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { serviceDown, servicesView, situation } from "./views.js";

// HQ may say the company runs only while its service runs and its loop is alive, as in the first hour after the setup.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  t.restore();
});

/** What launchd says of the company's service; every other service runs. */
const service = (loaded: boolean, running: boolean) => vi.spyOn(serviceControl, "status")
  .mockImplementation((name) => (name === "service" ? { loaded, running, lastExit: loaded && !running ? 1 : null } : { loaded: true, running: true, lastExit: 0 }));
const beat = (minutesAgo: number) => writeFileSync(join(paths.state, "heartbeat.json"),
  JSON.stringify({ time: isoLocal(new Date(now().getTime() - minutesAgo * 60_000)), pid: 1 }));

function runningFor(minutes: number) {
  vi.stubEnv("TPNG_SUPERVISOR", "1");
  const started = isoLocal(new Date(now().getTime() - minutes * 60_000));
  writeFileSync(supervisorFile(), JSON.stringify({ pid: process.pid, started, services: { service: { pid: process.pid, started } } }));
}

describe("whether the company's service works", () => {
  it("not while it was never set up", () => {
    service(false, false);
    expect(serviceDown()).toBe("not set up");
  });

  it("not while it ended right after its start", () => {
    service(true, false);
    beat(1);
    expect(serviceDown()).toBe("stopped");
  });

  it("not while its loop has written no sign of life for longer than the watch allows", () => {
    service(true, true);
    beat(125);
    expect(serviceDown()).toBe("silent");
  });

  it("while it runs with a fresh sign of life, or has only just started", () => {
    service(true, true);
    expect(serviceDown()).toBeNull();
    beat(1);
    expect(serviceDown()).toBeNull();
  });

  it("the demo has no service and is never shown as down", () => {
    vi.stubEnv("AVS_DEMO", "1");
    service(false, false);
    expect(serviceDown()).toBeNull();
  });

  it("a supervised process that never sent its first sign of life can still hang", () => {
    const time = now();
    time.setMilliseconds(0);
    vi.spyOn(clock, "now").mockReturnValue(time);
    runningFor(30);
    expect(serviceDown()).toBeNull();
    runningFor(31);
    expect(situation().service_down).toBe("silent");
    beat(1);
    expect(serviceDown()).toBeNull();
  });

  it("neither condemns nor credits a restarted service for its predecessor's sign of life", () => {
    runningFor(1);
    beat(90);
    expect(serviceDown()).toBeNull();
    beat(2);
    expect(servicesView.list().find((s) => s.name === "Sign of life")?.text).toBe("none yet");
    beat(0);
    expect(servicesView.list().find((s) => s.name === "Sign of life")?.ok).toBe(true);
  });

  it("goes to the page with the situation", () => {
    const statuses = service(true, false);
    expect(situation().service_down).toBe("stopped");
    expect(statuses.mock.calls.filter(([name]) => name === "service")).toHaveLength(1);
  });
});
