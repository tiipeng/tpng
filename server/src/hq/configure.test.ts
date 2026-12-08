import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { paths } from "@avs/core";
import type { CeoAnswer, CeoState } from "@avs/shared";
import { answer, setUpCompany, type TestCompany } from "../testing/company.js";
import { applyAnswer, ceoActions } from "../agents/ceo/answer.js";
import { ceoFiles, config } from "../agents/ceo/settings.js";
import { approvals, decideApproval, freedom, freedomActions, openApprovals, presetOf } from "../agents/company/freedom.js";
import { weeklyReportRound } from "../agents/company/weekly-report.js";
import { readInbox } from "../agents/units/messages.js";
import { settings, unitSettings } from "../agents/units/settings.js";
import { newRole, retireRole, setSwitch } from "./edits.js";
import { pictures, roleFile, settingsView, team, welcomeSeen, welcomeView, zentraleTexts } from "./views.js";
import { toneSection } from "../agents/company/tone.js";
import { mailFiles } from "@avs/mail";

// The founder configures means, limits and rhythm, never single steps: first contacts, presets, the weekly report and
// the roles of the team.

let t: TestCompany;
const savedActions = { ...freedomActions };
let sent: string[];
beforeEach(() => {
  t = setUpCompany(true);
  sent = [];
  ceoActions.ceoMail = async (m) => {
    sent.push(m.to);
    return [true, `Mail to ${m.to} sent.`];
  };
  freedomActions.mail = async (m) => {
    sent.push(m.to);
    return [true, `Mail to ${m.to} sent.`];
  };
});
afterEach(() => {
  Object.assign(freedomActions, savedActions);
  t.restore();
});

const mail = (to: string, first: boolean) => ({ to, subject: "Hello", text: "A short note.", in_reply_to: null, attachments: [],
  first_contact: first ? { country: "US", source: "their website", reason: "they asked for it" } : null });
const apply = (a: Record<string, unknown>, st: CeoState = { notes: [] }) =>
  applyAnswer(config(), st, answer(a) as unknown as CeoAnswer, "b").then(() => st);

describe("first contacts", () => {
  it("can wait for the founder while replies to known people go out", async () => {
    t.config({ freedom: { contact: "ask" } });
    const st = await apply({ mails: [mail("known@shop.example", false), mail("new@shop.example", true)] });
    expect(sent).toEqual(["known@shop.example"]);
    expect(openApprovals()).toMatchObject([{ kind: "contact", who: "ceo" }]);
    expect(st.notes!.join(" ")).toContain("Writing to new people (first contact) needs");
    expect(await decideApproval("1", true)).toContain("Mail to new@shop.example sent.");
    expect(sent).toEqual(["known@shop.example", "new@shop.example"]);
  });

  it("the stricter setting holds: mail never stops first contacts too", async () => {
    t.config({ freedom: { mail: "never", contact: "self" } });
    await apply({ mails: [mail("new@shop.example", true)] });
    expect(sent).toEqual([]);
    expect(openApprovals()).toEqual([]);
  });
});

describe("presets", () => {
  it("the first freedom setting goes into an empty object as valid JSON", async () => {
    t.config({ freedom: {} });
    expect(await setSwitch({ what: "freedom", action: "mail", value: "ask" })).toBe(true);
    expect(JSON.parse(readFileSync(ceoFiles.config, "utf8")).freedom).toEqual({ mail: "ask" });
    expect(await setSwitch({ what: "freedom", action: "post", value: "never" })).toBe(true);
    expect(freedom("post")).toBe("never");
  });

  it("set freedom and activity at once; a single change makes them the founder's own", async () => {
    expect(presetOf()).toBeNull(); // everything "self" with a calm company is no preset
    expect(await setSwitch({ what: "preset", value: "careful" })).toBe(true);
    expect(freedom("mail")).toBe("ask");
    expect(freedom("spend")).toBe("never");
    expect(config().activity).toBe("calm");
    expect(settingsView().preset).toBe("careful");
    expect(readInbox("ceo").at(-1)!.text).toContain('preset "careful"');
    expect(await setSwitch({ what: "preset", value: "balanced" })).toBe(true);
    expect([freedom("mail"), freedom("contact"), config().activity]).toEqual(["self", "ask", "active"]);
    expect(await setSwitch({ what: "freedom", action: "contact", value: "self" })).toBe(true);
    expect(settingsView().preset).toBeNull();
    expect(await setSwitch({ what: "preset", value: "reckless" })).toBeNull();
  });
});

