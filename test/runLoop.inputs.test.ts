import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderAction } from "../src/action.js";
import { repoRoot } from "./support/workspaceFixture.js";
import { BareMirror } from "../src/mirror.js";
import { agentResponsePath, agentRuntimePaths } from "../src/paths.js";
import { materializeBoundInputs, materializeFinalReview, pruneSupersededWorktrees, worktreeLabelsFor } from "../src/materializedInputs.js";
import { buildOrder, CoordinatorRunLoop, resolveChangeScope, CHANGE_SCOPE_PATH_LIMIT } from "../src/runLoop.js";
import { cursorsStateSchema, mutateCursorsState, readCursorsState, readStartState } from "../src/state.js";
import { writeAgentResponse } from "../src/ballotResponse.js";
import { createHash } from "node:crypto";
import { fixture } from "./support/runLoopFixture.js";

it("accepts a final review checkout whose files git calls modified though nobody touched them", async () => {
  const { paths, root } = fixture();
  const work = join(root, "legacy-product");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false",
    "-c", "core.hooksPath=/dev/null", "-C", work, ...args], { encoding: "utf8" }).trim();
  mkdirSync(join(work, ".plans/issue-1"), { recursive: true });
  execFileSync("git", ["init", "-q", work]);
  // Committed with CRLF before the repository asked for LF.
  writeFileSync(join(work, "legacy.txt"), "one\r\ntwo\r\n");
  writeFileSync(join(work, "a file.txt"), "plain\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const baselineSha = git("rev-parse", "HEAD");
  writeFileSync(join(work, ".gitattributes"), "* text eol=lf\n");
  writeFileSync(join(work, ".plans/issue-1/plan.md"), "# Plan\n");
  git("add", ".gitattributes", ".plans");
  git("commit", "-qm", "ask for LF");
  const commitSha = git("rev-parse", "HEAD");
  let checkouts = 0;
  const mirror = {
    readBlob: async () => "# Plan\n",
    materializeWorktree: async (target: string, sha: string) => { checkouts += 1; git("worktree", "add", "-q", "--detach", target, sha); },
    removeWorktree: async (target: string) => { if (existsSync(target)) git("worktree", "remove", "--force", target); }
  };
  const prepare = () => materializeFinalReview({ mirror, paths, issue: 1, baselineSha, issueText: "# Issue\n", unused: true, inputs: [
    { kind: "selected-plan", agent: "codex", commitSha, path: ".plans/issue-1/plan.md" },
    { kind: "review-target", agent: "codex", commitSha, path: "." }] });

  const { localPath } = (await prepare()).review!;
  const legacy = join(localPath, "legacy.txt");
  expect(execFileSync("git", ["-C", localPath, "status", "--porcelain", "--", "legacy.txt"], { encoding: "utf8" })).toBe(" M legacy.txt\n");
  expect(readFileSync(legacy, "utf8")).toBe("one\r\ntwo\r\n");
  expect(existsSync(join(localPath, ".plans/issue-1"))).toBe(false);
  await prepare();
  expect(checkouts).toBe(1);

  // A real change is still found, in such a file as in any other, and the checkout is made again.
  const edits: (() => void)[] = [
    () => { chmodSync(legacy, 0o600); writeFileSync(legacy, "one\r\nTWO\r\n"); },
    () => { chmodSync(legacy, 0o700); },
    () => { chmodSync(join(localPath, "a file.txt"), 0o600); writeFileSync(join(localPath, "a file.txt"), "edited\n"); },
    () => { writeFileSync(join(localPath, "extra.txt"), "new\n"); }
  ];
  for (const [index, edit] of edits.entries()) {
    edit();
    await prepare();
    expect(checkouts).toBe(index + 2);
    expect(readFileSync(legacy, "utf8")).toBe("one\r\ntwo\r\n");
  }
});

/**
 * The coordinator already holds every bound artifact in its mirror. Exporting
 * them once per issue is what lets an agent read a peer's plan or browse a
 * peer's implementation as ordinary files, instead of each of N agents fetching
 * and `git show`-ing the same blobs.
 */
