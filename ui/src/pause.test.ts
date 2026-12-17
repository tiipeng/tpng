import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { de } from "../../server/src/hq/locales/de.js";
import { App, LiveLine } from "./App.js";
import { setTexts } from "./i18n.js";
import type { Ui } from "./state.js";

// Before the founder pauses, the question says what the pause does to the agents and that posts which come due in it can
// all go out at the resume, which asks nothing more. HQ's page does not know of scheduled posts: the sentence holds
// whatever the page knows, and names no number and no post. In English and in German.

vi.mock("./toast.js", () => ({ toast: () => undefined })); // it needs a page

// App runs without a browser: its state lives here, and its effects run once, when it opens
const hooks = vi.hoisted(() => ({ kept: [] as unknown[], at: 0, effects: [] as (() => void)[] }));
vi.mock("react", async (real) => {
  const keep = (first: unknown) => {
    const i = hooks.at++;
    if (!(i in hooks.kept)) hooks.kept[i] = typeof first === "function" ? (first as () => unknown)() : first;
    return i;
  };
  return { ...(await real<object>()),
    useState: (first: unknown) => {
      const i = keep(first);
      return [hooks.kept[i], (v: unknown) => { hooks.kept[i] = typeof v === "function" ? (v as (now: unknown) => unknown)(hooks.kept[i]) : v; }];
    },
    useRef: (first: unknown) => hooks.kept[keep({ current: first })],
    useCallback: (f: unknown) => f,
    useMemo: (f: () => unknown) => f(),
    useEffect: (f: () => void) => { const i = hooks.at++; if (!(i in hooks.kept)) { hooks.kept[i] = true; hooks.effects.push(f); } } };
});

const AGENTS = "The team stops. A delivery already in progress can still finish.";
const POSTS = "When you resume, all overdue posts may go out at once.";
const online = { nr: "4", platform: "threads", text: "Our candles are back.", t: "08:00", by: null, link: null, image: null, numbers: null };

let sent: string[];
let hq: "up" | "down" | "in another folder";
beforeEach(() => {
  vi.useFakeTimers();
  [sent, hq] = [[], "up"];
  const page = { addEventListener() {}, removeEventListener() {}, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) };
  for (const [name, value] of Object.entries({ window: page, location: { hash: "#home" }, document: { documentElement: {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } })) vi.stubGlobal(name, value);
});
afterEach(() => {
  setTexts(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The open page after HQ's first answer; what it sends is only noted down. */
const opened = async (s: object = {}, language = "English") => {
  Object.assign(hooks, { kept: [], at: 0, effects: [] });
  vi.stubGlobal("fetch", async (path: string, o?: RequestInit) => {
    if (o?.method === "POST") {
      sent.push(path);
      return new Response(null, { status: 204 });
    }
    if (hq === "down") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ now: "2031-11-14T09:00", folder: hq === "up" ? "first" : "copy", paused: false, signed_out: false, service_down: null,
      for_you: [], tasks: [], posts: [], texts: language === "German" ? { locale: "de-DE", texts: de } : null,
      team: [{ id: "ceo", name: "Lena", title: "Customer mails", image: null, active: true, working: true, since: "2031-11-14T06:00" }], ...s }));
  });
  const parts = (n: ReactNode): ReactElement<{ children?: ReactNode }>[] => (Array.isArray(n) ? n.flatMap(parts)
    : isValidElement<{ children?: ReactNode }>(n) ? [n, ...parts(n.props.children)] : []);
  const shown = () => { hooks.at = 0; return parts(App()); };
  shown();
  hooks.effects.splice(0).forEach((f) => f());
  await vi.advanceTimersByTimeAsync(0);
  const line = () => shown().find((e) => e.type === LiveLine)!.props as { ui: Ui; offline: boolean; otherFolder: boolean };
  const question = () => shown().find((e) => (e.props as { role?: string }).role === "alertdialog");
  return { line, question, text: () => renderToStaticMarkup(parts(question()).find((e) => e.type === "p")!).replace(/<[^>]+>/g, "").replaceAll("&quot;", "\""),
    press: async (label: string, where: ReactNode = question()) => {
      (parts(where).find((e) => e.type === "button" && e.props.children === label)!.props as { onClick(): void }).onClick();
      await vi.advanceTimersByTimeAsync(0);
    } };
};

describe.each([["English", (s: string) => s], ["German", (s: string) => de[s]]])("the question before a pause, in %s", (language, say) => {
  const whole = () => [say("Pause everything?"), say(AGENTS), say(POSTS)].join(" ");

  it.each([["at work", {}], ["with nobody at work", { team: [] }], ["with a post online", { posts: [online] }], ["without an AI", { signed_out: true }],
    ["without its service", { service_down: "stopped" }], ["from an HQ that names no posts", { posts: undefined }]])("says the same for a company %s", async (_, s) => {
    const page = await opened(s, language);
    expect(page.question()).toBeUndefined();
    page.line().ui.askPause();
    expect(page.text()).toBe(whole());
    expect(page.text()).not.toMatch(/\d/);
  });

  it.each(["down", "in another folder"] as const)("says the same when the page is old because HQ is %s", async (now) => {
    const page = await opened({}, language);
    hq = now;
    await vi.advanceTimersByTimeAsync(35_000);
    expect([page.line().offline, page.line().otherFolder]).toEqual([now === "down", now === "in another folder"]);
    page.line().ui.askPause();
    expect(page.text()).toBe(whole());
  });

  it("Cancel closes it and sends nothing", async () => {
    const page = await opened({}, language);
    page.line().ui.askPause();
    await page.press(say("Cancel"));
    expect([page.question(), sent]).toEqual([undefined, []]);
  });

  it("Pause sends one pause and closes it", async () => {
    const page = await opened({}, language);
    page.line().ui.askPause();
    expect(sent).toEqual([]);
    await page.press(say("Pause"));
    expect([page.question(), sent]).toEqual([undefined, ["/pause"]]);
  });

  it("Resume goes on at once and asks nothing", async () => {
    const page = await opened({ paused: true }, language);
    await page.press(say("Resume"), LiveLine(page.line()));
    expect([page.question(), sent]).toEqual([undefined, ["/resume"]]);
  });
});
