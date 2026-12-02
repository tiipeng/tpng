import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentials } from "@avs/core";
import { codex, codexAccount, codexChromeWorld, forgetCodexChrome, type AgentConfig } from "./index.js";

// Every model call sends the whole context again, so Codex sums it up at the company's limit and takes in only a part
// of a long tool output.
describe("small calls in Codex", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sums the conversation up at the company's limit, never below the floor, and trims long tool output", () => {
    const memory = mkdtempSync(join(tmpdir(), "avs-limits-"));
    vi.spyOn(credentials, "get").mockReturnValue(null);
    vi.spyOn(codexAccount, "installedPlugins").mockReturnValue([]);
    vi.spyOn(codexAccount, "mcpServers").mockReturnValue([]);
    vi.spyOn(codexChromeWorld, "server").mockReturnValue(null);
    forgetCodexChrome();
    const agent = { connections: {}, runtimes: { codex: { home: memory } }, memory, work_folder: memory, more_folders: [] } as unknown as AgentConfig;
    const args = (a: AgentConfig) => codex.command(a, null, memory, "test", "schema", [memory]).join(" ");
    try {
      expect(args({ ...agent, compact_tokens: 80_000 })).toContain("model_auto_compact_token_limit=80000");
      expect(args({ ...agent, compact_tokens: 5_000 })).toContain("model_auto_compact_token_limit=40000");
      expect(args({ ...agent, compact_tokens: 0 })).not.toContain("model_auto_compact_token_limit");
      expect(args(agent)).toContain("tool_output_token_limit=6000");
    } finally {
      rmSync(memory, { recursive: true, force: true });
    }
  });
});
