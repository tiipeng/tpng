import type { BigIntStats } from "node:fs";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folder as companyFolder, folderKey, paths, writeJson } from "@avs/core";
import { approvals, askFirst, freedomActions } from "../agents/company/freedom.js";
import { askFounder, founderTasks } from "../agents/company/founder-tasks.js";
import { ceoFiles } from "../agents/ceo/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey } from "./auth.js";
import { situation } from "./views.js";

// A copy takes the place of the company's folder: same path, same requests, same keys. What the founder wrote for the
// first company never gets there. Sending is a silent double.

/** A file system this Mac does not have: what it says about the company's state folder. */
const system = vi.hoisted(() => ({ says: null as Partial<BigIntStats> | null, reads: null as ((path: string) => void) | null }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const statSync = (...a: Parameters<typeof fs.statSync>) => {
    const s = fs.statSync(...a);
    return s && system.says && (a[1] as { bigint?: boolean } | undefined)?.bigint ? Object.assign(s, system.says) : s;
  };
  const read = ((...a: Parameters<typeof fs.readFileSync>) => { system.reads?.(String(a[0])); return fs.readFileSync(...a); }) as typeof fs.readFileSync;
  return { ...fs, default: { ...fs, statSync, readFileSync: read }, statSync, readFileSync: read };
});

let t: TestCompany;
let out: string[];
let app: ReturnType<typeof hqApp>;
let cookie: string;
const saved = { key: { ...hqKey }, actions: { ...freedomActions }, files: { ...ceoFiles }, state: paths.state };

beforeEach(async () => {
  t = setUpCompany(true);
  hqKey.key = () => "invented";
  out = [];
  freedomActions.mail = async (m) => { out.push(m.text); return [true, "Mail to kim@shop.example sent."]; };
  saved.state = paths.state;
  paths.state = join(t.tmp, "company-state");
  ceoFiles.founderInbox = join(paths.state, "founder_inbox.jsonl");
  mkdirSync(paths.state);
  askFirst("mail", "sales", "Lena", "mail to kim@shop.example: Date", { to: "kim@shop.example", subject: "Date", text: "Tuesday suits us." });
  askFounder("gone", "Gone", { title: "Open the account", why: "Invented.", link: "", steps: ["Open it"], prepared: [], done_when: "It is open", product: "company" } as Parameters<typeof askFounder>[2]);
  app = hqApp();
  cookie = (await app.request("/signin?t=invented")).headers.get("Set-Cookie")!.split(";")[0];
});
afterEach(() => {
  system.says = null;
  system.reads = null;
  paths.state = saved.state;
  Object.assign(hqKey, saved.key);
  Object.assign(freedomActions, saved.actions);
  Object.assign(ceoFiles, saved.files);
  t.restore();
});

const post = async (path: string, body: object, folder?: string | null, hq = app): Promise<[number, string]> => {
  const r = await hq.request(path, { method: "POST", headers: { Cookie: cookie, "X-HQ": "1", ...(folder ? { "X-HQ-Folder": folder } : {}) }, body: JSON.stringify(body) });
  return [r.status, await r.text()];
};
const aside = () => join(t.tmp, "aside");
const copyInPlace = () => { renameSync(paths.state, aside()); cpSync(aside(), paths.state, { recursive: true, preserveTimestamps: true }); };
const inbox = () => (existsSync(ceoFiles.founderInbox) ? readFileSync(ceoFiles.founderInbox, "utf8") : "");
/** Everything the founder can have written on a page that shows this situation. */
const written = (): [string, object][] => {
  const all = (situation() as { for_you: { title: string; approval?: string; draft?: string; task?: string; version?: string; since: string }[] }).for_you;
  const [mail, task] = [all.find((f) => f.approval)!, all.find((f) => f.task)!];
  return [["/approval", { id: mail.approval, draft: mail.draft, ok: true, text: "For the first company." }], ["/approval", { id: mail.approval, draft: mail.draft, ok: false }],
    ["/done", { title: task.title, task: task.task, since: task.since, version: task.version, text: "For the first company." }],
    ["/message", { text: "For the first company." }], ["/project", { title: "Invented", text: "For the first company." }], ["/project_note", { id: "x", text: "For the first company." }]];
};
const REFUSED = [400, "The company's folder was exchanged or is missing, so nothing was sent. Copy your text, then reload this page."];
const untouched = () => expect([approvals()["1"].status, Object.values(founderTasks())[0].status, inbox(), out]).toEqual(["open", "open", "", []]);

