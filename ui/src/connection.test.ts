import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { de } from "../../server/src/hq/locales/de.js";
import { situation } from "./api.js";
import { App, LiveLine } from "./App.js";
import { setTexts } from "./i18n.js";
import type { Ui } from "./state.js";
import type { Situation } from "./types.js";

// HQ is gone while the page stays open: the line at the top says that the page shows the last known state and that what the
// founder enters is not confirmed, instead of showing the team at work. HQ that takes a request and stays silent counts as
// gone too. One missed answer alone says nothing yet: the device may just have woken up, or HQ may be busy. In English and in
// German.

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

afterEach(() => {
  setTexts(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LOST = "HQ is not answering. You see how things stood at {time}. What you enter counts only once HQ confirms it.";
const company = (s: Partial<Situation> = {}) => ({ now: "2031-11-14T09:00", paused: false, signed_out: false, service_down: null, for_you: [],
  team: [{ id: "ceo", name: "Lena", title: "Customer mails", image: null, active: true, working: true, since: "2031-11-14T06:00" }], ...s }) as unknown as Situation;
const line = (offline: boolean, s?: Partial<Situation>) =>
  renderToStaticMarkup(createElement(LiveLine, { ui: { situation: company(s) } as unknown as Ui, offline }));

describe.each([["English", (s: string) => s], ["German", (s: string) => de[s]]])("the line at the top in %s", (language, say) => {
  it.each([["at work", {}], ["paused", { paused: true }], ["without an AI", { signed_out: true }], ["without its service", { service_down: "stopped" }]] as const)(
    "says HQ is gone and how old the page is, whatever HQ said last (%s)", (_, s) => {
      if (language === "German") setTexts({ locale: "de-DE", texts: de });
      const html = line(true, s);
      expect(html).toContain(say(LOST)?.replace("{time}", "09:00"));
      expect(html, "read aloud when it appears").toContain('role="alert"');
      for (const last of ["{name} is working since {time}", "Company paused", "The company service is not responding."])
        expect(html).not.toContain(say(last).replace("{name}", "Lena").replace("{time}", "06:00"));
    });

  it("shows the work again once HQ answers", () => {
    if (language === "German") setTexts({ locale: "de-DE", texts: de });
    expect(line(false)).toContain(say("{name} is working since {time}").replace("{name}", "Lena").replace("{time}", "06:00"));
    expect(line(false)).not.toContain('role="alert"');
  });
});

describe("asking HQ for the situation", () => {
  it("can still open HQ when the browser has no AbortSignal.timeout", async () => {
    vi.stubGlobal("AbortSignal", {});
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(company())));
    expect((await situation())?.now).toBe(company().now);
  });

  it("gives up on an HQ that stays silent, before the page asks again after 30 seconds", async () => {
    const clock = new AbortController();
    const limit = vi.spyOn(AbortSignal, "timeout").mockReturnValue(clock.signal);
    vi.stubGlobal("fetch", (_: string, { signal }: RequestInit) => new Promise((_, fail) => {
      if (!signal) return fail(new Error("nothing ends this request"));
      signal.addEventListener("abort", () => fail(signal.reason as Error));
    }));
    const asked = situation();
    clock.abort(new DOMException("", "TimeoutError"));
    await expect(asked).rejects.toThrow(expect.objectContaining({ name: "TimeoutError" }) as Error);
    expect(limit.mock.calls[0][0]).toBeLessThan(30_000);
  });

  it("an old answer that arrives after a newer one does not bring the old state back", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    const answers: ((s: Situation) => void)[] = [];
    vi.stubGlobal("fetch", () => new Promise((ok) => answers.push((s) => ok(new Response(JSON.stringify(s))))));
    const [first, second] = [situation(), situation()];
    answers[1](company({ now: "2031-11-14T09:01" }));
    expect((await second)?.now).toBe("2031-11-14T09:01");
    answers[0](company());
    expect((await first)?.now).toBe("2031-11-14T09:01");
  });
});

