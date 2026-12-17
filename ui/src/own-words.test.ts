import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Situation } from "./types.js";

// What the founder writes on this device about a mail, and HQ's answers that arrive late or after the sign-in ran out.

const A = "a".repeat(43);
const B = "b".repeat(43);
let kept: Map<string, string>;
let reload: ReturnType<typeof vi.fn>;
/** The requests that wait for an answer, oldest first. */
let asked: { path: string; answer(status: number, body?: unknown): Promise<void> }[];

beforeEach(() => {
  kept = new Map();
  asked = [];
  reload = vi.fn();
  vi.resetModules(); // as after the page was loaded again
  vi.stubGlobal("sessionStorage", { get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("fetch", (path: string) => new Promise<Response>((ok) => asked.push({ path, answer: async (status, body) => {
    ok(new Response(body === undefined ? null : JSON.stringify(body), { status }));
    await new Promise((done) => setTimeout(done, 0));
  } })));
  vi.doMock("./toast.js", () => ({ toast: vi.fn() }));
});
afterEach(() => {
  vi.doUnmock("./toast.js");
  vi.unstubAllGlobals();
});

const page = async () => ({ ...await import("./own-words.js"), ...await import("./api.js") });
const shows = (n: number, ...drafts: string[]) => ({ now: String(n), for_you: drafts.map((draft) => ({ approval: "1", draft })), decided_mails: [] }) as unknown as Situation;

describe("what the founder wrote on this device about a mail", () => {
  it("stays until it was used or discarded, each mail with its own", async () => {
    const { ownWords, keepOwnWords } = await page();
    expect(ownWords(undefined)).toEqual({ text: null, no: null });
    keepOwnWords(A, { text: "Wednesday", no: null });
    expect(ownWords(A)).toEqual({ text: "Wednesday", no: null });
    expect(ownWords(B)).toEqual({ text: null, no: null });
    keepOwnWords(A, { text: null, no: null });
    expect(ownWords(A).text).toBeNull();
  });

  it("counts as not used only where HQ knows it", async () => {
    const { leftWords, keepOwnWords } = await page();
    keepOwnWords(A, { text: "Wednesday ", no: "Too early" });
    const left = (text: string | null, state: "sending" | "sent" | "unsure" | "refused") => leftWords({ draft: A, text, state }).map((w) => [w.words, w.unused]);
    expect(left("Tuesday", "sent")).toEqual([["Wednesday", true], ["Too early", true]]);
    expect(left("Wednesday", "sent")).toEqual([["Too early", true]]);
    expect(left("Tuesday", "refused")).toEqual([["Wednesday", true], ["Too early", false]]);
    // the founder changed the text, maybe here: HQ does not know yet which one went out
    for (const state of ["sending", "unsure"] as const) expect(left(null, state)).toEqual([["Wednesday", false], ["Too early", true]]);
  });

  it("is gone once HQ no longer shows the mail, also when another company's has the same number; other things stay", async () => {
    const { ownWords, keepOwnWords, situation } = await page();
    keepOwnWords(A, { text: "For the first company", no: null });
    kept.set("tpng-own-words-demo", "other");
    const s = situation();
    await asked[0].answer(200, shows(1, B));
    await s;
    expect([ownWords(A).text, ownWords(B).text]).toEqual([null, null]);
    expect([...kept.keys()]).toEqual(["tpng-own-words-demo"]);
  });

  it("never displays malformed data or removes another app's entry with the same prefix", async () => {
    const { ownWords, retainOwnWords } = await page();
    const other = JSON.stringify({ text: 10, no: false });
    kept.set("tpng-own-words-" + A, other);
    expect(ownWords(A)).toEqual({ text: null, no: null });
    retainOwnWords([]);
    expect(kept.get("tpng-own-words-" + A)).toBe(other);
  });

  it("without storage nothing breaks", async () => {
    const { ownWords, keepOwnWords, situation } = await page();
    vi.stubGlobal("sessionStorage", undefined);
    expect(() => keepOwnWords(A, { text: "x", no: null })).not.toThrow();
    expect(ownWords(A)).toEqual({ text: null, no: null });
    const s = situation();
    await asked[0].answer(200, shows(1, A));
    expect((await s)?.now).toBe("1");
  });
});

describe("answers of HQ that come too late", () => {
  it("an older situation never replaces a newer one, nor drops what belongs to it", async () => {
    const { ownWords, keepOwnWords, situation } = await page();
    const [first, second] = [situation(), situation()];
    await asked[1].answer(200, shows(2, B));
    expect((await second)?.now).toBe("2");
    keepOwnWords(B, { text: "New", no: null });
    await asked[0].answer(200, shows(1, A));
    expect((await first)?.now).toBe("2");
    expect(ownWords(B).text).toBe("New");
  });

  it.each([["/approval", "1"], ["/browser", "2"]])("a situation asked for before %s was answered counts only if that was no decision", async (path, now) => {
    const { situation, send } = await page();
    const start = situation();
    await asked[0].answer(200, shows(1, A));
    await start;
    const before = situation();
    const decision = send(path);
    await asked[2].answer(204);
    expect(await decision).toBe(true);
    const after = situation();
    await asked[1].answer(200, shows(2, A));
    expect((await before)?.now).toBe(now);
    await asked[3].answer(200, shows(3));
    expect((await after)?.now).toBe("3");
  });

  it.each(["situation", "decision"])("after the sign-in ran out (%s) nothing stays, comes back or is shown", async (at) => {
    const { ownWords, keepOwnWords, situation, send } = await page();
    keepOwnWords(A, { text: "Private", no: "Later" });
    const late = situation();
    const over: Promise<unknown> = at === "situation" ? situation() : send("/approval", { id: "1", ok: true });
    await asked[1].answer(401, "Not signed in");
    expect(await over).toBe(at === "situation" ? null : false);
    expect(reload).toHaveBeenCalledOnce();
    expect(kept.size).toBe(0);
    keepOwnWords(A, { text: "Typed before the page was gone", no: null });
    expect(ownWords(A).text).toBeNull();
    await asked[0].answer(200, shows(1, A));
    expect(await late).toBeNull();
    expect(kept.size).toBe(0);
  });
});
