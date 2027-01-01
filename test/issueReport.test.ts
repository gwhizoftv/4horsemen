import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, seedGuardReuse } from "./support/runLoopFixture.js";
import { computeInputSetHash } from "../src/evidence.js";
import { completionStatus, renderIssueReport, roundHeading, runOutcome } from "../src/issueReport.js";
import { applyLifecycleObservation, initialAgentLifecycle } from "../src/agentLifecycle.js";
import type { CursorsState, StartState } from "../src/state.js";
import { cursorsStateSchema, initialCursors } from "../src/state.js";

const pin = "f".repeat(40);
const impl = "e".repeat(40);

it("reports unknown runtime containment rather than inferring it from installation", () => {
  expect(renderIssueReport(start("owner-only"), complete(), initialAgentLifecycle(["cursor"])))
    .toContain("containment hook=unverified shim=unverified (session identity unavailable)");
});

it("shows reuse in live status only for a reported session and matching policy, preserving history", () => {
  const { paths } = fixture({ roster: ["codex"] });
  const { start: snapshot, clone } = seedGuardReuse(paths);
  const cursors = initialCursors(snapshot);
  const lifecycle = initialAgentLifecycle(["codex"]);
  const report = () => renderIssueReport(snapshot, cursors, lifecycle);
  const reused = "containment hook=active, reused from issue 313 shim=unverified";
  expect(report()).toContain("hook=unverified");
  lifecycle.agents.codex = applyLifecycleObservation(lifecycle.agents.codex!,
    { kind: "session-start", eventName: "SessionStart", sessionId: "first" }, snapshot.createdAt);
  const active = report();
  expect(active).toContain(reused);
  expect(active).not.toContain("[WARN]");
  chmodSync(join(clone, ".coord/bin/git"), 0o644);
  const changed = report();
  expect(changed).toContain("[WARN] Issue 1:");
  expect(changed).toContain("hook=unverified");
  cursors.completed = true;
  expect(report()).toContain(reused);
});

const start = (policy: StartState["prPolicy"]): StartState =>
  ({
    formatVersion: 4,
    issue: 1,
    issueSessionId: `issue-1:${"a".repeat(40)}`,
    baselineSha: "a".repeat(40),
    profile: "consensus",
    originalRoster: ["cursor"],
    branchTemplate: "issue-{issue}/{agent}",
    baseBranch: "main",
    maxRevisionRounds: 3,
    prPolicy: policy,
    automationDigest: "b".repeat(64),
    automationDigestScheme: "sha256-length-prefixed-v1",
    automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
    trustedSourceCommit: "c".repeat(40),
    origin: "https://github.com/example/project.git",
    coordRoot: "/runtime",
    configPath: "/runtime/config.json",
    agents: [{ id: "cursor", root: "/c", launcher: "start-cursor.sh", delivery: "pull" }],
    checks: [{ name: "check", argv: ["true"] }],
    pollIntervalMs: 1000,
    contextPaths: [],
    createdAt: "2026-08-13T00:00:00.000Z"
  }) as StartState;

const complete = (overrides: Partial<CursorsState["publication"]> = {}): CursorsState =>
  ({
    formatVersion: 4,
    stateRevision: 1,
    issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
    activeRoster: ["cursor"],
    droppedAgents: [],
    derived: {
      planSelection: null,
      implementationSelection: {
        kind: "implementation-selection",
        algorithm: "plurality-active-roster-v1",
        inputSetHash: "b".repeat(64),
        activeRoster: ["cursor"],
        inputs: [
          {
            kind: "implementation",
            agent: "cursor",
            submissionSha: "c".repeat(40),
            path: ".signals/issue-1/implementation-ready-cursor.json",
            productPin: impl
          }
        ],
        decisionId: `implementation-selection:${"b".repeat(64)}`,
        supersedes: null,
        decidedAt: "2026-08-13T00:00:00.000Z",
        winner: "cursor",
        implementationPin: impl,
        reviser: "cursor"
      },
      consensus: null
    },
    ownerQuestion: null,
    lastOwnerAnswer: null,
    publication: {
      status: "completed",
      finalSha: pin,
      branch: "issue-1/cursor-final",
      url: "https://github.com/example/project/pull/9",
      error: null,
      attempts: 1,
      ...overrides
    },
    evidence: {
      branch: "issue-1/coordinator-evidence",
      tip: "d".repeat(40)
    },
    paused: false,
    manualPaused: false,
    holds: [],
    actionSafety: {},
    resourceBindingChecks: {},
    abandoned: false,
    completed: true,
    agents: {},
    accepted: [
      {
        stepId: "R7.finalize",
        agent: "cursor",
        round: null,
        submissionSha: "d".repeat(40),
        productPin: pin,
        path: ".signals/issue-1/finalization-ready-cursor.json",
        acceptedAt: "2026-08-13T00:00:00.000Z"
      }
    ],
    acceptedResponses: [],
    ballotBatches: [],
    updatedAt: "2026-08-13T00:00:00.000Z"
  }) as CursorsState;

