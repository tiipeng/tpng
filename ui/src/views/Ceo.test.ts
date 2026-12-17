import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { de } from "../../../server/src/hq/locales/de.js";
import { setTexts } from "../i18n.js";
import { UiContext, type Ui } from "../state.js";
import type { Situation } from "../types.js";
import { Ceo } from "./Ceo.js";

// The CEO's view has no line at the top, so it says itself when nobody can answer: while the company's service is down, no
// AI is signed in or the company is paused, it never shows the CEO at work or writing. In English and in German.

afterEach(() => setTexts(null));

const DOWN = "The company service is not responding.";
const NO_AI = "No AI is signed in yet";
const PAUSED = "Company paused. When you resume, all overdue posts may go out at once.";
const WRITING = "The CEO is writing …";

/** The founder wrote last; the state may still hold a block from before the service stopped. */
const view = (s: Partial<Situation>, working = false, last: "you" | "ceo" = "you"): string => {
  const situation = {
    now: "2031-11-14T09:00", paused: false, signed_out: false, service_down: null, for_you: [], projects: [], updates: [],
    chat: [{ source: last, t: "08:55", day: "2031-11-14", text: "What do you start with?" }],
    team: [{ id: "ceo", name: "Lena", title: "Customer mails", image: null, active: true, working, since: working ? "2031-11-14T06:00" : null }],
    tasks: [{ id: "ceo", now: s.paused ? { kind: "off", text: "paused" } : { kind: working ? "go" : "wait", text: working ? "working since 06:00" : "waiting" },
      next: { points: [], more: 0, items: [] } }],
    ...s,
  };
  const ui = { situation, files: {}, sheet: null, draft: "", unconfirmed: [], loadFile: async () => undefined, refresh: async () => undefined } as unknown as Ui;
  return renderToStaticMarkup(createElement(UiContext.Provider, { value: ui }, createElement(Ceo)));
};
/** The line under the CEO's name, with how it looks ("go" is green). */
const state = (html: string) => /<p class="now (\w+)">([^<]*)<\/p>/.exec(html)?.slice(1);

describe.each([["English", (s: string) => s], ["German", (s: string) => de[s]]])("the CEO's view in %s", (language, say) => {
  const show = (...args: Parameters<typeof view>) => {
    if (language === "German") setTexts({ locale: "de-DE", texts: de });
    return view(...args);
  };

  it.each([["not set up"], ["stopped"], ["silent"]] as const)("says the service is %s instead of showing a block that stayed in the state", (service_down) => {
    const html = show({ service_down }, true);
    expect(state(html)).toEqual(["off", say(DOWN)]);
    expect(html).not.toContain("06:00");
    expect(html).not.toContain('class="st go"');
    expect(html).not.toContain(say(WRITING));
    expect(html).toContain(`<p class="day">${say(DOWN)}</p>`);
  });

  it("says no AI is signed in instead of an answer on its way", () => {
    const html = show({ signed_out: true });
    expect(state(html)).toEqual(["off", say(NO_AI)]);
    expect(html).not.toContain(say(WRITING));
    expect(html).toContain(`<p class="day">${say(NO_AI)}</p>`);
  });

  it("a paused company does not write either", () => {
    const html = show({ paused: true });
    expect(state(html)).toEqual(["off", say("paused")]);
    expect(html).not.toContain(say(WRITING));
    expect(html).toContain(`<p class="day">${say(PAUSED)}</p>`);
  });

  it.each([["wrote last", {}, "you"], ["was answered", {}, "ceo"], ["wrote without an AI", { signed_out: true }, "you"], ["was answered without an AI", { signed_out: true }, "ceo"]] as const)(
    "says once what resuming does when the founder %s", (_, s, last) => {
      expect(show({ paused: true, ...s }, false, last).split(say(PAUSED))).toHaveLength(2);
    });

  it("leaves a paused company without its service to the service's own line", () => {
    const html = show({ paused: true, service_down: "stopped" });
    expect(html).toContain(`<p class="day">${say(DOWN)}</p>`);
    expect(html).not.toContain(say(PAUSED));
  });

  it("shows work and the answer on its way while it runs", () => {
    const html = show({}, true);
    expect(state(html)).toEqual(["go", say("working since {time}").replace("{time}", "06:00")]);
    expect(html).toContain('class="st go"');
    expect(html).toContain(say(WRITING));
    for (const s of [DOWN, NO_AI, PAUSED]) expect(html).not.toContain(say(s));
  });

  it("adds nothing to a conversation the CEO has answered", () => {
    const html = show({ service_down: "stopped" }, false, "ceo");
    expect(html).not.toContain(say(WRITING));
    expect(html).not.toContain(`<p class="day">${say(DOWN)}</p>`);
  });
});
