import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, credentials, folder, instance, isoLocal, localDate, now, paths, today } from "@avs/core";
import { mailFiles, mailHooks } from "@avs/mail";
import { classify, CLEAN_BROWSER_CONFIG, cleanBrowserWorld, codexCommand, meansArgs, rules } from "@avs/runtimes";
import type { CeoAnswer, CeoState } from "@avs/shared";
import { answer, setUpCompany, type TestCompany } from "../../testing/company.js";
import { dropLostConversation } from "../company/conversation.js";
import { applyAnswer, ceoActions } from "./answer.js";
import { ceoDue, recoverCeo, runCeoBlock } from "./block.js";
import { ceoMeansText } from "./means.js";
import { ensureCeoMemory } from "./memory.js";
import { blockPrompt, firstPrompt } from "./prompt.js";
import { ceoFiles, ceoSettings, config, dialog, founderMessages, inform, messenger, notify, save, state, takeFounderMessages } from "./settings.js";
import { hqApp } from "../../hq/app.js";
import { hqKey, tokenMark } from "../../hq/auth.js";
import { updatesView } from "../../hq/views.js";
import { ceoSeeds } from "../units/service.js";
import { unitSettings } from "../units/settings.js";
import { recordOutside } from "../units/outside.js";

// The CEO without a language model: a fake codex stands in for Codex.

let t: TestCompany;
beforeEach(() => {
  t = setUpCompany();
});
afterEach(() => t.restore());

const notes = () => (state().notes ?? []).join(" ");
const later = () => isoLocal(new Date(Date.now() + 5 * 3600_000));
const apply = (st: CeoState, a: Record<string, unknown>, id = "b", kind: string | null = null) =>
  applyAnswer(config(), st, a as unknown as CeoAnswer, id, kind);
const schema = "/schema.json";

describe("what reaches the founder", () => {
  it("Telegram gets only what needs them, with its kind and HQ; every message is an update in HQ", () => {
    messenger.zentrale = () => "https://hq.example:8790";
    notify("The CEO is stuck.", "problem");
    inform("Jonas got access to Higgsfield.");
    expect(t.sent).toEqual(["Problem: The CEO is stuck.\n\nhttps://hq.example:8790"]);
    expect(t.told()).toEqual(["The CEO is stuck.", "Jonas got access to Higgsfield."]);
    expect(updatesView().map((u) => [u.kind, u.text])).toEqual([["info", "Jonas got access to Higgsfield."], ["problem", "The CEO is stuck."]]);
  });

  it("an AI employee's notices name it in HQ, not \"CEO\"", () => {
    t.config({ person: "Sam" });
    inform("New weekly goal of the CEO:\n- Three drafts");
    inform("CEO: All three drafts are ready.");
    inform("The CEO started a new product: shop. Project folder: /x/shop.");
    expect(updatesView(3).map((u) => u.text)).toEqual(["Sam started a new product: shop. Project folder: /x/shop.",
      "Sam: All three drafts are ready.", "New weekly goal of Sam:\n- Three drafts"]);
  });
});

describe("the CEO staffs its company", () => {
  it("a deadline in its last week with its metric short makes the CEO name the brake, and the founder reads it", async () => {
    // once a week before a deadline, with 0 buyer conversations, the CEO reported that nothing was needed from it
    const until = localDate(addDays(now(), 5));
    t.config({ deadlines: [{ what: "first buyer talk (`qualified_conversations` at least 1)", until, metric: "qualified_conversations" },
      { what: "first sale (`paying_customers` at least 1)", until: "2099-01-01", metric: "paying_customers" }] });
    const st: CeoState = {};
    const prompt = blockPrompt(config(), st, "wake_up", [], [], "b1");
    expect(prompt).toContain("## Deadline at risk");
    expect(prompt).toContain("first buyer talk: in 5 days");
    expect(prompt).toContain("qualified_conversations 0 of 1");
    expect(prompt.split("## Deadline at risk")[1].split("\n\n")[0], "a deadline far away is not at risk").not.toContain("first sale");
    await apply(st, answer({ brake: { brake: "Only German posts reach almost nobody.", founder_limit: "Allow English posts." } }));
    expect(t.sent.at(-1)).toContain("Biggest brake: Only German posts reach almost nobody.");
    expect(t.sent.at(-1)).toContain("It would need from you: Allow English posts.");
    expect(blockPrompt(config(), st, "wake_up", [], [], "b2"), "asked again only after two days").not.toContain("## Deadline at risk");
  });

  it("a founder's message marked [Test] is answered and built on by nothing", () => {
    const msg = (text: string) => ({ time: "2026-01-05T10:00:00+01:00", text, in_reply_to: null });
    expect(blockPrompt(config(), {}, "founder", [msg("[Test] I tried the free sample myself")], [], "b1")).toContain("build nothing on it");
    expect(blockPrompt(config(), {}, "founder", [msg("Film the clip")], [], "b2")).not.toContain("build nothing on it");
  });

  it("starts alone, sees the prepared roles, brings one in and lets it go; the founder reads both", async () => {
    t.units = { sales: { active: false, person: "Ava", title: "Sales", memory: join(t.tmp, "u_sales"), wake: "regular" } };
    t.config({ units: t.units });
    writeFileSync(join(unitSettings.roles, "sales.md"), "# Sales\n\nFinds customers for finished products.\n");
    const before = blockPrompt(config(), {}, "test", [], [], "b0");
    expect(before).toContain("## Roles you can bring in");
    expect(before).toContain("- sales: Ava (Sales) - Finds customers for finished products.");
    const st: CeoState = {};
    await apply(st, answer({ hires: [{ role: "Ava", why: "Replies pile up" }, { role: "nobody", why: "" }] }));
    expect((t.readConfig().units as Record<string, { active: boolean }>).sales.active).toBe(true);
    expect(st.notes?.join(" ")).toContain('There is no role "nobody"');
    expect(blockPrompt(config(), {}, "test", [], [], "b1")).not.toContain("## Roles you can bring in");
    await apply(st, answer({ releases: [{ role: "sales", why: "No mail for weeks" }] }));
    expect((t.readConfig().units as Record<string, { active: boolean }>).sales.active).toBe(false);
    expect(updatesView(2).map((u) => u.text)).toEqual(["The CEO switched off Ava (Sales). Why: No mail for weeks",
      "The CEO brought in Ava (Sales). Why: Replies pile up"]);
  });
});

