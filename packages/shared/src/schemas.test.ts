import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ceoAnswerSchema, configFiles, founderFiles, frameAnswerSchema, maintenanceAnswerSchema, stateSchema, unitsAnswerSchema,
  type JsonSchema,
} from "./index.js";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

function objects(s: unknown): JsonSchema[] {
  if (!s || typeof s !== "object") return [];
  const node = s as JsonSchema & Record<string, unknown>;
  const own: JsonSchema[] = "properties" in node ? [node] : [];
  return own.concat(Object.values(node).flatMap(objects));
}

describe("agent answer schemas", () => {
  const generated: Record<string, JsonSchema> = {
    "ceo.schema.json": ceoAnswerSchema(),
    "units.schema.json": unitsAnswerSchema(),
    "frame.schema.json": frameAnswerSchema(),
    "maintenance.schema.json": maintenanceAnswerSchema(),
  };

  it("are strict, otherwise the model rejects the format", () => {
    for (const schema of Object.values(generated)) {
      for (const o of objects(schema)) {
        expect([...(o.required ?? [])].sort()).toEqual(Object.keys(o.properties ?? {}).sort());
        expect(o.additionalProperties).toBe(false);
      }
    }
  });

  it("only the CEO can name an invitation or attach files", () => {
    const ceo = generated["ceo.schema.json"].properties!;
    const units = generated["units.schema.json"].properties!;
    expect(ceo.mails.items!.properties!.invitation.required).toEqual(["url", "passage"]);
    expect(units.mails.items!.properties).not.toHaveProperty("invitation");
    expect(ceo.mails.items!.properties).toHaveProperty("attachments");
    expect(units.mails.items!.properties).not.toHaveProperty("attachments");
    expect(ceo.orders.items!.required).toContain("done_when");
  });
});

function files(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** Problems found when parsing an installation; the old layout (firma/, queue/) is read as well. */
function problems(home: string, founder: string): string[] {
  const out: string[] = [];
  const config = existsSync(join(home, "config")) ? join(home, "config") : join(home, "firma");
  const state = existsSync(join(home, "state")) ? join(home, "state") : join(home, "queue");
  const check = (path: string, schema: { safeParse(d: unknown): { success: boolean; error?: unknown } }, data: unknown) => {
    const r = schema.safeParse(data);
    if (!r.success) out.push(`${path}: ${String(r.error)}`);
  };
  for (const [name, schema] of Object.entries(configFiles)) {
    const path = join(config, name);
    if (existsSync(path)) check(path, schema, JSON.parse(readFileSync(path, "utf8")));
    else out.push(`${path} is missing`);
  }
  for (const [name, schema] of Object.entries(founderFiles)) {
    const path = join(founder, name);
    if (existsSync(path)) check(path, schema, JSON.parse(readFileSync(path, "utf8")));
  }
  for (const path of files(state)) {
    const rel = relative(state, path);
    const schema = stateSchema(rel);
    if (!schema) continue;
    const text = readFileSync(path, "utf8");
    if (rel.endsWith(".jsonl")) {
      text.split("\n").filter((l) => l.trim()).forEach((l, i) => check(`${rel}:${i + 1}`, schema, JSON.parse(l)));
    } else {
      check(rel, schema, JSON.parse(text));
    }
  }
  return out;
}

describe("installation files", () => {
  it("the example company parses without errors", () => {
    expect(problems(join(repo, "example"), join(repo, "example", "founder"))).toEqual([]);
  });

  // A copy of a real installation: AVS_PARSE_COPY=<folder with company/ and founder/> npm test
  const copy = process.env.AVS_PARSE_COPY;
  it.skipIf(!copy)("a copy of a real installation parses without errors", () => {
    const found = problems(join(copy!, "company"), join(copy!, "founder"));
    expect(found).toEqual([]);
    expect(files(join(copy!, "company")).length).toBeGreaterThan(10);
  });
});
