import { log } from "@avs/core";
import { DEFAULT_RUNTIME, type AgentConfig } from "@avs/runtimes";
import { openShellTools, SHELL_TOOLS_MCP, SHELL_TOOLS_TOKEN, type ShellTool } from "@avs/runtimes/shell-tools";
import { social } from "../../integrations.js";

/** The shell's own tools for a block: only those whose account is connected. */

const blueskySearch: ShellTool = {
  name: "bluesky_search",
  description: "Searches all public posts on Bluesky through the company's account (Bluesky answers searches only to a signed-in "
    + "account). Returns author, time, link, text and how many replied, liked and shared. Bluesky's search words work in the "
    + "query: from:handle, lang:de, \"exact phrase\", #tag, -word.",
  inputSchema: { type: "object", required: ["query"], properties: {
    query: { type: "string", description: "What to search for" },
    limit: { type: "number", description: `How many posts, 1 to ${social.BLUESKY_SEARCH_MAX} (default 25)` },
    sort: { type: "string", enum: ["latest", "top"], description: "latest (default) or top" },
    since: { type: "string", description: "Only posts from this date on (YYYY-MM-DD)" },
    lang: { type: "string", description: "Only posts in this language (e.g. de, en)" },
  } },
  async run(a) {
    const query = String(a.query ?? "").trim();
    if (!query) throw new Error("query is empty");
    const since = typeof a.since === "string" && !Number.isNaN(Date.parse(a.since)) ? a.since : undefined;
    const posts = await social.blueskySearch(query.slice(0, 300), { limit: Number(a.limit) || undefined, sort: a.sort === "top" ? "top" : "latest",
      since, lang: typeof a.lang === "string" && /^[a-z]{2}$/i.test(a.lang) ? a.lang : undefined });
    if (!posts.length) return `No posts on Bluesky for: ${query}`;
    return posts.map((p) => `${p.author}${p.name ? ` (${p.name})` : ""} · ${p.time} · ${p.link}\n${p.text}\n`
      + `${p.replies} replies, ${p.likes} likes, ${p.reposts} shares`).join("\n\n");
  },
};

export const shellToolsWorld = { tools: (): ShellTool[] => (social.blueskyAccount() ? [blueskySearch] : []) };

/** Opens the endpoint for a Codex block that has tools to offer; disposing it closes the endpoint. Never throws. */
export async function openAgentTools(a: AgentConfig, env: Record<string, string>): Promise<AsyncDisposable | undefined> {
  delete a.shellToolsUrl; // never the endpoint of a block before
  const tools = shellToolsWorld.tools();
  if ((a.runtime || DEFAULT_RUNTIME) !== "codex" || !tools.length) return undefined;
  let endpoint;
  try {
    endpoint = await openShellTools(tools);
  } catch (e) {
    log(`Shell tools not offered in this block: ${(e as Error).message}`); // the block runs without them
    return undefined;
  }
  a.shellToolsUrl = endpoint.url;
  env[SHELL_TOOLS_TOKEN] = endpoint.token;
  return endpoint;
}

/** The line for the means: which of the shell's tools the agent has, or null. */
export function shellToolsText(): string | null {
  const names = shellToolsWorld.tools().map((t) => t.name);
  return names.length ? `- The connection "${SHELL_TOOLS_MCP}" of the shell: ${names.join(", ")}. bluesky_search searches all of Bluesky `
    + "signed in (the public search address refuses everyone with 403)." : null;
}
