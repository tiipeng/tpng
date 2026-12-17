import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { de } from "../../server/src/hq/locales/de.js";
import { send } from "./api.js";
import { Palette, postAndRefresh } from "./App.js";
import { setTexts, t } from "./i18n.js";
import { TooLong } from "./parts.js";
import { UiContext, type Ui } from "./state.js";
import type { Situation } from "./types.js";
import { Ceo } from "./views/Ceo.js";

// What the founder writes to the CEO in the palette (⌘K), without a browser. The palette closes at once, so when HQ does
// not confirm the message, the conversation keeps it with a note. Nothing goes out again unless the founder sends it.

vi.mock("./toast.js", () => ({ toast: () => undefined })); // it needs a page

const BANK = "Call the bank about the loan";
let ui: Ui;
let happened: string[];
let atHq: string[];
/** What the network does with the next message; held ones wait for the test. */
let network: (text: string) => Promise<Response>;

const kept = async (text: string): Promise<Response> => { atHq.push(text); return new Response("ok"); };
const dropped = (): Promise<Response> => Promise.reject(new TypeError("Failed to fetch"));
const settle = () => new Promise((r) => setTimeout(r, 10));

beforeEach(() => {
  happened = [];
  atHq = [];
  network = kept;
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal("fetch", (_: string, r: { body: string }) => {
    const { text } = JSON.parse(r.body) as { text: string };
    happened.push("post " + text);
    return network(text);
  });
  ui = { situation: { chat: [], team: [], tasks: [], projects: [] } as unknown as Situation, open: {}, files: {}, draft: "", unconfirmed: [],
    setDraft: (v: string | ((now: string) => string)) => { ui.draft = typeof v === "function" ? v(ui.draft) : v; },
    setUnconfirmed: (change: (now: string[]) => string[]) => { ui.unconfirmed = change(ui.unconfirmed); },
    go: (view: string) => happened.push("go " + view), post: send, refresh: vi.fn(async () => undefined), loadFile: async () => undefined } as unknown as Ui;
});
afterEach(() => {
  setTexts(null);
  vi.unstubAllGlobals();
});

const parts = (n: ReactNode): ReactElement<Record<string, unknown>>[] => (Array.isArray(n) ? n.flatMap(parts)
  : isValidElement<{ children?: ReactNode }>(n) ? [n as ReactElement<Record<string, unknown>>, ...parts(n.props.children)] : []);
/** Runs a component's body and returns what it is made of, without rendering the rest of the page beneath it. */
function shown(body: () => ReactNode) {
  let made: ReactNode;
  renderToStaticMarkup(createElement(UiContext.Provider, { value: ui }, createElement(() => { made = body(); return null; })));
  return parts(made);
}
/** Opens the palette, types and presses a key in it. */
function inPalette(words: string, key: string, fromResult = false, isComposing = false) {
  let typed = false;
  const made = shown(() => {
    const all = Palette({ ui, close: () => happened.push("close") });
    if (!typed) {
      typed = true;
      (parts(all).find((e) => e.type === "input")!.props.onChange as (e: unknown) => void)({ target: { value: words } });
    }
    return all;
  });
  const e = { key, active: made.find((x) => x.type === "input")!.props["aria-activedescendant"], reason: made.find((x) => x.type === TooLong), nativeEvent: { isComposing }, prevented: false, stopped: false, preventDefault() { e.prevented = true; }, stopPropagation() { e.stopped = true; } };
  const press = (node: ReactElement<Record<string, unknown>>) => (node.props.onKeyDown as ((event: unknown) => void) | undefined)?.(e);
  press(made.find((x) => fromResult ? x.props.role === "option" : x.type === "input")!);
  if (!e.stopped) press(made.find((x) => x.props.role === "dialog")!);
  return e;
}
/** The conversation as it stands now: its notes, its buttons and its Send. */
function conversation(takeFirst = false) {
  const talk = shown(() => Ceo()).find((e) => (e.type as { name?: string }).name === "Conversation")!;
  const all = shown(() => {
    const body = (talk.type as () => ReactNode)();
    if (takeFirst && !ui.draft) { // run the button inside the render so its local state survives
      const put = parts(body).find((e) => e.type === "button" && e.props.children === "Put in the field")!;
      (put.props.onClick as () => void)();
    }
    return body;
  });
  const button = (label: string) => all.find((e) => e.type === "button" && e.props.children === label)?.props as { disabled?: boolean; onClick(): void } | undefined;
  return { notes: all.filter((e) => e.type === "p" && e.props.role === "status").map((e) => e.props.children), button,
    send: () => (all.find((e) => e.type === "form")!.props.onSubmit as (e: unknown) => void)({ preventDefault() {} }) };
}
const note = (text: string) => `HQ has not confirmed “${text}”. Check in the conversation above whether it arrived before you send it again.`;

it("Enter closes the palette, sends once and goes to the conversation; confirmed, nothing is left over", async () => {
  expect(inPalette(BANK, "Enter").prevented).toBe(true);
  expect(happened, "all at once, so a second Enter finds no palette").toEqual(["close", "post " + BANK, "go ceo"]);
  await settle();
  expect([atHq, ui.unconfirmed, ui.draft, conversation().notes]).toEqual([[BANK], [], "", []]);
});

