import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { localConfigGet } from "../src/gitExec.js";
import { assertRequiredArtifact, resolveHookBinding } from "../src/hookPolicy.js";
import {
  canonicalSourceDigest, inspectCloneHooks, readHookManifest, removeCloneHooks, writeCloneHooks, type HookManifest, type HookMode
} from "../src/hookSync.js";
import { agentRuntimePaths, createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { configureCloneIdentity } from "../src/setupWorkspace.js";
import { hookSeatSnapshotPath, initializeOperationalState, mutateCursorsState, readConfig, type VerifyConfig, type WorkspaceDeclaration } from "../src/state.js";
import { workspaceLocationFromConfig } from "../src/workspace.js";
import { changePlainClone } from "./support/plainClones.js";
import {
  agentSettings, configuredWorkspace, gitRepo, installOnce, plainInstall, product, recordedEffects, tempDirectory, trackedProduct
} from "./support/installFixture.js";
import {
  addConfig,
  declaredChecks,
  failingPrecommit,
  git,
  passingVerify,
  repoRoot,
  tryGit,
  type LocalProduct,
  type ProductKind
} from "./support/workspaceFixture.js";

vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

const wiring = (clone: string, mode: HookMode = "shim") => ({
  clone, installRoot: repoRoot, version: "0.0.0", sourceCommit: "c".repeat(40), canonicalDigest: canonicalSourceDigest(repoRoot),
  mode, dryRun: false, location: { hooksDir: join(clone, ".git/hooks"), hooksPath: null }
});

/**
 * A committed clone wired as `install` wires one: the hooks, the settings they
 * read and the workspace config. The rest of an install has no part in what the
 * hooks do; "vendored delivery" below runs them from a real one.
 * `verify: null` models a manually authored config with undeclared verification.
 */
const wiredWith = <T extends LocalProduct>(make: (kind: ProductKind, name: string) => T) =>
  (verify: VerifyConfig | null = passingVerify, kind: ProductKind = "go", extra: Partial<WorkspaceDeclaration> = {}, mode: HookMode = "shim") => {
    const fixture = make(kind, "myserver-claude");
    const workspace = configuredWorkspace({
      productRoot: join(fixture.workspaceRoot, "myserver"), coordRoot: fixture.coordRoot, stamp: { vendored: mode === "vendor" },
      config: { declared: { checks: declaredChecks, ...extra, ...(verify === null ? {} : { verify }) } }
    });
    const { configPath, config } = workspace, clone = fixture.productRoot;
    if (verify === null) {
      // Onboarding records an explicit empty list; remove it only for the
      // legacy/hand-authored undeclared-policy cases exercised by these tests.
      delete config.verify;
      workspace.save(config);
    }
    const { "coord.installRoot": installRoot, ...settings } = agentSettings("claude", workspace);
    addConfig(clone, mode === "vendor" ? settings : { ...settings, "coord.installRoot": installRoot! });
    writeCloneHooks(wiring(clone, mode));
    return { fixture, clone, configPath };
  };

/** With an origin that can be pushed to; most cases need only the clone. */
const wiredToOrigin = wiredWith(product);
const wired = wiredWith(trackedProduct);

/** The manifest, asserted readable — every test here installs one first. */
const manifestOf = (clone: string, hooksDir = join(clone, ".git/hooks")): HookManifest => {
  const read = readHookManifest(clone, hooksDir);
  if (read.kind !== "ok") throw new Error(`expected a valid manifest, got ${read.kind}`);
  return read.manifest;
};

/** Put the clone on a branch the agent owns, with something staged to commit. */
const stageWork = (clone: string, branch = "issue-1/claude", file = "cmd/feature.go"): void => {
  git(clone, "checkout", "-q", "-b", branch);
  writeFileSync(join(clone, file), "package main\n");
  git(clone, "add", "-A");
};

describe("agent-clone hook wiring", () => {
  it("installs shims that carry no policy and exec the canonical bodies", () => {
    const { clone, hooksDir } = plainInstall();
    const shim = readFileSync(join(hooksDir, "pre-commit"), "utf8");
    expect(shim).toContain('exec "$body"');
    expect(shim).toContain("coord.installRoot");
    expect(shim).not.toContain("package.json");

    const manifest = manifestOf(clone, hooksDir);
    expect(manifest.mode).toBe("shim");
    expect(Object.keys(manifest.files).sort()).toEqual([
      "commit-msg",
      "post-commit",
      "post-merge",
      "pre-commit",
      "pre-push"
    ]);
  });

  it("blocks commit and push when the install root is unset", () => {
    const { clone } = wiredToOrigin();
    stageWork(clone);
    git(clone, "config", "--local", "--unset", "coord.installRoot");

    const committed = tryGit(clone, "commit", "-m", "Claude: work");
    expect(committed.exitCode).not.toBe(0);
    expect(committed.stderr).toContain("HOOK BLOCKED");
    expect(committed.stderr).toContain("coord install");

    git(clone, "config", "--local", "coord.installRoot", repoRoot);
    git(clone, "commit", "-qm", "Claude: work");
    git(clone, "config", "--local", "--unset", "coord.installRoot");

    const pushed = tryGit(clone, "push", "-q", "origin", "issue-1/claude");
    expect(pushed.exitCode).not.toBe(0);
    expect(pushed.stderr).toContain("HOOK BLOCKED");
  });

  it("blocks when the install root points at a directory that no longer exists", () => {
    const { clone, fixture } = wired();
    stageWork(clone);
    git(clone, "config", "--local", "coord.installRoot", join(fixture.workspaceRoot, "moved-away"));

    const committed = tryGit(clone, "commit", "-m", "Claude: work");
    expect(committed.exitCode).not.toBe(0);
    expect(committed.stderr).toContain("has no executable githooks/pre-commit");
  });

  it("enforces branch ownership and the commit-message prefix", () => {
    const { clone } = wired();
    stageWork(clone, "issue-1/codex");
    const foreign = tryGit(clone, "commit", "-m", "Claude: work");
    expect(foreign.exitCode).not.toBe(0);
    expect(foreign.stderr).toContain("belongs to agent 'codex'");

    git(clone, "checkout", "-q", "-b", "issue-1/claude");
    const unprefixed = tryGit(clone, "commit", "-m", "work without a label");
    expect(unprefixed.exitCode).not.toBe(0);
    expect(unprefixed.stderr).toContain("must start with 'Claude: '");

    expect(tryGit(clone, "commit", "-m", "Claude: work").exitCode).toBe(0);
  });

  it("blocks when agentId is unset but the coordination wiring remains", () => {
    // The wiring is what makes this an agent clone. Keying the decision on the
    // id alone let a single `git config --unset` skip branch ownership, the
    // commit prefix, and the declared verify in a fully installed clone.
    const { clone } = wiredToOrigin();
    stageWork(clone);
    git(clone, "config", "--local", "--unset", "consensus.agentId");

    const committed = tryGit(clone, "commit", "-m", "ungated");
    expect(committed.exitCode).not.toBe(0);
    expect(committed.stderr).toContain("coordination install wiring");

    const pushed = tryGit(clone, "push", "origin", "issue-1/claude");
    expect(pushed.exitCode).not.toBe(0);
  });

  it("still fails closed when an agent clone's identity is malformed", () => {
    const { clone } = wired();
    stageWork(clone);
    git(clone, "config", "--local", "consensus.agentId", "Not A Valid Id");

    const committed = tryGit(clone, "commit", "-m", "Claude: work");
    expect(committed.exitCode).not.toBe(0);
    expect(committed.stderr).toContain("is not a valid agent id");
  });

  it("unsets a legacy core.hooksPath so the installed hooks are the ones git runs", () => {
    const { productRoot: clone } = gitRepo();
    addConfig(clone, { "core.hooksPath": "githooks" });
    expect(writeCloneHooks({ ...wiring(clone), location: undefined })).toMatchObject({ clearedHooksPath: true, hooksDir: join(realpathSync(clone), ".git/hooks") });
    expect(localConfigGet(clone, "core.hooksPath")).toBeNull();
  });
});

describe("declared verification in the hooks", () => {
  it.each([false, true])("keeps product checks on their Node while selecting the coordinator Node (vendor=%s)", (vendor) => {
    const verify = { precommit: [{ name: "product-node", argv: ["node", "--product-check"] }], prepush: [] };
    const { clone, fixture } = wired(verify, "go", {}, vendor ? "vendor" : "shim");
    const bin = join(fixture.workspaceRoot, "old-node");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), "#!/bin/sh\ncase \"$1\" in\n--version) echo v16.18.0;;\n--product-check) echo PRODUCT_NODE_16; exit \"$PRODUCT_CHECK_EXIT\";;\n*) echo AMBIENT_NODE_RAN >&2; exit 99;;\nesac\n", { mode: 0o700 });
    stageWork(clone);
    const run = (node: string, exit: string) => spawnSync("git", ["commit", "-m", "Claude: runtime isolation"], {
      cwd: clone, encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, COORD_NODE: node, PRODUCT_CHECK_EXIT: exit }
    });
    const unsupported = run(join(bin, "node"), "0");
    expect(unsupported.status).not.toBe(0);
    expect(unsupported.stderr).toContain("Node >= 26");
    expect(unsupported.stdout + unsupported.stderr).not.toContain("PRODUCT_NODE_16");
    const failed = run(process.execPath, "7");
    expect(failed.status).not.toBe(0);
    expect(failed.stdout + failed.stderr).toContain("PRODUCT_NODE_16");
    const passed = run(process.execPath, "0");
    expect(passed.status, passed.stderr).toBe(0);
    expect(passed.stdout + passed.stderr).toContain("PRODUCT_NODE_16");
    expect(passed.stdout + passed.stderr).not.toContain("AMBIENT_NODE_RAN");
  });

  it("blocks a commit when a declared precommit command fails, in a non-Node product", () => {
    const { clone } = wired(failingPrecommit);
    expect(existsSync(join(clone, "go.mod"))).toBe(true);
    stageWork(clone);

    const committed = tryGit(clone, "commit", "-m", "Claude: work");
    expect(committed.exitCode).not.toBe(0);
    expect(`${committed.stdout}${committed.stderr}`).toContain("must-fail");
  });

  it("blocks a commit when the project declared no verification at all", () => {
    const { clone } = wired(null, "plain");
    git(clone, "checkout", "-q", "-b", "issue-1/claude");
    writeFileSync(join(clone, "feature.txt"), "work\n");
    git(clone, "add", "-A");

    const committed = tryGit(clone, "commit", "-m", "Claude: work");
    expect(committed.exitCode).not.toBe(0);
    expect(`${committed.stdout}${committed.stderr}`).toContain("declares no `verify`");
  });

  it("allows a commit when the project declared verification empty on purpose", () => {
    const { clone } = wired({ precommit: [], prepush: [] }, "plain");
    git(clone, "checkout", "-q", "-b", "issue-1/claude");
    writeFileSync(join(clone, "feature.txt"), "work\n");
    git(clone, "add", "-A");

    expect(tryGit(clone, "commit", "-m", "Claude: work").exitCode).toBe(0);
  });

  it.each([".plans/issue-1/plan.md", ".code-reviews/issue-1/comparison.md", ".signals/issue-1/ready.json"])("skips checks for %s with product edits unstaged", (path) => {
    // The declared command is one that always fails, so a commit that succeeds
    // proves the evidence-only path really did skip it. Evidence commits change
    // no product code, so the project's own checks have nothing to say.
    const { clone } = wiredToOrigin({ ...failingPrecommit, prepush: [{ name: "must-fail-push", argv: ["false"] }] });
    git(clone, "checkout", "-q", "-b", "issue-1/claude");
    mkdirSync(join(clone, path, ".."), { recursive: true });
    writeFileSync(join(clone, path), "# evidence\n");
    git(clone, "add", path);
    writeFileSync(join(clone, "cmd/main.go"), "unstaged product\n");

    expect(tryGit(clone, "commit", "-m", "Claude: publish plan").exitCode).toBe(0);
    expect(tryGit(clone, "push", "origin", "issue-1/claude").exitCode).toBe(0);
  });

  it("runs the docs profile on a manual branch, but product checks for mixed work and renames", () => {
    const { clone, configPath } = wiredToOrigin(failingPrecommit, "plain", {
      documentation: { paths: ["README.md", "docs/renamed.md"], verify: passingVerify, checks: declaredChecks }
    });
    expect(JSON.parse(readFileSync(configPath, "utf8")).documentation.paths).toContain("README.md");
    git(clone, "checkout", "-q", "-b", "claude/docs");
    writeFileSync(join(clone, "README.md"), "updated docs\n");
    git(clone, "add", "README.md");
    expect(tryGit(clone, "commit", "-m", "Claude: docs").exitCode).toBe(0);
    expect(tryGit(clone, "push", "origin", "claude/docs").exitCode).toBe(0);
    writeFileSync(join(clone, "README.md"), "more docs\n");
    writeFileSync(join(clone, "source.ts"), "product\n");
    git(clone, "add", "README.md", "source.ts");
    const mixed = tryGit(clone, "commit", "-m", "Claude: mixed");
    expect(mixed.exitCode).not.toBe(0);
    expect(mixed.stdout + mixed.stderr).toContain("must-fail");
    // Even with no source edit, moving prose into a behavioral template is product work.
    git(clone, "reset", "-q", "HEAD", "source.ts");
    mkdirSync(join(clone, "templates/product"), { recursive: true });
    git(clone, "mv", "README.md", "templates/product/AGENTS.protocol.md");
    expect(tryGit(clone, "commit", "-m", "Claude: rename").exitCode).not.toBe(0);
  });

  it("blocks documentation publication when the declared docs command fails", () => {
    const { clone } = wired(passingVerify, "plain", {
      documentation: { paths: ["README.md"], verify: failingPrecommit, checks: declaredChecks }
    });
    stageWork(clone, "claude/docs-fail", "README.md");
    expect(tryGit(clone, "commit", "-m", "Claude: docs").exitCode).not.toBe(0);
  });

  it("allows a complete docs profile without product verify, but still blocks product work", () => {
    const { clone } = wiredToOrigin(null, "plain", {
      documentation: { paths: ["README.md"], verify: passingVerify, checks: declaredChecks }
    });
    stageWork(clone, "claude/docs-only", "README.md");
    expect(tryGit(clone, "commit", "-m", "Claude: docs").exitCode).toBe(0);
    expect(tryGit(clone, "push", "origin", "claude/docs-only").exitCode).toBe(0);
    writeFileSync(join(clone, "source.ts"), "product\n");
    git(clone, "add", "source.ts");
    const product = tryGit(clone, "commit", "-m", "Claude: product");
    expect(product.exitCode).not.toBe(0);
    expect(product.stdout + product.stderr).toContain("declares no `verify`");
  });

  it("uses the hook identity's shared branch for a docs-only first push", () => {
    const { clone } = wiredToOrigin({ precommit: [], prepush: [{ name: "product-fails", argv: ["false"] }] }, "plain", {
      documentation: { paths: ["README.md"], verify: passingVerify, checks: declaredChecks }
    });
    // Develop has product changes absent from config.baseBranch (main). Its owner is not bound by the agent's hooks.
    git(clone, "checkout", "-qb", "develop");
    writeFileSync(join(clone, "source.ts"), "base product\n");
    git(clone, "add", "source.ts");
    git(clone, "commit", "-qnm", "develop baseline");
    git(clone, "push", "-q", "--no-verify", "origin", "develop");
    addConfig(clone, { "consensus.sharedBranch": "develop" });
    git(clone, "checkout", "-qb", "claude/develop-docs");
    writeFileSync(join(clone, "README.md"), "docs only relative to develop\n");
    git(clone, "add", "README.md");
    git(clone, "commit", "-qm", "Claude: docs");
    expect(tryGit(clone, "push", "origin", "claude/develop-docs").exitCode).toBe(0);
  });
});

