import { createDecipheriv, createECDH, createVerify, hkdfSync, createPublicKey } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, credentials, instance, isoLocal, localDate, paths, strftime, today } from "@avs/core";
import { inbox, mailFiles, mailHooks, outreach } from "@avs/mail";
import { ceoFiles, config, founderMessages, updatesFile } from "../agents/ceo/settings.js";
import { humansHistory, outsidePath } from "../agents/units/outside.js";
import { readInbox } from "../agents/units/messages.js";
import { resolveUnit, saveUnit, settings as unitSettingsOf, unitSettings } from "../agents/units/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp, hqPublic, hqViews } from "./app.js";
import { hqKey, hqLinkText } from "./auth.js";
import { done, renamePerson, setBudget, setDeadline, setFieldValue, setLimit, setSwitch, setText, toCeo } from "./edits.js";
import { approvals, askFirst, freedomActions, openApprovals } from "../agents/company/freedom.js";
import { answerTag, founderAnswer, readAnswer } from "./mail-answer.js";
import { b64, encryptPush, keyFromPrivate, pushData, pushFiles, pushSender, reportNew, subscribe, unb64, vapid } from "./push.js";
import { brief, leadSentence } from "./text.js";
import { BOARD_PASSED, board, budget, channelLines, deadlines, forgetPublicNumbers, forYou, hqFiles, limits, readFile, replies, settingsView, situation } from "./views.js";

// HQ without a real company.

/** A day in November of a year far ahead, written as the request list and the board write dates. */
const nov = (day: number, year = true) => [day, 11, ...(year ? [2031] : [])].join(".") + (year ? "" : ".");

const WISHES = `# Requests for means

## Fiverr seller access for Example Studio (${nov(13)})
- Who: Robin
- What for: Put the offer where buyers search. More text.
- Status: open

## Finish company sign-up (${nov(14)})
- Who: Development
- What for: The confirmation needs a sign-in.
- Status: waiting for Robin: Only Robin can sign in.

## Done thing (${nov(12)})
- Who: Robin
- What for: Something.
- Status: done

## Shell path (${nov(14)})
- Who: Development
- What for: Something for the shell.
- Status: open
`;

let t: TestCompany;
const savedKey = { ...hqKey };
const savedViews = { ...hqViews };
const savedPublic = { ...hqPublic };
const savedPush = { ...pushSender };
const savedImages = hqFiles.images;
const savedPushFile = pushFiles.file;

