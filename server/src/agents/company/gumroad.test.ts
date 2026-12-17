import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentials, paths } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { readInbox, takeInbox } from "../units/messages.js";
import { allSales, forgetGumroadReady, gumroadApi, gumroadRound } from "./gumroad.js";
import { markForSale, projectStatuses, saleSetup } from "./products.js";
import { forgetScoreboard, scoreboardLines } from "./scoreboard.js";

// The company sells worldwide through Gumroad without a sign-in: it writes sale.json, the shell puts the product on
// Gumroad with the founder's token and counts its sales.

let t: TestCompany;
let repo: string;
const saved = { ...gumroadApi };
let calls: { method: string; path: string; form: Record<string, string[]> }[];
let sales: Record<string, unknown>[];
const product = { checkout: "gumroad", name: "Invoice helper", price_cents: 1900, currency: "usd",
  description: "<p>A ready template that checks an invoice before it goes out.</p>", files: ["deliver/guide.pdf"] };
const write = (fields: Record<string, unknown>) => writeFileSync(join(repo, "sale.json"), JSON.stringify(fields));
const round = async () => {
  gumroadApi.lastCheck = 0;
  await gumroadRound();
};

beforeEach(() => {
  t = setUpCompany(true);
  repo = join(t.tmp, "repo");
  companyProjects.root = () => t.tmp;
  mkdirSync(join(repo, "deliver"), { recursive: true });
  writeFileSync(join(repo, "deliver", "guide.pdf"), "%PDF-1.4 guide");
  credentials.get = (name) => (name === "gumroad" ? "gr_test_token" : null);
  forgetGumroadReady();
  calls = [];
  sales = [];
  gumroadApi.call = async (token, method, path, form = []) => {
    expect(token).toBe("gr_test_token");
    const f: Record<string, string[]> = {};
    for (const [k, v] of form) (f[k] ??= []).push(v);
    calls.push({ method, path, form: f });
    if (path === "/files/presign") return { upload_id: "up1", key: "k1", parts: [{ part_number: 1, presigned_url: "https://s3.example.org/p1" }] };
    if (path === "/files/complete") return { file_url: "https://files.example.org/guide.pdf" };
    if (path === "/products" || path.startsWith("/products/")) {
      return { product: { id: "prod1", short_url: "https://studio.gumroad.com/l/invoice", published: true } };
    }
    if (path === "/sales") return { sales: sales.splice(0) };
    return {};
  };
  gumroadApi.put = async () => '"etag1"';
});
afterEach(() => {
  Object.assign(gumroadApi, saved);
  forgetGumroadReady();
  t.restore();
});

describe("Gumroad checkout", () => {
  it("is only offered once the founder stored the token, and sale.json is checked", () => {
    credentials.get = () => null;
    forgetGumroadReady();
    write(product);
    expect(saleSetup(repo)).toContain("not set up yet");
    credentials.get = (name) => (name === "gumroad" ? "gr_test_token" : null);
    forgetGumroadReady();
    write({ ...product, price_cents: 19 });
    expect(saleSetup(repo)).toContain("price_cents");
    write({ ...product, files: ["deliver/missing.zip"] });
    expect(saleSetup(repo)).toContain("missing");
    write(product);
    expect(saleSetup(repo)).toMatchObject({ checkout: "gumroad", name: "Invoice helper", price_cents: 1900, currency: "usd" });
  });

  it("puts a product for sale on Gumroad, updates it only when it changes, and counts its sales", async () => {
    write(product);
    markForSale(repo);
    takeInbox("ceo");
    await round(); // first round: product up, earlier sales taken in quietly
    const create = calls.find((c) => c.method === "POST" && c.path === "/products")!;
    expect(create.form.name).toEqual(["Invoice helper"]);
    expect(create.form.price).toEqual(["1900"]);
    expect(create.form["files[][url]"]).toEqual(["https://files.example.org/guide.pdf"]);
    expect(calls.find((c) => c.path === "/files/complete")!.form["parts[][etag]"]).toEqual(['"etag1"']);
    expect(readInbox("ceo").at(-1)!.text).toContain("live on Gumroad: https://studio.gumroad.com/l/invoice");
    expect(projectStatuses({}, "2000-01-01")[0].delivery).toContain("sold and delivered by Gumroad");

    calls = [];
    await round();
    expect(calls.map((c) => c.path)).toEqual(["/sales"]); // unchanged: nothing uploaded again

    sales.push({ id: "s1", created_at: new Date().toISOString(), product_id: "prod1", product_name: "Invoice helper", price: 1900,
      currency: "usd", email: "buyer@example.com" }, { id: "s0", created_at: new Date().toISOString(), product_id: "prod1",
      product_name: "Invoice helper", price: 0, currency: "usd", email: "test@example.com" });
    takeInbox("ceo");
    await round();
    expect(Object.values(allSales())).toMatchObject([{ amount: 1900, customer: "buyer@example.com", product_folder: repo }]);
    expect(readInbox("ceo").at(-1)!.text).toContain("Sale through Gumroad: Invoice helper for 19.00 USD");
    expect(JSON.parse(readFileSync(join(paths.state, "metrics.json"), "utf8")).paying_customers.value).toBe(1);
    forgetScoreboard(); // every block starts with it
    expect(scoreboardLines().join("\n")).toContain("revenue 19.00 USD from 1 sales; last sale 0 days ago");

    write({ ...product, price_cents: 2900 });
    calls = [];
    await round();
    expect(calls.find((c) => c.method === "PUT" && c.path === "/products/prod1")!.form.price).toEqual(["2900"]);
  });

  it("in a pause puts nothing on Gumroad but still reads the sales; the product follows after the resume", async () => {
    write(product);
    markForSale(repo);
    writeFileSync(join(paths.state, "PAUSE"), "Founder\n");
    await round();
    expect(calls.map((c) => c.path)).toEqual(["/sales"]);
    rmSync(join(paths.state, "PAUSE"));
    await round();
    expect(calls.some((c) => c.method === "POST" && c.path === "/products")).toBe(true);
  });

  it("a pause during one product holds the next, even in the same round", async () => {
    write(product);
    markForSale(repo);
    const other = join(t.tmp, "other");
    mkdirSync(join(other, "deliver"), { recursive: true });
    writeFileSync(join(other, "deliver", "guide.pdf"), "%PDF-1.4 other");
    writeFileSync(join(other, "sale.json"), JSON.stringify({ ...product, name: "Other" }));
    markForSale(other);

    const call = gumroadApi.call;
    gumroadApi.call = async (...args) => {
      if (args[2] === "/products") writeFileSync(join(paths.state, "PAUSE"), "Founder\n");
      return call(...args);
    };
    await round();
    expect(calls.filter((c) => c.path === "/products").map((c) => c.form.name)).toEqual([[product.name]]);
    expect(calls.filter((c) => c.path === "/files/presign")).toHaveLength(1);
    expect(calls.at(-1)!.path).toBe("/sales");

    gumroadApi.call = call;
    rmSync(join(paths.state, "PAUSE"));
    calls = [];
    await round();
    expect(calls.filter((c) => c.path === "/products").map((c) => c.form.name)).toEqual([["Other"]]);
  });
});
