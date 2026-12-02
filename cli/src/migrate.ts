import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { expandHome, folder, instance, now, paths, strftime } from "@avs/core";
import { instanceConfig } from "@avs/shared";

/**
 * tpng migrate: moves an installation of the Python shell to the names of this code. A dry run (the default) only says
 * what would happen; --apply does it. Every file whose content changes is copied into backups/migration-<time>/
 * first, next to a list of every step (manifest.json). Running it again does nothing.
 *
 * Old names stay usable as links (bereiche/vertrieb leads to units/sales), so paths in old notes, logs and messages
 * keep working.
 */

/** Folders in the company folder (AVS_HOME). */
export const HOME_FOLDERS: [string, string][] = [["firma", "config"], ["queue", "state"], ["runs", "logs"], ["geschichte", "history"]];
/** Folders under the installation root, by their key in instance.json. */
export const ROOT_FOLDERS: Record<string, [string, string]> = {
  units: ["bereiche", "units"], data: ["daten", "data"], backups: ["sicherung", "backups"], archive: ["archiv", "archive"],
};
/** Unit keys. */
export const UNIT_KEYS: Record<string, string> = {
  vertrieb: "sales", produkt: "product", pruefung: "review", recht: "finance", recherche: "research", anforderungen: "requirements",
};
export const LOG_FILES: [string, string][] = [["loop.log", "service.log"], ["project_pages.log", "project-pages.log"], ["zentrale-tunnel.log", "hq-tunnel.log"]];
export const TOOLS_FOLDER: [string, string] = ["firma", "company"];
export const PUBLIC_FOLDER: [string, string] = ["oeffentlich", "public"];
/** Fields in state files whose value may be a unit key. */
const UNIT_FIELDS = new Set(["source", "to", "who", "plan_for", "unit", "builder"]);
/** State that is not about units, or too large to rewrite. */
const SKIP_STATE = new Set(["mailbox", "post_images", "daily_overview", "ceo_plan_history.jsonl"]);

export interface Step {
  kind: "rename" | "edit" | "link" | "project";
  path: string;
  detail: string;
}

export class Conflict extends Error {}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Where the installation is; tests point it at a folder of their own. */
export const where = {
  home: (): string => paths.home,
  root: (): string => paths.root,
  /** The folder with the company's projects (for public/), from instance.json; null if there is none. */
  projects: (): string | null => null,
};

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const exists = (p: string) => existsSync(p) || isLink(p);
const linksTo = (link: string, target: string) => isLink(link) && resolve(dirname(link), readlinkSync(link)) === resolve(target);

/** A JSON text with the change; keeps the formatting where a plain replacement gives the same result. */
export function rewriteJson(text: string, change: (v: Json) => Json, tokens: [string, string][]): string {
  const before = JSON.parse(text) as Json;
  const after = change(structuredClone(before));
  if (JSON.stringify(after) === JSON.stringify(before)) return text;
  let candidate = text;
  for (const [a, b] of tokens) candidate = candidate.split(a).join(b);
  try {
    if (JSON.stringify(JSON.parse(candidate)) === JSON.stringify(after)) return candidate;
  } catch {
    // the replacement broke something: write it anew
  }
  const indent = /^\{\n( +)"/.exec(text)?.[1].length ?? 0;
  return JSON.stringify(after, null, indent || undefined) + (text.endsWith("\n") ? "\n" : "");
}

/** Unit keys in the fields that name a unit, everywhere in a value. */
export function renameUnitValues(v: Json): Json {
  if (Array.isArray(v)) return v.map(renameUnitValues);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, UNIT_FIELDS.has(k) && typeof x === "string" && x in UNIT_KEYS
      ? UNIT_KEYS[x] : renameUnitValues(x)]));
  }
  return v;
}

/** An object's keys renamed, in the same order. */
const renameKeys = (o: { [k: string]: Json }): { [k: string]: Json } =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [UNIT_KEYS[k] ?? k, v]));

const keyTokens = Object.entries(UNIT_KEYS).map(([a, b]) => [`"${a}":`, `"${b}":`] as [string, string]);
const valueTokens = (field: string) => Object.entries(UNIT_KEYS).flatMap(([a, b]) =>
  [[`"${field}": "${a}"`, `"${field}": "${b}"`], [`"${field}":"${a}"`, `"${field}":"${b}"`]] as [string, string][]);
const unitValueTokens = [...UNIT_FIELDS].flatMap(valueTokens);

/**
 * The migration. apply=false only lists the steps (renames are imagined so later steps see the new names); apply=true
 * first checks the whole list, then carries it out in the same order. Throws Conflict before changing anything if an
 * old and a new name both exist.
 */
export function migrate(apply: boolean): Step[] {
  if (apply) run(false);
  return run(apply);
}

