import { afterEach, describe, expect, it } from "vitest";
import { RUNTIMES } from "@avs/runtimes";
import { planTier, plannedModel } from "./model-plan.js";

describe("the model plan", () => {
  const models = RUNTIMES.codex.models;
  afterEach(() => {
    RUNTIMES.codex.models = models;
  });

  it("keeps the strong model where judgment decides and gives routine work a lighter one; a chosen model wins", () => {
    RUNTIMES.codex.models = () => ["gpt-9-sol", "gpt-9-terra", "gpt-9-luna", "gpt-8-luna"];
    expect([planTier(undefined, "marketing"), planTier("best", "marketing")]).toEqual([null, null]);
    expect([planTier("balanced", "ceo"), planTier("balanced", "product"), planTier("balanced", "marketing")]).toEqual([null, null, "light"]);
    expect([planTier("lean", "ceo"), planTier("lean", "review"), planTier("lean", "research")]).toEqual(["light", "light", "lean"]);
    const balanced = { model_plan: "balanced" as const };
    expect(plannedModel(balanced, "marketing", "codex", null)).toBe("gpt-9-terra");
    expect(plannedModel(balanced, "ceo", "codex", null)).toBeNull();
    expect(plannedModel({ model_plan: "lean" }, "finance", "codex", null)).toBe("gpt-9-luna");
    expect(plannedModel(balanced, "marketing", "codex", "gpt-9-sol")).toBe("gpt-9-sol");
    expect(plannedModel(balanced, "marketing", "claude", null)).toBe("sonnet");
    RUNTIMES.codex.models = () => ["gpt-9-sol"]; // a runtime without a lighter model keeps its default
    expect(plannedModel(balanced, "marketing", "codex", null)).toBeNull();
  });
});
