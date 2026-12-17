import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { companyProjects } from "@avs/hosting";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectsLines } from "../agents/company/project-goals.js";
import { takeOver } from "../agents/plans.js";
import { deliver, readInbox } from "../agents/units/messages.js";
import { unitSettings } from "../agents/units/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey } from "./auth.js";
import { de } from "./locales/de.js";
import { translator } from "./translate.js";
import { projectsView, team } from "./views.js";

// What the founder writes to the people on a project from its sheet in HQ, over the paths the page uses.

const PROJECT = "Clip series";
let t: TestCompany;
let cookie: string;
const savedKey = { ...hqKey };

beforeEach(async () => {
  t = setUpCompany(true);
  hqKey.key = () => "secret-123";
  cookie = (await hqApp().request("/signin?t=secret-123")).headers.get("Set-Cookie")!.split(";")[0];
  await takeOver({ product: PROJECT, goal: "Ten clips online", milestones: [
    { nr: 1, what: "Film", done_when: "online", who: "Jonas", status: "open", evidence: "" }] });
});
afterEach(() => {
  vi.useRealTimers();
  Object.assign(hqKey, savedKey);
  t.restore();
});

/** Posts as the page does: the status and, when HQ refuses, its reason. */
async function post(path: string, data: Record<string, unknown>): Promise<[number, string]> {
  const r = await hqApp().request(path, { method: "POST", headers: { "Content-Type": "application/json", "X-HQ": "1", Cookie: cookie },
    body: JSON.stringify({ name: PROJECT, ...data }) });
  return [r.status, await r.text()];
}
const notes = () => projectsView().find((p) => p.name === PROJECT)!.notes as { time: string; text: string }[];
const got = (who: string) => readInbox(who).filter((m) => m.source === "founder").map((m) => m.text);
/** The founder has written to this person as often today as one person may get messages from one sender. */
const fill = (who: string) => {
  for (let i = 0; i < unitSettings.pairLimit; i++) expect(deliver("founder", who, `Earlier message ${i + 1}`)[0]).toBe(true);
};

