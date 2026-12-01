import { mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileOps } from "@avs/core";
import {
  abortDialog, confidential, consumeDialog, dialogRequired, dialogRule, link, register, registerDialog, requestDialog,
} from "./confirmation.js";

// Checking artificial confirmation links, without network or real mailboxes.

const rulesFile = () => join(mkdtempSync(join(tmpdir(), "avs-confirmation-")), "rules.json");
const minutes = (d: Date, n: number) => new Date(d.getTime() + n * 60_000);
const seconds = (d: Date, n: number) => new Date(d.getTime() + n * 1000);
const fixed = new Date(Date.UTC(2031, 10, 14, 5, 0));
const V = "verify@example.com";
const T = "team@example.com";
const fail = () => {
  fileOps.rename = () => {
    throw new Error("Aborted");
  };
};

afterEach(() => {
  fileOps.rename = renameSync;
});

describe("confirmation mails", () => {
  it("fetch only after a successful request", async () => {
    const f = rulesFile();
    const request = () => {
      const at = new Date();
      expect(confidential(f, V, T, at)).toBe(true);
      expect(consumeDialog(f, "dialog-123", V, T, at, "example.com")).toBe(false);
      return true;
    };
    expect(await requestDialog(f, V, T, "dialog-123", "example.com", 600, request)).toBe(true);
    expect(consumeDialog(f, "dialog-123", V, T, new Date(), "example.com")).toBe(true);
  });

  it("an abort during the request prevents the release", async () => {
    const f = rulesFile();
    expect(await requestDialog(f, V, T, "dialog-123", "example.com", 600, () => {
      expect(abortDialog(f, "dialog-123")).toBe(true);
      return true;
    })).toBe(false);
    const at = new Date();
    expect(dialogRule(f, "dialog-123", V, T, at)).toBeNull();
    expect(confidential(f, V, T, at)).toBe(true);
  });

  it("an old dialog must not make a new dialog of the same sender ambiguous", () => {
    const f = rulesFile();
    const now = new Date();
    const old = { sender: V, recipient: T, start: minutes(now, -120).toISOString(), until: minutes(now, -60).toISOString(),
      dialog: "dialog-old", host: "example.com", aborted: true };
    writeFileSync(f, JSON.stringify([old]));
    const before = readFileSync(f);
    expect(() => registerDialog(f, V, T, "dialog-new", "example.com", 60)).toThrow();
    expect(readFileSync(f)).toEqual(before);
    registerDialog(f, "other@example.com", T, "dialog-other", "example.com", 60);
  });

  it("a late dialog mail stays confidential but not fetchable", () => {
    const f = rulesFile();
    registerDialog(f, V, T, "dialog-123", "example.com", 60);
    const rule = JSON.parse(readFileSync(f, "utf8"))[0];
    const start = new Date(rule.start);
    const late = minutes(new Date(rule.until), 2 * 24 * 60);
    expect(confidential(f, V, T, late)).toBe(true);
    expect(dialogRequired(f, V, T, late)).toBe(true);
    expect(dialogRule(f, "dialog-123", V, T, late)).toBeNull();
    expect(confidential(f, V, T, seconds(start, -1))).toBe(false);
    expect(confidential(f, "other@example.com", T, late)).toBe(false);
    expect(confidential(f, V, "other@example.com", late)).toBe(false);
  });

  it("the request comes only after the protected registration", async () => {
    const f = rulesFile();
    const views: boolean[] = [];
    const request = () => {
      views.push(confidential(f, V, T, new Date()));
      return true;
    };
    expect(await requestDialog(f, V, T, "dialog-123", "example.com", 600, request)).toBe(true);
    expect(views).toEqual([true]);
    await expect(requestDialog(f, V, T, "dialog-456", "example.com", 600, request)).rejects.toThrow();
    expect(views).toEqual([true]);
  });

  it("a request error blocks the fetch and stays confidential", async () => {
    const f = rulesFile();
    expect(await requestDialog(f, V, T, "dialog-123", "example.com", 600, () => {
      throw new Error("FAKETOKEN");
    })).toBe(false);
    const at = new Date();
    expect(confidential(f, V, T, at)).toBe(true);
    expect(dialogRule(f, "dialog-123", V, T, at)).toBeNull();
    expect(readFileSync(f, "utf8")).not.toContain("FAKETOKEN");
  });

  it("an abort blocks the dialog but not the confidential receipt", () => {
    const f = rulesFile();
    registerDialog(f, V, T, "dialog-123", "example.com", 600);
    const at = new Date();
    expect(abortDialog(f, "foreign-dialog")).toBe(false);
    expect(dialogRule(f, "dialog-123", V, T, at)).not.toBeNull();
    const before = readFileSync(f);
    fail();
    expect(() => abortDialog(f, "dialog-123")).toThrow("Aborted");
    fileOps.rename = renameSync;
    expect(readFileSync(f)).toEqual(before);
    expect(abortDialog(f, "dialog-123")).toBe(true);
    expect(abortDialog(f, "dialog-123")).toBe(false);
    expect(consumeDialog(f, "dialog-123", V, T, at, "example.com")).toBe(false);
    expect(confidential(f, V, T, at)).toBe(true);
  });

  it("abort and fetch cannot both win", async () => {
    const f = rulesFile();
    registerDialog(f, V, T, "dialog-123", "example.com", 600);
    const at = new Date();
    const results = await Promise.all([
      Promise.resolve().then(() => consumeDialog(f, "dialog-123", V, T, at, "example.com")),
      Promise.resolve().then(() => abortDialog(f, "dialog-123")),
    ]);
    expect(results.filter(Boolean).length).toBe(1);
  });

  it("the dialog consumption is atomic and keeps the confidential receipt", async () => {
    const f = rulesFile();
    registerDialog(f, V, T, "dialog-123", "example.com", 600);
    const at = new Date();
    const before = readFileSync(f);
    fail();
    expect(() => consumeDialog(f, "dialog-123", V, T, at, "example.com")).toThrow("Aborted");
    fileOps.rename = renameSync;
    expect(readFileSync(f)).toEqual(before);
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      Promise.resolve().then(() => consumeDialog(f, "dialog-123", V, T, at, "example.com"))));
    expect(results.filter(Boolean).length).toBe(1);
    expect(confidential(f, V, T, at)).toBe(true);
  });

  it("a dialog registration binds the receipt uniquely and in advance", () => {
    const f = rulesFile();
    const now = new Date();
    registerDialog(f, V, T, "dialog-123", "example.com", 600);
    const rule = dialogRule(f, "dialog-123", V, T, new Date());
    expect(rule?.host).toBe("example.com");
    expect(now.getTime() - new Date(rule!.start).getTime()).toBeLessThan(1000);
    expect(dialogRule(f, "foreign-dialog", V, T, now)).toBeNull();
    const before = readFileSync(f);
    for (const [dialog, host, duration] of [["dialog-123", "example.com", 600], ["dialog-789", "example.com", 600],
      ["dialog-456", "example.com@evil.test", 600], ["dialog-456", "example.com", 3601]] as const) {
      expect(() => registerDialog(f, V, T, dialog, host, duration)).toThrow();
      expect(readFileSync(f)).toEqual(before);
    }
    expect(() => register(f, V, T, now, minutes(now, 5))).toThrow();
    expect(readFileSync(f)).toEqual(before);
  });

  it("a registration creates a time-limited rule for the receipt", () => {
    const f = rulesFile();
    register(f, V, T, fixed, minutes(fixed, 10));
    expect(confidential(f, V, T, fixed)).toBe(true);
    expect(confidential(f, "other@example.com", T, fixed)).toBe(false);
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  it("a registration rejects invalid data without changing the rules", () => {
    const f = rulesFile();
    register(f, V, T, fixed, minutes(fixed, 10));
    const before = readFileSync(f);
    const naive = fixed.toISOString().slice(0, 19);
    for (const [sender, start, until] of [["bad address", fixed, minutes(fixed, 1)], [V, fixed, minutes(fixed, 120)],
      [V, naive, fixed]] as const) {
      expect(() => register(f, sender, T, start, until)).toThrow();
      expect(readFileSync(f)).toEqual(before);
    }
    writeFileSync(f, "broken");
    expect(() => register(f, V, T, fixed, minutes(fixed, 10))).toThrow();
    expect(readFileSync(f, "utf8")).toBe("broken");
  });

  it("a registration refuses a symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "avs-confirmation-"));
    const goal = join(dir, "goal");
    writeFileSync(goal, "unchanged");
    const f = join(dir, "rules.json");
    symlinkSync(goal, f);
    expect(() => register(f, V, T, fixed, minutes(fixed, 10))).toThrow();
    expect(readFileSync(goal, "utf8")).toBe("unchanged");
  });

  it("a registration keeps existing rules even on an abort", () => {
    const f = rulesFile();
    register(f, "first@example.com", T, fixed, minutes(fixed, 10));
    const before = readFileSync(f);
    fail();
    expect(() => register(f, "second@example.com", T, fixed, minutes(fixed, 10))).toThrow();
    fileOps.rename = renameSync;
    expect(readFileSync(f)).toEqual(before);
    register(f, "second@example.com", T, fixed, minutes(fixed, 10));
    expect(confidential(f, "first@example.com", T, fixed)).toBe(true);
    expect(confidential(f, "second@example.com", T, fixed)).toBe(true);
  });

  it("a rule is limited in time, mailbox and sender", () => {
    const rule = { sender: V, recipient: T, start: minutes(fixed, -5).toISOString(), until: minutes(fixed, 5).toISOString() };
    const f = rulesFile();
    expect(confidential(f, V, T, fixed)).toBe(false);
    writeFileSync(f, JSON.stringify([rule]));
    expect(confidential(f, "Verify <verify@example.com>", T, fixed)).toBe(true);
    expect(confidential(f, "other@example.com", T, fixed)).toBe(false);
    expect(confidential(f, V, "other@example.com", fixed)).toBe(false);
    expect(confidential(f, V, T, minutes(fixed, 6))).toBe(false);
    rule.until = minutes(fixed, 120).toISOString();
    writeFileSync(f, JSON.stringify([rule]));
    expect(() => confidential(f, V, T, fixed)).toThrow();
  });

  it("the exact sender and link host are required", () => {
    const mail = { id: "test-1", from: "Service <verify@example.com>", mailbox: "gmail",
      text: "Confirm: https://example.com/verify?token=FAKEVALUE" };
    expect(link(mail, "test-1", V, "example.com")).toBe("https://example.com/verify?token=FAKEVALUE");
    for (const [field, value] of [["id", "test-2"], ["from", "verify@evil.example"], ["mailbox", "resend"]]) {
      expect(link({ ...mail, [field]: value }, "test-1", V, "example.com")).toBeNull();
    }
  });

  it("an HTML confirmation link works, ambiguous HTML links do not", () => {
    const mail = { id: "test-1", from: V, mailbox: "gmail",
      html: '<a href="https://example.com/verify?token=FAKEVALUE&amp;x=1">Confirm</a>' };
    expect(link(mail, "test-1", V, "example.com")).toBe("https://example.com/verify?token=FAKEVALUE&x=1");
    for (const html of ['<a href="https://example.com/x">OK</a><a href="https://evil.test/y">Other</a>',
      '<a href="https://example.com@evil.test/x">OK</a>', '<a href="https://example.com/x" href="https://evil.test/y">OK</a>']) {
      expect(link({ ...mail, html }, "test-1", V, "example.com")).toBeNull();
    }
  });

  it("an expired dialog is no longer fetchable", () => {
    const now = new Date();
    const f = rulesFile();
    writeFileSync(f, JSON.stringify([{ sender: V, recipient: T, dialog: "dialog-123", host: "example.com",
      start: minutes(now, -20).toISOString(), until: minutes(now, -10).toISOString() }]));
    expect(dialogRule(f, "dialog-123", V, T, minutes(now, -15))).toBeNull();
  });

  it("untrusted, ambiguous or malformed links are rejected", () => {
    const mail = { id: "test-1", from: V, mailbox: "gmail" };
    for (const text of ["https://example.com.evil.test/verify", "https://example.com@evil.test/x", "http://example.com/verify",
      "https://example.com:444/verify", "https://example.com/a https://example.com/b", "no link"]) {
      expect(link({ ...mail, text }, "test-1", V, "example.com")).toBeNull();
    }
  });
});