function run(apply: boolean): Step[] {
  const home = where.home();
  const root = where.root();
  const steps: Step[] = [];
  const pending: [string, string][] = []; // renames imagined by a dry run, in order
  const inside = (p: string, folder: string) => p === folder || p.startsWith(folder + "/");
  /** Where a path of the new layout is on disk right now. */
  const at = (p: string): string => {
    for (const [from, to] of [...pending].reverse()) if (inside(p, to)) p = from + p.slice(to.length);
    return p;
  };
  /** Where a path on disk ends up. */
  const after = (p: string): string => {
    for (const [from, to] of pending) if (inside(p, from)) p = to + p.slice(from.length);
    return p;
  };
  const gone = (p: string) => pending.some(([from]) => inside(p, from));
  const present = (p: string) => !gone(p) && exists(at(p));
  /** The names in a folder as they will be. */
  const list = (dir: string): string[] => (present(dir) ? readdirSync(at(dir)).map((n) => basename(after(join(at(dir), n)))).sort() : []);
  const isDir = (p: string) => present(p) && statSync(at(p)).isDirectory();
  const backup = join(root, ROOT_FOLDERS.backups[1], "migration-" + strftime(now(), "%Y%m%d-%H%M%S"));
  const record = (s: Step) => steps.push(s);

  const rename = (from: string, to: string, what: string) => {
    if (!present(from) || linksTo(from, to)) return;
    if (present(to)) throw new Conflict(`${at(from)} and ${at(to)} both exist; move one of them by hand first.`);
    record({ kind: "rename", path: from, detail: `${what}: ${basename(from)} → ${basename(to)}` });
    if (apply) renameSync(from, to);
    else pending.push([from, to]);
  };
  const edit = (path: string, change: (text: string) => string, why: string) => {
    if (!present(path) || !statSync(at(path)).isFile()) return;
    const text = readFileSync(at(path), "utf8");
    const next = change(text);
    if (next === text) return;
    record({ kind: "edit", path, detail: why });
    if (apply) {
      const copy = join(backup, relative(root, path));
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(path, copy);
      writeFileSync(path, next);
    }
  };
  const link = (path: string, target: string, detail = `${basename(path)} leads to ${relative(dirname(path), target)}`) => {
    if (present(path) || !present(target)) return;
    record({ kind: "link", path, detail });
    if (apply) symlinkSync(relative(dirname(path), target), path);
  };

  // 1. the company folder
  for (const [a, b] of HOME_FOLDERS) rename(join(home, a), join(home, b), "company folder");
  const config = join(home, "config");
  const state = join(home, "state");
  const logs = join(home, "logs");

  // 2. folders under the root; instance.json may name them differently
  const instancePath = join(config, "instance.json");
  const folders = (present(instancePath) ? (JSON.parse(readFileSync(at(instancePath), "utf8")) as { folders?: Record<string, string> }).folders : null) ?? {};
  const moves = (key: string) => (folders[key] ?? ROOT_FOLDERS[key][0]) === ROOT_FOLDERS[key][0];
  for (const [key, [a, b]] of Object.entries(ROOT_FOLDERS)) if (moves(key)) rename(join(root, a), join(root, b), "folder");
  edit(instancePath, (text) => rewriteJson(text, (v) => {
    const f = (v as { folders?: Record<string, Json> }).folders;
    for (const [key, [a, b]] of Object.entries(ROOT_FOLDERS)) if (f && f[key] === a) f[key] = b;
    return v;
  }, Object.values(ROOT_FOLDERS).map(([a, b]) => [`"${a}"`, `"${b}"`])), "folder names in instance.json");
  const unitsDir = moves("units") ? join(root, ROOT_FOLDERS.units[1]) : resolve(root, expandHome(folders.units));
  const tools = resolve(root, expandHome(folders.tools ?? "tools"));
  rename(join(tools, TOOLS_FOLDER[0]), join(tools, TOOLS_FOLDER[1]), "company tools");

  // 3. unit keys: role files, state files, memory folders, block logs
  for (const [a, b] of Object.entries(UNIT_KEYS)) {
    rename(join(config, "units", a + ".md"), join(config, "units", b + ".md"), "role file");
    for (const name of list(join(state, "units"))) {
      if (name.startsWith(a + ".") || name.startsWith(a + "_")) rename(join(state, "units", name), join(state, "units", b + name.slice(a.length)), "unit state");
    }
    rename(join(unitsDir, a), join(unitsDir, b), "unit memory");
    rename(join(logs, a), join(logs, b), "unit logs");
  }
  for (const [a, b] of LOG_FILES) rename(join(logs, a), join(logs, b), "log");

  // 4. contents that name units
  edit(join(config, "ceo.json"), (text) => rewriteJson(text, (v) => {
    const c = v as { units?: { [k: string]: Json } };
    if (c.units) {
      c.units = renameKeys(c.units);
      for (const u of Object.values(c.units)) {
        const m = u && typeof u === "object" && !Array.isArray(u) ? u.memory : null;
        const parts = typeof m === "string" ? m.split("/") : [];
        if (parts.length === 2 && parts[0] === ROOT_FOLDERS.units[0]) (u as Record<string, Json>).memory = `${ROOT_FOLDERS.units[1]}/${UNIT_KEYS[parts[1]] ?? parts[1]}`;
      }
    }
    return v;
  }, keyTokens), "unit keys in ceo.json");
  const stateFiles = (dir: string): string[] => list(dir).flatMap((n) => {
    if (SKIP_STATE.has(n)) return [];
    const p = join(dir, n);
    if (isDir(p)) return stateFiles(p);
    return /\.jsonl?$/.test(n) ? [p] : [];
  });
  for (const p of stateFiles(state)) {
    if (p.endsWith(".jsonl")) {
      edit(p, (text) => text.split("\n").map((line) => {
        if (!line.trim()) return line;
        try {
          return rewriteJson(line, renameUnitValues, unitValueTokens);
        } catch {
          return line; // a broken line stays as it is
        }
      }).join("\n"), "unit keys in messages");
    } else {
      const keys = basename(p) === "accesses.json";
      edit(p, (text) => {
        try {
          return rewriteJson(text, (v) => renameUnitValues(keys && v && typeof v === "object" && !Array.isArray(v) ? renameKeys(v) : v),
            [...(keys ? keyTokens : []), ...unitValueTokens]);
        } catch {
          return text;
        }
      }, "unit keys");
    }
  }

  // 5. old names lead to the new ones
  for (const [a, b] of HOME_FOLDERS) link(join(home, a), join(home, b));
  for (const [key, [a, b]] of Object.entries(ROOT_FOLDERS)) if (key !== "units" && moves(key)) link(join(root, a), join(root, b));
  link(join(tools, TOOLS_FOLDER[0]), join(tools, TOOLS_FOLDER[1]));
  const oldUnits = join(root, ROOT_FOLDERS.units[0]);
  if (moves("units") && (!present(oldUnits) || isLinkFolder(oldUnits))) {
    if (!present(oldUnits)) {
      record({ kind: "link", path: oldUnits, detail: `${basename(oldUnits)}/ keeps a link per unit to ${basename(unitsDir)}/` });
      if (apply) mkdirSync(oldUnits);
    }
    for (const name of list(unitsDir).filter((n) => isDir(join(unitsDir, n)))) {
      const old = Object.entries(UNIT_KEYS).find(([, b]) => b === name)?.[0] ?? name;
      const path = join(oldUnits, old);
      if (present(path)) continue;
      record({ kind: "link", path, detail: `${old} leads to ${basename(unitsDir)}/${name}` });
      if (apply) symlinkSync(relative(oldUnits, join(unitsDir, name)), path);
    }
  }

  // 6. the public folder of every company project, committed in its repository
  const projects = where.projects();
  for (const name of projects && existsSync(projects) ? readdirSync(projects).sort() : []) {
    const dir = join(projects as string, name);
    const [a, b] = PUBLIC_FOLDER;
    if (!existsSync(join(dir, a)) || exists(join(dir, b))) continue;
    record({ kind: "project", path: join(dir, a), detail: `${name}: ${a}/ → ${b}/ (commit)` });
    if (!apply) continue;
    if (existsSync(join(dir, ".git"))) {
      const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
      if (git("mv", a, b).status !== 0) renameSync(join(dir, a), join(dir, b));
      git("commit", "-q", "-m", `Rename ${a}/ to ${b}/ (AVS serves project pages from ${b}/)`, "--", a, b);
    } else {
      renameSync(join(dir, a), join(dir, b));
    }
  }

  if (apply && steps.length) {
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, "manifest.json"), JSON.stringify(steps, null, 2) + "\n");
  }
  return steps;
}