it("a message longer than HQ takes keeps the palette open with the reason and sends nothing; one character less goes out whole", async () => {
  setTexts({ locale: "de-DE", texts: de });
  const said = "Diese Nachricht ist zu lang zum Senden. Das HQ nimmt höchstens 4000 Zeichen auf einmal an, die Pfade angehängter Dateien zählen mit.";
  for (const text of ["x".repeat(4001), "x".repeat(3999) + "👍"]) {
    const { reason, active } = inPalette(` ${text} `, "Enter");
    expect([happened, ui.unconfirmed, ui.draft]).toEqual([[], [], ""]);
    expect(active, "empty results have no active option").toBeUndefined();
    const markup = renderToStaticMarkup(reason!);
    expect(markup).toContain(said);
    expect(markup).toContain("Zeichen zu viel: 1<");
  }
  expect(t("This message is too long to send. HQ takes at most 4000 characters at once, including the paths of attached files."), "HQ's own refusal").toBe(said);
  const text = "x".repeat(3998) + "👍";
  expect(inPalette(` ${text} `, "Enter").reason).toBeUndefined();
  await settle();
  expect([happened, atHq]).toEqual([["close", "post " + text, "go ceo"], [text]]);
});

it("Escape closes the palette and sends nothing", async () => {
  inPalette(BANK, "Escape");
  await settle();
  expect([happened, ui.unconfirmed]).toEqual([["close"], []]);
});

it("Escape from a result closes only the palette and leaves the current draft alone", () => {
  ui.draft = "A different draft";
  expect(inPalette(BANK, "Escape", true).stopped).toBe(true);
  expect([happened, ui.draft, atHq]).toEqual([["close"], "A different draft", []]);
});

it("Enter and Escape during text composition leave the palette and the message alone", () => {
  for (const key of ["Enter", "Escape"]) inPalette(BANK, key, false, true);
  expect(happened).toEqual([]);
  expect(atHq).toEqual([]);
});

describe.each([
  ["never reaches HQ", dropped, 0],
  ["is refused by HQ", async () => new Response("", { status: 400 }), 0],
  ["is kept by HQ, but the answer is lost", async (text: string) => { await kept(text); return dropped(); }, 1],
] as const)("a message from the palette that %s", (_, fails, arrived) => {
  it("stays in the conversation as not confirmed and goes out again only by hand", async () => {
    network = fails;
    inPalette(BANK, "Enter");
    await settle();
    expect(conversation().notes).toEqual([note(BANK)]);
    expect([happened.filter((x) => x.startsWith("post")).length, atHq.length], "nobody sent it again").toEqual([1, arrived]);

    network = kept;
    const form = conversation(true);
    expect([ui.draft, ui.unconfirmed, atHq.length], "only put there, not sent").toEqual([BANK, [], arrived]);
    form.send();
    expect(happened.filter((x) => x.startsWith("post")), "Enter cannot send it again").toHaveLength(1);
    form.button("Refresh")!.onClick();
    expect(ui.refresh).toHaveBeenCalledOnce();
    form.button("Try again")!.onClick();
    await settle();
    expect([ui.draft, atHq.length]).toEqual(["", arrived + 1]);
  });
});

it("an answer after the palette closed leaves alone what is written or on its way in the conversation", async () => {
  const answer: Record<string, (how: typeof kept) => void> = {};
  network = (text) => new Promise((r) => (answer[text] = (how) => r(how(text))));
  ui.draft = "Check the offer for the bakery";
  conversation().send();
  inPalette(BANK, "Enter");
  answer[BANK](dropped);
  await settle();
  expect([ui.draft, ui.unconfirmed]).toEqual(["Check the offer for the bakery", [BANK]]);
  expect(conversation().button("Put in the field")!.disabled, "the field is taken").toBe(true);

  answer["Check the offer for the bakery"](kept);
  await settle();
  expect([ui.draft, ui.unconfirmed, atHq]).toEqual(["", [BANK], ["Check the offer for the bakery"]]);
  expect(conversation().button("Put in the field")!.disabled).toBe(false);
});

it("two messages in a row are both kept, and the founder drops the one that arrived", async () => {
  network = dropped;
  inPalette(BANK, "Enter");
  inPalette("Move the call to Friday", "Enter");
  await settle();
  expect(conversation().notes).toEqual([note(BANK), note("Move the call to Friday")]);
  conversation().button("Discard")!.onClick();
  expect(conversation().notes).toEqual([note("Move the call to Friday")]);
});

it("says it in German too", async () => {
  setTexts({ locale: "de-DE", texts: de });
  network = dropped;
  inPalette("Ruf die Bank an", "Enter");
  await settle();
  const { notes, button } = conversation();
  expect(notes).toEqual(["Das HQ hat „Ruf die Bank an“ nicht bestätigt. Sieh im Gespräch oben nach, ob es angekommen ist, bevor du es noch einmal sendest."]);
  expect([button("Ins Feld übernehmen"), button("Verwerfen")].every(Boolean)).toBe(true);
});

it.each([
  ["confirmed message", "/message", kept, true], ["lost reply", "/message", dropped, false], ["other change", "/welcome", kept, undefined],
] as const)("only a message reports its result before the refresh (%s)", async (_, path, reply, early) => {
  network = reply;
  let finish!: () => void;
  const refresh = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const receipt = vi.fn();
  let result: boolean | undefined;
  const posted = postAndRefresh(refresh, path, { text: BANK }, receipt).then((ok) => { result = ok; });
  await settle();
  expect(refresh).toHaveBeenCalledOnce();
  const before = result;
  finish();
  await posted;
  expect(before).toBe(early);
  expect(receipt.mock.calls).toEqual(early === undefined ? [] : [[early]]);
  expect(result).toBe(reply === kept);
});

it("says in German why a project was not taken in", () => {
  setTexts({ locale: "de-DE", texts: de });
  expect(t("The name is too long, so the project was not taken in. Characters too many: 1.")).toBe("Der Name ist zu lang, das Projekt wurde nicht aufgenommen. Zeichen zu viel: 1.");
  expect(t("The description is too long, so the project was not taken in. Characters too many: 17000."))
    .toBe("Die Beschreibung ist zu lang, das Projekt wurde nicht aufgenommen. Zeichen zu viel: 17000.");
});
