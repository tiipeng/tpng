import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { de } from "../../../server/src/hq/locales/de.js";
import { setTexts, t } from "../i18n.js";
import { keepOwnWords, ownWords } from "../own-words.js";
import { UiContext, type Ui } from "../state.js";
import type { DecidedMail, ForYou, Situation } from "../types.js";
import { ForYouItem, NeedsList } from "./Decisions.js";

// The cards about mails, rendered without a browser: what they say in each state, in English and in German.

const A = "a".repeat(43);
const B = "b".repeat(43);
let kept: Map<string, string>;

beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
});
afterEach(() => {
  setTexts(null);
  vi.unstubAllGlobals();
});

const waiting = (draft: string): ForYou => ({ title: "Lena: Mail", short: "", since: "Today", parts: [], approval: "1", action: "Mail", from: "Lena", draft,
  mail: { to: "kim@shop.example", subject: "Date", text: "Tuesday suits us.", files: [] } });
const decided = (fields: Partial<DecidedMail>): DecidedMail => ({ id: "1", draft: A, to: "kim@shop.example", subject: "Date", text: "Tuesday suits us.", from: "Lena",
  t: "10:00", state: "sent", why: null, ...fields });
const ui = (for_you: ForYou[], decided_mails: DecidedMail[] = [], more: Partial<Ui> = {}): Ui =>
  ({ situation: { for_you, decided_mails } as unknown as Situation, open: {}, sheet: null, otherAnswers: [], setOtherAnswers: () => undefined, refresh: async () => undefined, ...more }) as unknown as Ui;

/** Renders a component; returns its page and what it is made of, so that a test can press a button. */
function render(body: () => ReactNode, value: Ui): { html: string; tree: ReactElement[] } {
  let made: ReactNode;
  const Shown = (): ReactNode => (made = body());
  const html = renderToStaticMarkup(createElement(UiContext.Provider, { value }, createElement(Shown)));
  const all = (n: ReactNode): ReactElement[] => (Array.isArray(n) ? n.flatMap(all)
    : isValidElement<{ children?: ReactNode }>(n) ? [n, ...all(n.props.children)] : []);
  return { html, tree: all(made) };
}
const cards = (...mails: DecidedMail[]): string => render(NeedsList, ui([], mails)).html;

describe("a mail the founder decided about", () => {
  const CHANGED = "You changed the text. HQ has not kept that version, so it is not shown here.";
  const UNSURE = "HQ has no confirmation, so it may have gone out. Look in your sent mail.";
  const LABELS: [Partial<DecidedMail>, string, string[], string[]][] = [
    [{ state: "sending" }, "Sending started", ["Tuesday suits us."], [CHANGED, UNSURE]],
    [{ state: "sending", text: null }, "Sending started", [CHANGED], [UNSURE]],
    [{ state: "unsure" }, "Send status unknown", ["Tuesday suits us.", UNSURE], [CHANGED]],
    [{ state: "unsure", text: null }, "Send status unknown", [CHANGED, UNSURE], []],
    [{ state: "failed", why: "the provider did not accept it." }, "Not sent", ["Tuesday suits us.", "the provider did not accept it."], [UNSURE]],
    [{ state: "refused" }, "Not allowed", ["Tuesday suits us."], [UNSURE]],
    [{ state: "sent" }, "Sent", ["Tuesday suits us."], [UNSURE, CHANGED]],
  ];
  it.each([["English", (s: string) => s], ["German", (s: string) => (s.startsWith("Tuesday") ? s : de[s])]])("says in %s where it stands, and never more than HQ knows", (language, say) => {
    if (language === "German") setTexts({ locale: "de-DE", texts: de });
    for (const [fields, label, there, not] of LABELS) {
      const html = cards(decided(fields));
      for (const s of [label, ...there]) expect(html).toContain(say(s) ?? "no translation: " + s);
      for (const s of not) expect(html).not.toContain(say(s) ?? "no translation: " + s);
    }
  });

  it("what this device still has counts as not used only where that is known", () => {
    const [unused, open] = ["Not used, kept on this device:", "Kept on this device. Whether it was used is not known here:"];
    keepOwnWords(A, { text: "Wednesday is better.", no: null });
    expect(cards(decided({}))).toContain(unused);
    for (const state of ["sending", "unsure"] as const) {
      const html = cards(decided({ state, text: null }));
      expect(html).toContain(open);
      expect(html).not.toContain(unused);
      expect(html).toContain("Wednesday is better.");
    }
    expect(cards(decided({ text: "Wednesday is better." }))).not.toContain("kept on this device");
    expect(cards(decided({ draft: B }))).not.toContain("Wednesday is better."); // the same number in another company
    expect([de[unused], de[open]]).not.toContain(undefined);
  });
});

