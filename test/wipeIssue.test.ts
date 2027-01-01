import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueRuntimePaths, workspaceTerminalGroup } from "../src/paths.js";
import type { TerminalBackend } from "../src/terminal.js";
import { wipeIssue } from "../src/wipeIssue.js";
import { coordinatorConfigSchema } from "../src/state.js";
import { repositoryTemplate } from "./support/repositoryTemplate.js";
import { branchOf, git, headOf, tipOf, tryGit } from "./support/workspaceFixture.js";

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

const template = repositoryTemplate((root) => {
  const product = join(root, "app"), origin = join(root, "origin.git"), claude = join(root, "app-claude");
  mkdirSync(product);
  git(product, "init", "-q", "--initial-branch=main");
  writeFileSync(join(product, "README.md"), "# app\n");
  writeFileSync(join(product, "AGENTS.md"), "# product\n");
  git(product, "add", ".");
  git(product, "commit", "-qm", "init");
  git(product, "clone", "--bare", "-q", product, origin);
  git(product, "remote", "add", "origin", origin);
  git(product, "push", "-q", "-u", "origin", "main");
  git(root, "clone", "-q", origin, claude);
  cpSync(claude, join(root, "app-codex"), { recursive: true });
});

/** A product and two agent clones of one origin, everything on `main`. */
const workspace = () => {
  const { root } = template();
  const coordRoot = join(root, "coord-runtime");
  mkdirSync(coordRoot);
  return { root, coordRoot, origin: join(root, "origin.git"), product: join(root, "app"),
    claude: join(root, "app-claude"), codex: join(root, "app-codex") };
};

const configured = (at: ReturnType<typeof workspace>, ...agents: ("claude" | "codex")[]) => {
  const configPath = join(at.coordRoot, "config.json");
  const config = coordinatorConfigSchema.parse({
    project: "app",
    origin: at.origin,
    agents: agents.map((id) => ({ id, root: at[id], launcher: `start-${id}.sh`, delivery: "both" })),
    branch: "issue-{issue}/{agent}",
    baseBranch: "main",
    profile: agents.length > 1 ? "consensus" : "solo",
    maxRevisionRounds: 3,
    prPolicy: "owner-only",
    digestPaths: [],
    pollIntervalMs: 1000,
    checks: [{ name: "true", argv: ["true"] }],
    coordination: stamp(at.root, at.product)
  });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return { config, configPath, coordRoot: at.coordRoot, terminalCloser: null, log: () => undefined };
};

const commitFile = (repo: string, name: string, message: string): void => {
  writeFileSync(join(repo, name), `${message}\n`);
  git(repo, "add", name);
  git(repo, "commit", "-qm", message);
};

/** Commit an agent's work to its issue branch, publish it, and say which branch that is. */
const publishWork = (clone: string, issue: number, agent: string): string => {
  const branch = `issue-${issue}/${agent}`;
  git(clone, "checkout", "-qb", branch);
  commitFile(clone, "signal.txt", `${agent}: signal`);
  git(clone, "push", "-q", "-u", "origin", branch);
  return branch;
};

const refs = (repo: string): string[] => git(repo, "for-each-ref", "--format=%(refname)").split("\n");
const issueRefs = (repo: string): string[] => refs(repo).filter((ref) => ref.includes("/issue-"));

