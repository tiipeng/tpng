import { describe, expect, it } from "vitest";
import { CEO, due, first, HALT, nightRest, UNIT } from "./rules.js";

const empty = () => null;
const halt = (): typeof HALT => HALT;
const wake_up = (): [string, string] => ["wake_up", "Wake-up call."];

describe("scheduler", () => {
  it("night rest only at night and not when the CEO chose night work", () => {
    // the founder wants core hours by day, at night only urgent things or what the CEO decided so
    const c = { night_rest: true, night_rest_from: 22, night_rest_until: 7 };
    const around = (h: number) => new Date(2031, 10, 15, h, 30);
    const hours = (cfg: typeof c, st: { night_until?: string } = {}) =>
      Array.from({ length: 24 }, (_, h) => h).filter((h) => nightRest(cfg, around(h), st));
    expect(hours(c)).toEqual([0, 1, 2, 3, 4, 5, 6, 22, 23]);
    expect(nightRest({ ...c, night_rest: false }, around(23), {})).toBe(false);
    expect(nightRest(c, around(23), { night_until: new Date(2031, 10, 16, 7, 0).toISOString() })).toBe(false);
    expect(nightRest(c, around(23), { night_until: around(22).toISOString() })).toBe(true); // expired
    expect(hours({ ...c, night_rest_from: 1, night_rest_until: 5 })).toEqual([1, 2, 3, 4]);
  });

  it("night rest lets founder, mail and CEO orders through", () => {
    const ceo = CEO.map((r) => r.name);
    for (const before of ["ceo_founder", "ceo_mail"]) expect(ceo.indexOf(before)).toBeLessThan(ceo.indexOf("ceo_night"));
    for (const after of ["ceo_post", "ceo_continue", "ceo_wake_up"]) expect(ceo.indexOf(after)).toBeGreaterThan(ceo.indexOf("ceo_night"));
    const units = UNIT.map((r) => r.name);
    for (const before of ["u_order", "u_message", "u_mailbox"]) expect(units.indexOf(before)).toBeLessThan(units.indexOf("u_night"));
    for (const after of ["u_continue", "u_due", "u_wake_up"]) expect(units.indexOf(after)).toBeGreaterThan(units.indexOf("u_night"));
  });

  it("the first matching rule wins and names itself", () => {
    expect(first([empty, wake_up, halt])).toEqual(["wake_up", "Wake-up call.", "wake_up"]);
  });

  it("HALT stops later rules", () => {
    expect(first([empty, halt, wake_up])).toEqual([null, null, "halt"]);
    expect(due([halt, wake_up])).toBeNull();
  });

  it("the order of precedence is one readable list", () => {
    const ceo = CEO.map((r) => r.name);
    expect(ceo.indexOf("ceo_founder")).toBeLessThan(ceo.indexOf("ceo_blocked")); // the founder gets through even when blocked
    expect(ceo).not.toContain("ceo_idle"); // the company may rest
    const units = UNIT.map((r) => r.name);
    expect(units.indexOf("u_order")).toBeLessThan(units.indexOf("u_message"));
    expect(units.indexOf("u_without_order")).toBeLessThan(units.indexOf("u_wake_up")); // only self-directed units without an order
  });
});
