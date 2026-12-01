import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { AgentConfig } from "./agent-config.js";

const require = createRequire(import.meta.url);
export const chromeTools = ["list_pages", "select_page", "new_page", "take_snapshot", "click", "fill", "upload_file"];
export const CHROME_BLOCK_TOKEN = "AVS_CHROME_BLOCK_TOKEN";

/** Attach to the owner's running Chrome with Chrome's consent dialog. Never launch a replacement profile. */
export function chromeProgramArgs(c: AgentConfig): string[] {
  const origins = c.connections.chrome_origins;
  if (!origins?.length) return [];
  // ["*"] alone opens every site in the owner's Chrome, by the owner's choice. Otherwise only literal web origins are
  // grants: never pass a wildcard or a URLPattern expression supplied as a hostname.
  const everywhere = origins.length === 1 && origins[0] === "*";
  const patterns: string[] = [];
  for (const origin of everywhere ? [] : origins) {
    const url = URL.canParse(origin) ? new URL(origin) : null;
    if (!url || !["http:", "https:"].includes(url.protocol) || !/^[a-z0-9.-]+$/.test(url.hostname)
      || (origin !== url.origin && origin !== url.origin + "/")) return [];
    patterns.push("--allowed-url-pattern=" + url.origin + "/*");
  }
  const manifest = require.resolve("chrome-devtools-mcp/package.json");
  const program = join(dirname(manifest), require(manifest).bin["chrome-devtools-mcp"]);
  return [program, "--auto-connect", "--no-javascript-evaluation", "--no-file-navigations",
    "--no-usage-statistics", "--no-performance-crux", "--workspace=" + c.memory, ...patterns];
}

export function chromeSessionArgs(c: AgentConfig): string[] {
  const args = chromeProgramArgs(c);
  if (!args.length || !c.chromeSessionUrl) return [];
  const transport = `url=${JSON.stringify(c.chromeSessionUrl)},bearer_token_env_var="${CHROME_BLOCK_TOKEN}",tool_timeout_sec=100`;
  return ["-c", `mcp_servers.chrome_session={enabled=true,${transport},enabled_tools=${JSON.stringify(chromeTools)},default_tools_approval_mode="approve"}`];
}
