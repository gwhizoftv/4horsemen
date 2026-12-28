import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentCloneReadinessRefusal,
  makeAgentClonesBaseReady,
  makeManualClonesBaseReady,
  prepareAgentIssueBranches
} from "../src/prepareAgentBranch.js";
import { git, tryGit } from "./support/workspaceFixture.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const skipWorktree = (clone: string): boolean => git(clone, "ls-files", "-v", "--", "AGENTS.md").startsWith("S");

const seedHistory = (product: string) => {
  mkdirSync(product, { recursive: true });
  git(product, "init", "-q", "--initial-branch=main");
  git(product, "config", "user.name", "Fixture");
  git(product, "config", "user.email", "fixture@example.com");
  writeFileSync(join(product, "AGENTS.md"), "# product v1\n");
  git(product, "add", "AGENTS.md");
  git(product, "commit", "-qm", "v1");
  const earlier = git(product, "rev-parse", "HEAD");
  writeFileSync(join(product, "AGENTS.md"), "# product v2\n");
  git(product, "add", "AGENTS.md");
  git(product, "commit", "-qm", "v2");
  const baseline = git(product, "rev-parse", "HEAD");
  return { baseline, earlier };
};

const checkoutEarlier = (clone: string, earlier: string): void => {
  git(clone, "checkout", "-q", "--detach", earlier);
  git(clone, "checkout", "-q", "-B", "main", earlier);
};

const workspaceRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "coord-prepare-branch-"));
  roots.push(root);
  return root;
};

const seedLocalClone = () => {
  const clone = join(workspaceRoot(), "app-claude");
  const history = seedHistory(clone);
  checkoutEarlier(clone, history.earlier);
  return { clone, ...history };
};

const seedClone = (mode: "online" | "offline" = "online") => {
  if (mode === "offline") {
    const local = seedLocalClone();
    git(local.clone, "remote", "add", "origin", join(local.clone, "..", "unused.git"));
    return local;
  }
  const workspace = workspaceRoot();
  const product = join(workspace, "app");
  const origin = join(workspace, "origin.git");
  const clone = join(workspace, "app-claude");
  const history = seedHistory(product);
  git(product, "clone", "--bare", "-q", product, origin);
  git(workspace, "clone", "-q", origin, clone);
  git(clone, "config", "user.name", "Fixture");
  git(clone, "config", "user.email", "fixture@example.com");
  checkoutEarlier(clone, history.earlier);
  return { clone, ...history };
};

/** Another independent clone of the same origin. Copying avoids 15 Git commands, which are slow beside other suites (#354). */
const copyClone = (source: ReturnType<typeof seedClone>, name: string) => {
  const clone = join(source.clone, "..", name);
  cpSync(source.clone, clone, { recursive: true });
  return { ...source, clone };
};

