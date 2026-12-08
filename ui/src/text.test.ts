import { describe, expect, it } from "vitest";
import { setTexts, t, tLines } from "./i18n.js";
import { b64u8, barHeight, buildLine, dayMonth, dayName, firstLine, money, readable, withFiles } from "./text.js";

describe("texts in HQ", () => {
  it("file references become links, other paths stay text", () => {
    expect(withFiles("See units/sales/LEADS.md and ceo/STRATEGY.md.")).toEqual([
      "See ", { ref: "units/sales/LEADS.md", name: "LEADS.md" }, " and ", { ref: "ceo/STRATEGY.md", name: "STRATEGY.md" }, "."]);
    expect(withFiles("bereiche/vertrieb/x.txt")).toEqual([{ ref: "bereiche/vertrieb/x.txt", name: "x.txt" }]);
    expect(withFiles("/srv/avs-ceo/NOTES.md")).toEqual([{ ref: "/srv/avs-ceo/NOTES.md", name: "NOTES.md" }]);
    expect(withFiles("/home/a/AVS/units/sales/a.csv,")).toEqual([{ ref: "/home/a/AVS/units/sales/a.csv", name: "a.csv" }, ","]);
    // a path from the home folder is not one the server can resolve; only its short part becomes a link
    expect(withFiles("~/AVS/ceo/x.md")).toEqual(["~/AVS/", { ref: "ceo/x.md", name: "x.md" }]);
    expect(withFiles("units/sales/image.png and null")).toEqual(["units/sales/image.png and null"]);
    expect(withFiles(null)).toEqual([]);
  });

  it("Markdown is shown without marks", () => {
    expect(readable("# Title\n- **one** point\n  * two\ntext")).toEqual([
      { heading: true, text: "Title" }, { heading: false, text: "• one point" }, { heading: false, text: "  • two" },
      { heading: false, text: "text" }]);
    expect(firstLine("# Head\n\nFirst line\nSecond")).toBe("First line");
    expect(firstLine(null)).toBe("missing");
  });

  it("numbers, dates and the build plan line", () => {
    expect(money({ EUR: 12.5, USD: 3 })).toBe("12.50 EUR · 3.00 USD");
    expect(money({})).toBe("0");
    expect(dayMonth("2031-03-07T10:00")).toMatch(/^07\.03\.$/); // day and month with dots
    expect([barHeight(0, 5), barHeight(1, 100), barHeight(5, 5)]).toEqual([4, 8, 100]);
    const b = { project: "club", exists: true, done: 3, stories: 8, milestones: 2, reviewed: 1, finished: false, to_review: ["Payments"], file: null };
    expect(buildLine(b)).toBe("club: 3 of 8 stories, 1 of 2 milestones reviewed · Payments in review");
    expect(buildLine({ ...b, exists: false })).toBe("club: writing the build plan");
    expect(buildLine({ ...b, finished: true })).toBe("club: done, everything reviewed");
    expect([...b64u8("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });
});

describe("HQ in the installation's language", () => {
  it("translates by the English text, fills in values and keeps English for what has no translation", () => {
    setTexts({ locale: "de-DE", texts: { "{n} visits in 7 days": "{n} Besuche in 7 Tagen", "{project}: writing the build plan": "{project}: Bauplan wird geschrieben" } });
    expect(t("{n} visits in 7 days", { n: 3 })).toBe("3 Besuche in 7 Tagen");
    expect(t("Read more")).toBe("Read more");
    expect(buildLine({ project: "club", exists: false, done: 0, stories: 0, milestones: 0, reviewed: 0, finished: false, to_review: [], file: null }))
      .toBe("club: Bauplan wird geschrieben");
    expect(dayName("2031-03-03")).toBe("Mo");
    setTexts(null);
    expect(t("{n} visits in 7 days", { n: 3 })).toBe("3 visits in 7 days");
    expect(dayName("2031-03-04")).toBe("Tu");
  });

  it("a finished sentence from the server takes the most specific translation", () => {
    setTexts({ locale: "de-DE", texts: { "{done} of {n}": "{done} von {n}", "New weekly goal of {who}:": "Neues Wochenziel von {who}:",
      "- Product: {goal} (counted: {number})": "- Produkt: {goal} (gezählt: {number})" } });
    expect(tLines("New weekly goal of Sam:\n- Product: Three drafts (counted: 1 of 3)\n- Other"))
      .toBe("Neues Wochenziel von Sam:\n- Produkt: Three drafts (gezählt: 1 of 3)\n- Other");
    setTexts(null);
  });

  it("translates a finished sentence from the server through a text with placeholders", () => {
    setTexts({ texts: { "From {who}": "Von {who}", "reads a message from {who} shortly": "liest gleich eine Nachricht von {who}" } });
    expect(t("From Ben")).toBe("Von Ben");
    expect(t("reads a message from Ben shortly")).toBe("liest gleich eine Nachricht von Ben");
    expect(t("From")).toBe("From");
    setTexts(null);
  });

  it("a key open at both ends around a short word does not translate single words of a sentence", () => {
    setTexts({ texts: { "{a} and {b}": "{a} und {b}", "{n} of {m}": "{n} von {m}" } });
    expect(t("Works only on orders and messages.")).toBe("Works only on orders and messages.");
    expect(t("One of two")).toBe("One of two");
    expect(t("{a} and {b}", { a: "Mail", b: "Post" })).toBe("Mail und Post");
  });
});