it("nothing written for the first company counts in a copy that took its place, also after HQ started again", async () => {
  const [first, pages] = [folderKey(), written()];
  copyInPlace();
  expect(written()).toEqual(pages); // the requests alone cannot be told apart
  for (const hq of [app, hqApp()]) for (const [path, body] of pages) expect(await post(path, body, first, hq)).toEqual(REFUSED);
  untouched();
  expect((await post(...pages[0], folderKey()))[0]).toBe(204);
  expect((await post(...pages[2], folderKey()))[0]).toBe(204);
  expect([out, inbox().includes("For the first company.")]).toEqual([["For the first company."], true]);
});

it("a page from before this, which names no folder, writes nothing into a copy either while HQ runs", async () => {
  const pages = written();
  copyInPlace();
  for (const [path, body] of pages) expect(await post(path, body)).toEqual(REFUSED);
  untouched();
  renameSync(paths.state, join(t.tmp, "copy"));
  renameSync(aside(), paths.state);
  expect((await post(...pages[0]))[0]).toBe(204);
});

it("without an exchange every page counts as before, with or without the folder's name", async () => {
  const pages = written();
  writeJson(join(paths.state, "more.json"), {});
  expect((await post(...pages[0]))[0]).toBe(204);
  expect((await post(...pages[2], folderKey(), hqApp()))[0]).toBe(204);
  expect((await post("/message", { text: "Hello" }))[0]).toBe(204);
});

it("while the folder is missing nothing is taken and no new one is made; afterwards everything is as it was", async () => {
  const [first, pages] = [folderKey(), written()];
  renameSync(paths.state, aside());
  expect(folderKey()).toBeNull();
  for (const named of [first, undefined]) for (const [path, body] of pages) expect(await post(path, body, named)).toEqual(REFUSED);
  expect(existsSync(paths.state)).toBe(false);
  renameSync(aside(), paths.state);
  untouched();
  expect(folderKey()).toBe(first);
});

it.each([["0", false], ["the last change", true]])("where a system gives %s for a birth it does not know, files come and go and the same inode on another disk is another folder", (_, change) => {
  const at = (dev: bigint, ctimeNs: bigint) => { system.says = { dev, ino: 77n, ctimeNs, birthtimeNs: change ? ctimeNs : 0n }; return folderKey(); };
  expect(at(1n, 9n)).toBe(at(1n, 5n));
  expect(at(2n, 5n)).not.toBe(at(1n, 5n));
});

it("the first change of a folder made in the same tick is taken for an exchange: refused, never accepted for another one", async () => {
  system.says = { dev: 1n, ino: 77n, ctimeNs: 5n, birthtimeNs: 5n };
  const first = folderKey();
  system.says = { dev: 1n, ino: 77n, ctimeNs: 9n, birthtimeNs: 5n };
  expect(await post("/message", { text: "Hello" }, first)).toEqual(REFUSED);
  expect((await post("/message", { text: "Hello" }, folderKey()))[0]).toBe(204);
  const known = folderKey();
  system.says = { dev: 1n, ino: 77n, ctimeNs: 9n, birthtimeNs: 6n };
  expect(folderKey()).not.toBe(known); // the same inode, given again
});

