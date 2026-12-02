import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";

/**
 * The questions of tpng start and tpng setup. A choice is picked with the arrow keys (or its number) and Enter, so a
 * newcomer types only what nobody can choose for them: a name, what the product is. Tests answer through a scripted
 * prompter instead of a terminal.
 */

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface Prompter {
  /** Free text. initial is taken on Enter; example is only shown; optional allows an empty answer. */
  text(question: string, o?: { initial?: string; example?: string; optional?: boolean }): Promise<string>;
  /** One of the choices; Enter takes the marked one, which starts at initial. */
  select<T extends string>(question: string, choices: Choice<T>[], initial?: T): Promise<T>;
  /** Yes or no; Enter takes initial. */
  confirm(question: string, initial?: boolean): Promise<boolean>;
}

const ESC = "\x1b[";
const style = { bold: (s: string) => `${ESC}1m${s}${ESC}22m`, dim: (s: string) => `${ESC}2m${s}${ESC}22m`,
  accent: (s: string) => `${ESC}36m${s}${ESC}39m`, done: (s: string) => `${ESC}32m${s}${ESC}39m` };
const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length;

function quit(): never {
  process.stdout.write(`${ESC}?25h\n`);
  process.exit(130);
}

/** The prompter of a real terminal. */
export function terminalPrompter(input = process.stdin, out = process.stdout): Prompter {
  const line = async (prompt: string): Promise<string> => {
    const rl = createInterface({ input, output: out });
    rl.on("SIGINT", quit);
    try {
      return (await rl.question(prompt)).trim();
    } finally {
      rl.close();
    }
  };
  const answered = (question: string, answer: string) => out.write(`${style.done("✓")} ${question} ${style.accent(answer)}\n`);

  return {
    async text(question, o = {}) {
      const hint = o.initial ? style.dim(` (${o.initial})`) : o.example ? style.dim(` (for example: ${o.example})`) : o.optional ? style.dim(" (Enter to skip)") : "";
      for (;;) {
        const a = (await line(`${style.bold("?")} ${question}${hint} `)) || o.initial || "";
        if (a || o.optional) return a;
        out.write(style.dim("  This one needs an answer.\n"));
      }
    },

    async confirm(question, initial = true) {
      for (;;) {
        const a = (await line(`${style.bold("?")} ${question} ${style.dim(initial ? "(Y/n)" : "(y/N)")} `)).toLowerCase();
        if (!a) return initial;
        if (["y", "yes", "j", "ja"].includes(a)) return true;
        if (["n", "no", "nein"].includes(a)) return false;
      }
    },

    select(question, choices, initial) {
      return new Promise((done) => {
        let at = Math.max(0, choices.findIndex((c) => c.value === initial));
        let rows = 0;
        const width = () => out.columns || 80;
        const clear = () => {
          if (rows) out.write(`${ESC}${rows}A\r${ESC}0J`);
        };
        const draw = () => {
          clear();
          const lines = [`${style.bold("?")} ${question} ${style.dim("(↑↓ and Enter)")}`, ...choices.map((c, k) => {
            const text = `${k + 1}. ${c.label}${c.hint ? style.dim(`  ${c.hint}`) : ""}`;
            return k === at ? style.accent(`❯ ${text}`) : `  ${text}`;
          })];
          out.write(lines.join("\n") + "\n");
          rows = lines.reduce((n, l) => n + Math.max(1, Math.ceil(visible(l) / width())), 0);
        };
        const wasRaw = Boolean(input.isRaw);
        const finish = () => {
          input.off("keypress", onKey);
          input.setRawMode(wasRaw);
          input.pause();
          out.write(`${ESC}?25h`);
        };
        const onKey = (s: string | undefined, key: { name?: string; ctrl?: boolean } | undefined) => {
          if (key?.ctrl && key.name === "c") {
            finish();
            quit();
          }
          if (key?.name === "up" || key?.name === "k") at = (at - 1 + choices.length) % choices.length;
          else if (key?.name === "down" || key?.name === "j" || key?.name === "tab") at = (at + 1) % choices.length;
          else if (s && /^[1-9]$/.test(s) && Number(s) <= choices.length) at = Number(s) - 1;
          else if (key?.name === "return" || key?.name === "enter") {
            finish();
            clear();
            answered(question, choices[at].label);
            done(choices[at].value);
            return;
          } else return;
          draw();
        };
        emitKeypressEvents(input);
        input.setRawMode(true);
        input.resume();
        out.write(`${ESC}?25l`);
        input.on("keypress", onKey);
        draw();
      });
    },
  };
}

/**
 * A prompter that answers from a list, for tests: each answer is taken in turn (a value for a choice, "y"/"n" for a
 * question); an empty or missing answer takes what Enter would take. The questions asked are kept in asked.
 */
export function scriptedPrompter(answers: string[]): Prompter & { asked: string[] } {
  const asked: string[] = [];
  const next = (q: string) => {
    asked.push(q);
    return answers.shift() ?? "";
  };
  return {
    asked,
    async text(q, o = {}) {
      return next(q) || o.initial || "";
    },
    async confirm(q, initial = true) {
      const a = next(q);
      return a ? a === "y" : initial;
    },
    async select(q, choices, initial) {
      const a = next(q);
      const hit = choices.find((c) => c.value === a);
      return hit ? hit.value : initial ?? choices[0].value;
    },
  };
}

/** Reads one line from the terminal without showing it; Ctrl-C ends tpng. */
export function hiddenLine(input = process.stdin, out = process.stdout): Promise<string> {
  return new Promise((done) => {
    let value = "";
    const raw = input.isTTY ? input.isRaw : false;
    if (input.isTTY) input.setRawMode(true);
    input.resume();
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\u0003") quit();
        if (ch === "\r" || ch === "\n") {
          input.off("data", onData);
          if (input.isTTY) input.setRawMode(raw);
          input.pause();
          out.write("\n");
          return done(value);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    input.on("data", onData);
  });
}
