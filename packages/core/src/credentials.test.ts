import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials, secretsFolder, secretStore } from "./credentials.js";

describe("secrets off a Mac", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tpng-secrets-"));
    vi.stubEnv("TPNG_SECRETS", "files");
    vi.stubEnv("TPNG_SECRETS_DIR", join(dir, "secrets"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("the store is chosen by TPNG_SECRETS, else by the system", () => {
    expect(secretStore()).toBe("files");
    vi.stubEnv("TPNG_SECRETS", "");
    expect(secretStore()).toBe(process.platform === "darwin" ? "keychain" : "files");
  });

  it("keeps each entry in a file only its owner can read", () => {
    expect(credentials.get("resend")).toBeNull();
    expect(credentials.has("resend")).toBe(false);
    expect(credentials.store("resend", "  value-1 \n")).toBe(true);
    expect(credentials.get("resend")).toBe("value-1");
    expect(credentials.has("resend")).toBe(true);
    const file = join(secretsFolder(), credentials.entry("resend"));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(secretsFolder()).mode & 0o777).toBe(0o700);
    expect(credentials.store("resend", "value-2")).toBe(true);
    expect(credentials.get("resend")).toBe("value-2");
    expect(readdirSync(secretsFolder())).toEqual([credentials.entry("resend")]);
  });

  it("finds an entry under its old name and a project's key by its full name", () => {
    expect(credentials.storeAs(credentials.entry("zentrale"), "old")).toBe(true);
    expect(credentials.get("hq")).toBe("old");
    expect(credentials.has("hq")).toBe(true);
    expect(credentials.storeAs("shop-stripe", "sk")).toBe(true);
    expect(credentials.exists("shop-stripe")).toBe(true);
    expect(credentials.read("shop-stripe")).toBe("sk");
    expect(credentials.keychain("shop-stripe", "anyone")).toBe("sk");
  });

  it("refuses names that would leave the folder", () => {
    expect(credentials.storeAs("../escape", "x")).toBe(false);
    expect(credentials.storeError).toContain("not a valid entry name");
    expect(credentials.read("../escape")).toBeNull();
    expect(credentials.setupHint("resend")).toContain("tpng key resend");
  });
});