describe("materialized bound inputs", () => {
  const documents = (pins: readonly [string, string, string][]) =>
    pins.map(([agent, commitSha, kind]) => ({
      agent,
      commitSha,
      path: `.plans/issue-1/${kind === "review" ? "review" : "plan"}.md`,
      kind
    }));

  const readingMirror = (contents: Record<string, string> = {}) => {
    const calls: string[] = [];
    return {
      calls,
      readBlob: async (sha: string, path: string) => {
        calls.push(`${sha}:${path}`);
        return contents[`${sha}:${path}`] ?? `body of ${sha}:${path}\n`;
      },
      materializeWorktree: async () => undefined,
      removeWorktree: async () => undefined
    };
  };

  it("writes one content-addressed packet with a manifest that matches the files", async () => {
    const { paths } = fixture();
    const ballot = { kind: "consensus-ballot", agent: "codex", commitSha: "4".repeat(40),
      path: ".code-reviews/issue-1/consensus-ballot-codex-round-1.json" };
    const ballotJson = JSON.stringify({ disposition: "revise", rationale: "Preserve the authorized product parent." });
    const mirror = readingMirror({ [`${ballot.commitSha}:${ballot.path}`]: ballotJson });
    const inputs = [...documents([
      ["claude", "1".repeat(40), "plan"],
      ["codex", "2".repeat(40), "plan"],
      ["codex", "3".repeat(40), "review"]
    ]), ballot];

    const result = await materializeBoundInputs({ mirror, paths, inputs });

    expect(result.inputSetHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.packetDir).toBe(join(paths.issueInputsRoot, result.inputSetHash as string));
    expect(result.entries).toHaveLength(4);
    expect(result.omitted).toEqual([]);

    for (const entry of result.entries) {
      // Every path the action will list has to exist, and hold exactly the
      // bytes the cited pin holds.
      const onDisk = readFileSync(entry.localPath, "utf8");
      expect(onDisk).toBe(entry.kind === "consensus-ballot" ? ballotJson : `body of ${entry.commitSha}:${entry.path}\n`);
      expect(entry.sha256).toBe(createHash("sha256").update(onDisk).digest("hex"));
    }

    const manifest = JSON.parse(readFileSync(result.manifestPath as string, "utf8")) as {
      inputSetHash: string;
      entries: { commitSha: string; localPath: string; sha256: string }[];
    };
    expect(manifest.inputSetHash).toBe(result.inputSetHash);
    expect(manifest.entries.map((entry) => entry.localPath).sort()).toEqual(
      result.entries.map((entry) => entry.localPath).sort()
    );
  });

  /**
   * A packet is immutable and named by what it holds, so re-preparing the same
   * action must cost nothing. Re-reading the blobs would move the very
   * per-read cost this change removes from the agents onto the coordinator,
   * once per action rather than once per issue.
   */
  it("reuses an existing packet without reading the mirror again", async () => {
    const { paths } = fixture();
    const inputs = documents([["claude", "4".repeat(40), "plan"]]);

    const first = readingMirror();
    const before = await materializeBoundInputs({ mirror: first, paths, inputs });
    expect(first.calls).toHaveLength(1);

    const second = readingMirror();
    const after = await materializeBoundInputs({ mirror: second, paths, inputs });
    expect(second.calls).toEqual([]);
    expect(after.packetDir).toBe(before.packetDir);
    expect(after.entries.map((entry) => entry.localPath)).toEqual(
      before.entries.map((entry) => entry.localPath)
    );
  });

  /**
   * Convenience state must never be able to stall an issue: the action still
   * cites the pin, and the pinned `git show` fallback still reaches it.
   */
  it("omits an unreadable document instead of failing preparation", async () => {
    const { paths } = fixture();
    const mirror = {
      readBlob: async () => null,
      materializeWorktree: async () => undefined,
      removeWorktree: async () => undefined
    };
    const result = await materializeBoundInputs({
      mirror,
      paths,
      inputs: documents([["claude", "5".repeat(40), "plan"]])
    });
    expect(result.entries).toEqual([]);
    expect(result.omitted).toHaveLength(1);
    expect(result.omitted[0]).toContain("unreadable");
  });

  it("materializes one worktree per distinct pin and prunes superseded ones", async () => {
    const { paths } = fixture();
    const created: [string, string][] = [];
    const removed: string[] = [];
    const shared = "6".repeat(40);
    const mirror = {
      readBlob: async () => null,
      materializeWorktree: async (target: string, sha: string) => {
        created.push([target, sha]);
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "marker"), sha);
      },
      removeWorktree: async (target: string) => {
        removed.push(target);
      }
    };
    const pins = [
      { agent: "claude", commitSha: shared, path: ".signals/x.json", kind: "implementation" },
      { agent: "codex", commitSha: shared, path: ".signals/y.json", kind: "implementation" },
      { agent: "codex", commitSha: "7".repeat(40), path: ".signals/z.json", kind: "implementation" }
    ];

    const result = await materializeBoundInputs({ mirror, paths, inputs: pins });

    // Two distinct pins, three inputs: the shared pin is checked out once.
    expect(created).toHaveLength(2);
    expect(created.map(([, sha]) => sha)).toEqual([shared, "7".repeat(40)]);
    expect(result.worktrees).toHaveLength(2);
    expect(result.worktrees[0]?.localPath).toBe(join(paths.issueWorktreesRoot, `claude-${shared.slice(0, 8)}`));

    // A later action binding only the second pin retires the first.
    const keep = worktreeLabelsFor(paths, [pins[2] as (typeof pins)[number]]);
    const pruned = await pruneSupersededWorktrees({ mirror, paths, keep });
    expect(pruned).toEqual([join(paths.issueWorktreesRoot, `claude-${shared.slice(0, 8)}`)]);
    // Unregistered through the mirror before the directory goes: pruning a
    // registration whose directory still exists collects nothing.
    expect(removed).toEqual(pruned);
    expect(existsSync(join(paths.issueWorktreesRoot, `claude-${shared.slice(0, 8)}`))).toBe(false);
    expect(existsSync(join(paths.issueWorktreesRoot, `codex-${"7".repeat(8)}`))).toBe(true);
  });

  /**
   * The wiring, not just the module: an action that names a file must not be
   * published before that file exists, or the first agent to read it is worse
   * off than before.
   */
  it("publishes an action whose listed bound-input paths already exist", async () => {
    const { paths } = fixture();
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R3.review", gateId: "gate-3-selection", round: null },
        accepted: current.activeRoster.map((agent, index) => ({
          stepId: "R2.plan" as const,
          agent,
          round: null,
          submissionSha: String(index + 1).repeat(40),
          path: `.plans/issue-1/plan.md`,
          acceptedAt: now
        })),
        agents: Object.fromEntries(
          current.activeRoster.map((agent) => [
            agent,
            { ...current.agents[agent], stepId: "R3.review", status: "idle", actionId: null }
          ])
        ),
        updatedAt: now
      })
    );

    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      const command = args[2] ?? "";
      if (command === "show") {
        return { exitCode: 0, stdout: Buffer.from(`# plan for ${args[3] ?? ""}\n`), stderr: "" };
      }
      if (command === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${"d".repeat(40)}\n`), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    await new CoordinatorRunLoop(paths, { mirror, tmux: null }).runTick();

    const body = readFileSync(agentRuntimePaths(paths, "claude").action, "utf8");
    expect(body).toContain("## Bound input files");
    const listed = [...body.matchAll(/: "([^"]+)"$/gm)].map((match) => match[1] as string);
    expect(listed.length).toBeGreaterThan(0);
    for (const path of listed) {
      expect(existsSync(path), path).toBe(true);
      expect(path.startsWith(paths.issueInputsRoot) || path.startsWith(paths.issueWorktreesRoot)).toBe(true);
    }
  });

  /**
   * A rejected artifact is re-issued as the same action with corrections. That
   * is the worst moment to lose the exported paths: the agent is being asked to
   * fix something, and the shim still refuses the reads the files replaced.
   */
  it.each(["R3.review", "R3.plan-ballot"] as const)("keeps the bound-input paths when %s is re-issued without leaking private corrections", async (stepId) => {
    const { paths } = fixture();
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId, gateId: "gate-3-selection", round: null },
        accepted: current.activeRoster.map((agent, index) => ({
          stepId: "R2.plan" as const,
          agent,
          round: null,
          submissionSha: String(index + 1).repeat(40),
          path: ".plans/issue-1/plan.md",
          acceptedAt: now
        })),
        agents: Object.fromEntries(
          current.activeRoster.map((agent) => [
            agent,
            { ...current.agents[agent], stepId, status: "idle", actionId: null }
          ])
        ),
        updatedAt: now
      })
    );
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      const command = args[2] ?? "";
      if (command === "show") return { exitCode: 0, stdout: Buffer.from("# a plan\n"), stderr: "" };
      if (command === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${"d".repeat(40)}\n`), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const messages: string[] = [], verbose: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null,
      log: (message) => messages.push(message), verbose: (message) => verbose.push(message) });
    await loop.runTick();

    const actionPath = agentRuntimePaths(paths, "claude").action;
    const first = readFileSync(actionPath, "utf8");
    expect(first).toContain("## Bound input files");

    // Private parse failures can contain ballot values, unlike public Git corrections.
    if (stepId === "R3.plan-ballot") {
      const actionId = readCursorsState(paths).agents.claude!.actionId!;
      writeAgentResponse(agentResponsePath(paths, "claude", actionId), paths.issueRoot,
        { actionId, choice: "private-choice", rationale: "Private rationale." });
      writeFileSync(agentRuntimePaths(paths, "claude").complete, `response ${actionId}\n`);
    } else {
      writeFileSync(agentRuntimePaths(paths, "claude").complete, "not-a-sha\n");
    }
    await loop.runTick();

    const reissued = readFileSync(actionPath, "utf8");
    expect(reissued).toContain("Correct these outstanding items");
    expect(reissued).toContain("## Bound input files");
    if (stepId === "R3.plan-ballot") {
      expect(reissued).toContain("choice private-choice is not eligible");
      expect(verbose.join("\n")).toContain("1 validation finding(s); see its task file");
      expect([...messages, ...verbose].join("\n")).not.toMatch(/private-choice|Private rationale/);
    }
    const boundPaths = [...reissued.matchAll(/^- .*: "([^"]+)"$/gm)].map((match) => match[1] as string);
    expect(boundPaths.length).toBeGreaterThan(0);
    for (const path of boundPaths) {
      expect(existsSync(path), path).toBe(true);
    }
  });

  /**
   * A packet is content-addressed and handed to every agent on the step as
   * verified peer input. Checking only that a file is present would let one
   * whose bytes were replaced be served under a pin that still looks right.
   */
  it("rebuilds a packet whose recorded digest no longer matches its bytes", async () => {
    const { paths } = fixture();
    const inputs = [
      { agent: "claude", commitSha: "8".repeat(40), path: ".plans/issue-1/plan.md", kind: "plan" }
    ];
    const mirror = {
      readBlob: async () => "the real plan\n",
      materializeWorktree: async () => undefined,
      removeWorktree: async () => undefined
    };

    const first = await materializeBoundInputs({ mirror, paths, inputs });
    const entry = first.entries[0] as { localPath: string; sha256: string };

    // Tamper: same path, different bytes.
    chmodSync(entry.localPath, 0o600);
    writeFileSync(entry.localPath, "substituted\n");

    const second = await materializeBoundInputs({ mirror, paths, inputs });
    expect(second.omitted.join(" ")).toContain("failed validation and was rebuilt");
    expect(readFileSync(entry.localPath, "utf8")).toBe("the real plan\n");
    expect(second.entries[0]?.sha256).toBe(entry.sha256);
  });

  /**
   * `<agent>-<sha8>` is not a unique function of the pin. Reusing on the path
   * alone lets an action cite one commit and point every reader at another
   * tree, with nothing in the action looking wrong.
   */
  it("replaces a worktree whose checkout does not match the bound pin", async () => {
    const { paths } = fixture();
    const pin = "9".repeat(40);
    const created: string[] = [];
    const removed: string[] = [];
    const mirror = {
      readBlob: async () => null,
      materializeWorktree: async (target: string, sha: string) => {
        created.push(sha);
        mkdirSync(target, { recursive: true });
        execFileSync("git", ["init", "-q", target]);
        writeFileSync(join(target, "marker"), sha);
      },
      removeWorktree: async (target: string) => {
        removed.push(target);
      }
    };
    const inputs = [{ agent: "claude", commitSha: pin, path: ".signals/x.json", kind: "implementation" }];

    const first = await materializeBoundInputs({ mirror, paths, inputs });
    const localPath = first.worktrees[0]?.localPath as string;
    expect(existsSync(localPath)).toBe(true);
    // The stub tree's HEAD is not the pin, which is exactly the collision shape:
    // the directory exists and holds the wrong commit.
    const second = await materializeBoundInputs({ mirror, paths, inputs });
    expect(removed).toEqual([localPath]);
    expect(created).toEqual([pin, pin]);
    expect(second.worktrees[0]?.localPath).toBe(localPath);
  });

  it("leaves nothing to materialize for a step that binds no artifacts", async () => {
    const { paths } = fixture();
    const mirror = readingMirror();
    const result = await materializeBoundInputs({ mirror, paths, inputs: [] });
    expect(result).toMatchObject({ inputSetHash: null, packetDir: null, entries: [], worktrees: [] });
    expect(mirror.calls).toEqual([]);
  });
});