describe("issue report", () => {
  it("shows only the current action's scrollback wait and qualifies a paused observation", () => {
    const config = start("owner-only");
    const cursors = initialCursors(config);
    const actionId = "10000000-0000-4000-8000-000000000001";
    const lastReminderAt = new Date(Date.parse(cursors.updatedAt) + 180_000).toISOString();
    cursors.agents.cursor = { ...cursors.agents.cursor!, actionId, status: "ordered" };
    cursors.actionSafety = cursorsStateSchema.parse({ ...cursors, actionSafety: { cursor: {
      actionId, activityAt: cursors.updatedAt,
      scrollbackWait: { observedAt: cursors.updatedAt, lastReminderAt }
    } } }).actionSafety;
    const notice = "the cursor pane is scrolled back; scroll to the bottom to let coord send";
    expect(renderIssueReport(config, cursors)).toContain(`[WAIT] ${notice}`);
    for (const patch of [
      { completed: true }, { abandoned: true }, { activeRoster: [] }, { actionSafety: {} },
      { agents: { cursor: { ...cursors.agents.cursor!, actionId: "20000000-0000-4000-8000-000000000002" } } }
    ]) expect(renderIssueReport(config, { ...cursors, ...patch })).not.toContain(notice);
    const paused = renderIssueReport(config, { ...cursors, paused: true, manualPaused: true });
    expect(paused).toContain(`Last observed scrollback wait for cursor at ${lastReminderAt}; automatic delivery is paused.`);
    expect(paused).not.toContain(notice);
  });

  it("reports unknown holds and scoped recovery without implying capacity or auto-resume", () => {
    const cursors = complete();
    cursors.completed = false; cursors.paused = true; cursors.manualPaused = true;
    cursors.holds = [{ id: "hold-id", agent: "cursor", actionId: "action-id", sessionId: null,
      reason: "nudge-loop", evidenceId: "budget", observedAt: cursors.updatedAt, resetsAt: null,
      confidence: "unknown", retryOwner: "owner", evidence: null }];
    const text = renderIssueReport(start("owner-only"), cursors);
    expect(text).toContain("Manual pause: active");
    expect(text).toContain("No provider failure confirmed; provider recovery time unknown. Who acts next: you.");
    expect(text).toContain("coord resume --issue 1 --agent cursor --reset-nudge-budget");
    expect(text).toContain("coord resume --issue 1 --coord-runtime '/runtime' clears only this pause");
    expect(text).toContain("add --run to resume only if the coordinator was stopped");
    expect(text).toContain("Hold hold-id:");
    expect(text).not.toContain("quota exhausted");
    cursors.holds.push({ ...cursors.holds[0]!, id: "another-hold" });
    const ambiguous = renderIssueReport(start("owner-only"), cursors);
    expect(ambiguous).not.toContain("--agent cursor");
    expect(ambiguous).toContain("--hold hold-id --reset-nudge-budget");
    expect(ambiguous).toContain("--hold another-hold --reset-nudge-budget");
  });
  it("separates cause, exact recheck time, blocked windows and redacted detail from owner release", () => {
    const cursors = complete();
    cursors.completed = false; cursors.paused = true;
    cursors.activeRoster = ["codex"];
    const window = { source: "codex-app-server" as const, limitId: "codex", window: "secondary" as const,
      usedPercent: 100, windowDurationMins: 10_080, resetsAt: "2026-08-20T00:00:00.000Z" };
    const evidence = { vendor: "codex" as const, failureClass: "usage-window" as const, classConfidence: "confirmed" as const,
      windows: [window], detail: "limit for Bearer [redacted]", episodeId: "a:codex", observedAt: cursors.updatedAt };
    cursors.holds = [{ id: "exact", agent: "codex", actionId: "action-id", sessionId: null, reason: "vendor-failure",
      evidenceId: "e", observedAt: cursors.updatedAt, resetsAt: window.resetsAt, confidence: "exact", retryOwner: "owner", evidence }];
    const safety = { actionId: "action-id", sends: 1, lastSendAt: null, reserved: false, deferrals: [], holdGeneration: 0,
      observationChecks: 0, nextObservationAt: null, activityAt: cursors.updatedAt,
      resource: { starts: 2, failures: 0, inFlight: null, nextAt: "2026-08-20T00:00:30.000Z", consumedDeadlines: [], terminal: null, episode: null } };
    cursors.actionSafety = { codex: safety };
    let text = renderIssueReport(start("owner-only"), cursors);
    expect(text).toContain("cause usage-window (codex, confirmed); provider reset 2026-08-20T00:00:00.000Z (recheck time, not guaranteed availability)");
    expect(text).toContain("Blocked windows: codex/secondary 100% (resets 2026-08-20T00:00:00.000Z).");
    expect(text).toContain("Vendor detail (redacted): limit for Bearer [redacted]");
    expect(text).toContain("next automatic check at 2026-08-20T00:00:30.000Z; quota reads 2/6");
    cursors.actionSafety = { codex: { ...safety, resource: { ...safety.resource, nextAt: null, terminal: "no exact provider deadline" } } };
    text = renderIssueReport(start("owner-only"), cursors);
    expect(text).toContain("stopped (no exact provider deadline); owner release required.");
    expect(text).toContain("coord resume --issue 1 --agent codex");
  });

  it("names the pin, published branch, and that the owner merges", () => {
    const text = renderIssueReport(start("coord-open-unmerged"), complete());
    expect(text).toContain("Issue 1: complete");
    expect(text).toContain("Chosen agent: cursor");
    expect(text).toContain(`Final commit (PR head): ${pin}`);
    expect(text).toContain("Published branch: issue-1/cursor-final");
    expect(text).toContain("Pull request: https://github.com/example/project/pull/9");
    expect(text).toContain("owner merges");
    expect(text).toContain("Evidence branch: issue-1/coordinator-evidence");
    expect(text).toContain(`latest published tip ${"d".repeat(40)}`);
  });

  it("says the coordinator merged under coord-merged", () => {
    const text = renderIssueReport(start("coord-merged"), complete());
    expect(text).toContain("coordinator merged");
  });

  it("tells the owner to PR the final pin when publication was skipped", () => {
    const text = renderIssueReport(
      start("owner-only"),
      complete({ status: "not-required", finalSha: null, branch: null, url: null, attempts: 0 })
    );
    expect(text).toContain(`Final commit (PR head): ${pin}`);
    expect(text).toContain("legacy owner-only");
    expect(text).toContain("not from issue-1/<agent>");
  });

  it("reports when the evidence branch has not been published yet", () => {
    const withoutEvidence = {
      ...complete(),
      evidence: { branch: null, tip: null }
    };
    expect(renderIssueReport(start("coord-open-unmerged"), withoutEvidence)).toContain(
      "Evidence branch: (none yet)"
    );
  });

  it("shows delivery, ready, watchdog and health without execution state", () => {
    const at = "2026-08-13T00:00:00.000Z";
    const lifecycle = initialAgentLifecycle(["cursor"], at);
    lifecycle.agents.cursor = { ...lifecycle.agents.cursor!, health: "healthy",
      ready: { actionId: "22222222-2222-4222-8222-222222222222", at } };
    expect(renderIssueReport(start("coord-open-unmerged"), complete(), lifecycle)).toContain(
      "Agent cursor: no current task; ready for its next action; activity reports healthy, containment"
    );
    const action = { actionId: "11111111-1111-4111-8111-111111111111", actionDigest: "a".repeat(64), delivery: "injected" as const,
      orderedAt: at, injectedAt: at, acceptedAt: null, sessionId: null, turnId: null, workflowCompleteAt: null,
      sentHoldGeneration: 0, resentAt: at, waitReportedAt: null, watch: null };
    lifecycle.agents.cursor = { ...lifecycle.agents.cursor!, ready: null, action };
    expect(renderIssueReport(start("coord-open-unmerged"), complete(), lifecycle)).toContain(
      "Agent cursor: task message sent; resent after a quiet minute; activity reports healthy"
    );
    lifecycle.agents.cursor = { ...lifecycle.agents.cursor!, action: { ...action, waitReportedAt: at } };
    expect(renderIssueReport(start("coord-open-unmerged"), complete(), lifecycle)).toContain(
      "Agent cursor: task message sent; quiet, waiting on the owner; activity reports healthy"
    );
  });

  it("keeps a completed issue [OK] with in-run containment after session end and binding drift", () => {
    const at = "2026-08-13T00:00:00.000Z";
    const identity = { sessionId: "s", policyRevision: "policy", binding: "a".repeat(64), at };
    const lifecycle = initialAgentLifecycle(["cursor"], at);
    // The fixture root /c has no policy on disk, so its live binding no longer matches the probe's.
    lifecycle.agents.cursor = applyLifecycleObservation({ ...lifecycle.agents.cursor!, sessionId: "s", health: "healthy",
      containment: { hookDenial: { ...identity, probe: true }, probe: { ...identity, vendorVersion: "1.2.3",
        resolvedGit: "/c/.coord/bin/git", issueEnv: true, shim: "unverified", toolResult: "hook-denied" } } },
    { kind: "session-end", eventName: "SessionEnd", sessionId: "s" }, at);
    let text = renderIssueReport(start("coord-open-unmerged"), complete(), lifecycle);
    expect(text).toContain("[OK] Issue 1: complete");
    expect(text).toContain("containment hook=active");
    expect(text).not.toContain("runtime hook trust/activity not yet verified");
    lifecycle.agents.cursor = { ...lifecycle.agents.cursor!, health: "degraded" };
    expect(renderIssueReport(start("coord-open-unmerged"), complete(), lifecycle)).toContain("[OK] Issue 1: complete");
    lifecycle.agents.cursor = { ...lifecycle.agents.cursor!, health: "healthy" };
    text = renderIssueReport(start("coord-open-unmerged"), { ...complete(), completed: false }, lifecycle);
    expect(text).toContain("[WARN] Issue 1:");
    expect(text).toContain("containment hook=unverified");
  });

  it("says that Grok reports no activity, separately from its missing Git guard", () => {
    const active = complete();
    active.completed = false;
    const lifecycle = initialAgentLifecycle(["cursor"]);
    expect(renderIssueReport(start("owner-only"), active, lifecycle)).toMatch(/\[WARN\] cursor: runs Grok Build, which reports no turn.*Git guard is missing/);
    expect(renderIssueReport(start("owner-only"), complete(), lifecycle)).not.toContain("Git guard is missing");
  });

  it("frames the whole report and quotes recovery paths without changing control vocabulary", () => {
    const cursors = complete();
    cursors.completed = false; cursors.paused = true; cursors.manualPaused = true;
    const text = renderIssueReport({ ...start("owner-only"), coordRoot: "/runtime space/owner's" }, cursors);
    expect(text).toMatch(/^==== coord status: issue 1 ====\n\[ACTION\] Issue 1: paused/);
    expect(text).toContain("--coord-runtime '/runtime space/owner'\"'\"'s'");
    expect(text).toMatch(/Active step: .*\nActive roster: cursor\nQueued guidance: 0\n==== end coord status: issue 1 ====\n$/);
  });
});


