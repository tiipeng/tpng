import { describe, expect, it } from "vitest";
import { tokenMark } from "./auth.js";
import { setupApp, type SetupSteps } from "./setup.js";

// The setup page answers only the browser tpng opened with its key, and changes come only from that page.
describe("the setup in the browser", () => {
  const made: unknown[] = [];
  const steps: SetupSteps = {
    state: () => ({ setup: true }),
    company: (body) => {
      if (!(body as { company?: string }).company) throw new Error("The company needs a name.");
      made.push(body);
      return { setup: true, made: true };
    },
    read: () => ({ title: "A page" }),
    language: () => ({ setup: true }),
    signIn: () => ({ signing: true }),
    launch: async () => ({ zentrale: "http://127.0.0.1:1/signin" }),
  };
  const app = setupApp("k".repeat(32), steps);
  const cookie = `z=${tokenMark("k".repeat(32))}`;
  const post = (path: string, body: unknown, header = true) => app.request(path, { method: "POST", body: JSON.stringify(body),
    headers: { Cookie: cookie, "Content-Type": "application/json", ...(header ? { "X-HQ": "1" } : {}) } });

  it("only the key opens it", async () => {
    expect((await app.request("/setup/state")).status).toBe(401);
    expect((await app.request("/signin?t=wrong")).status).toBe(403);
    const r = await app.request("/signin?t=" + "k".repeat(32));
    expect(r.status).toBe(303);
    expect(r.headers.get("Set-Cookie")).toContain(cookie);
    expect(await (await app.request("/setup/state", { headers: { Cookie: cookie } })).json()).toEqual({ setup: true });
  });

  it("keeps one draft scope per setup and rejects a page from an earlier run", async () => {
    const getRun = async (server: typeof app) => (await server.request("/setup/state", { headers: { Cookie: cookie } })).headers.get("X-Setup-Run");
    const run = (await getRun(app)) ?? "";
    expect(run).toBeTruthy();
    expect(await getRun(app)).toBe(run);
    const next = setupApp("k".repeat(32), steps);
    expect(await getRun(next)).not.toBe(run);
    const send = (server: typeof app) => server.request("/setup/language", { method: "POST", body: "{}",
      headers: { Cookie: cookie, "X-HQ": "1", "X-Setup-Run": run } });
    expect((await send(app)).status).toBe(200);
    expect((await send(next)).status).toBe(409);
  });

  it("changes need the page's header, and a refused answer says why", async () => {
    expect((await post("/setup/company", { company: "Sample Bakery" }, false)).status).toBe(401);
    expect(made).toEqual([]);
    const bad = await post("/setup/company", {});
    expect([bad.status, await bad.text()]).toEqual([400, "The company needs a name."]);
    expect(await (await post("/setup/company", { company: "Sample Bakery" })).json()).toEqual({ setup: true, made: true });
    expect(await (await post("/setup/launch", {})).json()).toEqual({ zentrale: "http://127.0.0.1:1/signin" });
  });
});
