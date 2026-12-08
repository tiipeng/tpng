import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { credentials, logger } from "@avs/core";
import { rules } from "@avs/runtimes";
import { browserScript } from "@avs/tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askForBrowserHelp, hqHandoffs, temano } from "../agents/company/handoff.js";
import { readInbox } from "../agents/units/messages.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey, tokenMark } from "./auth.js";
import { browserAct, browserFrame, browserView, browserWorld, webAddress } from "./browser.js";
import { storeKey } from "./keys.js";
import { keepPasskey, loginsView, LOGINS, removeLogin, saveLogin, siteOf } from "./logins.js";
import { forYou } from "./views.js";

let t: TestCompany;
let vault: Record<string, string>;
const savedTemano = { ...temano };
const savedWorld = { ...browserWorld };

beforeEach(() => {
  t = setUpCompany(true);
  vault = {};
  vi.spyOn(credentials, "get").mockImplementation((n) => vault[n] ?? null);
  vi.spyOn(credentials, "has").mockImplementation((n) => n in vault);
  vi.spyOn(credentials, "store").mockImplementation((n, v) => Boolean((vault[n] = v)));
});
afterEach(() => {
  Object.assign(temano, savedTemano);
  Object.assign(browserWorld, savedWorld);
  vi.restoreAllMocks();
  t.restore();
});

describe("saved sign-ins", () => {
  it("a site is a host with an ending, never a bare ending, an address or a number", () => {
    expect(siteOf("https://www.Shop.example/login?x=1")).toBe("shop.example");
    expect(siteOf("shop.example:8443")).toBe("shop.example");
    for (const bad of ["", "com", "localhost", "10.0.0.1", "javascript:alert(1)", "a b"]) expect(siteOf(bad), bad).toBeNull();
  });

  it("HQ shows names only; a password stays with its site", () => {
    expect(saveLogin({ site: "shop.example", user: "sam", password: "pw-1" })).toBe(true);
    const [l] = loginsView().logins;
    expect(JSON.stringify(browserView())).not.toContain("pw-1");
    expect(saveLogin({ id: l.id, site: "evil.example", user: "sam" })).toContain("enter the password again");
    expect(saveLogin({ id: l.id, site: "shop.example", user: "eva" })).toBe(true);
    expect(vault[LOGINS]).toContain("pw-1");
    expect(loginsView().logins).toEqual([{ id: l.id, site: "shop.example", user: "eva" }]);
    expect(removeLogin(l.id)).toBe(true);
    expect(removeLogin(l.id)).toBe(false);
  });

  it("a vault that does not open is never overwritten, and no pasted key replaces it", () => {
    vault[LOGINS] = "";
    expect(loginsView().problem).toContain("do not open");
    expect(() => saveLogin({ site: "shop.example", password: "x" })).toThrow();
    expect(() => keepPasskey({ credentialId: "a", isResidentCredential: true, privateKey: "k", signCount: 1 })).toThrow();
    expect(storeKey({ service: credentials.entry(LOGINS), value: "{}" })).toContain("belongs to HQ");
  });
});

describe("a step in the company's browser without Temano", () => {
  it("waits in HQ without a deadline and wakes the agent when the founder hands back", async () => {
    temano.run = () => null;
    expect(await askForBrowserHelp("sales", "Lena (Sales)", "Sign in at the marketplace", "https://shop.example/login")).toContain("in HQ");
    expect(await askForBrowserHelp("sales", "Lena (Sales)", "again")).toContain("still open");
    await askForBrowserHelp("ceo", "CEO", "Look at this", "file:///etc/passwd");
    expect(hqHandoffs().map((h) => h.url)).toEqual(["https://shop.example/login", ""]);
    const item = forYou().find((f) => f.browser)!;
    expect(item).toMatchObject({ title: "Sign in at the marketplace", from: "Lena (Sales)", page: "https://shop.example/login" });
    expect(await browserAct({ do: "close", request: item.browser })).toBe(true);
    expect(JSON.stringify(readInbox("sales"))).toContain("handed back");
    expect(await browserAct({ do: "decline", request: item.browser })).toContain("no longer open");
    expect(await browserAct({ do: "decline", request: "__proto__" })).toContain("no longer open");
  });
});