beforeEach(() => {
  t = setUpCompany(true);
  instance.values = { ...instance.values, maintenance: true };
  writeFileSync(join(t.tmp, "mem", "REQUESTS.md"), WISHES);
  mkdirSync(join(t.tmp, "images"));
  writeFileSync(join(t.tmp, "images", "ceo.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
  hqFiles.images = join(t.tmp, "images");
  pushFiles.file = join(t.tmp, "push.json");
  hqKey.key = () => "secret-123";
});
afterEach(() => {
  Object.assign(hqKey, savedKey);
  Object.assign(hqViews, savedViews);
  Object.assign(hqPublic, savedPublic);
  Object.assign(pushSender, savedPush);
  hqFiles.images = savedImages;
  pushFiles.file = savedPushFile;
  t.restore();
});

const founderInbox = () => readFileSync(join(t.tmp, "founder_inbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).text as string);

describe("HQ over HTTP", () => {
  const app = () => hqApp();
  async function req(method: string, path: string, body?: unknown, cookie?: string, head = true) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cookie) headers.Cookie = cookie;
    if (head && method === "POST") headers["X-HQ"] = "1";
    const r = await app().request(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    return [r.status, r.headers.get("Set-Cookie"), Buffer.from(await r.arrayBuffer())] as const;
  }
  async function signIn(): Promise<string> {
    const [status, cookie] = await req("GET", "/signin?t=secret-123");
    expect(status).toBe(303);
    expect(cookie).toContain("HttpOnly");
    return cookie!.split(";")[0];
  }
  beforeEach(() => {
    hqViews.situation = () => ({ numbers: { reached: 1 } });
  });

  it("sends its answers compressed to a browser that takes it", async () => {
    const cookie = await signIn();
    hqViews.situation = () => ({ texts: Array.from({ length: 200 }, (_, i) => `line ${i} of a long situation`) });
    const r = await app().request("/situation", { headers: { Cookie: cookie, "Accept-Encoding": "gzip" } });
    expect(r.headers.get("Content-Encoding")).toBe("gzip");
    const plain = await app().request("/situation", { headers: { Cookie: cookie } });
    expect(plain.headers.get("Content-Encoding")).toBeNull();
    expect((await plain.json() as { texts: string[] }).texts).toHaveLength(200);
  });

  it("without sign-in nothing is reachable", async () => {
    for (const p of ["/", "/situation", "/images/ceo.jpg"]) expect((await req("GET", p))[0]).toBe(401);
    expect((await req("GET", "/signin?t=wrong"))[0]).toBe(403);
    expect((await req("POST", "/pause", {}))[0]).toBe(401);
  });

  it("the sign-in link opens the page and the situation", async () => {
    const cookie = await signIn();
    const [status, , body] = await req("GET", "/", undefined, cookie);
    expect(status).toBe(200);
    expect(body.toString()).toContain("<title>HQ</title>");
    expect(JSON.parse((await req("GET", "/situation", undefined, cookie))[2].toString())).toEqual({ numbers: { reached: 1 } });
    expect((await req("GET", "/images/../../config/GOAL.md", undefined, cookie))[0]).toBe(404);
  });

  it("pause, resume and messages use the Telegram paths", async () => {
    const cookie = await signIn();
    expect((await req("POST", "/pause", {}, cookie, false))[0]).toBe(401); // without the header: a foreign page
    expect((await req("POST", "/pause", {}, cookie))[0]).toBe(204);
    expect(readFileSync(join(t.tmp, "PAUSE"), "utf8")).toContain("HQ");
    expect((await req("POST", "/resume", {}, cookie))[0]).toBe(204);
    expect(() => readFileSync(join(t.tmp, "PAUSE"))).toThrow();
    await req("POST", "/message", { text: "How is Fiverr going?" }, cookie);
    expect((await req("POST", "/done", { title: "Fiverr seller access", question: true }, cookie))[0], "a question needs a text").toBe(400);
    await req("POST", "/done", { title: "Fiverr seller access", text: "Which account?", question: true }, cookie);
    await req("POST", "/done", { title: "Fiverr seller access" }, cookie);
    expect(founderInbox()).toEqual(["How is Fiverr going?", 'Question about "Fiverr seller access": Which account?', "Done: Fiverr seller access"]);
    expect((await req("POST", "/message", { text: " " }, cookie))[0]).toBe(400);
  });

  it("a message reaches the CEO whole or not at all, its last words and a file's path included", async () => {
    const cookie = await signIn();
    const path = "\nFile: " + join(t.tmp, "from-founder", "20311114-100000-ab12-offer.pdf");
    const whole = ["x".repeat(3999), "x".repeat(4000), "x".repeat(3998) + "👍", "x".repeat(4000 - path.length) + path];
    for (const text of whole) expect((await req("POST", "/message", { text: `  ${text}\n ` }, cookie))[0]).toBe(204);
    for (const text of ["x".repeat(4001), "x".repeat(3999) + "👍", "x".repeat(4001 - path.length) + path, "x".repeat(20_001)]) {
      const [status, , body] = await req("POST", "/message", { text }, cookie);
      expect([status, body.toString()]).toEqual([400,
        "This message is too long to send. HQ takes at most 4000 characters at once, including the paths of attached files."]);
    }
    expect(founderInbox()).toEqual(whole);
    expect((await req("POST", "/limit", { text: "x".repeat(20_001) }, cookie))[0], "the other routes answer as before").toBe(413);
  });

  it("a project's description that is far too long gets its reason, not the one for an image", async () => {
    const [status, , body] = await req("POST", "/project", { title: "Menus", text: "x".repeat(21_000) }, await signIn());
    expect([status, body.toString()]).toEqual([400, "The description is too long, so the project was not taken in. Characters too many: 17000."]);
  });

  it("the public team line is off by default and only says who works when switched on", async () => {
    expect((await req("GET", "/public/team"))[0]).toBe(404);
    hqPublic.origin = () => "https://site.example";
    const r = await app().request("/public/team");
    expect(r.status).toBe(200);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://site.example");
    const body = (await r.json()) as { team: Record<string, unknown>[] };
    expect(body.team[0]).toEqual({ id: "ceo", name: "CEO", role: "Leads the company", working: false, since: null, cause: null, from: null });
    expect(body.team.length).toBeGreaterThan(1);
    for (const m of body.team) expect(Object.keys(m).sort()).toEqual(["cause", "from", "id", "name", "role", "since", "working"]);
    const saved = instance.values;
    try {
      instance.values = { ...instance.values, hq_access: "tailscale", hq_url: "" } as never; // HQ only in Tailscale
      expect((await app().request("/public/team")).status).toBe(200);
      expect((await app().request("/situation")).status).toBe(403);
    } finally {
      instance.values = saved;
    }
    expect((await hqApp({ tailnet: true }).request("/public/team")).status).toBe(401); // only behind the tunnel
  });

  it("the public team line says why someone works as a category and from whom, without any text", async () => {
    hqPublic.origin = () => "https://site.example";
    const [, bs] = unitSettingsOf();
    const [first, second] = Object.keys(bs).filter((n) => bs[n].active);
    saveUnit(first, { block: { id: "b1", pid: 1, start: isoLocal(new Date()), occasion: "message",
      messages: [{ time: isoLocal(new Date()), source: second, to: first, text: "Please check the secret offer" }] } });
    saveUnit(second, { block: { id: "b2", pid: 2, start: isoLocal(new Date()), occasion: "order" } });
    const body = (await (await app().request("/public/team")).json()) as { team: Record<string, unknown>[] };
    expect(body.team.find((m) => m.id === first)).toMatchObject({ working: true, cause: "colleague", from: second });
    expect(body.team.find((m) => m.id === second)).toMatchObject({ working: true, cause: "ceo", from: "ceo" });
    expect(JSON.stringify(body)).not.toContain("secret offer");
  });

  it("the public numbers are off by default and only count since the company started", async () => {
    expect((await req("GET", "/public/numbers"))[0]).toBe(404);
    hqPublic.numbersOrigin = () => "https://site.example";
    forgetPublicNumbers();
    const start = isoLocal(addDays(new Date(), -2));
    appendFileSync(updatesFile(), JSON.stringify({ time: start, kind: "info", text: "started" }) + "\n");
    for (const e of [
      { time: isoLocal(new Date()), who: "Lena (Sales)", text: "Mail to buyer@shop.example sent (subject \"Hello\")" },
      { time: isoLocal(new Date()), who: "Jonas (Marketing)", text: "Reported: Posted on Threads.", whom: "public" },
    ]) appendFileSync(outsidePath(), JSON.stringify(e) + "\n");
    const r = await app().request("/public/numbers");
    expect(r.status).toBe(200);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://site.example");
    const n = (await r.json()) as Record<string, unknown>;
    expect(Object.keys(n).sort()).toEqual(["blocks", "days", "for_sale", "founder_needed", "per_day", "posts", "reached", "replies",
      "revenue", "sales", "since", "time"]);
    expect(n).toMatchObject({ days: 3, revenue: "0 €", sales: 0, reached: 1, posts: 1, replies: 0 });
    expect(JSON.stringify(n)).not.toContain("buyer@shop.example");
    expect((await hqApp({ tailnet: true }).request("/public/numbers")).status).toBe(401); // only behind the tunnel
  });

  it("a paused company's public days stop on the day it was paused, its counts do not", async () => {
    hqPublic.numbersOrigin = () => "https://site.example";
    forgetPublicNumbers();
    appendFileSync(updatesFile(), JSON.stringify({ time: isoLocal(addDays(new Date(), -4)), kind: "info", text: "started" }) + "\n");
    appendFileSync(outsidePath(), JSON.stringify({ time: isoLocal(new Date()), who: "Lena (Sales)", text: "Mail to buyer@shop.example sent" }) + "\n");
    const numbers = async () => ((await (await app().request("/public/numbers")).json()) as Record<string, unknown>);
    expect(await numbers()).toMatchObject({ days: 5, reached: 1 });
    writeFileSync(join(t.tmp, "PAUSE"), "Founder in the terminal\n");
    const paused = addDays(new Date(), -2);
    utimesSync(join(t.tmp, "PAUSE"), paused, paused);
    forgetPublicNumbers();
    expect(await numbers()).toMatchObject({ days: 3, reached: 1 });
  });

  it("home screen files are public, everything else is not", async () => {
    // iOS fetches manifest, icon and service worker without sign-in; nothing about the company is in them
    for (const p of ["/sw.js", "/manifest.json", "/icon.jpg"]) expect((await req("GET", p))[0], p).toBe(200);
    unlinkSync(join(t.tmp, "images", "ceo.jpg")); // a company without its own images: no icon, initials instead
    expect((await req("GET", "/icon.jpg"))[0]).toBe(404);
    const [status, , body] = await req("GET", "/");
    expect(status).toBe(401);
    expect(body.toString()).toContain("Sign-in link");
    for (const p of ["/files/ceo", "/push/key", "/postimage/1", "/postvideo/1", "/chatfile?t=x&n=0"]) expect((await req("GET", p))[0], p).toBe(401);
    expect((await req("POST", "/setting", { what: "reasoning", value: "low" }))[0]).toBe(401);
    const cookie = await signIn();
    expect((await req("GET", "/files/unknown", undefined, cookie))[0]).toBe(404);
    expect((await req("POST", "/setting", { what: "reasoning", value: "whatever" }, cookie))[0]).toBe(400);
  });

  it("done with an answer and a picture reaches the CEO", async () => {
    const cookie = await signIn();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("0".repeat(50))]);
    const image = "data:image/png;base64," + png.toString("base64");
    expect((await req("POST", "/done", { title: "Fiverr", text: "Code 4711", image }, cookie))[0]).toBe(204);
    let text = founderInbox().at(-1)!;
    expect(text.startsWith("Done: Fiverr\nCode 4711\nImage: ")).toBe(true);
    const path = text.slice(text.lastIndexOf("Image: ") + 7);
    expect(readFileSync(path)).toEqual(png);
    expect(dirname(path)).toBe(join(t.tmp, "mem", "from-founder"));
    expect(readFileSync(join(dirname(path), ".gitignore"), "utf8")).toBe("*\n"); // not into the memory repository
    const wrong = "data:image/png;base64," + Buffer.from("<script>").toString("base64");
    expect((await req("POST", "/done", { title: "X", image: wrong }, cookie))[0]).toBe(400);
    expect((await req("POST", "/done", { title: "Fiverr", text: "No ID", no: true }, cookie))[0]).toBe(204);
    text = founderInbox().at(-1)!;
    expect(text).toBe("Not possible: Fiverr\nNo ID");
    expect((await req("POST", "/limit", { nr: "x" }, cookie))[0]).toBe(400);
  });

  it("an answer reaches the CEO whole, or the request still waits and HQ says why", async () => {
    const cookie = await signIn();
    const title = "Fiverr seller access for Example Studio";
    const path = "\nFile: " + join(t.tmp, "from-founder", "offer.pdf");
    for (const text of ["x".repeat(4001), "x".repeat(3999) + "👍", "x".repeat(4001 - path.length) + path]) {
      for (const how of [{}, { no: true }, { question: true }]) {
        const [status, , body] = await req("POST", "/done", { title, text, ...how }, cookie);
        expect([status, body.toString()]).toEqual([400, "Your answer is too long, so nothing was sent and the task is still open. Characters too many: 1."]);
      }
    }
    expect(existsSync(join(t.tmp, "founder_inbox.jsonl")), "nothing was sent").toBe(false);
    expect(forYou().map((f) => f.title)).toContain(title);
    const image = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");
    expect((await req("POST", "/done", { title, text: "This one?", question: true, image }, cookie))[0]).toBe(204);
    expect(founderInbox()[0], "a question takes its image along").toMatch(/This one\?\nImage: \S+\.png$/);
    const text = "x".repeat(4000 - path.length) + path;
    expect((await req("POST", "/done", { title, text: `  ${text}\n` }, cookie))[0]).toBe(204);
    expect(founderInbox()[1]).toBe(`Done: ${title}\n${text}`);
    expect(forYou().map((f) => f.title)).not.toContain(title);
  });
});

describe("what HQ shows", () => {
  it("the founder's message shows in the conversation before the CEO takes it", () => {
    toCeo("Please check the prices");
    const chat = situation().chat as { source: string; text: string }[];
    expect(chat.at(-1)).toMatchObject({ source: "you", text: "Please check the prices" });
  });

  it("the founder can read company files named in messages", () => {
    const units = join(t.tmp, "units");
    mkdirSync(join(units, "finance"), { recursive: true });
    writeFileSync(join(units, "finance", "PILOT.md"), "# Pilot\nOne place, four weeks.");
    writeFileSync(join(units, "finance", ".secret.md"), "x");
    writeFileSync(join(units, "finance", "picture.png"), "x");
    writeFileSync(join(t.tmp, "outside.md"), "foreign");
    symlinkSync(join(t.tmp, "outside.md"), join(units, "finance", "link.md"));
    expect(readFile(join(units, "finance", "PILOT.md"))?.text).toBe("# Pilot\nOne place, four weeks.");
    expect(readFile("units/finance/PILOT.md")?.name).toBe("PILOT.md");
    expect(readFile("bereiche/finance/PILOT.md")?.name).toBe("PILOT.md"); // the older name of the folder
    expect(readFile(join(t.tmp, "mem", "REQUESTS.md"))?.text).toContain("Fiverr");
    for (const ref of ["units/finance/.secret.md", "units/finance/picture.png", "units/finance/link.md", join(t.tmp, "outside.md"),
      "units/finance/../../outside.md", "units/missing.md", "", "/etc/hosts"]) expect(readFile(ref), ref).toBeNull();
    expect(Object.fromEntries(forYou()[0].parts)["What for"]).toBe("Put the offer where buyers search. More text.");
  });

  it("done in HQ leaves the list", () => {
    expect(done({ title: "Finish company sign-up", no: true })).toBe(true);
    expect(forYou().map((x) => x.title)).toEqual(["Fiverr seller access for Example Studio"]);
    expect(done({ title: "Fiverr seller access for Example Studio" })).toBe(true);
    expect(forYou()).toEqual([]);
    const text = readFileSync(join(config().memory, "REQUESTS.md"), "utf8");
    expect(text).toContain("- Status: not possible (");
    expect(text).toContain("- What for: Put the offer where buyers search. More text.\n- Status: done (");
  });

  it("of requests with the same name the answered one is closed, and none while HQ cannot tell which", () => {
    const file = join(config().memory, "REQUESTS.md");
    const closed = "done (earlier)";
    /** The requests' statuses after one answer. */
    const after = (requests: [number, string][], data: Record<string, unknown>, title = "Shop account") => {
      writeFileSync(file, "# Requests for means\n" + requests.map(([day, status]) => `\n## ${title} (${nov(day)})\n- Who: Robin\n- Status: ${status}\n`).join(""));
      expect(done({ title, ...data })).toBe(true);
      return [...readFileSync(file, "utf8").matchAll(/^- Status: (.*)$/gm)].map((m) => (m[1] === closed ? closed : m[1].split(" (")[0]));
    };
    const [second, third] = [nov(12, false), nov(14, false)];
    expect(after([[12, closed], [14, "open"]], { since: third }), "the closed one keeps its status").toEqual([closed, "done"]);
    expect(after([[12, closed], [14, "open"]], { no: true }), "also from a page that does not say the day").toEqual([closed, "not possible"]);
    expect(after([[12, "open"], [14, "open"]], { since: third })).toEqual(["open", "done"]);
    expect(after([[12, "open"], [14, "open"]], { since: second })).toEqual(["done", "open"]);
    expect(founderMessages().some((m) => m.text.includes("have this name"))).toBe(false);
    for (const [requests, data] of [[[[12, "open"], [14, "open"]], {}], [[[12, "open"], [12, "open"]], { since: second }]] as [[number, string][], Record<string, unknown>][]) {
      expect(after(requests, { ...data, text: "Opened" })).toEqual(["open", "open"]);
      expect(founderMessages().at(-1)!.text).toContain("Done: Shop account\nOpened\n(2 open requests have this name, so HQ closed none of them.");
    }
    expect(after([[12, "open"]], { since: second }, "Account at the " + "very ".repeat(70) + "long-named bank"), "a long name").toEqual(["done"]);
  });

  it("a second decision about a request which left the list cannot reach the CEO again", () => {
    const title = "Open the studio account";
    writeFileSync(join(config().memory, "REQUESTS.md"), "# Requests\n\n## " + title + " (" + nov(12) + ")\n- Who: Robin\n- Status: open\n");
    const card = { title, since: nov(12, false), text: "Ready" };
    expect(done(card)).toBe(true);
    for (const how of [{}, { no: true }, { question: true }]) {
      expect(done({ ...card, ...how })).toBe("This card is out of date. Check the current request first.");
    }
    expect(founderInbox()).toEqual(["Done: Open the studio account\nReady"]);
  });

  it("an answer counts only for the request the founder read, also of two with the same name and day", () => {
    const file = join(config().memory, "REQUESTS.md");
    const bank = (name: string, status = "open") => `\n## Open the account (${nov(12)})\n- Who: Robin\n- Cost: 0 €\n- Steps: Sign at the ${name} bank.\n- Status: ${status}\n`;
    const write = (...requests: string[]) => writeFileSync(file, "# Requests for means\n" + requests.join(""));
    const closed = () => [...readFileSync(file, "utf8").matchAll(/^- Status: (.*)$/gm)].map((m) => m[1].split(" (")[0]);
    const answer = (f: ReturnType<typeof forYou>[number], how = {}) => done({ title: f.title, since: f.since, version: f.version!, text: "Signed", ...how });
    const OLD_CARD = "This card is out of date. Check the current request first.";
    write(bank("NORTH"));
    const [north] = forYou();
    const told = founderMessages().length;
    for (const now of [[bank("SOUTH")], [bank("NORTH", "waiting for Robin: sign at the SOUTH bank")], [bank("NORTH", "done")], [bank("NORTH", "done"), bank("NORTH")]]) {
      write(...now);
      const before = readFileSync(file, "utf8");
      for (const how of [{}, { no: true }, { question: true }]) expect(answer(north, how)).toBe(OLD_CARD);
      expect(readFileSync(file, "utf8")).toBe(before);
    }
    expect(founderMessages()).toHaveLength(told);
    write(bank("SOUTH"), bank("NORTH ").replace("0 €", "0  €"));
    expect(answer(forYou()[1]), "the second of two").toBe(true);
    expect(closed()).toEqual(["open", "done"]);
    write(bank("NORTH"), bank("NORTH"));
    expect(answer(forYou()[1]), "word for word the same").toBe(true);
    expect(closed()).toEqual(["open", "done"]);
    write("\n## Another (" + nov(12) + ")\n- Who: Robin\n- Status: open\n", bank("NORTH").replace("0 €", "0  €"));
    expect(answer(north), "elsewhere in the file and with other spaces it is the same").toBe(true);
    expect(closed()).toEqual(["open", "done"]);
  });

  const review = (step: string) => "\n## Review (" + nov(12) + ")\n- Who: Robin\n- Steps: " + step + "\n- Status: open\n";

  it.each(["swap", "replace", "remove"])("checks the request again at delivery when other edits %s the list", (change) => {
    const file = join(config().memory, "REQUESTS.md");
    const a = review("First"), b = review("Second");
    writeFileSync(file, a + b);
    const { title, since, version } = forYou()[0];
    // Another writer changes the file while the answer goes into the inbox.
    const inbox = ceoFiles.founderInbox;
    Object.defineProperty(ceoFiles, "founderInbox", { configurable: true, get() {
      writeFileSync(file, change === "swap" ? b + a : change === "replace" ? b : "");
      return inbox;
    } });
    try {
      expect(done({ title, since, version: version!, text: "First reviewed" })).toBe(true);
    } finally {
      Object.defineProperty(ceoFiles, "founderInbox", { configurable: true, writable: true, value: inbox });
    }
    expect(founderInbox()).toHaveLength(1);
    const states = [...readFileSync(file, "utf8").matchAll(/^- Status: (\w+)/gm)].map((m) => m[1]);
    expect(states).toEqual(change === "swap" ? ["open", "done"] : change === "replace" ? ["open"] : []);
  });

  it("identifies the request in the inbox for questions about namesakes", () => {
    writeFileSync(join(config().memory, "REQUESTS.md"), review("First") + review("Second"));
    for (const { title, since, version } of forYou()) {
      expect(done({ title, since, version: version!, question: true, text: "Which one?" })).toBe(true);
    }
    const [one, two] = founderInbox();
    expect(one).toContain("First");
    expect(two).toContain("Second");
    expect(forYou()).toHaveLength(2);
  });

  it("does not accept a request from another installation with the same text", () => {
    const original = paths.state;
    const { title, since, version } = forYou()[0];
    try {
      paths.state = join(t.tmp, "another");
      expect(done({ title, since, version: version!, text: "Ready" })).toBe("This card is out of date. Check the current request first.");
    } finally {
      paths.state = original;
    }
    expect(forYou()).toHaveLength(2);
  });

  it("only open requests for the founder show up", () => {
    const f = forYou();
    expect(f.map((x) => x.title)).toEqual(["Fiverr seller access for Example Studio", "Finish company sign-up"]);
    expect(f[0].since).toBe(nov(13, false));
    expect(f[0].short).toBe("Put the offer where buyers search.");
  });

  it("without a maintenance round nobody else reads the requests to development, so they come to the founder to pass on", () => {
    const saved = instance.values;
    instance.values = { ...saved, maintenance: false };
    try {
      const f = forYou().find((x) => x.title === "Shell path")!;
      expect(f.development).toBe(true);
      expect(forYou().map((x) => x.development ?? false)).toEqual([false, false, true]);
      expect(done({ title: "Shell path", text: "Is in the new version" })).toBe(true);
      expect(forYou().map((x) => x.title)).not.toContain("Shell path");
    } finally {
      instance.values = saved;
    }
  });

  it("the board report stays with the founder until passed on or read", () => {
    mkdirSync(join(t.tmp, "runs", "board"), { recursive: true });
    writeFileSync(join(t.tmp, "runs", "board", "2031-11-14.md"), "Why it is not working:\nThe company cannot create a seller account. More.\n\n"
      + "Proposals:\n1. What: Build a download product Why: Because.\n2. What: End the search test Why: That is why.\n");
    let b = board()!;
    expect([b.date, b.open, (b.proposals as { continue: boolean }[]).map((v) => v.continue)]).toEqual([nov(14), true, [false, false]]);
    // whole, with the why, for the founder to read
    expect(b.proposals).toMatchObject([{ text: "Build a download product", why: "Because." }, { text: "End the search test", why: "That is why." }]);
    toCeo(BOARD_PASSED[0] + "Build a download product");
    b = board()!;
    expect([b.open, (b.proposals as { continue: boolean }[]).map((v) => v.continue)]).toEqual([true, [true, false]]);
    toCeo(`Board report of ${nov(14)} read. I do not pass on the other proposals.`);
    expect(board()!.open).toBe(false);
  });

  it("the same message to several shows once, and links are short", () => {
    const at = localDate(new Date());
    for (const m of [{ time: `${at}T22:27:01`, source: "shell", to: "ceo", text: "Post 50 is online: https://x.example/p/1" },
      { time: `${at}T22:27:02`, source: "shell", to: "marketing", text: "Post 50 is online: https://x.example/p/1" },
      { time: `${at}T22:30:00`, source: "ceo", to: "marketing", text: "Keep it up." }]) appendFileSync(join(t.tmp, "channel.jsonl"), JSON.stringify(m) + "\n");
    expect(channelLines().map((m) => [m.toName, m.toAll, m.text])).toEqual([["CEO, Jonas", ["ceo", "marketing"], "Post 50 is online: (link)"],
      ["Jonas", ["marketing"], "Keep it up."]]);
  });

  it("the link goes to the sign-in path", () => {
    expect(hqLinkText()).toContain("/signin?t=secret-123");
  });
});

const CEO_JSON = `{
 "_note": "only the founder",
 "product": "Invoice helper",
 "studio": "Example Studio",
 "founder": "Robin",
 "work_folder": "WORK",
 "memory": "MEMORY",
 "reasoning": "high",
 "deadlines": [{"what": "x", "until": "2031-11-20"}],
 "founder_run_minutes": 120,
 "distributable": {"apps": {"Stripe": "app_stripe"}, "mcp": ["upwork"], "mailbox": true},
 "units": {
  "sales": {
   "active": true,
   "person": "Lena",
   "title": "Sales",
   "fields": ["mails"],
   "connections": {"mcp": ["upwork"]}
  },
  "finance": {
   "active": true,
   "person": "Clara",
   "title": "Finance"
  }
 }
}
`;

describe("switches", () => {
  let cfg: string;
  beforeEach(() => {
    cfg = CEO_JSON.replace("WORK", join(t.tmp, "repo")).replace("MEMORY", join(t.tmp, "mem"));
    writeFileSync(join(t.tmp, "ceo.json"), cfg);
    writeFileSync(mailFiles.sender, '{\n  "from": "a@b.example",\n  "first_contacts_per_day": 10\n}');
  });

  it("a switch changes exactly one value and tells the CEO", async () => {
    expect(await setSwitch({ what: "active", unit: "finance", value: false })).toBe(true);
    expect(readFileSync(join(t.tmp, "ceo.json"), "utf8")).toBe(cfg.replace('"finance": {\n   "active": true', '"finance": {\n   "active": false'));
    expect(await setSwitch({ what: "first_contacts_per_day", value: 3 })).toBe(true);
    expect(JSON.parse(readFileSync(mailFiles.sender, "utf8")).first_contacts_per_day).toBe(3);
    const told = readInbox("ceo");
    expect(told.length).toBe(2);
    expect(told[0].text).toContain("Clara (Finance)");
  });

  it("values outside the switches are refused", async () => {
    for (const d of [{ what: "reasoning", value: "xhigh" }, { what: "founder_run_minutes", value: 999 }, { what: "founder_run_minutes", value: true },
      { what: "first_contacts_per_day", value: "5" }, { what: "active", unit: "nobody", value: false }, { what: "model", value: "a b" }]) {
      expect(await setSwitch(d), JSON.stringify(d)).toBeNull();
    }
    expect(readFileSync(join(t.tmp, "ceo.json"), "utf8")).toBe(cfg);
    expect(() => setFieldValue(join(t.tmp, "ceo.json"), ["missing"], 1)).toThrow("KeyError");
  });

  it("the founder gives and takes access, but fixed ones stay", async () => {
    expect(await setSwitch({ what: "access", unit: "finance", connection: "Company mailbox", value: true })).toBe(true);
    const z = JSON.parse(readFileSync(join(t.tmp, "units", "accesses.json"), "utf8"));
    expect(z.finance["Company mailbox"].kind).toBe("mailbox");
    expect(readInbox("finance")[0].text).toContain("Robin gave you access to Company mailbox");
    expect(await setSwitch({ what: "access", unit: "finance", connection: "Company mailbox", value: false })).toBe(true);
    expect(JSON.parse(readFileSync(join(t.tmp, "units", "accesses.json"), "utf8")).finance).toEqual({});
    expect(await setSwitch({ what: "access", unit: "sales", connection: "upwork", value: false })).toBeNull();
    expect(await setSwitch({ what: "access", unit: "finance", connection: "Calendar", value: true })).toBeNull();
  });

  it("the founder chooses runtime and model per role and for the CEO", async () => {
    writeFileSync(join(t.tmp, "ceo.json"), JSON.stringify({ ...JSON.parse(cfg), units: { ...JSON.parse(cfg).units, review: { active: true,
      person: "Greta", title: "Review" } } }, null, 1));
    await setSwitch({ what: "runtime", unit: "review", value: "claude" });
    await setSwitch({ what: "model", unit: "review", value: "sonnet" });
    const units = () => JSON.parse(readFileSync(join(t.tmp, "ceo.json"), "utf8")).units;
    expect([units().review.runtime, units().review.model]).toEqual(["claude", "sonnet"]);
    await setSwitch({ what: "runtime", unit: "review", value: "codex" });
    expect(units().review.model, "a model belongs to its runtime").toBeNull();
    await setSwitch({ what: "model", value: "gpt-x" });
    expect(config().model).toBe("gpt-x");
    expect(await setSwitch({ what: "model", value: "rm -rf /" })).toBeNull();
    expect(await setSwitch({ what: "runtime", value: "something_else" })).toBeNull();
  });
});

const GOAL_TEXT = `# Goal of the CEO

## Deadlines

- By ${nov(20)}: first real buyer contact.

## Limits

Preface.

- Ask the founder: only about money.

- Money: 100 € a month are yours to spend. More text.
- Law: Follow the law.
`;

describe("editing", () => {
  // what HQ shows, the founder can also change there; the CEO (and the unit) learn about it
  let goalPath: string;
  beforeEach(() => {
    goalPath = join(t.tmp, "GOAL.md");
    writeFileSync(goalPath, GOAL_TEXT);
    Object.assign(t, {});
    t.config({ block_minutes: 90, board_active: true, night_rest: true, night_rest_from: 22, night_rest_until: 7,
      deadlines: [{ what: "First contact", until: "2031-11-20" }, { what: "First customer", until: "2031-11-30" }] });
    writeFileSync(mailFiles.sender, '{\n  "from": "x",\n  "first_contacts_per_day": 10,\n  "first_contact_countries": ["US", "CA", "JP"]\n}\n');
    mkdirSync(join(t.tmp, "roles"));
    writeFileSync(join(t.tmp, "roles", "sales.md"), "You are Lena in sales.\nYou write mails.\n");
    writeFileSync(join(t.tmp, "FOUNDER.md"), "# How Robin thinks\n\nWants speed.\n");
    unitSettings.roles = join(t.tmp, "roles");
    unitSettings.founder = join(t.tmp, "FOUNDER.md");
  });
  const goal = () => readFileSync(goalPath, "utf8");
  const setGoalFile = async () => {
    const { ceoFiles } = await import("../agents/ceo/settings.js");
    ceoFiles.goal = goalPath;
  };

  it("the budget changes only the number", async () => {
    await setGoalFile();
    expect(await setSwitch({ what: "budget", value: 150 })).toBe(true);
    expect(goal()).toBe(GOAL_TEXT.replace("100 € a month", "150 € a month"));
    expect(readInbox("ceo")[0].text).toContain("150 € a month");
    expect(await setSwitch({ what: "budget", value: -5 })).toBeNull();
    writeFileSync(goalPath, GOAL_TEXT + "- More: 20 € a month extra.\n");
    expect(await setSwitch({ what: "budget", value: 50 })).toBeNull(); // not unambiguous: change nothing
  });

  it("limits can be changed, added and removed", async () => {
    await setGoalFile();
    expect(setLimit({ nr: 2, old: "Law", what: "Law", text: "Follow the law. New." })).toBe(true);
    expect(goal()).toContain("- Law: Follow the law. New.\n");
    expect(setLimit({ nr: null, what: "Ads", text: "No ads above 20 €." })).toBe(true);
    expect(goal().endsWith("- Law: Follow the law. New.\n- Ads: No ads above 20 €.\n")).toBe(true);
    expect(setLimit({ nr: 0, old: "Ask the founder", text: "" })).toBe(true);
    expect(goal()).not.toContain("Ask the founder");
    expect(limits().map((g) => g.what)).toEqual(["Money", "Law", "Ads"]);
    expect(readInbox("ceo").length).toBe(3);
    const before = goal();
    for (const d of [{ nr: 0, old: "Law", what: "Money", text: "x" }, { nr: null, what: "With: colon", text: "x" }, { nr: 9, old: "Money", text: "" }]) {
      expect(setLimit(d), JSON.stringify(d)).toBeNull();
    }
    expect(goal()).toBe(before);
  });

  it("a deadline shows its words without the metric the CEO counts by", () => {
    t.config({ deadlines: [{ what: "first conversation the company started (`qualified_conversations` at least 1)", until: "2031-11-20" }] });
    expect(deadlines()[0].what).toBe("first conversation the company started");
  });

  it("a deadline moves in the configuration and the goal", async () => {
    await setGoalFile();
    const fresh = localDate(addDays(new Date(), 12));
    expect(setDeadline({ nr: 0, until: fresh })).toBe(true);
    const text = readFileSync(join(t.tmp, "ceo.json"), "utf8");
    expect(JSON.parse(text).deadlines).toEqual([{ what: "First contact", until: fresh }, { what: "First customer", until: "2031-11-30" }]);
    expect(goal()).toContain(`- By ${strftime(addDays(new Date(), 12), "%d.%m.%Y")}: first real buyer contact. Moved from ${nov(20, false)}`);
    expect(readInbox("ceo")[0].text).toContain("First contact");
    expect(setDeadline({ nr: 1, until: localDate(addDays(new Date(), -1)) })).toBeNull();
    expect(setDeadline({ nr: 5, until: fresh })).toBeNull();
  });

  it("a role change reaches the unit and the CEO", () => {
    expect(setText({ what: "role", unit: "sales", text: "You are Lena in sales.\nYou write few, good mails.\n" })).toBe(true);
    expect(readFileSync(join(t.tmp, "roles", "sales.md"), "utf8")).toBe("You are Lena in sales.\nYou write few, good mails.\n");
    expect(readInbox("sales")[0].text).toContain("-You write mails.\n+You write few, good mails.");
    expect(readInbox("ceo").length).toBe(1);
    expect(setText({ what: "founder", text: "# How Robin thinks\n\nWants speed and quality.\n" })).toBe(true);
    expect(readFileSync(join(t.tmp, "FOUNDER.md"), "utf8")).toContain("quality");
    for (const d of [{ what: "role", unit: "nobody", text: "x".repeat(30) }, { what: "founder", text: "short" }, { what: "goal", text: "x".repeat(30) }]) {
      expect(setText(d), JSON.stringify(d)).toBeNull();
    }
  });

  it("night rest can be switched and its hours set", async () => {
    expect(await setSwitch({ what: "board_active", value: false })).toBe(true);
    expect(t.readConfig().board_active).toBe(false);
    expect(await setSwitch({ what: "night_rest", value: false })).toBe(true);
    expect(await setSwitch({ what: "night_rest_until", value: 8 })).toBe(true);
    const c = t.readConfig();
    expect([c.night_rest, c.night_rest_from, c.night_rest_until]).toEqual([false, 22, 8]);
    expect(readInbox("ceo")[0].text).toContain("board");
    expect(readInbox("ceo")[1].text).toContain("Night rest");
    for (const d of [{ what: "night_rest", value: "off" }, { what: "night_rest_from", value: 24 }, { what: "night_rest_until", value: true }]) {
      expect(await setSwitch(d), JSON.stringify(d)).toBeNull();
    }
  });

  it("the founder sets how busy the company is", async () => {
    expect(settingsView().activity).toBe("calm"); // without the field the agents choose their pause, as before
    expect(await setSwitch({ what: "activity", value: "active" })).toBe(true);
    expect(t.readConfig().activity).toBe("active");
    expect(settingsView().activity).toBe("active");
    expect(readInbox("ceo").at(-1)!.text).toContain("at the latest 2 hours after their last block");
    for (const value of ["busy", "toString", 2, null]) expect(await setSwitch({ what: "activity", value }), String(value)).toBeNull();
  });

  it("unit switches, countries and the CEO's block", async () => {
    t.units.sales = { ...t.units.sales, reasoning: "high", block_minutes: 45, quota_stop: 100 };
    t.config({ units: t.units });
    expect(await setSwitch({ what: "reasoning", unit: "sales", value: "medium" })).toBe(true);
    expect(await setSwitch({ what: "block_minutes", unit: "sales", value: 60 })).toBe(true);
    expect(await setSwitch({ what: "quota_stop", unit: "sales", value: 80 })).toBe(true);
    expect(await setSwitch({ what: "ceo_block_minutes", value: 120 })).toBe(true);
    const c = t.readConfig() as { block_minutes: number; units: Record<string, Record<string, unknown>> };
    expect([c.block_minutes, c.units.sales.reasoning, c.units.sales.block_minutes, c.units.sales.quota_stop]).toEqual([120, "medium", 60, 80]);
    for (const d of [{ what: "quota_stop", unit: "sales", value: 5 }, { what: "block_minutes", unit: "sales", value: "60" },
      { what: "country", country: "DE", value: true }, { what: "ceo_block_minutes", value: 999 }]) {
      expect(await setSwitch(d), JSON.stringify(d)).toBeNull();
    }
    expect(await setSwitch({ what: "country", country: "CA", value: false })).toBe(true);
    expect(await setSwitch({ what: "country", country: "AU", value: true })).toBe(true);
    expect(Object.keys(outreach.firstContactCountries())).toEqual(["US", "AU", "JP"]);
    const cause = outreach.firstContactProblem("a@company.ca", { country: "CA", source: "https://company.ca", reason: "x" }) ?? "";
    expect(cause.startsWith("First contacts go only to companies in: USA")).toBe(true);
    expect(cause).not.toContain("Canada");
    expect(readFileSync(mailFiles.sender, "utf8")).toBe('{\n  "from": "x",\n  "first_contacts_per_day": 10,\n  "first_contact_countries": ["US", "AU", "JP"]\n}\n');
  });
});

describe("data", () => {
  beforeEach(() => {
    mkdirSync(join(t.tmp, "units"), { recursive: true });
    const month = strftime(new Date(), "%Y-%m");
    for (const e of [{ time: `${month}-01T10:00:00+07:00`, who: "Jonas (Marketing)", text: "Reported: ad (Ads; evidence: 1)", euro: 15.5 },
      { time: "2000-01-01T10:00:00+07:00", who: "Jonas (Marketing)", text: "Reported: old", euro: 99 },
      { time: `${month}-02T10:00:00+07:00`, who: "Lena (Sales)", text: "Mail to x sent" }]) {
      appendFileSync(join(t.tmp, "units", "outside.jsonl"), JSON.stringify(e) + "\n");
    }
  });

  it("the budget counts only this month's reported amounts", async () => {
    const { ceoFiles } = await import("../agents/ceo/settings.js");
    ceoFiles.goal = join(t.tmp, "GOAL.md");
    writeFileSync(ceoFiles.goal, "# Goal\n\n## Limits\n\nPreface.\n\n- Money: 100 € a month are yours to spend. More text.\n- Law: Follow the law.\n\n## After\n- Not: this.\n");
    const b = budget();
    expect([b.month, b.spent]).toEqual([100, 15.5]);
    expect((b.items as { what: string }[]).map((p) => p.what)).toEqual(["ad (Ads; evidence: 1)"]);
    expect(limits().map((g) => [g.what, g.short])).toEqual([["Money", "100 € a month are yours to spend."], ["Law", "Follow the law."]]);
  });

  it("limits and budget also stand in a German GOAL.md, and a budget of 0 € can be raised", async () => {
    const { ceoFiles } = await import("../agents/ceo/settings.js");
    ceoFiles.goal = join(t.tmp, "GOAL.md");
    writeFileSync(ceoFiles.goal, "# Ziel\n\n## Grenzen\n\n- Geld: 0 € im Monat gibst du selbst aus.\n- Recht: Halte das Recht ein.\n");
    expect(limits().map((g) => g.what)).toEqual(["Geld", "Recht"]);
    expect(budget().month).toBe(0);
    expect(setBudget(80)).toBe(true);
    expect(budget().month).toBe(80);
    expect(readFileSync(ceoFiles.goal, "utf8")).toContain("- Geld: 80 € im Monat gibst du selbst aus.");
  });

  function mails(): void {
    const at = new Date().toISOString().slice(0, 19) + ".000Z";
    [["customer", "Jane <jane@acme.example>", "Re: Your app"], ["foreign", "x@unknown.example", "Hello"], ["auto", "noreply@acme.example", "Receipt"],
      ["us", "robin@studio.example", "Re: internal"]].forEach(([id, from, subject], i) => writeFileSync(join(mailFiles.mailbox, `x${i}_${id}.json`),
      JSON.stringify({ id, from, created_at: at, subject, text: "Thanks!\n\nOn Mon, x wrote:\n> old" })));
    appendFileSync(mailFiles.sent, JSON.stringify({ time: "x", to: "bob@acme.example" }) + "\n");
  }

  it("replies are mails from companies we wrote to", () => {
    mails();
    const a = replies();
    expect(a.map((m) => [m.source, m.address, m.subject])).toEqual([["Jane", "jane@acme.example", "Re: Your app"]]);
    expect(a[0].text).toBe("Thanks!"); // without the quoted thread
  });

  it("directory confirmations, newsletters and doubles are no replies", () => {
    mails();
    const at = new Date().toISOString().slice(0, 19) + ".000Z";
    [["double", "Jane <jane@acme.example>", "Re: Your app"], ["dir", "hello@directory.example", "You are now listed"],
      ["news", "team@announce.market.example", "New features"]].forEach(([id, from, subject]) =>
      writeFileSync(join(mailFiles.mailbox, `y_${id}.json`), JSON.stringify({ id, from, created_at: at, subject, text: "x" })));
    appendFileSync(mailFiles.sent, JSON.stringify({ time: "x", to: "hello@directory.example" }) + "\n");
    appendFileSync(join(t.tmp, "units", "outside.jsonl"), JSON.stringify({ time: isoLocal(new Date()), who: "Milo (Ventures)",
      text: "Reported: entry at https://www.directory.example/submit" }) + "\n");
    expect(replies().map((m) => m.address)).toEqual(["jane@acme.example"]);
    expect(humansHistory(7)[today()].reply).toBe(1); // the same rule as for the board and the CEO
  });

  it("a short text keeps dates and drops commit ids", () => {
    expect(brief("1: The path is live and checked since 13:07, Commit 7301aa9. Then more.")).toBe("The path is live and checked since 13:07.");
    expect(brief(`Six mails were sent on ${nov(14, false)} Rest.`)).toBe(`Six mails were sent on ${nov(14, false)}`);
    expect(brief("A very long sentence without end ".repeat(5), 30)).toBe("A very long sentence without …");
  });

  it("the CEO's headline skips a greeting", () => {
    expect(leadSentence("Hi Sam! Yes, the shop works. More.")).toBe("Yes, the shop works.");
    expect(leadSentence("Hi Sam!")).toBe("Hi Sam!");
    expect(leadSentence("The shop is live! Orders come in.")).toBe("The shop is live!");
  });
});

describe("notifications", () => {
  const device = createECDH("prime256v1");
  device.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const subscription = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: b64(device.getPublicKey()), auth: b64(auth) } };

  it("only the device can read the message", () => {
    const raw = encryptPush(subscription, Buffer.from('{"title": "Hello"}'));
    const salt = raw.subarray(0, 16);
    const rs = raw.readUInt32BE(16);
    const n = raw[20];
    const sender = raw.subarray(21, 21 + n);
    const cipher = raw.subarray(21 + n);
    expect([rs, n]).toEqual([4096, 65]);
    const shared = device.computeSecret(sender);
    const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), device.getPublicKey(), sender]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(cipher.subarray(-16));
    expect(Buffer.concat([d.update(cipher.subarray(0, -16)), d.final()]).toString()).toBe('{"title": "Hello"}\x02');
  });

  it("the VAPID header is signed by the server key", () => {
    const server = createECDH("prime256v1");
    server.generateKeys();
    const key = keyFromPrivate(server.getPrivateKey());
    const head = vapid(subscription.endpoint, key);
    const [tokenPart, k] = head.slice("vapid t=".length).split(", k=");
    const [a, b, sig] = tokenPart.split(".");
    expect(JSON.parse(unb64(b).toString()).aud).toBe("https://web.push.apple.com");
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64(key.publicRaw.subarray(1, 33)), y: b64(key.publicRaw.subarray(33)) },
      format: "jwk" });
    expect(createVerify("SHA256").update(`${a}.${b}`).verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, unb64(sig))).toBe(true);
    expect(unb64(k)).toEqual(key.publicRaw);
  });

  it("only real push services can be subscribed", () => {
    expect(subscribe(subscription)).toBe(true);
    for (const endpoint of ["https://evil.example/x", "http://web.push.apple.com/x", "https://127.0.0.1/x"]) {
      expect(subscribe({ ...subscription, endpoint }), endpoint).toBe(false);
    }
    expect(pushData().subscriptions.length).toBe(1);
  });

  it("new requests are pushed once, old ones never", async () => {
    const sent: string[] = [];
    pushSender.sendOut = async (_title, text) => {
      sent.push(text);
      return 1;
    };
    expect(await reportNew()).toEqual([]); // first time: everything open counts as reported
    writeFileSync(join(t.tmp, "mem", "REQUESTS.md"), WISHES + `\n## Buy domain (${nov(14)})\n- Who: Robin\n- What for: X.\n- Status: open\n`);
    expect(await reportNew()).toEqual(["Buy domain"]);
    expect(await reportNew()).toEqual([]);
    expect(sent).toEqual(["Buy domain"]);
    // two mails of the same person share a title, and each one is told
    for (const subject of ["Order", "Return"]) {
      askFirst("mail", "sales", "Lena", subject, { to: "buyer@shop.example", subject, text: "Hello" });
      expect(await reportNew()).toEqual(["Lena: Sending mails"]);
    }
    expect(await reportNew()).toEqual([]);
  });

  it("without a phone and Telegram what waits comes as a mail to the connected mailbox itself, and again after a failure", async () => {
    const mails: [string, string][] = [];
    const saved = { ...outreach.sending };
    let broken = false;
    outreach.sending.noticeToSelf = async (subject, text) => {
      if (broken) throw new Error("no network");
      mails.push([subject, text]);
    };
    const has = vi.spyOn(credentials, "has").mockReturnValue(false);
    let devices = 0;
    pushSender.sendOut = async () => devices;
    const ask = (subject: string) => askFirst("mail", "sales", "Lena", subject, { to: "buyer@shop.example", subject, text: "It ships on Monday." });
    try {
      writeFileSync(mailFiles.sender, JSON.stringify({ from: "x" }));
      await reportNew();
      ask("Before");
      await reportNew();
      expect(mails).toEqual([]); // no mailbox is connected
      writeFileSync(mailFiles.sender, JSON.stringify({ from: "x", gmail: { address: "team@studio.example" } }));
      ask("Only named");
      await reportNew();
      expect(mails).toEqual([]); // named, but nobody signed in
      has.mockImplementation((name) => name === "gmail");
      ask("Order");
      await reportNew();
      await reportNew();
      expect(mails.map(([s]) => s.replace(/ \[f\d+-[0-9A-F]{16}\]$/, ""))).toEqual(["Lena: Sending mails"]);
      expect(mails[0][1]).toContain("buyer@shop.example\nOrder\n\nIt ships on Monday.");
      broken = true;
      ask("Return");
      await reportNew();
      broken = false;
      await reportNew(); // not every minute
      expect(mails.length).toBe(1);
      writeFileSync(pushFiles.file, JSON.stringify({ ...pushData(), retry_after: Date.now() - 1 }));
      await reportNew();
      expect(mails[1][1]).toContain("Return");
      expect(mails[1][1]).not.toContain("Order\n");
      devices = 1;
      ask("Phone");
      await reportNew();
      expect(mails.length).toBe(2); // the phone has it
    } finally {
      has.mockRestore();
      Object.assign(outreach.sending, saved);
    }
  });
});

