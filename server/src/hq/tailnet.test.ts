import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance } from "@avs/core";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp, hqRemote } from "./app.js";
import { passwordStore, sessionValid, setPassword, signIn, verifyPassword } from "./password.js";
import { hqLinkText, hqSettings } from "./auth.js";
import { forgetTailnet, inLocalNetwork, tailnet, tailnetAllowed, type Self } from "./tailnet.js";

// The Zentrale in the founder's Tailscale network: Tailscale says who asks; this Mac itself never gets in.

let t: TestCompany;
const saved = { self: tailnet.self, whois: tailnet.whois, cert: tailnet.cert }; // the port follows instance.json
const SELF: Self = { dns: "mini.example-tailnet.ts.net", ip: "100.64.0.1", ips: ["100.64.0.1", "fd7a::1"], node: "n-mini", login: "robin@example.org" };
const people: Record<string, [string, string]> = { "100.64.0.1": ["n-mini", "robin@example.org"], "100.64.0.9": ["n-mini", "robin@example.org"], "100.64.0.2": ["n-phone", "robin@example.org"],
  "100.64.0.3": ["n-guest", "guest@example.org"] };
beforeEach(() => {
  t = setUpCompany();
  forgetTailnet();
  tailnet.self = () => SELF;
  tailnet.whois = (ip) => people[ip] ?? null;
});
afterEach(() => {
  Object.assign(tailnet, saved);
  forgetTailnet();
  t.restore();
});

describe("the Zentrale over Tailscale", () => {
  it("only the founder's other devices get in, not this Mac and not someone else's", () => {
    expect(tailnetAllowed("100.64.0.2")).toBe(true);
    expect(tailnetAllowed("100.64.0.1")).toBe(false); // the agents run here
    expect(tailnetAllowed("::ffff:100.64.0.1")).toBe(false);
    expect(tailnetAllowed("100.64.0.9")).toBe(false); // another address, but the same node: still this Mac
    expect(tailnetAllowed("::ffff:100.64.0.2")).toBe(true);
    expect(tailnetAllowed("100.64.0.3")).toBe(false);
    expect(tailnetAllowed("127.0.0.1")).toBe(false);
    expect(tailnetAllowed("100.64.0.2", null)).toBe(false); // Tailscale does not run
  });

  it("once chosen, the internet address only points to the Tailscale address, and the bot sends that", async () => {
    instance.values = { ...instance.values, hq_access: "tailscale" } as never;
    const r = await hqApp().request("/situation");
    expect(r.status).toBe(403);
    expect(await r.text()).toContain("only in your Tailscale network: https://mini.example-tailnet.ts.net:8790");
    expect((await hqApp().request("/signin?t=x")).status).toBe(403);
    expect(hqLinkText()).toContain("https://mini.example-tailnet.ts.net:8790");
    expect(hqLinkText()).not.toContain("signin");
  });

  it("the Tailscale app refuses a request whose address Tailscale does not know", async () => {
    const r = await hqApp({ tailnet: true }).request("/situation");
    expect(r.status).toBe(401);
  });
});