describe("means and call", () => {
  it("only granted connections are switched on", () => {
    let args = meansArgs(config()).join(" ");
    expect(args).toContain("apps._default.enabled=false");
    expect(args).toContain("apps.connector_gmail.enabled=false");
    expect(args).toContain("apps.connector_outlook.enabled=true");
    expect(args).toContain("apps.asdk_stripe.enabled=true");
    expect(args).toContain("mcp_servers.filesystem.enabled=false");
    expect(args).toContain("mcp_servers.runpod.enabled=false");
    expect(args).not.toContain("mcp_servers.upwork");
    expect(args).toContain('mcp_servers.vercel={url="https://mcp.vercel.com",enabled=false}'); // from a plugin
    expect(args).toContain('mcp_servers.computer-history={command="true",enabled=false}');
    expect(args.split("mcp_servers.filesystem").length - 1).toBe(1); // is in config.toml
    expect(args).toContain('plugins."gmail@openai-curated".enabled=false');
    expect(args).not.toContain("browser@openai-bundled");
    // online plugins from the cache that are not in config.toml
    for (const name of ["openai-curated-remote/vercel/1.0", "openai-curated-remote/browser/1.0"]) {
      mkdirSync(join(t.tmp, "plugins", "cache", name), { recursive: true });
    }
    args = meansArgs(config()).join(" ");
    expect(args).toContain('plugins."vercel@openai-curated-remote".enabled=false');
    expect(args).not.toContain("browser@openai-curated-remote"); // approved name
  });

  it("all connections mode keeps the founder's Codex setup", () => {
    const cfg = t.readConfig() as { connections: Record<string, unknown> };
    t.config({ connections: { ...cfg.connections, all: true } });
    const args = meansArgs(config()).join(" ");
    expect(args).not.toContain("_default");
    expect(args).not.toContain("enabled=false");
    expect(args).toContain('apps.connector_gmail.default_tools_approval_mode="approve"');
    expect(args).toContain("apps.asdk_stripe.enabled=true");
    const prompt = ceoMeansText(config());
    expect(prompt).toContain("All connections");
    expect(prompt).toContain("credit");
  });

  it("a relative work folder lies in the installation, like the units' folders", () => {
    t.config({ work_folder: "projects/shop", more_folders: ["~/notes"] });
    expect(config().work_folder).toBe(join(paths.root, "projects", "shop"));
    expect(config().more_folders).toEqual([join(homedir(), "notes")]);
  });

  it("the first block starts a thread in the product repository, later ones resume", () => {
    const c = config();
    const first = codexCommand(c, null, t.tmp, "p", schema);
    expect(first.slice(1, 4)).toEqual(["exec", "-C", c.work_folder]);
    const later2 = codexCommand(c, "abc", t.tmp, "p", schema);
    expect(later2.slice(1, 4)).toEqual(["exec", "resume", "abc"]);
    const fs = (cmd: string[]) => cmd.find((a) => a.startsWith("permissions.ceo.filesystem="))!;
    let f = fs(later2);
    expect(f).toContain(`"${join(homedir(), ".ssh")}"="deny"`);
    expect(f).toContain(`"${join(homedir(), ".codex")}"="deny"`);
    expect(f).toContain(`"${c.work_folder}"="write"`);
    expect(f).toContain(`"${c.work_folder}/.git"="write"`);
    expect(f).not.toContain("mail_files"); // only the CEO gets the folder of mail attachments
    f = fs(codexCommand(c, "abc", t.tmp, "p", schema, [mailFiles.files]));
    expect(f).toContain(`"${mailFiles.files}"="write"`);
  });

  it("the work folder gets its repository from the shell, also where a sandbox left an empty .git", () => {
    const c = config();
    rmSync(join(c.work_folder, ".git"), { recursive: true, force: true });
    mkdirSync(join(c.work_folder, ".git", "info"), { recursive: true });
    writeFileSync(join(c.work_folder, ".git", "info", "exclude"), ".agents/skills/\n");
    codexCommand(c, null, t.tmp, "p", schema);
    expect(existsSync(join(c.work_folder, ".git", "HEAD"))).toBe(true);
    expect(spawnSync("git", ["-C", c.work_folder, "status"]).status).toBe(0);
    expect(readFileSync(join(c.work_folder, ".git", "info", "exclude"), "utf8")).toContain(".agents/skills/");
  });

  it("the signed-in browser is a connection that stays open", () => {
    const profile = join(t.tmp, "browser");
    mkdirSync(profile);
    let args = codexCommand(config(), "abc", t.tmp, "p", schema, [profile]).join(" ");
    expect(args).toContain("mcp_servers.signed_in.args=");
    expect(args).toContain('mcp_servers.signed_in.default_tools_approval_mode="approve"');
    expect(args).toContain(`"--user-data-dir","${profile}"`);
    expect(codexCommand(config(), "abc", t.tmp, "p", schema).join(" ")).not.toContain("mcp_servers.signed_in");
    mkdirSync(join(t.tmp, "tools", "company"), { recursive: true }); // the company's tool folder is writable for everyone
    args = codexCommand(config(), "abc", t.tmp, "p", schema).join(" ");
    expect(args).toContain(`"${join(t.tmp, "tools", "company")}"="write"`);
    const click = { type: "response_item", payload: { type: "function_call", name: "mcp__signed_in__browser_click", arguments: "{}" } };
    expect(classify(click)).toEqual([["signed_in", "used the browser with the sign-ins"]]);
  });

  it("whoever has the signed-in browser also gets a visible clean browser", () => {
    // a checkout as a stranger sees it: the signed-in browser is the seller, a headless one is turned away
    const profile = join(t.tmp, "browser");
    mkdirSync(profile);
    const cli = join(t.tmp, "tools", "mcp", "node_modules", "@playwright", "mcp", "cli.js");
    mkdirSync(join(cli, ".."), { recursive: true });
    writeFileSync(cli, "");
    const chrome = vi.spyOn(cleanBrowserWorld, "chrome").mockReturnValue(true);
    try {
      const args = codexCommand(config(), "abc", t.tmp, "p", schema, [profile]).join(" ");
      const file = join(t.tmp, "tools", "mcp", "clean-browser.json");
      expect(args).toContain(`mcp_servers.clean_browser.args=${JSON.stringify([cli, "--config", file])}`);
      expect(args).toContain('mcp_servers.clean_browser.default_tools_approval_mode="approve"');
      expect(JSON.parse(readFileSync(file, "utf8")).browser).toMatchObject({ isolated: true, launchOptions: { channel: "chrome", headless: false } });
      expect(readFileSync(file, "utf8")).toBe(CLEAN_BROWSER_CONFIG);
      expect(ceoMeansText(config())).toContain('connection "clean_browser"');
      expect(codexCommand(config(), "abc", t.tmp, "p", schema).join(" ")).not.toContain("clean_browser");
      chrome.mockReturnValue(false);
      expect(codexCommand(config(), "abc", t.tmp, "p", schema, [profile]).join(" ")).not.toContain("clean_browser");
      expect(ceoMeansText(config())).not.toContain("clean_browser");
    } finally {
      chrome.mockRestore();
    }
    const visit = { type: "response_item", payload: { type: "function_call", name: "mcp__clean_browser__browser_navigate", arguments: "{}" } };
    expect(classify(visit)).toEqual([["signed_in", "used the clean browser"]]);
  });
});

