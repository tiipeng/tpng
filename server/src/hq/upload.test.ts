import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { folder } from "@avs/core";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey, tokenMark } from "./auth.js";
import { uploads } from "./upload.js";

let t: TestCompany;
const saved = { ...uploads, key: hqKey.key };
beforeEach(() => {
  t = setUpCompany();
  hqKey.key = () => "test-key";
  uploads.free = () => 1e12;
});
afterEach(() => {
  hqKey.key = saved.key;
  Object.assign(uploads, { most: saved.most, free: saved.free });
  t.restore();
});

const put = (name: string, body: string, headers: Record<string, string> = {}) => hqApp().request("/upload?name=" + encodeURIComponent(name), { method: "POST", body,
  headers: { Cookie: `z=${tokenMark(hqKey.key())}`, "X-HQ": "1", "Content-Length": String(Buffer.byteLength(body)), ...headers } });

it("the founder gives the team a file; its name cannot lead out of the folder", async () => {
  const r = await put("../../Mein Video ü.mov", "moving pictures");
  expect(r.status).toBe(200);
  const { path } = (await r.json()) as { path: string };
  expect(path.startsWith(folder("from_founder") + "/")).toBe(true);
  expect(path).toMatch(/-Mein-Video-ü\.mov$/);
  expect(readFileSync(path, "utf8")).toBe("moving pictures");
});

it("only from HQ's own page, not too large, not onto a full disk, and nothing half stays", async () => {
  expect((await put("a.mov", "x", { "X-HQ": "0" })).status).toBe(401);
  expect((await put("a.mov", "x", { Cookie: "" })).status).toBe(401);
  expect((await put("a.mov", "four", { "Content-Length": "3" })).status).toBe(400);
  expect((await put("a.mov", "four", { "Content-Length": "9" })).status).toBe(400);
  expect((await put("a.mov", "", { "Content-Length": "" })).status).toBe(400);
  uploads.most = 3;
  expect((await put("a.mov", "four")).status).toBe(413);
  uploads.most = saved.most;
  uploads.free = () => 1000;
  expect((await put("a.mov", "four")).status).toBe(507);
  let left: string[] = [];
  try {
    left = readdirSync(folder("from_founder"));
  } catch {
    // never created
  }
  expect(left).toEqual([]);
});