describe("coordinator verification binding", () => {
  const localFails = { precommit: [{ name: "must-fail", argv: ["false"] }], prepush: [{ name: "must-fail-push", argv: ["false"] }] };
  const verification = {
    mode: "coordinator" as const, maxConcurrentExpensive: 1,
    coordinated: { precommit: [{ name: "coordinated-ok", argv: ["true"] }], prepush: [] },
    candidate: { checks: [{ name: "candidate", argv: ["true"] }], covers: { prefixes: ["cmd/"], files: [] }, rules: [] }
  };
  /** An active issue-1 run for this clone, with the installed policy frozen into start.json. */
  const activeRun = (clone: string, configPath: string) => {
    const config = readConfig(configPath);
    const paths = issueRuntimePaths(workspaceLocationFromConfig(configPath).workspaceRoot, 1);
    createIssueRuntime(paths, ["claude"]);
    initializeOperationalState(paths, {
      issue: 1, issueSessionId: `issue-1:${"a".repeat(40)}`, baselineSha: "a".repeat(40), profile: "solo",
      originalRoster: ["claude"], branchTemplate: "issue-{issue}/{agent}", baseBranch: "main", maxRevisionRounds: 3,
      prPolicy: "owner-only", automationDigest: "b".repeat(64), automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }], trustedSourceCommit: "c".repeat(40),
      origin: config.origin, coordRoot: paths.coordRoot, configPath, checks: config.checks, pollIntervalMs: 1000,
      agents: [{ id: "claude", root: clone, launcher: "start-claude.sh", delivery: "pull" }],
      verification: config.verification, verify: config.verify, verificationDigest: "d".repeat(64)
    });
    return paths;
  };

  const currentArtifact = (paths: ReturnType<typeof activeRun>, stepId: "R3.review" | "R4.implement" | "R6.revise" = "R3.review") => {
    const actionId = randomUUID();
    const required = stepId === "R3.review" ? ".plans/issue-1/review.md" : `.signals/issue-1/${stepId}-claude.json`;
    const raw = `---\nactionId: ${actionId}\nagent: claude\nsubmissionMode: git\nrequiredPath: ${required}\n---\nPublish artifact.\n`;
    const action = agentRuntimePaths(paths, "claude").action;
    writeFileSync(action, raw);
    mutateCursorsState(paths, (state) => ({ ...state, agents: { ...state.agents,
      claude: { ...state.agents.claude!, status: "ordered", actionId, stepId, submissionMode: "git",
        actionDigest: createHash("sha256").update(raw).digest("hex") } } }));
    return { required, action, raw };
  };

  /** The branch's tip, read without a Git process. */
  const tip = (clone: string, branch = "issue-1/claude"): string => readFileSync(join(clone, ".git/refs/heads", branch), "utf8").trim();
  /** The line Git gives pre-push for a branch origin does not have yet. */
  const pushing = (commit: string, branch = "issue-1/claude"): string => `${commit} ${commit} refs/heads/${branch} ${"0".repeat(40)}\n`;

  it("guards the pushed artifact tree, index and working file", () => {
    const { clone, configPath } = wired();
    const paths = activeRun(clone, configPath);
    stageWork(clone);
    git(clone, "commit", "-qnm", "Claude: product");
    const product = tip(clone);
    const { required } = currentArtifact(paths);
    const file = join(clone, required);
    mkdirSync(join(file, ".."), { recursive: true });
    const push = (commit = tip(clone)) => () => assertRequiredArtifact({ clone, configPath, refs: pushing(commit) });
    const blocked = (commit?: string) => {
      expect(push(commit)).toThrow(new RegExp(`^HOOK BLOCKED: .*${required.replaceAll(".", "\\.")}`));
    };
    blocked(); // absent
    writeFileSync(file, "review A\n");
    blocked(); // untracked
    git(clone, "add", required);
    blocked(); // staged but absent from outgoing tree
    git(clone, "commit", "-qnm", "Claude: review");
    blocked(product); // inspect the outgoing SHA, not HEAD
    writeFileSync(file, "review B\n");
    blocked(); // unstaged
    git(clone, "add", required);
    writeFileSync(file, "review A\n");
    blocked(); // staged B while working copy matches committed A
    git(clone, "add", required);
    rmSync(file);
    blocked(); // deleted working file
    const artifactA = tip(clone);
    writeFileSync(file, "review B\n");
    git(clone, "add", required);
    git(clone, "commit", "-qnm", "Claude: newer review");
    writeFileSync(file, "review A\n");
    git(clone, "add", required);
    blocked(artifactA); // staged reversion matching an older outgoing tree
    writeFileSync(file, "review B\n");
    git(clone, "add", required);
    const artifactB = tip(clone);
    writeFileSync(join(clone, "cmd/unrelated.go"), "package main\n");
    git(clone, "add", "cmd/unrelated.go");
    git(clone, "commit", "-qnm", "Claude: unrelated product change");
    expect(push(artifactB)).not.toThrow();
    expect(push()).not.toThrow();
  });

  it.each(["R4.implement", "R6.revise"] as const)("allows %s product-before-signal and amendment publication with dirty product work", (step) => {
    const { clone, configPath } = wired();
    const paths = activeRun(clone, configPath);
    stageWork(clone);
    const { required } = currentArtifact(paths, step);
    git(clone, "commit", "-qnm", "Claude: product before signal");
    const push = () => assertRequiredArtifact({ clone, configPath, refs: pushing(tip(clone)) });
    expect(push).not.toThrow();
    const file = join(clone, required);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ artifact: "plan-amendment-request" }));
    writeFileSync(join(clone, "cmd/feature.go"), "package main\n// unfinished\n");
    git(clone, "add", required);
    git(clone, "commit", "-qnm", "Claude: amendment request");
    expect(push).not.toThrow();
  });

  it("rejects a stale current action but leaves response and manual pushes alone", () => {
    // Only the runtime's own files decide these, so no repository is involved.
    const { clone, configPath } = plainInstall();
    const paths = activeRun(clone, configPath);
    const { action, raw } = currentArtifact(paths);
    const push = (branch?: string) => () => assertRequiredArtifact({ clone, configPath, refs: pushing("e".repeat(40), branch) });
    writeFileSync(action, raw.replace("Publish artifact.", "Replacement instructions."));
    expect(push()).toThrow("identity/digest mismatch");
    expect(push("claude/scratch")).not.toThrow();
    mutateCursorsState(paths, (state) => ({ ...state, agents: { ...state.agents,
      claude: { ...state.agents.claude!, submissionMode: "response" } } }));
    expect(push()).not.toThrow();
  });

  it.each(["start", "cursors"] as const)("keeps local push checks when %s runtime state is unreadable", (stateFile) => {
    const { clone, configPath } = plainInstall();
    const paths = activeRun(clone, configPath);
    currentArtifact(paths);
    const refs = pushing("e".repeat(40));
    expect(resolveHookBinding({ clone, configPath, phase: "prepush", refs })).toMatchObject({ bound: true });
    writeFileSync(paths[stateFile], "{ corrupt");
    expect(() => assertRequiredArtifact({ clone, configPath, refs })).not.toThrow();
    expect(resolveHookBinding({ clone, configPath, phase: "prepush", refs }))
      .toMatchObject({ bound: false, reason: expect.stringContaining("runtime state unavailable") });
  });

  it("runs the coordinated lists only for this agent's active issue branch, keeping integrity gates", () => {
    const { clone, configPath, fixture } = wiredToOrigin(localFails, "go", { verification });
    const paths = activeRun(clone, configPath);
    stageWork(clone);
    const committed = tryGit(clone, "commit", "-m", "Claude: work");
    expect(committed.exitCode, committed.stderr).toBe(0);
    expect(committed.stdout + committed.stderr).toContain("coordinator-bound issue 1");
    // Nor does binding skip the artifact this clone's current action owes.
    const { required } = currentArtifact(paths);
    const early = tryGit(clone, "push", "origin", "issue-1/claude");
    expect(early.exitCode).not.toBe(0);
    expect(early.stderr).toContain("HOOK BLOCKED");
    expect(early.stderr).toContain(required);
    mkdirSync(join(clone, required, ".."), { recursive: true });
    writeFileSync(join(clone, required), "review\n");
    git(clone, "add", required);
    git(clone, "commit", "-qm", "Claude: review");
    const pushed = tryGit(clone, "push", "origin", "issue-1/claude");
    expect(pushed.exitCode, pushed.stderr).toBe(0);
    expect(readFileSync(join(fixture.originPath, "refs/heads/issue-1/claude"), "utf8").trim()).toBe(tip(clone));
    // Binding never relaxes ownership: a peer's branch is still refused.
    const peer = tryGit(clone, "push", "origin", "issue-1/claude:refs/heads/issue-1/codex");
    expect(peer.exitCode).not.toBe(0);
    expect(peer.stderr).toContain("belongs to agent 'codex'");
  });

  it("falls back to the local lists, saying why, for manual branches, multi-ref pushes and unusable runtime state", () => {
    const { clone, configPath } = wiredToOrigin(localFails, "go", { verification });
    const paths = activeRun(clone, configPath);
    const blocked = (result: ReturnType<typeof tryGit>, reason: string) => {
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout + result.stderr).toContain(`local verification — ${reason}`);
    };

    stageWork(clone, "claude/scratch");
    blocked(tryGit(clone, "commit", "-m", "Claude: manual"), "branch claude/scratch is not this agent's issue branch");
    git(clone, "commit", "-qn", "-m", "Claude: manual setup");
    git(clone, "checkout", "-qb", "issue-1/claude");
    blocked(tryGit(clone, "push", "origin", "issue-1/claude", "claude/scratch"), "multi-ref push");

    writeFileSync(join(clone, "cmd/more.go"), "package main\n");
    git(clone, "add", "-A");
    mutateCursorsState(paths, (cursors) => ({ ...cursors, completed: true }));
    blocked(tryGit(clone, "commit", "-m", "Claude: late"), "issue 1 is no longer active");
    writeFileSync(paths.cursors, "{ corrupt");
    blocked(tryGit(clone, "commit", "-m", "Claude: broken runtime"), "runtime state unavailable");
  });

  it("preserves frozen verification and required-artifact gates for sandboxed Copilot when cursors.json is hidden, and fails closed on stale seat evidence", () => {
    const { clone, configPath, fixture } = wiredToOrigin(localFails, "go", { verification });
    const config = readConfig(configPath);
    config.agents = [{ id: "copilot", root: clone, launcher: "start-copilot.sh", delivery: "both", model: "gpt-5.4" }];
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    addConfig(clone, { "consensus.agentId": "copilot", "consensus.agentLabel": "Copilot" });

    const paths = issueRuntimePaths(workspaceLocationFromConfig(configPath).workspaceRoot, 1);
    createIssueRuntime(paths, ["copilot"]);
    initializeOperationalState(paths, {
      issue: 1,
      issueSessionId: `issue-1:${"a".repeat(40)}`,
      baselineSha: "a".repeat(40),
      profile: "solo",
      originalRoster: ["copilot"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin: config.origin,
      coordRoot: paths.coordRoot,
      configPath,
      checks: config.checks,
      pollIntervalMs: 1000,
      agents: [{ id: "copilot", root: clone, launcher: "start-copilot.sh", delivery: "both", model: "gpt-5.4" }],
      verification: config.verification,
      verify: config.verify,
      verificationDigest: "d".repeat(64)
    });

    const actionId = randomUUID();
    const required = ".plans/issue-1/review.md";
    const actionRaw = `---\nactionId: ${actionId}\nagent: copilot\nsubmissionMode: git\nrequiredPath: ${required}\n---\nPublish review.\n`;
    writeFileSync(agentRuntimePaths(paths, "copilot").action, actionRaw);
    mutateCursorsState(paths, (state) => ({
      ...state,
      agents: {
        ...state.agents,
        copilot: {
          ...state.agents.copilot!,
          status: "ordered",
          actionId,
          stepId: "R3.review",
          submissionMode: "git",
          actionDigest: createHash("sha256").update(actionRaw).digest("hex")
        }
      }
    }));

    // Hide cursors.json (as Copilot's OS sandbox does) while leaving the coordinator-owned per-seat snapshot readable.
    rmSync(paths.cursors);
    expect(existsSync(paths.cursors)).toBe(false);
    const seatFile = hookSeatSnapshotPath(paths, "copilot");
    expect(existsSync(seatFile)).toBe(true);

    // Frozen/coordinated checks still win over failing local check lists.
    stageWork(clone, "issue-1/copilot");
    expect(resolveHookBinding({ clone, configPath, phase: "precommit" })).toMatchObject({ bound: true, issue: 1 });
    const committed = tryGit(clone, "commit", "-m", "Copilot: work");
    expect(committed.exitCode, committed.stderr).toBe(0);
    expect(committed.stdout + committed.stderr).toContain("coordinator-bound issue 1");

    // Missing required artifact still blocks the push.
    const early = tryGit(clone, "push", "origin", "issue-1/copilot");
    expect(early.exitCode).not.toBe(0);
    expect(early.stderr).toContain("HOOK BLOCKED");
    expect(early.stderr).toContain(required);

    // Valid publication succeeds once required artifact is committed.
    mkdirSync(join(clone, required, ".."), { recursive: true });
    writeFileSync(join(clone, required), "review\n");
    git(clone, "add", required);
    git(clone, "commit", "-qm", "Copilot: review");
    const pushed = tryGit(clone, "push", "origin", "issue-1/copilot");
    expect(pushed.exitCode, pushed.stderr).toBe(0);
    expect(readFileSync(join(fixture.originPath, "refs/heads/issue-1/copilot"), "utf8").trim()).toBe(tip(clone, "issue-1/copilot"));

    // Corrupt cursors.json must NOT silently fall back to hook-seat.json for Copilot.
    writeFileSync(paths.cursors, "{ corrupt");
    expect(resolveHookBinding({ clone, configPath, phase: "precommit" })).toMatchObject({
      bound: false,
      reason: expect.stringContaining("runtime state unavailable")
    });
    rmSync(paths.cursors);

    // Stale or missing seat evidence fails closed and cannot authorize commit or push.
    const refs = pushing(tip(clone, "issue-1/copilot"), "issue-1/copilot");
    const validSeat = JSON.parse(readFileSync(seatFile, "utf8")) as Record<string, unknown>;
    writeFileSync(seatFile, `${JSON.stringify({ ...validSeat, issueSessionId: `issue-1:${"f".repeat(40)}` }, null, 2)}\n`);
    expect(() => resolveHookBinding({ clone, configPath, phase: "precommit" })).toThrow(/HOOK BLOCKED/);
    expect(() => assertRequiredArtifact({ clone, configPath, refs })).toThrow(/HOOK BLOCKED/);

    rmSync(seatFile);
    expect(() => resolveHookBinding({ clone, configPath, phase: "precommit" })).toThrow(/HOOK BLOCKED/);
    expect(() => assertRequiredArtifact({ clone, configPath, refs })).toThrow(/HOOK BLOCKED/);
  });
});

