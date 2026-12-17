import { createReadStream, existsSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { approvals, decideApproval, TOO_LATE } from "../agents/company/freedom.js";
import { connectAppStore } from "../agents/company/app-store.js";
import { basename, extname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { compress } from "hono/compress";
import { getCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";
import { fromSelf, hqAccess, inLocalNetwork, tailnet, tailnetAddress, tailnetAllowed } from "./tailnet.js";
import { lockedMinutes, passwordPage, passwordSettings, sessionValid, signIn } from "./password.js";
import { FOLDER_LEFT, FOLDER_LEFT_ONLINE, folderKey, instance, OTHER_FOLDER, paths } from "@avs/core";
import { website } from "@avs/hosting";
import { b64, probeMail, pushKey, pushSender, subscribe } from "./push.js";
import { founderWords } from "../agents/ceo/settings.js";
import { hqKey, MANIFEST, same, SERVICE_WORKER, signInPage, tokenMark } from "./auth.js";
import { done, newProject, newRole, renamePerson, retireRole, setDeadline, setLimit, setProjectPaused, setProjectRepo, projectNote, dropProjectNote, setProjectRank, setSwitch, setText, setWeeklyGoalByFounder, toCeo } from "./edits.js";
import { keyLines, keyProjects, storeKey } from "./keys.js";
import { browserAct, browserFrame, browserView } from "./browser.js";
import { removeLogin, saveLogin } from "./logins.js";
import { storeUpload } from "./upload.js";
import { addPasskey, creationOptions, passkeySignIn, passkeys, passkeysView, removePasskey, signInOptions } from "./passkeys.js";
import { usageView } from "./usage.js";
import { connectionsView } from "./connections.js";
import { connectBluesky, connectMailbox, CALLBACK, disconnect, finishSignIn, setSignInApp, startSignIn } from "./connect.js";
import { decideToolRequest, setToolByFounder, toolsView } from "./tools.js";
import { flowBlock, flowView } from "./flow.js";
import { browseFolders } from "./intake.js";
import { confirmWaitlist, joinWaitlist, waitlistConfig } from "./waitlist.js";
import { updateStart, updateView } from "../update.js";
import { approvalFile, chatFile, draftKey, hqFiles, IMAGE, postImage, postVideo, publicNumbers, publicTeam, readFile, roleFile, situation, runsView, thread, welcomeSeen } from "./views.js";
import { socialView } from "../agents/company/social.js";

/** What the founder writes as a text. A page from before X-HQ-Folder does not say which folder it wrote for. */
const WRITTEN = new Set(["/approval", "/done", "/message", "/project", "/project_note"]);

/** HQ's HTTP interface: the built web app and its API, only for the signed-in founder. */

const IMAGE_BYTES = 6_000_000;
/** The longest message to the CEO, in UTF-16 units as before (ui/src/text.ts has the same number). Refused whole, never cut: its end may be a file's path. */
const MESSAGE_MAX = 4000;
const MESSAGE_TOO_LONG = `This message is too long to send. HQ takes at most ${MESSAGE_MAX} characters at once, including the paths of attached files.`;

/** What the routes read; tests replace the situation. */
export const hqViews = { situation, publicTeam, publicNumbers };

/** The website allowed to read the public team line (public_team) and numbers (public_numbers in website.json), or null; tests replace it. */
export const hqPublic = {
  origin(): string | null {
    try {
      const c = website.config();
      return c.public_team ? `https://${c.domain}` : null;
    } catch {
      return null;
    }
  },
  numbersOrigin(): string | null {
    try {
      const c = website.config();
      return c.public_numbers ? `https://${c.domain}` : null;
    } catch {
      return null;
    }
  },
};

/** The built web app (ui/dist); without a build a plain page says so. */
export const hqPage = {
  folder: join(paths.code, "ui", "dist"),
};

const FALLBACK = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>HQ</title></head><body>'
  + "<p>HQ's web app is not built yet: npm run build.</p></body></html>";

export const MIME: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const BASE_HEADERS = { "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };

export function reply(c: Context, code: number, body: string | Uint8Array = "", mime = "text/plain; charset=utf-8", extra: Record<string, string> = {}) {
  const empty = code === 204 || code === 304;
  return c.body((empty ? null : body) as never, code as never, { ...(empty ? {} : { "Content-Type": mime }), ...BASE_HEADERS, ...extra });
}

/** A file for the founder: only what cannot run in HQ's name opens in the browser; everything else, a web page above all, is saved. */
function replyFile(c: Context, name: string, content: Uint8Array) {
  const shown = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".md": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8" }[extname(name).toLowerCase()];
  return reply(c, 200, content, shown ?? "application/octet-stream", { "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (x) => "%" + x.charCodeAt(0).toString(16))}` });
}

/** HQ's sign-in cookie, from the link or a passkey: 90 days, only over https when HQ is reached that way. */
const signInCookie = (c: Context) => `z=${tokenMark(hqKey.key())}; Path=/; HttpOnly; SameSite=Strict; Max-Age=7776000`
  + (c.req.header("X-Forwarded-Proto") === "https" ? "; Secure" : "");

/** A small JSON object from the request, or null. */
async function smallJson(c: Context): Promise<Record<string, unknown> | null> {
  const text = await c.req.text();
  if (Buffer.byteLength(text) > 16_000) return null;
  try {
    const d = JSON.parse(text) as unknown;
    return d && typeof d === "object" && !Array.isArray(d) ? d as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const cookieSignedIn = (c: Context) => {
  const z = getCookie(c, "z");
  return Boolean(z) && same(z as string, tokenMark(hqKey.key()));
};

/** The address the request came from (the connection, not a header); tests replace it. */
export const hqRemote = {
  of(c: Context): string {
    try {
      return getConnInfo(c).remote.address ?? "";
    } catch {
      return "";
    }
  },
};
const remote = (c: Context) => hqRemote.of(c);

/** A change from HQ's own page: it sets this header, which a foreign page cannot without asking first. A page opened
 * before HQ got its name still sends the earlier header until it is reloaded. */
export const fromPage = (c: Context): boolean => c.req.header("X-HQ") === "1" || c.req.header("X-Zentrale") === "1";

/**
 * HQ. With { tailnet: true } it is the app on the Tailscale address: Tailscale says who asks. With { lan: true }
 * it is the app on this Mac's address in the local network, where every device signs in with the password. Otherwise it is
 * the app on 127.0.0.1 behind the Cloudflare tunnel with the sign-in link; when the installation chose Tailscale
 * (hq_access), that one only points to the Tailscale address.
 */
export function hqApp(options: { tailnet?: boolean; lan?: boolean } = {}): Hono {
  const app = new Hono();
  const started = folderKey();
  /** Whether this was meant for another folder. An older page counts for the one HQ started with: more is not known about it. */
  const elsewhere = (c: Context, written: boolean): boolean => {
    const meant = c.req.header("X-HQ-Folder") ?? (written ? started : null);
    return Boolean(meant) && meant !== folderKey();
  };
  // over a phone or a slow tailnet path every round trip counts: the situation and the app shrink to a fraction
  app.use(compress());
  const self = options.tailnet ? tailnet.self() : null; // the service restarts daily, so this stays current
  if (self) {
    // Tailscale signs a device in by its address, so a foreign page whose name points here must not count as HQ's own page
    const names = [self.dns, self.dns.split(".")[0], ...self.ips].map((n) => n.toLowerCase());
    app.use(async (c, next) => {
      const host = c.req.header("Host")?.toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
      return host === undefined || names.includes(host) ? next() : reply(c, 403, `HQ is at ${tailnetAddress(self)}.`);
    });
  }
  // with the password: this Mac itself (its programs, the agents among them, are no proof of the founder) and, on the
  // app in the local network, every device there
  const byPassword = (c: Context) => (options.lan ? inLocalNetwork(remote(c)) : Boolean(options.tailnet && fromSelf(remote(c), self)));
  const passwordSession = (c: Context) => byPassword(c) && sessionValid(getCookie(c, "s"));
  const signedIn = (c: Context) => (options.lan ? passwordSession(c)
    : options.tailnet ? tailnetAllowed(remote(c), self) || passwordSession(c) : cookieSignedIn(c));

  if (options.tailnet || options.lan) {
    app.post("/login", async (c) => {
      if (!byPassword(c) || !fromPage(c)) return reply(c, 403);
      let password: string;
      try {
        password = String(((await c.req.json()) as { password?: unknown }).password ?? "");
      } catch {
        return reply(c, 400);
      }
      const r = signIn(password);
      if (r === "locked") return reply(c, 429, founderWords.say(`Too many wrong tries; wait ${lockedMinutes()} minutes.`));
      if (r === "unset") return reply(c, 403, founderWords.say("No password set yet. In the terminal on this Mac: tpng password"));
      if (r === "wrong") return reply(c, 401, founderWords.say("Wrong password."));
      return reply(c, 204, "", "text/plain", {
        "Set-Cookie": `s=${r}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${passwordSettings.sessionDays * 86_400}` });
    });
  }

  if (!options.tailnet && !options.lan) {
    // the website's live team line: who works right now and nothing else, without sign-in and also when HQ
    // itself is only in Tailscale, but only when the installation switched it on
    app.get("/public/team", (c) => {
      const origin = hqPublic.origin();
      if (!origin) return reply(c, 404);
      return reply(c, 200, JSON.stringify(hqViews.publicTeam()), "application/json",
        { "Access-Control-Allow-Origin": origin, Vary: "Origin", "Cache-Control": "public, max-age=30" });
    });
    // the website's live numbers: counts and sums since the company started, nothing about a person
    app.get("/public/numbers", (c) => {
      const origin = hqPublic.numbersOrigin();
      if (!origin) return reply(c, 404);
      return reply(c, 200, JSON.stringify(hqViews.publicNumbers()), "application/json",
        { "Access-Control-Allow-Origin": origin, Vary: "Origin", "Cache-Control": "public, max-age=300" });
    });
    // the website's waiting list: a form post without preflight, then the link from the confirmation mail
    app.post("/public/waitlist", async (c) => {
      const config = waitlistConfig();
      if (!config) return reply(c, 404);
      const domain = website.config().domain;
      const cors = { "Access-Control-Allow-Origin": `https://${domain}`, Vary: "Origin" };
      const origin = c.req.header("Origin");
      if (origin && origin !== `https://${domain}`) return reply(c, 403, "", "text/plain", cors);
      const length = Number(c.req.header("Content-Length") ?? 0);
      if (length > 4000) return reply(c, 413, "", "text/plain", cors);
      let fields: Record<string, string>;
      try {
        fields = Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, typeof v === "string" ? v : ""]));
      } catch {
        return reply(c, 400, "", "text/plain", cors);
      }
      const visitor = c.req.header("CF-Connecting-IP") || remote(c);
      const [status, message] = await joinWaitlist(fields, visitor, `https://${c.req.header("Host") ?? "localhost"}`);
      return reply(c, status, JSON.stringify({ ok: status === 200, message }), "application/json", cors);
    });
    app.get("/public/waitlist/confirm", (c) => {
      const goal = confirmWaitlist(c.req.query("t") ?? "");
      if (!goal) return reply(c, 404, "This link is not valid (any more). Please sign up again on the website.");
      return c.redirect(goal, 303);
    });
  }

  // with Tailscale chosen, the address on this machine answers only when HQ also has an internet address of its own
  // (hq_url, through its tunnel): there it signs in with the link like any HQ on the internet
  if (!options.tailnet && !options.lan && hqAccess() === "tailscale" && !instance.values.hq_url) {
    app.all("*", (c) => {
      const self = tailnet.self();
      return reply(c, 403, `HQ is only in your Tailscale network${self ? `: ${tailnetAddress(self)}` : ""}.`);
    });
    return app;
  }

  // the way back from a provider's sign-in: without HQ's cookie, proven by the state HQ made for it
  app.get(CALLBACK, async (c) => {
    const [code, html] = await finishSignIn({ state: c.req.query("state"), code: c.req.query("code"), error: c.req.query("error") });
    return reply(c, code, html, "text/html; charset=utf-8");
  });
  app.get("/signin", (c) => {
    const t = c.req.query("t") ?? "";
    if (!same(t, hqKey.key())) return reply(c, 403, founderWords.say("The link is not valid. On the computer tpng runs on: tpng hq; or send /hq to your bot."));
    return reply(c, 303, "", "text/plain; charset=utf-8", { Location: "/", "Set-Cookie": signInCookie(c) });
  });
  if (!options.tailnet && !options.lan) {
    // a passkey instead of the link: the sign-in page fetches a challenge and sends the device's answer
    app.post("/passkey/start", (c) => {
      if (!fromPage(c)) return reply(c, 403);
      const o = signInOptions();
      return o ? reply(c, 200, JSON.stringify(o), "application/json") : reply(c, 404);
    });
    app.post("/passkey/signin", async (c) => {
      if (!fromPage(c)) return reply(c, 403);
      const body = await smallJson(c);
      if (!body || !passkeySignIn(body)) return reply(c, 401, founderWords.say("The passkey did not work."));
      return reply(c, 204, "", "text/plain", { "Set-Cookie": signInCookie(c) });
    });
    // adding and removing one: only from a device that is signed in already
    app.post("/passkey/new", (c) => {
      if (!signedIn(c) || !fromPage(c)) return reply(c, 401);
      const o = creationOptions();
      return o ? reply(c, 200, JSON.stringify(o), "application/json") : reply(c, 404);
    });
    app.post("/passkey/add", async (c) => {
      if (!signedIn(c) || !fromPage(c)) return reply(c, 401);
      const body = await smallJson(c);
      const r = body ? addPasskey(body, c.req.header("User-Agent")) : "invalid";
      if (r === "ok") return reply(c, 204);
      return reply(c, 400, founderWords.say(r === "full" ? "HQ already has 20 passkeys; remove one first."
        : r === "unavailable" ? "Passkeys only work on HQ's internet address." : "The passkey could not be added."));
    });
    app.post("/passkey/remove", async (c) => {
      if (!signedIn(c) || !fromPage(c)) return reply(c, 401);
      const body = await smallJson(c);
      return body && removePasskey(body.id) ? reply(c, 204) : reply(c, 404);
    });
  }
  // public, because iOS fetches them without sign-in; nothing about the company is in them
  app.get("/sw.js", (c) => reply(c, 200, SERVICE_WORKER, "text/javascript; charset=utf-8"));
  app.get("/manifest.json", (c) => reply(c, 200, JSON.stringify(MANIFEST), "application/manifest+json"));
  app.get("/icon.jpg", (c) => {
    const icon = join(hqFiles.images, "ceo.jpg");
    return existsSync(icon) ? reply(c, 200, readFileSync(icon), "image/jpeg") : reply(c, 404);
  });

  app.get("*", async (c, next) => {
    if (signedIn(c)) return next();
    if (byPassword(c) && c.req.path === "/") return reply(c, 401, passwordPage(founderWords.say), "text/html; charset=utf-8");
    if (options.lan) return reply(c, 401, "Not signed in: in the local network with the password.");
    if (options.tailnet) return reply(c, 401, "Not signed in: on this Mac with the password, otherwise only on your own devices in Tailscale.");
    // the app from the home screen has its own cookies: the founder pastes the link there
    if (c.req.path === "/") return reply(c, 401, signInPage(founderWords.say, passkeys().length > 0), "text/html; charset=utf-8");
    return reply(c, 401, "Not signed in. On the computer tpng runs on: tpng hq; or send /hq to your bot.");
  });
  // A page can open a detail while it waits for its next situation. The folder may change during the read, too.
  app.get("*", async (c, next) => {
    if (!c.req.header("X-HQ-Folder")) return next();
    if (elsewhere(c, false)) return reply(c, 409);
    await next();
    if (elsewhere(c, false)) c.res = reply(c, 409);
  });
  app.get("/", (c) => {
    const page = join(hqPage.folder, "index.html");
    return reply(c, 200, existsSync(page) ? readFileSync(page, "utf8") : FALLBACK, "text/html; charset=utf-8");
  });
  app.get("/passkeys", (c) => reply(c, 200, JSON.stringify(passkeysView()), "application/json"));
  app.get("/situation", (c) => {
    const at = folderKey();
    const s = JSON.stringify(hqViews.situation());
    return at === folderKey() ? reply(c, 200, s, "application/json") : reply(c, 503); // half of one company, half of another
  });
  app.get("/postiz", async (c) => reply(c, 200, JSON.stringify(await socialView(c.req.query("fresh") === "1")), "application/json"));
  app.get("/keys", (c) => reply(c, 200, JSON.stringify({ lines: keyLines(), projects: keyProjects(), prefix: instance.keychainPrefix }), "application/json"));
  app.get("/folders", (c) => {
    const list = browseFolders(c.req.query("p"));
    return list ? reply(c, 200, JSON.stringify(list), "application/json") : reply(c, 404);
  });
  app.get("/usage", (c) => reply(c, 200, JSON.stringify(usageView(Number(c.req.query("days")) || 7)), "application/json"));
  app.get("/files/:who", (c) => {
    const a = roleFile(c.req.param("who"));
    return a ? reply(c, 200, JSON.stringify(a), "application/json") : reply(c, 404);
  });
  app.get("/connections", async (c) => reply(c, 200, JSON.stringify(await connectionsView(c.req.query("fresh") === "1")), "application/json"));
  app.get("/browser", (c) => reply(c, 200, JSON.stringify(browserView()), "application/json"));
  app.get("/browser/frame", async (c) => (fromPage(c)
    ? reply(c, 200, JSON.stringify(await browserFrame(Number(c.req.query("after")) || 0)), "application/json") : reply(c, 401)));
  app.get("/tools", (c) => reply(c, 200, JSON.stringify(toolsView()), "application/json"));
  app.get("/flow", (c) => reply(c, 200, JSON.stringify(flowView(c.req.query("day"))), "application/json"));
  app.get("/flow/:who/:id", (c) => {
    const b = flowBlock(c.req.param("who"), c.req.param("id"));
    return b ? reply(c, 200, JSON.stringify(b), "application/json") : reply(c, 404);
  });
  app.get("/runs/:who", (c) => {
    const r = runsView(c.req.param("who"));
    return r ? reply(c, 200, JSON.stringify(r), "application/json") : reply(c, 404);
  });
  app.get("/thread/:who", (c) => {
    const a = thread(c.req.param("who"));
    return a ? reply(c, 200, JSON.stringify(a), "application/json") : reply(c, 404);
  });
  app.get("/file", (c) => {
    const d = readFile(c.req.query("p") ?? "");
    return d ? reply(c, 200, JSON.stringify(d), "application/json") : reply(c, 404);
  });
  app.get("/push/key", (c) => reply(c, 200, JSON.stringify({ key: b64(pushKey().publicRaw) }), "application/json"));
  app.get("/postimage/:nr", (c) => {
    const p = postImage(c.req.param("nr"));
    return p ? reply(c, 200, readFileSync(p), extname(p).toLowerCase() === ".png" ? "image/png" : "image/jpeg") : reply(c, 404);
  });
  app.get("/postvideo/:nr", (c) => {
    const p = postVideo(c.req.param("nr"));
    if (!p) return reply(c, 404);
    // an iPhone plays a video only from a server that gives it piece by piece
    const size = statSync(p).size;
    const m = /^bytes=(\d+)-(\d*)$/.exec(c.req.header("Range") ?? "");
    const start = m ? Number(m[1]) : 0;
    const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end) return c.body(null, 416, { "Content-Range": `bytes */${size}` });
    return c.body(Readable.toWeb(createReadStream(p, { start, end })) as ReadableStream, m ? 206 : 200, { ...BASE_HEADERS, "Content-Type": "video/mp4", "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1), ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
  });
  app.get("/chatfile", (c) => {
    const p = chatFile(c.req.query("t") ?? "", Number(c.req.query("n")));
    return p ? replyFile(c, basename(p), readFileSync(p)) : reply(c, 404);
  });
  app.get("/approvalfile/:id/:n", (c) => {
    const f = approvalFile(c.req.param("id"), Number(c.req.param("n")));
    return f ? replyFile(c, f[0], f[1]) : reply(c, 404);
  });
  app.get("/images/:name", (c) => {
    const name = c.req.param("name");
    const path = join(hqFiles.images, name);
    return IMAGE.test(name) && existsSync(path) ? reply(c, 200, readFileSync(path), "image/jpeg") : reply(c, 404);
  });
  app.get("/assets/*", (c) => {
    const rel = normalize(c.req.path.slice(1));
    const path = join(hqPage.folder, rel);
    if (!path.startsWith(hqPage.folder + sep) || !existsSync(path) || !statSync(path).isFile()) return reply(c, 404);
    return reply(c, 200, readFileSync(path), MIME[extname(path)] ?? "application/octet-stream");
  });
  app.get("*", (c) => reply(c, 404));

  app.post("/upload", async (c) => {
    if (!signedIn(c) || !fromPage(c)) return reply(c, 401);
    const size = Number(c.req.header("Content-Length"));
    if (!(size > 0) || !c.req.raw.body) return reply(c, 400);
    if (elsewhere(c, true)) return reply(c, 400, OTHER_FOLDER);
    try {
      const r = await storeUpload(c.req.query("name") ?? "", size, c.req.raw.body as Parameters<typeof storeUpload>[2]);
      return typeof r === "string" ? reply(c, r === "large" ? 413 : 507) : reply(c, 200, JSON.stringify(r), "application/json");
    } catch {
      return elsewhere(c, true) ? reply(c, 400, OTHER_FOLDER) : reply(c, 400); // cut off on the way
    }
  });

  app.post("*", async (c) => {
    // a foreign form cannot set this header without asking first (protection against requests from foreign pages)
    if (!signedIn(c) || !fromPage(c)) return reply(c, 401);
    const path = c.req.path;
    // a project takes no image, but a description that is too long gets its own reason (newProject)
    const limit = path === "/done" || path === "/project" ? Math.floor((IMAGE_BYTES * 4) / 3) + 20000 : path === "/text" ? 80000 : 20000;
    const body = await c.req.text();
    if (Buffer.byteLength(body) > limit) return path === "/message" ? reply(c, 400, MESSAGE_TOO_LONG) : reply(c, 413);
    let data: unknown;
    try {
      data = JSON.parse(body || "{}");
    } catch {
      return reply(c, 400);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return reply(c, 400);
    const d = data as Record<string, unknown>;
    // only now that all of it has arrived: the folder can change while a slow phone still sends
    if (elsewhere(c, WRITTEN.has(path))) return reply(c, 400, OTHER_FOLDER);
    let ok: unknown;
    try {
      if (path === "/pause") {
        writeFileSync(join(paths.state, "PAUSE"), "Founder via HQ\n");
        ok = true;
      } else if (path === "/resume") {
        rmSync(join(paths.state, "PAUSE"), { force: true });
        ok = true;
      } else if (path === "/message" && String(d.text ?? "").trim()) {
        const text = String(d.text).trim();
        if (text.length > MESSAGE_MAX) return reply(c, 400, MESSAGE_TOO_LONG);
        toCeo(text);
        ok = true;
      } else if (path === "/done") {
        ok = done(d);
        if (typeof ok === "string") return reply(c, 400, ok);
      }
      else if (path === "/approval" && typeof d.id === "string" && typeof d.ok === "boolean") {
        const all = approvals();
        if (!Object.hasOwn(all, d.id)) return reply(c, 400);
        if (d.draft !== undefined && d.draft !== draftKey(all[d.id])) return reply(c, 400, "This card is out of date. Check the current request first.");
        const said = await decideApproval(d.id, d.ok, typeof d.text === "string" ? d.text.slice(0, 20_000) : undefined);
        if (said === FOLDER_LEFT || said === FOLDER_LEFT_ONLINE) return reply(c, 400, said);
        if (TOO_LATE.test(said)) return reply(c, 400, "This was already decided, so your answer did not count.");
        ok = true;
      }
      else if (path === "/setting") ok = await setSwitch(d);
      else if (path === "/welcome") ok = welcomeSeen();
      else if (path === "/limit") ok = setLimit(d);
      else if (path === "/deadline") ok = setDeadline(d);
      else if (path === "/project_rank") ok = setProjectRank(d);
      else if (path === "/project_pause") ok = setProjectPaused(d);
      else if (path === "/project_repo") ok = setProjectRepo(d);
      else if (path === "/project_note") {
        const r = projectNote(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/project_note_drop") ok = dropProjectNote(d);
      else if (path === "/text") ok = setText(d);
      else if (path === "/weekly_goal") ok = setWeeklyGoalByFounder(d);
      else if (path === "/rename") ok = renamePerson(d, hqFiles.images);
      else if (path === "/tool") ok = setToolByFounder(d);
      else if (path === "/tool_request") ok = decideToolRequest(d);
      else if (path === "/key") {
        const r = storeKey(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/browser" || path === "/login_entry") {
        const r = path === "/browser" ? await browserAct(d)
          : typeof d.remove === "string" ? removeLogin(d.remove) || "This entry is no longer there." : saveLogin(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/connect/start") {
        const r = startSignIn(d);
        if (typeof r === "string") return reply(c, 400, r);
        return reply(c, 200, JSON.stringify(r), "application/json");
      }
      else if (path === "/connect/appstore") {
        const r = await connectAppStore(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/connect/mailbox") {
        const r = await connectMailbox(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/connect/bluesky") {
        const r = await connectBluesky(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/connect/app") {
        const r = setSignInApp(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/disconnect") {
        const r = await disconnect(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/role") {
        if (typeof d.remove === "string") ok = retireRole(d.remove);
        else {
          const r = newRole(d as Parameters<typeof newRole>[0]);
          if (typeof r !== "string") return reply(c, 400, r.error);
          return reply(c, 200, JSON.stringify({ id: r }), "application/json");
        }
      }
      else if (path === "/project") {
        const r = newProject(d);
        if (r !== true) return reply(c, 400, r);
        ok = true;
      }
      else if (path === "/push/subscribe") ok = subscribe(d);
      else if (path === "/update") {
        ok = Boolean(updateView());
        if (ok) updateStart.run();
      }
      else if (path === "/push/mail") {
        await probeMail();
        ok = true;
      }
      else if (path === "/push/probe") return reply(c, 200, JSON.stringify({ devices: await pushSender.sendOut("HQ", "Notifications are on.") }), "application/json");
      else ok = false;
    } catch {
      ok = false;
    }
    return ok ? reply(c, 204) : reply(c, 400);
  });
  return app;
}
