import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { fromPage, hqPage, MIME, reply } from "./app.js";
import { same, tokenMark } from "./auth.js";

/** What the setup does; tpng brings it, because the company is made by the same code as tpng start. */
export interface SetupSteps {
  /** Everything the page shows: suggestions, choices, how far the setup is. */
  state(): unknown;
  /** Makes the company from the answers; an Error's message goes back to the page. */
  company(answers: unknown): unknown;
  /** Shows the setup in another language. */
  language(body: unknown): unknown;
  /** Reads the page the founder named for the product. */
  read(body: unknown): unknown;
  /** Starts the sign-in of the AI the company uses. */
  signIn(): unknown;
  /** Starts the company's services; answers where its HQ is. */
  launch(): Promise<unknown>;
}

/**
 * The setup in the browser: tpng without a company starts this on 127.0.0.1 with a key of its own and opens the
 * browser with it; HQ's page then shows the setup instead of a company. Without the key's cookie nothing
 * answers, and every change needs the header X-HQ, which a foreign page cannot send without asking first.
 */
export function setupApp(key: string, steps: SetupSteps): Hono {
  const app = new Hono();
  // Another setup can reuse this port. Scope drafts to this run without exposing the sign-in key.
  const runId = randomUUID();
  const signedIn = (c: Context) => {
    const z = getCookie(c, "z");
    return Boolean(z) && same(z as string, tokenMark(key));
  };
  const answer = async (c: Context, run: () => unknown) => {
    try {
      return reply(c, 200, JSON.stringify(await run()), "application/json");
    } catch (e) {
      return reply(c, 400, (e as Error).message);
    }
  };

  app.get("/signin", (c) => {
    if (!same(c.req.query("t") ?? "", key)) return reply(c, 403, "This link is not valid. Run tpng again.");
    return reply(c, 303, "", "text/plain; charset=utf-8", { Location: "/", "Set-Cookie": `z=${tokenMark(key)}; Path=/; HttpOnly; SameSite=Strict` });
  });
  app.use("*", async (c, next) => (signedIn(c) ? next() : reply(c, 401, "Not signed in. Run tpng again and use the link it opens.")));
  app.get("/", (c) => {
    const page = join(hqPage.folder, "index.html");
    return existsSync(page) ? reply(c, 200, readFileSync(page, "utf8"), "text/html; charset=utf-8") : reply(c, 500, "The web app is not built: npm run build");
  });
  app.get("/assets/*", (c) => {
    const path = join(hqPage.folder, normalize(c.req.path.slice(1)));
    if (!path.startsWith(hqPage.folder + sep) || !existsSync(path) || !statSync(path).isFile()) return reply(c, 404);
    return reply(c, 200, readFileSync(path), MIME[extname(path)] ?? "application/octet-stream");
  });
  app.get("/setup/state", (c) => {
    c.header("X-Setup-Run", runId);
    return answer(c, () => steps.state());
  });
  app.post("*", async (c, next) => {
    if (!fromPage(c)) return reply(c, 401);
    const run = c.req.header("X-Setup-Run");
    return run !== undefined && run !== runId ? reply(c, 409) : next();
  });
  app.post("/setup/company", async (c) => {
    const body = await c.req.json().catch(() => null);
    return answer(c, () => steps.company(body));
  });
  app.post("/setup/read", async (c) => {
    const body = await c.req.json().catch(() => null);
    return answer(c, () => steps.read(body));
  });
  app.post("/setup/language", async (c) => {
    const body = await c.req.json().catch(() => null);
    return answer(c, () => steps.language(body));
  });
  app.post("/setup/signin", (c) => answer(c, () => steps.signIn()));
  app.post("/setup/launch", (c) => answer(c, () => steps.launch()));
  app.all("*", (c) => reply(c, 404));
  return app;
}

/** Serves the setup on 127.0.0.1 on a free port; onPort gets the port once it listens. */
export function serveSetup(key: string, steps: SetupSteps, onPort: (port: number) => void): { close(): void } {
  const server = serve({ fetch: setupApp(key, steps).fetch, hostname: "127.0.0.1", port: 0 }, (info) => onPort(info.port));
  return { close: () => void server.close() };
}