describe("vendored delivery", () => {
  it("copies the bodies in, enforces the same gates and leaves no install root for post-merge to prefer", () => {
    // The one real install here: its hooks, settings and config together must gate a commit.
    const fixture = trackedProduct();
    const { clones, configPath } = installOnce(fixture, { home: null, vendor: true });
    const clone = clones[0]!;

    const manifest = manifestOf(clone);
    expect(manifest.mode).toBe("vendor");
    expect(Object.keys(manifest.files)).toContain("lib/identity.sh");
    expect(readFileSync(join(clone, ".git", "hooks", "pre-commit"), "utf8")).toContain("coord_verify precommit");
    expect(localConfigGet(clone, "coord.installRoot")).toBeNull();

    stageWork(clone);
    expect(tryGit(clone, "commit", "-m", "no label").exitCode).not.toBe(0);
    expect(tryGit(clone, "commit", "-m", "Claude: work").exitCode).toBe(0);

    // A clone that had shims before forgets their install root.
    addConfig(clone, { "coord.installRoot": repoRoot });
    configureCloneIdentity(clone, { agent: "claude", label: "Claude", baseBranch: "main", remoteName: "origin", installRoot: null, githubAccount: null,
      cliEntry: join(repoRoot, "dist/main.js"), workspaceConfig: configPath, completesRoot: join(fixture.workspaceRoot, "completes") }, recordedEffects());
    expect(localConfigGet(clone, "coord.installRoot")).toBeNull();
    expect(writeCloneHooks(wiring(clone)).written).toContain("pre-commit");
    expect(writeCloneHooks(wiring(clone, "vendor")).written).toContain("pre-commit");
    expect(manifestOf(clone).mode).toBe("vendor");
  });
});

