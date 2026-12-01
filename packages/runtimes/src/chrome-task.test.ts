import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema, LATEST_PROTOCOL_VERSION, type CallToolRequest } from "@modelcontextprotocol/sdk/types.js";
import { ChromeTasks } from "./chrome-task.js";

const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });
function fixture() {
  const callTool = vi.fn(async (_params: CallToolRequest["params"]) => reply("page"));
  const close = vi.fn(async () => {});
  const connect = vi.fn(async () => ({
    listTools: async () => ({ tools: ["list_pages", "evaluate_script"].map(name => ({ name, inputSchema: { type: "object" as const } })) }),
    callTool, close,
  }));
  let now = Date.now();
  const tasks = new ChromeTasks(connect, () => now);
  const advance = (minutes: number) => { now += minutes * 60_000; };
  const begin = (order: string | null = "order", valid = () => true) => tasks.begin("unit", order, ["original-grant"], valid);
  return { tasks, begin, advance, connect, callTool, close };
}

async function client(block: { url: string; token: string }) {
  let id = 0;
  async function rpc(method: string, params: object = {}) {
    const response = await fetch(block.url, { method: "POST", headers: {
      authorization: "Bearer " + block.token, "content-type": "application/json", accept: "application/json, text/event-stream",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    expect(response.status).toBe(200);
    return (await response.json() as { result: { tools: { name: string }[]; content: { text: string }[]; isError?: boolean } }).result;
  }
  await rpc("initialize", { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "unit-test", version: "1" } });
  return { listTools: () => rpc("tools/list"), callTool: (params: { name: string; arguments?: Record<string, unknown> }) => rpc("tools/call", params) };
}
const page = (c: Awaited<ReturnType<typeof client>>) => c.callTool({ name: "list_pages" });

describe("Chrome connections for an order", () => {
  it.skipIf(!process.env.AVS_TEST_CHROME)("filters a local browser snapshot while controls remain clickable", async () => {
    const secret = "synthetic_session_1234567890abcdef";
    const site = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><title>Gallery</title><div>chat_token=${secret}</div><input aria-label="Image title" value="${secret}">
        <button onclick="this.textContent='Uploaded'">Upload image</button>`);
    });
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("Local test site did not start");
    const origin = `http://127.0.0.1:${address.port}`;
    const require = createRequire(import.meta.url);
    const manifest = require.resolve("chrome-devtools-mcp/package.json");
    const program = join(dirname(manifest), require(manifest).bin["chrome-devtools-mcp"]);
    let sawRawToken = false;
    const tasks = new ChromeTasks(async (args) => {
      const backend = new Client({ name: "synthetic-test", version: "1" });
      await backend.connect(new StdioClientTransport({ command: process.execPath, args, stderr: "ignore",
        env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" } }));
      return { listTools: () => backend.listTools(), close: () => backend.close(), callTool: async (params) => {
        const result = await backend.request({ method: "tools/call", params }, CallToolResultSchema, { timeout: 90_000 });
        if (params.name === "take_snapshot" && JSON.stringify(result).includes(secret)) sawRawToken = true;
        return result;
      } };
    });
    try {
      await using block = await tasks.begin("unit", null, [program, "--headless", "--isolated",
        `--executablePath=${process.env.AVS_TEST_CHROME}`, "--chromeArg=--single-process", "--chromeArg=--no-zygote",
        "--chromeArg=--disable-gpu", "--chromeArg=--disable-background-networking", "--no-usage-statistics",
        "--no-performance-crux", `--allowed-url-pattern=${origin}/*`], () => true);
      const c = await client(block);
      const opened = await c.callTool({ name: "new_page", arguments: { url: origin } });
      expect(opened.isError).toBeFalsy();
      const pageId = /(\d+):[^\n]*\[selected\]/.exec(opened.content[0].text);
      expect(pageId, opened.content[0].text).not.toBeNull();
      const snapshot = await c.callTool({ name: "take_snapshot", arguments: { pageId: Number(pageId![1]) } });
      expect(sawRawToken, "the unfiltered browser snapshot contains the synthetic value").toBe(true);
      expect(JSON.stringify(snapshot)).not.toContain(secret);
      const button = /uid=(\d+_\d+) button "Upload image"/.exec(snapshot.content[0].text);
      expect(button, snapshot.content[0].text).not.toBeNull();
      expect((await c.callTool({ name: "click", arguments: { pageId: Number(pageId![1]), uid: button![1] } })).isError).toBeFalsy();
      const after = await c.callTool({ name: "take_snapshot", arguments: { pageId: Number(pageId![1]) } });
      expect(after.content[0].text).toContain('button "Uploaded"');
      expect(JSON.stringify(after)).not.toContain(secret);
    } finally {
      site.close();
    }
  }, 30_000);
  it("filters synthetic snapshot secrets and keeps usable controls before the agent receives them", async () => {
    const f = fixture();
    const secret = "synthetic_session_1234567890abcdef";
    f.callTool.mockResolvedValueOnce({ content: [{ type: "text", text: `# Latest page snapshot\nuid=1_0 RootWebArea "Gallery" url="https://example.test/?session=${secret}"\n  uid=1_1 "chat_token=${secret}"\n  uid=1_2 button "Upload image"\n  uid=1_3 textbox "Image title" value="${secret}"\n  uid=1_4 button "token=${secret}"\n  uid=1_5 button "Bearer FakeShortValue"` }],
      structuredContent: { secret }, isError: false } as never);
    await using block = await f.begin();
    const c = await client(block);
    const result = await c.callTool({ name: "take_snapshot" });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("FakeShortValue");
    expect(serialized).toContain('uid=1_2 button \\"Upload image\\"');
    expect(serialized).toContain('uid=1_3 textbox \\"Image title\\"');
    expect(result.content[0].text).not.toContain('url=');
    const saved = await c.callTool({ name: "take_snapshot", arguments: { filePath: "/tmp/snapshot.txt" } });
    expect(saved.isError).toBe(true);
    expect(f.callTool).toHaveBeenCalledTimes(1);
    await c.callTool({ name: "click", arguments: { uid: "1_2", includeSnapshot: true } });
    expect(f.callTool.mock.calls.at(-1)?.[0]?.arguments).toEqual({ uid: "1_2", includeSnapshot: false });
  });
  it("distinguishes an empty list of permitted tabs from a failed connection", async () => {
    const f = fixture();
    await using block = await f.begin();
    const c = await client(block);
    f.callTool.mockResolvedValueOnce(reply("")).mockResolvedValueOnce(reply("existing tab"))
      .mockResolvedValueOnce(reply("service error", true));
    const empty = await page(c);
    expect(empty.isError).toBeFalsy();
    expect(empty.content[0].text).toMatch(/connected.*no open tabs.*new_page/i);
    expect((await page(c)).content[0].text).toBe("existing tab");
    expect((await page(c)).isError).toBe(true);
  });

  it("separate MCP clients reuse a confirmed browser for the same open order; discovery does not renew ten minutes", async () => {
    const f = fixture();
    await using first = await f.begin();
    const a = await client(first);
    expect((await a.listTools()).tools.map(t => t.name)).toEqual(["list_pages"]);
    expect((await a.callTool({ name: "evaluate_script" })).isError).toBe(true);
    await page(a);
    await first[Symbol.asyncDispose]();
    f.advance(9);
    await using second = await f.begin();
    expect(second.token).not.toBe(first.token);
    expect((await fetch(second.url, { headers: { authorization: "Bearer " + first.token } })).status).toBe(401);
    const b = await client(second);
    await page(b);
    expect(f.connect).toHaveBeenCalledTimes(1);
    f.advance(9);
    await b.listTools();
    f.advance(1);
    await vi.waitFor(() => expect(f.close).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect((await page(b)).isError).toBe(true);
  });

  it("ends a session on an order or grant change and on revocation; standalone blocks close immediately", async () => {
    const f = fixture();
    let allowed = true;
    await using first = await f.begin("a", () => allowed);
    const a = await client(first);
    await page(a);
    await first[Symbol.asyncDispose]();
    await using next = await f.begin("b");
    expect(f.close).toHaveBeenCalledTimes(1);
    const b = await client(next);
    await page(b);
    await next[Symbol.asyncDispose]();
    await using changed = await f.tasks.begin("unit", "b", ["narrower-grant"], () => allowed);
    expect(f.close).toHaveBeenCalledTimes(2);
    const c = await client(changed);
    await page(c);
    allowed = false;
    expect((await page(c)).isError).toBe(true);
    expect(f.close).toHaveBeenCalledTimes(3);
    await changed[Symbol.asyncDispose]();
    await using one = await f.begin(null);
    const d = await client(one);
    await page(d);
    await one[Symbol.asyncDispose]();
    expect(f.close).toHaveBeenCalledTimes(4);
  });

  it("serializes attempts and suppresses retries after an unanswered Chrome connection dialog", async () => {
    const f = fixture();
    f.callTool.mockResolvedValue(reply("Tool timed out waiting for the browser connection to be established.", true));
    await using block = await f.begin();
    const c = await client(block);
    const replies = await Promise.all([page(c), page(c)]);
    expect(replies.every(r => r.isError)).toBe(true);
    expect(f.callTool).toHaveBeenCalledTimes(1);
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it("keeps approval with its unit and replaces it on a reissued order, even when the order looks identical", async () => {
    const f = fixture();
    await using first = await f.begin();
    await page(await client(first));
    await first[Symbol.asyncDispose]();
    const replacing = f.tasks.begin("unit", "order", ["original-grant"], () => true, true);
    await expect(f.begin()).rejects.toThrow("already has a Chrome block");
    await using next = await replacing;
    await page(await client(next));
    await using other = await f.tasks.begin("other", "order", ["original-grant"], () => true);
    await page(await client(other));
    expect(f.connect).toHaveBeenCalledTimes(3);
    f.advance(10);
    await f.tasks.sweep();
    expect(f.close).toHaveBeenCalledTimes(3);
  });
});
