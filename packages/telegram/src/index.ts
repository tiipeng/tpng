import { appendFileSync, existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { credentials, isoLocal, now, outage, outageOver, paths, sleep } from "@avs/core";

/**
 * The company's Telegram bot: the founder's chat with the CEO.
 *
 * The token is in the keychain (avs-telegram-bot) and is never logged. Only messages from the founder's chat
 * (AVS_TELEGRAM_CHAT) are accepted. The bot itself handles only a few short commands (status, pause, resume, company,
 * Zentrale, post decisions); everything else goes verbatim to the CEO, which understands it itself.
 */

// The founder types these commands; they are accepted in English and in German.
const STATUS_WORDS = /^\/status|\bstatus\b|what'?s up|how is it going|wie ist der stand|was läuft|wie läuft/i;
const PAUSE_WORDS = /^(pause|pausieren|pausiere|stopp|stop|anhalten|halt)[.!]*$/i;
const GO_WORDS = /^(resume|continue|go on|weiter|fortsetzen|mach weiter|weitermachen|los)[.!]*$/i;
const COMPANY_WORDS = /^\/?(firma|company)[.!?]*$/i;
const HQ_WORDS = /^\/?zentrale[.!?]*$/i;
const POST_WORDS = /^(ja|nein|yes|no)\s+(\d{1,4})\b[.,:!]*\s*([\s\S]*)$/i;
/** "yes f3": the founder's decision on an action that waits for approval. */
const APPROVAL_WORDS = /^(ja|nein|yes|no)\s+f(\d{1,4})\b/i;
/** Telegram commands allow no hyphens: /founder_board means the skill founder-board. */
const MENU_SKILLS = /^founder-.*/;

/** What the bot asks the rest of the shell; the service fills it in when a CEO runs. */
export interface BotHandlers {
  statusLines(): string[];
  linkText(): string;
  companyText(): string;
  hasPost(nr: string): boolean;
  postDecision(nr: string, ok: boolean, rest: string): string | Promise<string>;
  /** Decides an approval if it exists; null if there is none with this number. */
  approvalDecision?(nr: string, ok: boolean): Promise<string | null>;
  ceoActive(): boolean;
}

export interface TelegramMessage {
  text: string;
  chat?: { id: number | string };
  reply_to_message?: { message_id?: number; text?: string };
}

type Api = (method: string, params?: Record<string, unknown>, httpTimeout?: number) => Promise<unknown>;

let chain: Promise<unknown> = Promise.resolve();

export const telegram = {
  chat: process.env.AVS_TELEGRAM_CHAT ?? "",
  /** True when this service runs a CEO (AVS_CEO=1). */
  ceo: process.env.AVS_CEO === "1",
  /** The state folder: PAUSE, the offset and the founder's inbox. */
  state: paths.state,
  skills: join(homedir(), ".agents", "skills"),
  handlers: undefined as BotHandlers | undefined,

  token(): string | null {
    return credentials.get("telegram-bot");
  },

  api: (async (method, params = {}, httpTimeout = 30) => {
    const token = telegram.token();
    if (!token) throw new Error(credentials.setupHint("telegram-bot"));
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(params),
        signal: AbortSignal.timeout(httpTimeout * 1000) });
      if (!r.ok) throw Object.assign(new Error("HTTP"), { code: r.status });
      return ((await r.json()) as { result: unknown }).result;
    } catch (e) {
      // error messages can contain the URL and with it the token: pass on only type and reason
      const err = e as { code?: number; name?: string; message?: string };
      // eslint-disable-next-line preserve-caught-error -- the cause can contain the URL and with it the token
      throw new Error(`Telegram ${method} failed: ${err.name ?? "Error"} ${err.code ?? String(err.message ?? "").slice(0, 80)}`);
    }
  }) as Api,

  /** Sends a message to the founder; returns its id, so that an answer can be matched to the question. Messages
   * go out one after another in the order they were sent. */
  send(text: string): Promise<number | null> | number | null {
    if (!telegram.chat) return null;
    const next = chain.then(async () => {
      for (let attempt = 0; ; attempt++) {
        // short network outages must not cost a message
        try {
          const r = (await telegram.api("sendMessage", { chat_id: Number(telegram.chat), text: text.slice(0, 4000) })) as
            { message_id: number };
          return r.message_id;
        } catch (e) {
          if (attempt === 2) throw e;
          await sleep(5 * (attempt + 1));
        }
      }
    });
    chain = next.catch(() => undefined);
    return next;
  },

  /** A file as an attachment to the founder. */
  async sendFile(path: string, caption = ""): Promise<number | null> {
    if (!telegram.chat) return null;
    const form = new FormData();
    form.append("chat_id", telegram.chat);
    form.append("caption", caption.slice(0, 1000));
    form.append("document", new Blob([readFileSync(path)]), basename(path));
    const token = telegram.token();
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: form,
        signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw Object.assign(new Error("HTTP"), { code: r.status });
      return ((await r.json()) as { result: { message_id: number } }).result.message_id;
    } catch (e) {
      const err = e as { code?: number; name?: string; message?: string };
      // eslint-disable-next-line preserve-caught-error -- the cause can contain the URL and with it the token
      throw new Error(`Telegram sendDocument failed: ${err.name ?? "Error"} ${err.code ?? String(err.message ?? "").slice(0, 80)}`);
    }
  },
};

