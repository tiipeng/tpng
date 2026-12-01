import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { credentials } from "./credentials.js";
import { folder, instance } from "./instance.js";
import { paths, resolvePath } from "./paths.js";

describe("place of the installation", () => {
  const stored = instance.values.folders;
  afterEach(() => {
    instance.values.folders = stored;
  });

  it("relative paths are under the installation root", () => {
    expect(resolvePath("data")).toBe(join(paths.root, "data"));
    expect(resolvePath("~/Projects/x")).toBe(join(homedir(), "Projects", "x"));
    expect(resolvePath("/opt/x")).toBe("/opt/x");
  });

  it("folders default to the root and config only names exceptions", () => {
    instance.values.folders = { data: "/other/data" };
    expect(folder("data")).toBe("/other/data");
    expect(folder("units")).toBe(join(paths.root, "units"));
    expect(folder("projects")).toBe(join(homedir(), "Projects"));
  });

  it("personal files live outside the company", () => {
    expect(paths.personal).not.toBe(paths.config);
    expect(paths.personal.startsWith(paths.config)).toBe(false);
  });

  it("without AVS_HOME the example company in the new layout is used", () => {
    if (process.env.AVS_HOME) return;
    expect(paths.home).toBe(join(paths.code, "example"));
    expect(paths.config).toBe(join(paths.code, "example", "config"));
    expect(paths.state).toBe(join(paths.code, "example", "state"));
  });
});

describe("a second installation on the same Mac", () => {
  const stored = instance.values;
  afterEach(() => {
    instance.values = stored;
  });

  it("without a word in instance.json, ports and keychain names stay the defaults", () => {
    instance.values = { ...stored, ports: undefined, keychain_prefix: undefined };
    expect([instance.port("hq"), instance.port("hq_tailnet"), instance.port("project_pages"), instance.port("project_servers_from")])
      .toEqual([8790, 8790, 8793, 8800]);
    expect(credentials.entry("telegram-bot")).toBe("avs-telegram-bot");
    expect(credentials.setupHint("resend")).toContain("-s avs-resend -w");
  });

  it("names its own ports and keychain entries", () => {
    instance.values = { ...stored, ports: { hq: 8890, project_pages: 8893 }, keychain_prefix: "avsfilm-" };
    expect(instance.port("hq")).toBe(8890);
    expect(instance.port("project_pages")).toBe(8893);
    expect(instance.port("hq_tailnet"), "what it does not name stays the default").toBe(8790);
    expect(credentials.entry("telegram-bot")).toBe("avsfilm-telegram-bot");
    expect(credentials.setupHint("resend")).toContain("-s avsfilm-resend -w");
  });
});
