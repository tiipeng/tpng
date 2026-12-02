import { defineConfig } from "vitest/config";

// Tests import the workspace packages from their sources (export condition "source"), so no build is needed first.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
  test: {
    include: ["packages/*/src/**/*.test.ts", "server/src/**/*.test.ts", "cli/src/**/*.test.ts", "ui/src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    pool: "forks",
    // always the invented example company, never the installation of whoever runs the tests
    env: { AVS_HOME: "", AVS_FOUNDER: "" },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
