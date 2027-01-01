import { defineConfig } from "vitest/config";

/** Filesystem/process-heavy suites split from the fast tier; `pnpm check` runs both. */
export default defineConfig({
  test: {
    globalSetup: ["./test/support/reclaimTmuxServers.ts"],
    include: [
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
    setupFiles: ["./test/support/isolateGitEnvironment.ts", "./test/support/yieldEventLoop.ts"]
  }
});
