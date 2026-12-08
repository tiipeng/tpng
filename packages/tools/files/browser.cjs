// Chromium for agents in the runtime's sandbox. Without these switches Chromium aborts there with
// "bootstrap_check_in … Permission denied". Usage:
//   const { launch } = require('<tools>/browser.cjs');
//   const browser = await launch();            // like chromium.launch(), options are added
const path = require("path");
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(__dirname, "browsers");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));
const SANDBOX_ARGS = ["--single-process", "--no-zygote", "--disable-gpu"];

async function launch(options = {}) {
  const args = [...new Set([...(options.args || []), ...SANDBOX_ARGS])];
  return chromium.launch({ headless: true, ...options, args });
}

module.exports = { launch, chromium, SANDBOX_ARGS };
