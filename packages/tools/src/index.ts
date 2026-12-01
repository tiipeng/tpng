import { fileURLToPath } from "node:url";

/**
 * Browser and screenshot helpers for agents. The installer copies them into the installation's tools folder, next to
 * the shared Playwright and Chromium.
 */
export const TOOL_FILES = ["browser.cjs", "screenshot.cjs"].map((name) => ({
  name,
  source: fileURLToPath(new URL(`../files/${name}`, import.meta.url)),
}));
