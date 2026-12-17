import { createHash } from "node:crypto";
import { defineConfig } from "vitest/config";

// Tests import the workspace packages from their sources (export condition "source"), so no build is needed first.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
  test: {
    include: ["packages/*/src/**/*.test.ts", "server/src/**/*.test.ts", "cli/src/**/*.test.ts", "ui/src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // HQ's stylesheet is read as text by the test of its dark appearance
    css: { include: [/ui\/src\/styles\.css/] },
    pool: "forks",
    // always the invented example company, never the installation of whoever runs the tests
    env: { AVS_HOME: "", AVS_FOUNDER: "",
      // the vault only, with a key of the tests: never this machine's keychain or master key
      TPNG_SECRETS: "vault", TPNG_MASTER_KEY: createHash("sha256").update("the tests").digest("base64"),
      // git tidies up in the background after a commit, and its lock file came and went while a test compared folders
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false" },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