describe("a message to the people on a project", () => {
  it("reaches nobody while one of them cannot get it, and each of the others once when it is sent again", async () => {
    // the first one got it, the second did not: the note was not kept, the CEO knew nothing, and a second try came twice
    fill("marketing");
    const told = readInbox("ceo").length;
    const message = { text: "Shorter clips.", keep: true };
    const refused = `Nothing was sent. Already at the limit of ${unitSettings.pairLimit} messages from you today: Jonas.`;
    for (const to of [["sales", "marketing"], ["marketing", "sales"], ["sales", "product", "marketing"]]) {
      expect(await post("/project_note", { ...message, to }), to.join()).toEqual([400, refused]);
      expect([got("sales"), got("product"), notes(), readInbox("ceo").length], to.join()).toEqual([[], [], [], told]);
    }
    expect(await post("/project_note", { ...message, to: ["sales", "product"] })).toEqual([204, ""]);
    for (const who of ["sales", "product"]) expect(got(who), who).toEqual([expect.stringContaining(`about ${PROJECT}: Shorter clips.`)]);
    expect(got("marketing")).toHaveLength(unitSettings.pairLimit);
    expect(notes().map((n) => n.text)).toEqual(["Shorter clips."]);
    expect(readInbox("ceo")).toHaveLength(told + 1);
  });

  it("says who is switched off instead of leaving them out, and sends nothing", async () => {
    t.units.ventures.active = false;
    t.config({ units: t.units });
    const told = readInbox("ceo").length;
    expect(await post("/project_note", { to: ["sales", "ventures"], text: "Shorter clips.", keep: true }))
      .toEqual([400, "Nothing was sent. Switched off: Milo."]);
    expect([got("sales"), notes(), readInbox("ceo").length]).toEqual([[], [], told]);
  });

  it("goes to everyone chosen, once each, and to the CEO as one notice", async () => {
    const told = readInbox("ceo").length;
    expect(await post("/project_note", { to: ["sales", "marketing", "sales"], text: "Shorter clips.", keep: false })).toEqual([204, ""]);
    for (const who of ["sales", "marketing"]) {
      expect(readInbox(who), who).toHaveLength(1);
      expect(readInbox(who)[0]).toMatchObject({ source: "founder", wake: true });
    }
    expect(got("product")).toEqual([]);
    expect(notes()).toEqual([]);
    expect(readInbox("ceo").slice(told).map((m) => m.text)).toEqual([expect.stringContaining(`wrote to Lena (Sales), Jonas (Marketing) about ${PROJECT}`)]);
  });

  it("without anybody chosen is only a note, and nothing at all unless it is kept", async () => {
    const told = readInbox("ceo").length;
    expect(await post("/project_note", { to: [], text: "Shorter clips.", keep: false })).toEqual([400, "Choose who should read it."]);
    expect([notes(), readInbox("ceo").length]).toEqual([[], told]);
    expect(await post("/project_note", { to: [], text: "Shorter clips.", keep: true })).toEqual([204, ""]);
    for (const who of ["sales", "marketing", "product", "review", "ventures"]) expect(readInbox(who), who).toEqual([]);
    expect(notes().map((n) => n.text)).toEqual(["Shorter clips."]);
    expect(readInbox("ceo").slice(told).map((m) => m.text)).toEqual([expect.stringContaining(`added a note to ${PROJECT}: Shorter clips.`)]);
  });

  it("that HQ refuses says why in the founder's language, with names and numbers as they are", async () => {
    const german = translator(de);
    const say = async (data: Record<string, unknown>) => german((await post("/project_note", { to: ["sales"], text: "Shorter clips.", ...data }))[1]);
    expect(await say({ name: "Bakery" })).toBe("Dieses Projekt gibt es nicht.");
    expect(await say({ text: " " })).toBe("Schreib, was sie wissen sollen.");
    expect(await say({ to: [] })).toBe("Wähle, wer es lesen soll.");
    for (const who of ["marketing", "product"]) fill(who);
    expect(await say({ to: ["sales", "marketing", "product"] }))
      .toBe(`Nichts gesendet. Das Tageslimit von ${unitSettings.pairLimit} Nachrichten von dir ist erreicht bei: Jonas, Ben.`);
    t.units.ventures.active = false;
    t.config({ units: t.units });
    expect(await say({ to: ["sales", "ventures"] })).toBe("Nichts gesendet. Ausgeschaltet: Milo.");
  });
});