describe("switches of a fresh install", () => {
  it("are written even when the field is not in the file yet", async () => {
    const c = JSON.parse(readFileSync(ceoFiles.config, "utf8")) as Record<string, unknown>;
    delete c.board_active;
    writeFileSync(ceoFiles.config, JSON.stringify(c, null, 1) + "\n");
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "Sample <hello@example.invalid>", allowed_domains: [] }, null, 1) + "\n");
    expect(await setSwitch({ what: "board_active", value: false })).toBe(true);
    expect(await setSwitch({ what: "first_contacts_per_day", value: 5 })).toBe(true);
    expect(await setSwitch({ what: "country", country: "JP", value: false })).toBe(true);
    expect(config().board_active).toBe(false);
    const sender = JSON.parse(readFileSync(mailFiles.sender, "utf8")) as Record<string, unknown>;
    expect(sender.first_contacts_per_day).toBe(5);
    expect(sender.first_contact_countries).not.toContain("JP");
    expect(sender.allowed_domains).toEqual([]);
  });
});

describe("the weekly report", () => {
  it("comes on the founder's weekday and hour, or not at all", async () => {
    const monday = new Date(2031, 0, 13, 9, 0);
    const wednesday = new Date(2031, 0, 15, 9, 0);
    expect(await setSwitch({ what: "weekly_report_day", value: 3 })).toBe(true);
    expect(await setSwitch({ what: "weekly_report_hour", value: 10 })).toBe(true);
    expect(weeklyReportRound(monday)).toBe(false);
    expect(weeklyReportRound(wednesday)).toBe(false); // before ten
    expect(weeklyReportRound(new Date(2031, 0, 15, 10, 5))).toBe(true);
    expect(await setSwitch({ what: "weekly_report", value: false })).toBe(true);
    expect(weeklyReportRound(new Date(2031, 0, 22, 11, 0))).toBe(false);
    expect(settingsView()).toMatchObject({ weekly_report: false, weekly_report_day: 3, weekly_report_hour: 10 });
    expect(await setSwitch({ what: "weekly_report_day", value: 7 })).toBeNull();
    t.config({ weekly_report: true, weekly_report_day: 9, weekly_report_hour: 8 }); // typed by hand: no weekday, so Monday
    expect(weeklyReportRound(new Date(2031, 0, 27, 9, 0))).toBe(true);
  });
});

describe("HQ's language", () => {
  it("comes with AVS for a German founder; the installation's own words win", () => {
    t.config({ language: "English" });
    expect(zentraleTexts()?.texts?.Add).not.toBe("Hinzufügen");
    t.config({ language: "Deutsch" });
    expect(zentraleTexts()).toMatchObject({ locale: "de-DE", texts: { Add: "Hinzufügen", Means: "Mittel" } });
    paths.config = join(t.tmp, "own-config"); // never the example company's folder
    mkdirSync(paths.config);
    writeFileSync(join(paths.config, "zentrale-texts.json"), JSON.stringify({ texts: { Add: "Dazu" } }));
    expect(zentraleTexts()?.texts).toMatchObject({ Add: "Dazu", Means: "Mittel" });
  });

  it("is the founder's own choice, apart from the language the team writes in", async () => {
    t.config({ language: "Deutsch" });
    expect(await setSwitch({ what: "zentrale_language", value: "English" })).toBe(true);
    expect(config()).toMatchObject({ language: "Deutsch", zentrale_language: "English" });
    expect(zentraleTexts()?.texts?.Add).not.toBe("Hinzufügen");
    expect(settingsView()).toMatchObject({ zentrale_language: "English", zentrale_languages: ["English", "Deutsch"] });
    expect(await setSwitch({ what: "zentrale_language", value: "Deutsch" })).toBe(true);
    expect(zentraleTexts()?.texts?.Add).toBe("Hinzufügen");
    expect(await setSwitch({ what: "zentrale_language", value: "Klingon" })).toBeNull();
  });
});

describe("pictures and voices", () => {
  it("a person takes a picture from the gallery and a tone, the CEO too; the voice reaches the instructions", async () => {
    expect(pictures()).toEqual(expect.arrayContaining(["penguin", "fox", "owl"]));
    expect(await setSwitch({ unit: "sales", what: "picture", value: "owl" })).toBe(true);
    expect(await setSwitch({ unit: "sales", what: "picture", value: "unicorn" })).toBeNull();
    expect(await setSwitch({ unit: "ceo", what: "picture", value: "penguin" })).toBe(true);
    expect(await setSwitch({ unit: "sales", what: "tone", value: "warm" })).toBe(true);
    expect(await setSwitch({ unit: "ceo", what: "tone", value: "like a calm old shopkeeper" })).toBe(true);
    const c = config();
    expect(c).toMatchObject({ picture: "penguin", tone: "like a calm old shopkeeper", units: { sales: { picture: "owl", tone: "warm" } } });
    expect(team().find((p) => p.id === "sales")?.image).toBe("team/owl");
    expect(toneSection("warm")).toContain("Warm and personal");
    expect(toneSection("like a calm old shopkeeper")).toContain("like a calm old shopkeeper");
    expect(toneSection("")).toBe("");
    expect(readInbox("ceo").map((m) => m.text).join("\n")).toContain("writes in this voice from now on");
  });

  it("the model plan is the founder's switch, and the CEO hears of it", async () => {
    expect(settingsView().model_plan).toBe("best");
    expect(await setSwitch({ what: "model_plan", value: "lean" })).toBe(true);
    expect(await setSwitch({ what: "model_plan", value: "cheapest" })).toBeNull();
    expect(config().model_plan).toBe("lean");
    expect(readInbox("ceo").map((m) => m.text).join("\n")).toContain('model plan "lean"');
  });
});

