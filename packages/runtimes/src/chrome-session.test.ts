import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { credentials } from "@avs/core";
import { codex, codexAccount, codexChromeWorld, forgetCodexChrome, type AgentConfig } from "./index.js";
import { chromeProgramArgs, chromeSessionArgs } from "./chrome-session.js";
import { rules } from "./oversight.js";

describe("the owner's running Chrome session", () => {
  it("gives only an opted-in browser holder scoped tools, also on resume", () => {
    const memory = mkdtempSync(join(tmpdir(), "avs-chrome-"));
    vi.spyOn(credentials, "get").mockReturnValue(null);
    vi.spyOn(codexAccount, "installedPlugins").mockReturnValue([]);
    vi.spyOn(codexAccount, "mcpServers").mockReturnValue([]);
    vi.spyOn(codexChromeWorld, "server").mockReturnValue(null);
    forgetCodexChrome();
    vi.spyOn(rules, "signedIn", "get").mockReturnValue(memory);
    const agent = { connections: { chrome_origins: ["http://127.0.0.1:9810"] }, runtimes: { codex: { home: memory } },
      memory, work_folder: memory, more_folders: [] } as unknown as AgentConfig;
    const command = (thread: string | null, dirs: string[]) => codex.command(agent, thread, memory, "test", "schema", dirs);
    try {
      expect(command(null, []).join(" ")).not.toContain("mcp_servers.chrome_session");
      expect(chromeSessionArgs(agent), "there is no unfiltered direct connection").toEqual([]);
      agent.chromeSessionUrl = "http://127.0.0.1:3210";
      for (const thread of [null, "current-thread"]) {
        const args = command(thread, [memory]).join(" ");
        expect(args).toContain("mcp_servers.chrome_session");
        const backend = chromeProgramArgs(agent).join(" ");
        expect(backend).toContain("--auto-connect");
        expect(backend).toContain("--allowed-url-pattern=http://127.0.0.1:9810/*");
        expect(backend).toContain("--no-javascript-evaluation");
        expect(backend).toContain("--workspace=" + memory);
        expect(args).toContain("upload_file");
      }
      agent.connections.chrome_origins = ["*"];
      const everywhere = command(null, [memory]).join(" ");
      expect(everywhere).toContain("mcp_servers.chrome_session");
      expect(chromeProgramArgs(agent).join(" "), "every site, also the files a site loads from elsewhere").not.toContain("--allowed-url-pattern");
      expect(chromeProgramArgs(agent)).toContain("--no-javascript-evaluation");
      agent.connections.chrome_origins = ["https://example.org", "*"];
      expect(command(null, [memory]).join(" "), "a wildcard among origins is no grant").not.toContain("mcp_servers.chrome_session");
      agent.connections.chrome_origins = ["https://*.example.org"];
      expect(command(null, [memory]).join(" ")).not.toContain("mcp_servers.chrome_session");
      delete agent.connections.chrome_origins;
      expect(command(null, [memory]).join(" ")).not.toContain("mcp_servers.chrome_session");
    } finally {
      vi.restoreAllMocks();
      rmSync(memory, { recursive: true, force: true });
    }
  });
});
