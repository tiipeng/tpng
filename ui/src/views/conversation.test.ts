import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { de } from "../../../server/src/hq/locales/de.js";
import { TooLong } from "../parts.js";
import { UiContext, type Ui } from "../state.js";
import type { Situation } from "../types.js";
import { Ceo } from "./Ceo.js";

// The founder's message to the CEO, rendered without a browser. HQ may never get it, fail to keep it, keep it without
// the answer reaching the page, or answer late: the text stays in the field until HQ confirmed it, and a late answer
// leaves alone what the founder wrote since.

const NOT_CONFIRMED = "HQ has not confirmed this message. Check in the conversation above whether it arrived before you send it again.";
let draft: string;
let sent: unknown[];
let land: (ok: boolean) => void;

beforeEach(() => {
  sent = [];
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => vi.unstubAllGlobals());

/** Presses Send with what is in the field; HQ answers when the test lets it land. */
function messageForm(sentBefore = false) {
  const value = { situation: { chat: [], team: [], tasks: [] } as unknown as Situation, open: {}, files: {}, draft, unconfirmed: [],
    setDraft: (v: string | ((now: string) => string)) => { draft = typeof v === "function" ? v(draft) : v; },
    post: (path: string, data: unknown) => { sent.push(data); return new Promise<boolean>((r) => (land = r)); },
    refresh: async () => undefined, loadFile: async () => undefined } as unknown as Ui;
  const parts = (n: ReactNode): ReactElement[] => (Array.isArray(n) ? n.flatMap(parts)
    : isValidElement<{ children?: ReactNode }>(n) ? [n, ...parts(n.props.children)] : []);
  // runs a component's body and returns what it is made of, without rendering the rest of the page beneath it
  const shown = (body: () => ReactNode): ReactElement[] => {
    let made: ReactNode;
    renderToStaticMarkup(createElement(UiContext.Provider, { value }, createElement(() => { made = body(); return null; })));
    return parts(made);
  };
  const talk = shown(() => Ceo()).find((e) => (e.type as { name?: string }).name === "Conversation")!;
  const elements = shown(() => (talk.type as (p: { sent: boolean }) => ReactNode)({ sent: sentBefore }));
  const form = elements.find((e) => e.type === "form")!.props as { onSubmit(e: { preventDefault(): void }): void };
  const input = elements.find((e) => e.type === "input")!.props as { onCompositionStart?(): void; onCompositionEnd?(): void; onBlur?(): void };
  return { input, elements, send: () => form.onSubmit({ preventDefault() {} }) };
}
const pressSend = () => messageForm().send();
const settle = () => new Promise((r) => setTimeout(r, 10));

it("the text stays in the field until HQ confirmed it, and the note about it is said in German too", async () => {
  draft = "Please check the offer for the bakery.";
  pressSend();
  expect(sent).toEqual([{ text: "Please check the offer for the bakery." }]);
  expect(draft, "while HQ has not answered").toBe("Please check the offer for the bakery.");
  land(false);
  await settle();
  expect(draft, "HQ did not confirm it").toBe("Please check the offer for the bakery.");
  expect(de[NOT_CONFIRMED]).toBe("Das HQ hat diese Nachricht nicht bestätigt. Sieh im Gespräch oben nach, ob sie angekommen ist, bevor du sie noch einmal sendest.");
});

it("confirmed, the text leaves the field; a late confirmation leaves what the founder wrote since", async () => {
  draft = "Please check the offer for the bakery.";
  pressSend();
  land(true);
  await settle();
  expect(draft).toBe("");
  draft = "Move the call to Friday.";
  pressSend();
  draft = "And ask the printer for a date."; // written while HQ had not answered, as after leaving the view and coming back
  land(true);
  await settle();
  expect(draft).toBe("And ask the printer for a date.");
});

it("the same text sent again on purpose goes out again", async () => {
  for (let i = 0; i < 2; i++) {
    draft = "Yes.";
    pressSend();
    land(true);
    await settle();
  }
  expect(sent).toEqual([{ text: "Yes." }, { text: "Yes." }]);
  expect(draft).toBe("");
});

it("a message longer than HQ takes stays in the field, is neither sent nor shown as sent, and goes out whole once it is short enough", async () => {
  const props = (e?: ReactElement) => e?.props as { disabled?: boolean; children?: ReactNode } | undefined;
  const look = (made: ReactElement[]) => ({ send: !props(made.find((e) => e.type === "button" && (e.props as { type?: string }).type === "submit"))!.disabled,
    receipt: made.some((e) => e.type === "span" && props(e)!.children === "Sent"), reason: made.find((e) => e.type === TooLong) });
  for (const [text, over] of [["x".repeat(4001), 1], ["x".repeat(3999) + "👍", 1], ["x".repeat(4100), 100]] as const) {
    draft = `  ${text} `;
    const { elements, send } = messageForm(true);
    send();
    expect([sent, draft]).toEqual([[], `  ${text} `]);
    const { reason, ...rest } = look(elements);
    expect(rest).toEqual({ send: false, receipt: false });
    expect(renderToStaticMarkup(reason!)).toContain(`Characters too many: ${over}<`);
  }
  const text = "x".repeat(3998) + "👍";
  draft = `  ${text} `;
  const { elements, send } = messageForm(true);
  expect(look(elements)).toEqual({ send: true, receipt: true, reason: undefined });
  send();
  expect(sent).toEqual([{ text }]);
  land(true);
  await settle();
  expect(draft).toBe("");
});

it.each(["onCompositionEnd", "onBlur"] as const)("Enter to complete a word does not send, but a new submission after %s does", async (finish) => {
  draft = "Choose the final word";
  const { input, send } = messageForm();
  input.onCompositionStart?.();
  send();
  expect(sent).toEqual([]);
  input[finish]?.();
  send();
  expect(sent).toEqual([{ text: draft }]);
  land(true);
  await settle();
  expect(draft).toBe("");
});