describe("a message whose readers or project changed between the click and HQ", () => {
  const message = { to: ["sales", "product"], text: "Shorter clips.", keep: true };
  /** What the page shows and sends along on the click. */
  const shown = () => ({ folder: projectsView().find((p) => p.name === PROJECT)!.folder,
    readers: message.to.map((id) => team().find((x) => x.id === id)!).map(({ id, name, title }) => ({ id, name, title })) });
  const reached = () => [...["sales", "marketing", "product"].filter((who) => got(who).length), ...notes().map((n) => n.text)];
  const move = (folder: string) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(companyProjects.registry(), JSON.stringify({ ...JSON.parse(readFileSync(companyProjects.registry(), "utf8")), [PROJECT]: folder }));
  };
  const CHANGES: [string, () => void][] = [
    ["belongs to someone else", () => { t.units.sales.person = "Ari"; }],
    ["was swapped with a colleague's", () => { [t.units.sales.person, t.units.marketing.person] = ["Jonas", "Lena"]; }],
    ["has other duties", () => { t.units.sales.title = "Customer care"; }],
    ["left the team", () => { t.units.sales.retired = true; }],
  ];

  it.each(CHANGES)("reaches nobody when a chosen role %s, until the founder has seen it", async (_, change) => {
    const before = shown();
    change();
    t.config({ units: t.units });
    const told = readInbox("ceo").length;
    const [status, why] = await post("/project_note", { ...message, ...before });
    expect([status, why]).toEqual([400, "The assignment for Lena (Sales) changed or is no longer available. Check the recipients before sending."]);
    expect(translator(de)(why)).toBe("Die Auswahl für Lena (Sales) hat sich geändert oder ist nicht mehr verfügbar. Prüfe vor dem Senden, wer die Notiz bekommt.");
    expect([reached(), readInbox("ceo").length]).toEqual([[], told]);
    const to = message.to.filter((id) => team().some((x) => x.id === id));
    expect(await post("/project_note", { ...message, to, folder: before.folder, readers: team().filter((x) => to.includes(String(x.id))) })).toEqual([204, ""]);
    expect(reached()).toEqual([...to, "Shorter clips."]);
  });

  it.each([["to someone", message.to], ["only kept", []]])("is not taken for another folder with the project's name (%s)", async (_, to) => {
    const before = shown();
    move(join(t.tmp, "projects", "other-clips"));
    const told = readInbox("ceo").length;
    const readers = to.length ? before.readers : [];
    expect(await post("/project_note", { ...message, ...before, to, readers })).toEqual([400, "This project cannot be identified. Check its name and folder before sending."]);
    expect([reached(), readInbox("ceo").length]).toEqual([[], told]);
    expect(await post("/project_note", { ...message, ...shown(), to, readers })).toEqual([204, ""]);
    expect(reached()).toEqual([...to, "Shorter clips."]);
  });

  it("goes out when only others changed, and for a moved product that HQ still shows at the folder it is sold from", async () => {
    const { folder } = shown();
    writeFileSync(join(t.tmp, "for_sale.json"), JSON.stringify({ [String(folder)]: { name: PROJECT, folder, since: "2031-01-01T10:00" } }));
    move(join(t.tmp, "projects", "new-place"));
    const before = shown();
    expect(before.folder).toBe(folder);
    t.units.marketing.person = "Ari";
    t.config({ units: t.units });
    expect(await post("/project_note", { ...message, ...before })).toEqual([204, ""]);
    expect(reached()).toEqual(["sales", "product", "Shorter clips."]);
  });

  it("requires the whole group shown for this delivery, even for a kept note", async () => {
    const { folder, readers } = shown();
    for (const mixed of [
      { folder }, { readers }, { folder, readers: readers.slice(1) }, { folder, readers: [...readers, readers[0]] },
      { folder, readers: [readers[0], readers[0]] }, { folder, readers: [], to: ["sales"] },
    ]) {
      expect((await post("/project_note", { ...message, ...mixed }))[0]).toBe(400);
      expect(reached()).toEqual([]);
    }
  });

  it("asks again if another project now uses the same folder", async () => {
    const before = shown();
    const registry = companyProjects.registry();
    writeFileSync(registry, JSON.stringify({ ...JSON.parse(readFileSync(registry, "utf8")), Other: before.folder }));
    expect((await post("/project_note", { ...message, ...before }))[0]).toBe(400);
    expect(reached()).toEqual([]);
  });

  it("is taken as before from a page that does not say whom and which folder it showed", async () => {
    t.units.sales.person = "Ari";
    t.config({ units: t.units });
    move(join(t.tmp, "projects", "other-clips"));
    expect(await post("/project_note", message)).toEqual([204, ""]);
    expect(reached()).toEqual(["sales", "product", "Shorter clips."]);
  });
});

describe("notes the founder keeps for a project", () => {
  it("are taken back one by one, even when two were kept in the same second", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2031, 10, 13, 10, 0, 0) });
    for (const text of ["Shorter clips.", "No music.", "Subtitles always."]) {
      expect(await post("/project_note", { to: [], text, keep: true })).toEqual([204, ""]);
    }
    expect(notes().map((n) => n.text)).toEqual(["Shorter clips.", "No music.", "Subtitles always."]);
    const time = notes()[1].time;
    expect(await post("/project_note_drop", { time })).toEqual([204, ""]);
    expect(notes().map((n) => n.text)).toEqual(["Shorter clips.", "Subtitles always."]);
    expect(readInbox("ceo").at(-1)!.text).toContain(`took back their note for ${PROJECT}: No music.`);
    expect(projectsLines().filter((l) => l.includes("founder's note")).map((l) => l.split(": ")[1])).toEqual(["Shorter clips.", "Subtitles always."]);
    const told = readInbox("ceo").length;
    expect((await post("/project_note_drop", { time }))[0], "it is gone already").toBe(400);
    expect([notes().length, readInbox("ceo").length]).toEqual([2, told]);
  });
});