describe("the founder answers the notice by mail", () => {
  const saved = { ...outreach.sending };
  const told: string[] = [];
  const mailTo = (extra: object = {}) => {
    askFirst("mail", "sales", "Lena", "Order", { to: "buyer@shop.example", subject: "Order", text: "It ships on Monday.", ...extra });
    return openApprovals().at(-1)!;
  };
  const answer = (subject: string, text: string, from = "Robin <team@studio.example>", headers: Record<string, string> = {}) =>
    founderAnswer({ from, subject, text, headers });

  beforeEach(() => {
    told.length = 0;
    outreach.sending.noticeToSelf = async (_subject, text) => void told.push(text.trim());
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "x", gmail: { address: "team@studio.example" } }));
  });
  afterEach(() => void Object.assign(outreach.sending, saved));

  it("reads yes, no with a reason, and takes a yes with more words for no yes", () => {
    for (const yes of ["Ja", "yes!\n\nOn Monday Robin wrote:\n> Answer No", "Ja.\n\nViele Grüße\nRobin", "OK\n\nSent from my phone", "Ja\n\nAm Mo., 3. Nov. schrieb tpng\n<team@studio.example>:\n> x"]) {
      expect(readAnswer(yes).kind, yes).toBe("yes");
    }
    expect(readAnswer("Ja\n\nRobin Example", "Robin").kind).toBe("yes");
    expect(readAnswer("Ja\n\nRobin Example").kind).toBe("words");
    expect(readAnswer("Ja\n\nRobin ruft erst an", "Robin").kind).toBe("words");
    expect(readAnswer("Nein, zu lang\nBitte kürzer\n\n> Ja")).toEqual({ kind: "no", text: "zu lang\nBitte kürzer" });
    for (const words of ["Ja, aber erst morgen", "Ja\nAber ohne den letzten Satz", "", "> Ja", "Noch nicht"]) expect(readAnswer(words).kind, words).toBe("words");
  });

  it("no refuses with the reason, words go to the agent and the mail keeps waiting", async () => {
    const a = mailTo();
    expect(await answer(`Re: x ${answerTag(a)}`, "Ja, aber erst morgen")).toBe(true);
    expect(approvals()[a.id].status).toBe("open");
    expect(readInbox("sales").at(-1)!.text).toContain("Ja, aber erst morgen");
    expect(told.length).toBe(1);
    expect(await answer(`Re: x ${answerTag(a)}`, "No, too early")).toBe(true);
    expect(approvals()[a.id].status).toBe("refused");
    expect(readInbox("sales").at(-1)!.text).toContain("too early");
    expect(await answer(`Re: x ${answerTag(a)}`, "Yes")).toBe(true);
    expect(approvals()[a.id].status).toBe("refused");
    expect(told.length).toBe(2);
  });

  it("yes sends the mail once, and a mail that did not go out is told", async () => {
    const mail = vi.spyOn(freedomActions, "mail").mockResolvedValue([true, "Mail sent."]);
    try {
      const a = mailTo();
      // the way a real answer comes in: through the mailbox, which keeps nothing of it
      const raw = Buffer.from(`From: Robin <team@studio.example>\r\nTo: team@studio.example\r\nSubject: Re: Lena: Sending mails ${answerTag(a)}\r\n\r\nYes\r\n`);
      mailHooks.founderAnswer = founderAnswer;
      expect(await inbox.storeGmail("gm-77", raw, new Date(), "team@studio.example", () => undefined)).toBe(false);
      await answer(`Re: x ${answerTag(a)}`, "Yes");
      expect(mail).toHaveBeenCalledTimes(1);
      expect(mail.mock.calls[0][0].text).toBe("It ships on Monday.");
      expect(approvals()[a.id].status).toBe("allowed");
      expect(told.length).toBe(1); // only the second answer hears that it is decided
      mail.mockRejectedValue(new Error("no network"));
      await answer(`Re: x ${answerTag(mailTo())}`, "Yes");
      expect(told.length).toBe(2);
    } finally {
      mail.mockRestore();
      mailHooks.founderAnswer = async () => false;
    }
  });

  it("a wrong code, a foreign sender, the notice itself, an automatic reply and a mail with attachments decide nothing", async () => {
    const a = mailTo();
    const b = mailTo({ attachments: ["/tmp/offer.pdf"] });
    const tag = answerTag(a);
    expect(await answer(`Re: x [f${a.id}-0123456789ABCDEF]`, "Yes")).toBe(false);
    expect(await answer(`Re: x ${answerTag(b).replace(`f${b.id}-`, `f${a.id}-`)}`, "Yes")).toBe(false);
    expect(await answer("Re: x", "Yes")).toBe(false);
    expect(await answer(`Re: x ${tag}`, "Yes", "buyer@shop.example")).toBe(true);
    expect(await answer(`Re: x ${tag}`, "Yes", "team@studio.example, buyer@shop.example")).toBe(true);
    expect(await answer(`x ${tag}`, "Yes", undefined, { "auto-submitted": "auto-generated" })).toBe(true);
    expect(told).toEqual([]);
    expect(await answer(`Re: x ${answerTag(b)}`, "Yes")).toBe(true);
    expect([approvals()[a.id].status, approvals()[b.id].status]).toEqual(["open", "open"]);
  });
});

