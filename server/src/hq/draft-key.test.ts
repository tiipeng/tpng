import { afterEach, expect, it, vi } from "vitest";
import { paths } from "@avs/core";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import type { Approval } from "../agents/company/freedom.js";
import { draftKey } from "./views.js";

let t: TestCompany;
afterEach(() => t.restore());

it("HQ starts again and still names a mail the same, so a device keeps the only copy of a changed text", async () => {
  t = setUpCompany(true);
  const a: Approval = { id: "1", kind: "mail", who: "sales", label: "Lena", summary: "mail to kim@shop.example: Date", payload: {}, time: "2031-01-06T09:00:00+01:00", status: "open" };
  const before = draftKey(a);
  vi.resetModules();
  const again = await import("./views.js");
  (await import("@avs/core")).paths.state = paths.state;
  expect(again.draftKey({ ...a, status: "begun", sending: { since: a.time, changed: true } })).toBe(before);
  expect(again.draftKey({ ...a, time: "2031-01-06T09:00:01+01:00" })).not.toBe(before);
});
