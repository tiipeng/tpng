import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AgentConfig } from "./agent-config.js";

/**
 * Tools the shell itself offers an agent during one block, as a connection of its own: what needs the company's
 * accounts (a search on Bluesky answers only a signed-in account) runs in the shell, so no password reaches the agent.
 * Each block gets its own endpoint on this machine with its own key, closed when the block ends.
 */

export const SHELL_TOOLS_MCP = "tpng";
export const SHELL_TOOLS_TOKEN = "AVS_SHELL_TOOLS_TOKEN";

export interface ShellTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** The answer as text; a thrown error becomes the tool's error message. */
  run(args: Record<string, unknown>): Promise<string>;
}

const info = { name: "tpng-shell-tools", version: "1" };
const answer = (text: string, isError = false): CallToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

export async function openShellTools(tools: ShellTool[]): Promise<{ url: string; token: string } & AsyncDisposable> {
  const token = randomBytes(32).toString("hex");
  let ended = false;
  const http = createServer(async (req, res) => {
    if (ended || req.headers.authorization !== "Bearer " + token) { res.writeHead(401).end(); return; }
    if (req.headers.origin || req.url !== "/" || req.method !== "POST") { res.writeHead(405).end(); return; }
    const server = new Server(info, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return answer(`There is no tool ${params.name}.`, true);
      try {
        return answer(await tool.run(params.arguments ?? {}));
      } catch (e) {
        return answer((e as Error).message.slice(0, 500), true);
      }
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("No local endpoint for the shell's tools.");
  return { url: "http://127.0.0.1:" + address.port, token, [Symbol.asyncDispose]: async () => {
    ended = true;
    http.close();
    http.closeAllConnections();
  } };
}

/** The connection to the block's endpoint, when it has one. */
export function shellToolsArgs(c: Pick<AgentConfig, "shellToolsUrl">): string[] {
  if (!c.shellToolsUrl) return [];
  const transport = `url=${JSON.stringify(c.shellToolsUrl)},bearer_token_env_var="${SHELL_TOOLS_TOKEN}",tool_timeout_sec=60`;
  return ["-c", `mcp_servers.${SHELL_TOOLS_MCP}={enabled=true,${transport},default_tools_approval_mode="approve"}`];
}