it("reports pending/filed follow-ups and authorized-reviser recovery without exposing private ballots", () => {
  const cursors = complete();
  cursors.completed = false;
  cursors.issueCursor = { stepId: "R6.follow-up", gateId: "gate-6-consensus", round: 3 };
  cursors.derived.consensus = { kind: "consensus", algorithm: "revision-limit-active-roster-v1", objectors: ["cursor"],
    inputSetHash: "b".repeat(64), activeRoster: ["cursor"], inputs: cursors.derived.implementationSelection!.inputs,
    decisionId: `consensus:${"b".repeat(64)}:r3`, supersedes: null, decidedAt: cursors.updatedAt, round: 3, consensusPin: pin };
  cursors.droppedAgents = ["claude"];
  let report = renderIssueReport(start("owner-only"), cursors);
  expect(report).toContain("not unanimous approval");
  expect(report).toContain("Follow-up pending: cursor");
  expect(report).toContain("authorized reviser must remain active");
  expect(report).not.toContain("drop cursor");
  expect(report).toContain("historical objections are not approvals or filing receipts");
  cursors.accepted.push({ stepId: "R6.follow-up", agent: "cursor", round: 3, submissionSha: "a".repeat(40), path: ".signals/receipt.json",
    acceptedAt: cursors.updatedAt, followUp: { number: 2, url: "https://github.com/example/project/issues/2", revisionCommitSha: pin } });
  report = renderIssueReport(start("owner-only"), cursors);
  expect(report).toContain("Follow-up filed by cursor: https://github.com/example/project/issues/2");
  expect(report).not.toContain("Follow-up pending");
  cursors.derived.consensus = { ...cursors.derived.consensus, algorithm: "unanimous-active-roster-v1", objectors: undefined };
  cursors.acceptedResponses = [{ stepId: "R6.ballot", round: 3, agent: "claude", disposition: "revise",
    actionId: "10000000-0000-4000-8000-000000000001", responseSha256: "a".repeat(64), rationale: "Historical objection",
    path: "/runtime/claude.json", acceptedAt: cursors.updatedAt }];
  report = renderIssueReport(start("owner-only"), cursors);
  expect(report).toContain("remaining active agents unanimously approved revision 3 after agent drops");
  expect(report).toContain("historical objections remain recorded");
  expect(report).not.toContain("not unanimous approval");
  expect(report).not.toContain("Follow-up pending");
});

