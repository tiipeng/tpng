import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { siteCheck } from "./site-check.js";

describe("page check", () => {
  let site: string;

  beforeEach(() => {
    site = mkdtempSync(join(tmpdir(), "avs-site-check-"));
    mkdirSync(join(site, "de"));
    writeFileSync(join(site, "imprint.html"), "<html><body>Imprint</body></html>");
    writeFileSync(join(site, "de", "index.html"), "<html><body>Start</body></html>");
  });

  afterEach(() => rmSync(site, { recursive: true, force: true }));

  it("follows links without an ending the way Pages serves them", () => {
    writeFileSync(join(site, "index.html"),
      '<html><body><a href="/imprint">Imprint</a><a href="/imprint.html#top">Imprint</a><a href="/de/">DE</a><a href="/de">DE</a></body></html>');
    const r = siteCheck(site);
    expect(r.ok, r.output).toBe(true);
  });

  it("still finds links whose page does not exist", () => {
    writeFileSync(join(site, "index.html"), '<html><body><a href="/privacy">Privacy</a><a href="/terms.html">Terms</a></body></html>');
    const r = siteCheck(site);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("index.html → /privacy");
    expect(r.output).toContain("index.html → /terms.html");
  });
});
