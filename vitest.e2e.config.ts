import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/integration.test.ts"],
    setupFiles: ["./test/support/isolateGitEnvironment.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000
  }
});
