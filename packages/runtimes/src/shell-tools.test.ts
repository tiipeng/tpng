import { describe, expect, it } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { openShellTools, shellToolsArgs, type ShellTool } from "./shell-tools.js";

const echo: ShellTool = { name: "echo", description: "Says it back", inputSchema: { type: "object", properties: { text: { type: "string" } } },
  async run(a) {
    if (a.text === "fail") throw new Error("it broke");
    return `said: ${String(a.text)}`;
  } };

async function rpc(url: string, token: string, method: string, params: object = {}) {
  return fetch(url, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json",
    accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
}
const result = async (r: Response) => (await r.json() as { result: { tools: { name: string }[]; content: { text: string }[]; isError?: boolean } }).result;

describe("the shell's own tools in a block", () => {
  it("answers only with the block's key, runs the tool, turns its error into a tool error, and closes with the block", async () => {
    let url: string;
    {
      await using block = await openShellTools([echo]);
      url = block.url;
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect((await rpc(url, "wrong", "tools/list")).status).toBe(401);
      expect((await rpc(url, block.token, "initialize", { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {},
        clientInfo: { name: "unit-test", version: "1" } })).status).toBe(200);
      expect((await result(await rpc(url, block.token, "tools/list"))).tools.map((t) => t.name)).toEqual(["echo"]);
      expect((await result(await rpc(url, block.token, "tools/call", { name: "echo", arguments: { text: "hi" } }))).content[0].text).toBe("said: hi");
      const failed = await result(await rpc(url, block.token, "tools/call", { name: "echo", arguments: { text: "fail" } }));
      expect([failed.isError, failed.content[0].text]).toEqual([true, "it broke"]);
      expect((await result(await rpc(url, block.token, "tools/call", { name: "nope" }))).isError).toBe(true);
    }
    await expect(rpc(url, "any", "tools/list")).rejects.toThrow();
  });

  it("names the connection for Codex with the key in a variable, never in the command", () => {
    expect(shellToolsArgs({})).toEqual([]);
    const args = shellToolsArgs({ shellToolsUrl: "http://127.0.0.1:5000" }).join(" ");
    expect(args).toContain('mcp_servers.tpng={enabled=true,url="http://127.0.0.1:5000",bearer_token_env_var="AVS_SHELL_TOOLS_TOKEN"');
  });
});