export function statusText(): string {
  const lines = telegram.ceo && telegram.handlers ? telegram.handlers.statusLines() : [];
  if (existsSync(join(telegram.state, "PAUSE"))) lines.unshift("I am paused.");
  return lines.length ? lines.join("\n") : "Nothing to do right now.";
}

/** Telegram command → skill, for example founder_board → founder-board. */
export function skillCommands(): Record<string, string> {
  if (!existsSync(telegram.skills)) return {};
  const out: Record<string, string> = {};
  for (const name of readdirSync(telegram.skills).sort()) {
    if (MENU_SKILLS.test(name) && existsSync(join(telegram.skills, name, "SKILL.md"))) out[name.replaceAll("-", "_")] = name;
  }
  return out;
}

/** /founder_board … becomes $founder-board …: this way the runtime loads the skill reliably. */
export function skillText(text: string): string {
  const m = /^\/([\w-]+)(?=\s|$)/.exec(text);
  const name = m ? skillCommands()[m[1].toLowerCase().replaceAll("-", "_")] : undefined;
  return m && name ? "$" + name + text.slice(m[0].length) : text;
}

/** First sentence of the description in the head of SKILL.md, for the command menu. */
export function description(name: string): string {
  const lines = readFileSync(join(telegram.skills, name, "SKILL.md"), "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("description:")) {
      const parts = [lines[i].slice(lines[i].indexOf(":") + 1).trim().replace(/^[>|-]+/, "").trim()];
      for (const more of lines.slice(i + 1)) {
        if (!more.startsWith(" ") && !more.startsWith("\t")) break;
        parts.push(more.trim());
      }
      return parts.filter(Boolean).join(" ").split(". ")[0].replace(/\.+$/, "").slice(0, 100) || name;
    }
  }
  return name;
}

/** The skills appear in the bot's command menu; commands that are already there stay. */
export async function registerCommands(): Promise<string[]> {
  const skills = skillCommands();
  const current = (await telegram.api("getMyCommands")) as { command: string; description: string }[];
  const menu = current.filter((c) => !(c.command in skills) && !["firma", "zentrale"].includes(c.command));
  if (telegram.ceo) {
    menu.push({ command: "firma", description: "Who works on what, who talked to whom, quota" });
    menu.push({ command: "zentrale", description: "Sign-in link for the Zentrale" });
  }
  for (const [command, name] of Object.entries(skills)) menu.push({ command, description: description(name) });
  await telegram.api("setMyCommands", { commands: menu.slice(0, 100) });
  return menu.slice(0, 100).map((c) => c.command);
}

