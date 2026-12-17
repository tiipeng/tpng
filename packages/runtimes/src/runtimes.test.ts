import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { credentials, instance, paths } from "@avs/core";
import { agentSetup, browserMcpArgs, closedPaths, closedSkills, CHROME_TOKEN, codexAccount, ensureKeychainRule, GeminiWatch, jsonIn, meansArgs, RUNTIMES, runtimeError, runtimeOf,
  rules, SANDBOX_EXEC, seatbeltProfile, type AgentConfig } from "./index.js";

const saved = { ...codexAccount };
const savedConfig = agentSetup.codexConfig;
afterEach(() => {
  Object.assign(codexAccount, saved);
  agentSetup.codexConfig = savedConfig;
  vi.restoreAllMocks();
});

describe("runtime command", () => {
  it("Claude writes only in working folders and uses schema, model and session", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-runtime-"));
    const schema = join(tmp, "schema.json");
    writeFileSync(schema, '{"type": "object"}');
    const c = { work_folder: join(tmp, "project"), memory: join(tmp, "mem"), more_folders: [], model: "sonnet",
      no_subagents: true, runtime: "claude", connections: {} } as unknown as AgentConfig;
    const cmd = runtimeOf(c).command(c, "sess-9", tmp, "Go", schema, [join(tmp, "extra")]);
    expect(cmd[cmd.length - 1]).toBe("Go");
    expect(cmd[cmd.indexOf("--model") + 1]).toBe("sonnet");
    expect(cmd[cmd.indexOf("--resume") + 1]).toBe("sess-9");
    expect(cmd[cmd.indexOf("--json-schema") + 1]).toBe('{"type": "object"}');
    const dirs = cmd.flatMap((x, i) => (x === "--add-dir" ? [cmd[i + 1]] : []));
    expect(dirs).toContain(join(tmp, "mem"));
    expect(dirs).toContain(join(tmp, "extra"));
    expect(dirs, "the work folder is the process's directory").not.toContain(join(tmp, "project"));
    expect(cmd).toContain("--disallowedTools=Task,Agent");
    const s = JSON.parse(readFileSync(join(tmp, "claude-settings.json"), "utf8"));
    expect(s.sandbox.enabled && !s.sandbox.allowUnsandboxedCommands).toBe(true);
    expect(s.permissions.defaultMode).toBe("acceptEdits");
    expect(s.permissions.deny, "// marks an absolute path in Claude Code's rules").toContain(`Read(/${homedir()}/.ssh/**)`);
    expect(s.sandbox.filesystem.denyRead).toContain(join(homedir(), ".ssh"));
  });

  it("Claude Code works only with an API key, never with a plan's token; Codex with the chosen way", () => {
    const c = { runtimes: { claude: { home: "agent/claude", login: "subscription" as const }, codex: { login: "api" as const } } };
    const values: Record<string, string> = { "claude-token": "tok", "openai-api": "sk", "anthropic-api": "ak" };
    vi.spyOn(credentials, "get").mockImplementation((name) => values[name] ?? null);
    const e = RUNTIMES.claude.env(c);
    expect(e.ANTHROPIC_API_KEY).toBe("ak");
    expect(e).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(e.CLAUDE_CONFIG_DIR.endsWith("agent/claude")).toBe(true);
    expect(RUNTIMES.codex.env(c)).toEqual({ CODEX_API_KEY: "sk" });
    expect(RUNTIMES.claude.ready(c)).toEqual([true, "API key"]);
    delete values["anthropic-api"];
    expect(RUNTIMES.claude.ready(c)[0]).toBe(false);
  });

  it("with the token of the Playwright Extension the browser is the founder's own Chrome", () => {
    // sites like Fiverr turn the headless browser away; a real Chrome passes
    const values: Record<string, string> = {};
    vi.spyOn(credentials, "get").mockImplementation((name) => values[name] ?? null);
    expect(browserMcpArgs("/profile").join(" ")).toContain("--headless");
    values["chrome-extension"] = "tok";
    const args = browserMcpArgs("/profile").join(" ");
    expect(args).toContain('"--extension","--browser","chrome","--background"');
    expect(args).not.toContain("/profile");
    expect(args).toContain(`env_vars=["${CHROME_TOKEN}"]`);
    expect(RUNTIMES.codex.env({})).toEqual({ [CHROME_TOKEN]: "tok" });
  });

  it("when Codex does not answer, its last list of plugins and servers counts, without any key", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-codex-"));
    const program = (body: string) => writeFileSync(join(tmp, "codex"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const before = [paths.state, agentSetup.path];
    [paths.state, agentSetup.path] = [tmp, tmp];
    try {
      program(`if [ "$1" = plugin ]; then echo "pets@remote   installed, enabled  0.1   plugin_x"; else echo '[{"name":"crm","transport":{"url":"https://crm.example/mcp?key=k1","env":{"T":"k2"}}}]'; fi`);
      expect(saved.installedPlugins()).toEqual([["pets@remote", "plugin_x"]]);
      expect(saved.mcpServers()).toEqual([["crm", { url: "https://crm.example/mcp" }]]);
      program(`head -c 3000000 /dev/zero | tr '\\0' '\\n'; echo "new@remote   installed, enabled  0.1   plugin_y"`);
      expect(saved.installedPlugins()).toEqual([["new@remote", "plugin_y"]]); // a long list is read whole
      program(`echo "pets@remote   installed, enabled  0.1   plugin_x"`);
      saved.installedPlugins();
      program("exit 1");
      expect(saved.installedPlugins()).toEqual([["pets@remote", "plugin_x"]]);
      expect(saved.mcpServers()).toEqual([["crm", { url: "https://crm.example/mcp" }]]);
      expect(readFileSync(join(tmp, "codex_lists.json"), "utf8")).not.toMatch(/k1|k2/);
    } finally {
      [paths.state, agentSetup.path] = before;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("account plugins are off unless allowed by name or app", () => {
    agentSetup.codexConfig = "/not/there/config.toml";
    codexAccount.installedPlugins = () => [["gmail@openai-curated-remote", "plugin_connector_1p_x"],
      ["supabase@openai-curated-remote", "plugin_asdk_app_supa"], ["pdf@openai-primary-runtime", "/local"]];
    codexAccount.mcpServers = () => [];
    const args = meansArgs({ connections: { all: false, apps: { Supabase: "asdk_app_supa" }, mcp: [],
      plugins: ["pdf@openai-primary-runtime"] } }).join(" ");
    expect(args).toContain('plugins."gmail@openai-curated-remote".enabled=false');
    expect(args).not.toContain("supabase@openai-curated-remote");
    expect(args).not.toContain("pdf@openai-primary-runtime");
  });

  it("a blocked app stays off, also with all connections", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-runtime-"));
    agentSetup.codexConfig = join(tmp, "config.toml");
    writeFileSync(agentSetup.codexConfig, "[apps.asdk_paid]\nenabled = true\n\n[apps.asdk_free]\nenabled = true\n");
    const all = meansArgs({ connections: { all: true, apps: {}, blocked: ["asdk_paid"] } }).join(" ");
    expect(all).toContain("apps.asdk_free.enabled=true");
    expect(all).toContain("apps.asdk_paid.enabled=false");
    expect(all).not.toContain("apps.asdk_paid.enabled=true");
    codexAccount.installedPlugins = () => [];
    codexAccount.mcpServers = () => [];
    const some = meansArgs({ connections: { all: false, apps: { Paid: "asdk_paid" }, blocked: ["asdk_paid"] } }).join(" ");
    expect(some).toContain("apps.asdk_paid.enabled=false");
    expect(some).not.toContain("apps.asdk_paid.enabled=true");
    rmSync(tmp, { recursive: true, force: true });
  });

  it("an unknown runtime falls back to Codex", () => {
    expect(runtimeOf({ runtime: "gemini" }).name).toBe("gemini");
    expect(runtimeOf({ runtime: "toString" }).name).toBe("codex");
    expect(runtimeOf({ runtime: "something_else" }).name).toBe("codex");
    expect(runtimeOf({}).name).toBe("codex");
  });
});

describe("what agents may read", () => {
  const saved = paths.root;
  afterEach(() => {
    Object.assign(paths, { root: saved });
  });

  it("the user folder is closed except the installation, the agent's folders and the build tools; secrets inside stay closed", () => {
    const home = mkdtempSync(join(tmpdir(), "avs-home-"));
    const make = (...parts: string[]) => mkdirSync(join(home, ...parts), { recursive: true });
    for (const p of [["AVS", "ceo"], ["AVS", "agent", "codex"], ["AVS", "backups"], ["AVS", "browser", "google"], ["Projects", "website"],
      ["Projects", "other"], [".cloudflared"], [".ssh"], [".npm"], [".local", "lib", "node_modules"], [".local", "share", "keyrings"], ["Library", "Caches", "pip"], ["Library", "Caches", "other-app"], ["Library", "Keychains"]]) {
      make(...p);
    }
    writeFileSync(join(home, ".zshrc"), "");
    Object.assign(paths, { root: join(home, "AVS") });
    const closed = closedPaths([join(home, "AVS", "ceo"), join(home, "Projects", "website")], [join(home, "AVS", "agent", "codex")], home);
    for (const p of [".zshrc", ".cloudflared", ".ssh", "Projects/other", "Library/Caches/other-app", "Library/Keychains", "AVS/agent/codex", ".local/share",
      "AVS/backups", "AVS/browser/google"]) {
      expect(closed, p).toContain(join(home, p));
    }
    for (const p of ["AVS", "AVS/ceo", "Projects", "Projects/website", ".npm", ".local", ".local/lib", "Library", "Library/Caches", "Library/Caches/pip"]) {
      expect(closed, p).not.toContain(join(home, p));
    }
    // a block that uses the signed-in browser gets it
    const signedIn = closedPaths([join(home, "AVS", "browser", "google")], [], home);
    expect(signedIn).not.toContain(join(home, "AVS", "browser", "google"));
    // the shell's vault under the installation and its master key: no agent reads them
    vi.stubEnv("TPNG_SECRETS", "keychain");
    expect(closedPaths([join(home, "AVS", "ceo")], [], home)).not.toContain(join(home, "AVS", "secrets"));
    vi.stubEnv("TPNG_SECRETS", "vault");
    vi.stubEnv("TPNG_SECRETS_DIR", "");
    vi.stubEnv("TPNG_MASTER_KEY_FILE", join(home, "AVS", "keys", "master.key"));
    expect(closedPaths([join(home, "AVS", "ceo")], [], home)).toEqual(expect.arrayContaining([join(home, "AVS", "secrets"), join(home, "AVS", "keys")]));
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
});

describe("skills an agent may not open", () => {
  it("are left out of what Codex lists: the founder's own and the runtime home's, not one in an opened folder", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "avs-skills-")));
    const skill = (...p: string[]) => {
      mkdirSync(join(root, ...p), { recursive: true });
      writeFileSync(join(root, ...p, "SKILL.md"), "---\nname: x\n---\n");
      return join(root, ...p, "SKILL.md");
    };
    const own = skill("home", ".agents", "skills", "founder-plan");
    const system = skill("agent", "codex", "skills", ".system", "imagegen");
    const plugin = skill("agent", "codex", "plugins", "cache", "notion", "3.0", "skills", "notion-pages");
    const chrome = skill("agent", "codex", "plugins", "cache", "chrome", "1.0", "skills", "browse");
    skill("agent", "codex", "plugins", "cache", "x", "node_modules", "dep");
    const fs = { [join(root, "home")]: "deny", [join(root, "agent")]: "deny",
      [join(root, "agent", "codex", "plugins", "cache", "chrome")]: "read" };
    const roots = [join(root, "home", ".agents", "skills"), join(root, "agent", "codex", "skills"), join(root, "agent", "codex", "plugins")];
    expect(closedSkills(roots, fs)).toEqual([own, system, plugin]);
    expect(closedSkills(roots, fs)).not.toContain(chrome); // opened again for the agent
    expect(closedSkills([join(root, "missing")], fs)).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("oversight", () => {
  it("supervision rules come from the list", () => {
    expect(rules.stopTools).toEqual(instance.oversight.stop_tools);
    expect(rules.stripeMoney.test("POST /v1/refunds")).toBe(true);
    expect(rules.upworkSpend.test("submit_proposal")).toBe(true);
    expect(rules.upworkSpend.test("submit_feedback")).toBe(false);
  });
});

describe("the keychain rule for Codex", () => {
  it("is written into the agents' Codex home, never elsewhere", () => {
    const home = mkdtempSync(join(tmpdir(), "avs-codex-home-"));
    expect(ensureKeychainRule({ runtimes: { codex: { home } } })).toBe(join(home, "rules", "avs.rules"));
    expect(readFileSync(join(home, "rules", "avs.rules"), "utf8")).toContain('prefix_rule(pattern = ["security"], decision = "forbidden"');
    expect(ensureKeychainRule({ runtimes: {} })).toBeNull(); // without an own home for agents nothing is written
    rmSync(home, { recursive: true, force: true });
  });
});

describe("Gemini CLI", () => {
  const event = (e: Record<string, unknown>) => JSON.stringify(e) + "\n";

  it("runs the whole program in a sandbox written for the block, with the answer's form in the prompt", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-gemini-"));
    const schema = join(tmp, "schema.json");
    writeFileSync(schema, '{"type": "object", "required": ["summary"]}');
    const home = join(tmp, "agent", "gemini");
    const c = { work_folder: join(tmp, "project"), memory: join(tmp, "mem"), more_folders: [], model: "gemini-2.5-pro", runtime: "gemini",
      connections: {}, test_keys: { STRIPE_TEST_KEY: { service: "s", account: "a" }, _note: "x" },
      runtimes: { gemini: { home }, codex: { home: join(tmp, "agent", "codex") } } } as unknown as AgentConfig;
    const fresh = runtimeOf(c).command(c, null, tmp, "Go", schema, [join(tmp, "extra")]);
    expect(fresh.slice(0, 3)).toEqual([SANDBOX_EXEC, "-f", join(tmp, "gemini.sb")]);
    expect(fresh).toContain(`GEMINI_CLI_SYSTEM_SETTINGS_PATH=${join(tmp, "gemini-settings.json")}`);
    expect(fresh[fresh.indexOf("--approval-mode") + 1]).toBe("yolo");
    expect(fresh[fresh.indexOf("--model") + 1]).toBe("gemini-2.5-pro");
    expect(fresh[fresh.indexOf("--session-id") + 1]).toMatch(/^[0-9a-f-]{36}$/);
    const dirs = fresh.flatMap((x, i) => (x === "--include-directories" ? [fresh[i + 1]] : []));
    expect(dirs).toEqual(expect.arrayContaining([join(tmp, "mem"), join(tmp, "extra")]));
    const prompt = fresh[fresh.length - 1];
    expect(fresh[fresh.length - 2]).toBe("--prompt");
    expect(prompt.startsWith("Go")).toBe(true);
    expect(prompt).toContain('"required": ["summary"]');
    const profile = readFileSync(join(tmp, "gemini.sb"), "utf8");
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain(`(subpath ${JSON.stringify(join(tmp, "project"))})`);
    expect(profile).toContain('(global-name "com.apple.SecurityServer")');
    expect(profile).toContain(JSON.stringify(join(homedir(), ".ssh")));
    expect(profile, "the other runtimes' sign-ins stay closed").toContain(JSON.stringify(join(tmp, "agent", "codex")));
    const settings = JSON.parse(readFileSync(join(tmp, "gemini-settings.json"), "utf8"));
    expect(settings.security.environmentVariableRedaction).toMatchObject({ enabled: true, blocked: expect.arrayContaining(["GEMINI_API_KEY"]) });
    expect(settings.security.environmentVariableRedaction.allowed).toContain("STRIPE_TEST_KEY");
    expect(settings.security.environmentVariableRedaction.allowed).not.toContain("_note");
    const resumed = runtimeOf(c).command(c, "sess-1", tmp, "Go on", schema);
    expect(resumed[resumed.indexOf("--resume") + 1]).toBe("sess-1");
    expect(resumed).not.toContain("--session-id");
    rmSync(tmp, { recursive: true, force: true });
  });

  it("signs in with the Google account in its home or with an API key, never through the keychain", () => {
    vi.spyOn(credentials, "get").mockImplementation((name) => (name === "gemini-api" ? "gk" : null));
    const sub = RUNTIMES.gemini.env({ runtimes: { gemini: { home: "agent/gemini", login: "subscription" } } });
    expect(sub).toMatchObject({ GEMINI_FORCE_FILE_STORAGE: "true", GOOGLE_GENAI_USE_GCA: "true" });
    expect(sub.GEMINI_CLI_HOME.endsWith("agent/gemini")).toBe(true);
    expect(sub).not.toHaveProperty("GEMINI_API_KEY");
    expect(RUNTIMES.gemini.env({ runtimes: { gemini: { login: "api" } } })).toMatchObject({ GEMINI_API_KEY: "gk" });
    expect(RUNTIMES.gemini.ready({ runtimes: { gemini: { login: "api" } } })[0]).toBe(true);
    expect(RUNTIMES.gemini.ready({ runtimes: { gemini: { home: "/not/there" } } })[0]).toBe(false);
  });

  it("takes session, answer and tokens from its stream; the answer is the JSON at the end of the last message", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-gemini-"));
    writeFileSync(join(tmp, "events.jsonl"), event({ type: "init", session_id: "s-42", model: "gemini-2.5-pro" })
      + event({ type: "message", role: "user", content: "Go" })
      + event({ type: "message", role: "assistant", content: "Let me look {not json", delta: true })
      + event({ type: "tool_use", tool_name: "run_shell_command", tool_id: "t1", parameters: { command: "ls" } })
      + event({ type: "tool_result", tool_id: "t1", status: "success", output: "a.txt" })
      + event({ type: "message", role: "assistant", content: "Done.\n```json\n{\"summary\": ", delta: true })
      + event({ type: "message", role: "assistant", content: "\"ok\"}\n```", delta: true })
      + event({ type: "result", status: "success", stats: { input_tokens: 900, cached: 300, output_tokens: 40 } }));
    const rt = RUNTIMES.gemini;
    expect(rt.thread(tmp)).toBe("s-42");
    rt.finish(tmp);
    expect(JSON.parse(readFileSync(join(tmp, "answer.json"), "utf8"))).toEqual({ summary: "ok" });
    expect(rt.usage([JSON.parse(readFileSync(join(tmp, "events.jsonl"), "utf8").trim().split("\n").at(-1) as string)], tmp))
      .toMatchObject({ input_tokens: 900, cached_input_tokens: 300, output_tokens: 40 });
    expect(jsonIn('Here: {"a": {"b": 1}} and more')).toEqual({ a: { b: 1 } });
    expect(jsonIn("no answer")).toBeNull();
    expect(runtimeError([{ type: "result", status: "error", error: { type: "unknown", message: "API key not valid" } }], tmp))
      .toBe("API key not valid");
    rmSync(tmp, { recursive: true, force: true });
  });

  it("the oversight reads its tool calls with the same rules", () => {
    const tmp = mkdtempSync(join(tmpdir(), "avs-gemini-"));
    writeFileSync(join(tmp, "events.jsonl"), event({ type: "init", session_id: "s-7" })
      + event({ type: "tool_use", tool_name: "run_shell_command", tool_id: "t1", parameters: { command: "security find-generic-password -s x -w" } }));
    const watch = new GeminiWatch(tmp);
    expect(watch.poll().some(([level]) => level === "stop")).toBe(true);
    expect(watch.thread).toBe("s-7");
    rmSync(tmp, { recursive: true, force: true });
  });

  it.runIf(process.platform === "darwin" && existsSync(SANDBOX_EXEC))("its sandbox lets it write only in its folders and keeps the keychain closed", () => {
    const tmp = realpathSync(mkdtempSync(join(homedir(), ".avs-sandbox-test-")));
    onTestFinished(() => rmSync(tmp, { recursive: true, force: true })); // it lies in the user's home: gone also when the test fails
    const [work, outside] = [join(tmp, "work"), join(tmp, "outside")];
    for (const d of [work, outside]) mkdirSync(d);
    writeFileSync(join(tmp, "test.sb"), seatbeltProfile([work], [join(tmp, "secret")]));
    const p = spawnSync(SANDBOX_EXEC, ["-f", join(tmp, "test.sb"), "/bin/sh", "-c",
      `echo ok > ${work}/a; echo x > ${outside}/b; security list-keychains >/dev/null 2>&1 && echo KEYCHAIN`], { encoding: "utf8" });
    expect(existsSync(join(work, "a"))).toBe(true);
    expect(existsSync(join(outside, "b"))).toBe(false);
    expect(p.stdout).not.toContain("KEYCHAIN");
  });
});
