import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance, paths } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { readInbox } from "../agents/units/messages.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey } from "./auth.js";
import { assignCompanyKey, keychain, keyLines, keyProjects, keysText, storeKey } from "./keys.js";

// Keys from the Zentrale: into the keychain through standard input, assigned to a project, never shown again.

let t: TestCompany;
let stored: Record<string, string>;
let restarts: number;
const saved = { ...keychain };
const savedKey = { ...hqKey };

beforeEach(() => {
  t = setUpCompany(true);
  stored = {};
  restarts = 0;
  keychain.store = (service, value) => {
    stored[service] = value;
    return true;
  };
  keychain.exists = (service) => service in stored;
  keychain.restartProjects = () => {
    restarts++;
  };
  mkdirSync(join(t.tmp, "projects", "invoice-helper"), { recursive: true });
  companyProjects.projectFolders = () => [join(t.tmp, "projects", "invoice-helper"), join(t.tmp, "projects"), join(t.tmp, "elsewhere", "x")];
  // a copy of the configuration: the test writes instance.json, never the example's own
  const config = join(t.tmp, "config");
  cpSync(paths.config, config, { recursive: true });
  Object.assign(paths, { config });
  instance.reload();
  writeFileSync(join(config, "instance.json"), JSON.stringify({ ...instance.values, project_secrets: {} }, null, 2) + "\n");
  instance.reload();
  hqKey.key = () => "secret-123";
});
afterEach(() => {
  Object.assign(keychain, saved);
  Object.assign(hqKey, savedKey);
  instance.reload();
  t.restore();
});

