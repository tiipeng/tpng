import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { instance } from "./instance.js";
import { paths } from "./paths.js";

// The code is generic: it names no person, machine or account of an installation, and it carries no history
// (decision or milestone numbers, dates). Both belong to the company, not to the product.

const CODE_FOLDERS = ["cli/src", "server/src", "ui/src", "packages"];
const SKIP = new Set(["node_modules", "dist"]);

function sources(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const p = join(folder, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx|js|cjs|css|html|json|md)$/.test(name) && name !== "package-lock.json" ? [p] : [];
  });
}

const self = join(paths.code, "packages", "core", "src", "repository.test.ts");
const files = CODE_FOLDERS.flatMap((f) => sources(join(paths.code, f))).filter((f) => f !== self);

describe("the code", () => {
  it("names no person, machine or account", () => {
    const company = JSON.parse(readFileSync(join(paths.code, "example", "config", "ceo.json"), "utf8"));
    const forbidden = [company.founder, instance.domain, instance.githubAccount, "/Users/",
      ...Object.values(instance.values.folders ?? {})];
    expect(files.length).toBeGreaterThan(10);
    // tests use the invented example company on purpose; the code itself must not name it
    for (const file of files.filter((f) => !/\.test\.tsx?$/.test(f))) {
      const text = readFileSync(file, "utf8");
      for (const value of forbidden) {
        expect(text.includes(value), `${relative(paths.code, file)} names ${value}; that belongs in config/instance.json`)
          .toBe(false);
      }
    }
  });

  it("carries no decision numbers or dates", () => {
    const history = [
      /\b[EM]\d{1,3}\b/, // decision and milestone numbers
      /(?<![\w.-])\d{1,2}\.\d{1,2}\.(?:\d{4})?(?![\w-])/, // 10.11. or 10.11.2026
      /\b202\d-\d{2}-\d{2}\b/, // ISO dates of these years
      /\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* 20\d{2}\b/,
    ];
    for (const file of files) {
      // milestone names like M1 are part of the build plan format (docs/STORIES.md), not decision numbers
      const text = readFileSync(file, "utf8").replace(/(##\s+|milestone |")M\d+\b/g, "$1M");
      for (const pattern of history) {
        const m = pattern.exec(text);
        expect(m, `${relative(paths.code, file)}: "${m?.[0]}" is history; it belongs in history/`).toBeNull();
      }
    }
  });
});
