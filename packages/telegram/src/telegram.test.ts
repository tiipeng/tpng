import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle, registerCommands, telegram } from "./index.js";

describe("conversation with the CEO through the bot, without real Telegram", () => {
  let tmp: string;
  let active: boolean;
  const saved = { ...telegram };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "avs-telegram-"));
    active = true;
    Object.assign(telegram, { state: tmp, ceo: true, skills: join(tmp, "skills") });
    telegram.handlers = {
      statusLines: () => ["The CEO is waiting."],
      linkText: () => "link",
      companyText: () => "company",
      hasPost: () => false,
      postDecision: () => "",
      ceoActive: () => active,
    };
    for (const [name, head] of [["founder-board", "description: >-\n  Your board of directors. Puts a business idea\n  in front of a board.\n"],
      ["premium-design", "description: Premium pages.\n"]]) {
      mkdirSync(join(telegram.skills, name), { recursive: true });
      writeFileSync(join(telegram.skills, name, "SKILL.md"), `---\nname: ${name}\n${head}---\n\n# ${name}\n`);
    }
  });

  afterEach(() => {
    Object.assign(telegram, saved);
  });

  const inbox = () => {
    const path = join(tmp, "founder_inbox.jsonl");
    return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l).text) : [];
  };

  it("a message goes to the CEO without a bot reply", async () => {
    expect(await handle({ text: "Any news on Northwind?" })).toBeNull();
    expect(inbox()).toEqual(["Any news on Northwind?"]);
  });

  it("pause and resume are handled by the bot", async () => {
    expect(await handle({ text: "Stop" })).toContain("Paused");
    expect(existsSync(join(tmp, "PAUSE"))).toBe(true);
    expect(await handle({ text: "Any news on Northwind?" })).toContain("paused");
    expect(inbox()).toEqual(["Any news on Northwind?"]);
    expect(await handle({ text: "resume" })).toContain("Resumed");
    expect(existsSync(join(tmp, "PAUSE"))).toBe(false);
  });

  it("resume without a pause is a message for the CEO", async () => {
    expect(await handle({ text: "resume" })).toBeNull();
    expect(inbox()).toEqual(["resume"]);
  });

  it("an inactive CEO is said", async () => {
    active = false;
    expect(await handle({ text: "Hello CEO" })).toContain("not active");
    expect(inbox()).toEqual(["Hello CEO"]);
  });

  it("a skill command reaches the CEO as a skill mention", async () => {
    expect(await handle({ text: "/founder_board Assess the checker" })).toBeNull();
    await handle({ text: "/founder-board" });
    await handle({ text: "/premium_design page" });
    await handle({ text: "/founder_boardx please" });
    expect(inbox()).toEqual(["$founder-board Assess the checker", "$founder-board", "/premium_design page",
      "/founder_boardx please"]);
  });

  it("the menu lists the founder skills and keeps other commands", async () => {
    const calls: [string, Record<string, unknown> | undefined][] = [];
    telegram.api = async (method, params) => {
      calls.push([method, params]);
      return method === "getMyCommands" ? [{ command: "status", description: "Status" },
        { command: "founder_board", description: "old" }] : true;
    };
    expect(await registerCommands()).toEqual(["status", "firma", "zentrale", "founder_board"]);
    expect(calls[calls.length - 1]).toEqual(["setMyCommands", { commands: [
      { command: "status", description: "Status" },
      { command: "firma", description: "Who works on what, who talked to whom, quota" },
      { command: "zentrale", description: "Sign-in link for the Zentrale" },
      { command: "founder_board", description: "Your board of directors" }] }]);
  });
});
