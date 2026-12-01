import { describe, expect, it } from "vitest";
import { similarity } from "./similarity.js";

describe("similarity", () => {
  it("matches Python's SequenceMatcher ratio", () => {
    const long = (w: string) => `the ceo wrote a plan for the product and it is ${w} `.repeat(5);
    const cases: [string, string, number][] = [["hello world", "hello world!", 22 / 23], ["abc", "xyz", 0], ["", "", 1],
      [long("great"), long("good"), 0.18285714285714286], ["short", "long", 2 / 9]];
    for (const [a, b, ratio] of cases) expect(similarity(a, b)).toBeCloseTo(ratio, 10);
  });
});
