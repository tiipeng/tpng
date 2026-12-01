import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { paths, strftime } from "@avs/core";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { weeklyReportRound, weeklySettings, weekReport } from "./weekly-report.js";

// Every Monday the founder gets one short message about the past week, built from the records alone.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

const monday = new Date(2031, 0, 13, 9, 0); // a Monday
const week = `Week report, ${strftime(new Date(2031, 0, 6), "%d.%m.")} to ${strftime(new Date(2031, 0, 12), "%d.%m.")}`;
const block = (who: string, name: string) => {
  const dir = join(paths.logs, who, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "outcome.json"), "{}");
};

describe("the weekly report", () => {
  it("sums up money, reach, work and what waits for the founder for the seven days before", () => {
    writeFileSync(join(paths.state, "gumroad.json"), JSON.stringify({ products: {}, sales: {
      a: { time: "2031-01-08T10:00+01:00", amount: 1900, currency: "usd", product: "Sample", customer: "x@example.org", link: null },
      old: { time: "2030-12-30T10:00+01:00", amount: 900, currency: "usd", product: "Sample", customer: "y@example.org", link: null } } }));
    writeFileSync(join(paths.state, "ledger.jsonl"), JSON.stringify({ date: "2031-01-05", kind: "expense", amount: 12.5, currency: "EUR",
      what: "Domain", evidence: "invoice", recurring: null }) + "\n");
    block("ceo", "20310107-090000");
    block("ceo", "20310108-090000");
    block("ceo", "20310113-080000"); // today: next week
    block("ceo", "20310104-090000"); // before the week
    writeFileSync(join(paths.state, "founder_tasks.json"), JSON.stringify({ f1: { id: "f1", who: "ceo", label: "CEO", title: "Confirm the bank account",
      why: "", link: "", steps: [], prepared: [], done_when: "", time: "2031-01-09T10:00", asks: 1, status: "open" } }));

    const text = weekReport(monday);
    expect(text).toContain(week);
    expect(text).toContain("Revenue: 19.00 USD from 1 sale");
    expect(text).toContain("Spent this month: 12.50 EUR");
    expect(text).toContain("2 blocks of work: CEO 2");
    expect(text).toContain("1 task waiting for you:");
    expect(text).toContain("· Confirm the bank account");
    expect(text).not.toContain("paused");
  });

  it("says when nothing sold and the company is paused", () => {
    writeFileSync(join(paths.state, "PAUSE"), "test\n");
    const text = weekReport(monday);
    expect(text).toContain("The company is paused.");
    expect(text).toContain("No sale this week; none yet");
    expect(text).toContain("No block of work this week");
    expect(text).toContain("Nothing waits for you");
  });

  it("goes out once on Monday morning, to the founder and into the reports folder", () => {
    expect(weeklyReportRound(new Date(2031, 0, 13, 7, 0))).toBe(false); // before the hour
    expect(weeklyReportRound(new Date(2031, 0, 14, 9, 0))).toBe(false); // a Tuesday
    expect(weeklyReportRound(monday)).toBe(true);
    expect(weeklyReportRound(new Date(2031, 0, 13, 15, 0))).toBe(false); // already sent this week
    expect(existsSync(join(weeklySettings.folder(), "week-2031-01-13.md"))).toBe(true);
    expect(t.told().some((s) => s.startsWith(week))).toBe(true);
  });
});