it("keeps missing legacy hooks pending and flags an unposted review after successful cleanup", () => {
  const run = start("coord-open-unmerged");
  const hooks = { ...run, postComplete: [{ name: "grade", argv: ["grade"] }] };
  const state = complete();
  expect(completionStatus(hooks, state)).toBe("Cleanup pending");
  expect(renderIssueReport(hooks, state)).toContain("[WAIT] Issue 1: cleanup pending");
  state.teardown = { exitCode: 0 };
  state.finalReview = { authority: null, assignment: null, skipped: null, comment: { finalSha: pin, id: null, warning: "offline" } };
  expect(completionStatus(run, state)).toBe("Needs attention");
  expect(renderIssueReport(run, state)).toContain("[ACTION] Issue 1: needs attention");
});

it("reports a final review's reviewer, wait, recovery commands and effect on merging", () => {
  const run = { ...start("coord-merged"), originalRoster: ["cursor", "antigravity", "claude"], finalReviewer: "antigravity" };
  const base = complete();
  const consensus = { kind: "consensus" as const, algorithm: "unanimous-active-roster-v1" as const, inputSetHash: "b".repeat(64), activeRoster: ["cursor", "claude"],
    inputs: base.derived.implementationSelection!.inputs, decisionId: `consensus:${"b".repeat(64)}:r1`, supersedes: null, decidedAt: base.updatedAt, round: 1, consensusPin: impl };
  const review = { authority: { consensus, author: "cursor", plans: [], verification: null,
    revision: { agent: "cursor", commitSha: "c".repeat(40), path: ".signals/issue-1/revision-ready-cursor-round-1.json" } }, skipped: null,
  assignment: { actionId: "10000000-0000-4000-8000-000000000001", agent: "claude", round: 1, targetSha: impl, reservedAt: base.updatedAt,
    restart: null, sessionId: null, lostSessionId: null, waiting: "its last turn has not finished" } };
  const waiting = { ...base, completed: false, activeRoster: ["cursor", "claude"], accepted: [], finalReview: review,
    issueCursor: { stepId: "R6.final-review" as const, gateId: "gate-6-consensus" as const, round: 1 } };
  let report = renderIssueReport(run, waiting);
  expect(report).toContain("Not the final reviewer: antigravity, which was dropped.");
  expect(report).toContain("[WAIT] Final review 1 by claude: its last turn has not finished.");
  expect(report).toContain("coord skip-final-review --issue 1");
  expect(report).toContain("coord restart-action --agent claude --issue 1");

  // A skip while manually paused keeps the step until the run resumes, but nobody is reviewing any more.
  report = renderIssueReport(run, { ...waiting, paused: true, manualPaused: true, finalReview: { ...review, assignment: null,
    skipped: { by: "owner" as const, reason: "the owner skipped it", at: base.updatedAt } } });
  expect(report).toContain("Final review skipped: the owner skipped it.");
  expect(report).not.toMatch(/Final reviewer:|Not the final reviewer|Begin this review again|Continue without it/);

  const blocked = { stepId: "R6.final-review" as const, agent: "claude", round: 1, submissionSha: "9".repeat(40), acceptedAt: base.updatedAt,
    path: ".code-reviews/issue-1/final-review-claude-round-1.md", finalReview: { actionId: review.assignment.actionId,
      inputSetHash: computeInputSetHash([{ kind: "review-target", agent: "cursor", commitSha: impl, path: "." }]), reviewedSha: impl, verdict: "One blocker.", findings: [{ id: "B1", severity: "blocking" as const, path: "src/a.ts", line: 1, rule: "Rule.", failure: "Failure." }] } };
  const fixed = { stepId: "R6.final-fix" as const, agent: "cursor", round: 1, submissionSha: "8".repeat(40), productPin: "7".repeat(40), acceptedAt: base.updatedAt,
    path: ".signals/issue-1/final-fix-ready-cursor-round-1.json", finalFix: { actionId: review.assignment.actionId, inputSetHash: computeInputSetHash([
      { kind: "final-review", agent: "claude", commitSha: blocked.submissionSha, path: blocked.path },
      { kind: "prior-revision", agent: "cursor", commitSha: impl, path: review.authority.revision.path }]),
      reviewSubmissionSha: blocked.submissionSha, parentSha: impl, dispositions: [{ id: "B1", disposition: "fixed" as const, explanation: "Fixed." }] } };
  const skipped = { by: "owner" as const, reason: "the owner skipped it", at: base.updatedAt };
  report = renderIssueReport(run, { ...base, accepted: [...base.accepted, blocked, fixed], finalReview: { ...review, assignment: null, skipped,
    comment: { finalSha: pin, id: null, warning: "HTTP 502" } } });
  expect(report).toContain("Final review 1 by claude: 1 blocking, 0 minor; the author fixed 1 and rejected 0.");
  expect(report).toContain("Final review skipped: the owner skipped it.");
  expect(report).toMatch(/after the last review and have not been reviewed\. You must review it before merging\./);
  expect(report).toContain("The final review record is not on the pull request: HTTP 502. Run coord 1 again to retry it.");
  expect(report).not.toContain("coordinator merged this PR");
  // A skip before any review leaves the configured policy in force.
  report = renderIssueReport(run, { ...base, finalReview: { ...review, assignment: null, skipped } });
  expect(report).toContain("coordinator merged this PR");
});