describe("the password for this Mac", () => {
  let stored: string | null;
  const savedStore = { ...passwordStore };
  const savedRemote = { ...hqRemote };
  beforeEach(() => {
    stored = null;
    passwordStore.get = () => stored;
    passwordStore.set = (v) => {
      stored = v;
      return true;
    };
  });
  afterEach(() => {
    Object.assign(passwordStore, savedStore);
    Object.assign(hqRemote, savedRemote);
  });
  const from = (ip: string) => {
    hqRemote.of = () => ip;
  };
  const login = (password: string) => hqApp({ tailnet: true }).request("/login", { method: "POST",
    headers: { "X-Zentrale": "1", "Content-Type": "application/json" }, body: JSON.stringify({ password }) });

  it("only a fingerprint is kept, and a wrong password does not match", () => {
    expect(setPassword("short")).toBe(false);
    expect(setPassword("a long enough secret")).toBe(true);
    expect(stored).toMatch(/^scrypt\$\d+\$/);
    expect(stored).not.toContain("secret");
    expect(verifyPassword("a long enough secret", stored!)).toBe(true);
    expect(verifyPassword("a long enough secreT", stored!)).toBe(false);
  });

  it("this Mac signs in with the password; the session works only from this Mac", async () => {
    setPassword("a long enough secret");
    from("100.64.0.1");
    expect((await hqApp({ tailnet: true }).request("/situation")).status).toBe(401);
    const page = await hqApp({ tailnet: true }).request("/");
    expect(await page.text()).toContain("asks for its password");
    expect((await login("wrong one")).status).toBe(401);
    const ok = await login("a long enough secret");
    expect(ok.status).toBe(204);
    const cookie = ok.headers.get("Set-Cookie")!.split(";")[0];
    expect(ok.headers.get("Set-Cookie")).toContain("HttpOnly; Secure; SameSite=Strict");
    expect((await hqApp({ tailnet: true }).request("/situation", { headers: { Cookie: cookie } })).status).toBe(200);
    from("100.64.0.3"); // someone else's device does not get in with it
    expect((await hqApp({ tailnet: true }).request("/situation", { headers: { Cookie: cookie } })).status).toBe(401);
    from("100.64.0.2"); // the founder's phone needs no password
    expect((await hqApp({ tailnet: true }).request("/situation")).status).toBe(200);
    expect((await login("a long enough secret")).status, "only this Mac signs in with the password").toBe(403);
  });

  it("five wrong tries lock it; a new password ends every session", async () => {
    setPassword("a long enough secret");
    from("100.64.0.1");
    for (let i = 0; i < 5; i++) await login("wrong");
    const locked = await login("a long enough secret");
    expect(locked.status).toBe(429);
    expect(await locked.text()).toContain("wait 15 minutes");
    expect(signIn("a long enough secret")).toBe("locked");
    expect(sessionValid("anything")).toBe(false);
  });

  it("in the local network every device signs in with the password; other addresses do not get in", async () => {
    setPassword("a long enough secret");
    instance.values = { ...instance.values, hq_access: "tailscale" } as never; // as on an installation that chose Tailscale
    const lan = (path: string, init?: RequestInit) => hqApp({ lan: true }).request(path, init);
    from("192.168.0.42");
    expect((await lan("/situation")).status).toBe(401);
    expect(await (await lan("/")).text()).toContain("asks for its password");
    const ok = await lan("/login", { method: "POST", headers: { "X-Zentrale": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ password: "a long enough secret" }) });
    expect(ok.status).toBe(204);
    const cookie = ok.headers.get("Set-Cookie")!.split(";")[0];
    expect((await lan("/situation", { headers: { Cookie: cookie } })).status).toBe(200);
    from("100.64.0.2"); // a Tailscale address is not the local network, not even the founder's phone
    expect((await lan("/situation", { headers: { Cookie: cookie } })).status).toBe(401);
    from("203.0.113.7"); // nor an address from the internet
    expect((await lan("/situation", { headers: { Cookie: cookie } })).status).toBe(401);
    expect((await lan("/login", { method: "POST", headers: { "X-Zentrale": "1" }, body: "{}" })).status).toBe(403);
    expect([inLocalNetwork("10.1.2.3"), inLocalNetwork("172.20.0.1"), inLocalNetwork("172.32.0.1"), inLocalNetwork("::ffff:192.168.1.5"),
      inLocalNetwork("fd7a:115c:a1e0::1"), inLocalNetwork("100.64.0.2")]).toEqual([true, true, false, true, false, false]);
  });

  it("without a password it says how to set one", async () => {
    from("100.64.0.1");
    const r = await login("whatever it is");
    expect([r.status, await r.text()]).toEqual([403, "No password set yet. In the terminal on this Mac: tpng password"]);
  });
});

describe("a second installation on the same Mac", () => {
  it("listens in the tailnet on its own port", () => {
    const stored = instance.values;
    try {
      expect(tailnet.port).toBe(8790);
      instance.values = { ...stored, ports: { hq: 8890, hq_tailnet: 8891 } };
      expect([hqSettings.port, tailnet.port]).toEqual([8890, 8891]);
    } finally {
      instance.values = stored;
    }
  });
});