/** The first half arrives, then something happens, then the rest. */
const slowly = async (path: string, body: string, between: () => void, folder?: string | null): Promise<[number, string]> => {
  const bytes = new TextEncoder().encode(body);
  const half = Math.floor(bytes.length / 2);
  let turn = 0;
  const stream = new ReadableStream<Uint8Array>({ async pull(to) {
    if (turn++ === 0) return to.enqueue(bytes.slice(0, half));
    await new Promise((done) => setTimeout(done, 50));
    between();
    to.enqueue(bytes.slice(half));
    to.close();
  } }, { highWaterMark: 0 });
  const r = await app.request(path, { method: "POST", headers: { Cookie: cookie, "X-HQ": "1", "Content-Length": String(bytes.length), ...(folder ? { "X-HQ-Folder": folder } : {}) }, body: stream, duplex: "half" } as RequestInit);
  return [r.status, await r.text()];
};

it("what was on its way when the folder was exchanged does not count for the copy, named or not", async () => {
  const [first, pages] = [folderKey(), written()];
  for (const named of [first, undefined]) {
    for (const [path, body] of pages) {
      expect(await slowly(path, JSON.stringify(body), copyInPlace, named)).toEqual(REFUSED);
      untouched();
      renameSync(paths.state, join(t.tmp, "copy" + Math.random()));
      renameSync(aside(), paths.state);
    }
  }
  untouched();
  expect((await slowly(...[pages[0][0], JSON.stringify(pages[0][1])] as const, () => undefined, first))[0]).toBe(204);
});

it.each([["went out", true], ["ended in an error", false]])("a mail that %s while the folder was exchanged goes out once and leaves nothing in the copy", async (_, good) => {
  const [path, body] = written()[0];
  let go = (): void => undefined;
  const held = new Promise<void>((ok) => { go = ok; });
  freedomActions.mail = async (m) => { out.push(m.text); await held; if (!good) throw new Error("invented"); return [true, "Mail to kim@shop.example sent."]; };
  const said = post(path, body, folderKey());
  await vi.waitFor(() => expect(out).toHaveLength(1));
  copyInPlace();
  const before = readFileSync(join(paths.state, "approvals.json"), "utf8");
  go();
  expect(await said).toEqual([400, "The company's folder was exchanged while this was on its way, so it may have gone out. Look in your sent mail before you send it again."]);
  expect([readFileSync(join(paths.state, "approvals.json"), "utf8"), before.includes("For the first company."), inbox(), out]).toEqual([before, false, "", ["For the first company."]]);
  renameSync(paths.state, join(t.tmp, "copy"));
  renameSync(aside(), paths.state);
  expect(approvals()["1"].status).toBe("begun"); // settleCutOff tells later that nobody heard how it ended
});

it("an attachment is stored whole for the company it was meant for, or not at all", async () => {
  const there = () => { const dir = companyFolder("from_founder"); return existsSync(dir) ? readdirSync(dir).filter((f) => f.includes("invented-late")) : []; };
  const first = folderKey();
  expect((await slowly("/upload?name=invented-late.txt", "whole ".repeat(50), () => undefined, first))[0]).toBe(200);
  expect(there()).toHaveLength(1);
  expect(await slowly("/upload?name=invented-late.txt", "whole ".repeat(50), copyInPlace, first)).toEqual(REFUSED);
  for (const named of [first, undefined]) expect(await slowly("/upload?name=invented-late.txt", "whole ".repeat(50), () => undefined, named)).toEqual(REFUSED);
  expect(there()).toHaveLength(1);
});

it("a situation that is half of one company and half of another is not given out", async () => {
  let done = false;
  system.reads = (path) => { if (!done && path.endsWith("approvals.json")) { done = true; copyInPlace(); } };
  expect((await app.request("/situation", { headers: { Cookie: cookie } })).status).toBe(503);
  expect(done).toBe(true);
  expect((await app.request("/situation", { headers: { Cookie: cookie } })).status).toBe(200);
});
