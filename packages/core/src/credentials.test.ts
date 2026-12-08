import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials, keychain, masterKeyFile, secretsFolder, secretStore } from "./credentials.js";

describe("tpng's vault", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tpng-secrets-"));
    vi.stubEnv("TPNG_SECRETS", "vault");
    vi.stubEnv("TPNG_SECRETS_DIR", join(dir, "secrets"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const fileOf = (name: string) => join(secretsFolder(), credentials.entry(name));

  it("is the store everywhere, unless an installation keeps the keychain", () => {
    expect(secretStore()).toBe("vault");
    vi.stubEnv("TPNG_SECRETS", "");
    expect(secretStore()).toBe("vault");
    vi.stubEnv("TPNG_SECRETS", "keychain");
    expect(secretStore()).toBe("keychain");
  });

  it("keeps each entry encrypted in a file only its owner can read", () => {
    expect(credentials.get("resend")).toBeNull();
    expect(credentials.has("resend")).toBe(false);
    expect(credentials.store("resend", "  value-1 \n")).toBe(true);
    expect(credentials.get("resend")).toBe("value-1");
    expect(credentials.has("resend")).toBe(true);
    expect(readFileSync(fileOf("resend"), "utf8")).not.toContain("value-1");
    expect(statSync(fileOf("resend")).mode & 0o777).toBe(0o600);
    expect(statSync(secretsFolder()).mode & 0o777).toBe(0o700);
    expect(credentials.store("resend", "value-2")).toBe(true);
    expect(credentials.get("resend")).toBe("value-2");
    expect(readdirSync(secretsFolder())).toEqual([credentials.entry("resend")]);
    expect(credentials.remove("resend")).toBe(true);
    expect(credentials.has("resend")).toBe(false);
    expect(credentials.remove("resend")).toBe(true);
  });

  it("opens an entry only with its master key and under its own name", () => {
    credentials.store("resend", "value-1");
    copyFileSync(fileOf("resend"), fileOf("gumroad"));
    expect(credentials.get("gumroad")).toBeNull();
    vi.stubEnv("TPNG_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    expect(credentials.get("resend")).toBeNull();
    vi.stubEnv("TPNG_MASTER_KEY", "short");
    expect(credentials.store("resend", "x")).toBe(false);
    expect(credentials.storeError).toContain("32 bytes");
  });

  it("makes the master key once, outside the installation, and never a second one over a vault that needs it", () => {
    vi.stubEnv("TPNG_MASTER_KEY", "");
    vi.stubEnv("TPNG_MASTER_KEY_FILE", join(dir, "config", "tpng", "master.key"));
    expect(credentials.get("resend")).toBeNull();
    expect(existsSync(masterKeyFile())).toBe(false);
    expect(credentials.store("resend", "value-1")).toBe(true);
    expect(statSync(masterKeyFile()).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "config", "tpng")).mode & 0o777).toBe(0o700);
    const key = readFileSync(masterKeyFile(), "utf8");
    expect(credentials.store("gumroad", "value-2")).toBe(true);
    expect(readFileSync(masterKeyFile(), "utf8")).toBe(key);
    expect(credentials.get("resend")).toBe("value-1");
    rmSync(masterKeyFile());
    expect(credentials.get("resend")).toBeNull();
    expect(credentials.store("stripe-read", "value-3")).toBe(false);
    expect(credentials.storeError).toContain("missing");
    expect(existsSync(masterKeyFile())).toBe(false);
  });

  it("seals a plain entry from before the vault the first time it is read", () => {
    mkdirSync(secretsFolder(), { recursive: true });
    writeFileSync(fileOf("gumroad"), "plain-token\n", { mode: 0o600 });
    expect(credentials.has("gumroad")).toBe(true);
    expect(credentials.get("gumroad")).toBe("plain-token");
    expect(readFileSync(fileOf("gumroad"), "utf8")).not.toContain("plain-token");
    expect(credentials.get("gumroad")).toBe("plain-token");
  });

  it("moves an entry of the keychain from before the vault into it, and disconnecting deletes both", () => {
    vi.stubEnv("TPNG_SECRETS", "");
    const before = new Map([[credentials.entry("postiz"), "kept-key"]]);
    vi.spyOn(keychain, "present").mockReturnValue(true);
    vi.spyOn(keychain, "read").mockImplementation((s) => before.get(s) ?? null);
    vi.spyOn(keychain, "has").mockImplementation((s) => before.has(s));
    vi.spyOn(keychain, "remove").mockImplementation((s) => before.delete(s) || true);
    expect(credentials.has("postiz")).toBe(true);
    expect(existsSync(fileOf("postiz"))).toBe(false);
    expect(credentials.get("postiz")).toBe("kept-key");
    expect(readFileSync(fileOf("postiz"), "utf8")).not.toContain("kept-key");
    expect(credentials.remove("postiz")).toBe(true);
    expect(credentials.has("postiz")).toBe(false);
    expect(credentials.get("postiz")).toBeNull();
    // a vault-only installation never asks the keychain
    vi.stubEnv("TPNG_SECRETS", "vault");
    before.set(credentials.entry("postiz"), "kept-key");
    expect(credentials.get("postiz")).toBeNull();
    vi.restoreAllMocks();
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
