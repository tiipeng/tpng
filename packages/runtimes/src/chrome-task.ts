import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, CallToolResultSchema, ListToolsRequestSchema,
  type CallToolRequest, type CallToolResult, type ListToolsResult } from "@modelcontextprotocol/sdk/types.js";
import { chromeTools } from "./chrome-session.js";

const idle = 10 * 60_000;
const info = { name: "avs-chrome-session", version: "1" };
type Params = CallToolRequest["params"];
type Backend = {
  listTools(): Promise<Pick<ListToolsResult, "tools">>;
  callTool(params: Params): Promise<CallToolResult>;
  close(): Promise<void>;
};
async function connect(args: string[]): Promise<Backend> {
  const client = new Client(info);
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args, stderr: "ignore",
      env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" } }));
  } catch (error) {
    await client.close();
    throw error;
  }
  return { listTools: () => client.listTools(), close: () => client.close(),
    callTool: (params) => client.request({ method: "tools/call", params }, CallToolResultSchema, { timeout: 90_000 }) };
}

type Task = { order: string | null; args: string[]; valid: () => boolean; active: boolean; confirmed: boolean; lastAction?: number;
  backend?: Promise<Backend> };
const failure = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });
const stopped = () => failure("This Chrome session has ended. Wait for the next authorized block.");
const snapshotRoles = new Set(["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "option",
  "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "listbox", "treeitem"]);

/** Keep interaction ids and short human-readable control names, never page text, URLs, values or metadata. */
function safeSnapshot(result: CallToolResult): CallToolResult {
  if (result.isError) return failure("The page snapshot could not be obtained.");
  const lines: string[] = [];
  for (const content of result.content) {
    if (content.type !== "text") continue;
    for (const line of content.text.split("\n")) {
      const match = /^\s*uid=(\d+_\d+)\s+([A-Za-z][A-Za-z0-9]*)(?:\s+"([^"\r\n]*)")?/.exec(line);
      if (!match || !snapshotRoles.has(match[2])) continue;
      const label = match[3] ?? "";
      const safe = label.length <= 80 && /^[\p{L}\p{N}\s.,!?()'’&+-]*$/u.test(label)
        && !/[\p{L}\p{N}]{20,}/u.test(label)
        && !/\b(?:token|secret|password|api[ -]?key|authorization|bearer|session|cookie)\b/i.test(label);
      lines.push(`uid=${match[1]} ${match[2]}${label && safe ? ` "${label}"` : ""}`);
    }
  }
  return { content: [{ type: "text", text: lines.length ? lines.join("\n") : "No usable controls in this snapshot." }] };
}

export class ChromeTasks {
  private readonly tasks = new Map<string, Task>();
  private timer?: NodeJS.Timeout;
  constructor(private readonly connectBrowser = connect, private readonly now = Date.now) {}

  private allowed(task: Task): boolean {
    try {
      return (task.lastAction === undefined || this.now() - task.lastAction < idle) && task.valid();
    } catch {
      return false;
    }
  }

  private async drop(unit: string, task: Task): Promise<void> {
    if (this.tasks.get(unit) !== task) return;
    this.tasks.delete(unit);
    if (!this.tasks.size) { clearInterval(this.timer); this.timer = undefined; }
    await task.backend?.then(b => b.close()).catch(() => {});
  }

  async sweep(): Promise<void> {
    await Promise.all([...this.tasks].filter(([, t]) => !this.allowed(t)).map(([u, t]) => this.drop(u, t)));
  }

  /** One private endpoint per block. Only the browser process can survive a block boundary. */
  async begin(unit: string, order: string | null, args: string[], valid: () => boolean, freshOrder = false) {
    let previous = this.tasks.get(unit);
    if (previous?.active) throw new Error("This unit already has a Chrome block.");
    let retiring: Promise<void> | undefined;
    if (previous && (freshOrder || !order || previous.order !== order || JSON.stringify(args) !== JSON.stringify(previous.args) || !this.allowed(previous))) {
      retiring = this.drop(unit, previous);
      previous = undefined;
    }
    const task: Task = previous ?? { order, args, valid, active: false, confirmed: false };
    this.tasks.set(unit, task);
    task.valid = valid;
    task.active = true;
    await retiring;
    this.timer ??= setInterval(() => { void this.sweep(); }, 1000).unref();

    let ended = false;
    let pending = 0;
    let queue = Promise.resolve();
    const available = () => !ended && this.tasks.get(unit) === task && this.allowed(task);
    const backend = () => (task.backend ??= this.connectBrowser(args));
    const call = async (params: Params) => {
      if (!available()) { await this.drop(unit, task); return stopped(); }
      if (!chromeTools.includes(params.name)) return failure("Tool unavailable for this unit.");
      if (params.name === "take_snapshot" && params.arguments?.filePath !== undefined) {
        return failure("Saving an unfiltered snapshot is unavailable.");
      }
      const forwarded = params.name === "take_snapshot" ? { ...params, arguments: { ...params.arguments, verbose: false } }
        : ["click", "fill", "upload_file"].includes(params.name)
          ? { ...params, arguments: { ...params.arguments, includeSnapshot: false } } : params;
      try {
        const browser = await backend();
        if (!available()) { await this.drop(unit, task); return stopped(); }
        task.lastAction = this.now();
        const result = await browser.callTool(forwarded);
        if (result.isError && result.content.some(c => c.type === "text" &&
          /could not connect to chrome|waiting for the browser connection|remote debugging.{0,40}(?:denied|rejected)/i.test(c.text))) {
          await this.drop(unit, task);
          return failure("Chrome did not grant the connection. Do not retry in this block.");
        }
        task.lastAction = this.now();
        if (!result.isError) task.confirmed = true;
        if (params.name === "take_snapshot") return safeSnapshot(result);
        if (params.name === "list_pages" && !result.isError && !Object.keys(result.structuredContent ?? {}).length
          && result.content.every(c => c.type === "text" && !c.text.trim())) {
          return { ...result, content: [{ type: "text", text: "Chrome is connected. No open tabs match the permitted sites. "
            + "If this task provides a permitted URL and allows opening it, use new_page with that URL." }] };
        }
        return result;
      } catch {
        await this.drop(unit, task);
        return failure("The Chrome connection ended. Do not retry in this block.");
      }
    };

    const token = randomBytes(32).toString("hex");
    const http = createServer(async (req, res) => {
      if (ended || req.headers.authorization !== "Bearer " + token) { res.writeHead(401).end(); return; }
      if (req.headers.origin || req.url !== "/" || req.method !== "POST") { res.writeHead(405).end(); return; }
      const server = new Server(info, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: available() ? (await (await backend()).listTools()).tools.filter(t => chromeTools.includes(t.name)) : [],
      }));
      server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
        pending++;
        const result = queue.then(() => call(params)).finally(() => { pending--; });
        queue = result.then(() => {}, () => {});
        return result;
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
    try {
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
    } catch (error) {
      await this.drop(unit, task);
      throw error;
    }
    const address = http.address();
    if (!address || typeof address === "string") throw new Error("No local Chrome endpoint.");
    const url = "http://127.0.0.1:" + address.port;
    return { url, token, [Symbol.asyncDispose]: async () => {
      if (ended) return;
      ended = true;
      http.close();
      http.closeAllConnections();
      task.active = false;
      if (!order || pending || !task.confirmed || !this.allowed(task)) await this.drop(unit, task);
    } };
  }
}