describe("hook drift", () => {
  it("reports an edited hook rather than silently repairing it", () => {
    const { clone, hooksDir } = plainInstall();
    writeFileSync(join(hooksDir, "pre-commit"), "#!/usr/bin/env bash\nexit 0\n");
    expect(
      inspectCloneHooks({ clone, installRoot: repoRoot, installCommit: manifestOf(clone, hooksDir).sourceCommit })
    ).toEqual({ kind: "modified", files: ["pre-commit"] });
  });

  it("reports hooks shadowed by core.hooksPath", () => {
    const { clone, hooksDir } = plainInstall();
    changePlainClone(clone, { "core.hooksPath": "elsewhere" });
    expect(
      inspectCloneHooks({ clone, installRoot: repoRoot, installCommit: manifestOf(clone, hooksDir).sourceCommit })
    ).toEqual({ kind: "shadowed", hooksPath: "elsewhere" });
  });
});

describe("hook attestation", () => {
  it("includes the shared Node selector in the canonical hook digest", () => {
    const fixture = tempDirectory();
    const source = join(fixture.workspaceRoot, "install-copy");
    for (const dir of ["githooks", "templates/hooks", "scripts/lib"]) {
      cpSync(join(repoRoot, dir), join(source, dir), { recursive: true });
    }
    const before = canonicalSourceDigest(source);
    const selector = join(source, "scripts/lib/node-runtime.sh");
    writeFileSync(selector, `${readFileSync(selector, "utf8")}\n# modified\n`);
    expect(canonicalSourceDigest(source)).not.toBe(before);
  });

  it("restores an execute bit that was lost, and reports it until then", () => {
    // Git skips a non-executable hook and says nothing, so bytes alone are not
    // health: a reinstall used to classify this "unchanged" and doctor "ok".
    const { clone, hooksDir } = plainInstall();
    const hook = join(hooksDir, "pre-commit");
    chmodSync(hook, 0o644);

    expect(
      inspectCloneHooks({ clone, installRoot: repoRoot, installCommit: manifestOf(clone, hooksDir).sourceCommit })
    ).toEqual({ kind: "not-executable", files: ["pre-commit"] });

    expect(writeCloneHooks({ ...wiring(clone), location: { hooksDir, hooksPath: null } }))
      .toMatchObject({ written: [], repairedMode: ["pre-commit"] });
    expect(statSync(hook).mode & 0o111).not.toBe(0);
  });

  it("detects an edited hook even when its manifest digest was edited to match", () => {
    // The manifest lives in the agent's own clone. Trusting its digests let an
    // agent rewrite pre-commit to `exit 0`, restamp it, and be certified healthy.
    const { clone, hooksDir } = plainInstall();
    const hook = join(hooksDir, "pre-commit");
    const forged = "#!/usr/bin/env bash\nexit 0\n";
    writeFileSync(hook, forged);
    chmodSync(hook, 0o755);
    const manifest = manifestOf(clone, hooksDir);
    writeFileSync(
      join(hooksDir, "coord-hooks.json"),
      JSON.stringify({ ...manifest, files: { ...manifest.files, "pre-commit": createHash("sha256").update(forged).digest("hex") } }, null, 2)
    );

    expect(
      inspectCloneHooks({ clone, installRoot: repoRoot, installCommit: manifest.sourceCommit })
    ).toEqual({ kind: "modified", files: ["pre-commit"] });
  });

  it("refuses a manifest that names a path outside the hooks directory", () => {
    const { clone, hooksDir, ...fixture } = plainInstall();
    const victim = join(fixture.workspaceRoot, "victim.txt");
    writeFileSync(victim, "not coordination's to delete\n");
    const manifest = manifestOf(clone, hooksDir);
    writeFileSync(
      join(hooksDir, "coord-hooks.json"),
      JSON.stringify(
        {
          ...manifest,
          files: { ...manifest.files, "../../../victim.txt": createHash("sha256").update(readFileSync(victim)).digest("hex") }
        },
        null,
        2
      )
    );

    const removal = removeCloneHooks(clone, { dryRun: false });
    expect(removal.removed).toEqual([]);
    expect(removal.kept.join(" ")).toContain("malformed");
    expect(existsSync(victim)).toBe(true);
  });
});

