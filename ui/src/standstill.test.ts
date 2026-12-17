import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { de } from "../../server/src/hq/locales/de.js";
import { situation } from "./api.js";
import { LiveLine, Sidebar } from "./App.js";
import { setTexts } from "./i18n.js";
import { UiContext, type Ui } from "./state.js";
import type { Situation } from "./types.js";
import { NeedsList } from "./views/Decisions.js";
import { Office } from "./views/Home.js";
import { Settings } from "./views/Settings.js";
import { PersonPage, Team } from "./views/Team.js";
import { Board } from "./views/TeamAreas.js";

// While nobody can work, because the company's service is down, no AI is signed in or the company is paused, Today, Team
// and the settings show nobody at work or about to start, whatever the state files still say; afterwards they show it
// again. From HQ's answer to what the views show, in English and in German.

const DOWN = "The company service is not responding.";
const NO_AI = "No AI is signed in yet";
const RESUMING = "Company paused. When you resume, all overdue posts may go out at once.";
const ORDER = "Plan the posts for the candle workshop";

beforeEach(() => vi.stubGlobal("location", { hash: "" }));
afterEach(() => {
  setTexts(null);
  vi.unstubAllGlobals();
});

type Now = { kind: string; text: string };
/** What HQ's server answers: Lena leads, Jonas has an open order, Ida is switched off. A pause it already puts into `now`. */
const answer = (s: Partial<Situation>, blocks: boolean) => {
  const now = (active: boolean, otherwise: Now): Now => !active ? { kind: "off", text: "switched off" } : s.paused ? { kind: "off", text: "paused" }
    : blocks ? { kind: "go", text: "working since 06:00" } : otherwise;
  const people = [
    { id: "ceo", name: "Lena", title: "Customer mails", active: true, order: null, now: now(true, { kind: "wait", text: "waiting" }) },
    { id: "social", name: "Jonas", title: "Posts", active: true, order: { text: ORDER, done_when: null, since: "05:50", open: true }, now: now(true, { kind: "go", text: "starts the new order shortly" }) },
    { id: "site", name: "Ida", title: "Website", active: false, order: null, now: now(false, { kind: "wait", text: "waiting" }) },
  ];
  return {
    now: "2031-11-14T09:00", founder: "Mara", paused: false, signed_out: false, service_down: null, next_block: null, for_you: [], decided_mails: [], ideas: [],
    requests: [], channel: [], chat: [{ source: "ceo", t: "05:50", day: "2031-11-14", text: "Hi" }], projects: [],
    team: people.map((p) => ({ id: p.id, name: p.name, title: p.title, image: null, active: p.active, working: blocks && p.active, since: blocks && p.active ? "2031-11-14T06:00" : null })),
    tasks: people.map((p) => ({ ...p, image: null, next: { points: [], more: 0, items: [] }, delivered: [] })),
    quota: { percent: 4, reset: "unknown" }, budget: { month: null, spent: 0 }, shell: [], limits: [], deadlines: [], routines: [], config_history: [], update: null, welcome: null,
    fallback: { on: true, active: blocks, ready: ["Codex", "Claude Code"] },
    settings: { preset: "", freedom: {}, week_tokens: 0, token_cap_week: 0, zentrale_languages: [], countries: [] },
    ...s,
  };
};

/** Every view as the founder sees it after HQ's answer. */
const views = async (s: Partial<Situation>, blocks: boolean) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(answer(s, blocks)))));
  const L = (await situation())!;
  const ui = { situation: L, files: {}, open: {}, sheet: null, loadFile: async () => undefined } as unknown as Ui;
  const show = <P extends object>(view: FunctionComponent<P>, props: P, hash = "") => {
    vi.stubGlobal("location", { hash });
    return renderToStaticMarkup(createElement(UiContext.Provider, { value: ui }, createElement(view, props)));
  };
  return { line: show(LiveLine, { ui }), side: show(Sidebar, { ui, ask: () => undefined }), office: show(Office, {}), needs: show(NeedsList, {}), team: show(Team, {}), board: show(Board, { sel: undefined }),
    person: show(PersonPage, { p: L.team[1] }), settings: show(Settings, {}), ai: show(Settings, {}, "#settings/ai") };
};
/** The state on each person's card. */
const cards = (html: string) => [...html.matchAll(/<span class="pcstate( go)?"><i><\/i>([^<]*)<\/span>/g)].map((m) => [Boolean(m[1]), m[2]]);
const company = (html: string) => /<i class="(dot[^"]*)"><\/i> ?([^<]*)</.exec(html)?.slice(1);

