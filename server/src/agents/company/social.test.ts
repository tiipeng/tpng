import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentials, instance, paths } from "@avs/core";
import { CLOUD_URL, channelLines, postizApi, postizUrl, postStates, safeAddress, spendCall } from "@avs/social";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { setSwitch } from "../../hq/edits.js";
import { readInbox } from "../units/messages.js";
import { weekReport } from "./weekly-report.js";
import { ceoFiles } from "../ceo/settings.js";
import { numbersLines, socialNumbersRound, socialView, takeMetrics } from "./social.js";

// Postiz is the company's way to social media: on this Mac or Postiz Cloud, within an hourly budget of calls, and only
// to the channels the founder made the company's own.

let t: TestCompany;
let calls: string[];
beforeEach(() => {
  t = setUpCompany(true);
  calls = [];
  credentials.get = (name) => (name === "postiz" ? "test-key" : null);
  postizApi.call = async (method, path) => {
    calls.push(`${method} ${path.split("?")[0]}`);
    if (path === "/integrations") {
      return [{ id: "ig1", identifier: "instagram-standalone", profile: "shop", name: "Shop", disabled: false },
        { id: "igp", identifier: "instagram-standalone", profile: "me.private", name: "Me", disabled: false },
        { id: "li1", identifier: "linkedin", profile: "shop", name: "Shop", disabled: false }];
    }
    if (path.startsWith("/analytics/ig1")) {
      return [{ label: "Impressions", data: [{ date: "d1", total: 40 }, { date: "d2", total: "60" }] }, { label: "Likes", data: [{ date: "d1", total: 7 }] }];
    }
    if (path.startsWith("/posts")) return { posts: [{ id: "a", state: "PUBLISHED", releaseURL: "https://x.example/a" }, { id: "b", state: "QUEUE" }, { id: "z", state: "QUEUE" }] };
    throw new Error("unexpected " + path);
  };
});
afterEach(() => t.restore());

const useInstance = (extra: Record<string, unknown>) => {
  instance.values = { ...instance.values, ...extra } as never;
};

describe("where Postiz is", () => {
  it("the key goes only over https or to this Mac", () => {
    expect(safeAddress("https://postiz.example.com/api/public/v1")).toBe(true);
    expect(safeAddress("http://127.0.0.1:8786/api/public/v1")).toBe(true);
    expect(safeAddress("http://postiz.example.com/api/public/v1")).toBe(false);
    useInstance({ postiz: { url: "http://postiz.example.com/api" } });
    expect(() => postizUrl()).toThrow("https");
  });

  it("Postiz Cloud gets an hourly budget; reading leaves room for publishing", () => {
    useInstance({ postiz: { url: CLOUD_URL, requests_per_hour: 5 } });
    const now = Date.now();
    for (let i = 0; i < 3; i++) spendCall("read", now);
    expect(() => spendCall("read", now)).toThrow("budget of 5");
    spendCall("write", now);
    spendCall("write", now);
    expect(() => spendCall("write", now)).toThrow("used up");
    expect(() => spendCall("write", now + 3_600_001)).not.toThrow(); // an hour later
    useInstance({ postiz: { url: "http://127.0.0.1:8786/api/public/v1" } });
    for (let i = 0; i < 50; i++) spendCall("read", now); // this Mac's own Postiz has no limit
  });

  it("reads the state of every handed-over post with one call", async () => {
    const states = await postStates({ a: "2031-01-13T09:00:00+07:00", b: "2031-01-14T09:00:00+07:00", c: "2031-01-14T10:00:00+07:00" });
    expect(states).toEqual({ a: ["PUBLISHED", "https://x.example/a", null], b: ["QUEUE", null, null] });
    expect(calls).toEqual(["GET /posts"]);
  });
});

