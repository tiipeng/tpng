import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance } from "@avs/core";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { readInbox } from "../units/messages.js";
import { cockpitHealth, cockpitRound } from "./cockpit.js";

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

/** A stand-in for Cockpit: writes the report it is asked for, with the findings given, and counts its runs. */
function fakeCockpit(findings: { rule: string; severity: string; title: string }[]): string {
  const bin = join(t.tmp, "cockpit.mjs");
  const shop = join(t.tmp, "projects", "shop");
  mkdirSync(shop, { recursive: true });
  writeFileSync(bin, `import { appendFileSync, writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--json") + 1];
appendFileSync(${JSON.stringify(join(t.tmp, "runs.txt"))}, "run\\n");
writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), projects: [
  { path: ${JSON.stringify(shop)}, name: "shop", attention: "high", findings: ${JSON.stringify(findings)} }] }));
process.exit(1);
`);
  (instance.values as { cockpit?: string }).cockpit = bin;
  return shop;
}

describe("the daily health check of the project folders", () => {
  it("tells the CEO a serious finding once and shows every project's findings", () => {
    const shop = fakeCockpit([{ rule: "secrets-committed", severity: "high", title: "Secrets committed" },
      { rule: "dirty-stale", severity: "medium", title: "Uncommitted for 9 days" }, { rule: "stash", severity: "low", title: "Stashes" }]);
    cockpitRound();
    const told = readInbox("ceo").map((m) => m.text);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("- shop: Secrets committed");
    expect(told[0]).not.toContain("Uncommitted");
    expect(cockpitHealth()(shop)).toEqual({ attention: "high", high: 1, medium: 1, low: 1,
      findings: ["Secrets committed", "Uncommitted for 9 days"] });
    cockpitRound();
    expect(readInbox("ceo"), "a day has not passed: no second run, no second message").toHaveLength(1);
    cockpitRound(new Date(Date.now() + 25 * 3_600_000));
    expect(readInbox("ceo"), "the same finding a day later is not news").toHaveLength(1);
  });

  it("without Cockpit nothing runs", () => {
    (instance.values as { cockpit?: string }).cockpit = join(t.tmp, "missing.mjs");
    cockpitRound();
    expect(readInbox("ceo")).toHaveLength(0);
    expect(cockpitHealth()(join(t.tmp, "projects", "shop"))).toBeNull();
  });
});
