import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepSetup, Setup, setupState, type SetupState } from "./views/Setup.js";

// Keep the founder's work through a reload, but never restore authority from browser storage.
const job = { value: "mails", label: "Customer mails", text: "", person: "Lena", picture: "fox", duties: ["reads new customer mails"], counts: "mails answered",
  first: "reply templates", freedom: [{ action: "mail", label: "Sending replies" }] };
const state = (more: Partial<SetupState> = {}): SetupState => ({ setup: true, run: "fresh", ui: "English", ui_languages: ["English", "Deutsch"], guess: { founder: "Robin", language: "English" },
  jobs: [job], channels: ["Instagram"], per_week: [2, 3, 5], ai_week: [{ value: "30", label: "Normal", hint: "about 60 work sessions a week" }], page: null,
  languages: ["English"], customers_own: "own", runtimes: [{ value: "codex", label: "ChatGPT" }], company: null, sign_in: null, started: false, ...more });
const answers = { company: "Sample Candles", what: "candles", link: "", jobs: ["mails"], channels: ["Instagram"], per_week: 3, said: { mails: { describe: "delivery times" } },
  freedom: { mail: "self" as const }, founder: "Robin", language: "English", public_language: "same", runtime: "claude", ai_week: "90" };
const draft = { run: "fresh", id: "detail", a: answers, languageChosen: false };
const open = (first = state()) => renderToString(createElement(Setup, { first }));
const beginning = "Let&#x27;s set up your AI employee.";

describe("the setup after a reload", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the typed answers only in this run, never the grants or the AI settings", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ setup: true }, { headers: { "X-Setup-Run": "fresh" } }));
    expect((await setupState())?.run).toBe("fresh");
    const items = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => items.get(k), setItem: (k: string, v: string) => items.set(k, v) });
    keepSetup("fresh", answers, "detail", false);
    expect(open()).toContain("delivery times");
    expect(open(state({ run: "next" }))).toContain(beginning);
    expect(open(state({ run: undefined }))).toContain(beginning);
    expect([...items.values()].join("")).not.toMatch(/freedom|runtime|ai_week/);
  });

  it("checks permissions again even if a stored review says the employee can send on its own", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify({ ...draft, id: "review" }) });
    const html = open();
    expect(html).toContain("What may it do on its own");
    expect(html).toContain("Check the permissions and the AI limit again.");
    expect(open(state({ run: "next" }))).not.toContain("Check the permissions and the AI limit again.");
    expect(html).toMatch(/aria-checked="true"[^>]*>Asks you/);
    expect(html).toMatch(/aria-checked="false"[^>]*>On its own/);
  });

  it("ignores a draft when the server already has a company", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify(draft) });
    const html = open(state({ company: { name: "Other Studio", goal: null, team: [], person: "Lee" } }));
    expect(html).toContain("Connect your AI");
    expect(html).not.toContain("Sample Candles");
    expect(html).not.toContain("Choose the work, and your employee appears here.");
  });

  it("keeps working when storage is blocked, full or corrupt", () => {
    const blocked = () => { throw new DOMException("Blocked", "SecurityError"); };
    vi.stubGlobal("sessionStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(open()).toContain(beginning);
    expect(() => keepSetup("fresh", answers, "name", false)).not.toThrow();
    const removeItem = vi.fn();
    vi.stubGlobal("sessionStorage", { setItem: () => { throw new DOMException("Full", "QuotaExceededError"); }, removeItem });
    keepSetup("fresh", answers, "name", false);
    expect(removeItem).toHaveBeenCalledOnce();
    for (const raw of ["{", JSON.stringify({ ...draft, a: { jobs: 2 } }), JSON.stringify({ ...draft, id: "launch" }),
      JSON.stringify({ ...draft, a: { ...answers, said: { mails: { describe: [] } } } }), JSON.stringify({ ...draft, id: "detail2" })]) {
      vi.stubGlobal("sessionStorage", { getItem: () => raw });
      expect(open()).toContain(beginning);
    }
  });
});
