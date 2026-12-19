import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests that start an in-memory Postgres take about 3 s each; 5 s (the default) is too close on a busy CI runner.
    testTimeout: 20_000,
    include: [
      "packages/*/src/**/*.test.ts",
      "engines/*/src/**/*.test.ts",
      "worker/src/**/*.test.ts",
      "app/server/**/*.test.ts",
      "app/client/src/**/*.test.ts",
      "examples/**/*.test.ts",
    ],
  },
});
