import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { de } from "../../server/src/hq/locales/de.js";
import { LiveLine } from "./App.js";
import { setTexts } from "./i18n.js";
import { UiContext, type Ui } from "./state.js";
import type { Situation } from "./types.js";
import { NeedsList } from "./views/Decisions.js";
import { Office } from "./views/Home.js";

// The first hour after the setup: the line at the top of every view, Today's office and "Nothing needs you" never say the
// team works, that the CEO reads a message shortly or that the company keeps working, while the company's service does
// not run. In English and in German.

afterEach(() => setTexts(null));

const DOWN = "The company service is not responding.";
/** A new company: the founder wrote to Lena; the state may still hold a block from before the service stopped. */
const ui = (service_down: Situation["service_down"], working = false): Ui => ({
  situation: {
    now: "2031-11-14T09:00", for_you: [], decided_mails: [], ideas: [], paused: false, signed_out: false, service_down, next_block: null, channel: [],
    chat: [{ source: "ceo", t: "08:50", day: "2031-11-14", text: "Hi" }, { source: "you", t: "08:55", day: "2031-11-14", text: "What do you start with?" }],
    team: [{ id: "ceo", name: "Lena", title: "Customer mails", image: "fox", active: true, working, since: working ? "2031-11-14T06:00" : null }],
    tasks: [{ id: "ceo", now: { kind: working ? "go" : "wait", text: working ? "working since 06:00" : "waiting" }, order: null, delivered: [] }],
  } as unknown as Situation,
  go: () => undefined, openPerson: () => undefined, post: async () => true,
}) as unknown as Ui;
const top = (u: Ui) => renderToStaticMarkup(createElement(LiveLine, { ui: u }));
const office = (u: Ui) => renderToStaticMarkup(createElement(UiContext.Provider, { value: u }, createElement(Office)));
const needs = (u: Ui) => renderToStaticMarkup(createElement(UiContext.Provider, { value: u }, createElement(NeedsList)));

describe("HQ while the company's service does not run", () => {
  it.each([["English", (s: string) => s], ["German", (s: string) => de[s]]])("says so in %s instead of promising work", (language, say) => {
    if (language === "German") setTexts({ locale: "de-DE", texts: de });
    for (const why of ["not set up", "stopped"] as const) {
      expect(top(ui(why))).toContain(say(DOWN));
      expect(office(ui(why))).toContain(say(DOWN));
      expect(office(ui(why))).not.toContain(say("The CEO reads your message shortly."));
      expect(needs(ui(why))).toContain(say(DOWN));
      expect(needs(ui(why))).not.toContain(say("All done. The company keeps working without you."));
    }
    // a block left in the state of a silent service is not work going on
    expect(top(ui("silent", true))).toContain(say(DOWN));
    expect(top(ui("silent", true))).not.toContain("06:00");
    expect(office(ui("silent", true))).toContain(say(DOWN));
    expect(office(ui("silent", true))).not.toContain(say("{names} at work").replace("{names}", "Lena"));
  });

  it("says nothing new while it runs", () => {
    expect(top(ui(null))).toBe("");
    expect(office(ui(null))).toContain("The CEO reads your message shortly.");
    expect(office(ui(null))).not.toContain(DOWN);
    expect(needs(ui(null))).toContain("All done. The company keeps working without you.");
    expect(top(ui(null, true))).toContain("Lena is working since 06:00");
  });
});