describe("prepareAgentIssueBranches", () => {
  it("rejoins its exact issue branch without touching local commits, index, worktree or untracked work", () => {
    const { clone, baseline } = seedLocalClone();
    const input = { agents: [{ id: "claude", root: clone }], issue: 9,
      branchTemplate: "issue-{issue}/{agent}", baselineSha: baseline, baseBranch: "main" };
    prepareAgentIssueBranches(input);
    writeFileSync(join(clone, "work.txt"), "local commit\n");
    git(clone, "add", "work.txt");
    git(clone, "commit", "-qm", "Claude: local work");
    const tip = git(clone, "rev-parse", "HEAD");
    writeFileSync(join(clone, "work.txt"), "staged work\n");
    git(clone, "add", "work.txt");
    writeFileSync(join(clone, "work.txt"), "unstaged work\n");
    mkdirSync(join(clone, ".plans", "issue-9"), { recursive: true });
    const plan = join(clone, ".plans", "issue-9", "plan.md");
    writeFileSync(plan, "unfinished plan\n");
    const agents = `${readFileSync(join(clone, "AGENTS.md"), "utf8")}\nHuman note\n`;
    writeFileSync(join(clone, "AGENTS.md"), agents);

    expect(prepareAgentIssueBranches(input)[0]?.action).toBe("already-on-branch");
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
    expect(git(clone, "show", ":work.txt")).toBe("staged work");
    expect(readFileSync(join(clone, "work.txt"), "utf8")).toBe("unstaged work\n");
    expect(readFileSync(plan, "utf8")).toBe("unfinished plan\n");
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe(agents);
    expect(skipWorktree(clone)).toBe(false);
  });

  it("refuses a mixed batch before touching eligible same-branch WIP or another clone", () => {
    const ready = seedLocalClone();
    const other = seedLocalClone();
    const input = { agents: [{ id: "claude", root: ready.clone }], issue: 9,
      branchTemplate: "issue-{issue}/{agent}", baselineSha: ready.baseline, baseBranch: "main" };
    prepareAgentIssueBranches(input);
    for (const clone of [ready.clone, other.clone]) writeFileSync(join(clone, "dirty.txt"), "keep\n");
    const before = [ready.clone, other.clone].map((clone) => ({
      head: git(clone, "rev-parse", "HEAD"), agents: readFileSync(join(clone, "AGENTS.md"), "utf8")
    }));
    expect(() => prepareAgentIssueBranches({ ...input, agents: [...input.agents, { id: "codex", root: other.clone }] }))
      .toThrow(`uncommitted changes in ${other.clone}`);
    [ready.clone, other.clone].forEach((clone, index) => {
      expect(git(clone, "rev-parse", "HEAD")).toBe(before[index]!.head);
      expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe(before[index]!.agents);
      expect(readFileSync(join(clone, "dirty.txt"), "utf8")).toBe("keep\n");
      expect(skipWorktree(clone)).toBe(false);
    });
  });

  it("checks out the baseline instruction bytes with ordinary index flags", () => {
    const { clone, baseline } = seedLocalClone();
    expect(skipWorktree(clone)).toBe(false);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# product v1\n");

    const outcome = prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });

    expect(outcome).toEqual([
      { agent: "claude", clone, branch: "issue-9/claude", action: "created" }
    ]);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-9/claude");
    expect(git(clone, "rev-parse", "HEAD")).toBe(baseline);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# product v2\n");
    expect(skipWorktree(clone)).toBe(false);
  });

  it("does not reset an existing issue branch that already has commits", () => {
    const { clone, baseline } = seedLocalClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    writeFileSync(join(clone, "join.json"), "{}\n");
    git(clone, "add", "join.json");
    git(clone, "commit", "-qm", "Claude: join");
    const kept = git(clone, "rev-parse", "HEAD");
    git(clone, "checkout", "-q", "main");

    const outcome = prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });

    expect(outcome[0]?.action).toBe("checked-out");
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-9/claude");
    expect(git(clone, "rev-parse", "HEAD")).toBe(kept);
    expect(existsSync(join(clone, "join.json"))).toBe(true);
  });

  it("leaves instructions intact if branch preparation fails", () => {
    const { clone } = seedClone();
    expect(() =>
      prepareAgentIssueBranches({
        agents: [{ id: "claude", root: clone }],
        issue: 9,
        branchTemplate: "issue-{issue}/{agent}",
        baselineSha: "f".repeat(40),
        baseBranch: "no-such-base",
      })
    ).toThrow(/Cannot resolve issue baseline/);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# product v1\n");
    expect(skipWorktree(clone)).toBe(false);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("refuses a branch switch even for a whitespace edit to product instructions", () => {
    const { clone, baseline } = seedLocalClone();
    const original = readFileSync(join(clone, "AGENTS.md"), "utf8");
    const humanEdit = `${original}   \n`;
    writeFileSync(join(clone, "AGENTS.md"), humanEdit);

    expect(() =>
      prepareAgentIssueBranches({
        agents: [{ id: "claude", root: clone }],
        issue: 9,
        branchTemplate: "issue-{issue}/{agent}",
        baselineSha: baseline,
        baseBranch: "main"
      })
    ).toThrow(/uncommitted changes/);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe(humanEdit);
  });

  it.each(["main", "issue-10/claude", "detached"])("refuses a dirty clone on %s", (branch) => {
    const { clone, baseline } = seedLocalClone();
    if (branch === "detached") git(clone, "checkout", "-q", "--detach");
    else if (branch !== "main") git(clone, "checkout", "-q", "-b", branch);
    writeFileSync(join(clone, "dirty.txt"), "nope\n");
    expect(() =>
      prepareAgentIssueBranches({
        agents: [{ id: "claude", root: clone }],
        issue: 9,
        branchTemplate: "issue-{issue}/{agent}",
        baselineSha: baseline,
        baseBranch: "main"
      })
    ).toThrow(/uncommitted changes/);
    expect(existsSync(join(clone, "dirty.txt"))).toBe(true);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch === "detached" ? "HEAD" : branch);
  });
});

