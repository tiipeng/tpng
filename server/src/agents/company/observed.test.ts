import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance, localDate, now } from "@avs/core";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { observedCompany, observedDay, observedFolder, observedLines, refreshObserved } from "./observed.js";

// A company that reports on another one gets a cleaned daily account of it.

let t: TestCompany;
let other: string;
const day = () => localDate(now());

beforeEach(() => {
  t = setUpCompany();
  other = join(t.tmp, "other", "company");
  for (const d of ["config", "state", "history"]) mkdirSync(join(other, d), { recursive: true });
  mkdirSync(join(t.tmp, "other", "founder"));
  writeFileSync(join(other, "config", "ceo.json"), JSON.stringify({ studio: "Other Studio", founder: "Robin" }));
  writeFileSync(join(other, "config", "instance.json"), JSON.stringify({ domain: "other.example", postiz_accounts: { threads: "otherstudio" },
    github_account: "robin-code" }));
  writeFileSync(join(t.tmp, "other", "founder", "sender.json"), JSON.stringify({ from: "Robin Example | Other Studio <robin@other.example>",
    gmail: { address: "robin@robinmail.example" } }));
  writeFileSync(join(other, "state", "sales_pipeline.json"), JSON.stringify({ a: { name: "Quiet Pottery", status: "contacted" } }));
  writeFileSync(join(other, "state", "mails_sent.jsonl"), JSON.stringify({ time: `${day()}T09:00:00+07:00`, to: "Jane Doe <jane@pottery.example>" }) + "\n");
  writeFileSync(join(other, "state", "updates.jsonl"), [
    { time: `${day()}T10:15:00+07:00`, kind: "info", text: "CEO: Robin, Quiet Pottery wrote from jane@pottery.example, see "
      + "https://www.instagram.com/direct/t/1 and https://shop.other.example/page. @otherstudio thanked @janedoe; call +1 555 123 4567, "
      + `key ${"AKIA" + "ABCDEFGHIJKLMNOP"}. Jane Doe and Robin Example agreed.` },
    { time: `${day()}T11:00:00+07:00`, kind: "you", text: "Robins Plan: sign in as robinx99, upload /Users/robin/AVS/units/a.png, "
      + "push to robin-code/tool and check the domain robinmail.example." },
    { time: `${day()}T20:00:00+07:00`, kind: "info", text: "Company today\n\nReaching the outside today:\n• 10:20 Mara (Marketing): Reported: "
      + "Direct message sent to Nice Shop about the free sample. (…\n• 12:00 Mara (Marketing): Website is live." },
    { time: "2020-01-01T10:00:00+07:00", kind: "info", text: "another day" },
  ].map((u) => JSON.stringify(u)).join("\n") + "\n");
  mkdirSync(join(other, "state", "units"));
  writeFileSync(join(other, "state", "units", "outside.jsonl"), JSON.stringify({ time: `${day()}T10:20:00+07:00`, who: "Mara (Marketing)",
    text: "Reported: Direct message sent to Nice Shop about the free sample.", whom: "person" }) + "\n");
  const [y, m, d] = day().split("-");
  writeFileSync(join(other, "history", "DECISIONS.md"), `# Decisions\n\n## D9\n${d}.${m}.${y} · A test decision\n\nThe founder said „secret words“.\n`);
  instance.values = { ...instance.values, observes: { home: other } };
});
afterEach(() => t.restore());

describe("the observed company", () => {
  it("removes addresses, foreign links, handles, phone numbers, keys, the founder's name and contacts", () => {
    const text = observedDay(observedCompany()!, day(), () => ["A shell change"]);
    expect(text).toContain("# Other Studio · " + day());
    expect(text).toContain("- mails sent: 1\n- people reached (mails and messages): 1");
    expect(text).toContain("• 10:20 Mara (Marketing): reached a person (who and what removed) | • 12:00 Mara (Marketing): Website is live.");
    expect(text).toContain("CEO: the founder, [a contact] wrote from [address], see [link] and https://shop.other.example/page.");
    expect(text).toContain("@otherstudio thanked [handle]; call [phone], key [key removed]. [a contact] and the founder agreed.");
    expect(text).toContain("[you] the founder Plan: sign in as the founder, upload [path], push to [the founder's account]/tool and check the "
      + "domain [the founder's account]");
    expect(text).toContain("## The founder's decisions (titles)\n- D9 · A test decision");
    expect(text).toContain("## Changes to the shell (the code this company and you run on)\n- A shell change");
    for (const leaked of ["Robin", "Jane", "Quiet Pottery", "instagram", "pottery.example", "555", "AKIA", "secret words", "another day", "robin", "Nice Shop"]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("writes the days into the data folder and tells the blocks where they are", () => {
    refreshObserved(() => []);
    const file = join(observedFolder(), `${day()}.md`);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("[a contact] wrote");
    const lines = observedLines().join("\n");
    expect(lines).toContain("## The company you report on: Other Studio");
    expect(lines).toContain(`newest ${day()}`);
    expect(lines).toContain("nothing you do reaches that company");
  });

  it("is silent without an observed company", () => {
    instance.values = { ...instance.values, observes: undefined };
    refreshObserved(() => []);
    expect(observedLines()).toEqual([]);
    expect(existsSync(observedFolder())).toBe(false);
  });
});
