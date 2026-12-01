import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, paths, strftime } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { forgetUsage, usageBlocks, usageView } from "./usage.js";

// Token use in the Zentrale: Codex counts per thread cumulatively, so a block's own use is the difference.

let t: TestCompany;
const savedRoot = companyProjects.root;
const day = (n: number) => strftime(addDays(new Date(), -n), "%Y%m%d");

function block(who: string, id: string, thread: string, usage: Record<string, number> | null, project?: string) {
  const dir = join(paths.logs, who, id);
  mkdirSync(dir, { recursive: true });
  if (project) mkdirSync(join(t.tmp, "projects", project), { recursive: true });
  const work = project ? `{"type":"item.completed","item":{"type":"command_execution","command":"cd ${join(t.tmp, "projects", project)} && ls"}}\n`
    + `{"type":"item.completed","item":{"type":"agent_message","text":"Done in ${join(t.tmp, "projects", project)}. And ${join(t.tmp, "projects", project)}."}}\n` : "";
  writeFileSync(join(dir, "events.jsonl"), `{"type":"thread.started","thread_id":"${thread}"}\n${work}`
    + (usage ? `{"type":"turn.completed","usage":${JSON.stringify(usage)}}\n` : ""));
  writeFileSync(join(dir, "prompt.md"), "Trigger: a new order\n");
  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ block: id, reply: Boolean(usage), usage: usage ?? { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } }));
}

beforeEach(() => {
  t = setUpCompany(true);
  companyProjects.root = () => join(t.tmp, "projects");
  forgetUsage();
});
afterEach(() => {
  companyProjects.root = savedRoot;
  t.restore();
});

describe("token use in the Zentrale", () => {
  it("takes a block's own use as the difference to its thread's last reading, also across a block without one", () => {
    block("ceo", `${day(10)}-090000`, "a", { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 10 });
    block("ceo", `${day(1)}-090000`, "a", { input_tokens: 3000, cached_input_tokens: 2600, output_tokens: 30 });
    block("ceo", `${day(1)}-100000`, "a", null); // ended without a reading
    block("ceo", `${day(0)}-090000`, "a", { input_tokens: 3500, cached_input_tokens: 3000, output_tokens: 35 });
    block("ceo", `${day(0)}-100000`, "b", { input_tokens: 400, cached_input_tokens: 100, output_tokens: 4 });
    const own = usageBlocks(day(6)).map((b) => [b.id.slice(0, 8), b.input, b.cached, b.output]);
    expect(own).toEqual([[day(1), 2000, 1800, 20], [day(0), 500, 400, 5], [day(0), 400, 100, 4]]);
  });

  it("names who used how much, for which project, per day, and the largest block", () => {
    block("product", `${day(0)}-080000`, "p", { input_tokens: 9000, cached_input_tokens: 8000, output_tokens: 100 }, "gift-band");
    block("marketing", `${day(0)}-090000`, "m", { input_tokens: 900, cached_input_tokens: 800, output_tokens: 100 });
    writeFileSync(companyProjects.registry(), JSON.stringify({ "Gift band": join(t.tmp, "projects", "gift-band") }));
    const u = usageView(7) as { tokens: number; fresh: number; people: { id: string; share: number }[];
      projects: { name: string | null; by: { tokens: number }[] }[]; per_day: { tokens: number }[]; biggest: { id: string; trigger: string; steps: number }[] };
    expect(u.tokens).toBe(10100);
    expect(u.fresh).toBe(10100 - 8800);
    expect(u.people.map((p) => [p.id, p.share])).toEqual([["product", 90.1], ["marketing", 9.9]]);
    expect(u.projects.map((p) => p.name)).toEqual(["Gift band", null]);
    expect(u.per_day).toHaveLength(7);
    expect(u.per_day.at(-1)!.tokens).toBe(10100);
    expect(u.biggest[0]).toMatchObject({ id: `${day(0)}-080000`, trigger: "a new order", steps: 2 });
    expect((usageView(30) as { per_day: unknown[] }).per_day).toHaveLength(30);
  });
});