it.each([
  ["R4.implement", null, false, "Round 4: implementing"],
  ["R4.implement", 3, false, "Round 4: implementing"], // A leftover round on a step that does not repeat.
  ["R6.revise", 1, false, "Round 6: revising"],
  ["R6.follow-up", 3, false, "Round 6: filing follow-up issues"],
  ["R3.plan-revise", 2, false, "Round 3: revising the plan (pass 2)"],
  ["R7.finalize", null, true, "finished"]
] as const)("words the page heading for %s, round %s, completed %s", (stepId, round, completed, heading) => {
  expect(roundHeading({ completed, issueCursor: { ...complete().issueCursor, stepId, round } })).toBe(heading);
});

it("reports empty checks and pending future entry points without fabricating a passed test", () => {
  const report = renderIssueReport({ ...start("owner-only"), checks: [], pendingChecks: ["Native suite has not merged"] }, complete());
  expect(report).toContain("Automated checks skipped: none configured.");
  expect(report).toContain("Pending future check: Native suite has not merged");
  expect(report).not.toContain("Added checks verified");
});

it("displays Copilot's concrete frozen starting model in the issue report", () => {
  const base = start("owner-only");
  const withCopilot = {
    ...base,
    agents: [...base.agents, { id: "copilot", root: "/c-copilot", launcher: "start-copilot.sh", delivery: "both" as const, model: "gpt-5.4" }]
  };
  const report = renderIssueReport(withCopilot, complete());
  expect(report).toContain("Starting models: copilot=gpt-5.4");
});