describe("the answer to an agent's task", () => {
  const f: ForYou = { title: "Publish the listing", short: "", since: "Today", parts: [], task: "1", from: "Lena (Sales)" };
  const IMAGE = "data:image/jpeg;base64,AAAA";
  /** The open sheet of a card, with what it sent and whether it closed. HQ refuses everything. */
  function sheet(card: ForYou) {
    const post = vi.fn(async (_path: string, _data: unknown) => false);
    const setSheet = vi.fn();
    const value = ui([card], [], { post, setSheet, sheet: { kind: "done", id: "1", text: "Code 4711", image: IMAGE } } as Partial<Ui>);
    const inner = render(() => ForYouItem({ f: card }), value).tree.find((e) => typeof e.type === "function" && e.type.name === "DoneSheet")!;
    return { post, setSheet, ...render(() => (inner.type as (p: unknown) => ReactNode)(inner.props), value) };
  }
  const press = (tree: ReactElement[], word: string) => (tree.find((e) => e.type === "button" && (e.props as { children: ReactNode }).children === word)!.props as { onClick(): void }).onClick();

  it.each([["Done", {}], ["Not possible", { no: true }], ["Ask Lena (Sales)", { question: true }]])("%s takes the image along and keeps the sheet while HQ did not take it", async (word, how) => {
    const { tree, post, setSheet } = sheet(f);
    if (word === "Done") (tree.find((e) => e.type === "form")!.props as { onSubmit(e: unknown): void }).onSubmit({ preventDefault() {} });
    else press(tree, word);
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][1]).toMatchObject({ task: "1", text: "Code 4711", image: IMAGE, ...how });
    await Promise.resolve();
    expect(setSheet).not.toHaveBeenCalled();
  });

  it("names the CEO as the reader while the one who asked is switched off", () => {
    expect(sheet(f).html).toContain("Answer to Lena (Sales)");
    expect(sheet({ ...f, to: "CEO" }).html).toContain("Answer to CEO");
  });

  it("says in German why nothing was sent", () => {
    setTexts({ locale: "de-DE", texts: de });
    expect(t("Your answer is too long, so nothing was sent and the task is still open. Characters too many: 12."))
      .toBe("Deine Antwort ist zu lang. Es wurde nichts gesendet, und die Aufgabe ist noch offen. Zeichen zu viel: 12.");
  });
});