describe("start-time dirty refusal advice", () => {
  const prepare = (clone: string, baseline: string) => () => prepareAgentIssueBranches({
    agents: [{ id: "claude", root: clone }], issue: 9, branchTemplate: "issue-{issue}/{agent}",
    baselineSha: baseline, baseBranch: "main"
  });

  it("names the paths and points untracked-only leftovers at reset-clones, tracked edits at commit/stash", () => {
    const { clone, baseline } = seedLocalClone();
    mkdirSync(join(clone, "cache"));
    writeFileSync(join(clone, "cache", "blob"), "x\n");
    expect(prepare(clone, baseline)).toThrow(`uncommitted changes in ${clone} (cache/)`);
    expect(prepare(clone, baseline)).toThrow(/untracked files only.*coord reset-clones 9 --force/);
    writeFileSync(join(clone, "AGENTS.md"), "# owner edit\n");
    expect(prepare(clone, baseline)).toThrow(/Commit\/stash them, then retry/);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# owner edit\n");
  });
});

describe("makeManualClonesBaseReady", () => {
  const scratch = (clone: string, name: string, commit = false): string => {
    git(clone, "checkout", "-q", "-b", name);
    if (commit) {
      writeFileSync(join(clone, `${name.replace("/", "-")}.txt`), "manual work\n");
      git(clone, "add", ".");
      git(clone, "commit", "-qm", "manual work");
    }
    return git(clone, "rev-parse", "HEAD");
  };
  const ready = (agents: { id: string; root: string }[], phase?: "dry-run" | "preflight") =>
    makeManualClonesBaseReady({ agents, baseBranch: "main", ...(phase ? { phase } : {}) });

  it("returns clean, published clones to base and keeps branch refs and base instructions", () => {
    const a = seedClone(), b = copyClone(a, "app-codex");
    scratch(a.clone, "claude/merged");
    const pushed = scratch(b.clone, "codex/pushed", true);
    git(b.clone, "push", "-q", "-u", "origin", "codex/pushed");
    const agents = [{ id: "claude", root: a.clone }, { id: "codex", root: b.clone }];
    for (const phase of ["dry-run", "preflight"] as const) {
      expect(ready(agents, phase).map((result) => result.action)).toEqual(["checked-out", "checked-out"]);
    }
    expect(git(a.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("claude/merged");
    const outcome = ready(agents);
    expect(outcome.map((result) => result.action)).toEqual(["checked-out", "checked-out"]);
    for (const { clone, baseline } of [a, b]) {
      expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
      expect(git(clone, "rev-parse", "HEAD")).toBe(baseline);
      expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# product v2\n");
      expect(skipWorktree(clone)).toBe(false);
    }
    expect(git(b.clone, "rev-parse", "codex/pushed")).toBe(pushed);
    expect(ready(agents).map((result) => result.action)).toEqual(["already-base", "already-base"]);
  });

  it("refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing", () => {
    const clean = seedClone();
    const unpushed = copyClone(clean, "app-codex");
    const dirty = copyClone(clean, "app-cursor");
    const ahead = copyClone(clean, "app-antigravity");
    scratch(clean.clone, "claude/clean");
    const tip = scratch(unpushed.clone, "codex/unpushed", true);
    scratch(dirty.clone, "cursor/dirty");
    writeFileSync(join(dirty.clone, "wip.txt"), "keep\n");
    writeFileSync(join(ahead.clone, "local.txt"), "unpushed base\n");
    git(ahead.clone, "add", "local.txt");
    git(ahead.clone, "commit", "-qm", "local base work");
    const aheadTip = git(ahead.clone, "rev-parse", "HEAD");
    git(ahead.clone, "checkout", "-q", "-b", "antigravity/published", "HEAD~1");
    const outcome = ready([
      { id: "claude", root: clean.clone }, { id: "codex", root: unpushed.clone },
      { id: "cursor", root: dirty.clone }, { id: "antigravity", root: ahead.clone }
    ]);
    expect(outcome.map((result) => result.action)).toEqual(["refused", "refused", "refused", "refused"]);
    expect(outcome[0]?.reason).toContain("another clone is not ready (codex, cursor, antigravity); no clone was changed");
    expect(outcome[1]?.reason).toContain("codex/unpushed has commits that are neither on origin's copy");
    expect(outcome[2]?.reason).toContain("uncommitted changes (wip.txt)");
    expect(outcome[3]?.reason).toContain("local main has commits not in origin/main");
    expect(git(clean.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("claude/clean");
    expect(git(unpushed.clone, "rev-parse", "HEAD")).toBe(tip);
    expect(readFileSync(join(dirty.clone, "wip.txt"), "utf8")).toBe("keep\n");
    expect(git(ahead.clone, "rev-parse", "main")).toBe(aheadTip);
  });

  it("preserves owner edits to AGENTS.md on refusal", () => {
    const { clone } = seedClone();
    scratch(clone, "claude/notes");
    const path = join(clone, "AGENTS.md");
    writeFileSync(path, `${readFileSync(path, "utf8")}\nowner note\n`);
    const before = readFileSync(path, "utf8");
    expect(git(clone, "status", "--porcelain")).toContain("AGENTS.md");
    const [result] = ready([{ id: "claude", root: clone }]);
    expect(result?.action).toBe("refused");
    expect(result?.reason).toContain("AGENTS.md");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("claude/notes");
  });

  it("judges publication by origin now, not a stale tracking ref or an unreachable origin", () => {
    const deleted = seedClone();
    scratch(deleted.clone, "codex/gone", true);
    git(deleted.clone, "push", "-q", "-u", "origin", "codex/gone");
    git(deleted.clone, "push", "-q", "origin", "--delete", "codex/gone");
    git(deleted.clone, "update-ref", "refs/remotes/origin/codex/gone", "HEAD");
    expect(ready([{ id: "codex", root: deleted.clone }])[0]?.reason).toContain("codex/gone has commits that are neither");
    expect(git(deleted.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("codex/gone");

    const offline = seedClone();
    writeFileSync(join(offline.clone, "local.txt"), "unpushed base\n");
    git(offline.clone, "add", "local.txt");
    git(offline.clone, "commit", "-qm", "local base work");
    git(offline.clone, "remote", "set-url", "origin", join(offline.clone, "missing-origin.git"));
    for (const phase of ["dry-run", undefined] as const) {
      const [result] = ready([{ id: "claude", root: offline.clone }], phase);
      expect(result?.action).toBe("refused");
      expect(result?.reason).toContain("cannot verify publication against origin");
    }
  });

  it("dry-run moves no ref, even when origin has advanced", () => {
    const { clone } = seedClone();
    const origin = join(clone, "..", "origin.git"), product = join(clone, "..", "app");
    writeFileSync(join(product, "next.txt"), "next\n");
    git(product, "add", "next.txt");
    git(product, "commit", "-qm", "next");
    git(product, "push", "-q", origin, "HEAD:main");
    const tracking = git(clone, "rev-parse", "origin/main");
    const [result] = ready([{ id: "claude", root: clone }], "dry-run");
    expect(result?.reason).toContain("run without --dry-run to fetch and verify");
    expect(git(clone, "rev-parse", "origin/main")).toBe(tracking);
    expect(tryGit(clone, "rev-parse", "--verify", "--quiet", "FETCH_HEAD").exitCode).not.toBe(0);
    expect(ready([{ id: "claude", root: clone }], "preflight")[0]?.action).toBe("already-base");
    expect(git(clone, "rev-parse", "origin/main")).toBe(git(product, "rev-parse", "HEAD"));
  });
});

describe("makeAgentClonesBaseReady", () => {
  it("discards tracked and untracked WIP only on the completed issue branch", () => {
    const { clone, baseline } = seedClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    writeFileSync(join(clone, "tracked.txt"), "published\n");
    git(clone, "add", "tracked.txt");
    git(clone, "commit", "-qm", "Claude: published work");
    const issueTip = git(clone, "rev-parse", "HEAD");
    const issueCount = git(clone, "rev-list", "--count", "issue-9/claude");
    writeFileSync(join(clone, "tracked.txt"), "unfinished\n");
    git(clone, "add", "tracked.txt");
    mkdirSync(join(clone, ".plans", "issue-9"), { recursive: true });
    writeFileSync(join(clone, ".plans", "issue-9", "plan.md"), "unfinished plan\n");

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main"
    });

    expect(outcome[0]?.action).toBe("checked-out");
    expect(outcome[0]?.discardedPaths).toEqual(expect.arrayContaining(["tracked.txt", ".plans/"]));
    expect(git(clone, "status", "--porcelain")).toBe("");
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "rev-parse", "HEAD")).toBe(baseline);
    expect(outcome[0]?.baseTip).toBe(baseline);
    expect(outcome[0]?.baseSynced).toBe(true);
    expect(existsSync(join(clone, ".plans"))).toBe(false);
    expect(git(clone, "rev-parse", "issue-9/claude")).toBe(issueTip);
    expect(git(clone, "rev-list", "--count", "issue-9/claude")).toBe(issueCount);
    expect(git(clone, "show", "issue-9/claude:tracked.txt")).toBe("published");
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# product v2\n");
    expect(skipWorktree(clone)).toBe(false);
  });

  it("checks out a clean issue clone without deleting its issue branch", () => {
    const { clone, baseline } = seedClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    const issueTip = git(clone, "rev-parse", "HEAD");

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main"
    });

    expect(outcome[0]?.action).toBe("checked-out");
    expect(outcome[0]?.discardedPaths).toEqual([]);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "rev-parse", "issue-9/claude")).toBe(issueTip);
    expect(skipWorktree(clone)).toBe(false);
  });

  it("refreshes origin base before checking out a clean issue clone", () => {
    const { clone, baseline } = seedClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    const publisher = `${clone}-publisher`;
    mkdirSync(publisher);
    git(publisher, "clone", "-q", git(clone, "remote", "get-url", "origin"), publisher);
    git(publisher, "config", "user.name", "Fixture");
    git(publisher, "config", "user.email", "fixture@example.com");
    writeFileSync(join(publisher, "remote.txt"), "new base\n");
    git(publisher, "add", "remote.txt");
    git(publisher, "commit", "-qm", "advance base");
    const advanced = git(publisher, "rev-parse", "HEAD");
    git(publisher, "push", "-q", "origin", "main");

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main"
    });

    expect(outcome[0]?.action).toBe("checked-out");
    expect(outcome[0]?.baseSynced).toBe(true);
    expect(outcome[0]?.baseTip).toBe(advanced);
    expect(git(clone, "rev-parse", "HEAD")).toBe(advanced);
    expect(git(clone, "rev-parse", "origin/main")).toBe(advanced);
  });

  it("refuses dirty work on another issue branch without changing it", () => {
    const { clone, baseline } = seedLocalClone();
    git(clone, "checkout", "-qb", "issue-8/claude", baseline);
    writeFileSync(join(clone, "dirty.txt"), "keep me\n");
    const before = git(clone, "status", "--porcelain");

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main"
    });

    expect(outcome[0]?.action).toBe("refused");
    expect(outcome[0]?.reason).toContain("issue-8/claude");
    expect(outcome[0]?.reason).toContain("coord reset-clones --force");
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-8/claude");
    expect(git(clone, "status", "--porcelain")).toBe(before);
    expect(readFileSync(join(clone, "dirty.txt"), "utf8")).toBe("keep me\n");
  });

  it("supports an all-clone preflight for wipe without partial cleanup", () => {
    const first = seedLocalClone();
    const second = seedLocalClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: first.clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: first.baseline,
      baseBranch: "main"
    });
    writeFileSync(join(first.clone, "eligible.txt"), "unfinished\n");
    writeFileSync(join(second.clone, "ambiguous.txt"), "keep\n");

    expect(() =>
      makeAgentClonesBaseReady({
        agents: [
          { id: "claude", root: first.clone },
          { id: "codex", root: second.clone }
        ],
        issue: 9,
        branchTemplate: "issue-{issue}/{agent}",
        baseBranch: "main",
        batchPolicy: "refuse-all"
      })
    ).toThrow(AgentCloneReadinessRefusal);
    expect(git(first.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-9/claude");
    expect(readFileSync(join(first.clone, "eligible.txt"), "utf8")).toBe("unfinished\n");
    expect(git(second.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readFileSync(join(second.clone, "ambiguous.txt"), "utf8")).toBe("keep\n");
  });

  it("resets local base to origin when it contains commits absent from origin", () => {
    const { clone, baseline } = seedClone();
    git(clone, "checkout", "-q", "-B", "main", baseline);
    writeFileSync(join(clone, "owner.txt"), "local base commit\n");
    git(clone, "add", "owner.txt");
    git(clone, "commit", "-qm", "owner local base work");
    const originMain = git(clone, "rev-parse", "origin/main");
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    writeFileSync(join(clone, "unfinished.txt"), "discard after base is reset\n");
    const logs: string[] = [];

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      log: (message) => logs.push(message)
    });

    expect(outcome[0]?.action).toBe("checked-out");
    expect(outcome[0]?.baseTip).toBe(originMain);
    expect(outcome[0]?.baseSynced).toBe(true);
    expect(outcome[0]?.discardedPaths).toEqual(["unfinished.txt"]);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "rev-parse", "HEAD")).toBe(originMain);
    expect(git(clone, "rev-parse", "main")).toBe(originMain);
    expect(existsSync(join(clone, "unfinished.txt"))).toBe(false);
    expect(existsSync(join(clone, "owner.txt"))).toBe(false);
    expect(logs.join("")).toContain("resetting diverged local main");
    expect(skipWorktree(clone)).toBe(false);
  });

  it("resets every wipe clone's diverged local base before discard", () => {
    const first = seedClone();
    const second = seedClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: first.clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: first.baseline,
      baseBranch: "main"
    });
    writeFileSync(join(first.clone, "eligible.txt"), "discard after base reset\n");

    git(second.clone, "checkout", "-q", "-B", "main", second.baseline);
    writeFileSync(join(second.clone, "owner.txt"), "local base commit\n");
    git(second.clone, "add", "owner.txt");
    git(second.clone, "commit", "-qm", "owner local base work");
    const originMain = git(second.clone, "rev-parse", "origin/main");
    prepareAgentIssueBranches({
      agents: [{ id: "codex", root: second.clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: second.baseline,
      baseBranch: "main"
    });

    const outcome = makeAgentClonesBaseReady({
      agents: [
        { id: "claude", root: first.clone },
        { id: "codex", root: second.clone }
      ],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      batchPolicy: "refuse-all"
    });

    expect(outcome.map(({ action }) => action)).toEqual(["checked-out", "checked-out"]);
    expect(existsSync(join(first.clone, "eligible.txt"))).toBe(false);
    expect(git(first.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(second.clone, "rev-parse", "main")).toBe(originMain);
    expect(git(second.clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(join(second.clone, "owner.txt"))).toBe(false);
  });

  it("skips missing and non-worktree clone roots", () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-base-ready-missing-"));
    roots.push(workspace);
    const notGit = join(workspace, "not-git");
    mkdirSync(notGit);

    const outcome = makeAgentClonesBaseReady({
      agents: [
        { id: "claude", root: join(workspace, "missing") },
        { id: "codex", root: notGit }
      ],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main"
    });

    expect(outcome.map(({ action }) => action)).toEqual(["skipped-missing", "skipped-missing"]);
  });

  it("audits a completed discard when a later base checkout fails", () => {
    const { clone, baseline } = seedClone();
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    writeFileSync(
      join(clone, ".git", "hooks", "post-checkout"),
      "#!/bin/sh\necho 'blocked checkout for audit test' >&2\nexit 1\n",
      { mode: 0o700 }
    );
    writeFileSync(join(clone, "unfinished.txt"), "discard me\n");
    const logs: string[] = [];

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      log: (message) => logs.push(message)
    });

    expect(outcome[0]?.action).toBe("refused");
    expect(outcome[0]?.discardedPaths).toEqual(["unfinished.txt"]);
    expect(outcome[0]?.reason).toContain("blocked checkout for audit test");
    expect(existsSync(join(clone, "unfinished.txt"))).toBe(false);
    expect(logs.join("")).toContain("discarded 1 path(s)");
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(skipWorktree(clone)).toBe(false);
  });

  it("uses and reports the local base when origin is unavailable", () => {
    const { clone, baseline } = seedClone("offline");
    prepareAgentIssueBranches({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baselineSha: baseline,
      baseBranch: "main"
    });
    git(clone, "remote", "remove", "origin");
    writeFileSync(join(clone, "unfinished.txt"), "discard offline\n");
    const logs: string[] = [];

    const outcome = makeAgentClonesBaseReady({
      agents: [{ id: "claude", root: clone }],
      issue: 9,
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      log: (message) => logs.push(message)
    });

    expect(outcome[0]?.action).toBe("checked-out");
    expect(outcome[0]?.baseSynced).toBe(false);
    expect(outcome[0]?.baseTip).toBe(git(clone, "rev-parse", "main"));
    expect(outcome[0]?.discardedPaths).toEqual(["unfinished.txt"]);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "status", "--porcelain")).toBe("");
    expect(logs.join("")).toContain("using fallback main");
    expect(skipWorktree(clone)).toBe(false);
  });
});
