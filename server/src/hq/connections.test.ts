import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentials, instance, paths } from "@avs/core";
import { mailFiles } from "@avs/mail";
import { outsidePath } from "../agents/units/outside.js";
import { postizApi } from "@avs/social";
import { readInbox } from "../agents/units/messages.js";
import { settings } from "../agents/units/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { connectionsView, recentByConnection, type Connection } from "./connections.js";
import { setSwitch } from "./edits.js";

// Connections in HQ: every outside account in one place, who may use it, how far the team may go; never a key's value.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany(true);
});
afterEach(() => t.restore());

const view = async () => (await connectionsView()) as { connections: Connection[]; freedom: Record<string, string>; notes: Record<string, string | null> };
const one = (all: Connection[], id: string): Connection => {
  const c = all.find((x) => x.id === id);
  if (!c) throw new Error(`no connection ${id}`);
  return c;
};

describe("connections", () => {
  it("lists every kind of account with its state, its people and its freedom, without any key", async () => {
    credentials.get = (name) => (name === "resend" ? "re_secret_value" : null);
    const v = await view();
    const instagram = one(v.connections, "social-instagram");
    expect(instagram.state, "nothing is connected in Postiz").toBe("missing");
    expect(v.notes.social, "said once for all of social media").toContain("tpng setup postiz");
    expect(instagram.people.filter((p) => p.on).map((p) => p.name), "who posts: the answer field posts").toEqual(["Jonas"]);
    expect(instagram.freedom).toEqual(["post"]);
    const studio = one(v.connections, "mail-studio");
    expect(studio.state).toBe("on");
    expect(studio.people.filter((p) => p.on).map((p) => p.name)).toEqual(["Lena"]);
    expect(studio.connect).toMatchObject({ kind: "key", name: "resend" });
    expect(one(v.connections, "selling-stripe")).toMatchObject({ state: "missing", who: { kind: "shell" }, people: [] });
    expect(one(v.connections, "access-GitHub")).toMatchObject({ group: "apps", connect: { kind: "chatgpt" } });
    expect(one(v.connections, "access-Company mailbox")).toMatchObject({ group: "mail", state: "on" });
    credentials.get = () => null;
    expect(one((await view()).connections, "access-Company mailbox"), "no mailbox to read").toMatchObject({ state: "missing" });
    expect(v.freedom.post).toBe("self");
    expect(JSON.stringify(v), "a key's value never reaches HQ").not.toContain("re_secret_value");
  });

  it("shows the company's Postiz account as connected and the others as waiting to be chosen", async () => {
    credentials.get = (name) => (name === "postiz" ? "test-key" : null);
    postizApi.call = async () => [
      { id: "k1", identifier: "instagram-standalone", disabled: false, profile: "examplestudio", name: "Example Studio" },
      { id: "k2", identifier: "threads", disabled: false, profile: "someone", name: "Someone" },
      { id: "k3", identifier: "linkedin", disabled: false, profile: "page", name: "A page" },
    ];
    instance.values = { ...instance.values, postiz_accounts: { instagram: "examplestudio" } };
    const v = await view();
    expect(one(v.connections, "social-instagram")).toMatchObject({ state: "on", account: "Example Studio" });
    expect(one(v.connections, "social-threads")).toMatchObject({ state: "off", account: null });
    expect(one(v.connections, "social-threads").note).toContain("not yet the company's account");
    expect(one(v.connections, "social-k3")).toMatchObject({ state: "off", note: "tpng does not post there yet" });
  });

  it("lets the founder give and take a kind of outside work, and tells the person and the CEO", async () => {
    expect(await setSwitch({ what: "field", unit: "product", field: "posts", value: true })).toBe(true);
    expect(settings()[1].product.fields).toEqual(["posts"]);
    expect(readInbox("product").at(-1)!.text).toContain("post on the company's social media accounts");
    expect(readInbox("ceo").at(-1)!.text).toContain("Ben (Product) may now post");
    expect((await view()).connections.find((c) => c.id === "social-instagram")!.people.find((p) => p.id === "product")!.on).toBe(true);
    expect(await setSwitch({ what: "field", unit: "marketing", field: "website", value: false })).toBe(true);
    expect(settings()[1].marketing.fields).toEqual(["posts"]);
    expect(await setSwitch({ what: "field", unit: "marketing", field: "phone", value: true }), "only the known fields").toBeNull();
    expect(await setSwitch({ what: "field", unit: "nobody", field: "posts", value: true })).toBeNull();
  });

  it("shows accesses given by the CEO and fixed ones from the configuration", async () => {
    expect(await setSwitch({ what: "access", unit: "review", connection: "GitHub", value: true })).toBe(true);
    const github = one((await view()).connections, "access-GitHub");
    expect(github.people.find((p) => p.id === "review")).toMatchObject({ on: true, fixed: false });
    expect(github.people.find((p) => p.id === "sales")).toMatchObject({ on: false });
  });

  it("says what the team last did through each connection, newest first, from the shell's own records", () => {
    const line = (file: string, o: object) => {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, JSON.stringify(o) + "\n");
    };
    line(outsidePath(), { time: "2026-03-02T09:14:00", who: "Jonas (Marketing)", text: "Post 4 (instagram) is online: https://example.org/p/4" });
    line(outsidePath(), { time: "2026-03-02T10:02:00", who: "Lena (Sales)", text: "Mail to buyer@example.org: Your order" });
    line(outsidePath(), { time: "2026-03-02T11:00:00", who: "Lena (Sales)", text: "Mail to shop@example.net: Hello" });
    line(outsidePath(), { time: "2026-03-02T12:00:00", who: "CEO", text: "Website state abc is live at example.org (deployment x)." });
    line(mailFiles.sent, { time: "2026-03-02T10:01:30", to: "buyer@example.org", gmail_id: "g1" });
    line(mailFiles.sent, { time: "2026-03-02T11:00:10", to: "shop@example.net", resend_id: "r1" });
    writeFileSync(join(paths.state, "stripe_sales.json"), JSON.stringify({ last: 0, sales: {
      cs_1: { time: "2026-03-01T08:00:00", amount: 19, currency: "EUR", product: "Guide", customer: "a", link: null } } }));
    const r = recentByConnection();
    expect(r["social-instagram"]).toEqual([{ kind: "post", who: "Jonas", time: "2026-03-02T09:14:00", detail: null }]);
    expect(r["mail-gmail"], "sent through Gmail").toEqual([{ kind: "mail", who: "Lena", time: "2026-03-02T10:02:00", detail: "buyer@example.org" }]);
    expect(r["mail-studio"]![0]).toMatchObject({ who: "Lena", detail: "shop@example.net" });
    expect(r.website).toEqual([{ kind: "live", who: "CEO", time: "2026-03-02T12:00:00", detail: null }]);
    expect(r["selling-stripe"]).toEqual([{ kind: "sale", who: null, time: "2026-03-01T08:00:00", detail: "19 EUR" }]);
  });
});