describe("keys from the Zentrale", () => {
  it("stores the key, assigns it to the project, restarts the project servers and shows only names", async () => {
    expect(storeKey({ service: "avs-helper-live", value: " sk_live_x\"y ", project: "invoice-helper", key: "checkout-live" })).toBe(true);
    expect(stored["avs-helper-live"]).toBe('sk_live_x"y');
    expect(instance.values.project_secrets?.["invoice-helper"]).toEqual({ "checkout-live": "avs-helper-live" });
    expect(JSON.parse(readFileSync(join(paths.config, "instance.json"), "utf8")).project_secrets["invoice-helper"]["checkout-live"]).toBe("avs-helper-live");
    expect(restarts).toBe(1);
    expect(keyLines()).toEqual([{ project: "invoice-helper", key: "checkout-live", service: "avs-helper-live", stored: true }]);
    const told = readInbox("ceo").at(-1)!.text;
    expect(told).toContain("avs-helper-live, assigned to invoice-helper as checkout-live");
    expect(told).not.toContain("sk_live");
    expect(t.logs.join("\n")).not.toContain("sk_live");
    // over HTTP the list holds names, never a value
    const signIn = await hqApp().request("/signin?t=secret-123");
    const cookie = signIn.headers.get("Set-Cookie")!.split(";")[0];
    const keys = await (await hqApp().request("/keys", { headers: { Cookie: cookie } })).text();
    expect(keys).toContain("avs-helper-live");
    expect(keys).not.toContain("sk_live");
  });

  it("only folders directly under the projects root are projects for a key", () => {
    expect(keyProjects()).toEqual(["invoice-helper"]);
  });

  it("a key without a project only goes into the keychain", () => {
    expect(storeKey({ service: "avs-stripe-read", value: "rk_x" })).toBe(true);
    expect(restarts).toBe(0);
    expect(instance.values.project_secrets).toEqual({});
  });

  it("refuses other programs' entries, the Zentrale's own, empty or multi-line keys and unknown projects", () => {
    expect(storeKey({ service: "login-google", value: "x" })).toContain("must start with avs-");
    expect(storeKey({ service: "avs-hq-password", value: "x" })).toContain("belongs to the Zentrale");
    expect(storeKey({ service: "avs-a1", value: "  " })).toContain("empty");
    expect(storeKey({ service: "avs-a1", value: "a\nb" })).toContain("one line");
    expect(storeKey({ service: "avs-a1", value: "x", project: "nothing", key: "k" })).toContain("no such project");
    expect(storeKey({ service: "avs-a1", value: "x", project: "invoice-helper", key: "Bad Key" })).toContain("small letters");
    expect(Object.keys(stored)).toEqual([]);
    keychain.store = () => false;
    expect(storeKey({ service: "avs-a1", value: "x" })).toContain("did not take");
  });

  it("a second installation on the Mac keeps to its own keychain names", async () => {
    instance.values = { ...instance.values, keychain_prefix: "avsfilm-" };
    expect(storeKey({ service: "avs-stripe-read", value: "x" }), "the first company's entry").toContain("must start with avsfilm-");
    expect(storeKey({ service: "avsfilm-hq", value: "x" })).toContain("belongs to the Zentrale");
    expect(storeKey({ service: "avsfilm-stripe-read", value: "rk_x" })).toBe(true);
    expect(Object.keys(stored)).toEqual(["avsfilm-stripe-read"]);
    const signIn = await hqApp().request("/signin?t=secret-123");
    const cookie = signIn.headers.get("Set-Cookie")!.split(";")[0];
    const r = await hqApp().request("/keys", { headers: { Cookie: cookie } });
    expect(((await r.json()) as { prefix: string }).prefix).toBe("avsfilm-");
  });

  it("the CEO gives a key the company already holds to another of its projects, never a new or foreign one", () => {
    expect(storeKey({ service: "avs-mail-send", value: "re_x", project: "invoice-helper", key: "receipt-mail" })).toBe(true);
    mkdirSync(join(t.tmp, "projects", "gift-band"), { recursive: true });
    writeFileSync(join(t.tmp, "projects", "gift-band", "server.json"), JSON.stringify({ command: ["x"], env: { MAIL: "{secret:withdrawal-mail}" } }));
    companyProjects.projectFolders = () => [join(t.tmp, "projects", "invoice-helper"), join(t.tmp, "projects", "gift-band")];
    // the CEO learns names and what is missing, never a value
    const text = keysText("Sam").join("\n");
    expect(text).toContain("the company holds avs-mail-send");
    expect(text).toContain("not assigned: gift-band (withdrawal-mail)");
    expect(text).toContain("only a key the company does not hold yet is for Sam");
    expect(text).not.toContain("re_x");
    // a foreign entry, a new key, a missing project or a bad name stay with the founder
    stored["login-google"] = "pw";
    expect(assignCompanyKey("gift-band", "withdrawal-mail", "login-google")).toContain("not a key the company already uses");
    expect(assignCompanyKey("gift-band", "withdrawal-mail", "avs-new-one")).toContain("not a key the company already uses");
    expect(assignCompanyKey("nothing", "withdrawal-mail", "avs-mail-send")).toContain("no project folder");
    expect(assignCompanyKey("gift-band", "Bad Key", "avs-mail-send")).toContain("small letters");
    expect(instance.values.project_secrets?.["gift-band"]).toBeUndefined();
    const before = restarts;
    expect(assignCompanyKey("gift-band", "withdrawal-mail", "avs-mail-send")).toContain("gift-band has avs-mail-send as withdrawal-mail now");
    expect(instance.values.project_secrets?.["gift-band"]).toEqual({ "withdrawal-mail": "avs-mail-send" });
    expect(restarts).toBe(before + 1);
    expect(keysText("Sam").join("\n")).not.toContain("not assigned");
    expect(assignCompanyKey("gift-band", "withdrawal-mail", "avs-mail-send")).toContain("already has");
    expect(restarts).toBe(before + 1);
    // an entry gone from the keychain is not handed out
    delete stored["avs-mail-send"];
    expect(assignCompanyKey("gift-band", "other-mail", "avs-mail-send")).toContain("not in the keychain");
  });
});
