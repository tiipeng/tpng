import { describe, expect, it } from "vitest";
import { isoLocal, parseIso, strftime } from "./time.js";

describe("stored times", () => {
  it("round-trip as local ISO with offset and compare as strings", () => {
    const d = new Date(2031, 0, 2, 3, 4, 5);
    const s = isoLocal(d);
    expect(s).toMatch(/^2031-01-02T03:04:05[+-]\d{2}:\d{2}$/);
    expect(parseIso(s).getTime()).toBe(d.getTime());
    expect(isoLocal(d, "minutes")).toMatch(/^2031-01-02T03:04[+-]/);
    expect(isoLocal(new Date(2031, 0, 2, 3, 4, 6)) > s).toBe(true);
  });

  it("reads times without offset as local time and rejects nonsense", () => {
    expect(parseIso("2031-01-02T03:04").getHours()).toBe(3);
    expect(parseIso("2031-01-02").getDate()).toBe(2);
    expect(() => parseIso("yesterday")).toThrow();
    expect(strftime(new Date(2031, 10, 9, 8, 7, 6), "%Y/%m/%d %H-%M-%S")).toBe("2031/11/09 08-07-06");
  });
});