describe("wipeIssue", () => {
  it.each([true, false])("wipes only the legacy issue's mailbox (frozen root %s)", async frozen => {
    const dir = mkdtempSync(join(tmpdir(), "coord-wipe-"));
    roots.push(dir);
    const outer = join(dir, "runtime"), coordRoot = join(outer, "workspaces", "app");
    const configPath = join(coordRoot, "config.json");
    const completesRoot = join(dir, "configured");
    const config = coordinatorConfigSchema.parse({
      project: "app", origin: "/unused", completesRoot, branch: "issue-{issue}/{agent}", checks: [{ name: "ok", argv: ["true"] }],
      agents: [{ id: "codex", root: join(dir, "missing"), launcher: "start-codex.sh" }]
    });
    const legacy = issueRuntimePaths(outer, 8);
    const stored = join(dir, "frozen");
    const mailboxes = [legacy.completesRoot, completesRoot, stored];
    for (const mailbox of mailboxes) mkdirSync(join(mailbox, "issue-8"), { recursive: true });
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(legacy.issueRoot);
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(legacy.start, JSON.stringify({
      issue: 8, configPath, formatVersion: 3, originalRoster: ["codex"], createdAt: new Date().toISOString(),
      ...(frozen ? { completesRoot: stored } : {})
    }));
    const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
      killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped"
    });
    const outcome = await wipeIssue({ issue: 8, config, configPath, coordRoot, completesRoot, terminalBackend: { detachIssue } });
    expect(outcome.wipedRuntime).toBe(legacy.issueRoot);
    expect(detachIssue).toHaveBeenCalledWith(expect.objectContaining({ root: outer }));
    for (const mailbox of mailboxes) {
      expect(existsSync(join(mailbox, "issue-8"))).toBe(mailbox !== (frozen ? stored : completesRoot));
    }
  });

  it("deletes origin and local issue-N refs including tracking and -final, then wipe cannot resume", async () => {
    const at = workspace();
    const { root, origin, product, claude, codex, coordRoot } = at;
    const mirror = join(coordRoot, "mirror.git");
    for (const [agent, clone] of [["claude", claude], ["codex", codex]] as const) {
      publishWork(clone, 9, agent);
      writeFileSync(join(clone, "signal.txt"), `${agent} unfinished\n`);
      git(clone, "add", "signal.txt");
      mkdirSync(join(clone, ".plans", "issue-9"), { recursive: true });
      writeFileSync(join(clone, ".plans", "issue-9", "plan.md"), "unfinished\n");
    }
    git(claude, "push", "-q", "origin", "issue-9/claude:refs/heads/issue-9/claude-final");
    git(product, "fetch", "-q", "origin");
    git(product, "branch", "issue-9/claude", "origin/issue-9/claude");
    git(coordRoot, "clone", "--bare", "-q", origin, mirror);
    git(mirror, "fetch", "-q", "origin", "+refs/heads/issue-9/*:refs/remotes/origin/issue-9/*");
    for (const repo of [claude, codex, product, mirror, origin]) expect(issueRefs(repo)).not.toEqual([]);

    const options = configured(at, "claude", "codex");
    options.config.ownerUi = "xterm";
    mkdirSync(join(coordRoot, "issue-9", "agents"), { recursive: true });
    // A receipt left in the mailbox outlives the runtime it belongs to: the
    // next run that reuses issue 9 would read it as that agent's completion.
    const completesRoot = join(root, "completes");
    const claudeDrop = join(completesRoot, "issue-9", "claude");
    const keptDrop = join(completesRoot, "issue-10", "claude");
    mkdirSync(claudeDrop, { recursive: true });
    mkdirSync(keptDrop, { recursive: true });
    writeFileSync(join(claudeDrop, "complete"), `${"a".repeat(40)}\n`);
    writeFileSync(join(keptDrop, "complete"), `${"b".repeat(40)}\n`);

    const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
      killedSessions: ["alternate-9"], closedTerminalTitles: ["window-9"], terminalClose: "skipped"
    });
    const outcome = await wipeIssue({ ...options, issue: 9, terminalBackend: { detachIssue }, completesRoot });

    expect(detachIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      issue: 9, namespace: null, terminalGroup: workspaceTerminalGroup(coordRoot),
      root: coordRoot, settings: expect.objectContaining({ kind: "xterm" }),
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
    for (const clone of [claude, codex]) {
      expect(branchOf(clone)).toBe("main");
      expect(existsSync(join(clone, ".plans"))).toBe(false);
      expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# product\n");
    }
    // Base comes back with ordinary index flags on the product's instructions.
    expect(git(claude, "ls-files", "-v", "--", "AGENTS.md")).toMatch(/^H /);
    for (const repo of [claude, codex, product, mirror, origin]) expect(issueRefs(repo)).toEqual([]);
    expect(tryGit(claude, "checkout", "issue-9/claude").exitCode).not.toBe(0);
  });

  it("keeps the reserved coordinator-evidence branch unless --delete-evidence", async () => {
    const at = workspace();
    publishWork(at.claude, 11, "claude");
    const evidence = "refs/heads/issue-11/coordinator-evidence", scratch = "refs/heads/issue-11/owner-scratch";
    git(at.claude, "push", "-q", "origin", `HEAD:${evidence}`, `HEAD:${scratch}`);
    const options = { ...configured(at, "claude"), issue: 11 };

    expect((await wipeIssue(options)).deletedRemoteBranches).toEqual(["issue-11/claude"]);
    expect(issueRefs(at.origin)).toEqual([evidence, scratch]);

    const removed = await wipeIssue({ ...options, deleteEvidence: true });
    expect(removed.deletedRemoteBranches).toContain("issue-11/coordinator-evidence");
    expect(issueRefs(at.origin)).toEqual([scratch]);
  });

  it("keeps product-local issue branches that have owner commits or uncommitted work", async () => {
    const at = workspace();
    const { product, claude, codex } = at;
    publishWork(claude, 9, "claude");
    publishWork(codex, 9, "codex");
    git(product, "fetch", "-q", "origin");
    git(product, "checkout", "-qb", "issue-9/claude", "origin/issue-9/claude");
    commitFile(product, "owner.md", "owner work on claude branch");
    const ownerWork = headOf(product);
    git(product, "checkout", "-qb", "issue-9/codex", "origin/issue-9/codex");
    writeFileSync(join(product, "scratch.txt"), "uncommitted\n");

    const outcome = await wipeIssue({ ...configured(at, "claude", "codex"), issue: 9 });

    expect(outcome.keptProductBranches.sort()).toEqual(["issue-9/claude", "issue-9/codex"]);
    expect(branchOf(product)).toBe("issue-9/codex");
    expect(existsSync(join(product, "scratch.txt"))).toBe(true);
    // The branches stay; the tracking refs and origin's copies go.
    expect(issueRefs(product)).toEqual(["refs/heads/issue-9/claude", "refs/heads/issue-9/codex"]);
    expect(tipOf(product, "issue-9/claude")).toBe(ownerWork);
    expect(issueRefs(at.origin)).toEqual([]);
    expect(branchOf(claude)).toBe("main");
  });

  it("keeps origin when the product pushed commits the clone does not have", async () => {
    const at = workspace();
    const { product } = at;
    publishWork(at.claude, 4, "claude");
    git(product, "fetch", "-q", "origin");
    git(product, "checkout", "-qb", "issue-4/claude", "origin/issue-4/claude");
    commitFile(product, "owner.md", "owner pushed ahead of clone");
    git(product, "push", "-q", "origin", "issue-4/claude");

    const outcome = await wipeIssue({ ...configured(at, "claude"), issue: 4 });

    expect(outcome.keptProductBranches).toEqual(["issue-4/claude"]);
    expect(outcome.deletedRemoteBranches).not.toContain("issue-4/claude");
    expect(issueRefs(at.origin)).toEqual(["refs/heads/issue-4/claude"]);
    expect(issueRefs(product)).toEqual(["refs/heads/issue-4/claude", "refs/remotes/origin/issue-4/claude"]);
    expect(branchOf(product)).toBe("issue-4/claude");
  });

  it("wipes a clean issue clone through its local base when origin is unavailable", async () => {
    const at = workspace();
    const { claude } = at;
    git(claude, "checkout", "-qb", "issue-3/claude");
    const issueTip = headOf(claude);
    const runtimeSentinel = join(at.coordRoot, "issue-3", "keep.txt");
    mkdirSync(join(at.coordRoot, "issue-3"));
    writeFileSync(runtimeSentinel, "remove\n");
    for (const gone of [at.origin, at.product]) rmSync(gone, { recursive: true });

    const outcome = await wipeIssue({ ...configured(at, "claude"), issue: 3 });

    expect(outcome.resetClones).toEqual([claude]);
    expect(branchOf(claude)).toBe("main");
    expect(headOf(claude)).toBe(issueTip);
    expect(issueRefs(claude)).toEqual([]);
    expect(existsSync(runtimeSentinel)).toBe(false);
  });

  it("refuses dirty clones without --force, and discards their work with it", async () => {
    const at = workspace();
    const { claude } = at;
    const dirty = join(claude, "dirty.txt");
    writeFileSync(dirty, "nope\n");
    const runtimeSentinel = join(at.coordRoot, "issue-3", "keep.txt");
    mkdirSync(join(at.coordRoot, "issue-3"));
    writeFileSync(runtimeSentinel, "keep\n");
    const beforeHead = headOf(claude);
    for (const gone of [at.origin, at.product]) rmSync(gone, { recursive: true });
    const options = { ...configured(at, "claude"), issue: 3 };

    await expect(wipeIssue(options)).rejects.toThrow(/uncommitted changes/);
    expect(headOf(claude)).toBe(beforeHead);
    expect(git(claude, "status", "--porcelain")).toBe("?? dirty.txt");
    expect(readFileSync(runtimeSentinel, "utf8")).toBe("keep\n");

    await wipeIssue({ ...options, force: true });
    expect(existsSync(dirty)).toBe(false);
    expect(existsSync(runtimeSentinel)).toBe(false);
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
    const at = workspace();
    const mirror = join(at.coordRoot, "mirror.git");
    cpSync(at.origin, mirror, { recursive: true });
    const pin = headOf(at.claude);
    for (const gone of [at.claude, at.product]) rmSync(gone, { recursive: true });
    const worktree = join(at.coordRoot, "issue-4", "worktrees", `claude-${pin.slice(0, 8)}`);
    git(mirror, "worktree", "add", "-q", "--detach", worktree, pin);
    expect(git(mirror, "worktree", "list")).toContain(worktree);

    await wipeIssue({ ...configured(at, "claude"), issue: 4 });

    expect(existsSync(worktree)).toBe(false);
    expect(git(mirror, "worktree", "list")).not.toContain(worktree);
  });

  it("passes saved agents missing from current config to teardown", async () => {
    const at = workspace();
    const issueDir = join(at.coordRoot, "issue-5");
    mkdirSync(issueDir, { recursive: true });
    const opts = configured(at, "claude");
    writeFileSync(join(issueDir, "start.json"), JSON.stringify({
      formatVersion: 4,
      issue: 5,
      issueSessionId: "issue-5:" + "a".repeat(40),
      baselineSha: "a".repeat(40),
      profile: "reviewed",
      originalRoster: ["claude", "codex"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "coord-open-unmerged",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "d".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin: at.origin,
      coordRoot: at.coordRoot,
      configPath: opts.configPath,
      agents: [
        { id: "claude", root: at.claude, launcher: "./start-claude.sh", delivery: "both" },
        { id: "codex", root: join(at.coordRoot, "missing-codex"), launcher: "./start-codex.sh", delivery: "both" }
      ],
      checks: [],
      verify: { precommit: [], prepush: [] },
      workflowCriticalPrefixes: [],
      workflowCriticalFiles: [],
      pollIntervalMs: 1000,
      contextPaths: [],
      createdAt: "2026-01-01T00:00:00.000Z"
    }));
    const seenAgentIds: string[] = [];
    await wipeIssue({
      ...opts,
      issue: 5,
      terminalBackend: {
        detachIssue: async (detachOptions) => {
          seenAgentIds.push(...detachOptions.agentIds);
          return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
        }
      }
    });
    expect(seenAgentIds).toEqual(["claude", "codex"]);
  });
});