describe("a mail that waits for the founder", () => {
  it("shows only what was written about it, not about one with the same number in another company", () => {
    keepOwnWords(A, { text: "For the first company", no: null });
    expect(render(() => ForYouItem({ f: waiting(A) }), ui([])).html).toContain("For the first company");
    expect(render(() => ForYouItem({ f: waiting(B) }), ui([])).html).not.toContain("For the first company");
    const key = (draft: string) => render(NeedsList, ui([waiting(draft)])).tree.find((e) => e.type === ForYouItem)?.key;
    expect(key(A)).not.toBe(key(B)); // a card that is still open is not taken over for the other one
  });

  it.each([[204, null], [502, "Wednesday is better."]])("after the answer %i to a yes this device keeps %j", async (status, stays) => {
    vi.stubGlobal("document", { createElement: () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, remove() {} }), body: { append() {} } });
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("window", { setTimeout: () => 0 });
    const fetched = vi.fn(async (_path: string, _o: RequestInit) => new Response(null, { status }));
    vi.stubGlobal("fetch", fetched);
    keepOwnWords(A, { text: "Wednesday is better.", no: null });
    const then = vi.fn(); // what is kept when HQ's next word comes
    const send = render(() => ForYouItem({ f: waiting(A) }), ui([], [], { refresh: async () => then(ownWords(A).text) })).tree
      .find((e) => e.type === "button" && (e.props as { children: ReactNode }).children === "Send")!;
    (send.props as { onClick(): void }).onClick();
    await vi.waitFor(() => expect(then).toHaveBeenCalled());
    expect(JSON.parse(String(fetched.mock.calls[0][1].body))).toEqual({ id: "1", draft: A, ok: true, text: "Wednesday is better." });
    expect(then).toHaveBeenCalledExactlyOnceWith(stays);
  });
});

describe("a card that changes while the founder answers it", () => {
  const CHANGED = "This changed while you were answering. Check it again above; your text is still here.";
  const LEFT = "This card is no longer open. What you wrote there:";
  const card = (version?: string, step = "Sign at the NORTH bank."): ForYou => ({ title: "Open the account", short: "", since: "Yesterday", parts: [["Steps", step]], version });
  let sheet: Ui["sheet"];
  const post = vi.fn(async (_path: string, _data: unknown) => true);
  const value = (cards: ForYou[]) => ui(cards, [], { sheet, post, setSheet: (s) => { sheet = typeof s === "function" ? s(sheet) : s; } });
  const part = (cards: ForYou[], f: ForYou, name: string) => render(() => ForYouItem({ f }), value(cards)).tree.find((e) => typeof e.type === "function" && e.type.name === name);
  const form = (cards: ForYou[], f: ForYou) => { const s = part(cards, f, "DoneSheet")!; return render(() => (s.type as (p: unknown) => ReactNode)(s.props), value(cards)); };
  const press = (page: { tree: ReactElement[] }, words: string) =>
    (page.tree.find((e) => e.type === "button" && (e.props as { children: ReactNode }).children === words)!.props as { onClick(): void }).onClick();
  const start = (cards: ForYou[], f: ForYou) => {
    press(render(() => ForYouItem({ f }), value(cards)), "Answer");
    sheet = { ...(sheet as Extract<Ui["sheet"], { kind: "done" }>), text: "Signed, code 4711" };
  };
  beforeEach(() => { sheet = null; post.mockClear(); });

  it("takes no answer until the founder has looked at it again, and keeps what they wrote", async () => {
    const [read, now] = [card("v1"), card("v2", "Sign at the SOUTH bank.")];
    start([read], read);
    expect(form([read], read).html).not.toContain(CHANGED);
    const held = form([now], now);
    expect(held.html).toContain(CHANGED);
    expect(held.html).toContain("Signed, code 4711");
    for (const way of ["Done", "Not possible"]) expect(held.html).not.toContain(">" + way + "<");
    press(held, "I have checked it");
    press(form([now], now), "Not possible");
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]).toMatchObject(["/done", { version: "v2", text: "Signed, code 4711", no: true }]);
    setTexts({ locale: "de-DE", texts: de });
    for (const s of [CHANGED, LEFT, "I have checked it"]) expect(t(s), s).not.toBe(s);
  });

  it("HQ refuses what the page has not read yet: the answer says the version it was started on", async () => {
    const read = card("v1");
    start([read], read);
    press(form([read], read), "Not possible");
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]).toMatchObject(["/done", { version: "v1" }]);
  });

  it("with an HQ that does not say the version it answers as before", () => {
    const read = card();
    start([read], read);
    const again = card();
    expect(form([again], again).html).toContain(">Done<");
    sheet = { ...(sheet as Extract<Ui["sheet"], { kind: "done" }>), version: "v1" }; // HQ went back while the page stayed open
    expect(form([read], read).html).not.toContain(CHANGED);
  });

  it("of two with the same name and day only the chosen one opens its sheet", () => {
    const [a, b] = [card("v1"), card("v2", "Sign at the SOUTH bank.")];
    start([a, b], b);
    expect(part([a, b], a, "DoneSheet")).toBeUndefined();
    expect(part([a, b], b, "DoneSheet")).toBeDefined();
    expect(part([b], b, "DoneSheet"), "the first was answered in another tab").toBeDefined();
  });

  it("never transfers a draft to the remaining namesake after a refresh", () => {
    const a = { ...card("v1"), answerKey: "a" }, b = { ...card("v2"), answerKey: "b" };
    start([a, b], a);
    const keys = render(NeedsList, value([b, a])).tree.filter((e) => e.type === ForYouItem).map((e) => e.key);
    expect(new Set(keys).size).toBe(2);
    expect(part([b, a], a, "DoneSheet")).toBeDefined();
    expect(part([b], b, "DoneSheet")).toBeUndefined();
    expect(render(NeedsList, value([b])).html).toContain("Signed, code 4711");
  });

  it("a delayed confirmation cannot dismiss the next draft", async () => {
    const a = card("v1"), b = { ...card("v2"), since: "Today" };
    let finish!: (ok: boolean) => void;
    const pending = new Promise<boolean>((resolve) => { finish = resolve; });
    post.mockReturnValueOnce(pending);
    start([a, b], a);
    press(form([a, b], a), "Not possible");
    start([b], b);
    const next = sheet;
    finish(true);
    await pending;
    expect(sheet).toBe(next);
  });

  it("still shows the attachment when its card is gone and the reply had no text", () => {
    sheet = { kind: "done", id: "gone", text: "", image: "data:image/png;base64,AA==" };
    const page = render(NeedsList, value([]));
    expect(page.html).toContain(LEFT);
    expect(page.html).toContain("Attached image");
  });

  it("once it is gone the founder can still read what they wrote, until they discard it", () => {
    const read = card("v1");
    start([read], read);
    const left = (cards: ForYou[]) => render(NeedsList, value(cards)).html;
    expect(left([read])).not.toContain(LEFT);
    for (const cards of [[], [{ ...read, title: "Another" }]]) {
      expect(left(cards)).toContain(LEFT);
      expect(left(cards)).toContain("Signed, code 4711");
    }
    sheet = null;
    expect(left([])).not.toContain(LEFT);
  });
});

