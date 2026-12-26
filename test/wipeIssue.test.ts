import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceTerminalGroup } from "../src/paths.js";
import type { TerminalBackend } from "../src/terminal.js";
import { wipeIssue } from "../src/wipeIssue.js";
import { coordinatorConfigSchema, initializeOperationalState } from "../src/state.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { git, tryGit } from "./support/workspaceFixture.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const stamp = (workspace: string, product: string) => ({
  installRoot: workspace,
  cliEntry: join(workspace, "coord"),
  version: "0.0.0",
  commit: "a".repeat(40),
  canonicalDigest: "b".repeat(64),
  installedAt: "2026-08-12T00:00:00.000Z",
  productRoot: product,
  cloneRoot: workspace,
  vendored: false,
  bootstrapped: false,
  ownsInstallRoot: false,
  wroteProductIgnore: false,
  wroteAgentsMd: false
});

const initClone = (path: string, origin: string): void => {
  mkdirSync(path, { recursive: true });
  git(path, "clone", "-q", origin, path);
  git(path, "config", "user.name", "Fixture");
  git(path, "config", "user.email", "fixture@example.com");
};

/**
 * Git for the mirror, with the ambient repository redirectors scrubbed.
 *
 * The suite can run inside a Git hook — the pre-commit check does exactly that —
 * and a hook exports `GIT_DIR` and `GIT_INDEX_FILE` for the repository being
 * committed. Inherited, they redirect `worktree add` at that index and it fails
 * with `.git/index: index file open failed`. `src/gitExec.ts` scrubs the same
 * variables for the same reason; this is the fixture-side equivalent.
 */
const mirrorGit = (cwd: string, ...args: string[]): string => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
};

