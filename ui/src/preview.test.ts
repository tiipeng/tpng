import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { de } from "../../server/src/hq/locales/de.js";
import { setTexts } from "./i18n.js";
import { Preview } from "./views/Setup.js";

// What the setup's preview says about mails, posts and the website is what the founder chose, in both languages, and no more.
const job = (value: string, label: string, freedom: Record<string, string>, first = "a first draft to look at") => ({ value, label, text: "", person: "Sam",
  picture: "fox", duties: [], counts: "the result you set", first, freedom: Object.entries(freedom).map(([action, l]) => ({ action, label: l })) });
const JOBS = {
  social: job("social", "Social media", { post: "Publishing posts" }, "first 3 post drafts waiting for your yes"),
  mails: job("mails", "Customer mails", { mail: "Sending replies" }),
  other: job("other", "Something else", { mail: "Sending mails", post: "Posting on your accounts", publish: "Putting a website live" }),
};
type Level = "ask" | "self" | "never";
const render = (jobs: (keyof typeof JOBS)[], freedom: Record<string, Level>) => renderToString(createElement(Preview, { jobs: jobs.map((j) => JOBS[j]),
  a: { company: "Sample Candles", what: "", link: "", jobs, channels: ["Instagram"], per_week: 3, said: {}, freedom, founder: "Robin", language: "English",
    public_language: "same", runtime: "codex", ai_week: "30" } }));
/** The lists about what goes out: their heading and their lines. */
const shown = (jobs: (keyof typeof JOBS)[], freedom: Record<string, Level>, headings = ["Asks you first", "May do on its own", "Never"]) =>
  Object.fromEntries([...render(jobs, freedom).matchAll(/<p class="lbl">([^<]*)<\/p>((?:<span>[^<]*<\/span>)*)/g)].filter(([, h]) => headings.includes(h))
    .map(([, h, lines]) => [h, [...lines.matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1])]));

describe("the setup's preview of what goes out", () => {
  afterEach(() => setTexts(null));

  it("asks first for what the founder did not change", () => {
    expect(shown(["mails"], {})).toEqual({ "Asks you first": ["Sending replies"] });
    expect(shown(["social"], { post: "ask" })).toEqual({ "Asks you first": ["Publishing posts"] });
  });

  it("never is shown as never, not as allowed", () => {
    expect(shown(["mails"], { mail: "never" })).toEqual({ Never: ["Sending replies"] });
    expect(shown(["social"], { post: "never" })).toEqual({ Never: ["Publishing posts"] });
  });

  it("on its own names what goes out, and that an uninvited first mail still asks", () => {
    expect(shown(["social"], { post: "self" })).toEqual({ "May do on its own": ["Publishing posts"] });
    expect(shown(["mails"], { mail: "self" })).toEqual({ "Asks you first": ["Uninvited first mails to companies"], "May do on its own": ["Sending replies"] });
  });

  it("keeps mixed settings apart, also with two jobs", () => {
    expect(shown(["other"], { mail: "self", post: "never" })).toEqual({ "Asks you first": ["Putting a website live", "Uninvited first mails to companies"],
      "May do on its own": ["Sending mails"], Never: ["Posting on your accounts"] });
    expect(shown(["mails", "social"], { mail: "never", post: "self" })).toEqual({ "May do on its own": ["Publishing posts"], Never: ["Sending replies"] });
  });

  it("promises drafts waiting for a yes only when posts ask first", () => {
    expect(render(["social"], { post: "ask" })).toContain("First: first 3 post drafts waiting for your yes");
    for (const post of ["self", "never"] as const) expect(render(["social"], { post })).toMatch(/First: first 3 post drafts</);
  });

  it("says the same in German", () => {
    setTexts({ locale: "de", texts: de });
    const german = ["Fragt dich vorher", "Darf er allein", "Nie"];
    expect(shown(["other"], { mail: "self", post: "never" }, german)).toEqual({ "Fragt dich vorher": ["Eine Website live stellen", "Unaufgeforderte erste Mails an Firmen"],
      "Darf er allein": ["Mails senden"], Nie: ["Auf deinen Konten posten"] });
    expect(render(["social"], { post: "never" })).toMatch(/Als Erstes: die ersten 3 Beitragsentwürfe</);
  });
});
