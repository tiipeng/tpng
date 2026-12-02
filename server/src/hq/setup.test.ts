import { describe, expect, it } from "vitest";
import { tokenMark } from "./auth.js";
import { setupApp } from "./setup.js";

// The setup page answers only the browser tpng opened with its key, and changes come only from that page.
describe("the setup in the browser", () => {
  const made: unknown[] = [];
  const app = setupApp("k".repeat(32), {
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
  });
  const cookie = `z=${tokenMark("k".repeat(32))}`;
  const post = (path: string, body: unknown, header = true) => app.request(path, { method: "POST", body: JSON.stringify(body),
    headers: { Cookie: cookie, "Content-Type": "application/json", ...(header ? { "X-Zentrale": "1" } : {}) } });

  it("only the key opens it", async () => {
    expect((await app.request("/setup/state")).status).toBe(401);
    expect((await app.request("/signin?t=wrong")).status).toBe(403);
    const r = await app.request("/signin?t=" + "k".repeat(32));
    expect(r.status).toBe(303);
    expect(r.headers.get("Set-Cookie")).toContain(cookie);
    expect(await (await app.request("/setup/state", { headers: { Cookie: cookie } })).json()).toEqual({ setup: true });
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
