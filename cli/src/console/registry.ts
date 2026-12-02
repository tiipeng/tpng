/**
 * The founder's commands, one list for both ways of working: inside the console (`tpng`, then /command) and on their
 * own (`tpng command ...`). A command gets its words and a context to print to.
 */

export type Group = "Company" | "Your work" | "Settings" | "Tools" | "Info";
export const GROUPS: Group[] = ["Company", "Your work", "Settings", "Tools", "Info"];

export interface Ctx {
  print(line: string): void;
  /** True inside the console. */
  interactive: boolean;
  /** Opens a text in the founder's editor and returns the edited text, or null if nothing changed or it failed. */
  edit(text: string, name: string): Promise<string | null>;
}

export interface Command {
  name: string;
  group: Group;
  usage: string;
  help: string;
  aliases?: string[];
  run(args: string[], ctx: Ctx): Promise<number> | number;
}

const all: Command[] = [];

export function define(c: Command): void {
  all.push(c);
}

export const commands = (): Command[] => all;

export const findCommand = (name: string): Command | undefined =>
  all.find((c) => c.name === name || (c.aliases ?? []).includes(name));

/** The help, grouped; with a word only the commands that mention it. */
export function helpText(filter?: string): string {
  const f = filter?.toLowerCase();
  const lines: string[] = [];
  for (const g of GROUPS) {
    const own = all.filter((c) => c.group === g && (!f || `${c.name} ${c.usage} ${c.help}`.toLowerCase().includes(f)));
    if (!own.length) continue;
    lines.push("", g);
    for (const c of own) lines.push(`  ${("/" + c.usage).padEnd(40)} ${c.help}`);
  }
  return lines.length ? lines.slice(1).join("\n") : `No command mentions "${filter}".`;
}

/** Words of a command line; "quoted parts" stay together. */
export function words(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}
