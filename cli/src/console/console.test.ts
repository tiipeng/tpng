import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paths } from "@avs/core";
import { save, state } from "@avs/server/agents/ceo/settings";
import { unitSettings } from "@avs/server/agents/units/settings";
import { setUpCompany, type TestCompany } from "@avs/server/testing/company";
import { hqSignInBase, openHq } from "./commands.js";
import { commands, findCommand, helpText, words, type Ctx } from "./registry.js";

// The founder's commands, as they run in the console and on their own.

let t: TestCompany;
let out: string[];
let edited: string | null;
const ctx = (interactive = false): Ctx => ({ print: (l) => out.push(l), interactive, edit: async () => edited });
const run = async (line: string, interactive = false) => {
  out = [];
  const [name, ...args] = words(line);
  return findCommand(name)!.run(args, ctx(interactive));
};
const text = () => out.join("\n");

beforeEach(() => {
  t = setUpCompany(true);
  out = [];
  edited = null;
});
afterEach(() => t.restore());

describe("the console's commands", () => {
  it("there are enough of them, in every group, each with help", () => {
    expect(commands().length).toBeGreaterThanOrEqual(45);
    for (const c of commands()) expect(c.help.length, c.name).toBeGreaterThan(5);
    expect(helpText("budget")).toContain("/budget <euro>");
    expect(helpText("nonsense-word")).toContain("No command mentions");
    expect(words('project new "Club app" a b')).toEqual(["project", "new", "Club app", "a", "b"]);
  });

  it("settings of the CEO and of a person by name", async () => {
    t.units.sales.reasoning = "high";
    t.config({ units: t.units });
    expect(await run("reasoning medium")).toBe(0);
    expect(t.readConfig().reasoning).toBe("medium");
    expect(await run("reasoning Lena low")).toBe(0);
    expect((t.readConfig().units as Record<string, Record<string, unknown>>).sales.reasoning).toBe("low");
    expect(await run("runtime Ben claude")).toBe(0);
    expect((t.readConfig().units as Record<string, Record<string, unknown>>).product.runtime).toBe("claude");
    expect(await run("unit off Greta")).toBe(0);
    expect((t.readConfig().units as Record<string, Record<string, unknown>>).review.active).toBe(false);
    expect(await run("night on")).toBe(0);
    expect(await run("night from 23")).toBe(0);
    expect(t.readConfig().night_rest_from).toBe(23);
    expect(await run("reasoning Nobody low")).toBe(2);
    await run("config");
    expect(text()).toContain("Lena (Sales) [sales]: codex");
  });

  it("texts open in the editor and are saved like in HQ", async () => {
    mkdirSync(unitSettings.roles, { recursive: true });
    const role = join(unitSettings.roles, "sales.md");
    writeFileSync(role, "# Sales\n\nFind customers for finished products.\n");
    edited = "# Sales\n\nFind customers for finished products, warm ones first.\n";
    expect(await run("role Lena", true)).toBe(0);
    expect(readFileSync(role, "utf8")).toContain("warm ones first");
    expect(text()).toContain("role of Lena saved");
    edited = null;
    await run("role Lena", true);
    expect(text()).toBe("Nothing changed.");
    await run("role Lena");
    expect(text()).toContain("warm ones first"); // on its own it only shows the role
  });

  it("a fresh conversation, but not while working", async () => {
    save({ ...state(), thread: "t1" });
    expect(await run("new")).toBe(0);
    expect(state().thread).toBeUndefined();
    save({ ...state(), block: { id: "x", pid: 1, start: "2031-01-01T10:00:00+07:00" } } as never);
    expect(await run("new")).toBe(1);
  });

  it("information: usage, insights, changes, shell, logs, version, channel, history", async () => {
    for (const line of ["usage", "insights 3", "finance", "replies", "posts", "changes", "shell", "version", "channel", "history", "board",
      "skills", "connections", "limits", "deadlines", "countries", "projects", "knowledge", "requests", "todo", "ideas", "team", "status"]) {
      expect(await run(line), line).toBe(0);
    }
    writeFileSync(join(paths.logs, "service.log"), "a\nb\nc\n");
    await run("logs service 2");
    expect(out).toEqual(["b", "c"]);
  });
});

describe("tpng hq on a server", () => {
  let t: TestCompany;
  beforeEach(() => {
    t = setUpCompany();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    t.restore();
  });

  it("the link points where HQ listens, so the founder's phone in the same network can open it", () => {
    expect(hqSignInBase("100.64.0.7")).toMatch(/^http:\/\/100\.64\.0\.7:\d+$/);
    expect(hqSignInBase("0.0.0.0")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/); // a container: its port mapping decides
    expect(hqSignInBase("")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(hqSignInBase("fd7a:115c::5")).toMatch(/^http:\/\/\[fd7a:115c::5\]:\d+$/);
    vi.stubEnv("AVS_HQ_KEY", "unit-key");
    vi.stubEnv("TPNG_HQ_HOST", "100.64.0.7");
    const out: string[] = [];
    expect(openHq({ print: (l) => out.push(l) }, false)).toBe(0);
    expect(out.join("\n")).toMatch(/http:\/\/100\.64\.0\.7:\d+\/signin\?t=unit-key/);
  });
});
