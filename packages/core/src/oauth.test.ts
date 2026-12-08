import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials } from "./credentials.js";
import { instance } from "./instance.js";
import { oauth, oauthFiles, oauthNetwork } from "./oauth.js";

const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.y`;

describe("sign-in with a provider", () => {
  let dir: string;
  let calls: { url: string; form: Record<string, string> }[];
  let answers: { status: number; body: Record<string, unknown> }[];
  let now: number;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tpng-oauth-"));
    vi.stubEnv("TPNG_SECRETS", "vault");
    vi.stubEnv("TPNG_SECRETS_DIR", join(dir, "secrets"));
    oauthFiles.signIns = join(dir, "signins.json");
    calls = [];
    answers = [];
    now = 1_000_000;
    vi.spyOn(oauthNetwork, "post").mockImplementation(async (url, form) => {
      calls.push({ url, form });
      return answers.shift() ?? { status: 500, body: {} };
    });
    vi.spyOn(oauthNetwork, "get").mockImplementation(async (url) => {
      calls.push({ url, form: {} });
      return answers.shift() ?? { status: 500, body: {} };
    });
    vi.spyOn(oauthNetwork, "now").mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const signIn = async () => {
    const url = new URL(oauth.start("google", "https://hq.example.com/connect/callback"));
    answers.push({ status: 200, body: { access_token: "a1", refresh_token: "r1", expires_in: 3600, id_token: idToken("Team@Example.com"),
      scope: "openid https://mail.google.com/ https://www.googleapis.com/auth/userinfo.email" } });
    return { url, result: await oauth.finish(url.searchParams.get("state") ?? "", "code-1") };
  };

  it("a YouTube sign-in is known by its channel, and needs one", async () => {
    oauth.setApp("youtube", "id-1", "secret-1");
    const finish = async (items: unknown[]) => {
      const url = new URL(oauth.start("youtube", "https://hq.example.com/connect/callback"));
      answers.push({ status: 200, body: { access_token: "a1", refresh_token: "r1", expires_in: 3600,
        scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly" } }, { status: 200, body: { items } });
      return oauth.finish(url.searchParams.get("state") ?? "", "code-1");
    };
    await expect(finish([])).rejects.toThrow("no YouTube channel");
    expect(oauth.account("youtube")).toBeNull();
    expect(await finish([{ snippet: { title: "Soap Works" } }])).toEqual({ provider: "youtube", account: "Soap Works" });
  });

  it("needs the installation's own app before anyone can sign in", () => {
    expect(oauth.hasApp("google")).toBe(false);
    expect(() => oauth.start("google", "https://hq.example.com/connect/callback")).toThrow("not set up");
    expect(oauth.setApp("google", "id-1", "")).toContain("Both");
    expect(oauth.setApp("google", "id 1", "s")).toContain("without spaces");
    expect(oauth.setApp("google", "id-1.apps", "secret-1")).toBe(true);
    expect(oauth.hasApp("google")).toBe(true);
  });

  it("sends the founder to the provider with PKCE and keeps the account it gets back", async () => {
    oauth.setApp("google", "id-1", "secret-1");
    const { url, result } = await signIn();
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toContain("https://mail.google.com/");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(result).toEqual({ provider: "google", account: "team@example.com" });
    expect(calls[0].form).toMatchObject({ grant_type: "authorization_code", code: "code-1", client_id: "id-1", client_secret: "secret-1",
      redirect_uri: "https://hq.example.com/connect/callback" });
    expect(calls[0].form.code_verifier).toMatch(/^[\w-]{40,}$/);
    expect(oauth.account("google")).toEqual({ address: "team@example.com", ended: false });
    // a state is good for one sign-in only
    await expect(oauth.finish(url.searchParams.get("state") ?? "", "code-1")).rejects.toThrow("not known");
  });

  it("refuses an unknown state, a late answer and a sign-in without the mailbox", async () => {
    oauth.setApp("google", "id-1", "secret-1");
    await expect(oauth.finish("made-up", "c")).rejects.toThrow("not known");
    const late = new URL(oauth.start("google", "https://hq.example.com/connect/callback")).searchParams.get("state") ?? "";
    now += 11 * 60_000;
    await expect(oauth.finish(late, "c")).rejects.toThrow("too long");
    const partial = new URL(oauth.start("google", "https://hq.example.com/connect/callback")).searchParams.get("state") ?? "";
    answers.push({ status: 200, body: { access_token: "a", refresh_token: "r", scope: "openid email" } });
    await expect(oauth.finish(partial, "c")).rejects.toThrow("tick every box");
    expect(oauth.account("google")).toBeNull();
  });

  it("lends a fresh access token and renews it shortly before it runs out", async () => {
    oauth.setApp("google", "id-1", "secret-1");
    await signIn();
    expect(await oauth.access("google")).toEqual({ account: "team@example.com", token: "a1" });
    now += 3550_000;
    answers.push({ status: 200, body: { access_token: "a2", expires_in: 3600 } });
    expect(await oauth.access("google")).toEqual({ account: "team@example.com", token: "a2" });
    expect(calls[1].form).toMatchObject({ grant_type: "refresh_token", refresh_token: "r1" });
    expect(await oauth.access("google")).toEqual({ account: "team@example.com", token: "a2" });
    expect(calls).toHaveLength(2);
  });

  it("marks the sign-in as ended when the provider no longer accepts it", async () => {
    oauth.setApp("google", "id-1", "secret-1");
    await signIn();
    now += 4000_000;
    answers.push({ status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } });
    await expect(oauth.access("google")).rejects.toThrow("expired or revoked");
    expect(oauth.account("google")).toEqual({ address: "team@example.com", ended: true });
    expect(await oauth.access("google")).toBeNull();
  });

  it("signs in to Microsoft with the app tpng brings along, without a secret", async () => {
    // a founder of a small business makes no app at a provider: the installation ships tpng's own
    instance.values = { ...instance.values, sign_in_apps: { microsoft: { client_id: "tpng-ms" } } };
    try {
      expect(oauth.hasApp("microsoft")).toBe(true);
      expect(oauth.hasApp("google")).toBe(false);
      const url = new URL(oauth.start("microsoft", "http://127.0.0.1:8900/connect/callback"));
      expect(url.origin).toBe("https://login.microsoftonline.com");
      expect(url.searchParams.get("scope")).toContain("https://outlook.office.com/IMAP.AccessAsUser.All");
      const preferred = `x.${Buffer.from(JSON.stringify({ preferred_username: "Shop@Outlook.example" })).toString("base64url")}.y`;
      // Microsoft names granted scopes without their resource
      answers.push({ status: 200, body: { access_token: "m1", refresh_token: "mr1", expires_in: 3600, id_token: preferred,
        scope: "IMAP.AccessAsUser.All SMTP.Send openid email offline_access" } });
      expect(await oauth.finish(url.searchParams.get("state") ?? "", "code-m")).toEqual({ provider: "microsoft", account: "shop@outlook.example" });
      expect(calls[0].form).toMatchObject({ client_id: "tpng-ms", code: "code-m" });
      expect(calls[0].form).not.toHaveProperty("client_secret");
      now += 4000_000;
      answers.push({ status: 200, body: { access_token: "m2", expires_in: 3600 } });
      expect(await oauth.access("microsoft")).toEqual({ account: "shop@outlook.example", token: "m2" });
      expect(calls[1].form.scope).toContain("SMTP.Send");
    } finally {
      instance.reload();
    }
  });

  it("disconnecting asks the provider to forget the access and deletes the tokens", async () => {
    oauth.setApp("google", "id-1", "secret-1");
    await signIn();
    answers.push({ status: 200, body: {} });
    expect(await oauth.disconnect("google")).toBe(true);
    expect(calls[1]).toEqual({ url: "https://oauth2.googleapis.com/revoke", form: { token: "r1" } });
    expect(oauth.account("google")).toBeNull();
    expect(credentials.has("google-oauth-app")).toBe(true);
  });

  it("signs in with Facebook: a lasting access per shared Page, with the Instagram account linked to it", async () => {
    expect(oauth.setApp("facebook", "app-1", "")).toContain("Both");
    oauth.setApp("facebook", "app-1", "app-secret");
    const url = new URL(oauth.start("facebook", "https://relay.example.com/back", "http://hq.example.internal:8790"));
    expect(url.origin).toBe("https://www.facebook.com");
    expect(url.searchParams.get("scope")).toContain("pages_manage_posts,");
    expect(url.searchParams.get("code_challenge")).toBeNull();
    const state = url.searchParams.get("state") ?? "";
    // the relay page reads HQ's address from the state
    expect(Buffer.from(state.split(".")[0], "base64url").toString()).toBe("http://hq.example.internal:8790");
    answers.push({ status: 200, body: { access_token: "short" } },
      { status: 200, body: { access_token: "long", expires_in: 5_184_000 } },
      { status: 200, body: { data: [{ id: "p1", name: "Soap Works", access_token: "page-token",
        instagram_business_account: { id: "ig1", username: "soapworks" } }] } });
    expect(await oauth.finish(state, "code-f")).toEqual({ provider: "facebook", account: "Soap Works" });
    expect(calls[0].url).toContain("redirect_uri=https%3A%2F%2Frelay.example.com%2Fback");
    expect(calls[0].url).not.toContain("code_verifier");
    expect(calls[1].url).toContain("grant_type=fb_exchange_token");
    expect(oauth.account("facebook")).toEqual({ address: "Soap Works", ended: false,
      details: [{ id: "p1", name: "Soap Works", instagram: "soapworks" }] });
    // the Page's access does not run out
    now += 400 * 86_400_000;
    const a = await oauth.access("facebook");
    expect(a?.extra).toEqual([{ id: "p1", name: "Soap Works", token: "page-token", instagram: { id: "ig1", username: "soapworks" } }]);
    expect(calls).toHaveLength(3);
    oauth.end("facebook");
    expect(await oauth.access("facebook")).toBeNull();
  });

  it("refuses a Facebook sign-in that shared no Page", async () => {
    oauth.setApp("facebook", "app-1", "app-secret");
    const state = new URL(oauth.start("facebook", "https://hq.example.com/connect/callback")).searchParams.get("state") ?? "";
    answers.push({ status: 200, body: { access_token: "short" } }, { status: 200, body: { access_token: "long" } },
      { status: 200, body: { data: [] } });
    await expect(oauth.finish(state, "c")).rejects.toThrow("No Facebook Page");
    expect(oauth.account("facebook")).toBeNull();
  });

  it("keeps a Threads access alive by renewing it ten days before its sixty run out", async () => {
    oauth.setApp("threads", "th-1", "th-secret");
    const state = new URL(oauth.start("threads", "https://hq.example.com/connect/callback")).searchParams.get("state") ?? "";
    answers.push({ status: 200, body: { access_token: "short", user_id: 7 } },
      { status: 200, body: { access_token: "long-1", expires_in: 5_184_000 } },
      { status: 200, body: { id: "7", username: "soapworks" } });
    expect(await oauth.finish(state, "code-t")).toEqual({ provider: "threads", account: "@soapworks" });
    expect(calls[0].form).toEqual({ grant_type: "authorization_code", code: "code-t", redirect_uri: "https://hq.example.com/connect/callback",
      client_id: "th-1", client_secret: "th-secret" });
    expect((await oauth.access("threads"))?.token).toBe("long-1");
    now += 51 * 86_400_000;
    answers.push({ status: 200, body: { access_token: "long-2", expires_in: 5_184_000 } });
    expect(await oauth.access("threads")).toMatchObject({ token: "long-2", extra: { id: "7" } });
    expect(calls[3].url).toContain("grant_type=th_refresh_token");
    // a failed renewal while the access still holds is tried again later; after it ran out, only a new sign-in helps
    now += 51 * 86_400_000;
    answers.push({ status: 400, body: { error: { message: "busy" } } });
    expect((await oauth.access("threads"))?.token).toBe("long-2");
    now += 10 * 86_400_000;
    answers.push({ status: 400, body: { error: { message: "Session has expired" } } });
    await expect(oauth.access("threads")).rejects.toThrow("Session has expired");
    expect(oauth.account("threads")?.ended).toBe(true);
  });
});