describe("pre-existing hooks", () => {
  const sentinelBody = (marker: string): string =>
    `#!/usr/bin/env bash\nprintf 'ran\\n' >> "${marker}"\nexit 0\n`;

  it("preserves and chains a hook the clone already had, and restores it on uninstall", () => {
    const { clone, fixture } = wired();
    const marker = join(fixture.workspaceRoot, "sentinel.log");
    const hook = join(clone, ".git", "hooks", "pre-commit");
    writeFileSync(hook, sentinelBody(marker));
    chmodSync(hook, 0o755);

    writeCloneHooks(wiring(clone));
    expect(existsSync(`${hook}.coord-original`)).toBe(true);
    expect(manifestOf(clone).preserved).toEqual(["pre-commit"]);

    stageWork(clone);
    expect(tryGit(clone, "commit", "-m", "Claude: work").exitCode).toBe(0);
    expect(readFileSync(marker, "utf8")).toContain("ran");

    removeCloneHooks(clone, { dryRun: false });
    expect(readFileSync(hook, "utf8")).toBe(sentinelBody(marker));
    expect(existsSync(`${hook}.coord-original`)).toBe(false);
  });
});

describe("pre-push gates", () => {
  const ownedBranchWithCommit = (clone: string): void => {
    stageWork(clone);
    git(clone, "commit", "-qm", "Claude: work");
  };

  it("refuses the shared branch, a peer's branch, force-pushes, and deletions", () => {
    // These four are the whole point of the hook and their failure mode is
    // silent, so they are pinned rather than assumed.
    const { clone } = wiredToOrigin();
    ownedBranchWithCommit(clone);

    const toMain = tryGit(clone, "push", "origin", "issue-1/claude:main");
    expect(toMain.exitCode).not.toBe(0);
    expect(toMain.stderr).toContain("Human/PR merge only");

    const toFinal = tryGit(clone, "push", "origin", "issue-1/claude:issue-1/final");
    expect(toFinal.exitCode).not.toBe(0);

    const toPeer = tryGit(clone, "push", "origin", "issue-1/claude:issue-1/codex");
    expect(toPeer.exitCode).not.toBe(0);
    expect(toPeer.stderr).toContain("belongs to agent 'codex'");

    expect(tryGit(clone, "push", "-q", "origin", "issue-1/claude").exitCode).toBe(0);

    git(clone, "reset", "-q", "--hard", "HEAD~1");
    writeFileSync(join(clone, "cmd", "other.go"), "package main\n");
    git(clone, "add", "-A");
    git(clone, "commit", "-qm", "Claude: rewritten");
    const forced = tryGit(clone, "push", "--force", "origin", "issue-1/claude");
    expect(forced.exitCode).not.toBe(0);
    expect(forced.stderr).toContain("force-push");

    const deleted = tryGit(clone, "push", "origin", ":issue-1/claude");
    expect(deleted.exitCode).not.toBe(0);
    expect(deleted.stderr).toContain("deleting remote branches");
  });

  it("gates every push when the project declared no critical paths", () => {
    // Absence of a narrowing declaration must widen the gate, never silence it.
    const { clone } = wiredToOrigin({
      precommit: [],
      prepush: [{ name: "must-fail", argv: ["false"] }]
    });
    ownedBranchWithCommit(clone);
    const pushed = tryGit(clone, "push", "origin", "issue-1/claude");
    expect(pushed.exitCode).not.toBe(0);
    expect(`${pushed.stdout}${pushed.stderr}`).toContain("must-fail");
  });
});
