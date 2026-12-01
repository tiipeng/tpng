import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentials } from "@avs/core";
import { BROWSER_APPROVALS, codex, codexAccount, codexChromeUsage, codexChromeWorld, forgetCodexChrome, type AgentConfig } from "./index.js";
import { rules } from "./oversight.js";
import { compatibleChromeClient } from "./codex-chrome.js";

afterEach(() => {
  vi.restoreAllMocks();
  forgetCodexChrome();
});

function agent(root: string): AgentConfig {
  const home = join(root, "agent-codex");
  mkdirSync(home);
  vi.spyOn(credentials, "get").mockReturnValue(null);
  vi.spyOn(codexAccount, "installedPlugins").mockReturnValue([]);
  vi.spyOn(codexAccount, "mcpServers").mockReturnValue([]);
  vi.spyOn(rules, "signedIn", "get").mockReturnValue(root);
  return { connections: { chrome_origins: ["*"] }, runtimes: { codex: { home } }, memory: root, work_folder: root,
    more_folders: [] } as unknown as AgentConfig;
}

describe("Codex' own Chrome control", () => {
  it("uses a complete older copy when the latest plugin lacks its browser service", () => {
    const root = mkdtempSync(join(tmpdir(), "avs-browser-"));
    try {
      for (const version of ["1", "2"]) {
        const scripts = join(root, version, "scripts");
        mkdirSync(scripts, { recursive: true });
        writeFileSync(join(scripts, "browser-client.mjs"), "");
      }
      writeFileSync(join(root, "1", "scripts", "browser-service.mjs"), "");
      expect(compatibleChromeClient(root, join(root, "2"))).toBe(join(root, "1", "scripts", "browser-client.mjs"));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("replaces Playwright and the consent connection, with the agents' Codex home and sites allowed in the background", () => {
    const root = mkdtempSync(join(tmpdir(), "avs-codex-chrome-"));
    try {
      const a = agent(root);
      vi.spyOn(codexChromeWorld, "server").mockReturnValue({ command: "/apps/node_repl", env: { CODEX_HOME: join(homedir(), ".codex"), X: "1",
        NODE_REPL_TRUSTED_CODE_PATHS: `${join(homedir(), ".codex")}:/apps/modules`,
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: join(homedir(), ".codex", "plugins", "browser-service.mjs"), sky: "@oai/sky/service" }), SKY_CUA_SERVICE_PATH: join(homedir(), ".codex", "computer-use") } });
      vi.spyOn(codexChromeWorld, "client").mockReturnValue("/tools/codex-chrome/1/scripts/browser-client.mjs");
      const args = codex.command(a, null, root, "test", "schema", [root]).join(" ");
      expect(args).toContain('mcp_servers.signed_in={command="/apps/node_repl"');
      expect(args).toContain(`CODEX_HOME=${JSON.stringify(join(root, "agent-codex"))}`);
      const server = args.slice(args.indexOf("mcp_servers.signed_in="));
      expect(server, "nothing of the owner's Codex home reaches the runtime").not.toContain(join(homedir(), ".codex"));
      expect(args).toContain('NODE_REPL_TRUSTED_CODE_PATHS="/apps/modules:');
      expect(server).toContain(JSON.stringify(JSON.stringify({ sky: "@oai/sky/service", browser: "/tools/codex-chrome/1/scripts/browser-service.mjs" })));
      expect(args).not.toContain("--extension");
      expect(args).not.toContain("mcp_servers.chrome_session");
      expect(args, "the plugin's folder is readable").toContain('"/tools/codex-chrome/1"="read"');
      expect(args, "the runtime trusts the shell's copy").toMatch(/NODE_REPL_TRUSTED_CODE_PATHS="[^"]*codex-chrome"/);
      expect(readFileSync(join(root, "agent-codex", "browser", "config.toml"), "utf8")).toBe(BROWSER_APPROVALS);
      expect(BROWSER_APPROVALS).not.toContain("history_approval_mode");
      expect(codexChromeUsage("signed_in")).toContain('"/tools/codex-chrome/1/scripts/browser-client.mjs"');
      expect(codexChromeUsage("signed_in")).toContain("An empty tab list is normal");
      expect(codexChromeUsage("signed_in")).toContain("await browser.tabs.new()");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("without the Codex app the signed-in browser stays as before", () => {
    const root = mkdtempSync(join(tmpdir(), "avs-codex-chrome-"));
    try {
      const a = agent(root);
      vi.spyOn(codexChromeWorld, "server").mockReturnValue(null);
      const args = codex.command(a, null, root, "test", "schema", [root]).join(" ");
      expect(args).toContain("mcp_servers.signed_in.command");
      expect(args).not.toContain("node_repl");
      expect(codexChromeUsage("signed_in")).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
