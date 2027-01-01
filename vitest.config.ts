import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Filesystem/process-heavy suites run in vitest.system.config.ts; both stay in `pnpm check`.
    exclude: [
      "test/integration.test.ts",
      "test/cli.test.ts",
      "test/install.*.test.ts",
      "test/workspace.test.ts",
      "test/wipeIssue.test.ts",
      "test/wrapper.test.ts",
      "test/bootstrap.test.ts",
      "test/onboard.test.ts",
      "test/hookSync.test.ts",
      "test/agentHookSync.test.ts"
    ],
    testTimeout: 15_000,
    globalSetup: ["./test/support/reclaimTmuxServers.ts"],
    setupFiles: ["./test/support/isolateGitEnvironment.ts", "./test/support/yieldEventLoop.ts"]
  }
});
