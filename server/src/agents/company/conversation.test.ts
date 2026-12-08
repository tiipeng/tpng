import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { codexParse } from "@avs/runtimes";
import { runCeoBlock } from "../ceo/block.js";
import { save as saveCeo, state as ceoState } from "../ceo/settings.js";
import { answer, setUpCompany, unitAnswer, type TestCompany } from "../../testing/company.js";
import { assign } from "../units/orders.js";
import { runBlock } from "../units/block.js";
import { saveUnit, unitState } from "../units/settings.js";
import { afterBlock, CACHE_MINUTES, coldConversation, conversationLimit, DEFAULT_CONVERSATION_TOKENS, lastBlockNote, ownInput } from "./conversation.js";

// A conversation that has grown large ends with one more block, in which the agent writes down what it needs; the
// block after it starts fresh. The limit is per company and per role.

describe("the size of a conversation", () => {
  it("counts a Codex block's model calls and own input", () => {
    const events = [
      { type: "thread.started", thread_id: "t" },
      { type: "item.completed", item: { type: "reasoning" } },
      { type: "item.completed", item: { type: "command_execution" } },
      { type: "item.completed", item: { type: "web_search" } },
      { type: "item.completed", item: { type: "agent_message" } },
      { type: "turn.completed", usage: { input_tokens: 900, cached_input_tokens: 800, output_tokens: 30 } },
    ];
    const usage = codexParse(events, "/nonexistent")[2];
    expect(usage).toMatchObject({ input_tokens: 900, turns: 3, cumulative: true });
    expect(ownInput(usage, 600)).toBe(300); // Codex counts the whole conversation
    expect(ownInput(usage, 1200)).toBe(900); // a smaller total is a new conversation
    expect(ownInput({ input_tokens: 500 }, 400)).toBe(500); // the others count the block itself
  });

  it("takes the role's limit, else the company's, else the default; 0 switches it off", () => {
    expect(conversationLimit({})).toBe(DEFAULT_CONVERSATION_TOKENS);
    expect(conversationLimit({ conversation_tokens: 50_000 })).toBe(50_000);
    expect(conversationLimit({ conversation_tokens: 50_000 }, { conversation_tokens: 0 })).toBe(0);
    expect(conversationLimit({ conversation_tokens: null }, { conversation_tokens: null })).toBe(DEFAULT_CONVERSATION_TOKENS);
    const st: Parameters<typeof afterBlock>[0] = { thread: "t" };
    afterBlock(st, 0, 10_000_000, 1);
    expect(st.conversation_full).toBeUndefined();
    afterBlock(st, 100, 1_000, 10); // 100 per call is not more than the limit
    expect(st.conversation_full).toBeUndefined();
    afterBlock(st, 100, 1_010, 10);
    expect(st).toEqual({ conversation_full: 101 }); // ended right away
    expect(lastBlockNote({ conversation_full: 101 }, null)).toContain("previous conversation grew to about 0k tokens per step");
    expect(lastBlockNote({}, null)).toBeNull();
  });
});

describe("a conversation that grew too large", () => {
  let t: TestCompany;
  beforeEach(() => {
    t = setUpCompany(true);
  });
  afterEach(() => t.restore());
  const lastPrompt = () => t.calls().at(-1)!.at(-1)!;
  const resumed = () => t.calls().at(-1)!.includes("resume");

  it("ends a role's conversation right after the block that grew too large; the next block starts fresh and is told why", async () => {
    expect(assign("marketing", "Post about the launch.")).toContain("Your order is with");
    t.plan({ answer: unitAnswer(), usage: { input_tokens: 300_000, output_tokens: 10 } });
    await runBlock("marketing", "order", "New order");
    expect(unitState("marketing").conversation_full).toBe(300_000);
    expect(unitState("marketing").thread).toBeUndefined();

    t.plan({ answer: unitAnswer() });
    await runBlock("marketing", "continue", "Continue");
    expect(resumed()).toBe(false);
    expect(lastPrompt()).toContain("This conversation starts fresh");
    expect(lastPrompt()).toContain("previous conversation grew to about 300k tokens per step");
    expect(lastPrompt()).toContain("keep in your files what you need to carry on");
    // Codex sums the conversation up at the company's limit, so no call grows beyond it
    expect(t.calls().at(-1)!.join(" ")).toContain(`model_auto_compact_token_limit=${DEFAULT_CONVERSATION_TOKENS}`);
  });

  it("keeps a conversation within the limit, and a role may set its own", async () => {
    t.units.marketing.conversation_tokens = 0;
    t.config({ units: t.units, conversation_tokens: 50_000 });
    expect(assign("marketing", "Post about the launch.")).toContain("Your order is with");
    t.plan({ answer: unitAnswer(), usage: { input_tokens: 300_000, output_tokens: 10 } });
    await runBlock("marketing", "order", "New order");
    expect(unitState("marketing").conversation_full).toBeUndefined();
    expect(assign("sales", "Answer the leads.")).toContain("Your order is with");
    t.plan({ answer: unitAnswer(), usage: { input_tokens: 40_000, output_tokens: 10 } });
    await runBlock("sales", "order", "New order");
    expect(unitState("sales").conversation_full).toBeUndefined();
  });

  it("does the same for the CEO", async () => {
    t.plan({ answer: answer(), usage: { input_tokens: 200_000, output_tokens: 10 } });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(ceoState().conversation_full).toBe(200_000);
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(resumed()).toBe(false);
    expect(lastPrompt()).toContain("previous conversation grew to about 200k tokens per step");
  });
});

describe("a conversation after a long pause", () => {
  let t: TestCompany;
  beforeEach(() => {
    t = setUpCompany(true);
  });
  afterEach(() => t.restore());
  const resumed = () => t.calls().at(-1)!.includes("resume");
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  it("ends once the cache has run out, unless the limit is switched off", () => {
    const now = new Date();
    const st = { thread: "t1", tokens_total: 5, last_end: ago(CACHE_MINUTES - 1) };
    expect(coldConversation(st, 80_000, now)).toBeNull();
    expect(st.thread).toBe("t1");
    expect(coldConversation({ ...st, last_end: ago(30) }, 0, now)).toBeNull();
    const cold = { ...st, last_end: ago(30), conversation_full: 9 };
    expect(coldConversation(cold, 80_000, now)).toContain("ended 30 minutes ago");
    expect(cold).toEqual({ last_end: cold.last_end });
    expect(coldConversation({ thread: "t1", last_end: ago(600) }, 80_000, now)).toContain("ended 10 hours ago");
    expect(coldConversation({ last_end: ago(600) }, 80_000, now)).toBeNull(); // nothing to end
  });

  it("a role and the CEO start fresh after it and are told why; right after a block they resume", async () => {
    t.plan({ answer: unitAnswer() });
    await runBlock("marketing", "continue", "Continue");
    t.plan({ answer: unitAnswer() });
    await runBlock("marketing", "continue", "Continue");
    expect(resumed()).toBe(true);
    saveUnit("marketing", { ...unitState("marketing"), last_end: ago(45) });
    t.plan({ answer: unitAnswer() });
    await runBlock("marketing", "wake_up", "Wake-up call.");
    expect(resumed()).toBe(false);
    expect(t.calls().at(-1)!.at(-1)).toContain("ended 45 minutes ago");

    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    saveCeo({ ...ceoState(), last_end: ago(45) });
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(resumed()).toBe(false);
  });
});
