import { createContext, useContext } from "react";
import type { CeoFile, OpenedFile, Situation, UnitFile } from "./types.js";

export type View = "home" | "ceo" | "team" | "flow" | "work" | "money" | "connections" | "settings";

/** A form that is open: the reply to a request for the founder, or a text the founder changes. */
export type Sheet =
  | { kind: "done"; id: string; text: string; image: string | null }
  | { kind: "project"; id: string; title: string; text: string; folder: string; existing: boolean }
  | { kind: "goal"; id: string; goal: string; measured_by: string }
  | { kind: "newrole"; id: string; title: string; person: string; text: string; fields: string[] }
  | { kind: "role" | "doc" | "limit"; id: string | number; text: string; label: string; lang?: boolean; what?: string; remove?: boolean;
    sure?: boolean; nr?: number | null; old?: string };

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
  sheet: Sheet | null;
  setSheet(sheet: Sheet | null): void;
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
  setDraft(text: string): void;
  /** Opens the CEO's welcome and the tour again. */
  showWelcome(): void;
  /** Opens a person's page in Team. */
  openPerson(id: string): void;
  /** Opens the search and command palette. */
  openPalette(): void;
  browser: OpenBrowser | null;
  openBrowser(b: OpenBrowser | null): void;
}

export const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("useUi outside of the app");
  return ui;
}

export const VIEWS: View[] = ["home", "ceo", "team", "flow", "work", "money", "connections", "settings"];
/** The views' earlier names, so old links and bookmarks still land. */
const EARLIER: Record<string, View> = { today: "home", means: "settings", usage: "money" };
export const viewOf = (hash: string): View => {
  const name = hash.slice(1).split("/")[0];
  return VIEWS.find((v) => v === name) ?? EARLIER[name] ?? "home";
};
/** The person a "#team/<id>" link opens, or null. */
export const personOf = (hash: string): string | null => (/^#team\/([\w-]+)$/.exec(hash)?.[1] ?? null);
