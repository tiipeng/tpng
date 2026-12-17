import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials, oauth } from "@avs/core";
import { forgetChannels, PostizError, postStates, sendOut, UnclearError } from "./index.js";

// The platform took a post and its answer never came: that is neither a success nor a no. Only the call that publishes
// can end that way; a clear no and what failed before the platform was reached stay what they are.

type Answer = () => Response | Promise<Response>;
/** The answer to the one call that publishes; every call before it goes well. */
let publish: Answer;
let sent: number;
let dir: string;
let token: () => Promise<{ account: string; token: string; extra?: unknown }>;

// what Node's fetch throws, as measured against a server that behaves this way
const failed = (code: string): Answer => () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }); };
const json = (body: unknown, status = 200): Answer => () => Response.json(body as object, { status });
const LOST: [string, Answer][] = [
  ["the connection broke", failed("UND_ERR_SOCKET")],
  ["no answer in time", () => { throw new DOMException("too long", "TimeoutError"); }],
  ["half an answer", () => new Response('[{"post')],
  ["a gateway's error", () => new Response("<h1>Bad gateway</h1>", { status: 502 })],
  ["the server failed", json({ message: "Internal server error" }, 500)],
];
const CLEAR: [string, Answer][] = [
  ["refused", json({ message: "not allowed", error: { message: "not allowed" } }, 400)],
  ["too many", json({ message: "slow down", error: { message: "slow down" } }, 429)],
  ["nobody there", failed("ECONNREFUSED")],
  ["no such address", failed("ENOTFOUND")],
];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tpng-unclear-"));
  sent = 0;
  forgetChannels();
  vi.spyOn(credentials, "get").mockImplementation((name) => (name === "postiz" ? "invented" : null));
  token = async () => ({ account: "Soap Works", token: "invented", extra: [{ id: "p1", name: "Soap Works", token: "page", instagram: null }] });
  vi.spyOn(oauth, "access").mockImplementation(() => token());
  vi.spyOn(oauth, "account").mockReturnValue(null);
  vi.stubGlobal("fetch", async (url: string | URL, o?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/integrations")) return Response.json([{ id: "th1", identifier: "threads", profile: "examplestudio", disabled: false }]);
    if (u.includes("uploadType=resumable")) return Response.json({}, { headers: { Location: "https://www.googleapis.com/upload/1" } });
    if (!(o?.method === "POST" && /\/(posts|feed)$/.test(u)) && !u.endsWith("/upload/1")) throw new Error(`not expected: ${u}`);
    sent++;
    return publish();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const signedIn = (provider: string) => vi.mocked(oauth.account).mockImplementation((id) => (id === provider
  ? { address: "Soap Works", ended: false, details: [{ id: "p1", name: "Soap Works", instagram: null }] } : null));
const video = () => {
  const file = join(dir, "v.mp4");
  writeFileSync(file, Buffer.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]));
  return file;
};
const WAYS: [string, () => Promise<string>][] = [
  ["Postiz", () => sendOut("threads", "Hello")],
  ["Facebook", () => { signedIn("facebook"); return sendOut("facebook", "Hello"); }],
  ["YouTube", () => { signedIn("youtube"); return sendOut("youtube", "Hello", null, video()); }],
];
const ended = (p: Promise<string>): Promise<unknown> => p.then((id) => `sent as ${id}`, (e: unknown) => e);

describe.each(WAYS)("a post through %s", (_, send) => {
  it.each(LOST)("may be online: %s", async (_why, answer) => {
    // Meta and YouTube read an unreadable 200 as an empty one: for Facebook it is online, without an id
    publish = answer;
    const end = await ended(send());
    if (_ === "Facebook" && _why === "half an answer") expect(end).toContain("sent as meta:facebook:");
    else expect(end).toBeInstanceOf(UnclearError);
    expect(end instanceof Error ? end instanceof PostizError : true).toBe(true); // whoever knows only PostizError still catches it
    expect(sent).toBe(1);
  });

  it.each(CLEAR)("did not go out: %s", async (_why, answer) => {
    publish = answer;
    const end = await ended(send());
    expect(end).toBeInstanceOf(PostizError);
    expect(end).not.toBeInstanceOf(UnclearError);
  });
});

describe("a failure here, before the platform is reached", () => {
  it("is no open question: the file is gone, or the sign-in ended just before the upload", async () => {
    signedIn("youtube");
    const file = video();
    const good = token;
    let asked = 0;
    token = async () => {
      if (++asked === 2) rmSync(file);
      return good();
    };
    const gone = await ended(sendOut("youtube", "Hello", null, file));
    expect([gone instanceof PostizError, gone instanceof UnclearError, sent]).toEqual([true, false, 0]);
    expect(String(gone)).not.toContain("look at the channel");
    asked = 0;
    token = async () => {
      if (++asked === 2) throw new Error("YouTube did not renew the access", { cause: new DOMException("too long", "TimeoutError") });
      return good();
    };
    const ended2 = await ended(sendOut("youtube", "Hello", null, video()));
    expect([ended2 instanceof PostizError, ended2 instanceof UnclearError, sent]).toEqual([true, false, 0]);
  });
});

describe("where the state can be looked up, a server's failure is looked up", () => {
  it("a Threads container is asked for again instead of reported as failed", async () => {
    signedIn("threads");
    let state = "FINISHED";
    vi.stubGlobal("fetch", async (url: string | URL) => {
      if (!String(url).endsWith("/threads_publish")) return Response.json({ status: state });
      sent++;
      state = "PUBLISHED";
      return new Response("", { status: 502 });
    });
    const look = async () => (await postStates({ "meta:threads:t1": "2026-01-02T10:00:00" }))["meta:threads:t1"]?.[0];
    expect([await look(), await look(), sent]).toEqual([undefined, "PUBLISHED", 1]);
  });

  it("a Bluesky post keeps its key", async () => {
    vi.mocked(credentials.get).mockReturnValue(JSON.stringify({ handle: "soap.example", did: "did:plc:x", password: "invented" }));
    vi.stubGlobal("fetch", async (url: string | URL) => {
      if (String(url).endsWith("createSession")) return Response.json({ did: "did:plc:x", handle: "soap.example", accessJwt: "invented" });
      if (String(url).endsWith("createRecord")) return new Response("", { status: 502 });
      return Response.json({ value: {} });
    });
    const id = await sendOut("bluesky", "Hello");
    expect((await postStates({ [id]: "2026-01-02T10:00:00" }))[id][0]).toBe("PUBLISHED");
  });
});