describe("who reaches the browser", () => {
  it("only the signed-in founder from HQ's own page", async () => {
    const app = hqApp();
    const Cookie = `z=${tokenMark(hqKey.key())}`;
    expect((await app.request("/browser/frame")).status).toBe(401);
    expect((await app.request("/browser/frame", { headers: { Cookie } })).status, "a picture needs HQ's header").toBe(401);
    expect(await (await app.request("/browser/frame", { headers: { Cookie, "X-HQ": "1" } })).json()).toEqual({ open: false });
    expect((await app.request("/browser", { method: "POST", headers: { Cookie }, body: '{"do":"open"}' })).status).toBe(401);
    expect((await app.request("/login_entry", { method: "POST", headers: { "X-HQ": "1" }, body: "{}" })).status).toBe(401);
  });

  it("opens web addresses only", () => {
    expect(webAddress("shop.example/login")).toBe("https://shop.example/login");
    expect(webAddress("shop.example:8443")).toBe("https://shop.example:8443/");
    for (const bad of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/html,x", "view-source:https://a.example", ""]) expect(webAddress(bad), bad).toBeNull();
  });
});

// with a real Chromium: TPNG_TEST_CHROMIUM=<its program> npx vitest run server/src/hq/browser.test.ts
const chromium = process.env.TPNG_TEST_CHROMIUM;
const PAGE = `<!doctype html><body style="margin:0"><input id="u" style="position:absolute;top:0;left:0;width:390px;height:60px">
<input id="p" type="password" style="position:absolute;top:100px;left:0;width:390px;height:60px">
<iframe src="/inner" style="position:absolute;top:200px;left:0;width:390px;height:80px;border:0"></iframe>
<button style="position:absolute;top:300px;left:0;width:390px;height:60px" onclick="make()">make</button>
<button style="position:absolute;top:400px;left:0;width:390px;height:60px" onclick="use()">use</button>
<button style="position:absolute;top:500px;left:0;width:390px;height:60px" onclick="report('confirm:'+confirm('Sure?'))">ask</button>
<script>
const report = (s) => fetch("/report", { method: "POST", body: s });
document.addEventListener("change", (e) => report(e.target.id + ":" + e.target.value));
const b = (n) => crypto.getRandomValues(new Uint8Array(n));
const make = () => navigator.credentials.create({ publicKey: { challenge: b(16), rp: { name: "x" }, user: { id: b(8), name: "sam", displayName: "Sam" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" } } }).then((c) => report("made:" + c.id), (e) => report("no:" + e.name));
const use = () => navigator.credentials.get({ publicKey: { challenge: b(16), userVerification: "required" } }).then((c) => report("used:" + c.id), (e) => report("no:" + e.name));
</script>`;

describe.skipIf(!chromium)("with a real Chromium", () => {
  let server: Server;
  let heard: string[];
  let dir: string;
  let port: number;
  const until = async (what: () => boolean) => {
    for (let i = 0; i < 80 && !what(); i++) await new Promise((ok) => setTimeout(ok, 100));
    expect(what(), heard.join(" | ")).toBe(true);
  };
  const tap = (y: number) => browserAct({ do: "tap", x: 0.5, y: y / 800 });
  const go = async (host: string) => {
    await browserAct({ do: "go", url: `http://${host}:${port}/` });
    for (let i = 0; i < 80 && (await browserFrame(0)).host !== host; i++) await new Promise((ok) => setTimeout(ok, 100));
    await new Promise((ok) => setTimeout(ok, 500));
  };
  beforeEach(async () => {
    heard = [];
    dir = mkdtempSync(join(tmpdir(), "hq-browser-"));
    vi.spyOn(rules, "signedIn", "get").mockReturnValue(join(dir, "profile"));
    mkdirSync(join(dir, "profile"));
    // on Linux as in an installation: through the script, in its cage
    const script = join(dir, "browser.sh");
    writeFileSync(script, browserScript({ chromium: chromium!, profile: join(dir, "profile"), hidden: [homedir()], readable: [] }, true), { mode: 0o755 });
    browserWorld.program = () => (process.platform === "linux" ? script : chromium!);
    browserWorld.busy = () => false;
    server = createServer((q, r) => {
      let body = "";
      q.on("data", (d) => (body += d)).on("end", () => {
        if (q.url === "/report") heard.push(body);
        r.setHeader("Content-Type", "text/html");
        r.end(q.url === "/inner" ? '<body style="margin:0"><input type="password" style="width:390px;height:80px">' : PAGE);
      });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    await browserAct({ do: "close" });
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it("shows the page, types, fills a saved sign-in only on its site, and keeps passkeys in the vault", async () => {
    const logged = vi.spyOn(logger, "log");
    saveLogin({ site: "login.localhost", user: "sam", password: "secret-1" });
    const [{ id }] = loginsView().logins;
    expect(await browserAct({ do: "open", w: 390, h: 800 })).toBe(true);
    await go("login.localhost");
    const f = await browserFrame(0);
    expect(f).toMatchObject({ open: true, fits: [{ id }], w: 390, h: 800 });
    expect(String(f.image).startsWith("/9j/")).toBe(true);

    expect(await browserAct({ do: "fill", id }), "no field tapped").toContain("Tap the field");
    await tap(30);
    expect(await browserAct({ do: "fill", id })).toBe(true);
    await tap(130);
    expect(await browserAct({ do: "fill", id })).toBe(true);
    await tap(30);
    await until(() => heard.includes("u:sam") && heard.includes("p:secret-1"));
    await browserAct({ do: "text", text: "Ab 1!" });
    await browserAct({ do: "key", key: "Tab" });
    await until(() => heard.some((h) => h.startsWith("u:") && h.includes("Ab 1!")));
    await tap(240);
    expect(await browserAct({ do: "fill", id }), "a frame inside the page").toContain("another site");

    await tap(530);
    for (let i = 0; i < 50 && !(await browserFrame(0)).dialog; i++) await new Promise((ok) => setTimeout(ok, 100));
    expect((await browserFrame(0)).dialog).toEqual({ kind: "confirm", text: "Sure?" });
    await browserAct({ do: "dialog", ok: true });
    await until(() => heard.includes("confirm:true"));

    expect(await browserAct({ do: "passkeys", on: true })).toBe(true);
    await tap(330);
    await until(() => heard.some((h) => h.startsWith("made:")));
    await until(() => loginsView().passkeys.length === 1);
    expect(loginsView().passkeys[0].site).toBe("login.localhost");

    for (const host of ["evil.localhost", "login.localhost.evil.localhost", "xlogin.localhost"]) {
      await go(host);
      await tap(130);
      expect(await browserAct({ do: "fill", id }), host).toContain("does not belong");
      expect((await browserFrame(0)).fits).toEqual([]);
    }
    expect(heard.filter((h) => h.includes("secret-1"))).toHaveLength(1);

    // the next session signs in with the passkey from the vault
    await browserAct({ do: "close" });
    expect(await browserFrame(0)).toEqual({ open: false });
    expect(await browserAct({ do: "open", w: 390, h: 800 })).toBe(true);
    await go("login.localhost");
    await browserAct({ do: "passkeys", on: true });
    await tap(430);
    const made = heard.find((h) => h.startsWith("made:"))!.slice(5);
    await until(() => heard.includes("used:" + made));
    expect(JSON.stringify(logged.mock.calls)).toContain("opened the company's browser");
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/secret-1|Ab 1!/);
  }, 90_000);
});