describe.each([["English", (s: string) => s], ["German", (s: string) => de[s]]])("who works, in %s", (language, say) => {
  const shown = (...args: Parameters<typeof views>) => {
    if (language === "German") setTexts({ locale: "de-DE", texts: de });
    return views(...args);
  };
  const WORKING = () => say("working since {time}").replace("{time}", "06:00");

  it.each([
    ["the service stopped during a block", { service_down: "stopped" }, true, "Service issue", "Service issue"],
    ["the service is silent", { service_down: "silent" }, true, "Service issue", "Service issue"],
    ["the service never started", { service_down: "not set up" }, false, "Service issue", "Service issue"],
    ["the AI is signed out", { signed_out: true }, false, NO_AI, NO_AI],
    ["the AI signed out during a block", { signed_out: true }, true, NO_AI, NO_AI],
    ["the company is paused during a block", { paused: true }, true, "paused", "Company paused"],
  ] as [string, Partial<Situation>, boolean, string, string][])("shows nobody at work while %s", async (_, s, blocks, why, word) => {
    const v = await shown(s, blocks);
    for (const [name, html] of Object.entries(v)) {
      expect(html, name).not.toContain("06:00");
      expect(html, name).not.toContain('class="st go"');
      expect(html, name).not.toContain(say("starts the new order shortly"));
      expect(html, name).not.toContain(say("Fallback is working now"));
    }
    expect(v.team).toContain(say("{n} working now").replace("{n}", "0"));
    expect(v.side).not.toContain("navlive");
    expect(company(v.side)).toEqual(["dot off", say(word)]);
    expect(cards(v.team)).toEqual([[false, say(why)], [false, say(why)], [false, say("off")]]);
    expect(cards(v.person)).toEqual([[false, say(why)]]);
    // the order stays on the board, without anyone at it
    expect(v.board).toContain(ORDER);
    expect(v.board).not.toContain(`<span class="chip work">`);
    expect(v.office).not.toContain(" live");
    expect(v.needs).not.toContain(say("All done. The company keeps working without you."));
    expect(company(v.settings)).toEqual(["dot off", say(word)]);
  });

  it("names what resuming alone does not solve", async () => {
    expect((await shown({ paused: true, service_down: "stopped" }, true)).needs).toContain(say(DOWN));
    expect((await shown({ paused: true, signed_out: true }, false)).needs).toContain(say(NO_AI));
    expect((await shown({ paused: true }, false)).needs).toContain(`<p class="lbl">${say("Company paused")}</p>`);
  });

  it.each([["nothing open", {}], ["a task open", { for_you: [{ title: "Open the account", short: "", since: "Today", parts: [["Steps", "Sign."]] }] }],
    ["no AI signed in", { signed_out: true }]] as [string, Partial<Situation>][])("says beside Resume once what resuming does, with %s", async (_, s) => {
    const { line, ...v } = await shown({ paused: true, ...s }, false);
    expect(line).toContain(`<span>${say(RESUMING)}</span>`);
    expect(line.includes(`>${say("Resume")}</button>`), "no second button where there was none").toBe(!s.signed_out);
    for (const [name, html] of Object.entries(v)) expect(html, name).not.toContain(say(RESUMING));
    expect((await shown(s, false)).line, "not once it goes on").not.toContain(say(RESUMING));
  });

  it("shows the work again once it goes on", async () => {
    await shown({ service_down: "stopped" }, true);
    const v = await shown({}, true);
    expect(cards(v.team)).toEqual([[true, WORKING()], [true, WORKING()], [false, say("off")]]);
    expect(v.team).toContain(say("{n} working now").replace("{n}", "2"));
    expect(v.office).toContain(say("{names} at work").replace("{names}", "Lena, Jonas"));
    expect(v.office).toContain("face live");
    expect(v.board).toContain('class="st go"');
    expect(v.needs).toContain(say("All done. The company keeps working without you."));
    expect(v.side).toContain('<span class="navlive"><i></i>2</span>');
    for (const html of [v.side, v.settings]) expect(company(html)).toEqual(["dot", say("Company running")]);
    expect(v.ai).toContain(say("Fallback is working now"));
  });
});