describe("coordinator-resolved change scope", () => {
  const pinnedInputs = (pins: readonly [string, string][]) =>
    pins.map(([agent, commitSha]) => ({
      agent,
      commitSha,
      path: `.signals/issue-1/implementation-ready-${agent}.json`,
      kind: "implementation"
    }));

  const countingMirror = (paths: readonly string[]) => {
    const calls: string[] = [];
    return {
      calls,
      changedPaths: async (base: string, tip: string) => {
        calls.push(`${base}..${tip}`);
        return [...paths];
      }
    };
  };

  it("resolves one entry per pinned input", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const mirror = countingMirror(["src/b.ts", "src/a.ts"]);
    const scope = await resolveChangeScope(
      mirror,
      start,
      pinnedInputs([
        ["claude", "1".repeat(40)],
        ["codex", "2".repeat(40)]
      ])
    );
    expect(scope.map((entry) => entry.agent)).toEqual(["claude", "codex"]);
    expect(scope[0]?.paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(scope[0]?.truncated).toBe(false);
  });

  /**
   * The whole point of resolving centrally: four agents comparing the same pins
   * must cost one diff per pin, not one per agent per pin.
   */
  it("reads each distinct pin once even when several inputs share it", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const mirror = countingMirror(["src/a.ts"]);
    const shared = "3".repeat(40);
    await resolveChangeScope(
      mirror,
      start,
      pinnedInputs([
        ["claude", shared],
        ["codex", shared],
        ["cursor", "4".repeat(40)]
      ])
    );
    expect(mirror.calls).toEqual([`${start.baselineSha}..${shared}`, `${start.baselineSha}..${"4".repeat(40)}`]);
  });

  it("does no git work for a step with no pinned inputs", async () => {
    const { paths } = fixture();
    const mirror = countingMirror(["src/a.ts"]);
    const scope = await resolveChangeScope(mirror, readStartState(paths), [
      { agent: "claude", commitSha: "5".repeat(40), path: ".plans/issue-1/plan.md", kind: "plan" }
    ]);
    expect(scope).toEqual([]);
    expect(mirror.calls).toEqual([]);
  });

  it("caps a large diff and marks it truncated", async () => {
    const { paths } = fixture();
    const many = Array.from({ length: CHANGE_SCOPE_PATH_LIMIT + 5 }, (_, index) =>
      `src/f${String(index).padStart(4, "0")}.ts`
    );
    const scope = await resolveChangeScope(countingMirror(many), readStartState(paths), pinnedInputs([["claude", "6".repeat(40)]]));
    expect(scope[0]?.paths).toHaveLength(CHANGE_SCOPE_PATH_LIMIT);
    expect(scope[0]?.truncated).toBe(true);
  });

  /**
   * Advisory scope must never be able to stall a step: an unreadable pin is
   * omitted, and the action is still prepared.
   */
  it("omits a pin whose diff cannot be read rather than failing preparation", async () => {
    const { paths } = fixture();
    const failing = {
      changedPaths: async () => {
        throw new Error("unknown revision");
      }
    };
    const scope = await resolveChangeScope(failing, readStartState(paths), pinnedInputs([["claude", "7".repeat(40)]]));
    expect(scope).toEqual([]);
  });

  /**
   * The memoisation guarantee has to hold on the failure path too. Caching only
   * successes meant four agents bound to one unreadable pin produced four
   * failing git invocations per tick — the exact per-agent repetition this
   * feature exists to remove, surviving in the branch no test covered.
   */
  it("attempts an unreadable pin once per tick, not once per input", async () => {
    const { paths } = fixture();
    let attempts = 0;
    const failing = {
      changedPaths: async () => {
        attempts += 1;
        throw new Error("unknown revision");
      }
    };
    const broken = "8".repeat(40);
    const scope = await resolveChangeScope(
      failing,
      readStartState(paths),
      pinnedInputs([
        ["claude", broken],
        ["codex", broken],
        ["cursor", broken]
      ])
    );
    expect(scope).toEqual([]);
    expect(attempts).toBe(1);
  });

  // The branch is prepared before any agent starts, but an agent that compacts
  // or restarts only has the action in front of it. It used to be told once, on
  // the first action of the run.
  it("tells every action that the branch is already checked out", () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    for (const stepId of ["R1.join", "R2.plan", "R4.implement", "R7.finalize"] as const) {
      const order = buildOrder(paths, start, cursors, "claude", stepId, null);
      const raw = renderAction(order);
      expect(raw.split("Stay on the prepared branch").length - 1, stepId).toBe(1);
      expect(raw).toContain(order.branch);
      expect(order.task.includes("Containment check"), stepId).toBe(stepId === "R1.join" || stepId === "R2.plan");
    }
    const reused = {
      ...start,
      guardReuse: {
        claude: { issue: 313, version: "claude 2.0", binding: "a".repeat(64), verifiedAt: "2026-08-11T10:00:00.000Z" }
      }
    };
    expect(buildOrder(paths, reused, cursors, "claude", "R2.plan", null).task).not.toContain("Containment check");
    expect(buildOrder(paths, reused, cursors, "codex", "R2.plan", null).task).toContain("Containment check");
    const afterJoin = {
      ...cursors,
      accepted: [{
        stepId: "R1.join" as const,
        agent: "claude",
        round: null,
        submissionSha: "c".repeat(40),
        path: ".signals/issue-1/participation-ready-claude.json",
        acceptedAt: "2026-08-11T10:00:00.000Z"
      }]
    };
    expect(buildOrder(paths, start, afterJoin, "claude", "R2.plan", null).task).not.toContain("Containment check");
    expect(buildOrder(paths, start, afterJoin, "codex", "R2.plan", null).task).toContain("Containment check");
    for (const [id, prefix] of [["opencode", "OpenCode: "], ["custom", "Custom: "]] as const) {
      expect(buildOrder(paths, start, cursors, id, "R2.plan", null).commitPrefix).toBe(prefix);
    }
    // A restarted agent still has complete probe instructions in the protocol,
    // without making action content depend on asynchronous lifecycle evidence.
    const protocol = readFileSync(join(repoRoot, "templates/product/AGENTS.protocol.md"), "utf8");
    expect(protocol).toContain("after a restart/configuration change");
    expect(protocol).toContain("coord containment-probe --issue");
    expect(protocol).toContain("Do not repeat for every action");
  });

  it("carries configured context paths from start state into every order", () => {
    const { paths } = fixture();
    const start = { ...readStartState(paths), contextPaths: ["docs/repo-map.md"] };
    const order = buildOrder(paths, start, readCursorsState(paths), "claude", "R2.plan", null);
    expect(order.contextPaths).toEqual(["docs/repo-map.md"]);
    expect(order.changeScope).toEqual([]);
  });
});
