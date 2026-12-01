import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { website } from "@avs/hosting";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { resetWaitlistLimits, waitlistMail, waitlistSettings } from "./waitlist.js";

// A visitor of the website joins the waiting list and confirms the address from the mail.

let t: TestCompany;
let mails: { to: string; subject: string; text: string }[];
const savedMail = { ...waitlistMail };
const savedFile = website.configFile;
const savedLimits = { ...waitlistSettings };

const config = (waitlist: boolean) => ({
  repo: "/nowhere", project: "site", account_id: "0", domain: "site.example", do_not_publish: [], allowed_endings: [".html"],
  ...(waitlist ? { waitlist: { product: "Sample",
    mail: { en: { subject: "Confirm {product}", text: "Click {link}" }, de: { subject: "Bestätige {product}", text: "Klick {link}" } },
    confirmed: { en: "/waitlist/confirmed/", de: "/de/warteliste/bestaetigt/" } } } : {}),
});

beforeEach(() => {
  t = setUpCompany(true);
  website.configFile = join(t.tmp, "website.json");
  writeFileSync(website.configFile, JSON.stringify(config(true)));
  mails = [];
  waitlistMail.send = async (to, subject, text) => {
    mails.push({ to, subject, text });
    return "id";
  };
  resetWaitlistLimits();
});
afterEach(() => {
  Object.assign(waitlistMail, savedMail);
  Object.assign(waitlistSettings, savedLimits);
  website.configFile = savedFile;
  t.restore();
});

const join_ = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
  hqApp().request("/public/waitlist", { method: "POST", body: new URLSearchParams(fields),
    headers: { Host: "hq.site.example", Origin: "https://site.example", "CF-Connecting-IP": "203.0.113.7", ...headers } });
const tokenOf = (text: string) => /t=([A-Za-z0-9_-]+)/.exec(text)![1];

describe("the waiting list", () => {
  it("takes an address with consent, sends one confirmation mail and lists it only once confirmed", async () => {
    const r = await join_({ email: " Ada@Example.org ", consent: "yes", lang: "de", source: "utm_source=ads" });
    expect(r.status).toBe(200);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://site.example");
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "ada@example.org", subject: "Bestätige Sample" });
    expect(mails[0].text).toContain("https://hq.site.example/public/waitlist/confirm?t=");
    const stored = () => JSON.parse(readFileSync(waitlistSettings.file(), "utf8")).entries["ada@example.org"];
    expect(stored()).toMatchObject({ lang: "de", source: "utm_source=ads", confirmed: null });

    // asking again within a day sends nothing more and says nothing about the list
    expect((await join_({ email: "ada@example.org", consent: "yes" })).status).toBe(200);
    expect(mails).toHaveLength(1);

    const confirm = await hqApp().request(`/public/waitlist/confirm?t=${tokenOf(mails[0].text)}`);
    expect(confirm.status).toBe(303);
    expect(confirm.headers.get("Location")).toBe("https://site.example/de/warteliste/bestaetigt/");
    expect(stored().confirmed).not.toBeNull();
    expect(t.told().some((s) => s.includes("New on the Sample waiting list (1 confirmed): ada@example.org"))).toBe(true);
    expect((await hqApp().request("/public/waitlist/confirm?t=not-a-real-token-at-all")).status).toBe(404);
  });

  it("refuses bad input, other websites and too many tries, and is off without a waiting list", async () => {
    expect((await join_({ email: "no-address", consent: "yes" })).status).toBe(400);
    expect((await join_({ email: "ada@example.org" })).status).toBe(400); // no consent
    expect((await join_({ email: "ada@example.org", consent: "yes" }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await join_({ email: "bot@example.org", consent: "yes", website: "http://spam" })).status).toBe(200);
    expect(mails).toHaveLength(0); // the hidden field only machines fill in

    waitlistSettings.perVisitor = 2;
    resetWaitlistLimits();
    expect((await join_({ email: "a@example.org", consent: "yes" })).status).toBe(200);
    expect((await join_({ email: "b@example.org", consent: "yes" })).status).toBe(200);
    expect((await join_({ email: "c@example.org", consent: "yes" })).status).toBe(429);
    expect((await join_({ email: "c@example.org", consent: "yes" }, { "CF-Connecting-IP": "198.51.100.1" })).status).toBe(200);

    waitlistSettings.mailsPerHour = 3;
    expect((await join_({ email: "d@example.org", consent: "yes" }, { "CF-Connecting-IP": "198.51.100.2" })).status).toBe(429);

    writeFileSync(website.configFile, JSON.stringify(config(false)));
    expect((await join_({ email: "e@example.org", consent: "yes" })).status).toBe(404);
  });

  it("says when the mail could not go out, and keeps nothing then", async () => {
    waitlistMail.send = async () => {
      throw new Error("Resend 500");
    };
    const r = await join_({ email: "ada@example.org", consent: "yes" });
    expect(r.status).toBe(503);
    const f = waitlistSettings.file();
    expect(existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).entries["ada@example.org"] : undefined).toBeUndefined();
  });
});
