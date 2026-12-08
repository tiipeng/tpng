import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { paths } from "@avs/core";
import { setUpCompany, type TestCompany } from "./testing/company.js";
import { requestRestart, restartRequested, restartRound } from "./restart.js";
import { tick } from "./agents/units/service.js";
import { giveOrder } from "./agents/units/orders.js";
import { unitRunner } from "./agents/units/block.js";

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

describe("a restart without cutting off a block", () => {
  it("waits for a running block, then for a second free check, and only then ends the service", () => {
    const seen = { free: 0 };
    expect(restartRound(seen), "nothing requested").toBe(false);
    requestRestart("test");
    mkdirSync(join(paths.state, "units"), { recursive: true });
    const unit = join(paths.state, "units", "sales.json");
    writeFileSync(unit, JSON.stringify({ block: { id: "x" } }));
    expect([restartRound(seen), restartRound(seen)]).toEqual([false, false]);
    writeFileSync(unit, "{}");
    expect(restartRound(seen), "a block that just began may not show yet").toBe(false);
    expect(restartRound(seen)).toBe(true);
    expect(restartRequested()).toBe(false);
  });

  it("a new company whose CEO never worked restarts too", () => {
    rmSync(join(paths.state, "ceo.json"), { force: true });
    requestRestart("test");
    const seen = { free: 0 };
    expect([restartRound(seen), restartRound(seen)]).toEqual([false, true]);
  });

  it("starts no new unit block while a restart is requested", async () => {
    const saved = { ...unitRunner };
    unitRunner.runBlock = async () => {};
    try {
      giveOrder("sales", "x");
      requestRestart("test");
      const running = new Map<string, Promise<void>>();
      tick(running);
      expect(running.size).toBe(0);
      expect(existsSync(join(paths.state, "RESTART"))).toBe(true);
      restartRound({ free: 5 });
      tick(running);
      expect([...running.keys()], "without the request the order starts").toEqual(["sales"]);
      await Promise.all(running.values());
    } finally {
      Object.assign(unitRunner, saved);
    }
  });
});