describe("renaming a person", () => {
  it("only the name changes: the old one still finds the person, the picture moves along and the team is told", () => {
    writeFileSync(join(t.tmp, "images", "lena.jpg"), "x");
    writeFileSync(join(t.tmp, "images", "lena-full.jpg"), "x");
    expect(renamePerson({ unit: "sales", name: "Mara" }, join(t.tmp, "images"))).toBe(true);
    const [, bs] = unitSettingsOf();
    expect([bs.sales.person, bs.sales.former_names]).toEqual(["Mara", ["Lena"]]);
    expect(resolveUnit("Lena", bs)).toBe("sales"); // a message to the old name still arrives
    expect(resolveUnit("Mara", bs)).toBe("sales");
    expect(existsSync(join(t.tmp, "images", "mara.jpg")) && existsSync(join(t.tmp, "images", "mara-full.jpg"))).toBe(true);
    expect(readInbox("sales").at(-1)!.text).toContain("you are now called Mara");
    expect(readInbox("marketing").at(-1)!.text).toContain("Lena (Sales) is now called Mara");
    expect(readInbox("ceo").at(-1)!.text).toContain("Lena (Sales) is now called Mara");
    // back again: the name returns, and the other stays a former name
    expect(renamePerson({ unit: "sales", name: "Lena" }, join(t.tmp, "images"))).toBe(true);
    expect(unitSettingsOf()[1].sales.former_names).toEqual(["Mara"]);
    // not a name of another, not the CEO, not code, not an unknown unit
    expect(renamePerson({ unit: "sales", name: "Jonas" }, join(t.tmp, "images"))).toBeNull();
    expect(renamePerson({ unit: "sales", name: "CEO" }, join(t.tmp, "images"))).toBeNull();
    expect(renamePerson({ unit: "sales", name: "<b>x</b>" }, join(t.tmp, "images"))).toBeNull();
    expect(renamePerson({ unit: "nobody", name: "Kim" }, join(t.tmp, "images"))).toBeNull();
  });
});
