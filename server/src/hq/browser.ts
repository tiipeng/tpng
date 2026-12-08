import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { folder, log } from "@avs/core";
import { browserHandoffPlan, browserHandoffWorld, browserProfileBusy, codexChrome, founderChrome, rules } from "@avs/runtimes";
import { BROWSER_SCRIPT, chromiumPath, PROFILE_BUSY } from "@avs/tools";
import { endHandoff, hqHandoffs } from "../agents/company/handoff.js";
import { Cdp, type CdpEvent } from "./cdp.js";
import { belongs, keepPasskey, loginOf, loginsView, passkeys, type Passkey } from "./logins.js";

/**
 * The company's browser in HQ: the founder sees its page on the phone, taps and types there (a sign-in, a code, a check
 * only a person passes) and hands it back. It is the profile the agents work with, so what is signed in here is signed in
 * for them. While it is open here, no agent can use it. Pictures and typed text stay in memory and are never logged.
 */

const IDLE_MS = 10 * 60_000;
const POLL_MS = 20_000;
/** Between two pictures: enough to follow a page, little enough for a small server and a phone's connection. */
const FRAME_MS = 100;

interface Page { sid: string; target: string; url: string; authenticator?: string }

const KEYS: Record<string, { code: number; text?: string }> = {
  Enter: { code: 13, text: "\r" }, Tab: { code: 9 }, Backspace: { code: 8 }, Escape: { code: 27 },
  ArrowUp: { code: 38 }, ArrowDown: { code: 40 }, ArrowLeft: { code: 37 }, ArrowRight: { code: 39 },
};

/**
 * Runs in the page's isolated world, where the page's own scripts see and change nothing. It puts the value into the
 * field the founder tapped, and only when the page really is the site the sign-in belongs to.
 */
const FILL = `function (site, user, password) {
  if (!window.isSecureContext) return "insecure";
  const host = location.hostname;
  if (host !== site && !host.endsWith("." + site)) return "site";
  let e = document.activeElement;
  while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
  if (e && /^I?FRAME$/.test(e.tagName)) return "frame";
  if (!(e instanceof HTMLInputElement) || !["password", "text", "email", "tel"].includes(e.type)) return "field";
  const value = e.type === "password" ? password : user;
  if (!value) return "field";
  e.select();
  return document.execCommand("insertText", false, value) ? "ok" : "field";
}`;

const FILL_SAYS: Record<string, string> = {
  insecure: "This page is not encrypted; nothing was filled in.",
  site: "This page does not belong to the saved sign-in; nothing was filled in.",
  frame: "This field belongs to another site inside the page; type it yourself.",
  field: "Tap the field for the user name or the password first.",
};

/** How the browser starts; tests replace it. */
export const browserWorld = {
  /** The program, or why there is none. */
  program(): string | { problem: string } {
    if (founderChrome() || codexChrome()) return { problem: "The team works with your own Chrome; sign in there." };
    if (!existsSync(rules.signedIn)) return { problem: "The company's browser is not set up yet." };
    const script = join(folder("tools"), BROWSER_SCRIPT);
    if (process.platform === "linux") return existsSync(script) ? script : { problem: "The company's browser is not set up yet." };
    // an older profile opens only with the version it was made with
    const path = browserHandoffWorld.headless() ? browserHandoffPlan(() => undefined)?.[0] : chromiumPath(folder("tools"));
    return path ?? { problem: "The company's browser is not set up yet." };
  },
  busy: (): boolean => process.platform !== "linux" && browserProfileBusy(), // on Linux the script's lock decides
  start(program: string): ChildProcess {
    return spawn(program, ["--remote-debugging-pipe", `--user-data-dir=${rules.signedIn}`, "--no-first-run", "--no-default-browser-check",
      // the cookies as the agents' browser connection writes them
      "--password-store=basic", "--use-mock-keychain",
      // agents can write in the profile: nothing they may have put there runs while the founder types a password
      "--disable-extensions", ...(process.platform === "linux" ? [] : ["--headless=new"]), "about:blank"],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      // not the shell's whole environment: it may carry the vault's key
      env: { PATH: process.env.PATH, HOME: homedir(), LANG: process.env.LANG, TZ: process.env.TZ, TPNG_SCREEN: "1" } });
  },
};

const BUSY = "An agent is using the browser right now. Try again in a few minutes.";
const num = (v: unknown, min: number, max: number): number => Math.min(max, Math.max(min, Number(v) || 0));