it("explains a shared failure of the review checks and how to resume, only while that target is current", () => {
  const run = { ...start("owner-only"), reviewVerification: true as const };
  const policyDigest = "9".repeat(64);
  const submission = { stepId: "R6.revise", agent: "cursor", submissionSha: "c".repeat(40), path: ".signals/issue-1/revision.json", acceptedAt: run.createdAt };
  const state = cursorsStateSchema.parse({ ...initialCursors(run, run.createdAt), manualPaused: true, paused: true,
    issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
    accepted: [{ ...submission, round: 1, productPin: pin }, { ...submission, round: 2, submissionSha: impl, productPin: impl }],
    reviewVerification: { issueSessionId: run.issueSessionId, baselineSha: run.baselineSha,
      binding: { stepId: "R6.ballot", round: 1, agent: "cursor", actionId: null, submissionSha: submission.submissionSha, productPin: pin, policyDigest },
      records: [{ productPin: pin, policyDigest, status: "baseline-failed", awaitingOwner: true, failure: "check failed with exit 1", updatedAt: run.createdAt,
        checkResults: [{ name: "check", argv: ["true"], exitCode: 1, logPath: "/logs/target.log" }],
        excerpt: "target excerpt", baselineExcerpt: "baseline excerpt", baselineLog: "/logs/baseline.log" }] } });
  const report = renderIssueReport(run, state);
  expect(report).toContain("Check check failed on both the review target and frozen baseline.\n" +
    `Review target ${pin}: target excerpt (log: /logs/target.log)\nBaseline ${run.baselineSha}: baseline excerpt (log: /logs/baseline.log)\n` +
    "Repair the shared failure and run coord resume --issue 1 --coord-runtime '/runtime' to verify the review target again.");
  const review = state.reviewVerification!;
  const replaced = { ...state, issueCursor: { ...state.issueCursor, round: 2 }, reviewVerification: { ...review,
    binding: { ...review.binding, round: 2, submissionSha: impl, productPin: impl },
    records: [...review.records, { productPin: impl, policyDigest, status: "pending" as const, checkResults: [], updatedAt: run.createdAt }] } };
  expect(renderIssueReport(run, replaced)).not.toContain("review target");
});