describe("two requests with the same name", () => {
  const card = (since: string): ForYou => ({ title: "Shop account", short: "", since, parts: [] });
  const [first, second] = [card("Yesterday"), card("Today")];

  it("are two cards; only the chosen one opens its sheet and says which day it is from", async () => {
    const keys = render(NeedsList, ui([first, second])).tree.filter((e) => e.type === ForYouItem).map((e) => e.key);
    expect(new Set(keys).size).toBe(2);
    let sheet: Ui["sheet"] = null;
    const post = vi.fn(async (_path: string, _data: unknown) => true);
    const value = () => ui([first, second], [], { sheet, post, setSheet: (s) => { sheet = typeof s === "function" ? s(sheet) : s; } });
    const answer = render(() => ForYouItem({ f: second }), value()).tree.find((e) => e.type === "button" && (e.props as { children: ReactNode }).children === "Answer")!;
    (answer.props as { onClick(): void }).onClick();
    const sheetIn = (f: ForYou) => render(() => ForYouItem({ f }), value()).tree.find((e) => typeof e.type === "function" && e.type.name === "DoneSheet");
    expect(sheetIn(first)).toBeUndefined();
    const open = sheetIn(second)!;
    const form = render(() => (open.type as (p: unknown) => ReactNode)(open.props), value()).tree.find((e) => e.type === "form")!;
    (form.props as { onSubmit(e: unknown): void }).onSubmit({ preventDefault() {} });
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]).toMatchObject(["/done", { title: "Shop account", since: second.since }]);
  });
});