/** An address to open: only web pages, never a file of this computer or the browser's own pages. */
export function webAddress(text: unknown): string | null {
  const s = String(text ?? "").trim();
  if (!s || s.length > 2000) return null;
  const full = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s) ? s : `https://${s}`;
  return URL.canParse(full) && /^https?:$/.test(new URL(full).protocol) ? new URL(full).href : null;
}

class Session {
  private cdp: Cdp;
  private pages: Page[] = [];
  private active: Page | null = null;
  private image = "";
  private imageAt = 0;
  private version = 0;
  private acks: [string, number][] = [];
  private waiting = new Set<() => void>();
  private lastUse = Date.now();
  private idle: NodeJS.Timeout;
  private usePasskeys = false;
  private dialog: { kind: string; text: string } | null = null;
  private problem = "";
  readonly ended: Promise<number | null>;
  over = false;

  constructor(private proc: ChildProcess, private size: { w: number; h: number }) {
    let end: (code: number | null) => void;
    this.ended = new Promise((ok) => { end = ok; });
    this.cdp = new Cdp(proc, (e) => this.hear(e), (code) => {
      this.over = true;
      clearInterval(this.idle);
      this.bump();
      end(code);
    });
    this.idle = setInterval(() => {
      if (Date.now() - this.lastUse > IDLE_MS) void this.close();
    }, 30_000);
    this.idle.unref();
  }

