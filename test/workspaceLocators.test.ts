import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { resolveWorkspaceFromProduct, resolveWorkspaceFromWorktree } from "../src/workspace.js";
import { plainClone } from "./support/plainClones.js";
import { makeTempDirectory } from "./support/workspaceFixture.js";

// Which locator wins is a decision about settings; workspace.test.ts reads them from a real repository.
vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

const fixture = () => {
  const { workspaceRoot: root, cleanup } = makeTempDirectory();
  cleanups.push(cleanup);
  const clone = join(root, "clone"), agent = join(root, "runtime/config.json"), owner = join(root, "owner/config.json");
  mkdirSync(clone);
  for (const [path, agentRoot] of [[agent, clone], [owner, join(root, "elsewhere")]] as const) {
    mkdirSync(dirname(path));
    writeFileSync(path, JSON.stringify({
      project: "app", origin: "https://github.com/example/app.git", branch: "issue-{issue}/{agent}",
      checks: [{ name: "ok", argv: ["true"] }],
      agents: [{ id: "claude", root: agentRoot, launcher: "start-claude.sh" }],
      coordination: {
        installRoot: "/tmp/coordination", cliEntry: "/tmp/coordination/dist/main.js", version: "0.1.0",
        commit: "a".repeat(40), canonicalDigest: "b".repeat(64), installedAt: "2026-08-11T17:40:00.000Z",
        productRoot: clone, cloneRoot: root, vendored: false, bootstrapped: false, ownsInstallRoot: false,
        wroteProductIgnore: false, wroteAgentsMd: false
      }
    }));
  }
  const located = (locators: { agent?: string; owner?: string; id?: string }) => {
    plainClone(clone, {
      "consensus.agentId": locators.id ?? "claude",
      ...(locators.agent === undefined ? {} : { "coord.workspaceConfig": locators.agent }),
      ...(locators.owner === undefined ? {} : { "coord.ownerWorkspaceConfig": locators.owner })
    });
    return () => resolveWorkspaceFromWorktree(clone).configPath;
  };
  return { root, clone, agent, owner, located };
};

it("accepts an agent's own locator and rejects a crossed, relative or missing one", () => {
  const { root, agent, located } = fixture();
  expect(located({ agent })()).toBe(agent);
  expect(located({ agent, id: "codex" })).toThrow("different agent/repository");
  expect(located({ agent: "relative/config.json" })).toThrow("missing or invalid");
  expect(located({ agent: join(root, "missing-agent.json") })).toThrow("missing or invalid");
  expect(() => resolveWorkspaceFromWorktree(root)).toThrow("not a Git worktree");
});

it("never lets an owner locator hide a stale agent one, or the reverse", () => {
  const { root, clone, agent, owner, located } = fixture();
  // Neither an invalid owner binding nor a valid one may stand in for the other role.
  expect(located({ agent, owner: join(root, "missing.json") })).toThrow("different workspaces");
  expect(located({ agent, owner })).toThrow("different workspaces");
  expect(resolveWorkspaceFromProduct(clone).configPath).toBe(owner); // explicit owner selection remains available
  expect(located({ agent: join(root, "missing-agent.json"), owner })).toThrow("different workspaces");
  // Two names for one file do not conflict, and both roles are still checked.
  const alias = join(dirname(agent), "config-alias.json");
  symlinkSync(agent, alias);
  expect(located({ agent, owner: alias })()).toBe(alias);
  expect(located({ agent, owner: alias, id: "codex" })).toThrow("different agent/repository");
});
