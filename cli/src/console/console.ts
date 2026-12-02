import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { paths } from "@avs/core";
import { toCeo } from "@avs/server/hq/edits";
import { knowledgeView, projectsView } from "@avs/server/hq/views";
import { channel } from "@avs/server/agents/units/messages";
import { settings } from "@avs/server/agents/units/settings";
import { wire } from "@avs/server/wiring";
import { ACTIVE_NOW, channelLine, chatCount, newChat } from "./commands.js";
import { commands, findCommand, words, type Ctx } from "./registry.js";

/**
 * The console: `tpng` without anything else. A line without a slash goes to the CEO; /commands do the rest. The CEO's
 * answers appear as they come, the company channel too after /follow. A status line shows how the company is.
 */

const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const OFF = "\x1b[0m";
const color = process.stdout.isTTY ? (code: string, text: string) => code + text + OFF : (_c: string, text: string) => text;

const historyFile = () => join(paths.state, "console_history");

/** Opens the text in $EDITOR (nano if none) and returns it if it changed. */
export function editInEditor(text: string, name: string, rl?: Interface): string | null {
  const dir = mkdtempSync(join(tmpdir(), "avs-edit-"));
  const file = join(dir, name.replace(/[^\w.-]+/g, "-") + ".md");
  writeFileSync(file, text);
  rl?.pause();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  const editor = process.env.VISUAL || process.env.EDITOR || "nano";
  const r = spawnSync(editor, [file], { stdio: "inherit" });
  rl?.resume();
  const after = r.status === 0 && existsSync(file) ? readFileSync(file, "utf8") : null;
  rmSync(dir, { recursive: true, force: true });
  return after !== null && after !== text ? after : null;
}

/** Names for Tab: commands, people, projects, knowledge files. */
function completer(line: string): [string[], string] {
  const parts = line.split(" ");
  const last = parts.at(-1) ?? "";
  let pool: string[];
  if (parts.length === 1 && line.startsWith("/")) pool = commands().flatMap((c) => [c.name, ...(c.aliases ?? [])]).map((n) => "/" + n);
  else if (line.startsWith("/")) {
    const people = ["ceo", ...Object.values(settings()[1]).map((v) => (v.person ?? v.name).toLowerCase())];
    pool = [...people, ...(projectsView() as { name: string }[]).map((p) => p.name), ...(knowledgeView() as { name: string }[]).map((k) => k.name),
      "on", "off"];
  } else pool = [];
  const hits = pool.filter((p) => p.toLowerCase().startsWith(last.toLowerCase()));
  return [hits.length ? hits : [], last];
}

export async function runConsole(): Promise<number> {
  wire();
  const history = existsSync(historyFile()) ? readFileSync(historyFile(), "utf8").split("\n").filter(Boolean).reverse().slice(0, 500) : [];
  const rl = createInterface({ input: process.stdin, output: process.stdout, completer, history, historySize: 500, terminal: true });
  const prompt = () => {
    rl.setPrompt(color(DIM, `[${ACTIVE_NOW()}]`) + "\n" + color(BOLD, "› "));
    rl.prompt(true);
  };
  /** Prints above the input line without breaking what the founder is typing. */
  const out = (line: string) => {
    process.stdout.write("\r\x1b[K");
    process.stdout.write(line + "\n");
  };
  const ctx: Ctx = {
    print: out,
    interactive: true,
    edit: async (text, name) => editInEditor(text, name, rl),
  };

  out(color(BOLD, "tpng console") + " · type to the CEO, /help for commands, /quit to leave");
  await findCommand("status")!.run([], ctx);

  let chatSeen = chatCount();
  let channelSeen = channel().length;
  let following = false;
  const live = setInterval(() => {
    const fresh = newChat(chatSeen);
    chatSeen = chatCount();
    for (const line of fresh) out(color(BOLD, line));
    const all = channel();
    const news = following ? all.slice(channelSeen) : [];
    for (const m of news) out(color(DIM, channelLine(m)));
    channelSeen = all.length;
    if (fresh.length || news.length) rl.prompt(true);
  }, 2500);

  prompt();
  await new Promise<void>((resolve) => {
    rl.on("line", async (input) => {
      const line = input.trim();
      if (line) appendFileSync(historyFile(), line + "\n");
      if (!line) return prompt();
      if (!line.startsWith("/")) {
        toCeo(line, "cli");
        out(color(DIM, "(sent to the CEO; the answer appears here)"));
        return prompt();
      }
      const [name, ...args] = words(line.slice(1));
      if (["quit", "exit", "q"].includes(name)) return rl.close();
      if (name === "follow") {
        following = !following;
        out(following ? "Following the company channel. /follow again ends it." : "No longer following the channel.");
        return prompt();
      }
      if (name === "clear") {
        process.stdout.write("\x1b[2J\x1b[H");
        return prompt();
      }
      const c = findCommand(name);
      if (!c) {
        const near = commands().map((x) => x.name).filter((n) => n.startsWith(name.slice(0, 2)));
        out(`Unknown command /${name}.${near.length ? ` Did you mean ${near.map((n) => "/" + n).join(", ")}?` : ""} /help lists all.`);
        return prompt();
      }
      try {
        await c.run(args, ctx);
      } catch (e) {
        out(`/${name} failed: ${(e as Error).message}`);
      }
      prompt();
    });
    rl.on("close", resolve);
    rl.on("SIGINT", () => rl.close());
  });
  clearInterval(live);
  process.stdout.write("\n");
  return 0;
}
