import { afterEach, describe, expect, it } from "vitest";
import { logger, outage, outageOver } from "./log.js";

// Short network gaps stay out of the log; an outage that lasts is logged once an hour and its end once.

const saved = { ...logger };
afterEach(() => Object.assign(logger, saved));

describe("outages", () => {
  it("are logged only once they last, at most hourly, and their end only when they were logged", () => {
    const lines: string[] = [];
    logger.log = (m) => void lines.push(m);
    const min = 60_000;
    outage("x", "X not reachable", 10, 0);
    outage("x", "X not reachable", 10, 5 * min);
    outageOver("x", "X", 6 * min);
    expect(lines).toEqual([]); // a gap of six minutes
    outage("x", "X not reachable", 10, 0);
    outage("x", "X not reachable", 10, 11 * min);
    outage("x", "X not reachable", 10, 30 * min);
    outage("x", "X not reachable", 10, 72 * min);
    outageOver("x", "X", 80 * min);
    expect(lines).toEqual(["X not reachable (for 11 min)", "X not reachable (for 72 min)", "X reachable again after 80 min"]);
  });
});