  async begin(): Promise<void> {
    await this.cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
    await this.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "page" }] });
    for (let i = 0; i < 50 && !this.active; i++) await new Promise((ok) => setTimeout(ok, 100));
    if (!this.active) throw new Error("The browser shows no page.");
  }

  private bump(): void {
    this.version++;
    for (const w of this.waiting) w();
    this.waiting.clear();
  }

  /** Sends without waiting: a page with an open question answers only once the founder answered it. */
  private tell(method: string, params: Record<string, unknown> = {}, page = this.active): void {
    if (page) this.cdp.send(method, params, page.sid).catch(() => undefined);
  }

  private hear(e: CdpEvent): void {
    const p = e.params as Record<string, never>;
    if (e.method === "Target.attachedToTarget") {
      const info = p.targetInfo as { targetId: string; type: string; url: string };
      if (info.type !== "page") return;
      const page: Page = { sid: p.sessionId, target: info.targetId, url: info.url };
      this.pages.push(page);
      this.show(page);
      return;
    }
    if (e.method === "Target.detachedFromTarget") {
      this.pages = this.pages.filter((x) => x.sid !== (p.sessionId as string));
      if (this.active?.sid !== (p.sessionId as string)) return this.bump();
      this.active = null;
      this.dialog = null;
      const last = this.pages.at(-1);
      if (last) this.show(last);
      else this.cdp.send("Target.createTarget", { url: "about:blank" }).catch(() => undefined);
      return;
    }
    const page = this.pages.find((x) => x.sid === e.sessionId);
    if (!page) return;
    if (e.method === "Page.screencastFrame") {
      if (page !== this.active) return;
      this.acks.push([page.sid, p.sessionId]);
      this.image = p.data;
      this.imageAt = this.version + 1;
      this.bump();
    } else if (e.method === "Page.frameNavigated" && !(p.frame as { parentId?: string }).parentId) {
      page.url = (p.frame as { url: string }).url; // the address the page really has, not one still loading
      this.bump();
    } else if (e.method === "Page.javascriptDialogOpening" && page === this.active) {
      this.dialog = { kind: p.type, text: String(p.message).slice(0, 500) };
      this.bump();
    } else if (e.method === "Page.javascriptDialogClosed" && page === this.active) {
      this.dialog = null;
      this.bump();
    } else if (e.method === "WebAuthn.credentialAdded" || e.method === "WebAuthn.credentialAsserted") this.keep(p.credential);
  }

  private keep(passkey: Passkey): void {
    let kept = false;
    try {
      kept = keepPasskey(passkey);
    } catch {
      // the founder hears it below
    }
    if (kept) return;
    this.problem = "The vault did not take the passkey; do not rely on it at this site.";
    this.bump();
  }

  private show(page: Page): void {
    if (this.active && this.active !== page) this.tell("Page.stopScreencast");
    this.active = page;
    this.acks = [];
    this.tell("Page.enable");
    this.cdp.send<{ frameTree: { frame: { url: string } } }>("Page.getFrameTree", {}, page.sid).then((r) => {
      page.url = r.frameTree.frame.url;
      this.bump();
    }).catch(() => undefined);
    this.tell("Page.bringToFront");
    this.picture();
    if (this.usePasskeys) void this.passkeysFor(page).catch(() => undefined);
    this.bump();
  }

  private picture(): void {
    const { w, h } = this.size;
    const scale = w > 600 ? 1 : 2;
    this.tell("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: scale, mobile: false });
    this.tell("Page.stopScreencast");
    this.tell("Page.startScreencast", { format: "jpeg", quality: 65, maxWidth: w * scale, maxHeight: h * scale });
  }

  private async passkeysFor(page: Page): Promise<void> {
    if (page.authenticator) return;
    await this.cdp.send("WebAuthn.enable", { enableUI: false }, page.sid);
    const r = await this.cdp.send<{ authenticatorId: string }>("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } }, page.sid);
    page.authenticator = r.authenticatorId;
    for (const credential of passkeys()) await this.cdp.send("WebAuthn.addCredential", { authenticatorId: r.authenticatorId, credential }, page.sid);
  }

  private async passkeysOff(page: Page): Promise<void> {
    page.authenticator = undefined;
    await this.cdp.send("WebAuthn.disable", {}, page.sid);
  }

  private async fill(id: string): Promise<true | string> {
    const login = loginOf(id);
    if (!login || !this.active) return "This sign-in is no longer saved.";
    const { sid } = this.active;
    const tree = await this.cdp.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree", {}, sid);
    const world = await this.cdp.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: "tpng" }, sid);
    const r = await this.cdp.send<{ result: { value?: string } }>("Runtime.callFunctionOn", { executionContextId: world.executionContextId,
      functionDeclaration: FILL, arguments: [login.site, login.user, login.password].map((value) => ({ value })), returnByValue: true }, sid);
    return r.result.value === "ok" ? true : FILL_SAYS[r.result.value ?? ""] ?? "That did not work; type it yourself.";
  }

  private type(text: string): void {
    // key by key: the boxes for a code take one character each
    if (text.length > 80 || !/^[\x20-\x7e]+$/.test(text)) return this.tell("Input.insertText", { text });
    for (const c of text) {
      const key = { key: c, ...(/[a-z0-9]/i.test(c) ? { windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) } : {}) };
      this.tell("Input.dispatchKeyEvent", { type: "keyDown", text: c, unmodifiedText: c, ...key });
      this.tell("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    }
  }

  async act(d: Record<string, unknown>): Promise<true | string> {
    this.lastUse = Date.now();
    this.problem = "";
    const at = { x: Math.round(num(d.x, 0, 1) * this.size.w), y: Math.round(num(d.y, 0, 1) * this.size.h) };
    switch (d.do) {
      case "tap":
        this.tell("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
        for (const type of ["mousePressed", "mouseReleased"]) this.tell("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
        return true;
      case "hold": // a check that wants a pressed button
        this.tell("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
        this.tell("Input.dispatchMouseEvent", { type: d.down === true ? "mousePressed" : "mouseReleased", ...at, button: "left", clickCount: 1 });
        return true;
      case "scroll":
        this.tell("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: num(d.dx, -3000, 3000), deltaY: num(d.dy, -3000, 3000) });
        return true;
      case "text":
        if (typeof d.text === "string" && d.text) this.type(d.text.slice(0, 5000));
        return true;
      case "key": {
        const k = Object.hasOwn(KEYS, String(d.key)) ? KEYS[String(d.key)] : null;
        if (!k) return "There is no such key.";
        const key = { key: String(d.key), code: String(d.key), windowsVirtualKeyCode: k.code };
        this.tell("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...key, ...(k.text ? { text: k.text } : {}) });
        this.tell("Input.dispatchKeyEvent", { type: "keyUp", ...key });
        return true;
      }
      case "go": {
        const url = webAddress(d.url);
        if (!url) return "This is not a web address.";
        this.tell("Page.navigate", { url });
        return true;
      }
      case "back": {
        if (!this.active) return true;
        const h = await this.cdp.send<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory", {}, this.active.sid);
        if (h.currentIndex > 0) this.tell("Page.navigateToHistoryEntry", { entryId: h.entries[h.currentIndex - 1].id });
        return true;
      }
      case "reload":
        this.tell("Page.reload");
        return true;
      case "size":
        this.size = sizeOf(d);
        this.picture();
        this.bump();
        return true;
      case "fill":
        return this.fill(String(d.id ?? ""));
      case "passkeys":
        this.usePasskeys = d.on === true;
        for (const p of this.pages) await (this.usePasskeys ? this.passkeysFor(p) : this.passkeysOff(p));
        this.bump();
        return true;
      case "dialog":
        this.tell("Page.handleJavaScriptDialog", { accept: d.ok === true });
        return true;
      case "closetab":
        if (this.active) await this.cdp.send("Target.closeTarget", { targetId: this.active.target });
        return true;
      default:
        return "HQ does not know this action.";
    }
  }

  /** The page now, or once something changed since `after`; the picture only when it is newer. */
  async look(after: number): Promise<Record<string, unknown>> {
    if (this.version <= after && !this.over) {
      await new Promise<void>((ok) => {
        const timer = setTimeout(done, POLL_MS);
        const waiting = this.waiting;
        function done() {
          clearTimeout(timer);
          waiting.delete(done);
          ok();
        }
        waiting.add(done);
      });
    }
    if (this.over) return { open: false };
    // the next picture is drawn only when this one was fetched: nobody looking costs nothing
    const acks = this.acks.splice(0);
    if (acks.length) setTimeout(() => {
      for (const [sid, sessionId] of acks) this.cdp.send("Page.screencastFrameAck", { sessionId }, sid).catch(() => undefined);
    }, FRAME_MS);
    const url = this.active?.url ?? "";
    const host = URL.canParse(url) ? new URL(url).hostname : "";
    return { open: true, v: this.version, url: /^https?:/.test(url) ? url : "", host, tabs: this.pages.length, passkeys: this.usePasskeys, dialog: this.dialog,
      problem: this.problem, ...this.size, fits: host ? loginsView().logins.filter((l) => belongs(host, l.site)) : [],
      ...(this.imageAt > after ? { image: this.image } : {}) };
  }

  /** Closes the browser so that it saves its sign-ins. */
  async close(): Promise<void> {
    if (this.over) return;
    this.cdp.send("Browser.close").catch(() => undefined);
    const hard = setTimeout(() => this.proc.kill("SIGKILL"), 8000);
    await this.ended;
    clearTimeout(hard);
    log("HQ: the company's browser is closed");
  }
}

const sizeOf = (d: Record<string, unknown>) => ({ w: Math.round(num(d.w, 280, 1400)), h: Math.round(num(d.h, 280, 1400)) });

let session: Session | null = null;
let starting: Promise<true | string> | null = null;
const current = (): Session | null => (session && !session.over ? session : null);

async function start(d: Record<string, unknown>): Promise<true | string> {
  const program = browserWorld.program();
  if (typeof program !== "string") return program.problem;
  if (browserWorld.busy()) return BUSY;
  const s = new Session(browserWorld.start(program), sizeOf(d));
  try {
    await s.begin();
  } catch (e) {
    if (!s.over) await s.close();
    const code = await s.ended;
    if (code === PROFILE_BUSY) return BUSY;
    log(`HQ: the company's browser did not start (${(e as Error).message}; exit ${code})`);
    return "The browser did not start. Try again.";
  }
  session = s;
  log("HQ: the founder opened the company's browser");
  return true;
}

/** What HQ shows about the browser: whether it can open, the saved sign-ins by name, who waits for the founder there. */
export function browserView(): Record<string, unknown> {
  const program = browserWorld.program();
  return { problem: typeof program === "string" ? "" : program.problem, open: Boolean(current()), ...savedView(),
    requests: hqHandoffs().map((h) => ({ id: h.id, from: h.label, reason: h.reason, page: h.url })) };
}
const savedView = () => {
  const { problem, ...v } = loginsView();
  return { ...v, vault_problem: problem ?? "" };
};

export const browserFrame = async (after: number): Promise<Record<string, unknown>> => current()?.look(after) ?? { open: false };

/** One action of the founder. True, or the reason in a sentence. */
export async function browserAct(d: Record<string, unknown>): Promise<true | string> {
  if (d.do === "open") {
    if (!current()) {
      starting ??= start(d).finally(() => { starting = null; });
      const r = await starting;
      if (r !== true) return r;
    } else await current()!.act({ ...d, do: "size" });
    return d.url ? current()?.act({ do: "go", url: d.url }) ?? true : true;
  }
  if (d.do === "close" || d.do === "decline") {
    // first the browser, then the agent: it can use the browser as soon as it wakes
    if (d.do === "close") await current()?.close();
    if (typeof d.request === "string" && !endHandoff(d.request, d.do === "close" ? "done" : "declined")) return "This request is no longer open.";
    return true;
  }
  return (await current()?.act(d)) ?? "The browser is closed.";
}
