import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentConfig } from "@avs/runtimes";
import { social } from "../../integrations.js";
import { openAgentTools, shellToolsText, shellToolsWorld } from "./shell-tools.js";

describe("the shell's tools for an agent", () => {
  afterEach(() => vi.restoreAllMocks());

  it("offers the Bluesky search only with a connected account and only to Codex", async () => {
    vi.spyOn(social, "blueskyAccount").mockReturnValue(null);
    const a = { runtime: "codex", shellToolsUrl: "http://127.0.0.1:1" } as AgentConfig;
    const env: Record<string, string> = {};
    expect(await openAgentTools(a, env)).toBeUndefined();
    expect([a.shellToolsUrl, env, shellToolsText()]).toEqual([undefined, {}, null]);

    vi.spyOn(social, "blueskyAccount").mockReturnValue("@soapworks.bsky.social");
    expect(await openAgentTools({ runtime: "claude" } as AgentConfig, env)).toBeUndefined();
    {
      await using block = await openAgentTools(a, env);
      expect(block).toBeDefined();
      expect(a.shellToolsUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(env.AVS_SHELL_TOOLS_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(shellToolsText()).toContain("bluesky_search");
  });

  it("answers a search in lines an agent reads, and says when nothing was found", async () => {
    vi.spyOn(social, "blueskyAccount").mockReturnValue("@soapworks.bsky.social");
    const search = vi.spyOn(social, "blueskySearch").mockResolvedValueOnce([{ author: "@ann.example", name: "Ann", text: "Who makes soap?",
      time: "2031-01-02T10:00:00Z", link: "https://bsky.app/profile/x/post/k1", replies: 2, likes: 3, reposts: 1 }]).mockResolvedValueOnce([]);
    const [tool] = shellToolsWorld.tools();
    expect(await tool.run({ query: "soap", sort: "top", lang: "german", since: "nonsense" })).toBe(
      "@ann.example (Ann) · 2031-01-02T10:00:00Z · https://bsky.app/profile/x/post/k1\nWho makes soap?\n2 replies, 3 likes, 1 shares");
    expect(search).toHaveBeenCalledWith("soap", { limit: undefined, sort: "top", since: undefined, lang: undefined });
    expect(await tool.run({ query: "candles" })).toBe("No posts on Bluesky for: candles");
    await expect(tool.run({ query: " " })).rejects.toThrow("query is empty");
  });
});
