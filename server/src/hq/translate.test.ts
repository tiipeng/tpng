import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { founderWords, inform, notify } from "../agents/ceo/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { wire } from "../wiring.js";
import { de } from "./locales/de.js";
import { translator } from "./translate.js";
import { deliver } from "../agents/units/messages.js";
import { tasks, updatesView } from "./views.js";

let t: TestCompany;
const say = founderWords.say;
beforeEach(() => {
  t = setUpCompany();
});
afterEach(() => {
  founderWords.say = say;
  t.restore();
});

describe("the shell's notices in the founder's language", () => {
  it("translates line by line, the most specific key first, and keeps what has no translation", () => {
    const german = translator(de);
    expect(german("Shop: milestone done: 2. First round in HQ (evidence: three drafts).\n\nGoal: Three posts a week\n[x] 1. Drafts – done when: three texts (Sam) (evidence: commit a1)\n[ ] 2. Post – done when: online (Sam)"))
      .toBe("Shop: Meilenstein erreicht: 2. First round in HQ (Beleg: three drafts).\n\nZiel: Three posts a week\n[x] 1. Drafts – fertig, wenn: three texts (Sam) (Beleg: commit a1)\n[ ] 2. Post – fertig, wenn: online (Sam)");
    expect(german("Something new")).toBe("Something new");
    expect(german("Works only on orders and messages.")).toBe("Works only on orders and messages.");
    expect(german("Sam brought in Ava (Sales). Why: Replies pile up")).toBe("Sam hat Ava (Sales) dazugeholt. Grund: Replies pile up");
  });

  it("a German founder reads notices in German and with the employee's name, in HQ and on Telegram", () => {
    wire();
    t.config({ language: "Deutsch", person: "Sam" });
    inform("New weekly goal of the CEO:\n- Product: Three drafts (counted: 3)");
    notify("Sam (Marketing) has a task for you: Connect Instagram. It is needed for posting.\nIn HQ under \"For you\"; no deadline.");
    expect(updatesView(2).map((u) => u.text)).toEqual([
      "Sam (Marketing) hat eine Aufgabe für dich: Connect Instagram. It is needed for posting.\nIm HQ unter „Für dich“; ohne Frist.",
      "Neues Wochenziel von Sam:\n- Produkt: Three drafts (gezählt: 3)"]);
    expect(t.sent.at(-1)).toMatch(/^Für dich: Sam \(Marketing\) hat eine Aufgabe für dich/);
  });

  it("the board's headings are said in German, its text stays as written", () => {
    const german = translator(de);
    expect(german("Board:\n\nSituation:\nDer Plan steht.\n\nProposals:\n1. What: Den Versuch beenden. Why: Chance ist Ruhe."))
      .toBe("Beirat:\n\nLage:\nDer Plan steht.\n\nVorschläge:\n1. Was: Den Versuch beenden. Warum: Chance ist Ruhe.");
  });

  it("what waits for an agent is shown in the founder's language, translated before it is shortened", () => {
    wire();
    t.config({ language: "Deutsch" });
    deliver("shell", "ceo", "For your information: The company keeps conversations as long as the shell's default. (founder in HQ)");
    const ceo = tasks().find((k) => k.id === "ceo") as { next: { points: string[]; items: { text: string }[] } };
    expect(ceo.next.points.at(-1)).toBe("Message from Hülle: Zur Info: Die Firma hält Gespräche so lang wie voreingestellt. (von dir im HQ)");
    expect(translator(de)(ceo.next.points.at(-1) ?? "")).toBe("Nachricht von Hülle: Zur Info: Die Firma hält Gespräche so lang wie voreingestellt. (von dir im HQ)");
  });

  it("what the CEO asks for is said in German, its own words stay", () => {
    const german = translator(de);
    expect(german("I need from you: A shop account\nWhat for: first sale\nCost: 0 €\nYour steps: sign up"))
      .toBe("Ich brauche von dir: A shop account\nWofür: first sale\nKosten: 0 €\nDeine Schritte: sign up");
    expect(german('To development: A new path. What for: tests. It is in HQ under "For you", to pass on to whoever looks after tpng.'))
      .toBe("An die Entwicklung: A new path. Wofür: tests. Es steht im HQ unter „Für dich“, zum Weitergeben an die Person, die sich um tpng kümmert.");
  });

  it("a backup problem is said in German, its list stays as it is", () => {
    const german = translator(de);
    expect(german("The nightly backup did not get everything done:\n\n- Project data: disk full\n- State: copy failed"))
      .toBe("Die nächtliche Sicherung hat nicht alles geschafft:\n\n- Project data: disk full\n- State: copy failed");
  });

  it("why something waits and what an agent tried are said in German too; names and quotes stay", () => {
    const german = translator(de);
    expect(german("Sam wants to do something you approve first (f2): mail to eve@shop.example: Order (held: it names internal files or paths)"))
      .toBe("Sam möchte etwas tun, das du zuerst freigibst (f2): Mail an eve@shop.example: Order (zurückgehalten: nennt interne Dateien oder Pfade)");
    expect(german("Held: the check before sending doubts it: internal document")).toBe("Zurückgehalten: die Prüfung vor dem Senden hat Zweifel: internal document");
    expect(german("I stopped Sam: it tried to send a file or a command's output out with a shell command (to drop.example.org); data leaves only "
      + "through the company's connections. The call may already have run. It only continues when you write to it."))
      .toBe("Ich habe Sam gestoppt, Grund: Versuch, eine Datei oder die Ausgabe eines Befehls per Shell-Befehl nach draußen zu schicken "
        + "(an drop.example.org); Daten gehen nur über die Verbindungen der Firma raus. Der Aufruf kann schon gelaufen sein. Es geht erst weiter, wenn du schreibst.");
    expect(german('Sam proposes a new project: "Menu translator". Restaurants want it. Run or discard it in HQ.'))
      .toBe("Sam schlägt ein neues Projekt vor: „Menu translator“. Restaurants want it. Umsetzen oder verwerfen im HQ.");
    expect(german('The CEO proposes a new project: "Menu translator". Restaurants want it. Run or discard it in HQ.'))
      .toBe("Der CEO schlägt ein neues Projekt vor: „Menu translator“. Restaurants want it. Umsetzen oder verwerfen im HQ.");
    // a quoted subject is not translated even when it is a word HQ knows
    expect(german("Sam wants to do something you approve first (f3): mail to a@shop.example: Why")).toContain(": Why");
  });

  it("an English founder's notices stay as the shell wrote them", () => {
    wire();
    inform("New weekly goal of the CEO:\n- Product: Three drafts (counted: 3)");
    expect(updatesView(1)[0].text).toBe("New weekly goal of the CEO:\n- Product: Three drafts (counted: 3)");
  });
});
