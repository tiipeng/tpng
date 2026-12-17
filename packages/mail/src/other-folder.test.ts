import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "@avs/core";
import { afterEach, expect, it } from "vitest";
import * as outreach from "./outreach.js";
import { mailFiles } from "./settings.js";

// The provider answers late, and meanwhile a copy has taken the place of the company's folder.

const saved = { files: { ...mailFiles }, sending: { ...outreach.sending }, state: paths.state };
afterEach(() => {
  Object.assign(mailFiles, saved.files);
  Object.assign(outreach.sending, saved.sending);
  paths.state = saved.state;
});

it.each([["exchanged", true], ["the same", false]])("a mail that went out is noted only in the log of the company that sent it, with the folder %s", async (_, exchanged) => {
  const tmp = mkdtempSync(join(tmpdir(), "avs-mail-"));
  paths.state = join(tmp, "state");
  Object.assign(mailFiles, { sender: join(paths.state, "sender.json"), sent: join(paths.state, "sent.jsonl"), mailbox: join(paths.state, "mailbox"), files: join(paths.state, "files") });
  mkdirSync(mailFiles.mailbox, { recursive: true });
  writeFileSync(mailFiles.sender, JSON.stringify({ from: "robin@studio.example", reply_to: "robin@studio.example", signature: "", allowed_domains: ["studio.example"], receiving_checked: true }));
  writeFileSync(join(mailFiles.mailbox, "x1_m1.json"), JSON.stringify({ id: "m1", from: "kim@customer.example", message_id: "<m1@customer>", text: "Hi" }));
  outreach.sending.sendRaw = async () => {
    if (exchanged) {
      renameSync(paths.state, join(tmp, "first"));
      cpSync(join(tmp, "first"), paths.state, { recursive: true });
    }
    return "invented-1";
  };
  const [went, said] = await outreach.ceoMail({ to: "kim@customer.example", subject: "Re: Hi", text: "Hello" });
  expect([went, said.includes("not noted in the sent log"), existsSync(mailFiles.sent)]).toEqual([true, exchanged, !exchanged]);
});