/** A folder that holds only links (the old units folder after the migration). */
function isLinkFolder(p: string): boolean {
  try {
    return statSync(p).isDirectory() && readdirSync(p).every((n) => isLink(join(p, n)));
  } catch {
    return false;
  }
}

/** Files in a project that still name the old public folder (they may need a change by hand). */
export function oldPublicMentions(): string[] {
  const projects = where.projects();
  if (!projects || !existsSync(projects)) return [];
  const r = spawnSync("grep", ["-rl", "--exclude-dir=node_modules", "--exclude-dir=.git", PUBLIC_FOLDER[0], projects], { encoding: "utf8" });
  return r.stdout.split("\n").filter(Boolean);
}

/**
 * Before the migration the installation's settings are still in firma/: read them from there, so every command works
 * on an installation of either layout.
 */
export function loadOldInstance(): void {
  const old = join(where.home(), HOME_FOLDERS[0][0], "instance.json");
  if (!existsSync(join(paths.config, "instance.json")) && existsSync(old)) instance.values = instanceConfig.parse(JSON.parse(readFileSync(old, "utf8")));
}

/** A folder of the installation where it is right now: under its old name until the migration moved it. */
export function folderNow(key: string): string {
  const names = ROOT_FOLDERS[key];
  if (names && !instance.values.folders?.[key]) {
    const [a, b] = names;
    if (existsSync(join(where.root(), a)) && !isLink(join(where.root(), a)) && !existsSync(join(where.root(), b))) return join(where.root(), a);
  }
  return folder(key);
}