describe("the open page", () => {
  type Ask = { answer(): void; miss(): void };
  /** The page after its first answer. HQ answers a request when the test says so, or at once while `up` is true or false. */
  const opened = async () => {
    vi.useFakeTimers();
    Object.assign(hooks, { kept: [], at: 0, effects: [] });
    const page = { addEventListener() {}, removeEventListener() {}, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) };
    for (const [name, value] of Object.entries({ window: page, location: { hash: "#home" }, document: { documentElement: {} },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } })) vi.stubGlobal(name, value);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const clock = new AbortController();
      setTimeout(() => clock.abort(new DOMException("", "TimeoutError")), ms);
      return clock.signal;
    });
    const hq = { folder: "first" as string | null | undefined, up: true as boolean | null, asked: [] as Ask[], open: 0, most: 0 };
    vi.stubGlobal("fetch", (_: string, { signal }: RequestInit) => new Promise((ok, fail) => {
      hq.most = Math.max(hq.most, ++hq.open);
      const ask: Ask = { answer: () => ok(new Response(JSON.stringify(company({ folder: hq.folder, studio: hq.folder ?? "unnamed" })))), miss: () => fail(new TypeError("Failed to fetch")) };
      signal?.addEventListener("abort", () => fail(signal.reason as Error));
      hq.asked.push(ask);
      if (hq.up !== null) (hq.up ? ask.answer : ask.miss)();
    }).finally(() => hq.open--));
    const line = () => {
      hooks.at = 0;
      const parts = (n: ReactNode): ReactElement[] => (Array.isArray(n) ? n.flatMap(parts)
        : isValidElement<{ children?: ReactNode }>(n) ? [n, ...parts(n.props.children)] : []);
      return parts(App()).find((e) => e.type === LiveLine)?.props as { ui: Ui; offline: boolean; otherFolder?: boolean };
    };
    line();
    hooks.effects.splice(0).forEach((f) => f());
    await vi.advanceTimersByTimeAsync(0);
    expect(line().offline, "connected").toBe(false);
    return { hq, line, offline: () => line().offline, refresh: () => void line().ui.refresh() };
  };

  it.each(["copy", null, undefined])("keeps the original company in view when HQ answers with folder %s", async (folder) => {
    const { hq, line } = await opened();
    hq.folder = folder;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(line().otherFolder).toBe(true);
    const warning = () => renderToStaticMarkup(createElement(LiveLine, line()));
    const message = "HQ is using a different folder or cannot find this one. This page still shows the original company. Copy your text before reloading.";
    expect(warning()).toContain(message);
    setTexts({ locale: "de-DE", texts: de });
    expect(warning()).toContain(de[message]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect([line().offline, line().otherFolder, line().ui.situation.studio, hq.asked.length]).toEqual([false, true, "first", 2]);
    hq.folder = "first";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warning()).not.toContain('role="alert"');
  });

  it("distinguishes a changed folder from a lost connection in either order", async () => {
    const { hq, line } = await opened();
    hq.up = false;
    await vi.advanceTimersByTimeAsync(35_000);
    expect(line().offline).toBe(true);
    hq.up = true;
    hq.folder = "copy";
    await vi.advanceTimersByTimeAsync(5000);
    expect([line().offline, line().otherFolder]).toEqual([false, true]);
    hq.up = false;
    await vi.advanceTimersByTimeAsync(25_000);
    expect([line().offline, line().otherFolder]).toEqual([true, false]);
  });

  it("a device whose network comes back seconds after it woke up gets no alarm", async () => {
    const { hq, offline } = await opened();
    hq.up = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect([hq.asked.length, offline()]).toEqual([2, false]);
    hq.up = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect([hq.asked.length, offline()], "asked again").toEqual([3, false]);
  });

  it("says HQ is gone once the next request misses too, and takes it back seconds after HQ answers", async () => {
    const { hq, offline } = await opened();
    hq.up = false;
    await vi.advanceTimersByTimeAsync(35_000);
    expect(offline()).toBe(true);
    hq.up = true;
    await vi.advanceTimersByTimeAsync(5000);
    const { length } = hq.asked;
    expect(offline()).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(hq.asked.length, "back to every 30 seconds").toBe(length);
  });

  it("an HQ that is busy for 20 seconds gets no alarm", async () => {
    const { hq, offline } = await opened();
    hq.up = null;
    await vi.advanceTimersByTimeAsync(50_000); // asked at 30 seconds
    expect(offline()).toBe(false);
    hq.asked.forEach((x) => x.answer());
    await vi.advanceTimersByTimeAsync(5000);
    expect(offline()).toBe(false);
  });

  it.each([["does not listen", false], ["stays silent", null]] as const)("says so in the conversation too, which asks every 4 seconds, when HQ %s", async (_, up) => {
    const { hq, offline, refresh } = await opened();
    hq.up = up;
    const waiting = setInterval(refresh, 4000);
    await vi.advanceTimersByTimeAsync(45_000);
    clearInterval(waiting);
    expect(offline()).toBe(true);
    expect(hq.most, "a browser keeps six connections, and the founder's own messages need one").toBeLessThan(6);
  });

  it("requests that were under way together count as one miss", async () => {
    const { hq, offline, refresh } = await opened();
    hq.up = null;
    for (let i = 0; i < 3; i++) refresh();
    hq.asked.forEach((x) => x.miss());
    await vi.advanceTimersByTimeAsync(0);
    expect(offline()).toBe(false);
  });

  it("only the newest answer counts, and an older one after a newer miss is followed by another request", async () => {
    const { hq, offline, refresh } = await opened();
    hq.up = null;
    refresh();
    refresh();
    hq.asked[2].answer();
    await vi.advanceTimersByTimeAsync(0);
    hq.asked[1].miss();
    await vi.advanceTimersByTimeAsync(5000);
    expect([hq.asked.length, offline()], "late miss").toEqual([3, false]);
    refresh();
    refresh();
    hq.asked[4].miss();
    await vi.advanceTimersByTimeAsync(0);
    hq.asked[3].answer();
    await vi.advanceTimersByTimeAsync(5000);
    expect([hq.asked.length, offline()], "late answer").toEqual([6, false]);
  });
});
