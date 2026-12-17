import { createContext, useContext } from "react";
import type { CeoFile, OpenedFile, Person, Situation, UnitFile } from "./types.js";

export type View = "home" | "ceo" | "team" | "flow" | "work" | "money" | "connections" | "settings";

/** A form that is open: the reply to a request for the founder, or a text the founder changes. */
export type Sheet =
  | { kind: "done"; id: string; version?: string; title?: string; to?: string; text: string; image: string | null; selection?: symbol }
  | { kind: "project"; id: string; title: string; text: string; folder: string; existing: boolean }
  | { kind: "goal"; id: string; goal: string; measured_by: string }
  | { kind: "newrole"; id: string; title: string; person: string; text: string; fields: string[] }
  | { kind: "role" | "doc" | "limit"; id: string | number; text: string; label: string; lang?: boolean; what?: string; remove?: boolean;
    sure?: boolean; nr?: number | null; old?: string };

/** What the founder writes to the people on a project, who they are, and the company (Situation.folder) it was begun in. */
export interface ProjectNote { to: Pick<Person, "id" | "name" | "title">[]; text: string; keep: boolean; pending?: boolean; company?: string | null }

export type PushState = "checking" | "unsupported" | "insecure" | "on" | "off";

/** The company's browser is open; with a request of the team it is handed back to whoever asked. */
export interface OpenBrowser { request?: string; page?: string; reason?: string; from?: string }

/** Everything the screens read and do; App holds it. */
export interface Ui {
  situation: Situation;
  view: View;
  go(view: View): void;
  sel: string | null;
  choose(id: string | null): void;
  open: Record<string, boolean>;
  toggleOpen(key: string): void;
  /** Answers set aside when the founder opens another card in this tab. */
  otherAnswers: Extract<Sheet, { kind: "done" }>[];
  setOtherAnswers(change: (current: Ui["otherAnswers"]) => Ui["otherAnswers"]): void;
  sheet: Sheet | null;
  setSheet(sheet: Sheet | null | ((current: Sheet | null) => Sheet | null)): void;
  files: Record<string, UnitFile | CeoFile>;
  loadFile(id: string, fresh?: boolean): Promise<void>;
  openFile(ref: string): void;
  /** Shows a long text over the whole screen. */
  showText(title: string, text: string): void;
  file: OpenedFile | null;
  post(path: string, data?: unknown): Promise<boolean>;
  /** Reads the situation again now, not only at the next refresh. */
  refresh(): Promise<void>;
  push: PushState;
  setPush(push: PushState): void;
  tick: number;
  board: boolean;
  setBoard(open: boolean): void;
  draft: string;
  setDraft(text: string | ((now: string) => string)): void;
  /** What the palette sent the CEO and HQ did not confirm; only in this page, until the founder takes it up or drops it. */
  unconfirmed: string[];
  setUnconfirmed(change: (now: string[]) => string[]): void;
  /** The notes the founder is writing, by the project's folder and name; each stays until HQ confirmed it. */
  notes: Record<string, ProjectNote | undefined>;
  setNotes(change: (now: Ui["notes"]) => Ui["notes"]): void;
  /** Opens the CEO's welcome and the tour again. */
  showWelcome(): void;
  /** Opens a person's page as a sheet over the current view. */
  openPerson(id: string): void;
  /** Opens the search and command palette. */
  openPalette(): void;
  /** Asks the founder whether to pause everything. */
  askPause(): void;
  browser: OpenBrowser | null;
  openBrowser(b: OpenBrowser | null): void;
}

export const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("useUi outside of the app");
  return ui;
}

/** Why nobody can work, whatever the state files still say, or null; resuming a paused company alone does not change it. */
export const standstill = (L: Situation): string | null =>
  L.service_down ? "The company service is not responding." : L.signed_out ? "No AI is signed in yet" : null;

/**
 * HQ's answer as the views show it. While nobody can work, a block, a new order or the fallback may still be in the state
 * files: then nobody is at work or about to start, and each person's state says why, as the server has it in a pause.
 */
export function atRest(L: Situation): Situation {
  // short enough for a person's card; the whole sentence is in the line at the top
  const why = L.service_down ? "Service issue" : standstill(L) ?? (L.paused ? "paused" : null);
  if (!why) return L;
  return { ...L, fallback: { ...L.fallback, active: false }, team: L.team.map((p) => ({ ...p, working: false })),
    tasks: L.tasks.map((k) => (k.active ? { ...k, now: { kind: "off", text: why } } : k)) };
}

export const VIEWS: View[] = ["home", "ceo", "team", "flow", "work", "money", "connections", "settings"];
/** The views under the Company tab: Team, Flow and Money. */
export const COMPANY: View[] = ["team", "flow", "money"];
/** The views' earlier names, so old links and bookmarks still land. */
const EARLIER: Record<string, View> = { today: "home", means: "settings", usage: "money" };
export const viewOf = (hash: string): View => {
  const name = hash.slice(1).split("/")[0];
  return VIEWS.find((v) => v === name) ?? EARLIER[name] ?? "home";
};
/** The person whose sheet is open over a view ("#home/@<id>"), or null; "#team/<id>" is the earlier way and still opens it. */
export const personOf = (hash: string): string | null => (/^#\w+\/@([\w-]+)$/.exec(hash) ?? /^#team\/([\w-]+)$/.exec(hash))?.[1] ?? null;