/** The answer to one message from the founder, or null if it went to the CEO without a reply. */
export async function handle(msg: TelegramMessage): Promise<string | null> {
  const text = msg.text.trim();
  const pause = join(telegram.state, "PAUSE");
  const replyTo = msg.reply_to_message?.message_id;
  const h = telegram.ceo ? telegram.handlers : undefined;
  if (PAUSE_WORDS.test(text)) {
    writeFileSync(pause, `Founder via Telegram: ${text}\n`);
    return "Paused. The CEO and the units stop. Write \"resume\" when it should go on.";
  }
  if (GO_WORDS.test(text) && existsSync(pause)) {
    unlinkSync(pause);
    return "Resumed.";
  }
  if (!replyTo && STATUS_WORDS.test(text) && text.split(/\s+/).length <= 6) return statusText();
  if (h && HQ_WORDS.test(text)) return h.linkText();
  if (h && COMPANY_WORDS.test(text)) return h.companyText();
  const approval = h?.approvalDecision ? APPROVAL_WORDS.exec(text) : null;
  if (h?.approvalDecision && approval) {
    const answer = await h.approvalDecision(approval[2], ["ja", "yes"].includes(approval[1].toLowerCase()));
    if (answer) return answer;
  }
  const post = h ? POST_WORDS.exec(text) : null;
  if (h && post && h.hasPost(post[2])) return h.postDecision(post[2], ["ja", "yes"].includes(post[1].toLowerCase()), post[3]);
  if (telegram.ceo) {
    // With a CEO, the CEO is the conversation partner: everything else goes to it and wakes a block.
    appendFileSync(join(telegram.state, "founder_inbox.jsonl"), JSON.stringify({ time: isoLocal(now()),
      text: skillText(text), in_reply_to: msg.reply_to_message?.text ?? null }) + "\n");
    if (existsSync(pause)) return "The CEO is paused right now. Your message is kept; it reads it as soon as things go on.";
    if (h && !h.ceoActive()) return "The CEO is not active right now. Your message is kept; it reads it as soon as it works.";
    return null; // the founder talks to the CEO directly, without an interim message from the bot
  }
  return "There is no CEO in this installation to read your message.\n\n" + statusText();
}

/** The bot's loop in the service: waits for the token, sets the menu, then reads messages forever. */
export async function pollForever(log: (message: string) => void): Promise<never> {
  let me: { username?: string };
  for (;;) {
    try {
      me = (await telegram.api("getMe")) as { username?: string };
      outageOver("telegram", "Telegram");
      break;
    } catch (e) {
      // no token or no network yet: try again later; a short network gap is normal
      outage("telegram", `Telegram not reachable: ${(e as Error).message}`);
      await sleep(60);
    }
  }
  log(`Telegram bot @${me.username} connected, founder chat ${telegram.chat || "NOT set"}`);
  try {
    log(`Command menu: ${(await registerCommands()).join(", ")}`);
  } catch (e) {
    log(`Command menu not set: ${(e as Error).message}`); // commands work anyway
  }
  const offsetFile = join(telegram.state, "telegram_offset");
  let offset = existsSync(offsetFile) ? Number(readFileSync(offsetFile, "utf8")) : 0;
  for (;;) {
    let updates: { update_id: number; message?: TelegramMessage }[];
    try {
      updates = (await telegram.api("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] }, 70)) as typeof updates;
      outageOver("telegram", "Telegram");
    } catch (e) {
      outage("telegram", `Telegram not reachable: ${(e as Error).message}`); // short network gaps are normal
      await sleep(30);
      continue;
    }
    for (const u of updates) {
      offset = u.update_id + 1;
      writeFileSync(offsetFile, String(offset));
      const msg = u.message;
      if (!msg || String(msg.chat?.id) !== telegram.chat || typeof msg.text !== "string") continue; // foreign chats
      try {
        const reply = await handle(msg);
        // never put sign-in links into the log
        const shown = reply ? reply.split("\n")[0].replace(/([?&]t=)[\w-]+/g, "$1…").slice(0, 80) : "to the CEO";
        log(`Telegram: ${JSON.stringify(msg.text.slice(0, 60))} → ${shown}`);
        if (reply) await telegram.send(reply);
      } catch (e) {
        log(`Telegram message not processed: ${(e as Error).message}`);
      }
    }
  }
}
