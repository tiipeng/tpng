import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, isoLocal, paths, writeJson } from "@avs/core";
import { join } from "node:path";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { state as ceoState } from "../ceo/settings.js";
import { ceoSection } from "../units/overview.js";
import { recordOutside } from "../units/outside.js";
import { channelEffort, channelLine, channelOf } from "./channels.js";
import { askFounder } from "./founder-tasks.js";
import { settings } from "../units/settings.js";

// The CEO sees where the effort of the week went: what reached humans per channel and how often the founder was needed.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

describe("effort by channel", () => {
  it("names the channel by the site, mail or other", () => {
    expect(channelOf({ time: "", who: "x", text: "Reported: gig live (https://www.market.example/me/gig)" })).toBe("market");
    expect(channelOf({ time: "", who: "x", text: "Reported: replied to a reader" })).toBe("other");
  });

  it("shows actions and the founder's help per channel in the CEO's block", () => {
    recordOutside("Lena (Sales)", "Reported: listing published (https://www.market.example/me/gig)", "public");
    recordOutside("Jonas (Marketing)", "Reported: answered a question (https://social.example/p/1)", "reply");
    recordOutside("Jonas (Marketing)", "Reported: answered another (https://social.example/p/2)", "reply");
    recordOutside("Jonas (Marketing)", "Reported: draft saved (https://social.example/p/3)", "entry");
    const now = isoLocal(new Date());
    writeJson(join(paths.state, "handoffs.json"), {
      a: { id: "a", who: "sales", label: "Lena (Sales)", reason: "Finish the Market check in the open tab", url: "", time: now, status: "expired" },
      b: { id: "b", who: "sales", label: "Lena (Sales)", reason: "Market ID check", url: "", time: now, status: "done" },
      old: { id: "old", who: "sales", label: "Lena (Sales)", reason: "Market", url: "", time: isoLocal(addDays(new Date(), -9)), status: "done" },
    });
    askFounder("sales", "Lena (Sales)", { title: "Approve the market gallery", why: "Needs a human.", link: "", steps: ["Click"],
      prepared: [], done_when: "Gallery saved" });
    const [, bs] = settings();
    const line = channelLine(["sales", "marketing"], bs);
    expect(line).toContain("market: 1 actions reaching humans, founder needed 3 times (1 live links expired unused)");
    expect(line).toContain("social: 2 actions reaching humans, founder needed 0 times");
    expect(line).toContain("Blocks: CEO 0, Lena (Sales) 0");
    expect(ceoSection(ceoState())).toContain("Last 7 days by channel");
    expect(channelEffort()[0]).toEqual({ channel: "market", actions: 1, needed: 3, expired: 1 }); // the Zentrale shows the same
  });
});
