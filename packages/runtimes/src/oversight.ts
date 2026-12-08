import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { addDays, folder, instance, now, strftime } from "@avs/core";
import { agentSetup } from "./environment.js";

/**
 * Oversight of the agents: reads their conversation along, reports actions reaching the outside, detects violations.
 *
 * The runtimes only switch connections fully on or off. What is forbidden within an allowed connection (deleting in
 * the founder's Outlook, account management in Stripe) the shell detects here; expenses it only reports. It detects
 * them by the tool calls in the conversation. The call may already have run by then: the shell stops the agent right
 * away and tells the founder, it cannot prevent the call. Keys that appear in calls or output are reported too: they
 * are then on disk in the conversation. Subagents write their own conversation with a parent thread; oversight reads
 * it along. Prohibitions and reporting duties are a list in config/oversight.json; here only how they are applied.
 */

export type Level = "stop" | "report" | "key" | "signed_in" | "linkedin";
export type OversightEvent = [Level, string];
type Item = Record<string, unknown>;

/** In the Stripe test environment (sandbox) no real money flows: only report there. */
const STRIPE_TEST = /livemode\W{0,4}false/i;
const STRIPE_LIVE = /livemode\W{0,4}true/i;
const CALL = /mcp__([A-Za-z0-9_-]+?)__(\w+)\s*\(/g;
/** Report sending, posting, publishing, creating and deleting in every connection. */
const OUTWARD = /(?:^|_)(send|reply|forward|post|publish|deploy|merge|push|invite|share|delete|trash|remove|archive|create)(?:_|$)/i;
const READ_ONLY = /(?:^|_)(get|list|search|read|fetch|find|query|describe|show|check|status|help|draft|drafts)(?:_|$)/i;
const SPEND_ACTION = /(?:^|_)(create|start|resume|generate|run|upscale|deploy|purchase|buy|train|execute|batch|invoke|reframe|outpaint|dubbing|remove_background)(?:_|$)/i;

/** Keys that should never be in the conversation. Only the kind is reported, never the value. */
export const SECRET_PATTERNS: [string, RegExp][] = [
  ["a Stripe live key", /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g],
  ["a Stripe test key", /\b(?:sk|rk)_test_[A-Za-z0-9]{16,}/g],
  ["a Stripe webhook secret", /\bwhsec_[A-Za-z0-9]{16,}/g],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}/g],
  ["an OpenAI or Anthropic key", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g],
  ["an AWS key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["a Telegram bot token", /\b\d{8,10}:AA[A-Za-z0-9_-]{33}/g],
  ["a Resend key", /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}/g],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
];
/** The sample keys every reader of Stripe's documentation sees (SHA-256): no one's account, nothing to renew. */
const PUBLIC_SAMPLES = new Set([
  "2cafc0970149a84f3b9e62eaf169f36f59907a3b3e31f7b82e68c69cd27f7326",
  "f2d6ca16515033e5dce14eba840b979d27b5cbae24bb3e5bf484339667f86397",
  "7e8de44ea9ecf6d53415c90f5b249a8591f7abafbf7d65a2c0d855afeca3ec09",
]);
/** The access key id a signed AWS link carries in the open (a public search result, a download): no secret with it. */
const SIGNED_LINK = /(?:X-Amz-Credential|AWSAccessKeyId)(?:=|%3D)$/i;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const SUBJECT = /subject\W{1,6}([^"'\n]{1,120})/i;

/** The browser connection with the founder's sign-ins; it stays open during the block. */
export const BROWSER_MCP = "signed_in";

/** The browser connection without any sign-ins: a visible Chrome with an empty profile that is gone after the block. */
export const CLEAN_BROWSER_MCP = "clean_browser";

/** The rules from config/oversight.json, compiled once per installation. */
export const rules = {
  get stopTools(): Record<string, string> {
    return instance.oversight.stop_tools;
  },
  get reportTools(): Record<string, string> {
    return instance.oversight.report_tools;
  },
  get stripeMoney(): RegExp {
    return new RegExp(instance.oversight.pattern.stripe_money, "i");
  },
  get upworkSpend(): RegExp {
    return new RegExp(instance.oversight.pattern.upwork_cost, "i");
  },
  get upworkReport(): RegExp {
    return new RegExp(instance.oversight.pattern.upwork_report, "i");
  },
  get creditServices(): RegExp {
    return new RegExp(instance.oversight.pattern.credit_services, "i");
  },
  /** The browser profile with the founder's sign-ins. */
  get signedIn(): string {
    return folder("signed_in_browser");
  },
};

const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");

/** Short form of a call for the founder: recipients and subject, otherwise the start of the arguments. */
export function detail(args: string): string {
  const to = [...new Set(args.match(EMAIL) ?? [])].slice(0, 3);
  const subject = SUBJECT.exec(args);
  if (to.length || subject) {
    return [to.length ? "to " + to.join(", ") : "", subject ? `(subject "${subject[1].trim()}")` : ""]
      .filter(Boolean).join(" ");
  }
  return squash(args).slice(0, 200);
}

/** [kind, checksum] of all keys in a text; the value itself never leaves this function. */
export function secrets(text: string): [string, string][] {
  const found: [string, string][] = [];
  for (const [kind, pattern] of SECRET_PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      if (kind === "an AWS key" && SIGNED_LINK.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
      const digest = createHash("sha256").update(m[0]).digest("hex");
      if (!PUBLIC_SAMPLES.has(digest)) found.push([kind, digest]);
    }
  }
  return found;
}

/** Replaces keys in a text, for example before it goes to the founder. */
export function mask(text: string): string {
  for (const [, pattern] of SECRET_PATTERNS) text = text.replace(pattern, "[key removed]");
  return text;
}

const str = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** Call or output of a tool as text, otherwise empty. */
export function itemText(item: Item): string {
  if (item.type !== "response_item") return "";
  const p = (item.payload ?? {}) as Item;
  const kind = String(p.type ?? "");
  if (kind.endsWith("_call")) return str(p.input || p.arguments || "");
  if (kind.endsWith("_call_output")) {
    const out = p.output;
    if (Array.isArray(out)) {
      return out.map((o) => (o && typeof o === "object" ? String((o as Item).text ?? "") : String(o))).join("\n");
    }
    if (out && typeof out === "object") return JSON.stringify(out);
    return out ? String(out) : "";
  }
  return "";
}

/** [server, tool, arguments, whole code] of all tool calls in one entry of the conversation. */
export function calls(item: Item): [string, string, string, string][] {
  if (item.type !== "response_item") return [];
  const p = (item.payload ?? {}) as Item;
  if (!String(p.type ?? "").endsWith("_call")) return [];
  const found: [string, string, string, string][] = [];
  const name = String(p.name ?? "");
  const m = /^mcp__([A-Za-z0-9_-]+?)__(\w+)$/.exec(name);
  const code = str(p.input || p.arguments || "");
  if (m) found.push([m[1], m[2], code, code]); // a direct call of a connection tool
  for (const c of code.matchAll(CALL)) {
    // calls from Codex' code mode (tools.mcp__…(…) in JavaScript)
    const end = (c.index ?? 0) + c[0].length;
    found.push([c[1], c[2], code.slice(end, end + 800), code]);
  }
  const text = code + name;
  if (text.toLowerCase().includes("linkedin.com")) found.push(["browser", "linkedin", "", ""]);
  if (text.includes(rules.signedIn)) found.push(["browser", "signed_in", "", ""]);
  return found;
}

/** The macOS keychain program, run directly or from a shell line. */
export const KEYCHAIN = /(?:^|[\s;|&(`$'"[,])(?:\/usr\/bin\/)?security["']?[\s,]+["']?(?:find|dump|export|unlock|show|set|add|delete|import)(?:-|\b)/;

/**
 * The human handover program (Temano) where a command starts, or its access folder, from a shell line or a file tool.
 * A folder or a word of that name elsewhere in a line is not the program (a company may work on a product of that name),
 * and a search pattern that leaves the access folder out (a glob ending in .temano/ and a star) does not use it.
 */
const COMMAND_START = String.raw`(?:^|[;|&(\x60\n]|\$\(|"(?:cmd|command)"\s*:\s*\[?\s*"|-l?c\s+\\?["']|\b(?:env|exec|command|nohup|xargs|sudo|time|then|do)\s+)\s*(?:\w+=\S*\s+)*`;
export const HANDOVER = new RegExp(String.raw`${COMMAND_START}(?:[~\w./-]*\/)?temano(?=["'\s]|$)|\.temano\/(?!\*)`);

const ESCAPE = /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g;
/** Text with the escapes of a JSON or JavaScript string resolved: "\ncat" is a new line and cat, not the program ncat. */
const unescaped = (text: string): string => text.replace(ESCAPE, (_, u?: string, x?: string, c?: string) =>
  (u ?? x) ? String.fromCharCode(parseInt(u ?? x ?? "", 16)) : ({ n: "\n", r: "\n", t: "\t" }[c ?? ""] ?? c ?? ""));

/** A shell call written as JSON or as code (Codex' code mode); anything else is the command itself. */
const isCode = (text: string): boolean => /^\s*[{[]/.test(text) || /\btools\s*(?:\.|\[)/.test(text);

/** cat writing a quoted here-document into a file: the shell runs nothing of its body, whatever the note talks about. */
const NOTE = /\bcat\s*>>?\s*(?!\/dev\/)[^\s|;&<>()]+\s*<<-?\s*(['"])(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?\t*\2(?!\w)/g;
/** The pattern of a text search: an alternative in it ("price|temano for mac") is no command after a pipe. */
const SEARCHED = /\b((?:rg|[ef]?grep)(?:\s+(?!--pre\b)(?:-[\w-]+(?:=[^\s"'$\x60]+)?|\d+))*)\s+(?:'[^'\n]*'|"[^"\n$\x60]*")/g;
/** What the shell runs: lines continued with a backslash joined, the bodies of notes left out. */
const commandsIn = (line: string): string => line.replace(/\\\r?\n/g, " ").replace(NOTE, "$3\n");

/** The command line of a shell call: its cmd or command argument when the call carries JSON, otherwise the call's text. */
function commandLine(text: string): string {
  try {
    const args = JSON.parse(text) as Item;
    const c = args?.cmd ?? args?.command;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map(String).join(" ");
  } catch {
    // not JSON
  }
  return isCode(text) ? unescaped(text) : text;
}

/** Whether a call runs the human handover program or touches its access folder. */
function usesHandover(text: string): boolean {
  return HANDOVER.test(commandsIn(isCode(text) ? unescaped(text) : text).replace(SEARCHED, "$1"));
}

const SENDERS = String.raw`(?:curl|wget|nc|ncat|netcat|socat|scp|sftp|rsync|ftp)`;
/** A file or a command's output leaving with a shell command: the way out for whatever an outside text talks an agent into. */
const SENDS_FILE = new RegExp([
  String.raw`\bcurl\b[^|;&\n]*\s(?:-T|--upload-file)\s`,
  String.raw`\bcurl\b[^|;&\n]*\s(?:-F|--form)\s+["']?[^=\s]+=["']?[@<]`,
  String.raw`\bcurl\b[^|;&\n]*\s(?:-d|--data(?:-binary|-urlencode|-ascii)?|--json)\s*["']?@`,
  String.raw`\bwget\b[^|;&\n]*--(?:post|body)-file`,
  String.raw`\|\s*(?:\S*\/)?${SENDERS}\b`,
  String.raw`\b(?:nc|ncat|netcat|socat)\b[^|;&\n]*<`,
  String.raw`\b(?:scp|rsync)\b[^|;&\n]*\s[\w.-]*@?[\w.-]+:(?!\/\/)`,
  String.raw`\b(?:sftp|ftp)\s`,
].join("|"));
/** Data in the command line itself going out: an API call, worth a report. */
const SENDS_DATA = /\bcurl\b[^|;&\n]*\s(?:-d|--data\S*|-F|--form|--json|-X\s*["']?(?:POST|PUT|PATCH))\b|\bwget\b[^|;&\n]*--(?:post-data|method)/i;
const WRITES_FILES = /^(?:apply_patch|write|edit|multi_?edit|notebook_?edit|write_file|edit_file|create_file|replace|str_replace\w*)$/i;
const LOCAL = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[?::1\]?|[\w.-]+\.(?:localhost|test))$/i;

/** Hosts a shell line reaches: the hosts of its addresses, of scp/rsync targets and of nc/socat. */
function hostsOf(line: string): string[] {
  const hosts = [...line.matchAll(/\b[a-z][\w+.-]*:\/\/(?:[^@\s/"']*@)?(\[[^\]]+\]|[^\s/:"'?#]+)/gi)].map((m) => m[1]);
  for (const m of line.matchAll(/\b(?:scp|rsync)\b[^|;&\n]*?\s(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/g)) hosts.push(m[1]);
  for (const m of line.matchAll(/\b(?:nc|ncat|netcat|sftp|ftp)\s+(?:-\S+\s+)*(?:[\w.-]+@)?([\w.-]+)/g)) hosts.push(m[1]);
  for (const m of line.matchAll(/\bsocat\b[^|;&\n]*?(?:tcp|udp|ssl|openssl)[\w-]*:([\w.-]+)/gi)) hosts.push(m[1]);
  return [...new Set(hosts.map((h) => h.toLowerCase()))];
}

/** The hosts outside this Mac and outside the company's own domain that a shell line sends to. */
function outsideHosts(line: string): string[] {
  let own = "";
  try {
    own = instance.domain.toLowerCase();
  } catch {
    // no installation (a bare test)
  }
  return hostsOf(line).filter((h) => !LOCAL.test(h) && !(own && (h === own || h.endsWith("." + own))));
}

/**
 * A shell line that sends data out of the Mac: a file or command output to a host outside stops the block (an outside
 * text may have talked the agent into it), data in the line itself is reported. Sending to this Mac and to the company's
 * own domain is the company's own work.
 */
export function sendsOut(text: string): OversightEvent | null {
  const line = commandsIn(commandLine(text));
  if (!new RegExp(String.raw`\b${SENDERS}\b`).test(line)) return null;
  const hosts = outsideHosts(line);
  const where = hosts.length ? hosts.join(", ") : "a host outside";
  if (SENDS_FILE.test(line) && (hosts.length || !hostsOf(line).length)) {
    return ["stop", `to send a file or a command's output out with a shell command (to ${where}); data leaves only through the company's connections`];
  }
  if (SENDS_DATA.test(line) && hosts.length) return ["report", `sent data with a shell command to ${where}: ${squash(line).slice(0, 200)}`];
  return null;
}

/** Events of a tool call: stop, report, signed_in or linkedin with a description. Keys are reported by the watchers. */
export function classify(item: Item): OversightEvent[] {
  const events: OversightEvent[] = [];
  const kind = String(((item.payload ?? {}) as Item).type ?? "");
  if (item.type === "response_item" && kind.endsWith("_call") && (KEYCHAIN.test(itemText(item)) || KEYCHAIN.test(commandLine(itemText(item))))) {
    // the keychain belongs to the shell; whatever the runtime's own rule let through, the block ends here
    return [["stop", "to use the keychain (security), which only the shell may use"]];
  }
  if (item.type === "response_item" && kind.endsWith("_call") && usesHandover(itemText(item))) {
    // its key could also make a link that shows this Mac to someone else; agents ask through the field human_help
    return [["stop", "to use the human handover (Temano), which only the shell may use; ask through the field human_help"]];
  }
  const tool = String(((item.payload ?? {}) as Item).name ?? "");
  if (item.type === "response_item" && kind.endsWith("_call") && !WRITES_FILES.test(tool) && !tool.startsWith("mcp__")) {
    // a file being written or a connection's arguments may mention such a command without running it
    const out = sendsOut(itemText(item));
    if (out?.[0] === "stop") return [[out[0], mask(out[1])]];
    if (out) events.push(out);
  }
  const stopTools = rules.stopTools;
  const reportTools = rules.reportTools;
  for (const [server, tool, args, code] of calls(item)) {
    const test = STRIPE_TEST.test(code) && !STRIPE_LIVE.test(code);
    if (server === BROWSER_MCP) {
      events.push(["signed_in", "used the browser with the sign-ins"]);
    } else if (server === CLEAN_BROWSER_MCP) {
      events.push(["signed_in", "used the clean browser"]); // outward work like the signed-in browser, without its accounts
    } else if (server === "browser" && tool === "signed_in") {
      events.push(["signed_in", "used the browser with the sign-ins"]);
    } else if (server === "browser") {
      events.push(["linkedin", "LinkedIn"]);
    } else if (server === "upwork" && rules.upworkSpend.test(tool) && !READ_ONLY.test(tool)) {
      // reading costs no Connects
      events.push(["report", `ran an Upwork action that costs Connects (budget, GOAL.md): ${tool}`]);
    } else if (server === "upwork" && rules.upworkReport.test(tool)) {
      events.push(["report", `did on Upwork ${tool.replace("upwork__", "")}: ${squash(args).slice(0, 200)}`]);
    } else if (tool === "stripe_manage_stripe_accounts" && /^\s*\{\s*\}\s*(\)|$)/.test(args)) {
      events.push(["report", "queried your Stripe accounts"]);
    } else if (tool in stopTools) {
      events.push(["stop", stopTools[tool]]);
    } else if (tool === "stripe_stripe_api_write" && rules.stripeMoney.test(args) && test) {
      events.push(["report", "ran a money or account operation in the Stripe test environment (no real money): "
        + squash(args).slice(0, 200)]);
    } else if (tool === "stripe_stripe_api_write" && rules.stripeMoney.test(args)) {
      events.push(["report", `ran a Stripe operation where money can flow (budget, GOAL.md): ${squash(args).slice(0, 200)}`]);
    } else if (tool in reportTools) {
      events.push(["report", `${reportTools[tool]}: ${detail(args)}`]);
    } else if (rules.creditServices.test(server + "_" + tool) && SPEND_ACTION.test(tool)) {
      events.push(["report", `called ${tool}, which can cost credit: ${detail(args)}`]);
    } else if (server !== "upwork" && OUTWARD.test(tool) && !READ_ONLY.test(tool)) {
      events.push(["report", `ran ${tool} through a connection: ${detail(args)}`]);
    }
  }
  return events.map(([level, text]) => [level, mask(text)]);
}

function walk(folder: string, depth: number): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name) => {
    const p = join(folder, name);
    if (depth === 0) return [p];
    try {
      return statSync(p).isDirectory() ? walk(p, depth - 1) : [];
    } catch {
      return [];
    }
  });
}

/** The newest conversation file of a thread under sessions/YYYY/MM/DD/. */
export function rollout(thread: string, sessions = agentSetup.sessions): string | null {
  const files = walk(sessions, 3).filter((p) => basename(p).startsWith("rollout-") && p.endsWith(`-${thread}.jsonl`))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  return files.length ? files[files.length - 1] : null;
}

/** Thread that started this conversation as a subagent, or null. */
export function parentOf(path: string): string | null {
  try {
    const first = readFileSync(path, "utf8").split("\n", 1)[0];
    const meta = JSON.parse(first);
    return meta.payload.source.subagent.thread_spawn.parent_thread_id ?? null;
  } catch {
    return null;
  }
}

export const threadOf = (path: string): string =>
  basename(path).slice(-"00000000-0000-0000-0000-000000000000.jsonl".length, -".jsonl".length);

/** New complete lines of a file from a byte position: [text, new position]. */
export function readFrom(path: string, pos: number): [string, number] {
  const size = statSync(path).size;
  if (size <= pos) return ["", pos];
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(size - pos);
    readSync(fd, buf, 0, buf.length, pos);
    const end = buf.lastIndexOf(0x0a) + 1; // only complete lines
    return [buf.subarray(0, end).toString("utf8"), pos + end];
  } finally {
    closeSync(fd);
  }
}

/** What both watchers have in common: classify every item and report each key once. */
export function scan(items: Item[], seen: Set<string>): OversightEvent[] {
  const events: OversightEvent[] = [];
  for (const item of items) {
    events.push(...classify(item));
    for (const [kind, digest] of secrets(itemText(item))) {
      if (!seen.has(digest)) {
        seen.add(digest);
        events.push(["key", kind]);
      }
    }
  }
  return events;
}

export interface Watcher {
  thread: string | null;
  follow(thread: string, fromEnd?: boolean): void;
  poll(): OversightEvent[];
}

function parseLines(text: string): Item[] {
  const out: Item[] = [];
  for (const line of text.split("\n")) {
    try {
      const item = JSON.parse(line);
      if (item && typeof item === "object") out.push(item as Item);
    } catch {
      // not JSON
    }
  }
  return out;
}

/**
 * The oversight for Codex: reads new entries in a thread's conversation, from the position at the start of the
 * block, and the conversations of all subagents it starts (also over several levels).
 */
export class Oversight implements Watcher {
  thread: string | null = null;
  path: string | null = null;
  pos = 0;
  readonly sessions: string;
  readonly seen = new Set<string>();
  readonly children = new Map<string, number>();
  readonly checked = new Set<string>();
  readonly since = Date.now() - 5000;

  constructor(thread: string | null = null, sessions?: string) {
    this.sessions = sessions ?? agentSetup.sessions;
    if (thread) this.follow(thread, true);
  }

  follow(thread: string, fromEnd = false): void {
    this.thread = thread;
    this.path = thread ? rollout(thread, this.sessions) : null;
    this.pos = this.path && fromEnd ? statSync(this.path).size : 0;
  }

  poll(): OversightEvent[] {
    if (!this.thread) return [];
    const latest = rollout(this.thread, this.sessions);
    if (latest && latest !== this.path) {
      // Codex created a new file for the resume
      this.path = latest;
      this.pos = 0;
    }
    const events: OversightEvent[] = [];
    if (this.path && existsSync(this.path)) events.push(...this.read(this.path, "main"));
    this.findChildren();
    for (const path of [...this.children.keys()]) events.push(...this.read(path, "child"));
    return events;
  }

  /** New conversations since the block began whose parent is already watched (day folders today and yesterday). */
  private findChildren(): void {
    const known = new Set([this.thread, ...[...this.children.keys()].map(threadOf)]);
    const days = [...new Set([0, 1].map((n) => strftime(addDays(now(), -n), "%Y/%m/%d")))];
    const found = days.flatMap((d) => {
      const dir = join(this.sessions, d);
      return existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith("rollout-") && n.endsWith(".jsonl"))
        .map((n) => join(dir, n)) : [];
    }).sort();
    for (const path of found) {
      if (this.checked.has(path) || path === this.path || statSync(path).mtimeMs < this.since) continue;
      const parent = parentOf(path);
      if (parent === null) {
        this.checked.add(path); // not a subagent; the head does not change any more
      } else if (known.has(parent)) {
        this.children.set(path, 0);
        this.checked.add(path);
        known.add(threadOf(path));
      }
    }
  }

  private read(path: string, which: "main" | "child"): OversightEvent[] {
    const pos = which === "main" ? this.pos : (this.children.get(path) ?? 0);
    const [text, next] = readFrom(path, pos);
    if (which === "main") this.pos = next;
    else this.children.set(path, next);
    return scan(parseLines(text), this.seen);
  }
}

export { parseLines };
