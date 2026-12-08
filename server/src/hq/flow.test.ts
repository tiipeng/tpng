import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, isoLocal, paths, today } from "@avs/core";
import { home } from "../agents/units/settings.js";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { flowBlock, flowView } from "./flow.js";

/** A finished block of a unit on the day, with its prompt, its events and its outcome written at the end time. */
function block(who: string, day: string, start: string, end: string, trigger: string, events: Record<string, unknown>[], reply = true,
  usage: Record<string, number> = { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50, turns: 4 }): string {
  const id = `${day.replaceAll("-", "")}-${start.replace(":", "")}00`;
  const dir = join(paths.logs, who, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "prompt.md"), `# Role\n\nTrigger: ${trigger}\n`);
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ reply, usage }));
  const t = new Date(`${day}T${end}:00`);
  utimesSync(join(dir, "outcome.json"), t, t);
  return id;
}

const item = (it: Record<string, unknown>) => ({ type: "item.completed", item: it });

describe("Flow: how the company works on a day", () => {
  let t: TestCompany;
  let day: string;
  beforeEach(() => {
    t = setUpCompany(true);
    day = today();
  });
  afterEach(() => t.restore());

  it("shows each person's blocks and when they work next", () => {
    block("product", day, "08:10", "09:52", "New order from the CEO (ORDER.md).", []);
    mkdirSync(home(), { recursive: true });
    writeFileSync(join(home(), "sales.json"), JSON.stringify({ next_due: `${day}T23:30:00` }));
    const v = flowView(day) as { people: { id: string; blocks: { start: string; end: string; minutes: number; trigger: string; state: string }[];
      next: { at: string | null; why: string } }[]; counts: Record<string, number>; next: { name: string; at: string } | null };
    const ben = v.people.find((p) => p.id === "product")!;
    expect(ben.blocks).toEqual([expect.objectContaining({ start: "08:10", end: "09:52", minutes: 102, trigger: "New order from the CEO", state: "done" })]);
    expect(ben.next).toEqual({ at: null, why: "on a new order" });
    expect(v.people.find((p) => p.id === "sales")!.next).toMatchObject({ at: "23:30", why: "own rhythm" });
    expect(v.counts.blocks).toBe(1);
    expect(v.next).toMatchObject({ name: "Lena", at: "23:30" });
    // a wake-up on a later day is still the next block, not "nobody has a time"
    const later = isoLocal(addDays(new Date(), 1)).slice(0, 10) + "T08:09:00";
    writeFileSync(join(home(), "sales.json"), JSON.stringify({ next_due: later }));
    expect((flowView(day) as { next: { name: string; at: string } | null }).next)
      .toMatchObject({ name: "Lena", at: `${later.slice(8, 10)}.${later.slice(5, 7)}. 08:09` });
  });

  it("shows who handed what to whom, who waits for whom and what was made", () => {
    appendFileSync(join(paths.state, "channel.jsonl"), [
      { time: `${day}T07:41:00`, source: "ceo", to: "product", text: "New order: finish the reminders." },
      { time: `${day}T08:00:00`, source: "shell", to: "ceo", text: "For your information: something." },
      { time: `${day}T08:47:00`, source: "sales", to: "product", text: "Request r1 from Sales: a demo mail?" },
    ].map((m) => JSON.stringify(m)).join("\n") + "\n");
    writeFileSync(join(paths.state, "requests.json"), JSON.stringify({ r1: { from: "sales", to: "product", text: "a demo mail?", time: `${day}T08:47`, status: "open" } }));
    mkdirSync(home(), { recursive: true });
    appendFileSync(join(home(), "product_results.jsonl"), JSON.stringify({ time: `${day}T09:52:00`, what: "Reminders after 14 days", evidence: "tests pass" }) + "\n");
    const v = flowView(day) as { handoffs: { from: string; to: string; kind: string; state: string }[]; waits: { who: string; on: string; what: string }[];
      outputs: { who: string; kind: string; title: string }[] };
    expect(v.handoffs.map((h) => [h.from, h.to, h.kind, h.state])).toEqual([["sales", "product", "request", "open"], ["ceo", "product", "order", "done"]]);
    expect(v.waits).toEqual([expect.objectContaining({ who: "sales", on: "product", what: "a demo mail?" })]);
    expect(v.outputs).toEqual([expect.objectContaining({ who: "product", kind: "result", title: "Reminders after 14 days" })]);
  });

  it("opens a block: what happened in order, the files it changed and what it used", () => {
    const id = block("product", day, "08:10", "09:52", "Order from the CEO", [
      item({ type: "agent_message", text: "I read the plan and write the reminders." }),
      item({ type: "command_execution", exit_code: 0, status: "completed" }),
      item({ type: "command_execution", exit_code: 1, status: "failed" }),
      item({ type: "file_change", changes: [{ path: join(paths.root, "repo", "src", "reminders.ts"), kind: "add" }] }),
      item({ type: "web_search", query: "reminder laws" }),
    ]);
    const b = flowBlock("product", id) as { steps: { kind: string; text: string }[]; files: { path: string }[]; usage: { tokens: number; fresh: number } };
    expect(b.steps.map((s) => s.kind)).toEqual(["said", "failed", "files", "search"]);
    expect(b.steps[1].text).toBe("2 commands, 1 of them failed");
    expect(b.files).toEqual([{ path: "repo/src/reminders.ts", kind: "add" }]);
    expect(b.usage).toEqual({ tokens: 1050, fresh: 400, turns: 4 });
    expect(flowBlock("product", "../etc")).toBeNull();
    expect(flowBlock("nobody", id)).toBeNull();
  });

  it("shows a resumed block's own use, not its conversation's running total", () => {
    const thread = { type: "thread.started", thread_id: "t1" };
    block("product", day, "08:10", "08:20", "Order from the CEO", [thread], true, { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50, turns: 2 });
    const id = block("product", day, "09:00", "09:05", "You wanted to continue.", [thread], true,
      { input_tokens: 1500, cached_input_tokens: 1000, output_tokens: 80, turns: 3 });
    expect((flowBlock("product", id) as { usage: unknown }).usage).toEqual({ tokens: 530, fresh: 100, turns: 3 });
  });

  it("names a block's occasion in plain words", async () => {
    const { plainTrigger } = await import("./flow.js");
    expect(plainTrigger("New order from the CEO (ORDER.md).")).toBe("New order from the CEO");
    expect(plainTrigger("Wake-up call. No open order: work on your weekly goal on your own.")).toBe("Wake-up call: weekly goal");
    expect(plainTrigger("Request r3 from Sales (Lena): a demo mail?")).toBe("Request from Sales (Lena)");
    expect(plainTrigger("Routine t1 (weekly fri 16:00): compare the reach")).toBe("Routine t1 (weekly fri 16:00): compare the reach");
  });
});
