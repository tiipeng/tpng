#!/usr/bin/env node
// Screenshot for agents: node <tools>/screenshot.cjs <url or file> <out.png> [width] [height]
// Uses the shared headless Chromium. The launch options are the ones that work in the runtime's sandbox.
const path = require("path");
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(__dirname, "browsers");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));

(async () => {
  const [target, out, width = "1280", height = "900"] = process.argv.slice(2);
  if (!target || !out) {
    console.error("Usage: node screenshot.cjs <url or file> <out.png> [width] [height]");
    process.exit(2);
  }
  const url = /^https?:|^file:/.test(target) ? target : "file://" + path.resolve(target);
  const browser = await chromium.launch({ headless: true, args: ["--single-process", "--no-zygote", "--disable-gpu"] });
  const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) } });
  await page.goto(url, { waitUntil: "load", timeout: 30000 });
  await page.screenshot({ path: out, fullPage: true });
  console.log("Screenshot saved: " + out);
  await browser.close();
})().catch((e) => { console.error("Screenshot failed: " + e.message); process.exit(1); });
