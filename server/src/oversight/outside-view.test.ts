import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RUNTIMES } from "@avs/runtimes";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { outsideModel } from "./outside-view.js";

describe("the outside view and the board without Claude", () => {
  let t: TestCompany;
  const saved = { ...outsideModel };
  const ready = RUNTIMES.codex.ready;
  beforeEach(() => {
    t = setUpCompany();
    outsideModel.claude = async () => ({ why: "is not installed" });
    // signed in, whatever the machine running the tests has
    RUNTIMES.codex.ready = () => [true, "signed in"];
  });
  afterEach(() => {
    RUNTIMES.codex.ready = ready;
    Object.assign(outsideModel, saved);
    t.restore();
  });

  it("the team's AI answers instead, the given folders only to read", async () => {
    t.plan({ answer: { text: "Seen: a page about invoices." } });
    const text = await outsideModel.question("Look at https://example.com", { who: "Board", folders: [t.tmp + "/repo"] });
    expect(text).toBe("Seen: a page about invoices.");
    const call = t.calls().at(-1) ?? [];
    const permissions = call.find((a) => a.startsWith("permissions.ceo.filesystem=")) ?? "";
    expect(permissions).toContain(`${JSON.stringify(t.tmp + "/repo")}="read"`);
    expect(call.join(" ")).toContain("change no files");
    expect(t.logs.join("\n")).toContain("Board answered by the team's AI (Claude: is not installed)");
  });

  it("when neither can answer, it says why once", async () => {
    t.plan({ exit: 1 });
    expect(await outsideModel.question("Look", { who: "Board" })).toBeNull();
    expect(t.logs.filter((l) => l.includes("Board not possible")).join("\n")).toMatch(/Claude is not installed; the team's AI/);
  });
});
