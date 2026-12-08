import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials, instance, oauth, oauthFiles, oauthNetwork } from "@avs/core";
import { inbox, mailFiles, outreach, type GmailConnection } from "@avs/mail";
import { blueskyApi } from "@avs/social";
import { readInbox } from "../agents/units/messages.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey } from "./auth.js";
import { connectionsView } from "./connections.js";

// Connecting from HQ: sign in at the provider, come back without HQ's cookie, disconnect again; never a value shown.

let t: TestCompany;
const savedKey = { ...hqKey };
// the test company answers every credential with nothing; here the real store works, in a folder of the test
const real = { get: credentials.get, has: credentials.has };
const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.y`;

beforeEach(() => {
  t = setUpCompany(true);
  Object.assign(credentials, real);
  vi.stubEnv("TPNG_SECRETS", "vault");
  vi.stubEnv("TPNG_SECRETS_DIR", join(t.tmp, "secrets"));
  oauthFiles.signIns = join(t.tmp, "signins.json");
  hqKey.key = () => "secret-123";
  vi.spyOn(oauthNetwork, "post").mockImplementation(async (url) => (url.endsWith("/token")
    ? { status: 200, body: { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, id_token: idToken("team@mail.example"),
      scope: "openid https://mail.google.com/" } }
    : { status: 200, body: {} }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  Object.assign(hqKey, savedKey);
  t.restore();
});

const signedIn = async () => {
  const r = await hqApp().request("/signin?t=secret-123");
  return r.headers.get("Set-Cookie")!.split(";")[0];
};
const post = (cookie: string, path: string, data: unknown) => hqApp().request(path, { method: "POST", body: JSON.stringify(data),
  headers: { Cookie: cookie, "X-HQ": "1", "Content-Type": "application/json" } });

describe("connecting from HQ", () => {
  it("sets up the Google app once, signs in and comes back without HQ's cookie", async () => {
    const cookie = await signedIn();
    expect(await (await post(cookie, "/connect/start", { provider: "google", origin: "https://hq.example.com" })).text()).toContain("not set up");
    expect((await post(cookie, "/connect/app", { provider: "google", client_id: "id-1", client_secret: "secret-1" })).status).toBe(204);
    expect((await post(cookie, "/connect/start", { provider: "google", origin: "https://hq.example.com/x" })).status).toBe(400);
    const r = await post(cookie, "/connect/start", { provider: "google", origin: "https://hq.example.com" });
    const url = new URL(((await r.json()) as { url: string }).url);
    expect(url.searchParams.get("redirect_uri")).toBe("https://hq.example.com/connect/callback");
    // starting needs the sign-in to HQ; the way back does not, the state proves it
    expect((await hqApp().request("/connect/start", { method: "POST", body: "{}", headers: { "X-HQ": "1" } })).status).toBe(401);
    const back = await hqApp().request(`/connect/callback?state=${url.searchParams.get("state")}&code=c-1`);
    expect(back.status).toBe(200);
    const page = await back.text();
    expect(page).toContain("team@mail.example");
    expect(page).toContain('url=/#connections');
    expect(page).not.toContain("at-1");
    expect(oauth.account("google")).toEqual({ address: "team@mail.example", ended: false });
    expect(readInbox("ceo").at(-1)!.text).toContain("connected Google (team@mail.example)");
    // the same answer a second time, or a made-up one, changes nothing
    expect((await hqApp().request(`/connect/callback?state=${url.searchParams.get("state")}&code=c-1`)).status).toBe(400);
    expect(await (await hqApp().request("/connect/callback?error=access_denied")).text()).toContain("did not allow");

    const view = await connectionsView() as { connections: { id: string; state: string; account: string | null; disconnect: boolean }[] };
    const gmail = view.connections.find((c) => c.id === "mail-gmail")!;
    expect(gmail).toMatchObject({ state: "on", account: "team@mail.example", disconnect: true });
    expect(JSON.stringify(view)).not.toContain("secret-1");
  });

  it("signs in with Meta from an HQ on plain http through the https relay page, and posts then go straight to Meta", async () => {
    const cookie = await signedIn();
    const origin = "http://hq.example.internal:8790";
    expect((await post(cookie, "/connect/app", { provider: "facebook", client_id: "app-1", client_secret: "app-secret" })).status).toBe(204);
    expect(await (await post(cookie, "/connect/start", { provider: "facebook", origin })).text()).toContain("only to an https address");
    instance.values = { ...instance.values, sign_in_relay: "https://relay.example.com/back" };
    const view = async () => (await connectionsView() as { connections: { id: string; state: string; account: string | null; connect: unknown;
      disconnect: boolean }[] }).connections;
    expect((await view()).find((c) => c.id === "social-instagram")).toMatchObject({ state: "missing",
      connect: { kind: "signin", provider: "facebook", relay: "https://relay.example.com/back" } });
    const url = new URL(((await (await post(cookie, "/connect/start", { provider: "facebook", origin })).json()) as { url: string }).url);
    expect(url.searchParams.get("redirect_uri")).toBe("https://relay.example.com/back");
    const state = url.searchParams.get("state") ?? "";
    expect(Buffer.from(state.split(".")[0], "base64url").toString()).toBe(origin);
    const answers = [{ access_token: "short" }, { access_token: "long" }, { data: [{ id: "p1", name: "Soap Works", access_token: "page-token",
      instagram_business_account: { id: "ig1", username: "soapworks" } }] }];
    vi.spyOn(oauthNetwork, "get").mockImplementation(async () => ({ status: 200, body: answers.shift() ?? {} }));
    // a Mac's own HQ (localhost) needs no relay
    expect((await post(cookie, "/connect/start", { provider: "facebook", origin: "http://127.0.0.1:8790" })).status).toBe(200);
    const back = await hqApp().request(`/connect/callback?state=${state}&code=c-1`);
    expect(await back.text()).toContain("Soap Works");
    expect(readInbox("ceo").at(-1)!.text).toContain("go straight to Meta");
    const after = await view();
    expect(after.find((c) => c.id === "social-facebook")).toMatchObject({ state: "on", account: "Soap Works", disconnect: true });
    expect(after.find((c) => c.id === "social-instagram")).toMatchObject({ state: "on", account: "@soapworks" });
    expect(JSON.stringify(after)).not.toContain("page-token");
  });

  it("the relay page passes an answer on only to an http address inside a private network", () => {
    const script = readFileSync(new URL("../../../docs/sign-in-relay.js", import.meta.url), "utf8");
    const goesTo = (origin: string) => {
      const search = `?code=c-1&state=${Buffer.from(origin).toString("base64url")}.abc`;
      let to = "";
      new Function("location", "document", script)({ search, replace: (u: string) => (to = u) }, { getElementById: () => ({}) });
      return to && to === `${origin}/connect/callback${search}`;
    };
    for (const o of ["http://hq.tail1.ts.net:8790", "http://hq:8790", "http://hq.local", "http://192.168.1.5:8790", "http://10.0.0.2", "http://100.100.1.2:8790"]) {
      expect(goesTo(o), o).toBe(true);
    }
    for (const o of ["https://evil.example", "http://evil.example", "http://ts.net.evil.example", "http://evilts.net", "http://100.1.1.1", "http://172.32.0.1",
      "http://10.0.0.2@evil.example", "http://hq.local/x", "http://134744072", "http://hq\n.evil.example", "javascript:alert(1)", ""]) {
      expect(goesTo(o), o).toBeFalsy();
    }
  });

  it("disconnecting deletes the sign-in or the key and tells the CEO", async () => {
    const cookie = await signedIn();
    credentials.store("gumroad", "token-1");
    expect((await post(cookie, "/disconnect", { id: "selling-gumroad" })).status).toBe(204);
    expect(credentials.has("gumroad")).toBe(false);
    expect(readInbox("ceo").at(-1)!.text).toContain("disconnected selling-gumroad");
    expect(await (await post(cookie, "/disconnect", { id: "social-tiktok" })).text()).toContain("not disconnected here");

    oauth.setApp("google", "id-1", "secret-1");
    const url = new URL(oauth.start("google", "https://hq.example.com/connect/callback"));
    await oauth.finish(url.searchParams.get("state")!, "c-1");
    expect((await post(cookie, "/disconnect", { id: "mail-gmail" })).status).toBe(204);
    expect(oauth.account("google")).toBeNull();
    expect(vi.mocked(oauthNetwork.post).mock.calls.at(-1)).toEqual(["https://oauth2.googleapis.com/revoke", { token: "rt-1" }]);
  });

  it("connects Bluesky with an app password, after Bluesky took it", async () => {
    const cookie = await signedIn();
    const ask = vi.spyOn(blueskyApi, "send");
    const data = { handle: "@Soapworks", password: "abcd-efgh-ijkl-mnop" };
    expect(await (await post(cookie, "/connect/bluesky", { ...data, password: "my-password" })).text()).toContain("not the password");
    expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce({ status: 401, body: { error: "AuthenticationRequired" } });
    expect(await (await post(cookie, "/connect/bluesky", data)).text()).toContain("does not accept");
    expect(credentials.has("bluesky")).toBe(false);
    ask.mockResolvedValue({ status: 200, body: { did: "did:plc:soap", handle: "soapworks.bsky.social", accessJwt: "jwt-1" } });
    expect((await post(cookie, "/connect/bluesky", data)).status).toBe(204);
    expect(ask.mock.lastCall?.[1]?.json).toEqual({ identifier: "soapworks.bsky.social", password: "abcd-efgh-ijkl-mnop" });
    const line = async () => (await connectionsView() as { connections: { id: string; state: string; account: string; disconnect: boolean }[] })
      .connections.find((c) => c.id === "social-bluesky")!;
    expect(await line()).toMatchObject({ state: "on", account: "@soapworks.bsky.social", disconnect: true });
    expect(JSON.stringify([await line(), readInbox("ceo")])).not.toContain("abcd-efgh");
    expect((await post(cookie, "/disconnect", { id: "social-bluesky" })).status).toBe(204);
    expect((await line()).state).toBe("missing");
  });

  it("connects the mailbox with an app password, after Gmail took it", async () => {
    const cookie = await signedIn();
    const connect = vi.spyOn(inbox.mailNetwork, "gmailConnect");
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "x@example.invalid", receiving_checked: false }));
    const data = { address: "Team@mail.example", password: "abcd efgh ijkl mnop" };
    expect(await (await post(cookie, "/connect/mailbox", { ...data, password: "my-password" })).text()).toContain("16 letters");
    expect(connect).not.toHaveBeenCalled();
    connect.mockRejectedValueOnce(Object.assign(new Error("no"), { authenticationFailed: true }));
    expect(await (await post(cookie, "/connect/mailbox", data)).text()).toContain("does not accept");
    expect(credentials.has("gmail")).toBe(false);
    connect.mockResolvedValue({ logout: async () => undefined } as unknown as GmailConnection);
    expect((await post(cookie, "/connect/mailbox", data)).status).toBe(204);
    expect(connect).toHaveBeenLastCalledWith("team@mail.example", { password: "abcdefghijklmnop" });
    expect(credentials.get("gmail")).toBe("abcdefghijklmnop");
    expect(JSON.parse(readFileSync(mailFiles.sender, "utf8"))).toMatchObject({ from: "team@mail.example", receiving_checked: true, gmail: { address: "team@mail.example" } });
    const gmail = (await connectionsView() as { connections: { id: string; state: string; account: string }[] }).connections.find((c) => c.id === "mail-gmail")!;
    expect([gmail.state, gmail.account]).toEqual(["on", "team@mail.example"]);
    expect(JSON.stringify(readInbox("ceo"))).not.toContain("abcdefgh");
  });

  it("connects a mailbox at any other provider, after it took the password for reading and for sending", async () => {
    const cookie = await signedIn();
    const connect = vi.spyOn(inbox.mailNetwork, "gmailConnect").mockResolvedValue({ logout: async () => undefined } as unknown as GmailConnection);
    const check = vi.spyOn(outreach.transport, "smtpCheck").mockRejectedValueOnce(Object.assign(new Error("no"), { code: "EAUTH" })).mockResolvedValue();
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "x@example.invalid", receiving_checked: false }));
    const data = { address: "info@carpenter.example", password: "pass with space", imap: "imap.host.example", smtp: "smtp.host.example" };
    expect(await (await post(cookie, "/connect/mailbox", { ...data, smtp: "" })).text()).toContain("servers");
    expect(connect).not.toHaveBeenCalled();
    expect(await (await post(cookie, "/connect/mailbox", data)).text()).toContain("does not accept");
    expect(credentials.has("gmail")).toBe(false);
    expect((await post(cookie, "/connect/mailbox", data)).status).toBe(204);
    expect(connect).toHaveBeenLastCalledWith("info@carpenter.example", { password: "pass with space" }, "imap.host.example");
    expect(check).toHaveBeenLastCalledWith("info@carpenter.example", { password: "pass with space" }, "smtp.host.example");
    expect(await inbox.gmailSignIn()).toMatchObject({ auth: { password: "pass with space" }, hosts: { imap: "imap.host.example", smtp: "smtp.host.example" } });
    const state = async () => Object.fromEntries((await connectionsView() as { connections: { id: string; state: string }[] }).connections.map((c) => [c.id, c.state]));
    expect(await state()).toMatchObject({ "mail-other": "on", "mail-gmail": "missing" });
    expect((await post(cookie, "/disconnect", { id: "mail-other" })).status).toBe(204);
    expect((await state())["mail-other"]).toBe("missing");
  });
});