describe("the company's channels", () => {
  it("the founder sees every connected channel and makes one the company's account; private ones stay unused", async () => {
    const config = join(t.tmp, "config");
    mkdirSync(config, { recursive: true });
    copyFileSync(join(paths.config, "instance.json"), join(config, "instance.json"));
    copyFileSync(join(paths.config, "oversight.json"), join(config, "oversight.json"));
    // as avs start writes it: no company account yet, an empty object
    const fresh = JSON.parse(readFileSync(join(config, "instance.json"), "utf8"));
    writeFileSync(join(config, "instance.json"), JSON.stringify({ ...fresh, postiz_accounts: {} }, null, 2) + "\n");
    paths.config = config;
    instance.reload();
    const lines = await channelLines();
    expect(lines.map((l) => [l.platform, l.name, l.supported, l.company])).toEqual([
      ["instagram", "Shop", true, false], ["instagram", "Me", true, false], ["linkedin", "Shop", false, false]]);
    expect(await setSwitch({ what: "postiz_channel", id: "ig1", value: true })).toBe(true);
    expect(JSON.parse(readFileSync(join(config, "instance.json"), "utf8")).postiz_accounts.instagram).toBe("shop");
    expect((await channelLines()).find((l) => l.id === "ig1")!.company).toBe(true); // the service sees it without a restart
    expect(readInbox("ceo").at(-1)!.text).toContain("instagram posts now go to shop");
    expect(await setSwitch({ what: "postiz_channel", id: "li1", value: true })).toBeNull(); // tpng does not post there
    expect(await setSwitch({ what: "postiz_channel", id: "ig1", value: false })).toBe(true);
    expect((await channelLines()).some((l) => l.company)).toBe(false);
    const view = await socialView();
    expect(view).toMatchObject({ key: true, host: "127.0.0.1:8786", cloud: false, per_hour: null, error: null });
    expect(JSON.stringify(view)).not.toContain("test-key");
  });

  it("without a key the Zentrale says how to connect it", async () => {
    credentials.get = () => null;
    expect(await socialView()).toMatchObject({ key: false, channels: null, error: "no key" });
  });
});

describe("what Postiz measured", () => {
  it("is read once a day and reaches the weekly report and the people who post", async () => {
    useInstance({ postiz_accounts: { instagram: "shop" } });
    const morning = new Date();
    morning.setHours(9, 0, 0, 0);
    expect(await socialNumbersRound(morning)).toBe(true);
    expect(await socialNumbersRound(morning)).toBe(false); // once a day
    expect(numbersLines()).toEqual(["Instagram, whole account: impressions 100, likes 7"]);
    expect(weekReport()).toContain("Instagram, whole account: impressions 100, likes 7 (Postiz, seven days)");
    expect(calls.filter((c) => c.startsWith("GET /analytics"))).toEqual(["GET /analytics/ig1"]);
  });

  it("fills in the metrics instance.json takes from Postiz, added up over the company accounts", async () => {
    useInstance({ postiz_accounts: { instagram: "shop" }, postiz_metrics: { views: { labels: ["impressions", "Views"] },
      likes_now: { labels: ["Likes"], take: "last" }, followers: { labels: ["Followers"], take: "last" } } });
    const morning = new Date();
    morning.setHours(9, 0, 0, 0);
    expect(await socialNumbersRound(morning)).toBe(true);
    const metrics = () => JSON.parse(readFileSync(ceoFiles.metrics, "utf8"));
    expect(metrics().views).toMatchObject({ value: 100, evidence: "Postiz, last seven days: Instagram, whole account impressions 100" });
    expect(metrics().likes_now.value).toBe(7);
    expect(metrics()).not.toHaveProperty("followers"); // no account measures it
    const since = metrics().views.since;
    takeMetrics([["Instagram, whole account", [["Impressions", { d1: 40, d2: 60 }]]], ["Tiktok, whole account", [["Views", { d1: 5, d2: 15 }]]]],
      new Date(morning.getTime() + 86_400_000));
    expect(metrics().views.value).toBe(120);
    expect(metrics().views.since).not.toBe(since);
    expect(metrics().views.evidence).toContain("Tiktok, whole account views 20");
  });
});