describe("when a block begins", () => {
  it("is due", () => {
    expect(ceoDue({})?.[0]).toBe("wake_up");
    expect(ceoDue({ next_due: later() })).toBeNull();
    expect(ceoDue({ next_due: later(), continue: true })?.[0]).toBe("continue");
    expect(ceoDue({ stopped: "x", continue: true })).toBeNull();
    t.writeFounder("How is it going?");
    expect(ceoDue({ stopped: "x", next_due: later() })?.[0]).toBe("founder");
    writeFileSync(join(t.tmp, "PAUSE"), "x");
    expect(ceoDue({})).toBeNull();
  });

  it("a wake-up call that ends waiting lets the CEO rest until its own time, also when the company is set to full", async () => {
    t.config({ activity: "full" });
    t.plan({ answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    const st = state();
    expect(st.rested).toBe(true);
    st.last_end = isoLocal(new Date(Date.now() - 3600_000)); // full would wake it after half an hour
    expect(ceoDue(st)).toBeNull();
    expect(ceoDue({ ...st, rested: false })?.[0]).toBe("wake_up");
    t.writeFounder("How is it going?");
    expect(ceoDue(st)?.[0]).toBe("founder");
    t.plan({ answer: answer() });
    await runCeoBlock("founder", "Message from Robin");
    expect(state().rested).toBe(false); // the founder's block ends the rest
  });

  it("the founder typing several messages waits for quiet", () => {
    ceoSettings.quietSeconds = 15;
    t.writeFounder("First message", 2);
    expect(ceoDue({ next_due: later() })).toBeNull();
  });

  it("an inactive CEO does nothing", () => {
    t.config({ active: false });
    t.writeFounder("Hello");
    expect(ceoDue({})).toBeNull();
  });
});

describe("blocks", () => {
  it("gives the CEO the CAPTCHA rule in fresh and resumed blocks", () => {
    t.config({ units: { review: { active: true } } });
    const c = config();
    const st: CeoState = {};
    const first = firstPrompt(c) + blockPrompt(c, st, "wake_up", [], [], "first");
    const resumed = blockPrompt(c, st, "continue", [], [], "second");
    expect(first).toContain("Your company (as set up by");
    t.config({ units: {} });
    const solo = blockPrompt(config(), st, "continue", [], [], "third");
    for (const prompt of [first, resumed, solo]) {
      expect(prompt).not.toMatch(/check, (?:a )?CAPTCHA, /);
      expect(prompt).toContain("use Codex to solve CAPTCHAs");
      expect(prompt).toContain("where the service permits automated verification");
    }
  });

  it("the CEO confirms a unit's public reply itself instead of asking the founder", () => {
    t.config({ units: { marketing: { active: true } } });
    expect(firstPrompt(config())).toContain("you confirm or refuse it yourself for");
    // on call, the block repeats it with the coordinator's task
    t.config({ ceo_on_call: true });
    expect(blockPrompt(config(), {}, "on_call", [], [], "first")).toContain("(a unit's confirmation of a public post, reply or comment you give "
      + "yourself)");
  });

  it("a block answers the founder and reports an outward action", async () => {
    t.writeFounder("How far are you?");
    t.plan({ calls: ['await tools.mcp__codex_apps__microsoft_outlook_email_send_email({to:[{email:"a@company.example"}],'
      + 'subject:"Short question"})'], answer: answer({ message: "First customer asked.", status: "continue" }) });
    await runCeoBlock("founder", "Message from Robin");
    expect(t.told().some((s) => s.includes("Outlook") && s.includes("a@company.example") && s.includes("Short question"))).toBe(true);
    expect(t.sent[t.sent.length - 1]).toContain("First customer asked.");
    const st = state();
    expect(st.thread).toBe("thread-1");
    expect(st.continue).toBe(true);
    expect(st).not.toHaveProperty("block");
    expect(founderMessages()).toEqual([]);
    expect(dialog().map((m) => m.text)).toEqual(["How far are you?", "First customer asked."]);
    const prompt = t.calls()[0].at(-1)!;
    expect(prompt).toContain("You are the CEO");
    expect(prompt).toContain("How far are you?");
    // the next block resumes the conversation without sending the role again
    t.plan({ answer: answer() });
    await runCeoBlock("continue", "You wanted to continue.");
    const second = t.calls()[1];
    expect(second.slice(0, 3)).toEqual(["exec", "resume", "thread-1"]);
    expect(second.at(-1)).not.toContain("You are the CEO");
  });

  it("a founder message interrupts, and the next block carries it", async () => {
    t.plan({ sleep: 30 });
    // the founder writes once the runtime is running
    const write = () => (existsSync(join(t.tmp, "calls.jsonl")) ? t.writeFounder("Stop, settle the prices first", 30) : setTimeout(write, 100));
    setTimeout(write, 500);
    const started = Date.now();
    await runCeoBlock("wake_up", "Wake-up call");
    expect(Date.now() - started).toBeLessThan(15_000);
    const st = state();
    expect((st.notes ?? []).join(" ")).toContain("interrupted");
    expect(founderMessages().map((m) => m.text)).toEqual(["Stop, settle the prices first"]);
    expect(ceoDue(st)?.[0]).toBe("founder");
    t.plan({ answer: answer({ message: "Understood, prices first." }) });
    await runCeoBlock("founder", "Message from Robin");
    const prompt = t.calls()[1].at(-1)!;
    expect(prompt).toContain("Stop, settle the prices first");
    expect(prompt).toContain("interrupted");
  });

  it("money out of Stripe is reported, not stopped", async () => {
    // the monthly budget is freely available; the shell reports expenses but does not stop
    t.plan({ calls: ['await tools.mcp__codex_apps__stripe_stripe_api_write({method:"POST",path:"/v1/refunds",params:{charge:"ch_1"}})'],
      sleep: 1 }, { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(state()).not.toHaveProperty("stopped");
    expect(t.told().some((s) => s.includes("Stripe") && s.includes("budget"))).toBe(true);
  });

  it("deleting in the founder's Outlook stops the CEO", async () => {
    t.plan({ calls: ["await tools.mcp__codex_apps__microsoft_outlook_email_delete_contact({})"], sleep: 30 });
    await runCeoBlock("wake_up", "Wake-up call");
    const st = state();
    expect(st.stopped).toContain("Outlook");
    expect(t.sent.some((s) => s.includes("stopped"))).toBe(true);
    expect(ceoDue(st)).toBeNull(); // waits for the founder
    t.writeFounder("What happened there?");
    expect(ceoDue(st)?.[0]).toBe("founder");
    t.plan({ answer: answer() });
    await runCeoBlock("founder", "Message from Robin");
    expect(t.calls()[1].at(-1)).toContain("stopped");
    expect(state()).not.toHaveProperty("stopped");
  });

  it("a runtime failure keeps the founder's message and retries later", async () => {
    t.writeFounder("Are you there?");
    t.plan({ exit: 1 });
    await runCeoBlock("founder", "Message from Robin");
    const st = state();
    expect(st.errors).toBe(1);
    expect(st).toHaveProperty("retry_after");
    expect(founderMessages().map((m) => m.text)).toEqual(["Are you there?"]);
  });

  it("a conversation the runtime no longer has is dropped, so the retry starts a fresh one", () => {
    const st = { thread: "t1", tokens_total: 5 };
    dropLostConversation(st, "You've hit your usage limit.");
    expect(st.thread).toBe("t1");
    dropLostConversation(st, "Error: thread/resume failed: no rollout found for thread id t1 (code -32600)");
    expect(st).toEqual({});
  });

  it("an orphaned block is recovered", () => {
    save({ block: { id: "x", pid: 999999, start: isoLocal(new Date()) } });
    recoverCeo();
    const st = state();
    expect(st).not.toHaveProperty("block");
    expect(st.continue).toBe(true);
  });
});

describe("the CEO's answer", () => {
  it("only the CEO may use an invitation", async () => {
    writeFileSync(mailFiles.sender, JSON.stringify({ from: "Robin <robin@team.studio.example>", receiving_checked: true,
      allowed_domains: ["team.studio.example"], reply_to: "robin@team.studio.example", signature: "x" }));
    const asked: string[] = [];
    mailHooks.question = async (prompt) => {
      asked.push(prompt);
      return "NO";
    };
    await apply({ notes: [] }, answer({ mails: [{ to: "editors@paper.example", subject: "x", text: "y", in_reply_to: null, attachments: [],
      invitation: { url: "https://paper.example/join", passage: "Send us articles." }, first_contact: null }] }));
    expect(asked.length).toBe(1); // the invitation was checked: the CEO may name one
  });

  it("metrics need a founder quote or a real mail", async () => {
    const st: CeoState = { notes: [] };
    t.writeFounder("The Mueller company agreed, they test next week");
    takeFounderMessages(founderMessages());
    await apply(st, answer({ metrics: [{ metric: "paying_customers", value: 1, evidence: "I think this will work out" },
      { metric: "pilot_customers", value: 1, evidence: '"The Mueller company agreed, they test next week"' }] }));
    const metrics = JSON.parse(readFileSync(ceoFiles.metrics, "utf8"));
    expect(metrics).not.toHaveProperty("paying_customers");
    expect(metrics.pilot_customers.value).toBe(1);
    expect(st.notes![0]).toContain("not taken over");
  });

  it("metrics are only the ones GOAL.md names", async () => {
    ceoFiles.goal = join(t.tmp, "GOAL.md");
    writeFileSync(ceoFiles.goal, "## KPIs\n\n| `followers` | followers of all channels |\n");
    const st: CeoState = { notes: [] };
    t.writeFounder("We have 120 followers on the channel now");
    takeFounderMessages(founderMessages());
    const evidence = '"We have 120 followers on the channel now"';
    await apply(st, answer({ metrics: [{ metric: "followers", value: 120, evidence }, { metric: "pilot_customers", value: 1, evidence }] }));
    const metrics = JSON.parse(readFileSync(ceoFiles.metrics, "utf8"));
    expect(metrics.followers.value).toBe(120);
    expect(metrics).not.toHaveProperty("pilot_customers");
    expect(st.notes).toContain("Metric pilot_customers not taken over: GOAL.md names no such metric.");
  });

  it("a metric the shell reads from Postiz is not the CEO's to set", async () => {
    ceoFiles.goal = join(t.tmp, "GOAL.md");
    writeFileSync(ceoFiles.goal, "## KPIs\n\n| `views` | views of the last seven days |\n");
    instance.values = { ...instance.values, postiz_metrics: { views: { labels: ["Views"] } } } as never;
    const st: CeoState = { notes: [] };
    t.writeFounder("We have 5000 views this week already");
    takeFounderMessages(founderMessages());
    await apply(st, answer({ metrics: [{ metric: "views", value: 5000, evidence: '"We have 5000 views this week already"' }] }));
    expect(JSON.parse(readFileSync(ceoFiles.metrics, "utf8"))).not.toHaveProperty("views");
    expect(st.notes).toContain("Metric views not taken over: the shell reads it from Postiz every day.");
  });

  it("decisions need a literal quote and requests reach the founder", async () => {
    const st: CeoState = { notes: [] };
    ensureCeoMemory(config(), ceoSeeds);
    t.writeFounder("ok take Stripe for the payments");
    takeFounderMessages(founderMessages());
    await apply(st, answer({ decisions: [{ decision: "Stripe for payments", quote: "ok take Stripe for the payments" },
      { decision: "Invented", quote: "do what you want with the money" }],
    means_requests: [{ what: "Reconnect Stripe", what_for: "payment link", cost: "0 €", steps: "Reconnect Stripe in the Codex settings" }],
    daily_report: "Today: prices checked." }));
    const decisions = readFileSync(join(t.tmp, "mem", "DECISIONS.md"), "utf8");
    expect(decisions).toContain("Stripe for payments");
    expect(decisions).not.toContain("Invented");
    expect(t.sent.at(-1)).toContain("Reconnect Stripe");
    expect(t.sent.at(-1)).toContain("Daily report");
    expect(st.last_report_day).toBe(today());
  });

  it("a request names who acts and shows the founder only their own steps", async () => {
    const st: CeoState = { notes: [] };
    ensureCeoMemory(config(), ceoSeeds);
    await apply(st, answer({ means_requests: [
      { what: "Create a Google Ads account", what_for: "search test", cost: "0 €", steps: "open ads.google.com", who: "founder" },
      { what: "Set up access to Google Ads.", what_for: "prepare search test", cost: "0 €", steps: "Please set up an access for me",
        who: "development" }] }));
    const text = t.sent.at(-1)!;
    expect(text).toContain("I need from you: Create a Google Ads account");
    expect(text).toContain("Your steps: open ads.google.com");
    expect(text).toContain("To development: Set up access to Google Ads. What for: prepare search test. It is in HQ under \"For you\"");
    expect(text).not.toContain("Please set up"); // development's steps are not the founder's task
    const wishes = readFileSync(join(t.tmp, "mem", "REQUESTS.md"), "utf8");
    expect(wishes).toContain(`- Who: ${config().founder}\n`);
    expect(wishes).toContain("- Who: Development\n- What for: prepare search test");
  });

  it("attachments only from own folders, and paths hidden", async () => {
    const good = join(t.tmp, "repo", "offer.pdf");
    writeFileSync(good, "x");
    credentials.has = (name) => name === "telegram-bot";
    await apply({ notes: [] }, answer({ message: "See /Users/someone/Projects/x/offer.pdf", attachments: [good, "/etc/hosts"] }), "a", "founder");
    expect(t.files).toEqual([realpathSync(good)]);
    expect(t.sent.at(-1)).not.toContain("/Users/someone");
  });

  it("a founder without Telegram gets the files with the message in HQ, a colleague's too", async () => {
    const quote = join(folder("units"), "finance", "Quote (1).pdf");
    const page = join(t.tmp, "repo", "page.html");
    mkdirSync(join(folder("units"), "finance", ".agents"), { recursive: true });
    writeFileSync(quote, "pdf");
    writeFileSync(page, "<script>1</script>");
    writeFileSync(join(folder("units"), "finance", ".agents", "x.md"), "hidden");
    await apply({ notes: [] }, answer({ message: "The quote is ready.", attachments: [quote, page, join(folder("units"), "finance", ".agents", "x.md")] }), "a", "continue");
    expect(t.files).toEqual([]);
    const said = dialog().at(-1)!;
    vi.spyOn(hqKey, "key").mockReturnValue("secret-123");
    expect(said.files).toEqual([realpathSync(quote), realpathSync(page)]);
    const get = (n: number) => hqApp().request(`/chatfile?t=${encodeURIComponent(said.time)}&n=${n}`, { headers: { Cookie: `z=${tokenMark(hqKey.key())}` } });
    expect((await get(0)).headers.get("Content-Disposition")).toBe("inline; filename*=UTF-8''Quote%20%281%29.pdf");
    expect((await get(1)).headers.get("Content-Disposition")).toContain("attachment"); // a web page never opens in HQ's name
    expect((await get(2)).status).toBe(404);
    rmSync(quote);
    symlinkSync("/etc/hosts", quote);
    expect((await get(0)).status).toBe(404);
  });

  it("a repeated message is held back unless the founder asked", async () => {
    const st: CeoState = { notes: [] };
    await apply(st, answer({ message: "There is still no reply to the two mails." }), "a", "continue");
    await apply(st, answer({ message: "There is still no reply to the two e-mails." }), "b", "continue");
    expect(t.told().filter((s) => s.startsWith("CEO: There is still")).length).toBe(1);
    expect(t.sent, "news without a task stays in HQ").toEqual([]);
    expect(st.notes!.at(-1)).toContain("did not send");
    await apply(st, answer({ message: "There is still no reply to the two e-mails." }), "c", "founder");
    expect(t.sent.length, "an answer to the founder goes to Telegram").toBe(1);
  });
});

describe("keys, progress and work", () => {
  it("test keys reach Codex, live keys and Docker do not", async () => {
    const testKey = "sk_test_" + "a".repeat(24);
    const liveKey = "sk_live_" + "b".repeat(24);
    Object.assign(t.keys, { Sandbox: testKey, Real: liveKey });
    t.config({ test_keys: { _note: "x", WEB_STRIPE_KEY: { service: "Sandbox", account: "App" }, LIVE_KEY: { service: "Real", account: "App" },
      MISSING_KEY: { service: "Nothere", account: "App" } } });
    t.plan({ answer: answer() }, { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    const env = t.env()[0];
    expect(env.WEB_STRIPE_KEY).toBe(testKey);
    expect(env).not.toHaveProperty("LIVE_KEY");
    expect(env).not.toHaveProperty("DOCKER_HOST");
    // npm caches outside the read-only ~/.npm, so npm and npx work in the sandbox
    expect(env.NPM_CONFIG_CACHE).toMatch(/avs-npm-cache$/);
    expect(env.NPM_CONFIG_CACHE.startsWith(homedir() + "/.npm")).toBe(false);
    const cmd = t.calls()[0].join(" ");
    expect(cmd).toContain("shell_environment_policy.ignore_default_excludes=true");
    expect(cmd).not.toContain(testKey); // never on the command line
    const prompt = t.calls()[0].at(-1)!;
    expect(prompt).toContain("WEB_STRIPE_KEY");
    expect(prompt).not.toContain("_note");
    expect(prompt).toContain("LIVE_KEY is a live key");
    expect(prompt).toContain("MISSING_KEY is not available right now");
    expect(prompt).toContain("Docker is switched off for you");
    t.config({ docker: true });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.env()[1].DOCKER_HOST.endsWith("/.colima/default/docker.sock")).toBe(true);
  });

  it("paid keys reach the agent only while GOAL.md names a monthly budget that is not used up", async () => {
    ceoFiles.goal = join(t.tmp, "GOAL.md");
    writeFileSync(ceoFiles.goal, "## Limits\n\n- Geld: 50 € im Monat gibst du selbst aus.\n");
    t.keys.Video = "video-key-value";
    t.config({ test_keys: { VIDEO_API_KEY: { service: "Video", account: "App", paid: true } } });
    t.plan({ answer: answer() }, { answer: answer() }, { answer: answer() }, { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.env()[0].VIDEO_API_KEY).toBe("video-key-value");
    expect(t.calls()[0].at(-1)).toContain("Paid keys as environment variables (real money from the monthly budget in GOAL.md): VIDEO_API_KEY");
    expect(t.calls()[0].at(-1)).not.toContain("Test keys");
    recordOutside("Product", "Reported: ten clips", "entry", 50);
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.env()[1]).not.toHaveProperty("VIDEO_API_KEY");
    expect(t.calls()[1].at(-1)).toContain("Paid key VIDEO_API_KEY is held back: this month's budget of 50 € is used up (50 € reported)");
    writeFileSync(ceoFiles.goal, "## Limits\n\n- Money: ask the founder first.\n");
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.env()[2]).not.toHaveProperty("VIDEO_API_KEY");
    expect(t.calls()[2].at(-1)).toContain("Paid key VIDEO_API_KEY is held back: GOAL.md names no monthly budget");
    writeFileSync(ceoFiles.goal, "## Grenzen\n\n- Geld: 0 € im Monat gibst du selbst aus.\n");
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.env()[3]).not.toHaveProperty("VIDEO_API_KEY");
    expect(t.calls()[3].at(-1)).toContain("Paid key VIDEO_API_KEY is held back: the monthly budget in GOAL.md is 0 €");
  });

  it("paid apps are on only while GOAL.md names a monthly budget that is not used up", async () => {
    ceoFiles.goal = join(t.tmp, "GOAL.md");
    writeFileSync(ceoFiles.goal, "## Limits\n\n- Money: 50 € a month.\n");
    const c = t.readConfig() as { connections: { apps: Record<string, string> } };
    t.config({ paid_apps: { Video: "asdk_video" }, connections: { ...c.connections, apps: { ...c.connections.apps, Video: "asdk_video" } } });
    t.plan({ answer: answer() }, { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.calls()[0].join(" ")).toContain("apps.asdk_video.enabled=true");
    expect(t.calls()[0].at(-1)).toContain("Paid connections (real money from the monthly budget in GOAL.md): Video.");
    recordOutside("Product", "Reported: ten clips", "entry", 50);
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.calls()[1].join(" ")).not.toContain("apps.asdk_video.enabled=true");
    expect(t.calls()[1].at(-1)).toContain("Paid connection Video is held back: this month's budget of 50 € is used up (50 € reported)");
  });

  it("a key in the output is reported once and never forwarded", async () => {
    const key = "sk_test_" + "Z".repeat(30);
    t.plan({ outputs: ["key: " + key, "again " + key, "ok"], answer: answer({ message: `The key is ${key}, test running.` }) },
      { answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(t.sent.filter((s) => s.includes("Stripe test key")).length).toBe(1);
    expect([...t.sent, ...t.told()].some((s) => s.includes(key))).toBe(false);
    expect(t.told().at(-1)).toContain("key removed");
    expect(dialog().some((m) => m.text.includes(key))).toBe(false);
    await runCeoBlock("continue", "Continue");
    expect(t.calls()[1].at(-1)).toContain("Never output keys");
  });

  it("idle blocks end after two, and progress resets", async () => {
    t.initRepo();
    const journal = { "mem/JOURNAL.md": "- searched, nothing new\n" };
    t.plan({ write: journal, answer: answer({ status: "continue" }) }, { write: journal, answer: answer({ status: "continue" }) },
      { write: { ...journal, "repo/app.py": "y = 2\n" }, answer: answer({ status: "continue" }) },
      { write: journal, answer: answer({ status: "continue" }) });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(state().continue).toBe(true);
    await runCeoBlock("continue", "Continue");
    const st = state();
    expect(st.continue).toBe(false);
    expect(notes()).toContain("no file change");
    expect(ceoDue(st)).toBeNull(); // waits until the wake-up call
    await runCeoBlock("wake_up", "Wake-up call"); // changes a file in the product
    expect(state().continue).toBe(true);
    expect(state().idle).toBe(0);
    await runCeoBlock("continue", "Continue"); // one idle block alone does not brake yet
    expect(state().continue).toBe(true);
    t.plan({ write: { ...journal, "mem/LESSONS.md": "- import refuses files without id\n" }, answer: answer({ status: "continue" }) });
    await runCeoBlock("continue", "Continue"); // notes alone do not count as progress
    expect(state().continue).toBe(false);
  });

  it("work in the signed-in browser counts as progress", async () => {
    t.initRepo();
    const browser = { calls: [`const c = await chromium.launchPersistentContext('${rules.signedIn}', {});`], answer: answer({ status: "continue" }) };
    t.plan(browser, browser, { answer: answer({ status: "continue" }) }, { answer: answer({ status: "continue" }) });
    await runCeoBlock("wake_up", "Wake-up call");
    await runCeoBlock("continue", "Continue");
    expect(state().continue).toBe(true); // work in the signed-in browser does not brake
    expect(state().idle).toBe(0);
    await runCeoBlock("continue", "Continue");
    await runCeoBlock("continue", "Continue");
    expect(state().continue).toBe(false); // without it the brake works as before
    expect(notes()).toContain("no work in the signed-in browser");
  });

  it("uncommitted work and a missing journal are pointed out", async () => {
    t.initRepo();
    t.plan({ write: { "repo/new.py": "z = 3\n" }, answer: answer() }, { write: { "mem/JOURNAL.md": "- committed\n" }, answer: answer() });
    await runCeoBlock("wake_up", "Wake-up call");
    expect(notes()).toContain("has 1 uncommitted changes");
    expect(notes()).toContain("You did not add to JOURNAL.md");
    t.git("repo", "add", "-A");
    t.git("repo", "commit", "-qm", "new");
    await runCeoBlock("wake_up", "Wake-up call");
    expect(notes()).not.toContain("uncommitted");
    expect(notes()).not.toContain("JOURNAL.md");
  });
});

void [instance, ceoActions];
