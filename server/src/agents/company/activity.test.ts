import { describe, expect, it } from "vitest";
import { activity, activityText, wakeCapHours, wakeDue } from "./activity.js";

// How busy the company is: the founder caps the pause agents with a wake-up call choose after their block.

const at = (h: number, m = 0) => new Date(2031, 10, 15, h, m);
const iso = (d: Date) => d.toISOString();

describe("activity of the company", () => {
  it("without a level or with an unknown one the agents choose their pause themselves", () => {
    for (const c of [{}, { activity: "busy" }, { activity: "toString" }]) {
      expect(activity(c)).toBe("calm");
      expect(wakeCapHours(c)).toBeNull();
      expect(activityText(c)).toBe("");
    }
    // a block that ended at 9:00 and chose to sleep until tomorrow stays asleep
    expect(wakeDue({}, iso(at(23)), iso(at(9)), at(15))).toBe(false);
  });

  it("active wakes two hours after the last block, full after half an hour, whatever the agent chose", () => {
    const tomorrow = iso(new Date(2031, 10, 16, 9));
    expect(wakeDue({ activity: "active" }, tomorrow, iso(at(9)), at(10, 59))).toBe(false);
    expect(wakeDue({ activity: "active" }, tomorrow, iso(at(9)), at(11))).toBe(true);
    expect(wakeDue({ activity: "full" }, tomorrow, iso(at(9)), at(9, 29))).toBe(false);
    expect(wakeDue({ activity: "full" }, tomorrow, iso(at(9)), at(9, 30))).toBe(true);
    // an earlier time the agent chose still counts, and so does an agent that never worked
    expect(wakeDue({ activity: "active" }, iso(at(9, 15)), iso(at(9)), at(9, 20))).toBe(true);
    expect(wakeDue({ activity: "active" }, undefined, undefined, at(9))).toBe(true);
    // without a recorded end of block the cap cannot count
    expect(wakeDue({ activity: "full" }, tomorrow, undefined, at(15))).toBe(false);
  });

  it("a wake-up call that ended waiting rests until the agent's own time, whatever the level", () => {
    const tomorrow = iso(new Date(2031, 10, 16, 9));
    expect(wakeDue({ activity: "full" }, tomorrow, iso(at(9)), at(12), true)).toBe(false);
    expect(wakeDue({ activity: "full" }, iso(at(11)), iso(at(9)), at(12), true)).toBe(true);
    expect(wakeDue({ activity: "full" }, undefined, iso(at(9)), at(12), true)).toBe(true);
  });

  it("the agents learn the pause", () => {
    expect(activityText({ activity: "active" })).toContain("at the latest 2 hours after your block");
    expect(activityText({ activity: "full" })).toContain("at the latest 30 minutes after your block");
    expect(activityText({ activity: "full" })).toContain("answer waiting: then you rest until your own time");
  });
});