it("classifies remote run outcomes across clean, failed, unfinished, abandoned, and detached states", () => {
  const run = start("coord-open-unmerged");
  const clean = { ...complete(), teardown: { exitCode: 0 as const } };
  expect(runOutcome(run, clean)).toMatchObject({
    code: 0,
    text: expect.stringMatching(/^Issue 1: Complete[\s\S]*Pull request: https:\/\/github\.com\/example\/project\/pull\/9/)
  });

  const hooks = { ...run, postComplete: [{ name: "grade", argv: ["grade"] }] };
  const failedHook = { name: "grade", status: "failed" as const, exitCode: 3, error: "bad grade", logPath: "/logs/grade.log", pid: null };
  const failedAndRefused = {
    ...complete(),
    postComplete: [failedHook],
    teardown: { exitCode: 1 as const, refused: [{ agent: "codex", reason: "dirty branch" }] }
  };
  const attention = runOutcome(hooks, failedAndRefused);
  expect(attention.code).toBe(3);
  expect(attention.text).toContain("Issue 1: Needs attention");
  expect(attention.text).toContain("Post-completion hook 'grade' failed (exit 3)");
  expect(attention.text).toContain("Clone reset refused for codex: dirty branch");
  expect(attention.text).toContain("Pull request: https://github.com/example/project/pull/9");

  const stalled = { ...complete(), postComplete: [failedHook], teardown: { exitCode: null } };
  const unfinished = runOutcome(hooks, stalled);
  expect(unfinished.code).toBe(3);
  expect(unfinished.text).toContain("Issue 1: Completed, but cleanup did not finish. Run coord 1 on the server to resume it.");
  expect(unfinished.text).toContain("Post-completion hook 'grade' failed (exit 3)");
  expect(unfinished.text).toContain("Pull request: https://github.com/example/project/pull/9");

  const failedPub = runOutcome(run, {
    ...complete({ status: "failed", error: "PR rejected" }),
    teardown: { exitCode: 0 as const }
  });
  expect(failedPub.code).toBe(3);
  expect(failedPub.text).toContain("PR rejected");

  const abandoned = runOutcome(run, { ...complete(), completed: false, abandoned: true });
  expect(abandoned.code).toBe(4);
  expect(abandoned.text).toContain("Issue 1: Abandoned");
  expect(abandoned.text).toContain("Pull request: https://github.com/example/project/pull/9");

  const detached = runOutcome(run, { ...complete(), completed: false, abandoned: false });
  expect(detached.code).toBe(4);
  expect(detached.text).toContain("Issue 1: Detached");
  expect(detached.text).toContain("Resume with coord 1.");
  expect(detached.text).toContain("Pull request: https://github.com/example/project/pull/9");

  const reopened = runOutcome(run, { ...complete(), completed: false, abandoned: false }, true);
  expect(reopened.code).toBe(4);
  expect(reopened.text).toContain("Issue 1: Detached");
  expect(reopened.text).toContain("Run coord 1 to view the new one.");
  expect(reopened.text).toContain("Pull request: https://github.com/example/project/pull/9");
});
