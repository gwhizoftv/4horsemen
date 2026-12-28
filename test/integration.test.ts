import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setOwnerPause } from "../src/ownerControls.js";
import { clearCompletion } from "../src/action.js";
import { observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { writeAgentResponse } from "../src/ballotResponse.js";
import { COMPARISON_HEADER, COMPARISON_SEPARATOR, comparisonRow, computeInputSetHash } from "../src/evidence.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths, createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop, type RunLoopDependencies } from "../src/runLoop.js";
import {
  appendJournal,
  dropAgent,
  initializeOperationalState,
  readCursorsState,
  readJournal,
  readStartState,
  mutateCursorsState,
  setPaused,
  writeCursorsState
} from "../src/state.js";
import { roundForStep, type InternalOrder, type WorkflowStepId } from "../src/steps.js";
import { TmuxController } from "../src/tmux.js";

const agents = ["claude", "codex", "cursor", "antigravity"] as const;
const activeAfterDrop = ["claude", "codex", "cursor"] as const;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const git = (root: string, ...args: string[]): string =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

const commonArtifact = (order: InternalOrder, artifact: string) => ({
  protocolVersion: 1,
  artifact,
  issue: order.issue,
  issueSessionId: order.issueSessionId,
  agent: order.agent
});

describe("four-agent coordinator canary", () => {
  it(
    "drives exact-SHA evidence, a drop, one revision, consensus, and finalization without merging",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "coord-e2e-"));
      roots.push(root);
      const origin = join(root, "origin.git");
      const seed = join(root, "seed");
      execFileSync("git", ["init", "--bare", "-q", origin]);
      execFileSync("git", ["init", "-q", seed]);
      writeFileSync(join(seed, "README.md"), "fixture\n");
      writeFileSync(join(seed, "unchanged.js"), "export const supported = true;\n");
      git(seed, "add", ".");
      git(seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "baseline");
      git(seed, "branch", "-M", "main");
      git(seed, "remote", "add", "origin", origin);
      git(seed, "push", "-q", "origin", "main");
      execFileSync("git", ["--git-dir", origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
      const baselineSha = git(seed, "rev-parse", "HEAD");

      const clones = new Map<string, string>();
      for (const agent of agents) {
        const clone = join(root, `clone-${agent}`);
        execFileSync("git", ["clone", "-q", origin, clone]);
        git(clone, "checkout", "-qb", `issue-1/${agent}`, "origin/main");
        clones.set(agent, clone);
      }

      const runtimeRoot = join(root, "runtime");
      const paths = issueRuntimePaths(runtimeRoot, 1);
      createIssueRuntime(paths, agents);
      const githubOrigin = "https://github.com/example/fixture.git";
      initializeOperationalState(paths, {
        issue: 1,
        issueSessionId: `issue-1:${baselineSha}`,
        baselineSha,
        profile: "consensus", finalReviewer: "antigravity",
        originalRoster: [...agents],
        branchTemplate: "issue-{issue}/{agent}",
        baseBranch: "main",
        maxRevisionRounds: 3,
        prPolicy: "owner-only",
        automationDigest: "b".repeat(64),
        automationDigestScheme: "sha256-length-prefixed-v1",
        automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
        trustedSourceCommit: "c".repeat(40),
        // Publication needs a github.com origin for gh; fetch/push still use the local bare via the injected mirror.
        origin: githubOrigin,
        coordRoot: runtimeRoot,
        configPath: join(root, "config.json"),
        agents: agents.map((id) => ({ id, root: clones.get(id) as string, launcher: `start-${id}.sh`, delivery: "pull" })),
        checks: [{ name: "fixture-check", argv: ["node", "-e", "process.exit(0)"] }],
        pollIntervalMs: 100
      });
      writeFileSync(
        paths.issueSnapshot,
        `${JSON.stringify(
          {
            repository: "example/fixture",
            number: 1,
            title: "Four-agent coordinator canary",
            body: "Drive consensus through finalization.",
            url: "https://github.com/example/fixture/issues/1"
          },
          null,
          2
        )}\n`
      );

      const checkArgv: string[][] = [];
      const comments: string[] = [];
      const mirror = new BareMirror(paths.mirror, origin);
      const dependencies: RunLoopDependencies = {
        tmux: null,
        mirror,
        pullRequestOpener: async (input) => {
          expect(input.draft).toBe(true);
          expect(input.head).toBe("issue-1/cursor-final");
          expect(input.title).toBe("Issue 1: Four-agent coordinator canary");
          expect(input.body).toContain("Closes #1");
          return { url: "https://github.com/example/fixture/pull/1" };
        },
        processRunner: async (argv) => {
          if (argv[0] === "gh") {
            if (argv.includes("POST")) comments.push(argv.at(-1)!);
            return { exitCode: 0, stderr: "", stdout: argv.includes("user") ? '{"login":"owner"}'
              : argv.includes("POST") ? '{"id":17}' : '[[]]' };
          }
          if (argv[0] !== "git") checkArgv.push([...argv]);
          return { exitCode: 0, stdout: "", stderr: "" };
        }
      };
      let loop = new CoordinatorRunLoop(paths, dependencies);
      await loop.initializeEffects();
      await loop.runTick();

      const currentOrder = (agent: string): InternalOrder => {
        const start = readStartState(paths);
        const cursors = readCursorsState(paths);
        const cursor = cursors.agents[agent];
        if (cursor?.stepId === null || cursor?.stepId === undefined || cursor.actionId === null) {
          throw new Error(`No current action for ${agent}.`);
        }
        return buildOrder(
          paths,
          start,
          cursors,
          agent,
          cursor.stepId,
          roundForStep(cursor.stepId, cursors.issueCursor.round),
          cursor.actionId,
          cursor.outstanding
        );
      };

      const commitAndPush = (agent: string, path: string, content: string, message: string): string => {
        const clone = clones.get(agent);
        if (clone === undefined) throw new Error(`Missing clone ${agent}.`);
        const target = join(clone, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
        git(clone, "add", path);
        git(clone, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", message);
        const commit = git(clone, "rev-parse", "HEAD");
        git(clone, "push", "-q", "origin", `HEAD:refs/heads/issue-1/${agent}`);
        return commit;
      };

      const submit = (agent: string, content: string): string => {
        const order = currentOrder(agent);
        expect(order.submissionMode).toBe("git");
        const submission = commitAndPush(agent, order.requiredPath, content, `${order.stepId} ${agent}`);
        const receipt = agentRuntimePaths(paths, agent).complete;
        // End to end, through the mailbox: every agent publishes its SHA to its
        // own drop and the workflow still advances on it.
        expect(receipt).toBe(join(paths.completesRoot, "issue-1", agent, "complete"));
        writeFileSync(receipt, `${submission}\n`);
        return submission;
      };

      const respond = (
        agent: string,
        body: ({ choice: string } | { disposition: "approve" | "revise" | "escalate" }) &
          { rationale: string; requiredChanges?: string[] }
      ): void => {
        const order = currentOrder(agent);
        expect(order.submissionMode).toBe("response");
        expect(order.responsePath).toBeTruthy();
        writeAgentResponse(order.responsePath as string, paths.issueRoot, {
          actionId: order.actionId,
          ...body
        });
        const receipt = agentRuntimePaths(paths, agent).complete;
        expect(receipt).toBe(join(paths.completesRoot, "issue-1", agent, "complete"));
        writeFileSync(receipt, `response ${order.actionId}\n`);
      };

      const expectStep = (stepId: WorkflowStepId): void => {
        expect(readCursorsState(paths).issueCursor.stepId).toBe(stepId);
      };

      expectStep("R1.join");
      for (const agent of agents) {
        const order = currentOrder(agent);
        submit(
          agent,
          JSON.stringify({
            ...commonArtifact(order, "participation-ready"),
            baselineSha,
            automationDigest: order.automationDigest
          })
        );
      }
      await loop.runTick();

      expectStep("R2.plan");
      expect(currentOrder("claude").task).toContain("smallest change that fully solves it");
      const plan = `# Implementation Plan

## Exact File Map
- \`src/product-claude.txt\`
- \`src/product-codex.txt\`
- \`src/product-cursor.txt\`
- \`src/product-antigravity.txt\`

## Reuse and Scope
Reuse the existing product-file submission helpers; no new modules or fixtures are required.

## Tests
Run the integration canary.

## Alternatives Rejected
Do not trust moving branch tips.

## Risks and Mitigations
Bind every input commit.

## Conclusion
Implement the selected product files.
`;
      for (const agent of ["claude", "codex"] as const) submit(agent, plan);
      await loop.runTick();
      expect(readCursorsState(paths).accepted.filter((submission) => submission.stepId === "R2.plan")).toHaveLength(2);
      submit("cursor", plan);
      const cursorPendingPlan = agentRuntimePaths(paths, "cursor").complete;
      expect(existsSync(cursorPendingPlan)).toBe(true);
      let cursors = readCursorsState(paths);
      appendJournal(paths, { type: "agent-dropped", agent: "antigravity", details: { reason: "fixture unavailable" } });
      cursors = dropAgent(cursors, "antigravity");
      const droppedRuntime = agentRuntimePaths(paths, "antigravity");
      clearCompletion(droppedRuntime.complete);
      if (existsSync(droppedRuntime.action)) unlinkSync(droppedRuntime.action);
      writeCursorsState(paths, cursors);
      await loop.runTick();
      expect(readCursorsState(paths).accepted.filter((submission) => submission.stepId === "R2.plan")).toHaveLength(3);
      expect(existsSync(cursorPendingPlan)).toBe(false);

      expectStep("R3.review");
      for (const agent of activeAfterDrop) {
        const order = currentOrder(agent);
        expect(order.inputs.every((input) => input.agent !== "antigravity")).toBe(true);
        submit(
          agent,
          `# Review\n\n## Findings\n${order.inputs.map((input) => `- ${input.commitSha}`).join("\n")}\n\n## Verdict\nProceed.\n`
        );
      }
      await loop.runTick();

      expectStep("R3.plan-ballot");
      for (const agent of activeAfterDrop) {
        respond(agent, {
          choice: "codex",
          rationale: "The plans are mechanically complete.",
          requiredChanges: agent === "claude" ? ["Document the revision test."] : []
        });
      }
      await loop.runTick();

      expectStep("R3.plan-revise");
      const first = currentOrder("codex");
      expect(first.requiredChangeIds).toEqual(["[ballot:claude#1]"]);
      expect(first.inputs.map((input) => input.kind)).toEqual([
        "selected-plan", ...activeAfterDrop.map(() => "plan-ballot"), ...activeAfterDrop.map(() => "review")
      ]);
      const dispositions = "\n## Review Dispositions\n" +
        first.inputs.filter((input) => input.kind === "review").map((review) =>
          `- ${review.commitSha} No objections.\n`).join("") +
        "- [ballot:claude#1] Incorporated in Tests.\n";
      const draft = plan.replace("Run the integration canary.", "Test the revision through the integration canary.");
      const rejectedPin = submit("codex", draft + dispositions);
      await loop.runTick();
      expectStep("R3.plan-verify");
      const verify = currentOrder("claude");
      expect(verify.inputs[0]).toMatchObject({ kind: "plan-revision", commitSha: rejectedPin });
      expect(verify.inputs.slice(1)).toEqual(first.inputs.slice(1));
      respond("cursor", { disposition: "revise", rationale: "Scope is incomplete.",
        requiredChanges: ["Include the revision output file."] });
      await loop.runTick();
      loop = new CoordinatorRunLoop(paths, dependencies);
      for (const agent of ["claude", "codex"]) respond(agent, { disposition: "approve", rationale: "Looks good." });
      await loop.runTick();

      expectStep("R3.plan-revise");
      const second = currentOrder("codex");
      expect(second.inputs[0]).toMatchObject({ kind: "selected-plan", commitSha: rejectedPin });
      expect(second.inputs.slice(1, first.inputs.length)).toEqual(first.inputs.slice(1));
      expect(second.requiredChangeIds).toEqual(["[ballot:claude#1]", "[verification-1:cursor#1]"]);
      const revisionActionText = readFileSync(agentRuntimePaths(paths, "codex").action, "utf8");
      const file = JSON.parse(revisionActionText.match(/^Manifest: (".*")$/m)![1]) as string;
      const files = JSON.parse(readFileSync(file, "utf8")).entries as (InternalOrder["inputs"][number] & { localPath: string })[];
      expect(files.map(({ kind, agent, commitSha, path }) => ({ kind, agent, commitSha, path }))).toEqual(second.inputs);
      for (const entry of files.filter((item) => item.kind.endsWith("ballot"))) {
        const ballot = JSON.parse(readFileSync(entry.localPath, "utf8"));
        const stored = readCursorsState(paths).acceptedResponses.find((vote) => vote.actionId === ballot.actionId);
        expect(ballot.requiredChanges).toEqual(stored?.requiredChanges);
        if (entry.kind === "plan-verify-ballot") expect(ballot.revisedPlan.commitSha).toBe(rejectedPin);
      }
      const approvedPin = submit("codex", draft.replace("## Exact File Map", "## Exact File Map\n- `src/revision.txt`") +
        dispositions + "- [verification-1:cursor#1] Incorporated in the file map.\n");
      await loop.runTick();
      expectStep("R3.plan-verify");
      for (const agent of activeAfterDrop) {
        expect(currentOrder(agent).inputs[0]?.commitSha).toBe(approvedPin);
        respond(agent, { disposition: "approve", rationale: "All requests are addressed." });
      }
      await loop.runTick();
      expectStep("R4.implement");
      for (const agent of activeAfterDrop) {
        const order = currentOrder(agent);
        expect(order.inputs).toEqual([{ kind: "selected-plan", agent: "codex", commitSha: approvedPin, path: first.requiredPath }]);
        expect(order.approvedPaths).toContain("src/revision.txt");
      }
      expect(readJournal(paths).some((event) => event.details.approvedPlanSha === approvedPin &&
        event.details.approvedPlanRound === 2)).toBe(true);
      expect(currentOrder("codex").task).toContain("smallest change that fully solves it");
      {
        const afterBallot = readCursorsState(paths);
        expect(afterBallot.derived.planSelection?.selectedAgents).toEqual(["codex"]);
        expect(afterBallot.evidence.branch).toBe("issue-1/coordinator-evidence");
        expect(afterBallot.evidence.tip).toMatch(/^[a-f0-9]{40}$/);
        expect(
          afterBallot.ballotBatches.some(
            (batch) => batch.kind === "plan-ballot-batch" && batch.status === "published"
          )
        ).toBe(true);
      }
      expect(readJournal(paths).some((event) => event.type === "decision-derived")).toBe(true);
      expect(readJournal(paths).some((event) => event.type === "ballot-batch-published")).toBe(true);
      const claudeOrder = currentOrder("claude");
      const claudePin = commitAndPush("claude", "src/product-claude.txt", "claude product\n", "product claude");
      submit("claude", JSON.stringify({ ...commonArtifact(claudeOrder, "implementation-ready"),
        inputSetHash: computeInputSetHash(claudeOrder.inputs), implementationCommitSha: claudePin,
        approvedPaths: claudeOrder.approvedPaths }));
      await loop.runTick();
      const originalOrder = currentOrder("codex");
      const wip = join(clones.get("codex")!, "src/product-codex.txt");
      mkdirSync(dirname(wip), { recursive: true });
      writeFileSync(wip, "unfinished product\n");
      const request = (agent: string, path: string): string => {
        const order = currentOrder(agent);
        return submit(agent, JSON.stringify({ ...commonArtifact(order, "plan-amendment-request"),
          actionId: order.actionId, inputSetHash: computeInputSetHash(order.inputs), scopeHash: order.scopeHash,
          explanation: "A necessary regression test was omitted from the original map.",
          additionalPaths: [{ path, reason: "Test the approved behavior." }] }));
      };
      const proposalSha = request("codex", "test/product.test.ts");
      await loop.runTick();
      expectStep("R4.amend-ballot");
      expect(currentOrder("claude").inputs.some((input) => input.commitSha === proposalSha)).toBe(true);
      expect(currentOrder("cursor").inputs).toContainEqual(expect.objectContaining({ kind: "selected-plan", commitSha: approvedPin }));
      expect(readCursorsState(paths).accepted.find((entry) => entry.agent === "claude" && entry.stepId === "R4.implement")?.productPin).toBe(claudePin);
      expect(readFileSync(wip, "utf8")).toBe("unfinished product\n");
      respond("claude", { disposition: "approve", rationale: "Necessary test." });
      await loop.runTick();
      loop = new CoordinatorRunLoop(paths, dependencies); // resume a partial ballot
      for (const agent of ["codex", "cursor"]) respond(agent, { disposition: "approve", rationale: "Necessary test." });
      const publish = mirror.publishBranch.bind(mirror);
      mirror.publishBranch = async () => { throw new Error("network timeout"); };
      await loop.runTick();
      expectStep("R4.amend-ballot");
      expect(readCursorsState(paths).amendments).toEqual([]);
      const frozen = readCursorsState(paths).ballotBatches.find((batch) => batch.kind === "amendment-ballot-batch")!;
      expect(frozen.status).toBe("failed");
      mirror.publishBranch = async (sha, branch) => {
        await publish(sha, branch);
        // A concurrent owner pause after the push must win over acceptance.
        mutateCursorsState(paths, (state) => setPaused(state, true));
      };
      loop = new CoordinatorRunLoop(paths, dependencies); // retry the exact frozen publication
      await loop.runTick();
      expect(readCursorsState(paths).paused).toBe(true);
      expect(readCursorsState(paths).amendments).toEqual([]);
      expectStep("R4.amend-ballot");
      mirror.publishBranch = publish;
      mutateCursorsState(paths, (state) => setPaused(state, false));
      loop = new CoordinatorRunLoop(paths, dependencies);
      await loop.runTick(); // reconcile the already-pushed commit, then resolve once
      expectStep("R4.implement");
      expect(readCursorsState(paths).amendments).toHaveLength(1);
      expect(readCursorsState(paths).amendments?.[0]?.evidenceSha).toBe(frozen.commitSha);
      expect(existsSync(agentRuntimePaths(paths, "claude").action)).toBe(false);
      expect(currentOrder("codex").actionId).not.toBe(originalOrder.actionId);
      expect(currentOrder("codex").scopeHash).not.toBe(originalOrder.scopeHash);
      expect(currentOrder("codex").inputs).toEqual(originalOrder.inputs);
      expect(currentOrder("codex").approvedPaths).toContain("test/product.test.ts");
      expect(readFileSync(agentRuntimePaths(paths, "codex").action, "utf8")).toContain("Approved file-map amendments");
      for (const agent of ["codex", "cursor"] as const) {
        const order = currentOrder(agent);
        expect(order.inputs.map((input) => input.agent)).toEqual(["codex"]);
        commitAndPush(agent, "test/product.test.ts", "regression\n", "missing regression test");
        const pin = commitAndPush(agent, `src/product-${agent}.txt`, `${agent} product\n`, `product ${agent}`);
        submit(
          agent,
          JSON.stringify({
            ...commonArtifact(order, "implementation-ready"),
            inputSetHash: computeInputSetHash(order.inputs),
            scopeHash: order.scopeHash,
            implementationCommitSha: pin,
            approvedPaths: order.approvedPaths
          })
        );
      }
      await loop.runTick();

      expectStep("R5.compare");
      const ratings: Record<string, string[]> = {
        claude: ["4", "4", "1", "4", "4", "4", "88.75", "0", "88.75", "Regression"],
        codex: ["3", "4", "3", "unknown", "4", "4", "72.5", "15", "87.5", "none"],
        cursor: ["3", "4", "3", "2", "4", "4", "80", "0", "80", "none"]
      };
      const evidenceNotes = `- claude / Regression / critical: repro interrupted write | recovery
  Finding: Recovery must keep the last good record. A failed write deletes it.
  Repair: Keep the previous record until the replacement succeeds.
- codex / Test quality / unknown: no result for the regression test
  Resolve: Run the regression test at this pin.
` + [["codex", "Correctness"], ["codex", "Regression"], ["cursor", "Correctness"], ["cursor", "Regression"], ["cursor", "Test quality"]]
        .map(([agent, criterion]) => `- ${agent} / ${criterion} / risk: src/product-${agent}.txt:1\n  Finding: The boundary is not handled.\n`).join("");
      const comparisons = new Map<string, string>();
      for (const agent of activeAfterDrop) {
        const order = currentOrder(agent);
        const implementations = order.inputs.filter((input) => input.kind === "implementation");
        const supporting = order.inputs.filter((input) => input.kind !== "implementation");
        expect(implementations.map((input) => input.agent).sort()).toEqual([...activeAfterDrop]);
        expect(supporting).toEqual([
          { kind: "selected-plan", agent: "codex", commitSha: approvedPin, path: first.requiredPath },
          expect.objectContaining({ kind: "approved-amendment-request", commitSha: proposalSha }),
          ...activeAfterDrop.map(() => expect.objectContaining({ kind: "amendment-approval", commitSha: frozen.commitSha }))
        ]);
        const actionText = readFileSync(agentRuntimePaths(paths, agent).action, "utf8");
        const exported = JSON.parse(readFileSync(JSON.parse(actionText.match(/^Manifest: (".*")$/m)![1]) as string, "utf8")) as {
          entries: { commitSha: string; path: string; localPath: string }[]; omitted: string[] };
        expect(exported.omitted).toEqual([]);
        expect(exported.entries).toHaveLength(supporting.length);
        for (const entry of exported.entries) {
          expect(readFileSync(entry.localPath, "utf8")).toBe(await mirror.readBlob(entry.commitSha, entry.path));
        }
        const comparison = ["## Comparison", "", COMPARISON_HEADER, COMPARISON_SEPARATOR,
          ...implementations.map((input) => comparisonRow([input.agent, input.commitSha, ...ratings[input.agent]!])), "",
          ...supporting.map((input) => `- ${input.kind}: ${input.commitSha}`), "", evidenceNotes].join("\n");
        comparisons.set(agent, comparison);
        submit(agent, comparison);
      }
      await loop.runTick();

      expectStep("R5.compare-ballot");
      expect(currentOrder("claude").inputs.map((input) => input.kind)).toEqual(activeAfterDrop.map(() => "implementation"));
      const vote = {
        choice: "cursor",
        rationale: "Claude scores higher but loses records on recovery; Codex has unknown test quality.",
        requiredChanges: ["Test the unhandled boundary."]
      };
      const tipBeforeVotes = readCursorsState(paths).evidence.tip;
      respond("claude", vote);
      await loop.runTick();
      expectStep("R5.compare-ballot");
      expect(readCursorsState(paths).acceptedResponses.filter((entry) => entry.stepId === "R5.compare-ballot")).toHaveLength(1);
      expect(readCursorsState(paths).evidence.tip).toBe(tipBeforeVotes);
      expect(readCursorsState(paths).ballotBatches.some((batch) => batch.kind === "comparison-ballot-batch")).toBe(false);
      for (const agent of ["codex", "cursor"]) respond(agent, vote);
      await loop.runTick();

      expectStep("R6.revise");
      expect(currentOrder("cursor").task).toContain("smallest change that fully solves it");
      expect(readCursorsState(paths).derived.implementationSelection).toMatchObject({
        winner: "cursor",
        reviser: "cursor"
      });
      expect(
        readCursorsState(paths).ballotBatches.some(
          (batch) => batch.kind === "comparison-ballot-batch" && batch.status === "published"
        )
      ).toBe(true);
      expect(existsSync(agentRuntimePaths(paths, "claude").action)).toBe(false);
      expect(existsSync(agentRuntimePaths(paths, "codex").action)).toBe(false);
      const revisionBefore = currentOrder("cursor");
      expect(revisionBefore.approvedPaths).toContain("src/revision.txt");
      expect(revisionBefore.inputs.map(({ kind, agent }) => ({ kind, agent }))).toEqual([
        { kind: "implementation", agent: "cursor" },
        ...activeAfterDrop.map((agent) => ({ kind: "consensus-ballot", agent })),
        ...activeAfterDrop.map((agent) => ({ kind: "review", agent }))
      ]);
      const revisionAction = readFileSync(agentRuntimePaths(paths, "cursor").action, "utf8");
      expect(revisionAction).toContain("## Bound input files");
      const manifestPath = JSON.parse(revisionAction.match(/^Manifest: (".*")$/m)![1]) as string;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        entries: { kind: string; agent: string; commitSha: string; path: string; localPath: string }[];
        omitted: string[];
      };
      expect(manifest.omitted).toEqual([]);
      const feedback = manifest.entries.filter((entry) => entry.kind === "review" || entry.kind === "consensus-ballot");
      expect(feedback.map(({ kind, agent, commitSha, path }) => ({ kind, agent, commitSha, path })))
        .toEqual(revisionBefore.inputs.filter((input) => input.kind !== "implementation"));
      for (const entry of feedback) {
        expect(revisionAction).toContain(JSON.stringify(entry.localPath));
        expect(readFileSync(entry.localPath, "utf8")).toBe(await mirror.readBlob(entry.commitSha, entry.path));
        if (entry.kind === "review") expect(readFileSync(entry.localPath, "utf8")).toBe(comparisons.get(entry.agent));
        else expect(JSON.parse(readFileSync(entry.localPath, "utf8"))).toMatchObject(vote);
      }
      const worktreePath = JSON.parse(revisionAction.match(/^- implementation worktree .*: (".*")$/m)![1]) as string;
      expect(git(worktreePath, "rev-parse", "HEAD")).toBe(revisionBefore.inputs[0].commitSha);
      request("cursor", "test/unnecessary.test.ts");
      await loop.runTick();
      expectStep("R4.amend-ballot");
      expect(readCursorsState(paths).pendingAmendment?.sequence).toBe(2);
      expect(readCursorsState(paths).pendingAmendment?.resume).toEqual({ stepId: "R6.revise", round: 1 });
      for (const agent of activeAfterDrop) respond(agent, {
        disposition: agent === "codex" ? "revise" : "approve", rationale: "Use the already approved regression file."
      });
      await loop.runTick();
      expectStep("R6.revise");
      expect(currentOrder("cursor").round).toBe(1);
      expect(currentOrder("cursor").inputs).toEqual(revisionBefore.inputs);
      expect(currentOrder("cursor").inputs).toHaveLength(1 + 2 * activeAfterDrop.length);
      expect(currentOrder("cursor").scopeHash).toBe(revisionBefore.scopeHash);
      expect(currentOrder("cursor").approvedPaths).not.toContain("test/unnecessary.test.ts");
      expect(currentOrder("cursor").task).toContain("last amendment was rejected");
      request("cursor", "test/revision.test.ts");
      await loop.runTick();
      expectStep("R4.amend-ballot");
      expect(readCursorsState(paths).pendingAmendment?.sequence).toBe(3);
      for (const agent of activeAfterDrop) respond(agent, { disposition: "approve", rationale: "Necessary revision regression." });
      await loop.runTick();
      expectStep("R6.revise");
      expect(currentOrder("cursor").inputs).toEqual(revisionBefore.inputs);
      expect(currentOrder("cursor").scopeHash).not.toBe(revisionBefore.scopeHash);
      expect(currentOrder("cursor").approvedPaths).toContain("test/revision.test.ts");
      expect(readCursorsState(paths).amendments?.map((entry) => entry.outcome)).toEqual(["approved", "rejected", "approved"]);
      commitAndPush("cursor", "test/revision.test.ts", "revision regression\n", "revision regression");
      let revisionPin = "";
      {
        const order = currentOrder("cursor");
        revisionPin = commitAndPush("cursor", "src/revision.txt", "revision one\n", "revision product");
        submit(
          "cursor",
          JSON.stringify({
            ...commonArtifact(order, "revision-ready"),
            inputSetHash: computeInputSetHash(order.inputs),
            scopeHash: order.scopeHash,
            round: 1,
            revisedBranchHead: revisionPin,
            basedOn: order.inputs.filter((input) => input.kind === "implementation").map((input) => input.commitSha)
          })
        );
      }
      await loop.runTick();

      expectStep("R6.ballot");
      for (const agent of activeAfterDrop) {
        respond(agent, {
          disposition: "approve",
          rationale: "The revision satisfies the plan."
        });
      }
      await loop.runTick();

      expectStep("R6.final-review");
      const reviewer = agentRuntimePaths(paths, "claude");
      const pane = { id: "%7", window: "@3", pid: "1", token: "", dead: false };
      const terminal = new TmuxController(async () => ({ exitCode: 0, stdout: "0\tclaude\t0\t0", stderr: "" }));
      terminal.reviewPane = async () => ({ ...pane });
      let launches = 0;
      terminal.restartReviewer = async (_, agent, __, token, ___, permitted) => {
        expect(agent.id).toBe("claude");
        expect(permitted()).toBe(true);
        pane.pid = String(++launches + 1);
        pane.token = token;
        return null;
      };
      const session = (id: string) => observeAgentLifecycle(paths, "claude", {
        eventName: "SessionStart", kind: "session-start", sessionId: id
      });
      const resume = async () => {
        loop = new CoordinatorRunLoop(paths, { ...dependencies, terminal });
        return loop.runTick();
      };
      session("original");
      const review = async (round: number, pin: string) => {
        const old = readCursorsState(paths).agents.claude!.lastAcceptedActionId!;
        writeFileSync(reviewer.ready, "ready " + old);
        for (let tick = 0; tick < 4; tick++) await resume();
        expect(existsSync(reviewer.action)).toBe(false);
        expect(launches).toBe(round === 1 ? 1 : 3);
        let sessionId = "review-" + round;
        session(sessionId);
        const confirmed = await resume();
        await resume();
        const order = currentOrder("claude");
        if (round === 1) {
          // Crash between publishing the file and saving the cursor.
          writeCursorsState(paths, confirmed);
          expect((await resume()).agents.claude).toMatchObject({ actionId: order.actionId, status: "ordered" });
          expect(launches).toBe(1);
          submit("claude", "Reviewed: wrong pin");
          await resume();
          expect(currentOrder("claude").task).toContain("Correct these outstanding items");
          pane.dead = true;
          const held = await resume();
          expect(held.holds[0]?.reason).toBe("harness-gone");
          setOwnerPause(paths, false, { hold: held.holds[0]!.id });
          await resume();
          await resume();
          pane.dead = false;
          sessionId = "replacement";
          session(sessionId);
          session("review-1");
          const recovered = await resume();
          expect(recovered.finalReview?.restart).toMatchObject({ confirmed: sessionId, actionId: order.actionId, round });
          expect(currentOrder("claude").task).toContain("Correct these outstanding items");
          expect(launches).toBe(2);
        }
        const action = readFileSync(reviewer.action, "utf8");
        const tree = JSON.parse(action.match(/^- review-target worktree .*: (".*")$/m)![1]) as string;
        expect(git(tree, "rev-parse", "HEAD")).toBe(pin);
        expect(readFileSync(join(tree, "unchanged.js"), "utf8")).toContain("supported");
        for (const name of [".plans", ".signals", ".code-reviews"])
          expect(existsSync(join(tree, name, "issue-1"))).toBe(false);
        const command = action.split("\n").find(line => line.startsWith("git -C "))!;
        const patch = execFileSync("/bin/sh", ["-c", command], { encoding: "utf8" });
        expect(patch).toContain("src/revision.txt");
        expect(patch).not.toContain("comparison.md");
        expect(action).not.toContain("amendment-approval");
        expect(action).toContain("github-issue.json");
        expect(order.inputs.map(i => i.kind)).toContain("approved-amendment-request");
        if (round === 2) expect(order.inputs.map(i => i.kind)).toEqual(expect.arrayContaining(["final-review", "final-response"]));
        const findings = round === 1
          ? "### F1 blocking\nFile: src/revision.txt:1\nRule: retain data\nFailure: write drops data\n" +
            "### F2 minor\nFile: src/revision.txt:1\nRule: retain case\nFailure: case changes"
          : "None";
        const sha = submit("claude", [
          "Action: " + order.actionId, "Round: " + round, "Inputs: " + computeInputSetHash(order.inputs),
          "Reviewed: " + pin, "## Findings", findings, "## Verdict", round === 1 ? "blocking" : "clear"
        ].join("\n"));
        observeAgentLifecycle(paths, "claude", { kind: "stopped", eventName: "Stop", sessionId });
        if (round === 2) pane.dead = true; // completed evidence wins over exit detection
        await resume();
        return sha;
      };
      const reviewSha = await review(1, revisionPin);
      expectStep("R6.final-fix");
      const beforeFix = currentOrder("cursor");
      request("cursor", "test/final.test.ts");
      await resume();
      expectStep("R4.amend-ballot");
      for (const agent of activeAfterDrop) respond(agent, { disposition: "approve", rationale: "Exercise the reported bug." });
      await resume();
      expectStep("R6.final-fix");
      const fix = currentOrder("cursor");
      expect(fix.round).toBe(1);
      expect(fix.inputs).toEqual(beforeFix.inputs);
      expect(fix.scopeHash).not.toBe(beforeFix.scopeHash);
      expect(fix.approvedPaths).toContain("test/final.test.ts");
      commitAndPush("cursor", "test/final.test.ts", "final regression\n", "regression");
      const fixedPin = commitAndPush("cursor", "src/revision.txt", "corrected\n", "fix");
      submit("cursor", JSON.stringify({
        ...commonArtifact(fix, "final-fix-ready"), actionId: fix.actionId, reviewSha,
        inputSetHash: computeInputSetHash(fix.inputs), round: 1, scopeHash: fix.scopeHash,
        basedOn: [revisionPin], revisedBranchHead: fixedPin,
        responses: [{ id: "F1", disposition: "fixed", reason: "retained all data" },
          { id: "F2", disposition: "rejected", reason: "case is preserved" }]
      }));
      await resume();
      await review(2, fixedPin);
      expectStep("R7.finalize");
      expect(readCursorsState(paths).derived.consensus).toMatchObject({
        round: 1,
        consensusPin: revisionPin
      });
      expect(
        readCursorsState(paths).ballotBatches.some(
          (batch) => batch.kind === "consensus-ballot-batch" && batch.status === "published" && batch.round === 1
        )
      ).toBe(true);
      const cursorClone = clones.get("cursor") as string;
      // Ballot evidence lives on the coordinator evidence branch, not agent clones.
      for (const agent of activeAfterDrop) {
        expect(existsSync(join(cursorClone, `.plans/issue-1/ballot-${agent}.json`))).toBe(false);
        expect(existsSync(join(cursorClone, `.code-reviews/issue-1/ballot-${agent}.json`))).toBe(false);
        expect(existsSync(join(cursorClone, `.code-reviews/issue-1/consensus-ballot-${agent}-round-1.json`))).toBe(
          false
        );
      }
      for (const directory of [".plans/issue-1", ".signals/issue-1", ".code-reviews/issue-1"]) {
        rmSync(join(cursorClone, directory), { recursive: true, force: true });
      }
      git(cursorClone, "add", "-A");
      git(cursorClone, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "cleanup only");
      const finalSha = git(cursorClone, "rev-parse", "HEAD");
      git(cursorClone, "push", "-q", "origin", "HEAD:refs/heads/issue-1/cursor");
      {
        const order = currentOrder("cursor");
        submit(
          "cursor",
          JSON.stringify({
            ...commonArtifact(order, "finalization"),
            consensusSha: fixedPin,
            finalSha,
            checks: [{ argv: ["node", "-e", "process.exit(0)"], exitCode: 0 }]
          })
        );
      }
      const final = await loop.runTick();
      expect(final.completed).toBe(true);
      expect(comments).toHaveLength(1);
      expect(comments[0]).toContain("case is preserved");
      expect(comments[0]).toContain(fixedPin);
      expect(final.publication).toMatchObject({
        status: "completed",
        finalSha,
        branch: "issue-1/cursor-final",
        url: "https://github.com/example/fixture/pull/1"
      });
      expect(checkArgv).toEqual([["node", "-e", "process.exit(0)"]]);
      expect(final.accepted.find((submission) => submission.stepId === "R7.finalize")?.productPin).toBe(finalSha);
    },
    120_000
  );
});

describe("lifecycle nudge canary", () => {
  it("never piles a second prompt on Stop and sends the next action when the agent writes ready", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "coord-lifecycle-e2e-"));
    roots.push(workspace);
    const root = join(workspace, "coord-runtime");
    mkdirSync(root, { recursive: true });
    const paths = issueRuntimePaths(root, 1, join(workspace, "completes"));
    createIssueRuntime(paths, ["codex"]);
    initializeOperationalState(paths, {
      issue: 1,
      issueSessionId: `issue-1:${"a".repeat(40)}`,
      baselineSha: "a".repeat(40),
      profile: "solo",
      originalRoster: ["codex"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin: "https://github.com/example/fixture.git",
      coordRoot: root,
      configPath: join(root, "config.json"),
      agents: [
        {
          id: "codex",
          root: join(root, "clone-codex"),
          launcher: "start-codex.sh",
          delivery: "both",
          harnessProcess: "codex"
        }
      ],
      checks: [{ name: "true", argv: ["true"] }],
      pollIntervalMs: 100
    });
    let nowMs = Date.parse("2026-08-18T00:00:00.000Z");
    let submittedPrompts = 0;
    const idle = "› \n? for shortcuts\n";
    let paneText = idle;
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: paneText, stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) submittedPrompts += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux, now: () => new Date(nowMs).toISOString() });
    await loop.runTick();
    expect(submittedPrompts).toBe(1);
    paneText = readAgentLifecycle(paths).agents.codex!.action!.actionId;
    nowMs += 45_000;
    await loop.runTick();
    expect(submittedPrompts).toBe(1);

    const action = readAgentLifecycle(paths).agents.codex!.action!;
    observeAgentLifecycle(paths, "codex", {
      kind: "prompt-submitted",
      eventName: "UserPromptSubmit",
      sessionId: "session-1",
      turnId: "turn-1",
      actionId: action.actionId,
      actionDigest: action.actionDigest
    });
    observeAgentLifecycle(paths, "codex", {
      kind: "stopped",
      eventName: "Stop",
      sessionId: "session-1",
      turnId: "turn-1"
    });
    await loop.runTick();
    expect(submittedPrompts).toBe(1); // a Stop is no authority to send
    nowMs += 15_000;
    await loop.runTick();
    expect(submittedPrompts).toBe(1);

    // The coordinator accepts the action and publishes the next; the agent's ready receipt sends it.
    const runtime = agentRuntimePaths(paths, "codex");
    const next = "20000000-0000-4000-8000-000000000002";
    mutateCursorsState(paths, (current) => ({ ...current, agents: { ...current.agents,
      codex: { ...current.agents.codex!, actionId: next, lastAcceptedActionId: action.actionId } } }));
    writeFileSync(runtime.action, readFileSync(runtime.action, "utf8").replaceAll(action.actionId, next));
    paneText = idle;
    nowMs += 1_000;
    await loop.runTick();
    expect(submittedPrompts).toBe(1);
    writeFileSync(runtime.ready, `ready ${action.actionId}\n`);
    await loop.runTick();
    expect(submittedPrompts).toBe(2);
    expect(existsSync(runtime.ready)).toBe(false);
    await loop.runTick();
    expect(submittedPrompts).toBe(2);
  });
});