describe("wipeIssue", () => {
  it("deletes origin and local issue-N refs including tracking and -final, then wipe cannot resume", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const codex = join(workspace, "app-codex");
    const coordRoot = join(workspace, "coord-runtime");
    const mirror = join(coordRoot, "mirror.git");
    mkdirSync(coordRoot, { recursive: true });

    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");

    initClone(claude, origin);
    initClone(codex, origin);
    for (const clone of [claude, codex]) {
      const agent = clone.endsWith("claude") ? "claude" : "codex";
      const branch = `issue-9/${agent}`;
      git(clone, "checkout", "-qb", branch);
      writeFileSync(join(clone, "signal.txt"), `${agent}\n`);
      git(clone, "add", "signal.txt");
      git(clone, "commit", "-qm", `${agent}: signal`);
      git(clone, "push", "-q", "-u", "origin", branch);
      writeFileSync(join(clone, "signal.txt"), `${agent} unfinished\n`);
      git(clone, "add", "signal.txt");
      mkdirSync(join(clone, ".plans", "issue-9"), { recursive: true });
      writeFileSync(join(clone, ".plans", "issue-9", "plan.md"), "unfinished\n");
    }
    git(claude, "push", "-q", origin, "issue-9/claude:refs/heads/issue-9/claude-final");
    git(product, "fetch", "-q", "origin");
    git(product, "branch", "issue-9/claude", "origin/issue-9/claude");
    git(claude, "fetch", "-q", "origin");
    git(codex, "fetch", "-q", "origin");
    git(coordRoot, "clone", "--bare", "-q", origin, mirror);
    git(mirror, "fetch", "-q", "origin", "+refs/heads/issue-9/*:refs/remotes/origin/issue-9/*");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [
        { id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" },
        { id: "codex", root: codex, launcher: "start-codex.sh", delivery: "both" }
      ],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "consensus",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    mkdirSync(join(coordRoot, "issue-9", "agents"), { recursive: true });
    // A receipt left in the mailbox outlives the runtime it belongs to: the
    // next run that reuses issue 9 would read it as that agent's completion.
    const completesRoot = join(workspace, "completes");
    const claudeDrop = join(completesRoot, "issue-9", "claude");
    const keptDrop = join(completesRoot, "issue-10", "claude");
    mkdirSync(claudeDrop, { recursive: true });
    mkdirSync(keptDrop, { recursive: true });
    writeFileSync(join(claudeDrop, "complete"), `${"a".repeat(40)}\n`);
    writeFileSync(join(keptDrop, "complete"), `${"b".repeat(40)}\n`);

    const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
      killedSessions: ["alternate-9"], closedTerminalTitles: ["window-9"], terminalClose: "skipped"
    });
    const outcome = await wipeIssue({
      issue: 9,
      terminalBackend: { detachIssue },
      config,
      configPath,
      coordRoot,
      completesRoot,
      terminalCloser: null,
      log: () => undefined
    });

    expect(detachIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      issue: 9, namespace: null, terminalGroup: workspaceTerminalGroup(coordRoot),
      agentIds: ["claude", "codex"], terminalCloser: null, dryRun: false
    }));
    expect(outcome.killedSessions).toEqual(["alternate-9"]);
    expect(outcome.closedTerminalTitles).toEqual(["window-9"]);
    expect(outcome.resetClones).toEqual([claude, codex]);
    expect(outcome.deletedRemoteBranches.sort()).toEqual([
      "issue-9/claude",
      "issue-9/claude-final",
      "issue-9/codex"
    ]);
    expect(outcome.wipedRuntime).toBe(join(coordRoot, "issue-9"));
    expect(existsSync(join(coordRoot, "issue-9"))).toBe(false);
    expect(outcome.wipedCompletes).toBe(join(completesRoot, "issue-9"));
    expect(existsSync(join(completesRoot, "issue-9"))).toBe(false);
    // Only this issue: another issue's receipts are not this wipe's business.
    expect(existsSync(join(keptDrop, "complete"))).toBe(true);
    expect(git(claude, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(codex, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(join(claude, ".plans"))).toBe(false);
    expect(existsSync(join(codex, ".plans"))).toBe(false);
    expect(tryGit(claude, "show-ref", "--verify", "--quiet", "refs/heads/issue-9/claude").exitCode).not.toBe(0);
    expect(tryGit(claude, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-9/claude").exitCode).not.toBe(
      0
    );
    expect(tryGit(claude, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-9/claude-final").exitCode).not.toBe(
      0
    );
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/heads/issue-9/claude").exitCode).not.toBe(0);
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-9/claude").exitCode).not.toBe(
      0
    );
    expect(tryGit(mirror, "show-ref", "--verify", "--quiet", "refs/heads/issue-9/claude").exitCode).not.toBe(0);
    expect(tryGit(mirror, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-9/claude").exitCode).not.toBe(0);
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-9/claude").exitCode).not.toBe(0);
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-9/claude-final").exitCode).not.toBe(
      0
    );
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-9/codex").exitCode).not.toBe(0);
    expect(tryGit(claude, "checkout", "issue-9/claude").exitCode).not.toBe(0);
  });

  it("keeps the reserved coordinator-evidence branch unless --delete-evidence", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-evidence-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "coord-runtime");
    mkdirSync(coordRoot, { recursive: true });

    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");

    initClone(claude, origin);
    git(claude, "checkout", "-qb", "issue-11/claude");
    writeFileSync(join(claude, "signal.txt"), "claude\n");
    git(claude, "add", "signal.txt");
    git(claude, "commit", "-qm", "claude: signal");
    git(claude, "push", "-q", "-u", "origin", "issue-11/claude");
    git(claude, "push", "-q", "origin", "HEAD:refs/heads/issue-11/coordinator-evidence");
    git(claude, "push", "-q", "origin", "HEAD:refs/heads/issue-11/owner-scratch");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "solo",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    const kept = await wipeIssue({
      issue: 11,
      config,
      configPath,
      coordRoot,
      terminalCloser: null,
      log: () => undefined
    });

    expect(kept.deletedRemoteBranches).toEqual(["issue-11/claude"]);
    expect(kept.deletedRemoteBranches).not.toContain("issue-11/coordinator-evidence");
    expect(kept.deletedRemoteBranches).not.toContain("issue-11/owner-scratch");
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-11/coordinator-evidence").exitCode).toBe(0);
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-11/owner-scratch").exitCode).toBe(0);

    const removed = await wipeIssue({
      issue: 11,
      config,
      configPath,
      coordRoot,
      deleteEvidence: true,
      terminalCloser: null,
      log: () => undefined
    });
    expect(removed.deletedRemoteBranches).toContain("issue-11/coordinator-evidence");
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-11/coordinator-evidence").exitCode).not.toBe(
      0
    );
  });

  it("keeps product-local issue branches that have owner commits or uncommitted work", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-owner-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const codex = join(workspace, "app-codex");
    const coordRoot = join(workspace, "coord-runtime");
    mkdirSync(coordRoot, { recursive: true });

    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");

    initClone(claude, origin);
    initClone(codex, origin);
    for (const clone of [claude, codex]) {
      const agent = clone.endsWith("claude") ? "claude" : "codex";
      const branch = `issue-9/${agent}`;
      git(clone, "checkout", "-qb", branch);
      writeFileSync(join(clone, "signal.txt"), `${agent}\n`);
      git(clone, "add", "signal.txt");
      git(clone, "commit", "-qm", `${agent}: signal`);
      git(clone, "push", "-q", "-u", "origin", branch);
    }
    git(product, "fetch", "-q", "origin");
    git(product, "checkout", "-qb", "issue-9/claude", "origin/issue-9/claude");
    writeFileSync(join(product, "owner.md"), "owner commit\n");
    git(product, "add", "owner.md");
    git(product, "commit", "-qm", "owner work on claude branch");
    git(product, "checkout", "-qb", "issue-9/codex", "origin/issue-9/codex");
    writeFileSync(join(product, "scratch.txt"), "uncommitted\n");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [
        { id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" },
        { id: "codex", root: codex, launcher: "start-codex.sh", delivery: "both" }
      ],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "consensus",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    const outcome = await wipeIssue({
      issue: 9,
      config,
      configPath,
      coordRoot,
      terminalCloser: null,
      log: () => undefined
    });

    expect(outcome.keptProductBranches.sort()).toEqual(["issue-9/claude", "issue-9/codex"]);
    expect(git(product, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-9/codex");
    expect(existsSync(join(product, "scratch.txt"))).toBe(true);
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/heads/issue-9/claude").exitCode).toBe(0);
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/heads/issue-9/codex").exitCode).toBe(0);
    expect(git(product, "log", "-1", "--format=%s", "issue-9/claude")).toBe("owner work on claude branch");
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-9/claude").exitCode).not.toBe(
      0
    );
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-9/codex").exitCode).not.toBe(0);
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-9/claude").exitCode).not.toBe(0);
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-9/codex").exitCode).not.toBe(0);
    expect(git(claude, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("keeps origin when the product pushed commits the clone does not have", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-ahead-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "runtime");
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");
    initClone(claude, origin);
    git(claude, "checkout", "-qb", "issue-4/claude");
    writeFileSync(join(claude, "signal.txt"), "claude\n");
    git(claude, "add", "signal.txt");
    git(claude, "commit", "-qm", "claude: signal");
    git(claude, "push", "-q", "-u", "origin", "issue-4/claude");
    git(product, "fetch", "-q", "origin");
    git(product, "checkout", "-qb", "issue-4/claude", "origin/issue-4/claude");
    writeFileSync(join(product, "owner.md"), "pushed owner work\n");
    git(product, "add", "owner.md");
    git(product, "commit", "-qm", "owner pushed ahead of clone");
    git(product, "push", "-q", "origin", "issue-4/claude");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "solo",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    const outcome = await wipeIssue({
      issue: 4,
      config,
      configPath,
      coordRoot,
      terminalCloser: null,
      log: () => undefined
    });

    expect(outcome.keptProductBranches).toEqual(["issue-4/claude"]);
    expect(outcome.deletedRemoteBranches).not.toContain("issue-4/claude");
    expect(tryGit(product, "ls-remote", "--exit-code", "--heads", "origin", "issue-4/claude").exitCode).toBe(0);
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/heads/issue-4/claude").exitCode).toBe(0);
    expect(tryGit(product, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-4/claude").exitCode).toBe(0);
    expect(git(product, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-4/claude");
  });

  it("returns to base with the product instructions and ordinary index flags", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-skip-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "runtime");
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    writeFileSync(join(product, "AGENTS.md"), "# product\n");
    git(product, "add", "README.md", "AGENTS.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");
    initClone(claude, origin);
    git(claude, "checkout", "-qb", "issue-3/claude");
    git(claude, "push", "-q", "-u", "origin", "issue-3/claude");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "solo",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    await wipeIssue({
      issue: 3,
      config,
      configPath,
      coordRoot,
      force: true,
      terminalCloser: null,
      log: () => undefined
    });

    expect(git(claude, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readFileSync(join(claude, "AGENTS.md"), "utf8")).toBe("# product\n");
    expect(git(claude, "ls-files", "-v", "--", "AGENTS.md")).toMatch(/^H /);
    expect(tryGit(claude, "show-ref", "--verify", "--quiet", "refs/heads/issue-3/claude").exitCode).not.toBe(0);
    expect(tryGit(claude, "show-ref", "--verify", "--quiet", "refs/remotes/origin/issue-3/claude").exitCode).not.toBe(
      0
    );
  });

  it("wipes a clean issue clone through its local base when origin is unavailable", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-offline-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "runtime");
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    initClone(claude, origin);
    git(claude, "checkout", "-qb", "issue-3/claude");
    const issueTip = git(claude, "rev-parse", "HEAD");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "solo",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    const runtimeSentinel = join(coordRoot, "issue-3", "keep.txt");
    mkdirSync(join(coordRoot, "issue-3"), { recursive: true });
    writeFileSync(runtimeSentinel, "remove\n");
    rmSync(origin, { recursive: true, force: true });

    const outcome = await wipeIssue({
      issue: 3,
      config,
      configPath,
      coordRoot,
      terminalCloser: null,
      log: () => undefined
    });

    expect(outcome.resetClones).toEqual([claude]);
    expect(git(claude, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(claude, "rev-parse", "HEAD")).toBe(issueTip);
    expect(tryGit(claude, "show-ref", "--verify", "--quiet", "refs/heads/issue-3/claude").exitCode).not.toBe(0);
    expect(existsSync(runtimeSentinel)).toBe(false);
  });

  it("refuses dirty clones without --force", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-dirty-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "runtime");
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");
    initClone(claude, origin);
    writeFileSync(join(claude, "dirty.txt"), "nope\n");

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "solo",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    const runtimeSentinel = join(coordRoot, "issue-3", "keep.txt");
    mkdirSync(join(coordRoot, "issue-3"), { recursive: true });
    writeFileSync(runtimeSentinel, "keep\n");
    const beforeHead = git(claude, "rev-parse", "HEAD");
    const beforeStatus = git(claude, "status", "--porcelain");

    await expect(
      wipeIssue({ issue: 3, config, configPath, coordRoot, terminalCloser: null, log: () => undefined })
    ).rejects.toThrow(/uncommitted changes/);
    expect(existsSync(join(claude, "dirty.txt"))).toBe(true);
    expect(git(claude, "rev-parse", "HEAD")).toBe(beforeHead);
    expect(git(claude, "status", "--porcelain")).toBe(beforeStatus);
    expect(readFileSync(runtimeSentinel, "utf8")).toBe("keep\n");
  });
  /**
   * A materialized worktree is registered in the bare mirror. Deleting the
   * runtime tree without unregistering it first leaves a dangling entry, and a
   * later `worktree add` on a reused path then fails against a directory that
   * is not there. `git worktree prune` cannot fix it afterwards either: prune
   * only collects registrations whose directory is already gone, so running it
   * before the delete collects nothing.
   */
  it("unregisters materialized worktrees before deleting the runtime", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-worktrees-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "runtime");
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");
    initClone(claude, origin);

    const mirror = join(coordRoot, "mirror.git");
    mirrorGit(workspace, "clone", "--bare", "-q", origin, mirror);
    const pin = mirrorGit(mirror, "rev-parse", "HEAD");
    const worktree = join(coordRoot, "issue-4", "worktrees", `claude-${pin.slice(0, 8)}`);
    mkdirSync(join(coordRoot, "issue-4", "worktrees"), { recursive: true });
    mirrorGit(mirror, "worktree", "add", "--detach", worktree, pin);
    expect(mirrorGit(mirror, "worktree", "list")).toContain(worktree);

    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app",
      origin,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "solo",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    await wipeIssue({ issue: 4, config, configPath, coordRoot, terminalCloser: null, log: () => undefined });

    expect(existsSync(worktree)).toBe(false);
    expect(mirrorGit(mirror, "worktree", "list")).not.toContain(worktree);
  });

  it("keeps the frozen owner UI identity after runtime removal starts", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-wipe-ui-"));
    roots.push(workspace);
    const origin = join(workspace, "origin.git");
    const product = join(workspace, "app");
    const claude = join(workspace, "app-claude");
    const coordRoot = join(workspace, "coord-runtime");
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(product, { recursive: true });
    git(product, "init", "-q", "--initial-branch=main");
    git(product, "config", "user.name", "Fixture");
    git(product, "config", "user.email", "fixture@example.com");
    writeFileSync(join(product, "README.md"), "# app\n");
    git(product, "add", "README.md");
    git(product, "commit", "-qm", "init");
    git(product, "clone", "--bare", "-q", product, origin);
    git(product, "remote", "add", "origin", origin);
    git(product, "push", "-q", "-u", "origin", "main");
    initClone(claude, origin);
    git(claude, "checkout", "-qb", "issue-12/claude");
    git(coordRoot, "clone", "--bare", "-q", origin, join(coordRoot, "mirror.git"));
    const configPath = join(coordRoot, "config.json");
    const config = coordinatorConfigSchema.parse({
      project: "app", origin, ownerUi: "terminal",
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      branch: "issue-{issue}/{agent}", baseBranch: "main", profile: "solo",
      maxRevisionRounds: 3, prPolicy: "owner-only", digestPaths: [], pollIntervalMs: 1000,
      checks: [{ name: "true", argv: ["true"] }],
      coordination: stamp(workspace, product)
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    const paths = issueRuntimePaths(coordRoot, 12);
    createIssueRuntime(paths, ["claude"]);
    initializeOperationalState(paths, {
      issue: 12,
      issueSessionId: `issue-12:${"a".repeat(40)}`,
      baselineSha: "a".repeat(40),
      profile: "solo",
      originalRoster: ["claude"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin,
      coordRoot,
      configPath,
      agents: [{ id: "claude", root: claude, launcher: "start-claude.sh", delivery: "both" }],
      checks: [{ name: "true", argv: ["true"] }],
      pollIntervalMs: 1000,
      ownerUi: { kind: "xterm", fontFamily: "monospace", fontSize: 16 }
    });
    const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
      killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped"
    });
    await wipeIssue({
      issue: 12, terminalBackend: { detachIssue }, config, configPath, coordRoot,
      terminalCloser: null, log: () => undefined, force: true
    });
    expect(detachIssue).toHaveBeenCalledWith(expect.objectContaining({
      ownerUi: { kind: "xterm", fontFamily: "monospace", fontSize: 16 }
    }));
  });
});
