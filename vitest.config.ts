import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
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
