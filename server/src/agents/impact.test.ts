import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance, paths, strftime, today } from "@avs/core";
import { website } from "@avs/hosting";
import { mailFiles } from "@avs/mail";
import { effectLine, measure, serviceLog, totalText } from "./impact.js";
import { lastOutsideAction } from "./units/outside.js";

// Outside effect without real services.

const savedPaths = { ...paths };
const savedFiles = { ...mailFiles };
const savedWebsite = { ...website };
const savedValues = instance.values;
let tmp: string;
const TODAY = today();

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "avs-impact-"));
  Object.assign(paths, { logs: join(tmp, "logs"), state: join(tmp, "state") });
  mkdirSync(paths.logs);
  mkdirSync(join(paths.state, "units"), { recursive: true });
  mailFiles.mailbox = join(paths.state, "mailbox");
  mkdirSync(mailFiles.mailbox);
  mailFiles.sender = join(tmp, "sender.json");
  writeFileSync(mailFiles.sender, JSON.stringify({ from: "x", own_senders: ["founder@outlook.example"], copy_to: "founder@gmail.example" }));
  website.visitors = async () => [[TODAY, 300, 42]];
  instance.values = { ...savedValues, domain: "studio.example" };
});
afterEach(() => {
  Object.assign(paths, savedPaths);
  Object.assign(mailFiles, savedFiles);
  Object.assign(website, savedWebsite);
  instance.values = savedValues;
});

function outside(...texts: string[]): void {
  for (const text of texts) {
    appendFileSync(join(paths.state, "units", "outside.jsonl"), JSON.stringify({ time: TODAY + "T10:00:00+07:00", who: "CEO", text }) + "\n");
  }
}

describe("outside effect", () => {
  it("only what reaches third parties counts", async () => {
    // previews and mails to the founder once made up most of the "outside actions"
    outside("Preview of website state b16ce95: https://ceo-preview.studio-website.pages.dev",
      'Mail to founder@gmail.example sent (subject "synthetic test").',
      'sent a mail through your Outlook: to robin@team.studio.example (subject "x")',
      'Mail to editors@ai-review.example sent (subject "guest article").',
      "Post 19 (Threads) is online: https://www.threads.example/@x/post/1",
      "Website state 6f25650 is live at studio.example (deployment https://a.pages.dev).");
    const d = (await measure(1)).at(-1)!;
    expect([d.mail, d.post, d.live, d.not_counted]).toEqual([1, 1, 1, 3]);
  });

  it("working minutes come from the block log", async () => {
    const stamp = strftime(new Date(), "%Y%m%d");
    writeFileSync(serviceLog(), [
      `${TODAY}T10:00:00+07:00 Unit product, Block ${stamp}-100000 (New order from the CEO (ORDER.md).), new conversation`,
      `${TODAY}T10:05:00+07:00 CEO block ${stamp}-100500 (New message from the company.)`,
      `${TODAY}T10:06:00+07:00 CEO block ${stamp}-100500 finished`,
      `${TODAY}T10:12:00+07:00 Unit product, Block ${stamp}-100000 finished`,
      `${TODAY}T10:20:00+07:00 Unit finance, Block ${stamp}-102000 (Wake-up call.)`, // still running: does not count
    ].join("\n") + "\n");
    expect((await measure(1)).at(-1)!.minutes).toBe(13);
  });

  it("replies and visitors count as coming back", async () => {
    ["customer@company.de", "Founder <founder@gmail.example>", "x@studio.example"].forEach((from, i) =>
      writeFileSync(join(mailFiles.mailbox, `m${i}.json`), JSON.stringify({ from, created_at: TODAY + "T09:00" })));
    const d = (await measure(1)).at(-1)!;
    expect([d.mails_in, d.visitors]).toEqual([1, 42]);
    expect(effectLine(d)).toContain("1 mails from outside, 42 visitors");
  });

  it("measuring never stops on Cloudflare", async () => {
    website.visitors = async () => {
      throw new Error("no network");
    };
    expect((await measure(1)).at(-1)!.visitors).toBeNull();
  });

  it("the summary for the CEO names effort and effect", async () => {
    outside("Preview of website state b: x", 'Mail to customer@company.de sent (subject "y").');
    const text = await totalText(7);
    expect(text).toContain("1 mails to third parties");
    expect(text).toContain("(1) do not count");
  });

  it("the last outward action skips previews", () => {
    outside('Mail to customer@company.de sent (subject "y").', "Preview of website state b: x");
    expect(lastOutsideAction()).toContain("customer@company.de");
  });
});
