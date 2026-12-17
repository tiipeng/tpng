import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A page belongs to the company's folder it was loaded with. A copy of it has the same mails with the same keys.

const A = "a".repeat(43);
let kept: Map<string, string>;
let folder: string | null | undefined;
let named: (string | null)[];
let status: number;
beforeEach(() => {
  kept = new Map();
  named = [];
  status = 200;
  vi.resetModules();
  vi.stubGlobal("sessionStorage", { get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("fetch", async (path: string, o: RequestInit) => {
    if (path === "/situation") return new Response(JSON.stringify({ now: String(folder), folder, for_you: [{ approval: "1", draft: A }], decided_mails: [] }), { status });
    named.push(new Headers(o.headers).get("X-HQ-Folder"));
    return new Response(null, { status: 204 });
  });
  vi.doMock("./toast.js", () => ({ toast: vi.fn() }));
});
afterEach(() => { vi.doUnmock("./toast.js"); vi.unstubAllGlobals(); });
const loaded = async () => { vi.resetModules(); const page = { ...await import("./own-words.js"), ...await import("./api.js") }; await page.situation(); return page; };

it("everything it sends names that folder, also after a copy took its place, until it is loaded again", async () => {
  folder = "first";
  const page = await loaded();
  await page.send("/message", { text: "Hello" });
  folder = "copy";
  await page.situation();
  await page.send("/message", { text: "Hello" });
  await page.send("/approval", { id: "1", ok: true });
  await (await loaded()).send("/message", { text: "Hello" });
  expect(named).toEqual(["first", "first", "first", "copy"]);
});

it("own words stay to be read on the open page, and are not on the copy's card once it is loaded again", async () => {
  folder = "first";
  const page = await loaded();
  page.keepOwnWords(A, { text: "Wednesday", no: null });
  expect((await loaded()).ownWords(A).text).toBe("Wednesday");
  folder = "copy";
  await page.situation();
  page.keepOwnWords(A, { text: "Wednesday at 9", no: null });
  expect(page.ownWords(A).text).toBe("Wednesday at 9");
  expect((await loaded()).ownWords(A).text).toBeNull();
});

it("with an HQ that names none, or for a moment cannot, it works as before", async () => {
  folder = undefined;
  const page = await loaded();
  page.keepOwnWords(A, { text: "Wednesday", no: null });
  await page.send("/message", { text: "Hello" });
  for (folder of [null, "first", undefined, null, "first"]) await page.situation();
  await page.send("/message", { text: "Hello" });
  expect([page.ownWords(A).text, named]).toEqual(["Wednesday", [null, "first"]]);
});

it("another company's cards are not shown around what was written here; the first one's are again once it is back", async () => {
  folder = "first";
  const page = await loaded();
  const { toast } = await import("./toast.js");
  folder = "copy";
  expect([await page.situation(), await page.situation()]).toEqual([null, null]);
  expect(toast).toHaveBeenCalledOnce();
  folder = "first";
  expect((await page.situation())?.now).toBe("first");
});

it("after the sign-in ran out no words and no folder are left for whoever signs in next", async () => {
  vi.stubGlobal("location", { reload: vi.fn() });
  folder = "first";
  const page = await loaded();
  page.keepOwnWords(A, { text: "Wednesday", no: null });
  status = 401;
  expect(await page.situation()).toBeNull();
  expect(kept.size).toBe(0);
  [status, folder] = [200, "copy"];
  expect((await loaded()).ownWords(A).text).toBeNull();
});

it("an attachment names the folder too, and says why it was not taken", async () => {
  const headers: Record<string, string> = {};
  vi.stubGlobal("XMLHttpRequest", class { upload = {}; status = 400; responseText = "Why not"; onload = (): void => undefined; open(): void { /* nothing goes out */ } setRequestHeader(k: string, v: string): void { headers[k] = v; } send(): void { this.onload(); } });
  folder = "first";
  const page = await loaded();
  expect(await page.upload(new File(["x"], "a.txt"), () => undefined)).toBeNull();
  expect(headers).toEqual({ "X-HQ": "1", "X-HQ-Folder": "first" });
  expect((await import("./toast.js")).toast).toHaveBeenCalledWith("Why not");
});

it("a full tab store never lends the first company's text to the second", async () => {
  folder = "first";
  (await loaded()).keepOwnWords(A, { text: "Only for the first", no: null });
  sessionStorage.setItem = () => { throw new DOMException("Storage full", "QuotaExceededError"); };
  folder = "copy";
  expect((await loaded()).ownWords(A).text).toBeNull();
});

it("a full tab store does not throw out text for the same company", async () => {
  folder = "first";
  (await loaded()).keepOwnWords(A, { text: "Only for the first", no: null });
  sessionStorage.setItem = () => { throw new DOMException("Storage full", "QuotaExceededError"); };
  expect((await loaded()).ownWords(A).text).toBe("Only for the first");
});

it("a restored page does not read or replace the next company's words", async () => {
  folder = "first";
  const first = await loaded();
  first.keepOwnWords(A, { text: "Wednesday", no: null });
  folder = "copy";
  const copy = await loaded();
  copy.keepOwnWords(A, { text: "Friday", no: null });
  expect(first.ownWords(A).text).toBeNull();
  first.keepOwnWords(A, { text: "Thursday", no: null });
  first.retainOwnWords([A], "first");
  first.forgetOwnWords();
  expect(copy.ownWords(A).text).toBe("Friday");
});

it("a smaller draft that fits in a full store without its new marker cannot be saved for the previous company", async () => {
  folder = "first";
  const first = await loaded();
  first.keepOwnWords(A, { text: "Wednesday", no: null });
  const save = sessionStorage.setItem;
  sessionStorage.setItem = (k, v) => {
    if (k === "tpng-own-folder") throw new DOMException("Storage full", "QuotaExceededError");
    save(k, v);
  };
  folder = "copy";
  const copy = await loaded();
  copy.keepOwnWords(A, { text: "Monday", no: null });
  sessionStorage.setItem = save;
  folder = "first";
  expect((await loaded()).ownWords(A).text).not.toBe("Monday");
});

it("an answer overtaken by an approval does not lift an existing folder warning", async () => {
  folder = "first";
  const page = await loaded();
  folder = "copy";
  await page.situation();
  const warning = vi.fn();
  let answer!: (response: Response) => void;
  const delay = new Promise<Response>((ok) => { answer = ok; });
  vi.stubGlobal("fetch", (path: string) => path === "/situation" ? delay : new Response(null, { status: 204 }));
  const old = page.situation(warning);
  await page.send("/approval");
  answer(Response.json({ folder: "first", for_you: [] }));
  expect(await old).toBeNull();
  expect(warning).toHaveBeenCalledOnce();
});

it("details name the original folder, pause when another one is there and resume afterwards", async () => {
  folder = "first";
  const page = await loaded();
  const answer = vi.fn(async (_path: string, _o: RequestInit) => Response.json({ origin: folder }));
  const ask = fetch;
  vi.stubGlobal("fetch", (path: string, o: RequestInit) => path === "/situation" ? ask(path, o) : answer(path, o));
  expect(await page.runsOf("ceo")).toEqual({ origin: "first" });
  expect(new Headers(answer.mock.calls[0][1].headers).get("X-HQ-Folder")).toBe("first");
  folder = "copy";
  await page.situation();
  expect(await page.runsOf("ceo")).toBeNull();
  expect(await page.connectionsOf()).toBeNull();
  expect(answer).toHaveBeenCalledOnce();
  folder = "first";
  await page.situation();
  expect(await page.runsOf("ceo")).toEqual({ origin: "first" });
});

it("a detail that arrives after a different folder has answered is not shown", async () => {
  folder = "first";
  const page = await loaded();
  let answer!: (r: Response) => void;
  const ask = fetch;
  vi.stubGlobal("fetch", (path: string, o: RequestInit) => path === "/situation" ? ask(path, o) : new Promise<Response>((ok) => { answer = ok; }));
  const late = page.unitFile("ceo");
  folder = "copy";
  await page.situation();
  answer(Response.json({ origin: "copy" }));
  expect(await late).toBeNull();
});