describe("the welcome", () => {
  it("is shown until the founder has seen it; a company without one opens normally", () => {
    expect(welcomeView()).toBeNull();
    expect(welcomeSeen()).toBe(false);
    writeFileSync(join(paths.state, "welcome.json"), JSON.stringify({ greeting: "Hi Sam.", intros: { sales: "Lena finds buyers." }, by: "prepared" }));
    expect(welcomeView()).toEqual({ greeting: "Hi Sam.", intros: { sales: "Lena finds buyers." }, seen: false });
    expect(welcomeSeen()).toBe(true);
    expect(welcomeView()?.seen).toBe(true);
  });
});

describe("roles", () => {
  const role = { title: "Customer care", person: "Mira", text: "Answers every customer question within a day and collects what they ask for.",
    fields: ["mails"] };

  it("the founder adds a role; it works in its own rhythm and the CEO hears of it", () => {
    const id = newRole(role);
    expect(id).toBe("customer-care");
    const v = settings()[1]["customer-care"];
    expect(v).toMatchObject({ active: true, person: "Mira", title: "Customer care", wake: "regular", self_directed: true, fields: ["mails"] });
    expect(readFileSync(join(unitSettings.roles, "customer-care.md"), "utf8")).toContain("every customer question");
    expect(readInbox("ceo").at(-1)!.text).toContain("added Mira (Customer care)");
    expect(newRole({ ...role, title: "Support" })).toEqual({ error: "Someone in the team already has this name or title." });
    expect(newRole({ ...role, person: "Lea", title: "customer care" })).toMatchObject({ error: expect.any(String) });
    expect(newRole({ ...role, person: "Lea", title: "Care", fields: ["money"] })).toEqual({ error: "Unknown field." });
    expect(newRole({ ...role, person: "Lea", title: "Care", text: "short" })).toMatchObject({ error: expect.any(String) });
  });

  it("each role gets its rhythm and hours; a removed role leaves the team but keeps its files", async () => {
    newRole(role);
    expect(await setSwitch({ unit: "customer-care", what: "wake", value: "order" })).toBe(true);
    expect(await setSwitch({ unit: "customer-care", what: "minutes_per_day", value: 120 })).toBe(true);
    expect(roleFile("customer-care")!.settings).toMatchObject({ wake: "order", minutes_per_day: 120 });
    expect(await setSwitch({ unit: "customer-care", what: "minutes_per_day", value: null })).toBe(true);
    expect(settings()[1]["customer-care"].minutes_per_day).toBeNull();
    expect(await setSwitch({ unit: "customer-care", what: "wake", value: "sometimes" })).toBeNull();
    // how large a conversation may grow before it starts fresh: for the company, and a role's own
    expect(settingsView().conversation_k).toBe(80);
    expect(await setSwitch({ what: "conversation_tokens", value: 50 })).toBe(true);
    expect(config().conversation_tokens).toBe(50_000);
    expect(await setSwitch({ unit: "customer-care", what: "conversation_tokens", value: 120 })).toBe(true);
    expect(roleFile("customer-care")!.settings).toMatchObject({ conversation_k: 120 });
    expect(await setSwitch({ unit: "customer-care", what: "conversation_tokens", value: null })).toBe(true);
    expect(roleFile("customer-care")!.settings).toMatchObject({ conversation_k: 0 });
    expect(await setSwitch({ what: "conversation_tokens", value: 5 })).toBeNull(); // too small to work with
    expect(await setSwitch({ what: "conversation_tokens", value: 0 })).toBe(true);
    expect(settingsView().conversation_k).toBe(0);
    expect(retireRole("customer-care")).toBe(true);
    expect(settings()[1]["customer-care"]).toBeUndefined();
    expect(existsSync(join(unitSettings.roles, "customer-care.md"))).toBe(true);
    expect(retireRole("customer-care")).toBeNull();
    expect(newRole(role)).toBe("customer-care-2"); // the old role's files stay where they are
    expect(Object.keys(approvals())).toEqual([]);
  });
});
