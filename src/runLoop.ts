import { amendedChecks, effectiveCheckDigest, persistCheckAdditions, recordCheckAddition } from "./checkAmendments.js";
import { runPostComplete } from "./postComplete.js";
import { NO_CHECKS } from "./projectChecks.js";
import { issueCoordinationPaths, type CheckProposal } from "./protocol.js";
import { randomUUID } from "node:crypto";
import { existsSync, statSync, unlinkSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { clearCompletion, clearReady, createActionId, readAction, readCompletion, readReady, writeAction } from "./action.js";
import {
  containmentCoverage,
  hookIdleSince,
  sessionReplacementProblem,
  sessionUnused,
  markActionInjected,
  markActionWorkflowComplete,
  mutateAgentLifecycle,
  orderAgentAction,
  readAgentLifecycle,
  recordAgentReady,
  updateActionWatch,
  type AgentLifecycleEntry
} from "./agentLifecycle.js";
import { locateTranscript, type TranscriptVendor } from "./transcriptRead.js";
import {
  archiveAcceptedResponse,
  clearAgentResponse,
  parseBallotResponse,
  readAgentResponse,
  responseDigest
} from "./ballotResponse.js";
import {
  assertEvidenceBranchSafe,
  ballotBatchKindForStep,
  createEvidenceCommit,
  prepareBallotBatch,
  reconcileEvidencePublication,
  resolveEvidenceParentSha,
  type BallotAcceptedSemantics
} from "./ballotPublication.js";
import { computeInputSetHash, evaluateEvidence, extractApprovedPaths, type EvidenceMirror } from "./evidence.js";
import { verifyFinalization } from "./finalization.js";
import { inspectRangeChanges, selectCandidateVerification, selectVerification, type ChangeInput } from "./changeClassification.js";
import { inspectCommitRange, type CommitRangeInspection, type CommitRangeInspector } from "./pinValidation.js";
import { runVerification, type RunVerificationInput, type RunVerificationResult } from "./verificationRunner.js";
import { checkLaunchPins } from "./verificationEnvironment.js";
import { releaseLock, tryAcquireLock } from "./verificationReceipts.js";
import { createVerificationIngestor, verificationMeasurement } from "./verificationLog.js";
import { BareMirror, GitCommandError, hermeticGitEnv, isTransientGitFailure } from "./mirror.js";
import {
  materializeBoundInputs,
  materializeFinalReview,
  pruneSupersededWorktrees,
  REVIEW_TARGET_KIND,
  worktreeLabelsFor
} from "./materializedInputs.js";
import { renderArtifactScaffold } from "./orderScaffold.js";
import {
  agentResponsePath,
  agentRuntimePaths,
  assertNoSymlink,
  containedPath,
  evidenceWorktreePath,
  resourceBindingPaths,
  type IssueRuntimePaths
} from "./paths.js";
import { finishBinding, readBindingRecord, readCodexQuota, reserveBinding, type CodexQuotaReader } from "./codexQuota.js";
import {
  assessCodexLimits,
  codexClearsBlockers,
  codexHelperVersion,
  HOLDING_CLASSES,
  latestDeadline,
  mergeCodexBlockers,
  RESOURCE_WINDOW_LIMIT,
  type ResourceEvidence
} from "./resourceEvidence.js";
import { blockersOf, finalAuthority, finalReviewChain, finalReviewEnabled, finalReviewInputs, finalReviewOutcome, inputFromSubmission, nextFinalReview, savedPlans,
  selectFinalReviewer, withCheckProposals } from "./finalReview.js";
import { decide, postConsensusStep } from "./machine.js";
import {
  appendJournal,
  atomicWriteJson,
  bindOwnerGuidance,
  currentReviewVerification,
  matchingReviewVerification,
  ownerGuidanceFor,
  resetOwnerGuidance,
  reviewVerificationEnabled,
  suspendOwnerGuidance,
  cursorsStateSchema,
  emptyResourceObservation,
  ownerPhaseTransition,
  readConfig,
  readCursorsState,
  readJournal,
  readStartState,
  releaseResourceHold,
  replaceCursor,
  setPaused,
  requireStateMutation,
  StateConflictError,
  type AcceptedResponse,
  type AcceptedSubmission,
  type AdoptedCheck,
  type BallotBatch,
  type CheckCommand,
  type ConsensusDerived,
  type CursorsState,
  type DerivedInputCitation,
  type DerivedInputKind,
  type FinalAuthority,
  type FinalReviewAssignment,
  type ImplementationSelectionDerived,
  type PlanSelectionDerived,
  type ReviewVerificationRecord,
  type ReviewVerificationTarget,
  type StartState,
  isGrokSeat
} from "./state.js";
import {
  DEFAULT_MAX_REVISION_ROUNDS,
  STEP_DEFINITIONS,
  isBallotStep,
  isProductWorkStep,
  roundForStep,
  type BallotStepId,
  describeWorkflowStep,
  type BoundInput,
  type CandidateResults,
  type ChangeScopeEntry,
  type CheckResult,
  type MaterializedInputs,
  type EvidenceObservation,
  type InternalOrder,
  type MachineDecision,
  type ReviewVerificationView,
  type WorkflowStepId
} from "./steps.js";
import { containmentPolicy, ingestContainmentProbe } from "./shellGuard.js";
import { assertGrokLaunchReady, checkGrokHost } from "./grokSandbox.js";
import {
  finalRetryMessage,
  reviewVerificationFailureMessage,
  currentScrollbackWait,
  holdRecoveryCommand,
  holdDescription,
  issueCommand,
  renderIssueReport,
  scrollbackWaitMessage
} from "./issueReport.js";
import { inspectStartupAgent } from "./doctor.js";
import { assessFollowUpIssue, finalReviewMarker, followUpKey, formatFinalizationPullRequest, githubRepositoryFromOrigin, publishFinalReviewComment,
  readGitHubIssueSnapshot, renderFinalReviewComment } from "./githubIssue.js";
import { agentLabel } from "./setupWorkspace.js";
import { prepareAgentIssueBranches } from "./prepareAgentBranch.js";
import { coordCliEntry, withGitHubAccount, type GitHubProfile } from "./githubAuth.js";
import {
  defaultTerminalBackend, harnessPromptReadiness, paneActivityDigest, paneHasBusyIndicator, renderNudgeText, WAKE_UP_TEXT,
  issueTerminalWorkspace, type OpenOwnerAgentClientsResult, type OwnerReminderOutcome, type PaneIdentity, type TerminalAdapter
} from "./terminal.js";
import { sha256, sha256OfFile } from "./hash.js";

export type ProcessResult = { exitCode: number; stdout: string; stderr: string };
export type ProcessOptions = {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  outputFd?: number;
  onSpawn?: (pid: number) => void;
};
export type ProcessRunner = (argv: readonly string[], cwd: string, options?: ProcessOptions) => Promise<ProcessResult>;

type FinalCheckCorrection = { failure: NonNullable<CursorsState["finalFailure"]>; baselineFailed: boolean };
type FinalCheckObservation = EvidenceObservation & { finalRetry?: CursorsState["finalRetry"]; correction?: FinalCheckCorrection };
type FailedCheck = Extract<RunVerificationResult, { status: "failed" }>;

const unmatchedFailures = (approved: FailedCheck, baseline: FailedCheck): string[] => {
  const counts = new Map<string, number>();
  for (const { identity } of baseline.failedTests) counts.set(identity, (counts.get(identity) ?? 0) + 1);
  const extra = approved.failedTests.filter(({ identity }) => {
    const remaining = counts.get(identity) ?? 0;
    if (!remaining) return true;
    counts.set(identity, remaining - 1);
    return false;
  });
  if (!extra.length) return [];
  const titles = extra.slice(0, 8).map(test => test.title.slice(0, 255));
  if (extra.length > titles.length) titles.push(`and ${extra.length - titles.length} more`);
  return [`Unmatched failures on the approved commit:\n${titles.join("\n")}`];
};

export const runArgv: ProcessRunner = (argv, cwd, options = {}) =>
  new Promise((resolvePromise, reject) => {
    const [command, ...args] = argv;
    if (command === undefined) {
      reject(new Error("Cannot run an empty argv."));
      return;
    }
    const timeout = options.timeoutMs;
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0)) {
      reject(new Error("Process timeout must be positive and finite."));
      return;
    }
    const grouped = timeout !== undefined && process.platform !== "win32";
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", options.outputFd ?? "pipe", options.outputFd ?? "pipe"],
      detached: grouped,
      env: command === "git" ? hermeticGitEnv(options.env) : options.env ?? process.env
    });
    let stdout: string | Buffer = timeout === undefined ? "" : Buffer.alloc(0);
    let stderr: string | Buffer = timeout === undefined ? "" : Buffer.alloc(0);
    // Bound retained diagnostics, but keep draining both pipes until close.
    const capture = (prior: string | Buffer, chunk: string): string | Buffer => {
      if (typeof prior === "string") return prior + chunk;
      return Buffer.concat([prior, Buffer.from(chunk)]).subarray(-32 * 1024);
    };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout = capture(stdout, chunk); });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr = capture(stderr, chunk); });
    let deadline: NodeJS.Timeout | undefined, escalation: NodeJS.Timeout | undefined;
    let closed = false, timedOut = false, cleanupFinished = false, settled = false;
    let exitCode = 1;
    const signal = (name: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        if (grouped) process.kill(-child.pid, name);
        else child.kill(name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    const finish = (error?: Error): void => {
      if (settled || (error === undefined && (!closed || (timedOut && !cleanupFinished)))) return;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(escalation);
      if (error !== undefined) { reject(error); return; }
      resolvePromise({ exitCode: timedOut ? 124 : exitCode, stdout: stdout.toString(),
        stderr: timedOut ? `Timed out after ${timeout} ms.\n${stderr.toString()}` : stderr.toString() });
    };
    let registrationError: Error | undefined;
    child.once("error", finish);
    child.once("close", (code) => {
      closed = true;
      exitCode = code ?? 1;
      finish(registrationError);
    });
    if (child.pid !== undefined && options.onSpawn) {
      try { options.onSpawn(child.pid); }
      catch (error) {
        registrationError = error instanceof Error ? error : new Error(String(error));
        signal("SIGKILL");
      }
    }
    if (timeout !== undefined) {
      deadline = setTimeout(() => {
        timedOut = true;
        try { signal("SIGTERM"); } catch (error) { finish(error as Error); return; }
        // A leader can close its pipes before an installer descendant exits.
        // Keep the escalation even after close, and signal the entire group.
        escalation = setTimeout(() => {
          try { signal("SIGKILL"); } catch (error) { finish(error as Error); return; }
          cleanupFinished = true;
          finish();
        }, 1_000);
      }, timeout);
    }
  });

export type PullRequestInput = {
  repository: string;
  base: string;
  head: string;
  title: string;
  body: string;
  draft: boolean;
};
export type PullRequestOpener = (input: PullRequestInput) => Promise<{ url: string }>;
export type PullRequestMerger = (input: { url: string }) => Promise<void>;

/** `runner` is account-bound by the run loop for a workspace that selects a GitHub account. */
export const openDraftPullRequest = async (input: PullRequestInput, runner: ProcessRunner = runArgv): Promise<{ url: string }> => {
  const existing = await runner(
    ["gh", "pr", "list", "--repo", input.repository, "--head", input.head, "--state", "all", "--json", "url", "--limit", "1"],
    process.cwd()
  );
  if (existing.exitCode === 0) {
    try {
      const rows = JSON.parse(existing.stdout) as Array<{ url?: unknown }>;
      if (typeof rows[0]?.url === "string" && rows[0].url !== "") return { url: rows[0].url };
    } catch {
      // Fall through to create; gh's structured output should normally parse.
    }
  }
  const result = await runner(
    [
      "gh",
      "pr",
      "create",
      "--repo",
      input.repository,
      ...(input.draft ? ["--draft"] : []),
      "--base",
      input.base,
      "--head",
      input.head,
      "--title",
      input.title,
      "--body",
      input.body
    ],
    process.cwd()
  );
  if (result.exitCode !== 0) throw new Error(`PR creation failed: ${result.stderr.trim()}`);
  return { url: result.stdout.trim() };
};

export const mergePullRequest = async (input: { url: string }, runner: ProcessRunner = runArgv): Promise<void> => {
  const ready = await runner(["gh", "pr", "ready", input.url], process.cwd());
  if (ready.exitCode !== 0 && !/not a draft/i.test(`${ready.stderr}${ready.stdout}`)) {
    throw new Error(`marking PR ready failed: ${ready.stderr.trim() || ready.stdout.trim()}`);
  }
  const merged = await runner(["gh", "pr", "merge", input.url, "--merge", "--delete-branch"], process.cwd());
  if (merged.exitCode !== 0) throw new Error(`PR merge failed: ${merged.stderr.trim() || merged.stdout.trim()}`);
};

export { githubRepositoryFromOrigin } from "./githubIssue.js";

export type RunLoopDependencies = {
  mirror?: BareMirror;
  /** How a commit range is read from the mirror; Git by default. */
  inspectRange?: CommitRangeInspector;
  /** How a verification worktree is compared with its pin; Git by default. */
  verification?: Pick<RunVerificationInput, "inputIdentity" | "isClean">;
  /** Null disables all terminal effects, including when the legacy option is set. */
  terminal?: TerminalAdapter | null;
  skipOwnerViews?: boolean;
  launchEnv?: NodeJS.ProcessEnv;
  /** Compatibility with callers that injected a controller before backend selection. */
  tmux?: TerminalAdapter | null;
  processRunner?: ProcessRunner;
  pullRequestOpener?: PullRequestOpener;
  pullRequestMerger?: PullRequestMerger;
  now?: () => string;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  actionId?: () => string;
  log?: (message: string) => void;
  verbose?: (message: string) => void;
  /** Vendor roots (`~/.claude`, `~/.codex`) whose session transcripts are watchdog activity. */
  transcriptRoots?: Partial<Record<TranscriptVendor, string | null>>;
  /** One-shot Codex quota read for an owner-bound home (#140). */
  codexQuota?: CodexQuotaReader;
};

const acceptedAt = (
  cursors: CursorsState,
  stepId: WorkflowStepId,
  activeOnly = true,
  round?: number | null
): AcceptedSubmission[] =>
  cursors.accepted.filter(
    (submission) =>
      submission.stepId === stepId &&
      (!activeOnly || cursors.activeRoster.includes(submission.agent)) &&
      (round === undefined || submission.round === round)
  );

const acceptedResponsesAt = (
  cursors: CursorsState,
  stepId: BallotStepId,
  activeOnly = true,
  round?: number | null
): AcceptedResponse[] =>
  cursors.acceptedResponses.filter(
    (response) =>
      response.stepId === stepId &&
      (!activeOnly || cursors.activeRoster.includes(response.agent)) &&
      (round === undefined || response.round === round)
  );

const publishedBallotBatch = (
  cursors: CursorsState,
  stepId: BallotStepId,
  round: number | null,
  includeFormerVoters = false
): BallotBatch | null => {
  const kind = ballotBatchKindForStep(stepId);
  const closed = acceptedResponsesAt(cursors, stepId, !includeFormerVoters, round);
  if (!includeFormerVoters && !hasCompleteActiveDenominator(cursors, closed)) return null;
  return (
    cursors.ballotBatches.find((batch) => {
      if (
        batch.kind !== kind ||
        batch.round !== round ||
        batch.status !== "published" ||
        batch.activeRoster.length !== closed.length ||
        !cursors.activeRoster.every((agent, index) => includeFormerVoters
          ? batch.activeRoster.includes(agent) : agent === batch.activeRoster[index])
      ) {
        return false;
      }
      if (batch.responses.length !== closed.length) return false;
      return batch.activeRoster.every((agent, index) => {
        const response = closed.find((candidate) => candidate.agent === agent);
        const entry = batch.responses[index];
        return (
          response !== undefined &&
          entry !== undefined &&
          entry.agent === agent &&
          entry.actionId === response.actionId &&
          entry.responseSha256 === response.responseSha256
        );
      });
    }) ?? null
  );
};

const ballotInputs = (batch: BallotBatch | null, kind = "consensus-ballot"): BoundInput[] =>
  batch === null ? [] : batch.responses.flatMap((response, index) => {
    const path = batch.paths[index];
    return path === undefined ? [] : [{ agent: response.agent, commitSha: batch.commitSha, path, kind }];
  });

const pendingOrFailedBallotBatch = (
  cursors: CursorsState,
  stepId: WorkflowStepId,
  round: number | null
): BallotBatch | null => {
  if (!isBallotStep(stepId)) {
    return null;
  }
  const kind = ballotBatchKindForStep(stepId);
  return (
    [...cursors.ballotBatches]
      .reverse()
      .find(
        (batch) =>
          batch.kind === kind &&
          batch.round === round &&
          (batch.status === "pending" || batch.status === "failed") &&
          batch.activeRoster.length === cursors.activeRoster.length &&
          batch.activeRoster.every((agent, index) => agent === cursors.activeRoster[index])
      ) ?? null
  );
};

type SelectionStep = "R3.plan-ballot" | "R5.compare-ballot";
type SelectionPolicy = NonNullable<CursorsState["selectionPolicy"]>;

const lengthPrefixed = (value: string): string => `${Buffer.byteLength(value, "utf8")}:${value}`;
const selectionDigest = (policy: SelectionPolicy, ...fields: string[]): string =>
  sha256([policy.algorithm, policy.repositoryHash, String(policy.issue), ...fields].map(lengthPrefixed).join(""));

// Each leader's score is independent of the other candidates and of the publication evidence.
const drawWinner = (policy: SelectionPolicy, stepId: SelectionStep, leaders: string[]): string => {
  let remaining = leaders;
  for (let round = 0; remaining.length > 1; round++) {
    const suffix = round === 0 ? [] : [String(round)];
    const scores = remaining.map((agent) => selectionDigest(policy, stepId, agent, ...suffix));
    const minimum = scores.reduce((best, score) => score < best ? score : best);
    remaining = remaining.filter((_, index) => scores[index] === minimum);
  }
  return remaining[0]!;
};

const pluralityResult = (
  cursors: CursorsState,
  stepId: SelectionStep,
  eligible: readonly string[],
  ballots = acceptedResponsesAt(cursors, stepId)
): { winner: string; tiedAgents: string[] } | null => {
  const counts = new Map<string, number>();
  for (const agent of cursors.activeRoster) {
    if (eligible.includes(agent)) counts.set(agent, 0);
  }
  let best = 0;
  for (const { choice } of ballots) {
    if (choice === undefined || !counts.has(choice)) continue;
    const count = counts.get(choice)! + 1;
    counts.set(choice, count);
    best = Math.max(best, count);
  }
  if (best === 0) return null;
  const leaders = [...counts.keys()].filter((agent) => counts.get(agent) === best);
  if (leaders.length === 1 || cursors.selectionPolicy === undefined) {
    return { winner: leaders[0]!, tiedAgents: [] };
  }
  const tiedAgents = leaders.sort();
  return { winner: drawWinner(cursors.selectionPolicy, stepId, tiedAgents), tiedAgents };
};

export const deterministicWinner = (
  cursors: CursorsState,
  stepId: SelectionStep,
  eligible: readonly string[]
): string | null => pluralityResult(cursors, stepId, eligible)?.winner ?? null;

export const deriveDecisionId = (
  kind: "plan-selection" | "implementation-selection" | "consensus",
  inputSetHash: string,
  round?: number | null
): string => (round == null ? `${kind}:${inputSetHash}` : `${kind}:${inputSetHash}:r${round}`);

const canonicalDerivedCitation = (citation: DerivedInputCitation): string =>
  [
    citation.kind,
    citation.agent,
    citation.submissionSha,
    citation.path,
    citation.productPin ?? "",
    citation.evidenceCommitSha ?? "",
    citation.actionId ?? ""
  ]
    .map(lengthPrefixed)
    .join("");

/**
 * Hash exactly the policy inputs, not merely the agent-authored artifact set.
 * The decision kind, ordered denominator, consensus round, and sorted exact
 * citations are all length-prefixed so neither delimiters nor roster changes
 * can alias another decision.
 */
export const computeDerivedInputSetHash = (
  kind: "plan-selection" | "implementation-selection" | "consensus",
  activeRoster: readonly string[],
  inputs: readonly DerivedInputCitation[],
  round?: number | null
): string => {
  const citations = inputs.map(canonicalDerivedCitation).sort();
  const fields = [
    "coordinator-derived-decision-v1",
    kind,
    round == null ? "" : String(round),
    String(activeRoster.length),
    ...activeRoster,
    String(citations.length),
    ...citations
  ];
  return sha256(fields.map(lengthPrefixed).join(""));
};

const submissionCitation = (submission: AcceptedSubmission, kind: DerivedInputKind): DerivedInputCitation => ({
  kind,
  agent: submission.agent,
  submissionSha: submission.submissionSha,
  path: submission.path,
  ...(submission.productPin === undefined ? {} : { productPin: submission.productPin })
});

const responseCitation = (
  response: AcceptedResponse,
  kind: DerivedInputKind,
  batch: BallotBatch
): DerivedInputCitation => ({
  kind,
  agent: response.agent,
  submissionSha: response.responseSha256,
  path: response.path,
  evidenceCommitSha: batch.commitSha,
  actionId: response.actionId
});

/**
 * Whether the votes that still count elect the recorded plan and implementation.
 * After a drop the reduced ballots are not published yet, which changes nothing by
 * itself; a vote for the dropped agent no longer counts, and it cannot win.
 */
export const selectionsHold = (cursors: CursorsState, { planSelection, implementationSelection }: CursorsState["derived"]): boolean => {
  const elected = (stepId: SelectionStep, source: WorkflowStepId): string | undefined =>
    pluralityResult(cursors, stepId, acceptedAt(cursors, source).map((submission) => submission.agent))?.winner;
  return elected("R3.plan-ballot", "R2.plan") === planSelection?.selectedAgents[0] &&
    elected("R5.compare-ballot", "R4.implement") === implementationSelection?.winner;
};

const hasCompleteActiveDenominator = (
  cursors: CursorsState,
  submissions: readonly { agent: string }[]
): boolean =>
  submissions.length === cursors.activeRoster.length &&
  cursors.activeRoster.every((agent) => submissions.some((submission) => submission.agent === agent));

const selectionFields = (
  cursors: CursorsState,
  kind: "plan-selection" | "implementation-selection",
  inputs: DerivedInputCitation[],
  tiedAgents: string[]
) => {
  const policy = cursors.selectionPolicy;
  const evidenceHash = computeDerivedInputSetHash(kind, cursors.activeRoster, inputs);
  const inputSetHash = policy === undefined ? evidenceHash : selectionDigest(policy, evidenceHash);
  return {
    ...(policy === undefined ? { algorithm: "plurality-active-roster-v1" as const } : { algorithm: policy.algorithm, tiedAgents }),
    inputSetHash,
    activeRoster: [...cursors.activeRoster],
    inputs,
    decisionId: deriveDecisionId(kind, inputSetHash)
  };
};

export const computePlanSelectionDerived = (
  cursors: CursorsState,
  now: string,
  supersedes = cursors.derived.planSelection?.decisionId ?? null
): PlanSelectionDerived | null => {
  const plans = acceptedAt(cursors, "R2.plan");
  const planEligible = plans.map((submission) => submission.agent);
  const ballots = acceptedResponsesAt(cursors, "R3.plan-ballot");
  if (!hasCompleteActiveDenominator(cursors, ballots)) return null;
  const batch = publishedBallotBatch(cursors, "R3.plan-ballot", null);
  if (batch === null) return null;
  const result = pluralityResult(cursors, "R3.plan-ballot", planEligible, ballots);
  if (result === null) return null;
  const inputs = [
    ...plans.map((submission) => submissionCitation(submission, "plan")),
    ...ballots.map((response) => responseCitation(response, "plan-ballot", batch))
  ];
  return {
    kind: "plan-selection",
    ...selectionFields(cursors, "plan-selection", inputs, result.tiedAgents),
    supersedes,
    decidedAt: now,
    selectedAgents: [result.winner]
  };
};

export const computeImplementationSelectionDerived = (
  cursors: CursorsState,
  now: string,
  supersedes = cursors.derived.implementationSelection?.decisionId ?? null
): ImplementationSelectionDerived | null => {
  const implementations = acceptedAt(cursors, "R4.implement");
  const implementationEligible = implementations.map((submission) => submission.agent);
  const ballots = acceptedResponsesAt(cursors, "R5.compare-ballot");
  if (!hasCompleteActiveDenominator(cursors, ballots)) return null;
  const batch = publishedBallotBatch(cursors, "R5.compare-ballot", null);
  if (batch === null) return null;
  const result = pluralityResult(cursors, "R5.compare-ballot", implementationEligible, ballots);
  if (result === null) return null;
  const { winner, tiedAgents } = result;
  const implementation = implementations.find((submission) => submission.agent === winner);
  if (implementation?.productPin === undefined) return null;
  const inputs = [
    ...implementations.map((submission) => submissionCitation(submission, "implementation")),
    ...ballots.map((response) => responseCitation(response, "comparison-ballot", batch))
  ];
  return {
    kind: "implementation-selection",
    ...selectionFields(cursors, "implementation-selection", inputs, tiedAgents),
    supersedes,
    decidedAt: now,
    winner,
    implementationPin: implementation.productPin,
    reviser: winner
  };
};

export const computeConsensusDerived = (
  cursors: CursorsState,
  round: number,
  now: string,
  supersedes = cursors.derived.consensus?.decisionId ?? null
): ConsensusDerived | null => {
  const revision = acceptedAt(cursors, "R6.revise", true, round).find(
    (submission) => submission.agent === cursors.derived.implementationSelection?.reviser
  );
  if (revision?.productPin === undefined) return null;
  const ballots = acceptedResponsesAt(cursors, "R6.ballot", true, round);
  if (!hasCompleteActiveDenominator(cursors, ballots) || ballots.some((ballot) =>
    ballot.disposition !== "approve" && ballot.disposition !== "revise" && ballot.disposition !== "escalate")) return null;
  const objectors = cursors.activeRoster.filter((agent) => ballots.some((ballot) =>
    ballot.agent === agent && ballot.disposition !== "approve"));
  if (objectors.length > 0 && round !== DEFAULT_MAX_REVISION_ROUNDS) return null;
  const batch = publishedBallotBatch(cursors, "R6.ballot", round);
  if (batch === null) return null;
  const inputs = [
    submissionCitation(revision, "revision"),
    ...ballots.map((response) => responseCitation(response, "consensus-ballot", batch))
  ];
  const evidenceHash = computeDerivedInputSetHash("consensus", cursors.activeRoster, inputs, round);
  const inputSetHash = objectors.length === 0 ? evidenceHash : sha256(`revision-limit-active-roster-v1:${evidenceHash}`);
  return {
    kind: "consensus",
    algorithm: objectors.length === 0 ? "unanimous-active-roster-v1" : "revision-limit-active-roster-v1",
    ...(objectors.length === 0 ? {} : { objectors }),
    inputSetHash,
    activeRoster: [...cursors.activeRoster],
    inputs,
    decisionId: deriveDecisionId("consensus", inputSetHash, round),
    supersedes,
    decidedAt: now,
    round,
    consensusPin: revision.productPin
  };
};

type DerivedDecisionRecord = PlanSelectionDerived | ImplementationSelectionDerived | ConsensusDerived;

export const derivedDecisionJournalDetails = (record: DerivedDecisionRecord): Record<string, unknown> => ({
  kind: record.kind,
  decisionId: record.decisionId,
  inputSetHash: record.inputSetHash,
  algorithm: record.algorithm,
  ...(record.kind !== "consensus" && record.tiedAgents !== undefined ? { tiedAgents: [...record.tiedAgents] } : {}),
  activeRoster: [...record.activeRoster],
  inputs: record.inputs.map((input) => ({ ...input })),
  supersedes: record.supersedes,
  ...(record.kind === "plan-selection"
    ? { selectedAgents: [...record.selectedAgents] }
    : record.kind === "implementation-selection"
      ? {
          winner: record.winner,
          implementationPin: record.implementationPin,
          reviser: record.reviser
        }
      : { round: record.round, consensusPin: record.consensusPin, ...(record.objectors === undefined ? {} : { objectors: record.objectors }) })
});

// Only use the published batch matching the current responses. A retry may
// have superseded an earlier publication for the same round.
const planFeedbackInputs = (cursors: CursorsState, round: number): BoundInput[] => {
  const inputs = [
    ...ballotInputs(publishedBallotBatch(cursors, "R3.plan-ballot", null), "plan-ballot"),
    ...acceptedAt(cursors, "R3.review").map((review) => inputFromSubmission(review, "review"))
  ];
  for (let prior = 1; prior < round; prior++) {
    inputs.push(...ballotInputs(publishedBallotBatch(cursors, "R3.plan-verify", prior), "plan-verify-ballot"));
  }
  return inputs;
};

const planChangeIds = (cursors: CursorsState, round: number): string[] => {
  const ids: string[] = [];
  for (let prior = 0; prior < round; prior++) {
    const step = prior === 0 ? "R3.plan-ballot" : "R3.plan-verify";
    const batch = publishedBallotBatch(cursors, step, prior || null);
    if (batch === null) continue;
    const responses = acceptedResponsesAt(cursors, step, true, batch.round);
    const source = prior === 0 ? "ballot" : `verification-${prior}`;
    for (const { agent } of batch.responses) {
      const response = responses.find((vote) => vote.agent === agent);
      response?.requiredChanges?.forEach((_, index) => ids.push(`[${source}:${agent}#${index + 1}]`));
    }
  }
  return ids;
};

const deriveBoundInputsBase = (
  start: StartState,
  cursors: CursorsState,
  stepId: WorkflowStepId,
  round: number | null
): BoundInput[] => {
  if (stepId === "R4.amend-ballot") {
    const pending = cursors.pendingAmendment ?? null;
    return pending === null ? [] : [
      { ...pending.request, kind: "amendment-request" },
      ...pending.plans.map((plan) => ({ ...plan, kind: "selected-plan" })),
      ...amendmentScopeInputs(cursors)
    ];
  }
  if (stepId === "R3.review") return acceptedAt(cursors, "R2.plan").map((value) => inputFromSubmission(value, "plan"));
  if (stepId === "R3.plan-ballot") {
    return [
      ...acceptedAt(cursors, "R2.plan").map((value) => inputFromSubmission(value, "plan")),
      ...acceptedAt(cursors, "R3.review").map((value) => inputFromSubmission(value, "review"))
    ];
  }
  if (stepId === "R3.plan-revise" || stepId === "R3.plan-verify") {
    const current = round ?? 1;
    const verify = stepId === "R3.plan-verify";
    const sourceRound = verify ? current : current - 1;
    const plans = sourceRound === 0 ? acceptedAt(cursors, "R2.plan") :
      acceptedAt(cursors, "R3.plan-revise", true, sourceRound);
    const plan = plans.find((item) => item.agent === cursors.derived.planSelection?.selectedAgents[0]);
    if (plan === undefined) return [];
    return [inputFromSubmission(plan, verify ? "plan-revision" : "selected-plan"), ...planFeedbackInputs(cursors, current)];
  }
  if (stepId === "R4.implement") return selectedPlanInputs(cursors);
  if (stepId === "R5.compare" || stepId === "R5.compare-ballot") {
    const implementations = acceptedAt(cursors, "R4.implement").map((value) => inputFromSubmission(value, "implementation", true));
    // Rating coverage needs the approved requirements; a ballot binds only what it can choose.
    return stepId === "R5.compare"
      ? [...implementations, ...selectedPlanInputs(cursors), ...amendmentScopeInputs(cursors)]
      : implementations;
  }
  if (stepId === "R6.revise") {
    if ((round ?? 1) > 1) {
      const previousRound = (round ?? 1) - 1;
      return [
        ...acceptedAt(cursors, "R6.revise", true, previousRound).map((value) =>
          inputFromSubmission(value, "prior-revision", true)),
        ...ballotInputs(publishedBallotBatch(cursors, "R6.ballot", previousRound))
      ];
    }
    const derived = cursors.derived.implementationSelection;
    const selected = acceptedAt(cursors, "R4.implement").find(
      (value) => value.agent === derived?.winner && value.productPin === derived.implementationPin
    );
    return selected === undefined ? [] : [
      inputFromSubmission(selected, "implementation", true),
      ...ballotInputs(publishedBallotBatch(cursors, "R5.compare-ballot", null)),
      ...acceptedAt(cursors, "R5.compare").map((value) => inputFromSubmission(value, "review"))
    ];
  }
  if (stepId === "R6.ballot") {
    return acceptedAt(cursors, "R6.revise", true, round).map((value) => inputFromSubmission(value, "revision", true));
  }
  if (stepId === "R6.follow-up") {
    const conclusion = cursors.derived.consensus;
    const batch = publishedBallotBatch(cursors, "R6.ballot", round);
    if (conclusion === null || conclusion.round !== round || batch === null) return [];
    const revision = acceptedAt(cursors, "R6.revise", false, round).find((submission) =>
      submission.productPin === conclusion.consensusPin && submission.agent === cursors.derived.implementationSelection?.reviser);
    if (revision === undefined) return [];
    return [inputFromSubmission(revision, "revision", true), ...ballotInputs(batch)];
  }
  const chain = finalReviewEnabled(start) ? finalReviewChain(start, cursors) : null;
  const authority = finalAuthority(cursors);
  if (stepId === "R6.final-review" || stepId === "R6.final-fix") {
    return chain === null || chain.inconsistent !== null ? [] : finalReviewInputs(cursors, chain.rounds, stepId, round ?? 1);
  }
  if (stepId === "R7.finalize") {
    // Accepted fixes move the authorized product; the voters' decision itself is unchanged.
    if (chain !== null && authority !== null) {
      return chain.inconsistent !== null ? [] : [{ agent: authority.author, commitSha: chain.pin,
        path: chain.rounds.filter((entry) => entry.fix !== null).at(-1)?.fix?.path ?? authority.revision.path, kind: "consensus" }];
    }
    const consensus = cursors.derived.consensus;
    if (consensus !== null) {
      const revisionCitation = consensus.inputs.find((input) => input.kind === "revision");
      const revision = acceptedAt(cursors, "R6.revise", false, consensus.round).find(
        (submission) =>
          submission.submissionSha === revisionCitation?.submissionSha &&
          submission.productPin === consensus.consensusPin
      );
      return revision === undefined ? [] : [inputFromSubmission(revision, "consensus", true)];
    }
    const implementation = cursors.derived.implementationSelection;
    const selectedPlanAgent = cursors.derived.planSelection?.selectedAgents[0];
    const fallbackAgent = cursors.activeRoster.length === 1 ? cursors.activeRoster[0] : undefined;
    const winner = implementation?.winner ?? selectedPlanAgent ?? fallbackAgent;
    const accepted = acceptedAt(cursors, "R4.implement").find(
      (submission) =>
        submission.agent === winner &&
        (implementation === null || submission.productPin === implementation.implementationPin)
    );
    return accepted === undefined ? [] : [inputFromSubmission(accepted, "consensus", true)];
  }
  return [];
};

export const deriveBoundInputs = (start: StartState, cursors: CursorsState, stepId: WorkflowStepId, round: number | null): BoundInput[] => {
  const inputs = deriveBoundInputsBase(start, cursors, stepId, round);
  // Final reviews and fixes already carry the proposals that existed when they were ordered.
  return stepId === "R6.final-review" || stepId === "R6.final-fix" ? inputs : withCheckProposals(cursors, inputs);
};

const selectedPlanAgents = (cursors: CursorsState): string[] => {
  const selected =
    cursors.derived.planSelection?.selectedAgents.filter((agent) => cursors.activeRoster.includes(agent)) ?? [];
  return selected.length > 0 ? selected : cursors.activeRoster.length === 1 ? [...cursors.activeRoster] : [];
};

// Existing solo and pre-upgrade issues may never have entered verification.
// A retained revision, however, needs the exact published approvals, including
// those of former voters if the approved author later became the only agent.
const approvedPlanSubmissions = (cursors: CursorsState): AcceptedSubmission[] => {
  // Consensus saved what the verifying voters approved. A later drop breaks the
  // roster match below without withdrawing that approval.
  if ((finalAuthority(cursors)?.plans.length ?? 0) > 0) return savedPlans(cursors) ?? [];
  return selectedPlanAgents(cursors).flatMap((agent) => {
    const revision = acceptedAt(cursors, "R3.plan-revise").filter((item) => item.agent === agent)
      .sort((left, right) => (right.round ?? 0) - (left.round ?? 0))[0];
    if (revision === undefined) return acceptedAt(cursors, "R2.plan").filter((plan) => plan.agent === agent);
    const includeFormerVoters = cursors.activeRoster.length === 1;
    const votes = acceptedResponsesAt(cursors, "R3.plan-verify", !includeFormerVoters, revision.round);
    const batch = publishedBallotBatch(cursors, "R3.plan-verify", revision.round, includeFormerVoters);
    return batch !== null && votes.every((vote) => vote.disposition === "approve") ? [revision] : [];
  });
};

/** The agreed product and its approved scope, read while the voters who agreed are still the roster. */
const consensusAuthority = (cursors: CursorsState, consensus: ConsensusDerived): FinalAuthority => {
  const citation = consensus.inputs.find((input) => input.kind === "revision");
  const revision = cursors.accepted.find((submission) => submission.stepId === "R6.revise" && submission.round === consensus.round &&
    submission.submissionSha === citation?.submissionSha && submission.agent === citation.agent &&
    submission.productPin === consensus.consensusPin);
  if (revision === undefined) throw new Error("The agreed revision does not match its accepted submission.");
  const cite = ({ agent, submissionSha, path }: AcceptedSubmission) => ({ agent, commitSha: submissionSha, path });
  const plans = approvedPlanSubmissions(cursors);
  const verified = plans.find((plan) => plan.stepId === "R3.plan-revise");
  const batch = verified === undefined ? null
    : publishedBallotBatch(cursors, "R3.plan-verify", verified.round, cursors.activeRoster.length === 1);
  return { consensus, author: revision.agent, revision: cite(revision), plans: plans.map(cite),
    verification: batch === null ? null : { batchId: batch.batchId, commitSha: batch.commitSha,
      voters: batch.responses.map(({ agent, responseSha256 }) => ({ agent, responseSha256 })) } };
};

export const selectedPlanInputs = (cursors: CursorsState): BoundInput[] =>
  approvedPlanSubmissions(cursors)
    .map((plan) => inputFromSubmission(plan, "selected-plan"));

const approvedAmendments = (cursors: CursorsState): NonNullable<CursorsState["amendments"]> => {
  const hash = computeInputSetHash(selectedPlanInputs(cursors));
  return (cursors.amendments ?? []).filter((record) => record.outcome === "approved" && record.evidenceSha !== null &&
    computeInputSetHash(record.plans.map((plan) => ({ ...plan, kind: "selected-plan" }))) === hash);
};

const amendmentPaths = (cursors: CursorsState): string[] =>
  [...new Set(approvedAmendments(cursors).flatMap((record) => record.proposal.additionalPaths.map((entry) => entry.path)))].sort();

const amendmentScopeInputs = (cursors: CursorsState): BoundInput[] => approvedAmendments(cursors).flatMap((record) => [
  { ...record.request, kind: "approved-amendment-request" },
  ...record.ballots.map((ballot) => ({ ...ballot, kind: "amendment-approval" }))
]);

const scopeHashFor = (cursors: CursorsState, paths: readonly string[]): string => sha256(JSON.stringify([
  "approved-scope-v1", computeInputSetHash(selectedPlanInputs(cursors)), [...paths].sort(),
  approvedAmendments(cursors).map((record) => [record.sequence, record.request, record.evidenceSha])
]));

/** The final reviewer sees which files were added to the plan, never the ballots that added them. */
const scopeInputsFor = (cursors: CursorsState, stepId: WorkflowStepId): BoundInput[] =>
  isProductWorkStep(stepId) ? amendmentScopeInputs(cursors)
    : stepId === "R6.final-review" ? amendmentScopeInputs(cursors).filter((input) => input.kind === "approved-amendment-request") : [];

const approvedPathsForOrder = (cursors: CursorsState, stepId: WorkflowStepId): string[] => {
  if (!isProductWorkStep(stepId)) return [];
  return [
    ...new Set(
      approvedPlanSubmissions(cursors)
        .flatMap((submission) => submission.approvedPaths ?? []).concat(amendmentPaths(cursors))
    )
  ].sort();
};

/**
 * Re-extract the selected plan file map so extractor upgrades apply mid-issue
 * without wiping frozen plan-acceptance paths.
 */
export const resolveApprovedPaths = async (
  mirror: Pick<EvidenceMirror, "readBlob">,
  cursors: CursorsState,
  stepId: WorkflowStepId
): Promise<string[]> => {
  const frozen = approvedPathsForOrder(cursors, stepId);
  if (!isProductWorkStep(stepId)) return frozen;
  const plans = approvedPlanSubmissions(cursors);
  if (plans.length === 0) return frozen;
  const paths = new Set<string>();
  for (const plan of plans) {
    const blob = await mirror.readBlob(plan.submissionSha, plan.path);
    if (blob === null) continue;
    for (const path of extractApprovedPaths(blob)) paths.add(path);
  }
  return paths.size > 0 ? [...new Set([...paths, ...amendmentPaths(cursors)])].sort() : frozen;
};

/** Kinds whose bound `commitSha` is a product pin with a diff worth resolving. */
const PINNED_INPUT_KINDS = new Set(["implementation", "revision", "prior-revision", REVIEW_TARGET_KIND]);

/** Cap on rendered paths per pin; a large diff must not unbound the action. */
export const CHANGE_SCOPE_PATH_LIMIT = 200;

/**
 * Resolve the changed paths of each pinned bound input once, memoised per pin,
 * so four agents comparing the same four pins cost four diffs rather than
 * sixteen. A pin whose diff cannot be read is omitted rather than fatal: the
 * scope is advisory and must never block action preparation.
 */
export const resolveChangeScope = async (
  mirror: Pick<EvidenceMirror, "changedPaths">,
  start: StartState,
  inputs: readonly BoundInput[]
): Promise<ChangeScopeEntry[]> => {
  const pinned = inputs.filter((input) => PINNED_INPUT_KINDS.has(input.kind));
  if (pinned.length === 0) return [];
  // `null` records a pin whose diff could not be read. Caching the failure as
  // well as the success is what makes "one diff per distinct pin" hold on the
  // unreadable path too: without it, four inputs sharing one broken pin cost
  // four failing git invocations per tick instead of one.
  const byPin = new Map<string, readonly string[] | null>();
  const scope: ChangeScopeEntry[] = [];
  for (const input of pinned) {
    let cached = byPin.get(input.commitSha);
    if (cached === undefined) {
      try {
        cached = [...(await mirror.changedPaths(start.baselineSha, input.commitSha))].sort();
      } catch {
        cached = null;
      }
      byPin.set(input.commitSha, cached);
    }
    if (cached === null) continue;
    // The final reviewer's checkout omits this issue's own coordination files.
    const paths = input.kind !== REVIEW_TARGET_KIND ? cached
      : cached.filter((path) => !issueCoordinationPaths(start.issue).some((root) => path.startsWith(`${root}/`)));
    scope.push({
      agent: input.agent,
      commitSha: input.commitSha,
      paths: paths.slice(0, CHANGE_SCOPE_PATH_LIMIT),
      truncated: paths.length > CHANGE_SCOPE_PATH_LIMIT
    });
  }
  return scope;
};

/** Another live runner holds this input's verification: keep the submission and
 * re-evaluate it on a later tick instead of running the same key unlocked. */
const waitingObservation = (observation: EvidenceObservation, command: string): EvidenceObservation => ({
  ...observation,
  status: "retry",
  outstanding: [`waiting for another coordinator's verification of ${command} for this input; re-evaluating on a later tick`]
});

/** The same rule gates the baseline lookup and explains why it was skipped. */
const skippedBaselineReason = (checked: FailedCheck, selectedCommandCount: number): string | undefined => {
  if (checked.modified) return "The command or its probes modified tracked inputs.";
  if (checked.results.length > selectedCommandCount) {
    return `Check ${checked.failed.name} was added by this issue and does not apply to the frozen baseline.`;
  }
};

const sameBaselineFailure = (
  checked: FailedCheck,
  baseline: RunVerificationResult | undefined
): boolean =>
  baseline?.status === "failed" && !baseline.modified &&
  baseline.results.length === checked.results.length &&
  Boolean(checked.signature) && baseline.signature === checked.signature;

const reviewVerificationEvidencePath = (
  paths: IssueRuntimePaths,
  round: number,
  productPin: string,
  policyDigest: string
): string => {
  if (!Number.isInteger(round) || round < 1) throw new Error(`Invalid review verification round ${round}.`);
  if (!/^[0-9a-f]{40}$/.test(productPin)) throw new Error(`Invalid review verification pin ${productPin}.`);
  if (!/^[0-9a-f]{64}$/.test(policyDigest)) throw new Error(`Invalid review verification policy digest ${policyDigest}.`);
  return containedPath(
    paths.issueInputsRoot,
    "review-verification",
    `round-${round}-${productPin}-${policyDigest.slice(0, 12)}.json`
  );
};

const exportReviewVerification = (
  paths: IssueRuntimePaths,
  start: Pick<StartState, "issue" | "issueSessionId">,
  record: ReviewVerificationRecord
): void => {
  atomicWriteJson(paths.coordRoot, record.evidencePath, {
    issue: start.issue,
    issueSessionId: start.issueSessionId,
    round: record.round,
    productPin: record.productPin,
    policyDigest: record.policyDigest,
    status: record.status,
    command: record.command,
    exitCode: record.exitCode,
    receiptId: record.receiptId,
    logPath: record.logPath,
    failure: record.failure,
    excerpt: record.excerpt,
    baselineSha: record.baselineSha,
    baselineExcerpt: record.baselineExcerpt ?? null,
    baselineLog: record.baselineLog ?? null,
    commands: record.results.map((result) => ({
      name: result.name,
      argv: [...result.argv],
      command: result.argv.join(" "),
      exitCode: result.exitCode,
      status: result.exitCode === 0 ? "passed" : "failed",
      reused: result.reused === true,
      joined: result.joined === true,
      receiptId: result.receiptId ?? null,
      logPath: result.logPath ?? null
    })),
    updatedAt: record.updatedAt
  });
};

const upsertReviewVerification = (
  cursors: CursorsState,
  target: ReviewVerificationTarget | null,
  record: ReviewVerificationRecord
): CursorsState["reviewVerification"] => {
  const existing = cursors.reviewVerification?.records ?? [];
  const filtered = existing.filter((entry) => {
    const sameKey = entry.issueSessionId === record.issueSessionId &&
      entry.baselineSha === record.baselineSha &&
      entry.productPin === record.productPin &&
      entry.policyDigest === record.policyDigest;
    if (!sameKey) return true;
    const sameBinding = entry.submissionSha === record.submissionSha &&
      entry.round === record.round &&
      entry.actionId === record.actionId;
    if (sameBinding) return false;
    // Replacing a prior non-terminal or matching pin record on pass clears stale errors.
    if (record.status === "passed" && (entry.status === "pending" || entry.status === "baseline-failed")) return false;
    return true;
  });
  return {
    current: target ?? cursors.reviewVerification?.current ?? null,
    records: [...filtered, record]
  };
};

const sameReviewTarget = (
  left: ReviewVerificationTarget | null | undefined,
  right: ReviewVerificationTarget
): boolean =>
  left !== null && left !== undefined &&
  left.kind === right.kind &&
  left.round === right.round &&
  left.productPin === right.productPin &&
  left.policyDigest === right.policyDigest &&
  left.submissionSha === right.submissionSha &&
  left.actionId === right.actionId;

const toReviewVerificationView = (
  role: ReviewVerificationView["role"],
  record: ReviewVerificationRecord
): ReviewVerificationView => ({
  role,
  productPin: record.productPin,
  policyDigest: record.policyDigest,
  status: record.status,
  evidencePath: record.evidencePath,
  command: record.command,
  exitCode: record.exitCode,
  receiptId: record.receiptId,
  logPath: record.logPath,
  failure: record.failure,
  excerpt: record.excerpt,
  results: record.results.map((result) => ({ ...result, argv: [...result.argv] }))
});

const reviewVerificationViewFor = (
  start: StartState,
  cursors: CursorsState,
  stepId: WorkflowStepId,
  round: number | null,
  inputs: readonly BoundInput[]
): ReviewVerificationView | undefined => {
  if (!reviewVerificationEnabled(start)) return undefined;
  const current = cursors.reviewVerification?.current;
  if (stepId === "R6.ballot") {
    const pin = inputs.find((input) => input.kind === "revision")?.commitSha;
    if (pin === undefined) return undefined;
    const record = current?.kind === "revision" && current.productPin === pin && current.round === (round ?? 1)
      ? currentReviewVerification(start, cursors)
      : matchingReviewVerification(start, cursors, { productPin: pin, round: round ?? 1 }) ??
        matchingReviewVerification(start, cursors, { productPin: pin });
    return record === undefined ? undefined : toReviewVerificationView("reviewer", record);
  }
  if (stepId === "R6.final-review") {
    const pin = inputs.find((input) => input.kind === REVIEW_TARGET_KIND)?.commitSha;
    if (pin === undefined) return undefined;
    const record = current?.productPin === pin
      ? currentReviewVerification(start, cursors)
      : matchingReviewVerification(start, cursors, { productPin: pin, status: "passed" }) ??
        matchingReviewVerification(start, cursors, { productPin: pin });
    return record === undefined ? undefined : toReviewVerificationView("final-reviewer", record);
  }
  if ((stepId === "R6.revise" && (round ?? 1) > 1) || stepId === "R6.final-fix") {
    const pin = inputs.find((input) => input.kind === "prior-revision")?.commitSha;
    if (pin === undefined) return undefined;
    const record = matchingReviewVerification(start, cursors, { productPin: pin, status: "failed" });
    return record === undefined ? undefined : toReviewVerificationView("reviser", record);
  }
  return undefined;
};

/** Only a retry carrying finalRetry pauses the issue. A waiting check retries on the next tick. */
export const decideFinalizationChecks = (input: {
  start: Pick<StartState, "issueSessionId" | "baselineSha">;
  order: Pick<InternalOrder, "agent" | "actionId">;
  observation: EvidenceObservation & { productPin: string };
  consensusSha: string;
  policyDigest: string;
  selectedCommandCount: number;
  checked: RunVerificationResult;
  baseline?: RunVerificationResult;
  previous?: CursorsState["finalFailure"];
}): FinalCheckObservation => {
  const { observation, checked, policyDigest, previous } = input;
  if (checked.status === "waiting") return waitingObservation(observation, checked.waitingFor);
  if (checked.status === "passed") return { ...observation, checkResults: checked.results, policyDigest };

  const skipped = skippedBaselineReason(checked, input.selectedCommandCount);
  const baseline = skipped ? undefined : input.baseline;
  if (baseline?.status === "waiting") return waitingObservation(observation, baseline.waitingFor);

  const { agent, actionId } = input.order;
  const { issueSessionId, baselineSha } = input.start;
  const finalSha = observation.productPin;
  const summary = `finalization check (tier: checks) ${checked.failure}: ${checked.excerpt} (log: ${checked.failed.logPath})` +
    (checked.note ? `; ${checked.note}` : "");
  const common = {
    issueSessionId, actionId, agent, submissionSha: observation.submissionSha, consensusSha: input.consensusSha,
    finalSha, baselineSha, policyDigest, command: checked.failed.name,
    candidateExcerpt: checked.excerpt, candidateLog: checked.failed.logPath!
  };
  if (baseline?.status === "failed" && sameBaselineFailure(checked, baseline)) {
    const finalRetry = { ...common, baselineExcerpt: baseline.excerpt, baselineLog: baseline.failed.logPath! };
    return { ...observation, status: "retry", outstanding: [summary], finalRetry };
  }

  const baselineResult = skipped ?? (baseline === undefined ? `Frozen baseline ${baselineSha} is unavailable for comparison.`
    : baseline.status === "passed" ? `Frozen baseline ${baselineSha} passed.`
    : `Frozen baseline ${baselineSha} did not establish the same failure: ${baseline.failure}.`);
  const baselineExcerpt = baseline?.status === "failed" ? baseline.excerpt : undefined;
  const baselineLog = baseline?.results.at(-1)?.logPath;
  // A new signal for the same approved commit still counts as a repeat.
  if (previous && previous.agent === agent && previous.actionId === actionId &&
      previous.finalSha === finalSha && previous.policyDigest === policyDigest) {
    const finalRetry = { ...common, baselineLog, baselineExcerpt, repeated: { previousLog: previous.log, baselineResult } };
    return { ...observation, status: "retry", outstanding: [summary], finalRetry };
  }
  const detail = baselineResult + (baselineExcerpt ? ` ${baselineExcerpt}` : "") + (baselineLog ? ` (log: ${baselineLog})` : "");
  const outstanding = [summary, detail];
  if (baseline?.status === "failed") outstanding.push(...unmatchedFailures(checked, baseline));
  const failure = { agent, actionId, finalSha, policyDigest, log: common.candidateLog };
  return { ...observation, status: "rejected", outstanding, correction: { failure, baselineFailed: baseline?.status === "failed" } };
};

export const buildOrder = (
  paths: IssueRuntimePaths,
  start: StartState,
  cursors: CursorsState,
  agent: string,
  stepId: WorkflowStepId,
  round: number | null,
  actionId = createActionId(),
  outstanding: readonly string[] = [],
  approvedPathOverride?: readonly string[],
  changeScope: readonly ChangeScopeEntry[] = [],
  materialized?: MaterializedInputs
): InternalOrder => {
  const definition = STEP_DEFINITIONS[stepId];
  // Join requests the initial probe; durable protocol guidance covers restarts
  // and configuration changes without repeating it or changing action digests.
  const runtime = agentRuntimePaths(paths, agent);
  const branch = start.branchTemplate.replaceAll("{issue}", String(start.issue)).replaceAll("{agent}", agent);
  const correction = outstanding.length === 0 ? "" : `\n\nCorrect these outstanding items:\n${outstanding.map((item) => `- ${item}`).join("\n")}`;
  const inputs = deriveBoundInputs(start, cursors, stepId, round);
  const candidateResults = candidateResultsFor(cursors, inputs);
  const reviewVerification = reviewVerificationViewFor(start, cursors, stepId, round, inputs);
  const planChoices = acceptedAt(cursors, "R2.plan").map((submission) => submission.agent);
  const implementationChoices = acceptedAt(cursors, "R4.implement").map((submission) => submission.agent);
  const approvedPaths =
    approvedPathOverride === undefined ? approvedPathsForOrder(cursors, stepId) : [...approvedPathOverride];
  const isWork = isProductWorkStep(stepId);
  const reviewFindings = stepId !== "R6.final-fix" ? undefined
    : finalReviewChain(start, cursors)?.rounds.find((entry) => entry.round === round)?.review.finalReview.findings;
  const scopeHash = isWork ? scopeHashFor(cursors, approvedPaths) : undefined;
  const scopeInputs = scopeInputsFor(cursors, stepId);
  const lastAmendment = cursors.amendments?.at(-1);
  const amendmentNotice = isWork && lastAmendment !== undefined && lastAmendment.outcome !== "approved"
    ? `\n\nThe last amendment was ${lastAmendment.outcome}; it grants no additional paths. Reasons: ${JSON.stringify(lastAmendment.rationale)}` : "";
  const eligibleChoices =
    stepId === "R3.plan-ballot"
      ? planChoices
      : stepId === "R5.compare-ballot"
        ? implementationChoices
        : [];
  const requiredChangeIds = stepId === "R3.plan-revise" || stepId === "R3.plan-verify"
    ? planChangeIds(cursors, round ?? 1) : undefined;
  const scaffold = renderArtifactScaffold({
    requiredChangeIds,
    ...(reviewFindings === undefined ? {} : { reviewFindings }),
    stepId,
    issue: start.issue,
    issueSessionId: start.issueSessionId,
    agent,
    baselineSha: start.baselineSha,
    automationDigest: start.automationDigest,
    inputs,
    eligibleChoices,
    round,
    approvedPaths,
    actionId,
    scopeHash,
    revisionLimit: cursors.derived.consensus?.algorithm === "revision-limit-active-roster-v1",
    ...(stepId === "R6.follow-up" && githubRepositoryFromOrigin(start.origin) !== null ? { followUp: {
      repository: githubRepositoryFromOrigin(start.origin)!,
      parentUrl: `https://github.com/${githubRepositoryFromOrigin(start.origin)!}/issues/${start.issue}`,
      key: followUpKey(start.issueSessionId, agent, inputs.find((input) => input.kind === "revision")?.commitSha ?? "")
    } } : {})
  });
  const binding =
    scaffold === ""
      ? ""
      : definition.submissionMode === "response"
        ? `\n\nBound inputs below are authoritative. Your response JSON must contain only the scaffold fields.`
        : `\n\nUse protocolVersion 1. Bound values below are authoritative; do not invent alternate digests or citations.`;
  return {
    actionId,
    issue: start.issue,
    agent,
    stepId,
    evidenceId: definition.evidenceId,
    submissionMode: definition.submissionMode,
    requiredPath: definition.submissionMode === "git" ? definition.requiredPath(start.issue, agent, round) : "",
    responsePath: definition.submissionMode === "response" ? agentResponsePath(paths, agent, actionId) : null,
    ...(definition.submissionMode === "response"
      ? { publishPath: definition.requiredPath(start.issue, agent, round) }
      : {}),
    completePath: runtime.complete,
    protocolPath: runtime.protocol,
    commitPrefix: `${agentLabel(agent)}: `,
    branch,
    round,
    issueSessionId: start.issueSessionId,
    baselineSha: start.baselineSha,
    automationDigest: start.automationDigest,
    task: `${definition.task}${binding}${scaffold}${correction}${amendmentNotice}`,
    inputs,
    approvedPaths,
    requiredChangeIds,
    requiredChecks: start.checks,
    scopeHash,
    scopeRequired: isWork && approvedAmendments(cursors).length > 0,
    exactApprovedPaths: isWork ? amendmentPaths(cursors) : [],
    scopeInputs,
    contextPaths: [...start.contextPaths],
    ownerGuidance: ownerGuidanceFor(cursors, stepId, round),
    changeScope,
    ...(reviewFindings === undefined ? {} : { reviewFindings }),
    ...(materialized === undefined ? {} : { materialized }),
    ...(start.verification?.mode === "coordinator" ? { verificationMode: "coordinator" as const } : {}),
    ...(candidateResults.length === 0 ? {} : { candidateResults }),
    ...(reviewVerification === undefined ? {} : { reviewVerification }),
    activeRoster: [...cursors.activeRoster],
    eligibleChoices
  };
};

/** Coordinator results already recorded for each bound product pin, so every
 * reader of this action receives the same execution's results. */
const candidateResultsFor = (cursors: CursorsState, inputs: readonly BoundInput[]): CandidateResults[] =>
  cursors.accepted.flatMap((submission) =>
    isProductWorkStep(submission.stepId) && submission.checkResults !== undefined &&
    submission.productPin !== undefined && inputs.some((input) => input.commitSha === submission.productPin)
      ? [{ agent: submission.agent, commitSha: submission.productPin, results: submission.checkResults }]
      : []);

/**
 * The operator-facing sentence for each refusal code. Every code in
 * `GateReason` and `PromptBlockedReason` has an entry, so a journal line
 * always says what was actually observed.
 */
const DEFERRAL_RATIONALE: Readonly<Record<string, string>> = {
  "pane-dead": "the agent terminal is gone; restore it before retrying",
  "pane-unknown": "coord could not read the state of the agent terminal, so it cannot tell whether its CLI is still running",
  "owner-typing": "the pane is scrolled back; scroll to the bottom to let coord send",
  "input-off": "the pane has input disabled",
  "foreground-mismatch": "the foreground process is not this agent's harness",
  "trust-dialog": "the application is waiting for you to answer its folder-trust prompt; inspect its terminal",
  "claude-no-prompt": "no idle indication is visible in the pane",
  "claude-usage-wait": "Claude is waiting for a usage limit; coordinator input is blocked",
  "grok-turn-chrome": "the agent is still working; no intervention needed",
  "grok-no-prompt": "no idle Grok prompt box is visible; it may be waiting for you to sign in or answer a trust or permission prompt, so inspect its terminal",
  "grok-composer-not-ready": "the Grok prompt box holds text that is not this action's message; clear or send it to resume delivery",
  "antigravity-turn-chrome": "the agent is still working; no intervention needed",
  "antigravity-verify-overlay": "the account-verify overlay is up and discards keystrokes",
  "antigravity-no-prompt": "no idle indication is visible in the pane",
  "claude-composer-not-ready": "the Claude prompt box holds text that is not this action's message; inspect its terminal and clear that text to resume delivery",
  "antigravity-composer-not-ready": "the Antigravity prompt box holds text that is not this action's current message; inspect its terminal and clear that text to resume delivery",
  "codex-turn-chrome": "the agent is still working; no intervention needed",
  "codex-composer-not-ready": "coord could not confirm an empty Codex prompt box",
  "muse-turn-chrome": "the agent is still working; no intervention needed",
  "muse-no-prompt": "no idle Muse prompt is visible in the pane",
  "muse-composer-not-ready": "the Muse prompt box holds text that is not this action's message",
  "pane-capture-unavailable": "coord cannot read the terminal to check whether input is safe; inspect the agent terminal"
};

/** The CLI version already on record: this session's own probe, else the one seen at launch. */
const observedVersion = (start: StartState, agent: string, entry: AgentLifecycleEntry): string => {
  const known = (value: string | null | undefined): string | null => {
    const printable = (value ?? "").replace(/[^\x20-\x7e]+/g, " ").trim().slice(0, 80);
    return printable === "" || printable.toLowerCase() === "unknown" ? null : printable;
  };
  const probe = entry.containment?.probe;
  const probed = probe?.sessionId === entry.sessionId ? known(probe?.vendorVersion) : null;
  const launched = known(start.agentVersions?.[agent]);
  return `${agent} ${probed ?? (launched === null ? "version unknown" : `${launched} at issue start`)}`;
};

const deferralRationale = (code: string, detail?: string): string => {
  const rationale = DEFERRAL_RATIONALE[code] ?? "the terminal refused delivery";
  if (code !== "codex-composer-not-ready") return rationale;
  return rationale + (detail ? ` (${detail})` : "") +
    ". Inspect the Codex window and clear any text in the prompt box to resume coord message delivery, or press n and select codex to send an owner reminder.";
};

// Delivery protection is independent of the wait before checking for lost delivery.
const NUDGE_REPEAT_DELAYS_MS = [60_000, 120_000, 240_000];
const OBSERVATION_INTERVAL_MS = 60_000;
const SCROLLBACK_REMINDER_MS = 180_000;
const UNKNOWN_DEFERRAL_LIMIT = 8;
/** A provider deadline authorizes one recheck this long after it, never a resume. */
const DEADLINE_RECHECK_MS = 30_000;
const RESOURCE_RETRY_DELAYS_MS = [300_000, 600_000];
const RESOURCE_MAX_STARTS = 6;

type Hold = CursorsState["holds"][number];
/** How long coord may be unable to identify a reviewer's terminal or session before the owner is asked to look. */
const REVIEW_SESSION_WAIT_MS = 300_000;

const patchAssignment = (cursors: CursorsState, patch: Partial<FinalReviewAssignment>): CursorsState =>
  cursors.finalReview?.assignment == null ? cursors
    : { ...cursors, finalReview: { ...cursors.finalReview, assignment: { ...cursors.finalReview.assignment, ...patch } } };
/** An exit loses the session; after the owner's release one new session may continue the review. */
const lostReviewSession = (review: FinalReviewAssignment): Partial<FinalReviewAssignment> =>
  ({ sessionId: null, lostSessionId: review.sessionId ?? review.lostSessionId,
    ...(review.agent === "antigravity" && review.restart ? { restart: { ...review.restart, exited: true as const } } : {}) });
/** The window coord last launched the reviewer in is gone, or another one now has its name. */
const reviewPaneReplaced = (pane: PaneIdentity, restart: FinalReviewAssignment["restart"]): boolean =>
  restart !== null && (pane.paneId !== restart.paneId || pane.windowId !== restart.windowId || pane.token !== restart.token);
const agyRestart = (review: FinalReviewAssignment | null) =>
  review?.agent === "antigravity" ? review.restart ?? undefined : undefined;

/** The first key spends the launch, independently of the automatic send budget. */
const reserveReviewPrompt = (current: CursorsState, agent: string, digest: string, at: string): CursorsState => {
  const assignment = current.finalReview?.assignment;
  const restart = agyRestart(assignment ?? null);
  return assignment?.agent === agent && restart && !restart.firstSend
    ? patchAssignment(current, { restart: { ...restart, firstSend: { digest, at } } }) : current;
};
type HoldEnrichment = { evidence: ResourceEvidence; resetsAt: string | null; retryOwner?: Hold["retryOwner"] };

const pollSleep = (milliseconds: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return; }
  const finish = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", finish);
    resolve();
  };
  const timer = setTimeout(finish, milliseconds);
  signal?.addEventListener("abort", finish, { once: true });
});

export function pendingReviewComment(state: CursorsState) {
  const { url, finalSha } = state.publication;
  return state.completed && !state.paused && state.finalReview?.comment?.id === null && url !== null && finalSha !== null
    ? { url, finalSha } : null;
}

export class CoordinatorRunLoop {
  private readonly mirror: BareMirror;
  private readonly terminal: TerminalAdapter | null;
  private readonly processRunner: ProcessRunner;
  /** gh/git calls on GitHub's behalf; product checks keep the unbound processRunner. */
  private readonly githubRunner: ProcessRunner;
  private readonly pullRequestOpener: PullRequestOpener;
  private readonly pullRequestMerger: PullRequestMerger;
  private readonly now: () => string;
  private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  private readonly actionId: () => string;
  private readonly log: (message: string) => void;
  private readonly verbose: (message: string) => void;
  private readonly transcriptRoots: Partial<Record<TranscriptVendor, string | null>>;
  private readonly codexQuota: CodexQuotaReader;
  /** Last RN/round announced on `log`, so resume and first prepare do not repeat. */
  private loggedPhaseKey: string | null = null;
  private loggedPhaseSequence: number | null = null;
  /** Local probes are advisory; restarting may probe again without changing workflow state. */
  private readonly paneObservations = new Map<string, { identity: string; nextAt: number; available: boolean }>();
  private readonly ingestVerificationMeasurements = createVerificationIngestor();
  private readonly ownerReminders: { agent: string; requestId: string; guidance?: string }[] = [];
  private readonly ownerAttemptsThisTick = new Set<string>();
  private readonly receiptMessages = new Map<string, string>();
  private startupReported = false;

  /** The owner selects an agent; its current assignment is resolved at dispatch. `guidance` is typed instead of a reminder. */
  reminders(): readonly { label: string; request(guidance?: string): string }[] {
    return readStartState(this.paths).agents.map(({ id: agent }) => ({ label: agent, request: (guidance) => {
      this.ownerReminders.push({ agent, requestId: randomUUID(), guidance });
      return `${guidance === undefined ? "Reminder" : "Guidance"} requested for ${agent}; queued for direct terminal delivery on the next poll.`;
    } }));
  }

  /** Owner `n` resends a verifiably outstanding action. Null means none is, and the agent gets the neutral wake-up. */
  private ownerReminderMessage(cursors: CursorsState, agent: string): {
    text: string; actionId: string; actionDigest: string
  } | null {
    const cursor = cursors.agents[agent];
    const runtime = agentRuntimePaths(this.paths, agent);
    if (!cursors.activeRoster.includes(agent) || cursor?.actionId == null || cursor.status !== "ordered" ||
        readCompletion(runtime.complete).status !== "missing" || !existsSync(runtime.action)) return null;
    try {
      const action = readAction(runtime.action);
      if (action.actionId !== cursor.actionId || action.agent !== agent) return null;
      const actionDigest = sha256OfFile(runtime.action);
      return { actionId: action.actionId, actionDigest,
        text: renderNudgeText(runtime.action, action.actionId, actionDigest, true) };
    } catch { return null; }
  }

  /** Why text other than the review itself may not reach a final reviewer: it would use up the new session. */
  private reviewTextProblem(cursors: CursorsState, agent: string): string | null {
    const review = cursors.finalReview?.assignment;
    if (review?.agent !== agent) return null;
    const action = readAgentLifecycle(this.paths).agents[agent]?.action;
    // The lifecycle can still show the copy an exited Antigravity got, so ask whether this launch has one.
    const unsent = agent === "antigravity" ? !agyRestart(review)?.firstSend
      : action?.actionId !== review.actionId || action.delivery === "ordered";
    return unsent ? "its final review has not been sent yet, and other text would use up the new session"
      : this.reviewSendProblem(cursors, agent, review.actionId);
  }

  /** Owner delivery neither needs paused workflow authority nor spends automatic send credit. */
  private async sendOwnerReminder(start: StartState, request: { agent: string; requestId: string; guidance?: string }): Promise<void> {
    const { agent, requestId, guidance } = request;
    let owed: ReturnType<CoordinatorRunLoop["ownerReminderMessage"]> = null;
    let messageKind: "unavailable" | "action" | "wake-up" | "guidance" = "unavailable";
    let outcome: OwnerReminderOutcome;
    let began = false;
    let sentAt = this.now();
    const config = start.agents.find((candidate) => candidate.id === agent);
    try {
      if (config === undefined) throw new StateConflictError("The selected agent is no longer configured.");
      const cursors = readCursorsState(this.paths);
      owed = guidance === undefined ? this.ownerReminderMessage(cursors, agent) : null;
      messageKind = guidance !== undefined ? "guidance" : owed === null ? "wake-up" : "action";
      const action = owed;
      const reviewIn = (state: CursorsState): FinalReviewAssignment | null => {
        const assigned = state.finalReview?.assignment;
        return action !== null ? this.reviewAssignment(state, agent, action.actionId) : assigned?.agent === agent ? assigned : null;
      };
      const review = reviewIn(cursors);
      const launch = agyRestart(review);
      const assertOwnerAuthority = (): void => {
        const latestStart = readStartState(this.paths);
        const current = readCursorsState(this.paths);
        if (latestStart.issueSessionId !== start.issueSessionId ||
            JSON.stringify(latestStart.agents.find((candidate) => candidate.id === agent)) !== JSON.stringify(config)) {
          throw new StateConflictError("The reminder's issue session or terminal target changed.");
        }
        if (current.abandoned || current.completed) throw new StateConflictError("The coordinator issue has finished.");
        const blocked = began ? null : action !== null ? this.reviewSendProblem(current, agent, action.actionId) : this.reviewTextProblem(current, agent);
        if (blocked !== null) throw new StateConflictError(action !== null ? `The final review cannot be sent yet: ${blocked}.`
          : `The final reviewer cannot be sent other text: ${blocked}.`);
        // A wake-up or guidance does not depend on the assignment, only on the reviewer's launch.
        if (agyRestart(reviewIn(current))?.token !== launch?.token ||
            (action !== null && JSON.stringify(this.ownerReminderMessage(current, agent)) !== JSON.stringify(action))) {
          throw new StateConflictError("The reminder's assignment or submission changed during delivery.");
        }
      };
      // Say that the review is unsent before looking for a terminal that may be restarting.
      if (action === null) assertOwnerAuthority();
      const unsafe = review === null ? null : await this.reviewTerminalProblem(start, review);
      if (unsafe !== null) throw new StateConflictError(`The final review cannot be sent yet: ${unsafe}.`);
      assertOwnerAuthority();
      const first = action !== null && launch !== undefined && !launch.firstSend ? action : null;
      const begin = () => {
        sentAt = this.now();
        if (first !== null) {
          const current = readCursorsState(this.paths);
          assertOwnerAuthority();
          this.mutate(current, (state) => reserveReviewPrompt(state, agent, first.actionDigest, sentAt));
        }
        began = true;
      };
      if (this.terminal === null) outcome = { status: "failed", reason: "terminal-unavailable", stage: "gate" };
      else {
        if (first !== null) orderAgentAction(this.paths, agent, first.actionId, first.actionDigest, sentAt);
        outcome = await this.terminal.remind(start.issue, config, guidance ?? action?.text ?? WAKE_UP_TEXT, assertOwnerAuthority, begin, launch);
      }
      if (outcome.status === "sent" && action !== null) {
        try {
          assertOwnerAuthority();
          markActionInjected(this.paths, agent, action.actionId, action.actionDigest, sentAt, { reviewLaunch: launch?.token });
        } catch (error) {
          // The terminal already received the full send. A concurrent completion
          // can invalidate bookkeeping, but cannot undo successful transport.
          outcome = { ...outcome, detail: `Lifecycle bookkeeping skipped after terminal delivery: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
    } catch (error) {
      outcome = { status: began ? "uncertain" : "failed",
        reason: config === undefined ? "agent-not-configured" : error instanceof StateConflictError ? "assignment-changed" : "coordinator-error",
        stage: began ? "mid-send" : "gate", detail: error instanceof Error ? error.message : String(error) };
    }
    appendJournal(this.paths, { type: outcome.status === "sent" ? "nudged" : "nudge-deferred", agent,
      ...(owed === null ? {} : { actionId: owed.actionId }),
      details: { owner: true, requestId, eventId: `owner-reminder:${requestId}`, messageKind,
        ...(owed === null ? {} : { actionDigest: owed.actionDigest }),
        readiness: "owner", outcome: outcome.status, code: outcome.reason, stage: outcome.stage,
        ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) } }, this.now());
    const sent = messageKind === "guidance" ? `Guidance sent to ${agent}`
      : messageKind === "wake-up" ? `${agent} has no outstanding action; check-in sent` : `Current action resent to ${agent}`;
    this.log(outcome.status === "sent" ? `[OK] ${sent}; terminal delivery only.${outcome.detail === undefined ? "" : ` ${outcome.detail}`}`
      : `[WARN] ${agent}: ${messageKind === "guidance" ? "guidance" : "reminder"} ${outcome.status === "uncertain" ? "delivery uncertain" : "not sent"}; ${outcome.reason}${outcome.detail === undefined ? "" : `: ${outcome.detail}`}.`);
  }

  /** Installation is not runtime trust; this diagnostic never grants delivery authority. */
  async reportStartup(): Promise<void> {
    if (this.startupReported) return;
    const start = readStartState(this.paths);
    const active = readCursorsState(this.paths).activeRoster;
    const lifecycle = readAgentLifecycle(this.paths);
    for (const agent of start.agents.filter((entry) => active.includes(entry.id))) {
      for (const message of inspectStartupAgent(start, agent)) this.log(`[WARN] ${agent.id}: ${message}`);
      const entry = lifecycle.agents[agent.id];
      const coverage = containmentCoverage(entry, containmentPolicy(agent.root, agent.id)?.binding ?? null);
      this.log(`${coverage.hook === "active" && entry?.hookReceipt ? "[OK]" : "[WARN]"} ${agent.id}: ` +
        (coverage.hook === "active" && entry?.hookReceipt ? "current-session hook activity and actual-tool guard refusal observed." :
          `runtime hook trust/activity not yet verified for issue ${start.issue}; inspect the terminal's trust prompt and hook setup, then restart the agent if repaired.`));
    }
    if (this.terminal?.issueEnvironmentDiagnostic) this.log(await this.terminal.issueEnvironmentDiagnostic(start.issue));
    if (this.terminal?.agentPlacementDiagnostics) {
      for (const line of await this.terminal.agentPlacementDiagnostics(start.issue, start.agents.filter((entry) => active.includes(entry.id)))) this.log(line);
    }
    this.startupReported = true;
  }

  /**
   * Each agent's current hook-idle wait: when its screen refusals began, and the last warning.
   * Console cadence only; a restarted coordinator may repeat a warning once.
   */
  private readonly hookIdleWaits = new Map<string, {
    wait: string; refusedAt: number | null; code: string; codeAt: number; warnedAt: number | null; warnedCode: string | null;
  }>();

  /**
   * Commit pairs already read in this tick. Both ends are full commit IDs, so a
   * successful reading cannot go stale; a failed one can be cured by the next
   * fetch, so it is never kept.
   */
  private readonly rangesThisTick = new Map<string, CommitRangeInspection>();

  private readonly readRange: CommitRangeInspector;
  private readonly verification: RunLoopDependencies["verification"];

  private readonly inspectRange: CommitRangeInspector = (root, base, tip) => {
    const pair = `${root}\0${base}\0${tip}`;
    const known = this.rangesThisTick.get(pair);
    if (known !== undefined) return known;
    const inspected = this.readRange(root, base, tip);
    if (inspected.ok) this.rangesThisTick.set(pair, inspected);
    return inspected;
  };

  private rangeChanges(base: string, tip: string): ChangeInput {
    return inspectRangeChanges(this.mirror.path, base, tip, this.inspectRange);
  }

  private readonly skipOwnerViews: boolean;
  private readonly launchEnv: NodeJS.ProcessEnv;
  constructor(readonly paths: IssueRuntimePaths, dependencies: RunLoopDependencies = {}) {
    this.skipOwnerViews = !!dependencies.skipOwnerViews;
    this.readRange = dependencies.inspectRange ?? inspectCommitRange;
    this.verification = dependencies.verification;
    this.launchEnv = dependencies.launchEnv ?? process.env;
    const start = readStartState(paths);
    this.mirror = dependencies.mirror ?? new BareMirror(paths.mirror, start.origin, undefined,
      start.githubAccount === undefined ? null : { account: start.githubAccount, cliEntry: coordCliEntry(), profile: start.githubProfile });
    const { terminal = dependencies.tmux } = dependencies;
    this.terminal = terminal === undefined ? defaultTerminalBackend.create(issueTerminalWorkspace(paths)) : terminal;
    this.processRunner = dependencies.processRunner ?? runArgv;
    this.githubRunner = withGitHubAccount(this.processRunner, start.githubAccount);
    const pullRequestRunner = withGitHubAccount(runArgv, start.githubAccount);
    this.pullRequestOpener = dependencies.pullRequestOpener ?? ((input) => openDraftPullRequest(input, pullRequestRunner));
    this.pullRequestMerger = dependencies.pullRequestMerger ?? ((input) => mergePullRequest(input, pullRequestRunner));
    this.now = dependencies.now ?? (() => new Date().toISOString());
    this.sleep = dependencies.sleep ?? pollSleep;
    this.actionId = dependencies.actionId ?? createActionId;
    this.log = dependencies.log ?? ((message) => process.stdout.write(`${message}\n`));
    this.verbose = dependencies.verbose ?? (() => undefined);
    this.transcriptRoots = dependencies.transcriptRoots ?? {
      claude: resolve(homedir(), ".claude"), codex: resolve(homedir(), ".codex")
    };
    this.codexQuota = dependencies.codexQuota ?? ((input) => readCodexQuota(input));
  }

  async initializeEffects(): Promise<void> {
    const start = readStartState(this.paths);
    const authority = readCursorsState(this.paths);
    this.authority(authority);
    let githubProfile: GitHubProfile | undefined | null;
    if (existsSync(start.configPath)) {
      try {
        const config = readConfig(start.configPath);
        if (config.github?.account.toLowerCase() === start.githubAccount?.toLowerCase()) {
          githubProfile = config.github ? start.githubProfile ?? config.github.profile : null;
        }
      } catch (error) {
        this.log(`Could not read ${start.configPath} for GitHub settings (${error instanceof Error ? error.message : String(error)}).`);
      }
    }
    prepareAgentIssueBranches({
      agents: start.agents,
      issue: start.issue,
      branchTemplate: start.branchTemplate,
      baselineSha: start.baselineSha,
      baseBranch: start.baseBranch,
      log: (message) => this.log(message.trimEnd())
    });
    this.authority(authority);
    await this.mirror.initialize(githubProfile);
    this.authority(authority);
    await this.restoreTerminals();
    this.authority(authority);
  }

  /** Owner startup/attach may repair terminals while workflow delivery stays held. */
  async restoreTerminals(beforeRepair?: () => Promise<void>): Promise<OpenOwnerAgentClientsResult | null> {
    const start = readStartState(this.paths);
    const snapshot = readCursorsState(this.paths);
    if (snapshot.completed || snapshot.abandoned) {
      throw new StateConflictError(`Issue ${start.issue} is ${snapshot.completed ? "complete" : "abandoned"}; there are no agent terminals to restore.`);
    }
    const agents = start.agents.filter((agent) => snapshot.activeRoster.includes(agent.id));
    // A live runner advances stateRevision on every tick, so only the changes
    // that make a restore wrong are fenced: finishing, or dropping an agent.
    const assertCurrent = () => {
      const current = readCursorsState(this.paths);
      if (current.completed || current.abandoned || agents.some((agent) => !current.activeRoster.includes(agent.id))) {
        throw new StateConflictError("Issue finished or its roster changed during terminal recovery.");
      }
    };
    if (this.terminal !== null) {
      // A reviewer whose process ended is relaunched only by its review, which holds
      // for the owner first and then proves the new session before sending anything.
      const reviewer = snapshot.finalReview?.assignment?.agent;
      const ended = reviewer !== undefined &&
        (await this.terminal.identifyPane?.(this.terminal.target(start.issue, reviewer)))?.dead === true;
      assertCurrent();
      await this.terminal.ensureSession(start.issue, ended ? agents.filter((agent) => agent.id !== reviewer) : agents, assertCurrent, (agentId) => agentRuntimePaths(this.paths, agentId).terminalLogs,
        { paths: this.paths, beforeRepair: async repairs => {
          checkLaunchPins(repairs.map(agent => agent.root), this.launchEnv);
          assertCurrent();
          await beforeRepair?.();
        }, prepare: async (agent) => {
          assertGrokLaunchReady({ paths: this.paths, agent, host: { env: this.launchEnv } });
          await checkGrokHost(agent.root, runArgv, this.launchEnv);
        } });
      assertCurrent();
      const opened = this.skipOwnerViews ? null :
        await this.terminal.openOwnerAgentClients(start.issue, agents, { onlyMissing: true, assertAuthority: assertCurrent });
      assertCurrent();
      for (const message of await this.terminal.confirmLaunch?.(start.issue, this.log) ?? []) this.log(message);
      if (!opened) return null;
      assertCurrent();
      if (opened.status === "opened" && opened.count > 0) {
        this.log(opened.viewer === "xterm" ? `Connected ${opened.count} browser terminal(s).` :
          `Opened ${opened.count} Terminal window(s), one per agent client.`);
      } else if (opened.status === "already-open") {
        this.log(`All ${opened.count} agent Terminal window(s) are already open.`);
      } else if (opened.status !== "opened") {
        this.log(opened.status === "failed"
          ? `Could not open owner views (${opened.error}).${opened.commands.length > 0 ? " Attach manually:" : ""}`
          : "Owner Terminal auto-open is unavailable on this platform. Attach manually:");
        for (const command of opened.commands) this.log(`  ${command}`);
      }
      return opened;
    }
    return null;
  }

  private authority(cursors: CursorsState, allowCompleted = false): CursorsState {
    const current = readCursorsState(this.paths);
    if (current.stateRevision !== cursors.stateRevision) {
      throw new StateConflictError("Coordinator authority changed during an effect.");
    }
    if (current.paused || current.abandoned || (!allowCompleted && current.completed)) {
      throw new StateConflictError("Coordinator authority no longer permits this effect.");
    }
    return current;
  }

  private mutate(
    cursors: CursorsState,
    mutation: (current: CursorsState) => CursorsState
  ): CursorsState {
    return requireStateMutation(this.paths, cursors.stateRevision, mutation);
  }

  private ensureActionSafety(cursors: CursorsState, agent: string, actionId: string): CursorsState {
    if (cursors.actionSafety[agent]?.actionId === actionId) return cursors;
    return this.mutate(cursors, (current) => ({ ...current, actionSafety: {
      ...current.actionSafety, [agent]: {
        actionId, sends: 0, lastSendAt: null, reserved: false, deferrals: [], holdGeneration: 0,
        observationChecks: 0, nextObservationAt: null, activityAt: this.now(), resource: emptyResourceObservation()
      }
    } }));
  }

  private clearScrollbackWait(cursors: CursorsState, agent: string): CursorsState {
    if (cursors.actionSafety[agent]?.scrollbackWait === undefined) return cursors;
    return this.mutate(cursors, (current) => ({ ...current, actionSafety: {
      ...current.actionSafety, [agent]: { ...current.actionSafety[agent]!, scrollbackWait: undefined }
    } }));
  }

  private hold(
    cursors: CursorsState, agent: string, reason: Hold["reason"], evidenceId: string, enrichment?: HoldEnrichment,
    assignment: Partial<FinalReviewAssignment> = {}
  ): CursorsState {
    const safety = cursors.actionSafety[agent]!;
    evidenceId = `${reason}:${safety.holdGeneration}:${evidenceId}`;
    if (cursors.holds.some((hold) => hold.evidenceId === evidenceId)) return cursors;
    const now = this.now();
    let created: Hold | null = null;
    const next = this.mutate(cursors, (current) => {
      const result = this.holdMutation(readStartState(this.paths), current, agent, reason, evidenceId, enrichment, now);
      created = result.hold;
      return patchAssignment(result.state, assignment);
    });
    const hold = created as Hold | null;
    if (hold !== null) {
      const cause = hold.evidence === null ? "cause/reset unknown" :
        `${hold.evidence.failureClass}; reset ${hold.resetsAt ?? "unknown"}`;
      this.verbose(`Hold diagnostic: ${reason}; ${cause}`);
      this.log(`[ACTION] Issue ${this.paths.issue}: ${agent}: ${holdDescription(reason)}. ` +
        `Inspect the agent, then ${holdRecoveryCommand(this.paths.issue, next, hold, this.paths.coordRoot)}; add --run only if the coordinator was stopped.`);
    }
    return next;
  }

  /**
   * One hold transition for use inside a single state mutation. A new hold for
   * an owner-bound Codex agent is also the watchdog trigger for one quota read.
   */
  private holdMutation(
    start: StartState, current: CursorsState, agent: string, reason: Hold["reason"], evidenceId: string,
    enrichment: HoldEnrichment | undefined, now: string
  ): { state: CursorsState; hold: Hold | null } {
    const safety = current.actionSafety[agent]!;
    if (current.holds.some((hold) => hold.evidenceId === evidenceId)) return { state: current, hold: null };
    let hold: Hold = {
      id: randomUUID(), agent, actionId: safety.actionId,
      sessionId: readAgentLifecycle(this.paths).agents[agent]?.sessionId ?? null,
      reason, evidenceId, observedAt: now,
      resetsAt: enrichment?.resetsAt ?? null, confidence: enrichment?.resetsAt ? "exact" : "unknown",
      retryOwner: enrichment?.retryOwner ?? (reason === "vendor-wait" ? "vendor" : "owner"),
      evidence: enrichment?.evidence ?? null
    };
    const event = appendJournal(this.paths, { type: "hold-created", agent, actionId: safety.actionId,
      details: { ...hold, eventId: `hold:${evidenceId}` } }, now);
    // Recover the same hold if the append survived but cursor replacement did not.
    hold = { ...hold, id: String(event.details.id), observedAt: event.at };
    if (!current.paused) appendJournal(this.paths, { type: "paused", details: { hold: hold.id, eventId: `pause:${hold.id}` } }, now);
    const bound = start.agents.find((candidate) => candidate.id === agent)?.codexQuota != null;
    const resource = safety.resource;
    const trigger = bound && reason !== "vendor-failure" && resource.terminal === null && resource.nextAt === null &&
      !this.unconfirmedAccount(agent);
    return {
      hold,
      state: {
        ...current, paused: true, holds: [...current.holds, hold], updatedAt: now,
        actionSafety: trigger
          ? { ...current.actionSafety, [agent]: { ...safety, resource: { ...resource, nextAt: now } } }
          : current.actionSafety
      }
    };
  }

  /** Update one resource hold's evidence on a meaningful transition only. */
  private enrichMutation(current: CursorsState, holdId: string, enrichment: HoldEnrichment, now: string): CursorsState {
    const hold = current.holds.find((entry) => entry.id === holdId);
    if (hold === undefined) return current;
    const next: Hold = {
      ...hold, evidence: enrichment.evidence, resetsAt: enrichment.resetsAt,
      confidence: enrichment.resetsAt === null ? "unknown" : "exact",
      retryOwner: enrichment.retryOwner ?? hold.retryOwner
    };
    const identity = (value: Hold) => JSON.stringify([value.evidence?.failureClass, value.evidence?.windows, value.resetsAt, value.retryOwner]);
    if (identity(next) === identity(hold) && hold.evidence?.episodeId === next.evidence?.episodeId) return current;
    appendJournal(this.paths, { type: "hold-updated", agent: hold.agent, actionId: hold.actionId, details: {
      hold: hold.id, failureClass: next.evidence?.failureClass, confidence: next.confidence, resetsAt: next.resetsAt,
      retryOwner: next.retryOwner, eventId: `hold-update:${hold.id}:${sha256(identity(next))}`
    } }, now);
    return { ...current, holds: current.holds.map((entry) => (entry.id === holdId ? next : entry)), updatedAt: now };
  }

  private observationEvidence(agent: string, actionId: string): string {
    const entry = readAgentLifecycle(this.paths).agents[agent];
    return `${actionId}:observation:${entry?.sessionId ?? "none"}:${entry?.lastEventAt ?? "none"}`;
  }

  /**
   * Turn the agent's ready file into internal state and delete it. A receipt
   * names the current or last accepted action; once the current action was
   * sent, a receipt for an earlier one predates that send and is stale.
   */
  private consumeReady(cursors: CursorsState, agent: string): void {
    const path = agentRuntimePaths(this.paths, agent).ready;
    const receipt = readReady(path, this.paths.completesRoot);
    if (receipt === null) return;
    const cursor = cursors.agents[agent];
    const action = readAgentLifecycle(this.paths).agents[agent]?.action;
    const currentSent = action?.actionId === cursor?.actionId && action?.delivery !== "ordered";
    const valid = cursor !== undefined && (receipt.actionId === cursor.actionId ||
      (receipt.actionId === cursor.lastAcceptedActionId && !currentSent));
    if (valid) recordAgentReady(this.paths, agent, receipt.actionId, this.now());
    clearReady(path, this.paths.completesRoot, receipt);
    appendJournal(this.paths, { type: "agent-lifecycle", agent, actionId: receipt.actionId,
      details: { event: valid ? "ready-consumed" : "ready-ignored" } }, this.now());
    this.verbose(`${agent}: ready ${receipt.actionId} ${valid ? "recorded" : "ignored as stale"}`);
  }

  /** A completed action that was never sent was found by rereading action.md. */
  private acknowledgeRereadPickup(start: StartState, agent: string, actionId: string, pickedUpByReread: boolean): void {
    if (!pickedUpByReread) return;
    appendJournal(this.paths, { type: "agent-lifecycle", agent, actionId,
      details: { event: "action-picked-up-by-reread" } }, this.now());
    this.log(`Issue ${start.issue}: ${agent} picked up action ${actionId} by rereading action.md; no prompt was needed.`);
  }

  /** One reservation path for every automatic send: initial, ready, reissue and watchdog resend. */
  private async deliver(
    start: StartState, cursors: CursorsState, agent: string, actionId: string, actionDigest: string,
    reason: "initial" | "idle" | "reissue" | "resend"
  ): Promise<CursorsState> {
    // An owner send this poll already reached the terminal.
    if (this.ownerAttemptsThisTick.has(agent)) return cursors;
    const config = start.agents.find((candidate) => candidate.id === agent);
    if (this.terminal === null || config === undefined || !["nudge", "both"].includes(config.delivery)) return cursors;
    cursors = this.ensureActionSafety(cursors, agent, actionId);
    const safety = cursors.actionSafety[agent]!;
    if (safety.reserved) return this.hold(cursors, agent, "delivery-uncertain", `${actionId}:uncertain:${safety.sends}`);
    const review = this.reviewAssignment(cursors, agent, actionId);
    const launch = agyRestart(review);
    if (launch?.firstSend && (review?.sessionId === null || launch.firstSend.digest === actionDigest)) return cursors;
    // Supervision owns the timeout for missing launch evidence. A stale ready
    // receipt or a release must not reset that clock with a delivery refusal.
    if (launch && review?.sessionId === null && this.reviewSendProblem(cursors, agent, actionId)) return cursors;
    if (safety.sends >= 4) return this.hold(cursors, agent, "nudge-loop", `${actionId}:budget:${safety.lastSendAt}`);
    const delay = NUDGE_REPEAT_DELAYS_MS[safety.sends - 1] ?? 0;
    if (safety.lastSendAt !== null && Date.parse(this.now()) - Date.parse(safety.lastSendAt) < delay) return cursors;
    if (review !== null) {
      if (review.sessionId === null && !launch) return cursors;
      const unsafe = await this.reviewTerminalProblem(start, review);
      this.authority(cursors);
      // Supervision reports it, and times how long a terminal has been missing.
      if (unsafe !== null) return cursors;
      const blocked = this.reviewSendProblem(cursors, agent, actionId);
      cursors = this.reviewWait(start, cursors, blocked);
      if (blocked !== null) return cursors;
    }
    let keysBegan = false;
    const assertSend = (): void => {
      this.authority(cursors);
      const blocked = keysBegan ? null : this.reviewSendProblem(cursors, agent, actionId);
      if (blocked !== null) throw new StateConflictError(`The final review cannot be sent: ${blocked}.`);
    };
    const ready = readAgentLifecycle(this.paths).agents[agent]?.ready ?? null;
    let sentAt = this.now();
    const reserve = (): void => {
      assertSend();
      keysBegan = true;
      sentAt = this.now();
      cursors = this.mutate(cursors, (current) => ({ ...reserveReviewPrompt(current, agent, actionDigest, sentAt), actionSafety: {
        ...current.actionSafety, [agent]: { ...safety, sends: safety.sends + 1, lastSendAt: sentAt, reserved: true }
      } }));
    };
    // An exception or lost authority after any key is ambiguous: leave the durable charge intact.
    let result;
    try {
      result = await this.terminal.nudge(start.issue, config, agentRuntimePaths(this.paths, agent).action,
        assertSend, actionId, actionDigest, reserve,
        { resend: reason === "resend", review: launch && { ...launch, correction: !!launch.firstSend },
          hookIdle: () => reason !== "resend" && this.hookIdle(cursors, agent, actionDigest) !== null });
    } catch (error) {
      this.authority(cursors);
      this.warnHookIdleRefusal(start, cursors, agent, actionId, actionDigest, null);
      if (error instanceof StateConflictError) throw error;
      cursors = this.reconcileSubmitted(cursors, agent);
      return cursors.actionSafety[agent]?.reserved
        ? this.hold(cursors, agent, "delivery-uncertain", `${actionId}:uncertain:${safety.sends + 1}`) : cursors;
    }
    this.authority(cursors);
    if (result.status !== "busy" || result.reason !== "owner-typing") cursors = this.clearScrollbackWait(cursors, agent);
    const screenRefused = result.status === "busy" && (result.stage === "prompt" || result.stage === "antigravity-recapture") &&
      result.reason !== "claude-usage-wait";
    this.warnHookIdleRefusal(start, cursors, agent, actionId, actionDigest, screenRefused ? result.reason : null);
    // Native retry ownership remains known even if earlier keys were ambiguous.
    // Leave any reservation charged until explicit owner recovery.
    if (result.status === "busy" && result.reason === "claude-usage-wait") {
      return this.hold(cursors, agent, "vendor-wait", this.observationEvidence(agent, actionId));
    }
    if (result.status !== "sent" && result.stage === "mid-send") {
      cursors = this.reconcileSubmitted(cursors, agent);
      return cursors.actionSafety[agent]?.reserved
        ? this.hold(cursors, agent, "delivery-uncertain", `${actionId}:uncertain:${safety.sends + 1}`) : cursors;
    }
    if (result.status === "sent") {
      markActionInjected(this.paths, agent, actionId, actionDigest, sentAt,
        { holdGeneration: safety.holdGeneration, resent: reason === "resend", reviewLaunch: launch?.token });
      if (ready !== null && reason !== "resend") {
        this.log(`Issue ${start.issue}: ${agent} is ready after action ${ready.actionId}; sent action ${actionId}.`);
      }
      return this.mutate(cursors, (current) => {
        appendJournal(this.paths, { type: "nudged", agent, actionId,
          details: { actionDigest, readiness: result.detail ?? "vendor-prompt", [reason]: true,
            ...(ready !== null && reason !== "resend" ? { readyFor: ready.actionId } : {}) } }, this.now());
        return { ...current, actionSafety: { ...current.actionSafety, [agent]: {
          ...current.actionSafety[agent]!, reserved: false, lastSendAt: this.now()
        } } };
      });
    }
    // Only a confirmed exit ends a final review's session; supervision times an unreadable terminal instead.
    if (result.status === "gone" || (review === null && result.reason === "pane-unknown")) {
      return this.hold(cursors, agent, "harness-gone", this.observationEvidence(agent, actionId), undefined,
        review === null ? {} : lostReviewSession(review));
    }
    if (result.status === "busy") {
      return this.journalDeferral(start, cursors, agent, actionId, actionDigest, "scrape", result.reason,
        deferralRationale(result.reason, result.detail), result.detail);
    }
    return cursors;
  }

  /** The lifecycle entry and time when hooks and the ready receipt agree that this agent is idle for this order. */
  private hookIdle(cursors: CursorsState, agent: string, actionDigest: string): { entry: AgentLifecycleEntry; since: string } | null {
    const entry = readAgentLifecycle(this.paths).agents[agent];
    const since = hookIdleSince(entry, cursors.agents[agent]);
    return entry === undefined || since === null || entry.action?.actionDigest !== actionDigest ? null : { entry, since };
  }

  /**
   * A screen check that keeps refusing an agent whose hooks report idle is probably reading a changed CLI.
   * Only time spent refused counts: a null `code` (the pane gate, or any other outcome) restarts the minute.
   */
  private warnHookIdleRefusal(
    start: StartState, cursors: CursorsState, agent: string, actionId: string, actionDigest: string, code: string | null
  ): void {
    const previous = this.hookIdleWaits.get(agent);
    const idle = code === null ? null : this.hookIdle(cursors, agent, actionDigest);
    if (code === null || idle === null) {
      if (previous !== undefined) previous.refusedAt = null;
      return;
    }
    const now = Date.parse(this.now());
    const wait = [actionId, actionDigest, idle.entry.sessionId, idle.since].join(" ");
    const current = previous?.wait === wait ? previous : { wait, refusedAt: null, code, codeAt: now, warnedAt: null, warnedCode: null };
    this.hookIdleWaits.set(agent, current);
    if (current.refusedAt === null || current.code !== code) Object.assign(current, { code, codeAt: now });
    current.refusedAt ??= now;
    // Alternating codes keep one cadence; a new code that settles for a minute is reported on its own.
    const settled = code !== current.warnedCode && now - current.codeAt >= OBSERVATION_INTERVAL_MS;
    if (now - current.refusedAt < OBSERVATION_INTERVAL_MS ||
      (current.warnedAt !== null && now - current.warnedAt < SCROLLBACK_REMINDER_MS && !settled)) return;
    Object.assign(current, { warnedAt: now, warnedCode: code });
    const version = observedVersion(start, agent, idle.entry);
    this.log(`[WARN] Issue ${start.issue}: ${agent} reported idle ${Math.round((now - Date.parse(idle.since)) / 60_000)} min ago ` +
      `(ready receipt and Stop hook, no open tool calls), but its screen check still refuses delivery: ${code} (${version}). ` +
      `Inspect its terminal and clear any text or menu there. If its prompt is empty and idle, the CLI's display may have changed: ` +
      `press n and select ${agent}, then report this code and version.`);
  }

  /** A correlated submit callback resolves this attempt, including after a crash or timeout. */
  private reconcileSubmitted(cursors: CursorsState, agent: string): CursorsState {
    const safety = cursors.actionSafety[agent];
    const entry = readAgentLifecycle(this.paths).agents[agent];
    const action = entry?.action;
    if (safety === undefined || !safety.reserved || safety.lastSendAt === null ||
        action?.delivery !== "accepted" || action.actionId !== safety.actionId ||
        cursors.agents[agent]?.actionId !== action.actionId || action.sessionId !== entry?.sessionId ||
        action.acceptedAt === null || Date.parse(action.acceptedAt) < Date.parse(safety.lastSendAt)) return cursors;
    const path = agentRuntimePaths(this.paths, agent).action;
    if (!existsSync(path) || sha256OfFile(path) !== action.actionDigest) return cursors;
    const matched = cursors.holds.filter((hold) => hold.reason === "delivery-uncertain" &&
      hold.agent === agent && hold.actionId === action.actionId &&
      (hold.sessionId === null || hold.sessionId === action.sessionId));
    return this.mutate(cursors, (current) => {
      const holds = current.holds.filter((hold) => !matched.some((match) => match.id === hold.id));
      for (const hold of matched) appendJournal(this.paths, { type: "hold-released", agent, actionId: action.actionId,
        details: { hold: hold.id, automatic: true, reason: "prompt-submitted", eventId: `hold-release:${hold.id}` } }, this.now());
      return { ...current, holds, paused: current.manualPaused || holds.length > 0,
        actionSafety: { ...current.actionSafety, [agent]: { ...current.actionSafety[agent]!, reserved: false } } };
    });
  }

  /** Quiet work is normal. Only explicit pane conditions can hold unfinished work. */
  private async observeUnfinished(start: StartState, cursors: CursorsState, agent: string, actionId: string): Promise<CursorsState> {
    if (this.terminal === null) return cursors;
    const safety = cursors.actionSafety[agent]!;
    if (safety.reserved) return this.hold(cursors, agent, "delivery-uncertain", `${actionId}:uncertain:${safety.sends}`);
    const now = this.now();
    const identity = `${actionId}:${safety.holdGeneration}`;
    const previous = this.paneObservations.get(agent);
    if (previous?.identity === identity && Date.parse(now) < previous.nextAt) return cursors;
    // Schedule before inspection so failed reads also stay bounded.
    const observation = { identity, nextAt: Date.parse(now) + OBSERVATION_INTERVAL_MS, available: false };
    this.paneObservations.set(agent, observation);
    const evidence = this.observationEvidence(agent, actionId);
    const target = this.terminal.target(start.issue, agent);
    const pane = await this.terminal.inspectPane(target).catch((error) => {
      this.verbose(`Issue ${start.issue}: ${agent} pane inspection failed: ${error}`);
      return null;
    });
    this.authority(cursors);
    if (pane === null) return cursors;
    // Advisory probes only clear an observed wait; they never refresh durable timing.
    if (!pane.alive || !pane.ownerTyping) cursors = this.clearScrollbackWait(cursors, agent);
    if (!pane.alive) {
      const review = this.reviewAssignment(cursors, agent, actionId);
      if (review === null) return this.hold(cursors, agent, "harness-gone", evidence);
      // Only a confirmed exit may later let another session continue this review; supervision times a missing terminal.
      return pane.unknown ? cursors : this.hold(cursors, agent, "harness-gone", evidence, undefined, lostReviewSession(review));
    }
    if (agent === "claude") {
      const text = await this.terminal.capturePane(target).catch((error) => {
        this.verbose(`Issue ${start.issue}: ${agent} pane capture failed: ${error}`);
        return null;
      });
      this.authority(cursors);
      if (text === null) return cursors;
      const config = start.agents.find((candidate) => candidate.id === agent);
      const readiness = harnessPromptReadiness(text, config?.id ?? agent);
      if (!readiness.ready && readiness.reason === "claude-usage-wait") return this.hold(cursors, agent, "vendor-wait", evidence);
    }
    observation.available = true;
    return cursors;
  }

  private codexBinding(start: StartState, agent: string): NonNullable<StartState["agents"][number]["codexQuota"]> | undefined {
    return agent === "codex" ? start.agents.find((candidate) => candidate.id === agent)?.codexQuota ?? undefined : undefined;
  }

  private setResource(
    current: CursorsState, agent: string, update: Partial<CursorsState["actionSafety"][string]["resource"]>
  ): CursorsState {
    const safety = current.actionSafety[agent]!;
    return { ...current, actionSafety: { ...current.actionSafety, [agent]: { ...safety, resource: { ...safety.resource, ...update } } } };
  }

  /**
   * Observation-only resource work (#140). It may ingest correlated vendor
   * failure evidence, run one due authorized quota read, and release only a
   * resource hold whose evidence cleared. It never prepares, delivers,
   * accepts, publishes or nudges, so it also runs while the issue is held.
   * A manual pause stops it entirely.
   */
  private async observeResources(start: StartState, cursors: CursorsState, agent: string): Promise<CursorsState> {
    if (cursors.manualPaused) return cursors;
    const safety = cursors.actionSafety[agent];
    if (safety === undefined || cursors.agents[agent]?.actionId !== safety.actionId) return cursors;
    cursors = this.ingestFailure(start, cursors, agent, safety.actionId);
    cursors = this.consumeClaudeDeadline(cursors, agent);
    const binding = this.codexBinding(start, agent);
    if (binding === undefined) return cursors;
    if (cursors.resourceBindingChecks[agent] === undefined) {
      // The initial binding check is one persisted trigger, not a read per restart.
      const now = this.now();
      cursors = this.mutate(cursors, (current) => this.setResource(
        { ...current, resourceBindingChecks: { ...current.resourceBindingChecks, [agent]: now } },
        agent, { nextAt: current.actionSafety[agent]!.resource.nextAt ?? now }
      ));
    }
    return this.observeCodexQuota(start, cursors, agent, binding);
  }

  /** Turn a correlated, current-episode failure into (or onto) a resource hold. */
  private ingestFailure(start: StartState, cursors: CursorsState, agent: string, actionId: string): CursorsState {
    const entry = readAgentLifecycle(this.paths).agents[agent];
    const failure = entry?.lastFailure ?? null;
    if (entry === undefined || failure === null || failure.actionId !== actionId || failure.sessionId !== entry.sessionId) return cursors;
    const episode = failure.evidence.episodeId;
    const safety = cursors.actionSafety[agent]!;
    if (!HOLDING_CLASSES.has(failure.evidence.failureClass) || safety.resource.episode === episode) return cursors;
    const mine = (hold: Hold) => hold.agent === agent && hold.actionId === actionId;
    const existing = cursors.holds.find((hold) => mine(hold) && hold.reason === "vendor-failure");
    // The pane reader's native-wait hold is the only accepted proof of vendor retry ownership.
    const nativeWait = cursors.holds.some((hold) => mine(hold) && hold.reason === "vendor-wait");
    const enrichment: HoldEnrichment = { evidence: failure.evidence, resetsAt: failure.resetsAt, retryOwner: nativeWait ? "vendor" : "owner" };
    const now = this.now();
    let created: Hold | null = null;
    const next = this.mutate(cursors, (current) => {
      let state: CursorsState;
      if (existing !== undefined) state = this.enrichMutation(current, existing.id, enrichment, now);
      else {
        const result = this.holdMutation(start, current, agent, "vendor-failure",
          `vendor-failure:${safety.holdGeneration}:failure:${episode}`, enrichment, now);
        created = result.hold;
        state = result.state;
      }
      return this.setResource(state, agent, { episode });
    });
    const hold = created as Hold | null;
    if (hold !== null) {
      this.log(`[ACTION] Issue ${start.issue}: ${agent}: ${holdDescription("vendor-failure")} (${failure.evidence.failureClass}; provider recheck time ${hold.resetsAt ?? "unknown"}, not guaranteed availability). ` +
        `Inspect the agent, then ${holdRecoveryCommand(this.paths.issue, next, hold, this.paths.coordRoot)}; add --run only if the coordinator was stopped.`);
    }
    return next;
  }

  /**
   * One cached re-evaluation at a Claude provider deadline plus 30 seconds,
   * without a prompt. A render, an omitted expired window or native activity
   * is not a fresh capacity fetch, so the hold stays for owner release.
   */
  private consumeClaudeDeadline(cursors: CursorsState, agent: string): CursorsState {
    const safety = cursors.actionSafety[agent]!;
    const hold = cursors.holds.find((entry) => entry.agent === agent && entry.actionId === safety.actionId &&
      entry.reason === "vendor-failure" && entry.evidence?.vendor === "claude" && entry.resetsAt !== null);
    const deadline = hold?.resetsAt ?? null;
    if (hold === undefined || deadline === null || safety.resource.consumedDeadlines.includes(deadline)) return cursors;
    const now = this.now();
    if (Date.parse(now) < Date.parse(deadline) + DEADLINE_RECHECK_MS) return cursors;
    return this.mutate(cursors, (current) => {
      const resource = current.actionSafety[agent]!.resource;
      appendJournal(this.paths, { type: "hold-updated", agent, actionId: hold.actionId, details: {
        hold: hold.id, deadline, outcome: "owner-release-required", eventId: `deadline:${hold.id}:${deadline}`
      } }, now);
      return this.setResource(current, agent, {
        consumedDeadlines: [...resource.consumedDeadlines, deadline].slice(-16),
        terminal: resource.terminal ?? "Claude capacity cannot be proven without a prompt"
      });
    });
  }

  private unconfirmedAccount(agent: string): boolean {
    return readJournal(this.paths).some(event => event.type === "resource-observation" &&
      event.details.eventId === `account-unconfirmed:${agent}`);
  }

  /**
   * At most one bounded Codex App Server read when a persisted trigger is due.
   * The start is reserved durably, under the binding exclusion, before spawn;
   * the result applies only under the latest revision.
   */
  private async observeCodexQuota(
    start: StartState, cursors: CursorsState, agent: string, binding: NonNullable<StartState["agents"][number]["codexQuota"]>
  ): Promise<CursorsState> {
    let resource = cursors.actionSafety[agent]!.resource;
    const now = this.now();
    if (resource.terminal !== null || resource.nextAt === null || Date.parse(now) < Date.parse(resource.nextAt)) return cursors;
    const actionId = cursors.actionSafety[agent]!.actionId;
    if (this.unconfirmedAccount(agent)) {
      return this.mutate(cursors, current => this.setResource(current, agent, { nextAt: null }));
    }
    const bindingPaths = resourceBindingPaths(this.paths.coordRoot, binding.codexHome, binding.accountId);
    const terminate = (state: CursorsState, reason: string): CursorsState => this.mutate(state, (current) => {
      appendJournal(this.paths, { type: "resource-observation", agent, actionId,
        details: { outcome: "owner-required", reason, eventId: `resource-terminal:${actionId}` } }, now);
      return this.setResource(current, agent, { terminal: reason, nextAt: null, inFlight: null });
    });
    if (resource.inFlight !== null) {
      const record = readBindingRecord(bindingPaths);
      if (record === null || record.inFlight?.reservation === resource.inFlight) {
        return terminate(cursors, "a quota helper from an earlier run was never proved reaped");
      }
      // The binding never recorded this reservation, so no helper started; the start stays spent.
      cursors = this.mutate(cursors, (current) => this.setResource(current, agent, { inFlight: null }));
      resource = cursors.actionSafety[agent]!.resource;
    }
    if (resource.starts >= RESOURCE_MAX_STARTS) return terminate(cursors, "the quota observation budget for this action is spent");
    const reservation = randomUUID();
    const lifecycle = readAgentLifecycle(this.paths);
    const session = lifecycle.agents[agent]?.sessionId ?? null;
    let reserved: CursorsState | null = null;
    const outcome = reserveBinding(this.paths.coordRoot, bindingPaths,
      { reservation, issue: this.paths.issue, agent, startedAt: now },
      () => {
        reserved = this.mutate(cursors, (current) =>
          this.setResource(current, agent, { starts: resource.starts + 1, inFlight: reservation, nextAt: null }));
      });
    if (outcome.status === "unknown") return terminate(cursors, "the quota binding record is unreadable");
    if (outcome.status === "busy") {
      // Coalesced with another reader of the same binding; nothing was spent.
      return resource.nextAt === outcome.retryAt ? cursors : this.mutate(cursors, (current) =>
        this.setResource(current, agent, { nextAt: outcome.retryAt }));
    }
    cursors = reserved!;
    const result = await this.codexQuota({ codexHome: binding.codexHome });
    if (result.reaped) finishBinding(this.paths.coordRoot, bindingPaths, reservation);
    // A pause, action change or retirement during the read invalidates any decision made before it.
    const latest = readCursorsState(this.paths);
    const safety = latest.actionSafety[agent];
    if (latest.abandoned || latest.completed || safety?.actionId !== actionId ||
      latest.agents[agent]?.actionId !== actionId || safety.resource.inFlight !== reservation) return latest;
    // So do a rebinding and any lifecycle change for the agent (session, turn, stop). The lifecycle
    // lock is held from that check through the cursor mutation, so no hook event can land in between.
    let applied = latest;
    let staleRead = true;
    mutateAgentLifecycle(this.paths, (lifecycleAfter) => {
      const stale = lifecycleAfter.stateRevision !== lifecycle.stateRevision ||
        (lifecycleAfter.agents[agent]?.sessionId ?? null) !== session ||
        JSON.stringify(this.codexBinding(readStartState(this.paths), agent)) !== JSON.stringify(binding);
      staleRead = stale;
      const later = this.now();
      applied = this.mutate(latest, (current) =>
        this.applyCodexResult(start, current, agent, binding.accountId, binding.validatedVersion, result, stale, later));
      return lifecycleAfter;
    });
    if (result.reaped && !staleRead && (result.status === "identity" ||
        (result.status === "ok" && result.limits.accountId !== binding.accountId))) {
      this.log("[WARN] Codex account could not be confirmed. Continuing without quota information for this issue.");
    }
    return applied;
  }

  private applyCodexResult(
    start: StartState, current: CursorsState, agent: string, accountId: string, validatedVersion: string | undefined,
    result: Awaited<ReturnType<CodexQuotaReader>>, stale: boolean, now: string
  ): CursorsState {
    const safety = current.actionSafety[agent]!;
    const actionId = safety.actionId;
    const base = safety.resource;
    let resource: Partial<typeof base> = { inFlight: null };
    let state = current;
    const terminal = (reason: string): void => {
      appendJournal(this.paths, { type: "resource-observation", agent, actionId,
        details: { outcome: "owner-required", reason, eventId: `resource-terminal:${actionId}` } }, now);
      resource = { ...resource, terminal: reason, nextAt: null };
    };
    const existing = state.holds.find((hold) => hold.agent === agent && hold.actionId === actionId && hold.reason === "vendor-failure");
    const holdOn = (evidence: ResourceEvidence, resetsAt: string | null): void => {
      state = existing !== undefined
        ? this.enrichMutation(state, existing.id, { evidence, resetsAt }, now)
        : this.holdMutation(start, state, agent, "vendor-failure",
          `vendor-failure:${safety.holdGeneration}:codex:${actionId}`, { evidence, resetsAt }, now).state;
    };
    const evidence = (failureClass: ResourceEvidence["failureClass"], windows: ResourceEvidence["windows"], detail: string | null): ResourceEvidence =>
      ({ vendor: "codex", failureClass, classConfidence: "confirmed",
        windows, detail, episodeId: `${actionId}:codex`, observedAt: now });

    if (!result.reaped) terminal("the quota helper was not proved reaped");
    else if (result.status === "failed") {
      const failures = base.failures + 1;
      resource = { ...resource, failures: Math.min(failures, 3) };
      const delay = RESOURCE_RETRY_DELAYS_MS[failures - 1];
      if (delay === undefined) terminal("three quota reads failed");
      else resource = { ...resource, nextAt: new Date(Date.parse(now) + delay).toISOString() };
    } else if (stale) {
      // The snapshot predates the change: it can neither hold nor release. Retry under the binding spacing.
      resource = { ...resource, nextAt: now };
    } else if (result.status === "identity" || result.limits.accountId !== accountId) {
      // Never infer identity from another field or the coordinator's own default account.
      const detail = result.status === "identity" ? "the bound CODEX_HOME has no ChatGPT account"
        : result.limits.accountId === null ? "the limits carried no account id" : "the limits belong to a different account";
      appendJournal(this.paths, { type: "resource-observation", agent, actionId,
        details: { outcome: "account-unconfirmed", reason: detail, eventId: `account-unconfirmed:${agent}` } }, now);
      resource = { ...resource, nextAt: null, failures: 0, terminal: existing ? detail : null };
    } else {
      // Only an owner-validated CLI version, answering for the bound home, may release automatically.
      const validated = validatedVersion !== undefined && result.helper.codexHome !== null &&
        codexHelperVersion(result.helper.userAgent) === validatedVersion;
      const assessment = assessCodexLimits(result.limits, now);
      if (assessment.status === "exhausted") {
        const classification = assessment.classification;
        // Every unresolved earlier blocker stays; a partial snapshot never narrows the set.
        const prior = existing?.evidence?.vendor === "codex" ? existing.evidence.windows : [];
        const blockers = classification.failureClass === "usage-window"
          ? mergeCodexBlockers(prior, result.limits, classification.windows) : classification.windows;
        const overflow = blockers.length > RESOURCE_WINDOW_LIMIT;
        const deadline = classification.failureClass === "usage-window" && !overflow ? latestDeadline(blockers, now) : null;
        holdOn(evidence(classification.failureClass, blockers.slice(0, RESOURCE_WINDOW_LIMIT), null), deadline);
        if (overflow) terminal("more blocked windows than can be tracked");
        else if (deadline !== null && !base.consumedDeadlines.includes(deadline)) {
          // Consumed when scheduled: each epoch authorizes exactly one recheck.
          resource = { ...resource, nextAt: new Date(Date.parse(deadline) + DEADLINE_RECHECK_MS).toISOString(),
            consumedDeadlines: [...base.consumedDeadlines, deadline].slice(-16) };
        } else terminal(deadline === null ? "no exact provider deadline" : "the provider deadline did not advance");
      } else if (existing !== undefined && state.manualPaused) {
        terminal("a manual pause arrived during the quota read");
      } else if (existing !== undefined && !validated) {
        terminal("automatic recovery is not validated for this Codex installation");
      } else if (existing !== undefined) {
        const cleared = existing.evidence?.vendor === "codex" &&
          existing.evidence.failureClass === "usage-window" && codexClearsBlockers(result.limits, existing.evidence.windows, now);
        if (cleared) {
          appendJournal(this.paths, { type: "hold-released", agent, actionId, details: {
            hold: existing.id, automatic: true, eventId: `hold-release:${existing.id}`
          } }, now);
          state = releaseResourceHold(state, existing.id, now);
        } else terminal("fresh limits did not affirmatively clear every blocked window");
      }
      // A clear read with no resource hold records nothing: zero credits with ordinary usage allowed is not a hold.
    }
    return this.setResource(state, agent, resource);
  }

  private logPhase(
    start: StartState,
    cursors: CursorsState,
    previous?: CursorsState,
    announceInitial = true
  ): void {
    const stepId = cursors.completed ? null : cursors.issueCursor.stepId;
    const round = stepId === null ? null : roundForStep(stepId, cursors.issueCursor.round);
    const key = `${stepId ?? "complete"}:${round ?? ""}`;
    // Use durable boundaries, so restarting the runner does not restart a phase's clock.
    // Amendment ballots interrupt implementation/revision and have their own boundaries.
    const boundaries = readJournal(this.paths).flatMap((event) => {
      const transition = ownerPhaseTransition(event);
      return event.type === "started" || event.type === "gate-advanced" ||
        event.type === "amendment-requested" || event.type === "amendment-decided" || transition !== null
        ? [{ ...event, transition }] : [];
    });
    const sequence = boundaries.at(-1)?.sequence ?? null;
    if (previous === undefined && this.loggedPhaseKey === key && this.loggedPhaseSequence === sequence) return;
    const reportTransition = (
      fromCursor: CursorsState["issueCursor"], toCursor: CursorsState["issueCursor"] | null, index: number
    ): void => {
      const at = boundaries[index]?.at ?? start.createdAt;
      const from = describeWorkflowStep(fromCursor.stepId, roundForStep(fromCursor.stepId, fromCursor.round));
      const to = toCursor === null ? describeWorkflowStep(null, null)
        : describeWorkflowStep(toCursor.stepId, roundForStep(toCursor.stepId, toCursor.round));
      const durationMs = Date.parse(at) - Date.parse(boundaries[index - 1]?.at ?? start.createdAt);
      const duration = Number.isFinite(durationMs) && durationMs >= 0
        ? `${(durationMs / 1000).toFixed(3)}s` : "unavailable";
      this.log(`Issue ${start.issue}: ${from} → ${to}; ${from} took ${duration}${toCursor === null ? "" : `; started at ${at}`}`);
    };
    // Owner commands run outside this loop. Report their saved transitions on
    // observation, including the latest transition when a runner resumes.
    let reportedCurrent = false;
    for (const [index, boundary] of boundaries.entries()) {
      const unseen = this.loggedPhaseSequence === null ? index === boundaries.length - 1
        : boundary.sequence > this.loggedPhaseSequence;
      if (unseen && boundary.transition !== null) {
        reportTransition(boundary.transition.from, boundary.transition.to, index);
        reportedCurrent = index === boundaries.length - 1;
      }
    }
    // A standalone observation tick need not announce ongoing work again;
    // run() and action preparation still announce the phase on initial entry.
    if (previous === undefined && this.loggedPhaseKey === null && !announceInitial && !reportedCurrent) return;
    this.loggedPhaseKey = key;
    this.loggedPhaseSequence = sequence;
    const at = boundaries.at(-1)?.at ?? start.createdAt;
    const to = describeWorkflowStep(stepId, round);
    const began = stepId === null ? "" : `; started at ${at}`;
    if (previous === undefined) {
      if (!reportedCurrent) this.log(`Issue ${start.issue}: ${to}${began}`);
      return;
    }
    reportTransition(previous.issueCursor, stepId === null ? null : cursors.issueCursor, boundaries.length - 1);
  }

  /**
   * Drop worktrees the current bound set no longer needs.
   *
   * Kept non-fatal: a worktree that cannot be unregistered is wasted disk, and
   * failing action preparation over it would stall an issue for a reason no
   * agent can act on. Wipe re-runs the same cleanup.
   */
  private async pruneMaterializedWorktrees(
    cursors: CursorsState,
    boundInputs: readonly BoundInput[]
  ): Promise<void> {
    try {
      const removed = await pruneSupersededWorktrees({
        mirror: this.mirror,
        paths: this.paths,
        keep: worktreeLabelsFor(this.paths, boundInputs)
      });
      for (const target of removed) this.verbose(`pruned superseded worktree ${target}`);
    } catch (error) {
      this.verbose(`could not prune superseded worktrees: ${(error as Error).message}`);
    }
    this.authority(cursors);
  }

  /**
   * Everything an order names, exported before the order is written. A final
   * review throws instead of omitting: a partial review is never delivered.
   */
  private async prepareInputs(
    start: StartState, cursors: CursorsState, stepId: WorkflowStepId, round: number | null, unused = false
  ): Promise<{ approvedPaths: string[]; boundInputs: BoundInput[]; changeScope: ChangeScopeEntry[]; materialized: MaterializedInputs }> {
    const approvedPaths = await resolveApprovedPaths(this.mirror, cursors, stepId);
    const boundInputs = deriveBoundInputs(start, cursors, stepId, round);
    const changeScope = await resolveChangeScope(this.mirror, start, boundInputs);
    const inputs = [...boundInputs, ...scopeInputsFor(cursors, stepId)];
    if (stepId !== "R6.final-review") {
      return { approvedPaths, boundInputs, changeScope,
        materialized: await materializeBoundInputs({ mirror: this.mirror, paths: this.paths, inputs }) };
    }
    const issue = readGitHubIssueSnapshot(this.paths.issueSnapshot);
    if (issue.number !== start.issue) throw new Error(`The saved issue is number ${issue.number}, not ${start.issue}.`);
    return { approvedPaths, boundInputs, changeScope, materialized: await materializeFinalReview({
      mirror: this.mirror, paths: this.paths, inputs, issue: start.issue, baselineSha: start.baselineSha,
      issueText: `# ${issue.title}\n\n${issue.url}\n\n${issue.body}\n`, unused
    }) };
  }

  private async prepareAction(
    start: StartState,
    cursors: CursorsState,
    agent: string,
    stepId: WorkflowStepId,
    round: number | null,
    /** A reserved final review; `adopted` when its file was already written before a stop. */
    review?: { actionId: string; adopted: boolean }
  ): Promise<CursorsState> {
    const cursor = cursors.agents[agent];
    if (cursor === undefined) throw new Error(`Unknown agent ${agent}.`);
    if (reviewVerificationEnabled(start) && (stepId === "R6.ballot" || stepId === "R6.final-review")) {
      cursors = await this.ensureReviewTargetBound(start, cursors, stepId, round ?? 1);
    }
    // Export the bound artifacts before the action naming them is published, so
    // an agent that reads the action the instant it lands finds every listed
    // path already there.
    const { approvedPaths, boundInputs, changeScope, materialized } =
      await this.prepareInputs(start, cursors, stepId, round, review?.adopted === false);
    for (const omission of materialized.omitted) {
      this.log(`Issue ${start.issue}: could not materialize ${omission}; the action still cites the pin`);
    }
    await this.pruneMaterializedWorktrees(cursors, boundInputs);
    this.authority(cursors);
    const order = buildOrder(
      this.paths,
      start,
      cursors,
      agent,
      stepId,
      round,
      review?.actionId ?? this.actionId(),
      [],
      approvedPaths,
      changeScope,
      materialized
    );
    const runtime = agentRuntimePaths(this.paths, agent);
    const assignment = review && this.reviewAssignment(cursors, agent, review.actionId);
    if (assignment?.agent === "antigravity") {
      const unsafe = await this.reviewTerminalProblem(start, assignment);
      this.authority(cursors);
      if (unsafe) return this.reviewWait(start, cursors, unsafe);
    }
    const next = this.mutate(cursors, (current) => {
      if (review?.adopted === false || (assignment?.agent === "antigravity" && !assignment.restart?.firstSend)) {
        const blocked = this.reviewSendProblem(current, agent, order.actionId);
        if (blocked !== null) throw new StateConflictError(`The final review cannot be published: ${blocked}.`);
      }
      if (review?.adopted === false) {
        // A marker written by the replaced session cannot answer this review.
        clearCompletion(runtime.complete);
      }
      writeAction(this.paths.coordRoot, runtime.action, order);
      const preparedDigest = sha256OfFile(runtime.action);
      appendJournal(
        this.paths,
        {
          type: "action-prepared",
          agent,
          actionId: order.actionId,
          details: {
            requiredPath: order.requiredPath,
            submissionMode: order.submissionMode,
            ...(order.responsePath === null ? {} : { responsePath: order.responsePath }),
            ...(order.publishPath === undefined ? {} : { publishPath: order.publishPath }),
            ...(review === undefined ? {} : { eventId: `action-prepared:${order.actionId}` }),
            actionDigest: preparedDigest
          }
        },
        this.now()
      );
      return replaceCursor(
        current,
        agent,
        {
          stepId,
          evidenceId: order.evidenceId,
          actionId: order.actionId,
          submissionMode: order.submissionMode,
          actionDigest: preparedDigest,
          status: "ordered",
          attempt: cursor.attempt + 1,
          submissionSha: null,
          outstanding: []
        },
        this.now()
      );
    });
    return this.maybeLifecycleNudge(start, next, agent, order.actionId, "initial");
  }

  private reviewAssignment(cursors: CursorsState, agent: string, actionId: string): FinalReviewAssignment | null {
    const assignment = cursors.finalReview?.assignment;
    return assignment?.agent === agent && assignment.actionId === actionId ? assignment : null;
  }

  /**
   * Why a final review may not reach this agent's terminal, or null. Only the
   * session confirmed for it may receive it, and the first copy only while that
   * session is unused. A ready receipt, hold release or owner send is no
   * substitute. Corrections follow the ordinary rules within that session.
   */
  private reviewSendProblem(cursors: CursorsState, agent: string, actionId: string): string | null {
    const review = this.reviewAssignment(cursors, agent, actionId);
    if (review === null) return null;
    const entry = readAgentLifecycle(this.paths).agents[agent];
    if (agent === "antigravity") {
      const { restart } = review;
      const launch = entry?.reviewLaunch;
      if (!restart || restart.exited || !launch?.started || launch.token !== restart.token) return "its new CLI has not reported startup for this launch";
      if (launch.usedBeforeSend) return "its new session was used before coord could give it the review";
      if (review.sessionId === null && !restart.firstSend && !launch.sessionId && entry.sessionId === restart.sessionId) return null;
      if (launch.sessionId !== review.sessionId) return "its new conversation has not been confirmed for this launch";
    }
    if (review.sessionId === null) return "no new session is confirmed for it yet";
    if (entry?.sessionId !== review.sessionId) return "its CLI is no longer the session confirmed for this review";
    const unsent = entry.action?.actionId !== actionId || entry.action.delivery === "ordered";
    return !unsent || (cursors.agents[agent]?.outstanding.length ?? 0) > 0 || sessionUnused(entry) ? null
      : "its new session was used before coord sent the review; it may already be working on it";
  }

  /**
   * Why the reviewer's terminal is not the one its session was confirmed in, or
   * null. A replacement can show here before its CLI reports a session of its own.
   */
  private async reviewTerminalProblem(start: StartState, review: FinalReviewAssignment): Promise<string | null> {
    const pane = await this.terminal?.identifyPane?.(this.terminal.target(start.issue, review.agent));
    if (review.agent === "antigravity" && (!pane || !review.restart || pane.panePid === review.restart.panePid)) {
      return "its new terminal process cannot be confirmed";
    }
    return pane === undefined ? null : pane === null ? "its terminal cannot be identified" : pane.dead ? "its CLI has exited"
      : reviewPaneReplaced(pane, review.restart) ? "its terminal window was replaced" : null;
  }

  /** Save why the reviewer cannot have its order yet. Status shows the owner's options. */
  private reviewWait(start: StartState, cursors: CursorsState, reason: string | null, unidentifiedSince?: string): CursorsState {
    const assignment = cursors.finalReview?.assignment;
    if (assignment == null || (assignment.waiting === reason && assignment.unidentifiedSince === unidentifiedSince)) return cursors;
    const next = this.mutate(cursors, (current) => patchAssignment(current, { waiting: reason, unidentifiedSince }));
    if (reason !== null && reason !== assignment.waiting) this.log(`[WAIT] Issue ${start.issue}: the final review by ${assignment.agent} is waiting: ${reason}. ` +
      `To stop waiting: ${issueCommand("skip-final-review", start.issue, start.coordRoot)}`);
    return next;
  }

  /**
   * Reserve one review before touching its reviewer's terminal. No action file
   * exists until the new session is confirmed, so a reread, `coord next` or
   * owner reminder cannot hand the review to the old one.
   */
  private reserveReview(start: StartState, cursors: CursorsState, agent: string, round: number | null): CursorsState {
    cursors = this.retireActions(cursors);
    const owed = nextFinalReview(start, cursors);
    if (owed?.type !== "review" || owed.agent !== agent || owed.round !== round) return cursors;
    const runtime = agentRuntimePaths(this.paths, agent);
    const { passedOver } = selectFinalReviewer(start, cursors, finalAuthority(cursors)!.author);
    const actionId = this.actionId();
    const at = this.now();
    const next = this.mutate(cursors, (current) => {
      clearCompletion(runtime.complete);
      if (existsSync(runtime.action)) unlinkSync(runtime.action);
      appendJournal(this.paths, { type: "final-review-assigned", agent, actionId, details: { round: owed.round,
        targetSha: owed.pin, passedOver, eventId: `final-review-assigned:${actionId}` } }, at);
      const prior = current.actionSafety[agent];
      return replaceCursor({ ...current,
        finalReview: { ...current.finalReview!, assignment: { actionId, agent, round: owed.round, targetSha: owed.pin,
          reservedAt: at, restart: null, sessionId: null, lostSessionId: null, waiting: null } },
        actionSafety: { ...current.actionSafety, [agent]: {
          // An earlier send that was never confirmed must be followed by a finished turn.
          actionId, sends: 0, lastSendAt: prior?.reserved ? prior.lastSendAt : null, reserved: false, deferrals: [], holdGeneration: 0,
          observationChecks: 0, nextObservationAt: null, activityAt: at, resource: emptyResourceObservation()
        } }
      }, agent, { stepId: "R6.final-review", evidenceId: STEP_DEFINITIONS["R6.final-review"].evidenceId, actionId,
        submissionMode: "git", actionDigest: null, status: "idle", submissionSha: null, outstanding: [] }, at);
    });
    this.log(`Issue ${start.issue}: ${agent} will review the whole change at ${owed.pin.slice(0, 12)} in a new session (review ${owed.round}).` +
      passedOver.map((entry) => ` ${entry.agent} was passed over: ${entry.reason}.`).join(""));
    return next;
  }

  /**
   * Take the reviewer from its old session to a proven new one, then publish the
   * reserved review. Each launch is saved first and reconciled from the pane and
   * lifecycle after a stop, so a restart is never repeated on a guess. A review
   * whose session exited resumes through the same proof.
   */
  private async superviseReview(start: StartState, cursors: CursorsState): Promise<CursorsState> {
    const assignment = cursors.finalReview?.assignment;
    const cursor = assignment == null ? undefined : cursors.agents[assignment.agent];
    if (assignment == null || cursor?.actionId !== assignment.actionId) return cursors;
    const { agent, actionId, restart } = assignment;
    const runtime = agentRuntimePaths(this.paths, agent);
    const published = cursor.status !== "idle";
    // Submitted work outranks recovering the session that submitted it.
    if (published && readCompletion(runtime.complete).status !== "missing") return cursors;
    const { terminal } = this;
    const evidence = (kind: string): string => `${actionId}:${kind}:${restart?.token ?? assignment.sessionId}`;
    const exited = (state: CursorsState): CursorsState => this.hold(state, agent, "harness-gone", evidence("exit"), undefined, lostReviewSession(assignment));
    const again = issueCommand(`restart-action --agent ${agent}`, start.issue, start.coordRoot);
    cursors = this.ensureActionSafety(cursors, agent, actionId);
    const safety = cursors.actionSafety[agent]!;
    // What coord cannot settle alone needs the owner if it lasts. `from` is when this gap began; a hold release restarts its clock.
    const waitThenAsk = (state: CursorsState, kind: string, reason: string, from: string, since = from): CursorsState => {
      state = this.reviewWait(start, state, reason, from);
      const elapsed = Date.parse(this.now()) - Math.max(...[from, since, safety.activityAt].map(Date.parse));
      return elapsed >= REVIEW_SESSION_WAIT_MS ? this.hold(state, agent, "unobservable", evidence(kind)) : state;
    };
    if (published && assignment.sessionId !== null) {
      const pane = await terminal?.identifyPane?.(terminal.target(start.issue, agent));
      this.authority(cursors);
      if (pane?.dead) return exited(cursors);
      if (pane === null || (agent === "antigravity" && !pane)) {
        return waitThenAsk(cursors, "pane", "its terminal cannot be identified, so coord cannot tell whether its CLI is still running",
          assignment.unidentifiedSince ?? this.now());
      }
      // Nothing more can be sent to another window or session, for example after the whole terminal was lost.
      if (pane !== undefined && (reviewPaneReplaced(pane, restart) ||
          (agent === "antigravity" && (!restart || pane.panePid === restart.panePid)))) {
        return this.reviewWait(start, cursors, `its terminal window was replaced; begin this review again with ${again}`);
      }
      const running = readAgentLifecycle(this.paths).agents[agent]?.sessionId ?? null;
      return this.reviewWait(start, cursors, running === null || running === assignment.sessionId ? null
        : `its CLI is no longer the session confirmed for this review; begin this review again with ${again}`);
    }
    const publish = async (state: CursorsState, adopted: boolean): Promise<CursorsState> => {
      try {
        return await this.prepareAction(start, state, agent, "R6.final-review", assignment.round, { actionId, adopted });
      } catch (error) {
        if (error instanceof StateConflictError) throw error;
        this.authority(state);
        return this.reviewWait(start, state, `its material is not available yet: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    const written = !published && existsSync(runtime.action) && readAction(runtime.action).actionId === actionId;
    if (written && assignment.sessionId !== null) {
      return publish(cursors, true);
    }

    // What coord cannot identify it never replaces, so a lasting gap needs the owner. A reviewer
    // still at work is seen, so its wait has no limit, and one failed look after that starts a new gap.
    const unidentified = (state: CursorsState, kind: string, reason: string): CursorsState => waitThenAsk(state, kind, reason,
      assignment.unidentifiedSince ?? (assignment.waiting === null ? assignment.reservedAt : this.now()), restart?.startedAt);
    const config = start.agents.find((candidate) => candidate.id === agent);
    if (config === undefined || !terminal?.identifyPane || !terminal.restartPane) {
      return unidentified(cursors, "terminal", "coord has no terminal in which to start its new session");
    }
    const lifecycle = (): AgentLifecycleEntry | undefined => readAgentLifecycle(this.paths).agents[agent];
    // Releasing a hold resets this clock; it is also the owner's permission for one more launch.
    const releasedSinceLaunch = restart === null || Date.parse(safety.activityAt) > Date.parse(restart.startedAt);
    const pane = await terminal.identifyPane(terminal.target(start.issue, agent));
    this.authority(cursors);
    if (pane === null) {
      return unidentified(cursors, "pane", "its terminal cannot be identified, and coord will not replace a process it cannot see");
    }
    if (restart !== null && (pane.paneId !== restart.paneId || pane.windowId !== restart.windowId)) {
      return this.reviewWait(start, cursors, "its terminal window was replaced during the restart; begin this review again with " + again);
    }
    if (assignment.sessionId !== null) {
      if (pane.dead) return exited(cursors);
      const blocked = this.reviewSendProblem(cursors, agent, actionId);
      return blocked === null ? publish(cursors, false) : this.reviewWait(start, cursors, blocked);
    }

    // Still the process seen before the launch, so the launch never happened.
    const original = restart !== null && pane.panePid === restart.panePid && pane.token !== restart.token;
    if (agent === "antigravity" && restart && !original) {
      if (pane.dead && !restart.exited) return exited(cursors);
      if (!pane.dead && restart.exited) return this.reviewWait(start, cursors, "its exited CLI was replaced; begin again with " + again);
    }
    if (pane.dead && !original && !releasedSinceLaunch && !restart?.exited) return this.hold(cursors, agent, "harness-gone", evidence("exit"));
    // The terminal refused the last launch. Each attempt is saved, so make at most one a minute.
    if (original && assignment.unidentifiedSince !== undefined && !releasedSinceLaunch &&
      Date.parse(this.now()) - Date.parse(restart.startedAt) < OBSERVATION_INTERVAL_MS) return cursors;
    // A review whose session exited replaces only a dead process, never the one that followed it.
    if (pane.dead || (assignment.lostSessionId === null && (restart === null || original))) {
      const replaced = lifecycle()?.sessionId ?? assignment.lostSessionId;
      if (replaced === null) {
        return unidentified(cursors, "session", "its CLI has not reported which session is running; check its hook setup");
      }
      const problem = (): string | null => {
        if (pane.dead) return null;
        const entry = lifecycle();
        if (entry?.sessionId !== replaced) return "its session changed while coord was checking it";
        // No finished turn on record proves nothing either, even in a session that looks unused.
        const { turnEndedAt } = entry.idleEvidence;
        if (safety.lastSendAt !== null && (turnEndedAt === null || Date.parse(turnEndedAt) <= Date.parse(safety.lastSendAt))) {
          return "an earlier message to it was never confirmed";
        }
        return sessionReplacementProblem(entry, cursor.lastAcceptedActionId ?? null);
      };
      const finished = lifecycle()?.action;
      if (finished != null && finished.workflowCompleteAt === null && finished.actionId === cursor.lastAcceptedActionId) {
        // Coord stopped between accepting that work and recording it here.
        markActionWorkflowComplete(this.paths, agent, finished.actionId, this.now());
      }
      const blocked = problem();
      if (blocked !== null) return this.reviewWait(start, cursors, blocked);
      try { checkLaunchPins([config.root], this.launchEnv); }
      catch (error) { return this.reviewWait(start, cursors, error instanceof Error ? error.message : String(error)); }
      const token = randomUUID();
      let attempted = false;
      const outcome = await terminal.restartPane(start.issue, config, pane, token, () => {
        this.authority(cursors);
        const raced = problem();
        if (raced !== null) throw new StateConflictError(`The reviewer is no longer idle: ${raced}.`);
        cursors = this.mutate(cursors, (current) => {
          const event = appendJournal(this.paths, { type: "final-review-restarted", agent, actionId, details: {
            round: assignment.round, replacedSessionId: replaced, paneWasDead: pane.dead, eventId: `final-review-restarted:${token}` } }, this.now());
          return patchAssignment(current, { restart: { token, sessionId: replaced, windowId: pane.windowId, paneId: pane.paneId,
            panePid: pane.panePid, startedAt: event.at } });
        });
        attempted = true;
      }, runtime.terminalLogs);
      this.authority(cursors);
      if (outcome.status === "restarted") {
        return this.reviewWait(start, cursors, "its CLI was restarted and has not reported its new session yet", this.now());
      }
      return attempted ? waitThenAsk(cursors, "restart", outcome.reason, original ? assignment.unidentifiedSince ?? this.now() : this.now())
        : this.reviewWait(start, cursors, outcome.reason);
    }

    const entry = lifecycle();
    const agy = agent === "antigravity";
    if (agy) {
      const launch = entry?.reviewLaunch;
      if (!restart || reviewPaneReplaced(pane, restart) || pane.panePid === restart.panePid ||
          launch?.token !== restart.token || !launch.started || (launch.sessionId && entry?.sessionId !== launch.sessionId)) {
        return unidentified(cursors, "startup", "its new Antigravity process has not confirmed startup for this launch");
      }
      if (launch.usedBeforeSend) {
        return this.reviewWait(start, cursors, "its new session was used before coord could give it the review; begin again with " + again);
      }
      if (launch.sessionId === null) {
        // Antigravity creates the conversation on first input. A stop after the
        // action write adopts the same order, and never spends the launch twice.
        if (written) return publish(cursors, true);
        if (restart.firstSend) return waitThenAsk(cursors, "conversation",
          "the review prompt was attempted and its conversation ID is still unavailable", restart.firstSend.at);
        cursors = this.reviewWait(start, cursors, null);
        return published ? cursors : publish(cursors, false);
      }
    }
    const previous = [assignment.lostSessionId, restart?.sessionId ?? null].filter((id): id is string => id !== null);
    const changed = entry !== undefined && entry.sessionId !== null && !previous.includes(entry.sessionId) &&
      previous.every((id) => entry.retiredSessionIds.includes(id));
    if (!changed) {
      return unidentified(cursors, "session", "its CLI was restarted and has not reported its new session yet");
    }
    if (!(agy && restart?.firstSend) && !sessionUnused(entry)) {
      return this.reviewWait(start, cursors, "its new session was used before coord could give it the review; begin again with " + again);
    }
    cursors = this.mutate(cursors, (current) =>
      patchAssignment(current, { sessionId: entry.sessionId, lostSessionId: null, waiting: null, unidentifiedSince: undefined }));
    return published ? cursors : publish(cursors, written);
  }

  /** Refresh bound paths on an in-flight implement/revise order after extractor upgrades. */
  private async rewriteOrderedAction(
    start: StartState,
    cursors: CursorsState,
    agent: string,
    actionId: string
  ): Promise<CursorsState> {
    const cursor = cursors.agents[agent];
    if (cursor === undefined || cursor.stepId === null) return cursors;
    const runtime = agentRuntimePaths(this.paths, agent);
    if (!existsSync(runtime.action)) return cursors;
    const previous = readAction(runtime.action).body;
    const round = roundForStep(cursor.stepId, cursors.issueCursor.round);
    let prepared: Awaited<ReturnType<CoordinatorRunLoop["prepareInputs"]>>;
    try { prepared = await this.prepareInputs(start, cursors, cursor.stepId, round); }
    catch (error) {
      if (cursor.stepId !== "R6.final-review" || error instanceof StateConflictError) throw error;
      // The published order still names complete, verified material; refresh it on a later tick.
      this.verbose(`could not refresh the final review for ${agent}: ${error instanceof Error ? error.message : String(error)}`);
      return cursors;
    }
    this.authority(cursors);
    const { approvedPaths, changeScope, materialized } = prepared;
    const order = buildOrder(
      this.paths,
      start,
      cursors,
      agent,
      cursor.stepId,
      round,
      actionId,
      cursor.outstanding,
      approvedPaths,
      changeScope,
      materialized
    );
    writeAction(this.paths.coordRoot, runtime.action, order);
    if (readAction(runtime.action).body !== previous) {
      this.verbose(`refreshed ${agent} action ${actionId} with current approved paths`);
    }
    return cursors;
  }

  /**
   * Record one delivery refusal with a machine-readable code. The line reaches
   * normal stdout when the workflow is actually waiting on this agent.
   * Already-seen codes stay silent in the journal; a continuing scrollback
   * wait gets a bounded console reminder.
   */
  private journalDeferral(
    start: StartState,
    cursors: CursorsState,
    agent: string,
    actionId: string,
    actionDigest: string,
    layer: "scrape",
    code: string,
    human: string,
    detail?: string
  ): CursorsState {
    cursors = this.ensureActionSafety(cursors, agent, actionId);
    const scrollback = layer === "scrape" && code === "owner-typing";
    if (!scrollback) cursors = this.clearScrollbackWait(cursors, agent);
    const safety = cursors.actionSafety[agent]!;
    if (!scrollback && safety.deferrals.includes(code)) return cursors;
    const unknown = !Object.hasOwn(DEFERRAL_RATIONALE, code);
    const unknownCount = safety.deferrals.filter((key) => !Object.hasOwn(DEFERRAL_RATIONALE, key)).length;
    // Keep distinct unexpected diagnostics, then emit one explicit overflow row.
    const key = unknown && unknownCount >= UNKNOWN_DEFERRAL_LIMIT ? "unrecognized-overflow" : code;
    const recorded = safety.deferrals.includes(key);
    const entry = readAgentLifecycle(this.paths).agents[agent];
    // The workflow is blocked on this delivery only while the action is out and
    // unanswered. A deferral for an agent that is verifying or waiting on a peer
    // is background detail, so it belongs in the journal but not on stdout.
    const delivered = entry?.action?.actionId === actionId &&
      (entry.action.delivery === "accepted" || entry.action.workflowCompleteAt !== null);
    const gateWaiting = cursors.agents[agent]?.status === "ordered" && !delivered;
    const now = this.now();
    const remind = scrollback && gateWaiting && cursors.activeRoster.includes(agent) &&
      !cursors.paused && !cursors.completed && !cursors.abandoned &&
      (safety.scrollbackWait === undefined || Date.parse(now) - Date.parse(safety.scrollbackWait.lastReminderAt) >= SCROLLBACK_REMINDER_MS);
    if (recorded && !remind) return cursors;
    if (scrollback) human = scrollbackWaitMessage(agent);
    const next = this.mutate(cursors, (current) => {
      if (!recorded) appendJournal(
        this.paths,
        {
          type: "nudge-deferred",
          agent,
          actionId,
          details: {
            eventId: `deferral:${start.issueSessionId}:${agent}:${actionId}:${key}`,
            layer,
            code,
            ...(key === "unrecognized-overflow" ? { furtherUnknownCodesSuppressed: true } : {}),
            human,
            ...(detail === undefined ? {} : { detail }),
            gateWaiting,
            actionDigest,
            hooks: { health: entry?.health ?? "unknown" }
          }
        },
        now
      );
      return { ...current, actionSafety: { ...current.actionSafety, [agent]: {
        ...safety, deferrals: recorded ? safety.deferrals : [...safety.deferrals, key],
        ...(remind ? { scrollbackWait: {
          observedAt: safety.scrollbackWait?.observedAt ?? now, lastReminderAt: now
        } } : {})
      } } };
    });
    const message = delivered
      ? `Issue ${start.issue}: ${agent} is working; the action was accepted; no reminder needed`
      : `[WAIT] Issue ${start.issue}: waiting to send to ${agent}; ${human}`;
    this.verbose(`Delivery diagnostic: ${code}${detail === undefined ? "" : ` (${detail})`}`);
    if (scrollback ? remind : gateWaiting) this.log(message);
    else this.verbose(message);
    return next;
  }

  /**
   * Send the current action when it is unsent and authorized: the agent is
   * ready, has never had an action accepted (JOIN), started a fresh session, or
   * had a hold released since the last send. No hook execution state takes part.
   */
  private async maybeLifecycleNudge(
    start: StartState,
    cursors: CursorsState,
    agent: string,
    actionId: string,
    reason: "initial" | "idle" | "reissue" = "idle"
  ): Promise<CursorsState> {
    const runtime = agentRuntimePaths(this.paths, agent);
    const config = start.agents.find((candidate) => candidate.id === agent);
    if (config === undefined || !existsSync(runtime.action)) return cursors;
    if (config.delivery !== "nudge" && config.delivery !== "both") {
      orderAgentAction(this.paths, agent, actionId, sha256OfFile(runtime.action), this.now());
      return this.ensureActionSafety(cursors, agent, actionId);
    }
    if (reason === "idle") {
      cursors = await this.rewriteOrderedAction(start, cursors, agent, actionId);
    }
    const actionDigest = sha256OfFile(runtime.action);
    orderAgentAction(this.paths, agent, actionId, actionDigest, this.now());
    cursors = this.ensureActionSafety(cursors, agent, actionId);
    const holdGeneration = cursors.actionSafety[agent]!.holdGeneration;
    const entry = readAgentLifecycle(this.paths).agents[agent];
    const action = entry?.action;
    if (entry === undefined || action?.actionId !== actionId || action.actionDigest !== actionDigest) return cursors;
    const released = action.sentHoldGeneration !== null && action.sentHoldGeneration !== holdGeneration;
    const restart = agyRestart(this.reviewAssignment(cursors, agent, actionId));
    const first = restart && !restart.firstSend && entry.reviewLaunch?.token === restart.token && entry.reviewLaunch.started;
    if (action.delivery !== "ordered" && !released && !first) return cursors;
    const authorized = first || entry.ready !== null || entry.freshSession || released ||
      cursors.agents[agent]?.lastAcceptedActionId == null;
    if (!authorized) {
      this.verbose(`${agent}: action ${actionId} is published; waiting for its ready file before sending`);
      return cursors;
    }
    return this.deliver(start, cursors, agent, actionId, actionDigest, reason);
  }

  /** Busy-evidence fingerprint: transcript growth, tool hooks and pane repaint. */
  private transcriptStamp(agent: string, sessionId: string | null): string {
    if ((agent !== "claude" && agent !== "codex") || sessionId === null) return "none";
    const root = this.transcriptRoots[agent];
    try {
      const path = root == null ? null : locateTranscript(agent, root, sessionId);
      if (path === null) return "none";
      const stat = statSync(path);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return "none";
    }
  }

  /** Read-only metadata, including repeated edits to an already dirty file.
   * A partial/error observation is null, never evidence of a quiet clone. */
  private async cloneActivityStamp(start: StartState, agent: string): Promise<string | null> {
    const root = start.agents.find((entry) => entry.id === agent)?.root;
    if (root === undefined) return "none";
    try {
      try { await lstat(join(root, ".git")); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
        throw error;
      }
      const inspect = async (args: string[]): Promise<string> => {
        const result = await this.processRunner(["git", ...args], root, { timeoutMs: 5_000 });
        // runArgv retains only 32 KiB when bounded. Never parse its tail as a full list.
        if (result.exitCode !== 0 || Buffer.byteLength(result.stdout) >= 32 * 1024) throw new Error("Git activity observation failed or exceeded its output limit");
        return result.stdout;
      };
      const [listed, index] = await Promise.all([
        // A large clean repository must not exhaust the observation budget.
        inspect(["ls-files", "-z", "--modified", "--others", "--exclude-standard"]),
        inspect(["rev-parse", "--path-format=absolute", "--git-path", "index"])
      ]);
      if ((listed !== "" && !listed.endsWith("\0")) || index.trim() === "") throw new Error("incomplete Git activity observation");
      const files = [...new Set(listed.split("\0").filter((path) => path !== "" && !/^(?:\.coord|\.git|\.codex)\//.test(path)))].sort();
      if (files.length > 4_096) throw new Error("Git activity observation exceeded its file limit");
      const metadata = async (path: string): Promise<string> => {
        try {
          const stat = await lstat(path);
          return `${stat.mode}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return "gone";
          throw error;
        }
      };
      const records: string[] = [];
      const deadline = Date.now() + 5_000;
      for (const file of files) {
        if (Date.now() > deadline) throw new Error("file metadata observation exceeded its time limit");
        const path = containedPath(root, file);
        // A tracked symlink is observed with lstat, never followed into another tree.
        assertNoSymlink(root, dirname(path));
        records.push(file, await metadata(path));
      }
      records.push("index", index.trim(), await metadata(index.trim()));
      return sha256(JSON.stringify(records));
    } catch (error) {
      this.verbose(`${agent}: clone activity unavailable: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Stall watchdog for an agent that owes work. Once a minute it compares
   * transcript, clone/index, tool-hook and pane activity. A quiet minute earns one resend;
   * still quiet after that, one `[WAIT]` line. Hook silence alone never counts
   * as quiet, because the pane and transcript must also be static.
   */
  private async watchOwedWork(start: StartState, cursors: CursorsState, agent: string, actionId: string): Promise<CursorsState> {
    if (this.terminal === null) return cursors;
    let entry = readAgentLifecycle(this.paths).agents[agent];
    const action = entry?.action;
    if (entry === undefined || action == null || action.actionId !== actionId || action.workflowCompleteAt !== null) return cursors;
    const now = this.now();
    if (action.watch !== null && Date.parse(now) - Date.parse(action.watch.checkedAt) < OBSERVATION_INTERVAL_MS) return cursors;
    const text = await this.terminal.capturePane(this.terminal.target(start.issue, agent)).catch((error) => {
      this.verbose(`Issue ${start.issue}: ${agent} stall watchdog could not read the pane: ${error}`);
      return null;
    });
    this.authority(cursors);
    // Count failed or blank observations toward the interval, never toward quiet time.
    if (text === null || text.trim() === "") {
      updateActionWatch(this.paths, agent, actionId, action.actionDigest,
        { watch: { checkedAt: now, quietSince: now, fingerprint: `unavailable:${now}` } }, now);
      return cursors;
    }
    const cloneStamp = await this.cloneActivityStamp(start, agent);
    this.authority(cursors);
    // Hooks can arrive while Git/filesystem observation is in flight.
    entry = readAgentLifecycle(this.paths).agents[agent];
    if (entry?.action?.actionId !== actionId || entry.action.actionDigest !== action.actionDigest || entry.action.workflowCompleteAt !== null) return cursors;
    if (cloneStamp === null) {
      if (!action.watch?.fingerprint.startsWith("unavailable:")) {
        this.log(`[WARN] Issue ${start.issue}: ${agent} clone activity could not be fully observed; stall detection deferred.`);
      }
      updateActionWatch(this.paths, agent, actionId, action.actionDigest,
        { watch: { checkedAt: now, quietSince: now, fingerprint: `unavailable:${now}` } }, now);
      return cursors;
    }
    // Raw terminal logs also include owner drafts/footer repaint, so they cannot
    // establish activity. Keep the existing normalized pane/transcript evidence.
    const busy = paneHasBusyIndicator(text, agent);
    const fingerprint = sha256(JSON.stringify([this.transcriptStamp(agent, entry.sessionId), cloneStamp,
      entry.toolActivity.sequence, paneActivityDigest(text), busy]));
    const previous = action.watch;
    const quiet = previous !== null && previous.fingerprint === fingerprint && entry.toolActivity.pending === 0;
    const quietSince = quiet ? previous.quietSince : now;
    updateActionWatch(this.paths, agent, actionId, action.actionDigest, { watch: { checkedAt: now, quietSince, fingerprint } }, now);
    if (!quiet) return cursors;
    // A silent live tool can leave static chrome; give it five quiet minutes.
    // Persist the unchanged baseline so frozen chrome cannot suppress recovery forever.
    if (busy && Date.parse(now) - Date.parse(quietSince) < 5 * OBSERVATION_INTERVAL_MS) return cursors;
    // Frozen busy chrome eventually reports WAIT without typing into an unsafe
    // running turn. Once idle, the ordinary single-resend path remains available.
    // Grok acknowledges nothing until its ready receipt, so silence cannot show
    // whether it already has the action: report a wait and never send it twice.
    const firstSend = agyRestart(this.reviewAssignment(cursors, agent, actionId))?.firstSend;
    if (action.resentAt === null && !busy && !isGrokSeat(agent) && firstSend?.digest !== action.actionDigest) {
      this.verbose(`${agent}: quiet for a minute while owing action ${actionId}; resending once`);
      return this.deliver(start, cursors, agent, actionId, action.actionDigest, "resend");
    }
    if (action.waitReportedAt !== null) return cursors;
    const minutes = Math.max(1, Math.round((Date.parse(now) - Date.parse(quietSince)) / 60_000));
    updateActionWatch(this.paths, agent, actionId, action.actionDigest, { waitReportedAt: now }, now);
    appendJournal(this.paths, { type: "nudge-deferred", agent, actionId, details: {
      eventId: `stalled:${start.issueSessionId}:${agent}:${actionId}:${action.actionDigest}`, code: "stalled",
      actionDigest: action.actionDigest, quietSince } }, now);
    this.log(`[WAIT] Issue ${start.issue}: ${agent} owes action ${actionId} and has been quiet for ${minutes} min; inspect its terminal.`);
    return cursors;
  }

  private accept(start: StartState, cursors: CursorsState, decision: Extract<MachineDecision, { type: "accept-submission" }>): CursorsState {
    const cursor = cursors.agents[decision.agent];
    if (cursor === undefined || cursor.stepId === null || cursor.actionId === null) return cursors;
    const round = roundForStep(cursor.stepId, cursors.issueCursor.round);
    if (cursor.stepId === "R6.final-review" || cursor.stepId === "R6.final-fix") {
      // Only the evidence owed next may extend the reviewed product line.
      const owed = nextFinalReview(start, cursors);
      const type = cursor.stepId === "R6.final-review" ? "review" : "fix";
      if (owed?.type !== type || owed.agent !== decision.agent || owed.round !== round ||
        (type === "review" ? cursors.finalReview?.assignment?.actionId !== cursor.actionId || decision.finalReview?.reviewedSha !== owed.pin
          : decision.finalFix?.parentSha !== owed.pin)) return cursors;
    }
    const path = STEP_DEFINITIONS[cursor.stepId].requiredPath(start.issue, decision.agent, round);
    if (cursor.stepId === "R1.join") {
      const clone = start.agents.find((agent) => agent.id === decision.agent)?.root;
      const policy = clone === undefined ? null : containmentPolicy(clone, decision.agent);
      const coverage = containmentCoverage(readAgentLifecycle(this.paths).agents[decision.agent], policy?.binding ?? null);
      appendJournal(this.paths, { type: "agent-lifecycle", agent: decision.agent, actionId: cursor.actionId,
        details: { kind: "containment-coverage", ...coverage, eventId: `containment-join:${cursor.actionId}` } }, this.now());
      if (coverage.hook !== "active") this.log(`WARNING: ${decision.agent} containment hook=${coverage.hook} shim=${coverage.shim}. ` +
        (coverage.shim !== "active" ? "No verified containment layer. " : "Only PATH shim coverage observed. ") +
        "Check native hook support/trust and run the probes in the actual harness shell tool.\n");
    }
    const accepted: AcceptedSubmission = {
      stepId: cursor.stepId,
      agent: decision.agent,
      round,
      submissionSha: decision.submissionSha,
      path,
      acceptedAt: this.now(),
      ...(decision.checkProposal === undefined ? {} : { checkProposal: decision.checkProposal }),
      ...(decision.policyDigest === undefined ? {} : { policyDigest: decision.policyDigest }),
      ...(decision.productPin === undefined ? {} : { productPin: decision.productPin }),
      ...(decision.disposition === undefined ? {} : { disposition: decision.disposition }),
      ...(decision.approvedPaths === undefined ? {} : { approvedPaths: [...decision.approvedPaths] }),
      ...(decision.choice === undefined ? {} : { choice: decision.choice }),
      ...(decision.followUp === undefined ? {} : { followUp: decision.followUp }),
      ...(decision.finalReview === undefined ? {} : { finalReview: decision.finalReview }),
      ...(decision.finalFix === undefined ? {} : { finalFix: decision.finalFix }),
      ...(decision.checkResults === undefined
        ? {}
        : { checkResults: decision.checkResults.map((result) => ({ ...result, argv: [...result.argv] })) })
    };
    const withoutPrior = cursors.accepted.filter(
      (item) => !(item.stepId === accepted.stepId && item.agent === accepted.agent && item.round === accepted.round)
    );
    const next = this.mutate(cursors, (current) => {
      appendJournal(
        this.paths,
        {
          type: "verify-result",
          agent: decision.agent,
          actionId: cursor.actionId as string,
          submissionSha: decision.submissionSha,
          details: { ok: true, ...(accepted.stepId === "R3.plan-revise" ? { eventId: cursor.actionId } : {}) }
        },
        this.now()
      );
      if (accepted.finalReview !== undefined) {
        appendJournal(this.paths, { type: "final-review-accepted", agent: decision.agent, actionId: cursor.actionId as string,
          submissionSha: decision.submissionSha, details: { eventId: `final-review-accepted:${decision.submissionSha}`, round,
            reviewedSha: accepted.finalReview.reviewedSha, verdict: accepted.finalReview.verdict,
            findings: accepted.finalReview.findings.map(({ id, severity }) => ({ id, severity })) } }, this.now());
      }
      if (accepted.finalFix !== undefined) {
        appendJournal(this.paths, { type: "final-fix-accepted", agent: decision.agent, actionId: cursor.actionId as string,
          submissionSha: decision.submissionSha, details: { eventId: `final-fix-accepted:${decision.submissionSha}`, round,
            reviewedSha: accepted.finalFix.parentSha, productPin: accepted.productPin,
            reviewSubmissionSha: accepted.finalFix.reviewSubmissionSha,
            dispositions: accepted.finalFix.dispositions.map(({ id, disposition }) => ({ id, disposition })) } }, this.now());
      }
      const publication =
        accepted.stepId === "R7.finalize" && accepted.productPin !== undefined
          ? {
              status: "pending" as const,
              finalSha: accepted.productPin,
              branch: `${start.branchTemplate
                .replaceAll("{issue}", String(start.issue))
                .replaceAll("{agent}", decision.agent)}-final`,
              url: null,
              error: null,
              attempts: current.publication.attempts
            }
          : current.publication;
      if (publication.status === "pending") {
        appendJournal(
          this.paths,
          {
            type: "publication-pending",
            agent: decision.agent,
            actionId: cursor.actionId as string,
            details: { finalSha: publication.finalSha, branch: publication.branch }
          },
          this.now()
        );
      }
      return cursorsStateSchema.parse({
        ...current,
        publication,
        agents: {
          ...current.agents,
          [decision.agent]: {
            ...cursor,
            lastAcceptedActionId: cursor.actionId,
            actionId: null,
            submissionMode: null,
            actionDigest: null,
            status: "waiting-peer",
            submissionSha: null,
            outstanding: [],
            updatedAt: this.now()
          }
        },
        accepted: [...withoutPrior, accepted],
        ...(accepted.finalReview === undefined || current.finalReview === undefined ? {}
          : { finalReview: { ...current.finalReview, assignment: null } }),
        amendmentRetirements: [...(current.amendmentRetirements ?? []), { agent: decision.agent, actionId: cursor.actionId }],
        updatedAt: this.now()
      });
    });
    const completion = markActionWorkflowComplete(this.paths, decision.agent, cursor.actionId, this.now());
    this.acknowledgeRereadPickup(start, decision.agent, cursor.actionId, completion.pickedUpByReread);
    this.log(`[OK] ${decision.agent}: submission validated and accepted (commit ${decision.submissionSha.slice(0, 12)}).`);
    if (completion.clearedDegraded) {
      // The agent published and pushed, so the earlier watchdog warning is
      // disproven. Retract it explicitly rather than leaving it standing.
      appendJournal(
        this.paths,
        {
          type: "agent-observability-recovered",
          agent: decision.agent,
          actionId: cursor.actionId,
          details: { reason: "workflow-complete-after-degraded" }
        },
        this.now()
      );
      this.log(
        `Issue ${start.issue}: ${decision.agent} completed its work; the earlier lifecycle warning is cleared.`
      );
    }
    return next;
  }

  /** Retire runtime orders only; Git work and accepted product pins are untouched. */
  private amendmentTransition(cursors: CursorsState, to: WorkflowStepId, round: number | null): CursorsState {
    const agents = { ...cursors.agents };
    const retirements = [...(cursors.amendmentRetirements ?? [])];
    for (const agent of cursors.activeRoster) {
      const cursor = agents[agent];
      if (cursor === undefined) continue;
      if (cursor.actionId !== null) retirements.push({ agent, actionId: cursor.actionId });
      const accepted = cursors.accepted.some((entry) => entry.agent === agent && entry.stepId === to && entry.round === round);
      agents[agent] = { ...cursor, stepId: to, evidenceId: STEP_DEFINITIONS[to].evidenceId,
        actionId: null, actionDigest: null, submissionMode: null, submissionSha: null,
        status: accepted ? "waiting-peer" : "idle", outstanding: [], updatedAt: this.now() };
    }
    const next = to === "R4.amend-ballot" ? suspendOwnerGuidance(cursors) : resetOwnerGuidance(cursors);
    return cursorsStateSchema.parse({ ...next, agents, amendmentRetirements: retirements,
      issueCursor: { stepId: to, gateId: STEP_DEFINITIONS[to].gateId, round }, updatedAt: this.now() });
  }

  // Reuse the durable amendment cleanup queue for accepted orders too. A
  // restart must see either the submitted files or the persisted acceptance.
  private retireActions(cursors: CursorsState): CursorsState {
    if ((cursors.amendmentRetirements ?? []).length === 0) return cursors;
    return this.mutate(cursors, (current) => {
      for (const retired of current.amendmentRetirements ?? []) {
        const cursor = current.agents[retired.agent];
        // A later owner recovery may already have prepared a different order.
        if (cursor?.actionId == null || cursor.actionId === retired.actionId) {
          const runtime = agentRuntimePaths(this.paths, retired.agent);
          clearCompletion(runtime.complete);
          if (existsSync(runtime.action)) unlinkSync(runtime.action);
        }
        clearAgentResponse(agentResponsePath(this.paths, retired.agent, retired.actionId));
      }
      return cursorsStateSchema.parse({ ...current, amendmentRetirements: [] });
    });
  }

  private beginAmendment(cursors: CursorsState, decision: Extract<MachineDecision, { type: "begin-amendment" }>): CursorsState {
    const source = cursors.issueCursor;
    const sourceStep = source.stepId;
    if (cursors.pendingAmendment != null ||
      (sourceStep !== "R4.implement" && sourceStep !== "R6.revise" && sourceStep !== "R6.final-fix")) return cursors;
    const plans = selectedPlanInputs(cursors).map(({ agent, commitSha, path }) => ({ agent, commitSha, path }));
    if (plans.length === 0) throw new Error("Cannot open an amendment without selected plan evidence.");
    const pending = {
      sequence: (cursors.amendmentSequence ?? 0) + 1,
      request: { agent: decision.agent, commitSha: decision.submissionSha,
        path: STEP_DEFINITIONS[source.stepId].requiredPath(decision.request.issue, decision.agent, source.round) },
      proposal: decision.request, plans, activeRoster: [...cursors.activeRoster],
      resume: { stepId: sourceStep, round: source.round }, requestedAt: this.now()
    };
    const next = this.mutate(cursors, (current) => {
      const event = appendJournal(this.paths, { type: "amendment-requested", agent: decision.agent,
        actionId: decision.request.actionId, submissionSha: decision.submissionSha,
        details: { sequence: pending.sequence, scopeHash: decision.request.scopeHash,
          eventId: `amendment-request:${pending.sequence}:${decision.request.actionId}:${decision.submissionSha}` } }, this.now());
      return this.amendmentTransition(cursorsStateSchema.parse({ ...current,
        agents: { ...current.agents, [decision.agent]: {
          ...current.agents[decision.agent], lastAcceptedActionId: decision.request.actionId
        } },
        pendingAmendment: { ...pending, requestedAt: event.at }, amendmentSequence: pending.sequence }), "R4.amend-ballot", pending.sequence);
    });
    return this.retireActions(next);
  }

  private resolveAmendment(cursors: CursorsState, approved: boolean): CursorsState {
    const pending = cursors.pendingAmendment ?? null;
    if (pending === null) return cursors;
    const batch = publishedBallotBatch(cursors, "R4.amend-ballot", pending.sequence);
    if (batch === null) throw new Error("Cannot resolve an amendment without its published ballot batch.");
    const responses = acceptedResponsesAt(cursors, "R4.amend-ballot", true, pending.sequence);
    const unanimous = responses.every((response) => response.disposition === "approve");
    if (approved !== unanimous) throw new Error("Amendment decision does not match the accepted judgments.");
    const record = { ...pending, outcome: approved ? "approved" : "rejected", evidenceSha: batch.commitSha,
      ballots: responses.map((response) => ({ agent: response.agent, commitSha: batch.commitSha, path: response.path })),
      rationale: responses.filter((response) => response.disposition !== "approve")
        .map((response) => `${response.agent}: ${response.rationale}`).join("; "), decidedAt: this.now() };
    const next = this.mutate(cursors, (current) => {
      const event = appendJournal(this.paths, { type: "amendment-decided", details: {
        sequence: pending.sequence, outcome: record.outcome, evidenceSha: batch.commitSha,
        eventId: `amendment-decision:${pending.sequence}:${batch.commitSha}`
      } }, this.now());
      return this.amendmentTransition(cursorsStateSchema.parse({ ...current,
        pendingAmendment: null, amendments: [...(current.amendments ?? []), { ...record, decidedAt: event.at }] }), pending.resume.stepId, pending.resume.round);
    });
    return this.retireActions(next);
  }

  private async reissue(
    start: StartState,
    cursors: CursorsState,
    agent: string,
    outstanding: readonly string[],
    correction?: FinalCheckCorrection
  ): Promise<CursorsState> {
    const cursor = cursors.agents[agent];
    if (cursor === undefined || cursor.stepId === null || cursor.actionId === null) return cursors;
    this.log(correction?.baselineFailed
      ? `[WARN] ${agent}: the starting commit also failed verification. Compare both logs while the agent reviews the correction.`
      : `[WAIT] ${agent}: submission needs correction; preparing its correction instructions (no owner action needed).`);
    const runtime = agentRuntimePaths(this.paths, agent);
    const actionId = cursor.actionId;
    const stepId = cursor.stepId;
    const round = roundForStep(stepId, cursors.issueCursor.round);
    // A reissue is a rewrite of the same action, and it must carry the same
    // materialized paths. Omitting them here was the worst possible place to
    // lose them: the agent is being asked to correct something, and the retry
    // would arrive with `## Bound input files` gone while the shim still
    // refuses the reads it replaced. The packet is content-addressed, so this
    // resolves to the directory already on disk rather than writing anything.
    let prepared: Awaited<ReturnType<CoordinatorRunLoop["prepareInputs"]>>;
    try { prepared = await this.prepareInputs(start, cursors, stepId, round); }
    catch (error) {
      if (stepId !== "R6.final-review" || error instanceof StateConflictError) throw error;
      // Keep the submission: the next tick checks it again and retries the correction.
      this.authority(cursors);
      return this.reviewWait(start, cursors, `its correction is not available yet: ${error instanceof Error ? error.message : String(error)}`);
    }
    const { approvedPaths, changeScope, materialized } = prepared;
    this.authority(cursors);
    const order = buildOrder(
      this.paths,
      start,
      cursors,
      agent,
      stepId,
      round,
      actionId,
      outstanding,
      approvedPaths,
      changeScope,
      materialized
    );
    // Git artifacts are public; private response validation can contain ballot values.
    const diagnostic = order.submissionMode === "response"
      ? `${outstanding.length} validation finding(s); see its task file.` : outstanding.join("; ");
    this.verbose(`reissued ${agent} action ${actionId}: ${diagnostic}`);
    const next = this.mutate(cursors, (current) => {
      appendJournal(
        this.paths,
        { type: "verify-result", agent, actionId, details: { ok: false, outstanding } },
        this.now()
      );
      clearCompletion(runtime.complete);
      writeAction(this.paths.coordRoot, runtime.action, order);
      const actionDigest = sha256OfFile(runtime.action);
      return replaceCursor(
        correction ? { ...current, finalFailure: correction.failure } : current,
        agent,
        {
          status: "ordered",
          attempt: cursor.attempt + 1,
          submissionSha: null,
          outstanding: [...outstanding],
          submissionMode: order.submissionMode,
          actionDigest
        },
        this.now()
      );
    });
    return this.maybeLifecycleNudge(start, next, agent, actionId, "reissue");
  }

  private acceptResponse(
    start: StartState,
    cursors: CursorsState,
    decision: Extract<MachineDecision, { type: "accept-response" }>
  ): CursorsState {
    const cursor = cursors.agents[decision.agent];
    if (cursor === undefined || cursor.stepId === null || cursor.actionId === null) return cursors;
    if (!isBallotStep(cursor.stepId)) {
      return cursors;
    }
    const round = roundForStep(cursor.stepId, cursors.issueCursor.round);
    const canonicalPath = STEP_DEFINITIONS[cursor.stepId].requiredPath(start.issue, decision.agent, round);
    const responsePath = agentResponsePath(this.paths, decision.agent, cursor.actionId);
    const read = readAgentResponse(responsePath, this.paths.issueRoot);
    if (read.status !== "read") {
      throw new Error(`Cannot accept response for ${decision.agent}: response file is ${read.status}.`);
    }
    const digest = responseDigest(read.bytes);
    if (digest !== decision.responseSha256) {
      throw new Error(
        `Cannot accept response for ${decision.agent}: digest ${digest} does not match decision ${decision.responseSha256}.`
      );
    }
    archiveAcceptedResponse(this.paths, decision.agent, cursor.actionId, read.bytes);
    const accepted: AcceptedResponse = {
      stepId: cursor.stepId,
      agent: decision.agent,
      actionId: cursor.actionId,
      round,
      responseSha256: decision.responseSha256,
      rationale: decision.rationale,
      ...(decision.requiredChanges === undefined ? {} : { requiredChanges: [...decision.requiredChanges] }),
      path: canonicalPath,
      acceptedAt: this.now(),
      ...(decision.choice === undefined ? {} : { choice: decision.choice }),
      ...(decision.disposition === undefined ? {} : { disposition: decision.disposition })
    };
    const withoutPrior = cursors.acceptedResponses.filter(
      (item) => !(item.stepId === accepted.stepId && item.agent === accepted.agent && item.round === accepted.round)
    );
    const next = this.mutate(cursors, (current) => {
      appendJournal(
        this.paths,
        {
          type: "response-accepted",
          agent: decision.agent,
          actionId: cursor.actionId as string,
          details: {
            responseSha256: decision.responseSha256,
            ...(accepted.stepId === "R3.plan-verify" ? { eventId: cursor.actionId } : {}),
            path: canonicalPath,
            ...(decision.choice === undefined ? {} : { choice: decision.choice }),
            ...(decision.disposition === undefined ? {} : { disposition: decision.disposition })
          }
        },
        this.now()
      );
      return cursorsStateSchema.parse({
        ...current,
        agents: {
          ...current.agents,
          [decision.agent]: {
            ...cursor,
            lastAcceptedActionId: cursor.actionId,
            actionId: null,
            submissionMode: null,
            actionDigest: null,
            status: "waiting-peer",
            submissionSha: null,
            outstanding: [],
            updatedAt: this.now()
          }
        },
        acceptedResponses: [...withoutPrior, accepted],
        amendmentRetirements: [...(current.amendmentRetirements ?? []), { agent: decision.agent, actionId: cursor.actionId }],
        updatedAt: this.now()
      });
    });
    const completion = markActionWorkflowComplete(this.paths, decision.agent, cursor.actionId, this.now());
    this.acknowledgeRereadPickup(start, decision.agent, cursor.actionId, completion.pickedUpByReread);
    this.log(`[OK] ${decision.agent}: private response validated and accepted.`);
    if (completion.clearedDegraded) {
      appendJournal(
        this.paths,
        {
          type: "agent-observability-recovered",
          agent: decision.agent,
          actionId: cursor.actionId,
          details: { reason: "workflow-complete-after-degraded" }
        },
        this.now()
      );
      this.log(
        `Issue ${start.issue}: ${decision.agent} completed its work; the earlier lifecycle warning is cleared.`
      );
    }
    return next;
  }

  private async publishBallotBatch(
    start: StartState,
    cursors: CursorsState,
    decision: Extract<MachineDecision, { type: "publish-ballot-batch" }>
  ): Promise<CursorsState> {
    if (!isBallotStep(decision.stepId)) {
      return cursors;
    }
    const kind = ballotBatchKindForStep(decision.stepId);
    const round = decision.round;
    const branch = assertEvidenceBranchSafe({
      branchTemplate: start.branchTemplate,
      issue: start.issue,
      agentIds: start.originalRoster,
      baseBranch: start.baseBranch
    });
    let batch = pendingOrFailedBallotBatch(cursors, decision.stepId, round);
    let next = cursors;

    if (batch === null) {
      const responses = acceptedResponsesAt(cursors, decision.stepId, true, round);
      if (!hasCompleteActiveDenominator(cursors, responses)) {
        return cursors;
      }
      const semantics: BallotAcceptedSemantics[] = responses.map((response) => ({
        agent: response.agent,
        actionId: response.actionId,
        responseSha256: response.responseSha256,
        rationale: response.rationale,
        requiredChanges: response.requiredChanges,
        ...(response.choice === undefined ? {} : { choice: response.choice }),
        ...(response.disposition === undefined ? {} : { disposition: response.disposition })
      }));
      const boundInputs = deriveBoundInputs(start, cursors, decision.stepId, round);
      const prepared = prepareBallotBatch({
        kind,
        issue: start.issue,
        issueSessionId: start.issueSessionId,
        round,
        activeRoster: cursors.activeRoster,
        boundInputs,
        responses: semantics
      });
      const parentSha =
        cursors.evidence.tip ??
        resolveEvidenceParentSha({ baselineSha: start.baselineSha, batches: cursors.ballotBatches });
      const superseded = [...cursors.ballotBatches]
        .reverse()
        .find(
          (candidate) =>
            candidate.kind === kind &&
            candidate.round === round &&
            candidate.status === "invalidated"
        );
      const removePaths =
        superseded === undefined
          ? []
          : superseded.paths.filter((path) => !prepared.paths.includes(path));
      const worktree = evidenceWorktreePath(this.paths, `ballot-${kind.replace(/[^a-z0-9-]/g, "-")}`);
      this.authority(cursors);
      const commitSha = await createEvidenceCommit({
        mirror: this.mirror,
        worktreePath: worktree,
        parentSha,
        files: prepared.files,
        ...(removePaths.length > 0 ? { removePaths } : {}),
        message: prepared.message
      });
      this.authority(cursors);
      const now = this.now();
      const frozen: BallotBatch = {
        batchId: this.actionId(),
        kind,
        round,
        inputSetHash: prepared.inputSetHash,
        activeRoster: [...cursors.activeRoster],
        responses: prepared.activeRoster.map((agent) => {
          const response = responses.find((candidate) => candidate.agent === agent);
          if (response === undefined) throw new Error(`Missing accepted response for ${agent}.`);
          return {
            agent: response.agent,
            actionId: response.actionId,
            responseSha256: response.responseSha256
          };
        }),
        paths: [...prepared.paths],
        branch,
        parentSha,
        commitSha,
        status: "pending",
        attempts: 0,
        error: null,
        supersedes: superseded?.batchId ?? null,
        createdAt: now,
        updatedAt: now
      };
      next = this.mutate(cursors, (current) => {
        appendJournal(
          this.paths,
          {
            type: "ballot-batch-pending",
            details: {
              batchId: frozen.batchId,
              kind: frozen.kind,
              round: frozen.round,
              commitSha: frozen.commitSha,
              parentSha: frozen.parentSha,
              branch: frozen.branch,
              inputSetHash: frozen.inputSetHash
            }
          },
          now
        );
        return cursorsStateSchema.parse({
          ...current,
          evidence: {
            branch: current.evidence.branch ?? branch,
            tip: current.evidence.tip
          },
          ballotBatches: [...current.ballotBatches, frozen],
          updatedAt: now
        });
      });
      batch = frozen;
    }

    const parentSha = batch.parentSha;
    const commitSha = batch.commitSha;
    let remoteTip: string | null = null;
    try {
      const fetched = await this.mirror.fetchBranch(branch);
      this.authority(next);
      if (fetched.ok) remoteTip = fetched.tip;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.recordBallotBatchFailure(next, batch.batchId, message, true);
    }

    const reconcile = reconcileEvidencePublication({ commitSha, parentSha, remoteTip });
    if (reconcile.outcome === "conflict") {
      return this.recordBallotBatchFailure(
        next,
        batch.batchId,
        `evidence branch tip ${reconcile.remoteTip} diverged from expected parent ${parentSha}`,
        false
      );
    }

    try {
      if (reconcile.outcome === "push") {
        this.log(`[WAIT] Pushing evidence branch ${branch}...`);
        await this.mirror.publishBranch(commitSha, branch);
        this.log(`[OK] Evidence branch ${branch} pushed.`);
        this.authority(next);
      }
      const publishedAt = this.now();
      return this.mutate(next, (current) => {
        appendJournal(
          this.paths,
          {
            type: "ballot-batch-published",
            details: {
              batchId: batch.batchId,
              kind: batch.kind,
              round: batch.round,
              commitSha,
              branch,
              inputSetHash: batch.inputSetHash
            }
          },
          publishedAt
        );
        return cursorsStateSchema.parse({
          ...current,
          evidence: { branch, tip: commitSha },
          ballotBatches: current.ballotBatches.map((candidate) =>
            candidate.batchId === batch.batchId
              ? {
                  ...candidate,
                  status: "published" as const,
                  attempts: candidate.attempts + 1,
                  error: null,
                  updatedAt: publishedAt
                }
              : candidate
          ),
          updatedAt: publishedAt
        });
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transient =
        error instanceof GitCommandError
          ? error.transient
          : isTransientGitFailure(message);
      return this.recordBallotBatchFailure(next, batch.batchId, message, transient);
    }
  }

  private recordBallotBatchFailure(
    cursors: CursorsState,
    batchId: string,
    error: string,
    transient: boolean
  ): CursorsState {
    const failedAt = this.now();
    this.verbose(`ballot batch ${batchId} publication failed${transient ? " (transient)" : ""}: ${error}`);
    return this.mutate(cursors, (current) => {
      appendJournal(
        this.paths,
        {
          type: "ballot-batch-failed",
          details: { batchId, error }
        },
        failedAt
      );
      return cursorsStateSchema.parse({
        ...current,
        ballotBatches: current.ballotBatches.map((candidate) =>
          candidate.batchId === batchId
            ? {
                ...candidate,
                status: "failed" as const,
                attempts: candidate.attempts + 1,
                error,
                updatedAt: failedAt
              }
            : candidate
        ),
        updatedAt: failedAt
      });
    });
  }

  private advance(cursors: CursorsState, decision: Extract<MachineDecision, { type: "advance-step" }>): CursorsState {
    const agents = { ...cursors.agents };
    for (const agent of cursors.activeRoster) {
      const cursor = agents[agent];
      if (cursor !== undefined) {
        agents[agent] = {
          ...cursor,
          stepId: decision.to,
          evidenceId: decision.to === null ? null : STEP_DEFINITIONS[decision.to].evidenceId,
          actionId: null,
          submissionMode: null,
          actionDigest: null,
          status: decision.to === null ? "complete" : "idle",
          submissionSha: null,
          outstanding: [],
          updatedAt: this.now()
        };
      }
    }
    const issueCursor =
      decision.to === null
        ? cursors.issueCursor
        : { stepId: decision.to, gateId: STEP_DEFINITIONS[decision.to].gateId, round: decision.round };
    return this.mutate(cursors, (current) => {
      // A new roster can approve the same plan commit. Only a replay of
      // the same published verification batch is the same transition.
      const approval = decision.from === "R3.plan-verify" && decision.to === "R4.implement"
        ? publishedBallotBatch(current, "R3.plan-verify", current.issueCursor.round) : null;
      const approved = approval === null ? undefined : approvedPlanSubmissions(current)[0];
      appendJournal(
        this.paths,
        { type: "gate-advanced", details: {
          from: decision.from, to: decision.to, round: decision.round,
          ...(approved === undefined || approval === null ? {} : {
            approvedPlanSha: approved.submissionSha, approvedPlanRound: approved.round,
            eventId: `plan-approved:${approval.commitSha}`
          })
        } },
        this.now()
      );
      return cursorsStateSchema.parse({
        ...current,
        ...(decision.to === "R7.finalize" ? this.recordUnavailableReview(current) : {}),
        issueCursor,
        completed: decision.to === null,
        ...(decision.to === null ? { teardown: { exitCode: null } } : {}),
        agents,
        updatedAt: this.now()
      });
    });
  }

  /** A review that was due but had nobody to run it is recorded, never passed over silently. */
  private recordUnavailableReview(cursors: CursorsState): Pick<CursorsState, "finalReview"> {
    const start = readStartState(this.paths);
    if (!finalReviewEnabled(start) || cursors.finalReview?.skipped != null) return {};
    const next = nextFinalReview(start, cursors);
    const reason = next === null ? "only one agent was still active before a revision was agreed"
      : next.type === "finalize" ? next.skip : null;
    if (reason === null) return {};
    const pin = next?.type === "finalize" ? next.pin : null;
    const event = appendJournal(this.paths, { type: "final-review-skipped", details: { by: "coordinator", reason, pin,
      eventId: `final-review-skipped:${start.issueSessionId}:${pin ?? "no-consensus"}` } }, this.now());
    this.log(`[WARN] Issue ${start.issue}: the final review is skipped: ${reason}.`);
    return { finalReview: { authority: null, assignment: null, ...cursors.finalReview,
      skipped: { by: "coordinator", reason, at: event.at } } };
  }

  async verifyFollowUpIssue(
    start: StartState, order: InternalOrder, observation: EvidenceObservation
  ): Promise<EvidenceObservation> {
    if (observation.status !== "satisfied" || order.stepId !== "R6.follow-up" || observation.followUpRequest === undefined) return observation;
    const result = await assessFollowUpIssue({ origin: start.origin, issue: start.issue,
      issueSessionId: start.issueSessionId, agent: order.agent,
      revisionCommitSha: observation.followUpRequest.revisionCommitSha, url: observation.followUpRequest.followUpIssueUrl,
      cwd: this.mirror.path, runner: this.githubRunner });
    return result.status === "satisfied" ? { ...observation, followUp: result.followUp }
      : { ...observation, status: result.status, outstanding: result.outstanding };
  }

  private async resolveCheckAdditions(
    start: StartState,
    cursors: CursorsState,
    author: string,
    targetPin: string,
    incoming?: { stepId: WorkflowStepId; agent: string; productPin: string; checkProposal?: CheckProposal }
  ): Promise<AdoptedCheck[]> {
    if (incoming === undefined) {
      const recorded = cursors.checkAmendments?.find((entry) => entry.authorizedPin === targetPin);
      if (recorded !== undefined) return [...recorded.additions];
    }
    const pending = new Map<string, CheckProposal>();
    const sources: Array<{ stepId: WorkflowStepId; agent: string; productPin?: string; checkProposal?: CheckProposal }> =
      incoming === undefined ? cursors.accepted : [...cursors.accepted, incoming];
    for (const submission of sources) {
      const proposal = submission.checkProposal;
      if (!proposal || !submission.productPin ||
        (submission.stepId === "R4.implement" ? submission.agent !== (cursors.derived.implementationSelection?.winner ?? author) :
          !isProductWorkStep(submission.stepId) || submission.agent !== author)) continue;
      if (await this.mirror.isAncestor(submission.productPin, targetPin)) {
        pending.set([...proposal.entryPointPaths].sort().join("\0"), proposal);
      }
    }
    this.authority(cursors);
    const additions = [...new Map((cursors.checkAmendments ?? []).flatMap((entry) => entry.additions).map((entry) => [entry.id, entry])).values()];
    for (const proposal of pending.values()) {
      const addition = recordCheckAddition(this.mirror.path, start.issue, proposal);
      if (!additions.some((entry) => entry.id === addition.id)) additions.push(addition);
    }
    return additions;
  }

  private async resolveFullVerificationPlan(
    start: StartState,
    cursors: CursorsState,
    author: string,
    checkedPin: string,
    proposalTargetPin = checkedPin,
    incoming?: { stepId: WorkflowStepId; agent: string; productPin: string; checkProposal?: CheckProposal }
  ) {
    const selected = selectVerification(this.rangeChanges(start.baselineSha, checkedPin), start, "finalization", start.checks);
    const additions = await this.resolveCheckAdditions(start, cursors, author, proposalTargetPin, incoming);
    const commands = amendedChecks(start, selected.commands, additions);
    const policyDigest = effectiveCheckDigest(start, commands, additions);
    return { selected, additions, commands, policyDigest };
  }

  private async checkMatchingBaseline(
    start: StartState,
    order: Pick<InternalOrder, "agent" | "actionId">,
    cursors: CursorsState,
    phase: "review" | "finalization",
    selected: { kind: "coordination" | "documentation" | "product"; reason: string; inputIdentity: string; commands: readonly CheckCommand[] },
    commands: readonly CheckCommand[],
    policyDigest: string,
    checked: FailedCheck
  ): Promise<RunVerificationResult | undefined> {
    if (skippedBaselineReason(checked, selected.commands.length) !== undefined) return undefined;
    if (!(await this.mirror.commitExists(start.baselineSha))) return undefined;
    return this.runGateVerification(start, order, cursors, phase, start.baselineSha, selected,
      commands.slice(0, checked.results.length), policyDigest, { execution: "baseline", environment: checked.environment });
  }

  private async prepareCheckAmendment(start: StartState, order: InternalOrder, observation: EvidenceObservation, cursors: CursorsState): Promise<CursorsState> {
    if (observation.status !== "satisfied" || order.stepId !== "R7.finalize" || !observation.productPin) return cursors;
    const authorizedPin = order.inputs.find((input) => input.kind === "consensus")?.commitSha;
    if (!authorizedPin || (cursors.checkAmendments ?? []).some((entry) => entry.authorizedPin === authorizedPin)) return cursors;
    const final = verifyFinalization({ root: this.mirror.path, inspect: this.inspectRange, issue: start.issue, consensusSha: authorizedPin, finalSha: observation.productPin });
    if (!final.ok) return cursors;
    const additions = await this.resolveCheckAdditions(start, cursors, order.agent, authorizedPin);
    if (!additions.length) return cursors;
    const selected = selectVerification(this.rangeChanges(start.baselineSha, observation.productPin), start, "finalization", start.checks);
    const commands = amendedChecks(start, selected.commands, additions);
    const policyDigest = effectiveCheckDigest(start, commands, additions);
    const amendment = { id: policyDigest, authorizedPin, additions, commands, policyDigest, recordedAt: this.now() };
    return this.mutate(cursors, (current) => {
      appendJournal(this.paths, { type: "check-amendment-recorded", details: { authorizedPin, policyDigest, commands } }, this.now());
      return { ...current, checkAmendments: [...(current.checkAmendments ?? []), amendment] };
    });
  }

  /** A reachable signal may predate the pause. Validate a newer cleanup before
   * changing the cursor, which would otherwise discard the pinned retry. */
  private async replacementFinalization(
    start: StartState, cursors: CursorsState, retry: NonNullable<CursorsState["finalRetry"]>
  ): Promise<EvidenceObservation | undefined> {
    const marker = readCompletion(agentRuntimePaths(this.paths, retry.agent).complete);
    const replay = (reason: string) => {
      this.log(`[WAIT] ${reason} Rechecking paused submission ${retry.submissionSha}.`);
      return undefined;
    };
    if (marker.status !== "valid" || marker.kind !== "sha" || marker.sha === retry.submissionSha) {
      return replay("No new finalization signal.");
    }
    const order = buildOrder(this.paths, start, cursors, retry.agent, "R7.finalize", null, retry.actionId,
      cursors.agents[retry.agent]!.outstanding);
    const proposed = await evaluateEvidence(order, marker.sha, this.mirror as EvidenceMirror, () => this.authority(cursors));
    this.authority(cursors);
    if (proposed.status !== "satisfied" || !proposed.productPin) return replay(proposed.outstanding.join(" "));
    const consensusSha = order.inputs.find(input => input.kind === "consensus")?.commitSha;
    if (consensusSha !== retry.consensusSha || retry.issueSessionId !== start.issueSessionId || retry.baselineSha !== start.baselineSha) {
      return replay("The authorized finalization inputs changed.");
    }
    const verified = verifyFinalization({ root: this.mirror.path, inspect: this.inspectRange, issue: start.issue, consensusSha, finalSha: proposed.productPin });
    if (!verified.ok) return replay(verified.details);
    const newer = proposed.productPin !== retry.submissionSha && await this.mirror.isAncestor(retry.submissionSha, proposed.productPin);
    this.authority(cursors);
    if (!newer) return replay("The cleanup commit does not follow the paused submission.");
    return proposed;
  }

  async verifyFinalizationChecks(
    start: StartState,
    order: InternalOrder,
    observation: EvidenceObservation,
    cursors: CursorsState
  ): Promise<FinalCheckObservation> {
    if (observation.status !== "satisfied" || order.stepId !== "R7.finalize" || observation.productPin === undefined) return observation;
    const consensusSha = order.inputs.find((input) => input.kind === "consensus")?.commitSha;
    if (consensusSha === undefined) return { ...observation, status: "rejected", outstanding: ["no consensus pin is bound to finalization"] };
    const verified = verifyFinalization({ root: this.mirror.path, inspect: this.inspectRange, issue: start.issue, consensusSha, finalSha: observation.productPin });
    if (!verified.ok) return { ...observation, status: "rejected", outstanding: [verified.details] };

    // Evidence cleanup is the final commit, not the full issue change. Always
    // classify from the frozen issue baseline, never the cleanup's parent.
    const selected = selectVerification(this.rangeChanges(start.baselineSha, observation.productPin),
      start, "finalization", start.checks);
    const amendment = cursors.checkAmendments?.find((entry) => entry.authorizedPin === consensusSha);
    const commands = amendedChecks(start, selected.commands, amendment?.additions);
    const policyDigest = effectiveCheckDigest(start, commands, amendment?.additions);
    const retry = cursors.finalRetry;
    if (retry && (retry.issueSessionId !== start.issueSessionId || retry.agent !== order.agent ||
        retry.actionId !== order.actionId || retry.submissionSha !== observation.submissionSha ||
        retry.finalSha !== observation.productPin || retry.baselineSha !== start.baselineSha ||
        retry.consensusSha !== consensusSha || retry.policyDigest !== policyDigest)) {
      return { ...observation, status: "rejected", outstanding: ["Final verification retry no longer matches its authorized submission and policy."] };
    }
    const checked = await this.runGateVerification(start, order, cursors, "finalization", observation.productPin, selected,
      commands, policyDigest, retry ? { execution: "fresh" } : {});
    const selectedCommandCount = selected.commands.length;
    const baseline = checked.status === "failed"
      ? await this.checkMatchingBaseline(start, order, cursors, "finalization", selected, commands, policyDigest, checked)
      : undefined;
    const result = decideFinalizationChecks({
      start, order, observation: { ...observation, productPin: observation.productPin }, consensusSha, policyDigest,
      selectedCommandCount, checked, baseline, previous: cursors.finalFailure
    });
    if (result.correction) this.log(`[ACTION] ${result.outstanding.join("\n")}`);
    return result;
  }

  /**
   * Coordinator-mode gate for every implementation/revision product pin. A
   * failure is a rejected observation, so the agent receives a reissued action
   * naming the command and its log; only success receipts are ever reused, so
   * a failed pin fails again after a restart.
   */
  async verifyCandidateChecks(
    start: StartState,
    order: InternalOrder,
    observation: EvidenceObservation,
    cursors: CursorsState
  ): Promise<EvidenceObservation> {
    if (observation.status !== "satisfied" || observation.productPin === undefined ||
      !isProductWorkStep(order.stepId) || start.verification?.mode !== "coordinator") {
      return observation;
    }
    const pin = observation.productPin;
    const selected = selectCandidateVerification(this.rangeChanges(start.baselineSha, pin), start);
    const verified = await this.runGateVerification(start, order, cursors, "candidate", pin, selected, selected.commands);
    this.authority(cursors);
    appendJournal(this.paths, { type: "candidate-check", agent: order.agent, actionId: order.actionId, details: {
      pin, classification: selected.kind, reason: selected.reason, expanded: selected.expanded,
      outcome: verified.status,
      commands: verified.results.map((result) => ({ name: result.name, exitCode: result.exitCode, reused: result.reused === true,
        joined: result.joined === true, receiptId: result.receiptId ?? null, logPath: result.logPath ?? null }))
    } }, this.now());
    if (verified.status === "waiting") return waitingObservation(observation, verified.waitingFor);
    if (verified.status === "failed") {
      return {
        ...observation,
        status: "rejected",
        outstanding: [
          `candidate check ${verified.failure}${verified.excerpt ? `: ${verified.excerpt}` : ""} (log: ${verified.failed.logPath})` +
            `${verified.note === null ? "" : `; ${verified.note}`}`
        ]
      };
    }
    return { ...observation, checkResults: verified.results };
  }

  private async ensureReviewTargetBound(
    start: StartState,
    cursors: CursorsState,
    stepId: "R6.ballot" | "R6.final-review",
    round: number
  ): Promise<CursorsState> {
    if (!reviewVerificationEnabled(start)) return cursors;
    let author: string | undefined;
    let productPin: string | undefined;
    let submissionSha: string | undefined;
    let kind: ReviewVerificationTarget["kind"];
    if (stepId === "R6.ballot") {
      author = cursors.derived.implementationSelection?.reviser;
      const revision = acceptedAt(cursors, "R6.revise", true, round).find((entry) => entry.agent === author);
      productPin = revision?.productPin;
      submissionSha = revision?.submissionSha;
      kind = "revision";
    } else {
      const authority = finalAuthority(cursors);
      const chain = finalReviewChain(start, cursors);
      if (authority === null || chain === null || chain.inconsistent !== null) return cursors;
      author = authority.author;
      productPin = chain.pin;
      submissionSha = chain.rounds.filter((entry) => entry.fix !== null).at(-1)?.fix?.submissionSha ?? authority.revision.commitSha;
      kind = "final-review";
    }
    if (author === undefined || productPin === undefined || submissionSha === undefined) return cursors;
    const plan = await this.resolveFullVerificationPlan(start, cursors, author, productPin);
    this.authority(cursors);
    const target: ReviewVerificationTarget = { kind, round, productPin, policyDigest: plan.policyDigest, submissionSha };
    const existingBound = sameReviewTarget(cursors.reviewVerification?.current, target)
      ? currentReviewVerification(start, cursors)
      : undefined;
    if (existingBound !== undefined) {
      if (!existsSync(existingBound.evidencePath)) exportReviewVerification(this.paths, start, existingBound);
      return cursors;
    }
    const priorPass = matchingReviewVerification(start, cursors, {
      productPin,
      policyDigest: plan.policyDigest,
      status: "passed"
    });
    const priorExact = matchingReviewVerification(start, cursors, {
      productPin,
      policyDigest: plan.policyDigest,
      submissionSha,
      round
    });
    const evidencePath = priorExact?.evidencePath ??
      reviewVerificationEvidencePath(this.paths, round, productPin, plan.policyDigest);
    const now = this.now();
    const record: ReviewVerificationRecord = priorPass !== undefined
      ? {
          ...priorPass,
          round,
          submissionSha,
          actionId: undefined,
          evidencePath,
          updatedAt: priorPass.updatedAt
        }
      : priorExact ?? {
          issueSessionId: start.issueSessionId,
          baselineSha: start.baselineSha,
          round,
          productPin,
          policyDigest: plan.policyDigest,
          submissionSha,
          status: "pending",
          command: null,
          exitCode: null,
          receiptId: null,
          logPath: null,
          failure: null,
          excerpt: null,
          evidencePath,
          results: [],
          updatedAt: now
        };
    const next = this.mutate(cursors, (current) => ({
      ...current,
      reviewVerification: upsertReviewVerification(current, target, record),
      updatedAt: now
    }));
    exportReviewVerification(this.paths, start, record);
    return next;
  }

  private reviewOrdersDelivered(
    start: StartState,
    cursors: CursorsState,
    stepId: "R6.ballot" | "R6.final-review",
    round: number
  ): boolean {
    let pendingAgents: string[];
    if (stepId === "R6.ballot") {
      pendingAgents = cursors.activeRoster.filter((agent) =>
        !cursors.acceptedResponses.some((response) =>
          response.stepId === "R6.ballot" && response.round === round && response.agent === agent));
    } else {
      const owed = nextFinalReview(start, cursors);
      if (owed?.type !== "review") return true;
      pendingAgents = [owed.agent];
    }
    const lifecycle = readAgentLifecycle(this.paths);
    for (const agent of pendingAgents) {
      const cursor = cursors.agents[agent];
      if (cursor === undefined || cursor.stepId !== stepId || cursor.actionId === null ||
          cursor.actionDigest === null || cursor.status === "idle") {
        return false;
      }
      if (cursor.status === "intent" || cursor.status === "verifying" ||
          readCompletion(agentRuntimePaths(this.paths, agent).complete).status !== "missing") {
        continue;
      }
      const config = start.agents.find((entry) => entry.id === agent);
      if (this.terminal !== null && (config?.delivery === "nudge" || config?.delivery === "both")) {
        const action = lifecycle.agents[agent]?.action;
        if (action?.actionId !== cursor.actionId || action.actionDigest !== cursor.actionDigest ||
            action.delivery === "ordered") {
          return false;
        }
      }
    }
    return true;
  }

  private async runFullReviewSuite(
    start: StartState,
    order: Pick<InternalOrder, "agent" | "actionId">,
    cursors: CursorsState,
    pin: string,
    plan: Awaited<ReturnType<CoordinatorRunLoop["resolveFullVerificationPlan"]>>
  ): Promise<
    | { status: "waiting"; waitingFor: string }
    | { status: "passed"; results: CheckResult[]; command: string | null; exitCode: number; receiptId: string | null; logPath: string | null }
    | { status: "failed"; results: CheckResult[]; command: string; exitCode: number; logPath: string | null; failure: string; excerpt: string; note: string | null }
    | { status: "baseline-failed"; results: CheckResult[]; command: string; exitCode: number; logPath: string | null; failure: string; excerpt: string; baselineExcerpt: string; baselineLog: string | null; note: string | null }
  > {
    const verified = await this.runGateVerification(
      start, order, cursors, "review", pin, plan.selected, plan.commands, plan.policyDigest
    );
    this.authority(cursors);
    if (verified.status === "waiting") return { status: "waiting", waitingFor: verified.waitingFor };
    if (verified.status === "passed") {
      const primary = verified.results.at(-1);
      return {
        status: "passed",
        results: verified.results,
        command: primary === undefined ? null : primary.argv.join(" "),
        exitCode: 0,
        receiptId: primary?.receiptId ?? null,
        logPath: primary?.logPath ?? null
      };
    }
    const baseline = await this.checkMatchingBaseline(
      start, order, cursors, "review", plan.selected, plan.commands, plan.policyDigest, verified
    );
    this.authority(cursors);
    if (baseline?.status === "waiting") return { status: "waiting", waitingFor: baseline.waitingFor };
    if (baseline?.status === "failed" && sameBaselineFailure(verified, baseline)) {
      return {
        status: "baseline-failed",
        results: verified.results,
        command: verified.failed.argv.join(" "),
        exitCode: verified.failed.exitCode,
        logPath: verified.failed.logPath ?? null,
        failure: verified.failure,
        excerpt: verified.excerpt,
        baselineExcerpt: baseline.excerpt,
        baselineLog: baseline.failed.logPath ?? null,
        note: verified.note
      };
    }
    return {
      status: "failed",
      results: verified.results,
      command: verified.failed.argv.join(" "),
      exitCode: verified.failed.exitCode,
      logPath: verified.failed.logPath ?? null,
      failure: verified.failure,
      excerpt: verified.excerpt,
      note: verified.note
    };
  }

  private async maybeRunReviewVerification(start: StartState, cursors: CursorsState): Promise<CursorsState> {
    if (!reviewVerificationEnabled(start) || cursors.paused || cursors.abandoned || cursors.completed || cursors.ownerQuestion !== null) {
      return cursors;
    }
    const step = cursors.issueCursor.stepId;
    let mode: "R6.ballot" | "R6.final-review";
    let round: number;
    let author: string | undefined;
    let pauseIfNoReviewer = false;
    if (step === "R6.ballot") {
      if (cursors.derived.consensus !== null) return cursors;
      mode = "R6.ballot";
      round = cursors.issueCursor.round ?? 1;
      author = cursors.derived.implementationSelection?.reviser;
    } else if ((step === "R6.final-review" || step === "R6.final-fix") && finalReviewEnabled(start)) {
      const owed = nextFinalReview(start, cursors);
      if (owed?.type !== "review" && owed?.type !== "finalize") return cursors;
      mode = "R6.final-review";
      round = owed.type === "review" ? owed.round : Math.max(1, finalReviewChain(start, cursors)?.rounds.at(-1)?.round ?? 1);
      author = finalAuthority(cursors)?.author;
      pauseIfNoReviewer = owed.type === "finalize";
    } else {
      return cursors;
    }
    if (author === undefined) return cursors;

    cursors = await this.ensureReviewTargetBound(start, cursors, mode, round);
    const target = cursors.reviewVerification?.current;
    let record = currentReviewVerification(start, cursors);
    if (target == null || record === undefined) return cursors;
    if (!existsSync(record.evidencePath)) exportReviewVerification(this.paths, start, record);

    if (record.status === "baseline-failed") {
      const resetAt = this.now();
      const reset: ReviewVerificationRecord = {
        ...record,
        status: "pending",
        command: null,
        exitCode: null,
        receiptId: null,
        logPath: null,
        failure: null,
        excerpt: null,
        baselineExcerpt: undefined,
        baselineLog: undefined,
        results: [],
        updatedAt: resetAt
      };
      cursors = this.mutate(cursors, (current) => ({
        ...current,
        reviewVerification: upsertReviewVerification(current, target, reset),
        updatedAt: resetAt
      }));
      exportReviewVerification(this.paths, start, reset);
      record = reset;
    }

    if (record.status === "passed") return cursors;
    if (record.status === "failed") {
      if (pauseIfNoReviewer) {
        const pausedAt = this.now();
        const paused = this.mutate(cursors, (current) => {
          appendJournal(this.paths, { type: "paused", agent: author, details: {
            reason: "review-verification-failed-no-reviewer", productPin: record.productPin, command: record.command, logPath: record.logPath
          } }, pausedAt);
          return setPaused(current, true, pausedAt);
        });
        this.log(`[ACTION] Review verification failed for ${record.productPin} with no reviewer available: ${record.failure ?? record.command ?? "failed"} (evidence: ${record.evidencePath}).`);
        return paused;
      }
      return cursors;
    }

    if (!pauseIfNoReviewer && !this.reviewOrdersDelivered(start, cursors, mode, round)) {
      return cursors;
    }

    const plan = await this.resolveFullVerificationPlan(start, cursors, author, target.productPin);
    this.authority(cursors);
    const runnerOrder = { agent: author, actionId: cursors.agents[author]?.actionId ?? this.actionId() };
    const outcome = await this.runFullReviewSuite(start, runnerOrder, cursors, target.productPin, plan);
    if (outcome.status === "waiting") return cursors;

    const settledAt = this.now();
    const settled: ReviewVerificationRecord = outcome.status === "passed"
      ? {
          issueSessionId: start.issueSessionId,
          baselineSha: start.baselineSha,
          round: target.round,
          productPin: target.productPin,
          policyDigest: target.policyDigest,
          submissionSha: target.submissionSha,
          status: "passed",
          command: outcome.command,
          exitCode: outcome.exitCode,
          receiptId: outcome.receiptId,
          logPath: outcome.logPath,
          failure: null,
          excerpt: null,
          evidencePath: record.evidencePath,
          results: outcome.results.map((entry) => ({ ...entry, argv: [...entry.argv] })),
          updatedAt: settledAt
        }
      : {
          issueSessionId: start.issueSessionId,
          baselineSha: start.baselineSha,
          round: target.round,
          productPin: target.productPin,
          policyDigest: target.policyDigest,
          submissionSha: target.submissionSha,
          status: outcome.status,
          command: outcome.command,
          exitCode: outcome.exitCode,
          receiptId: null,
          logPath: outcome.logPath,
          failure: outcome.note === null ? outcome.failure : `${outcome.failure}; ${outcome.note}`,
          excerpt: outcome.excerpt,
          ...(outcome.status === "baseline-failed" ? { baselineExcerpt: outcome.baselineExcerpt, baselineLog: outcome.baselineLog } : {}),
          evidencePath: record.evidencePath,
          results: outcome.results.map((entry) => ({ ...entry, argv: [...entry.argv] })),
          updatedAt: settledAt
        };
    const next = this.mutate(cursors, (current) => {
      if (!sameReviewTarget(current.reviewVerification?.current, target)) {
        throw new StateConflictError("Review verification target changed before settlement.");
      }
      appendJournal(this.paths, {
        type: "review-verification",
        agent: author,
        details: {
          stepId: mode,
          round: target.round,
          pin: target.productPin,
          policyDigest: target.policyDigest,
          status: settled.status,
          command: settled.command,
          exitCode: settled.exitCode,
          receiptId: settled.receiptId,
          logPath: settled.logPath,
          evidencePath: settled.evidencePath
        }
      }, settledAt);
      const updated = {
        ...current,
        reviewVerification: upsertReviewVerification(current, target, settled),
        updatedAt: settledAt
      };
      if (settled.status === "baseline-failed" || (settled.status === "failed" && pauseIfNoReviewer)) {
        appendJournal(this.paths, {
          type: "paused",
          agent: author,
          details: { reason: settled.status, productPin: settled.productPin, command: settled.command, logPath: settled.logPath }
        }, settledAt);
        return setPaused(updated, true, settledAt);
      }
      return updated;
    });
    exportReviewVerification(this.paths, start, settled);
    if (settled.status === "baseline-failed") {
      this.log(reviewVerificationFailureMessage(start, settled, true));
    } else if (settled.status === "failed" && pauseIfNoReviewer) {
      this.log(`[ACTION] Review verification failed for ${settled.productPin} with no reviewer available: ${settled.failure ?? settled.command ?? "failed"} (evidence: ${settled.evidencePath}).`);
    }
    return next;
  }

  private async verifyPreAcceptanceFullChecks(
    start: StartState,
    order: InternalOrder,
    observation: EvidenceObservation,
    cursors: CursorsState
  ): Promise<{ cursors: CursorsState; observation: EvidenceObservation; pausedCursors?: CursorsState }> {
    if (!reviewVerificationEnabled(start) || observation.status !== "satisfied" || observation.productPin === undefined) {
      return { cursors, observation };
    }
    const isCappedRevision = order.stepId === "R6.revise" && order.round === start.maxRevisionRounds;
    const isFinalFix = order.stepId === "R6.final-fix";
    if (!isCappedRevision && !isFinalFix) return { cursors, observation };

    const pin = observation.productPin;
    const round = order.round ?? 1;
    const kind: ReviewVerificationTarget["kind"] = isFinalFix ? "final-fix" : "capped-revision";
    const plan = await this.resolveFullVerificationPlan(start, cursors, order.agent, pin, pin, {
      stepId: order.stepId,
      agent: order.agent,
      productPin: pin,
      checkProposal: observation.checkProposal
    });
    this.authority(cursors);
    const target: ReviewVerificationTarget = {
      kind,
      round,
      productPin: pin,
      policyDigest: plan.policyDigest,
      submissionSha: observation.submissionSha,
      actionId: order.actionId
    };
    const evidencePath = reviewVerificationEvidencePath(this.paths, round, pin, plan.policyDigest);
    const existingPass = matchingReviewVerification(start, cursors, {
      productPin: pin,
      policyDigest: plan.policyDigest,
      status: "passed"
    });
    if (existingPass !== undefined) {
      const now = this.now();
      const reusedRecord: ReviewVerificationRecord = {
        ...existingPass,
        round,
        submissionSha: observation.submissionSha,
        actionId: order.actionId,
        evidencePath: existingPass.evidencePath,
        updatedAt: existingPass.updatedAt
      };
      const next = this.mutate(cursors, (current) => ({
        ...current,
        reviewVerification: upsertReviewVerification(current, target, reusedRecord),
        updatedAt: now
      }));
      if (!existsSync(reusedRecord.evidencePath)) exportReviewVerification(this.paths, start, reusedRecord);
      return { cursors: next, observation };
    }

    const outcome = await this.runFullReviewSuite(start, order, cursors, pin, plan);
    if (outcome.status === "waiting") {
      return { cursors, observation: waitingObservation(observation, outcome.waitingFor) };
    }
    const settledAt = this.now();
    if (outcome.status === "passed") {
      const record: ReviewVerificationRecord = {
        issueSessionId: start.issueSessionId,
        baselineSha: start.baselineSha,
        round,
        productPin: pin,
        policyDigest: plan.policyDigest,
        submissionSha: observation.submissionSha,
        actionId: order.actionId,
        status: "passed",
        command: outcome.command,
        exitCode: outcome.exitCode,
        receiptId: outcome.receiptId,
        logPath: outcome.logPath,
        failure: null,
        excerpt: null,
        evidencePath,
        results: outcome.results.map((entry) => ({ ...entry, argv: [...entry.argv] })),
        updatedAt: settledAt
      };
      const next = this.mutate(cursors, (current) => {
        appendJournal(this.paths, {
          type: "review-verification",
          agent: order.agent,
          actionId: order.actionId,
          submissionSha: observation.submissionSha,
          details: {
            stepId: order.stepId,
            round,
            pin,
            policyDigest: plan.policyDigest,
            status: "passed",
            command: record.command,
            exitCode: 0,
            receiptId: record.receiptId,
            logPath: record.logPath,
            evidencePath
          }
        }, settledAt);
        return {
          ...current,
          reviewVerification: upsertReviewVerification(current, target, record),
          updatedAt: settledAt
        };
      });
      exportReviewVerification(this.paths, start, record);
      return { cursors: next, observation };
    }
    if (outcome.status === "baseline-failed") {
      const record: ReviewVerificationRecord = {
        issueSessionId: start.issueSessionId,
        baselineSha: start.baselineSha,
        round,
        productPin: pin,
        policyDigest: plan.policyDigest,
        submissionSha: observation.submissionSha,
        actionId: order.actionId,
        status: "baseline-failed",
        command: outcome.command,
        exitCode: outcome.exitCode,
        receiptId: null,
        logPath: outcome.logPath,
        failure: outcome.note === null ? outcome.failure : `${outcome.failure}; ${outcome.note}`,
        excerpt: outcome.excerpt,
        baselineExcerpt: outcome.baselineExcerpt,
        baselineLog: outcome.baselineLog,
        evidencePath,
        results: outcome.results.map((entry) => ({ ...entry, argv: [...entry.argv] })),
        updatedAt: settledAt
      };
      const paused = this.mutate(cursors, (current) => {
        appendJournal(this.paths, {
          type: "review-verification",
          agent: order.agent,
          actionId: order.actionId,
          submissionSha: observation.submissionSha,
          details: {
            stepId: order.stepId,
            round,
            pin,
            policyDigest: plan.policyDigest,
            status: "baseline-failed",
            command: record.command,
            exitCode: record.exitCode,
            logPath: record.logPath,
            baselineLog: record.baselineLog,
            evidencePath
          }
        }, settledAt);
        appendJournal(this.paths, {
          type: "paused",
          agent: order.agent,
          actionId: order.actionId,
          details: { reason: "baseline-failed", productPin: pin, command: record.command, logPath: record.logPath }
        }, settledAt);
        return setPaused({
          ...current,
          reviewVerification: upsertReviewVerification(current, target, record),
          updatedAt: settledAt
        }, true, settledAt);
      });
      exportReviewVerification(this.paths, start, record);
      this.log(reviewVerificationFailureMessage(start, record, true));
      return { cursors: paused, observation, pausedCursors: paused };
    }

    const failedRecord: ReviewVerificationRecord = {
      issueSessionId: start.issueSessionId,
      baselineSha: start.baselineSha,
      round,
      productPin: pin,
      policyDigest: plan.policyDigest,
      submissionSha: observation.submissionSha,
      actionId: order.actionId,
      status: "failed",
      command: outcome.command,
      exitCode: outcome.exitCode,
      receiptId: null,
      logPath: outcome.logPath,
      failure: outcome.note === null ? outcome.failure : `${outcome.failure}; ${outcome.note}`,
      excerpt: outcome.excerpt,
      evidencePath,
      results: outcome.results.map((entry) => ({ ...entry, argv: [...entry.argv] })),
      updatedAt: settledAt
    };
    exportReviewVerification(this.paths, start, failedRecord);
    appendJournal(this.paths, {
      type: "review-verification",
      agent: order.agent,
      actionId: order.actionId,
      submissionSha: observation.submissionSha,
      details: {
        stepId: order.stepId,
        round,
        pin,
        policyDigest: plan.policyDigest,
        status: "failed",
        command: failedRecord.command,
        exitCode: failedRecord.exitCode,
        logPath: failedRecord.logPath,
        evidencePath
      }
    }, settledAt);
    return {
      cursors,
      observation: {
        ...observation,
        status: "rejected",
        outstanding: [
          `review check ${outcome.failure}${outcome.excerpt ? `: ${outcome.excerpt}` : ""}` +
          `${outcome.logPath ? ` (log: ${outcome.logPath})` : ""}${outcome.note === null ? "" : `; ${outcome.note}`}` +
          ` (evidence: ${evidencePath})`
        ]
      }
    };
  }

  private async checkFinalReviewVerification(
    start: StartState,
    order: InternalOrder,
    observation: EvidenceObservation,
    cursors: CursorsState
  ): Promise<EvidenceObservation> {
    if (!reviewVerificationEnabled(start) || order.stepId !== "R6.final-review" ||
        observation.status !== "satisfied" || observation.finalReview === undefined) {
      return observation;
    }
    const author = finalAuthority(cursors)?.author;
    if (author === undefined) return observation;
    const pin = observation.finalReview.reviewedSha;
    const plan = await this.resolveFullVerificationPlan(start, cursors, author, pin);
    this.authority(cursors);
    const record = matchingReviewVerification(start, cursors, {
      productPin: pin,
      policyDigest: plan.policyDigest,
      status: "passed"
    }) ?? matchingReviewVerification(start, cursors, {
      productPin: pin,
      policyDigest: plan.policyDigest
    });
    if (record === undefined || record.status === "pending" || record.status === "baseline-failed") {
      return {
        ...observation,
        status: "retry",
        outstanding: [`waiting for coordinator verification of reviewed commit ${pin.slice(0, 12)} to finish`]
      };
    }
    if (record.status === "failed" && blockersOf(observation.finalReview).length === 0) {
      return {
        ...observation,
        status: "rejected",
        outstanding: [
          `Coordinator verification failed on ${pin.slice(0, 12)} (${record.command ?? "check"} exit ${record.exitCode ?? 1}): ` +
          `${record.failure ?? "failed"}${record.excerpt ? `\n${record.excerpt}` : ""}` +
          `${record.logPath ? ` (log: ${record.logPath})` : ""} (evidence: ${record.evidencePath}). ` +
          "Evaluate the reported failure and record a blocking finding instead of clearing the review."
        ]
      };
    }
    return observation;
  }

  private async runGateVerification(
    start: StartState,
    order: Pick<InternalOrder, "agent" | "actionId">,
    cursors: CursorsState,
    phase: "candidate" | "review" | "finalization",
    pin: string,
    classification: { kind: "coordination" | "documentation" | "product"; reason: string; inputIdentity: string },
    commands: readonly CheckCommand[],
    policyDigest?: string,
    options: Pick<RunVerificationInput, "execution" | "environment"> = {}
  ): Promise<RunVerificationResult> {
    if (commands.length === 0) {
      this.log(NO_CHECKS);
      const at = this.now();
      this.authority(cursors);
      appendJournal(this.paths, { type: "verification-run", agent: order.agent, actionId: order.actionId,
        details: verificationMeasurement({ trigger: "coordinator", phase,
          inputIdentity: classification.inputIdentity, classification: classification.kind, reason: classification.reason,
          command: null, startedAt: at, completedAt: at, exitCode: 0, skipReason: classification.reason,
          cacheReason: "not cached: nothing selected" }) }, at);
      return { status: "passed", results: [] };
    }
    return runVerification({
      paths: this.paths, start, mirror: this.mirror, processRunner: this.processRunner, now: () => this.now(),
      checkpoint: () => { this.authority(cursors); },
      journal: (type, details, at) => appendJournal(this.paths, { type, agent: order.agent, actionId: order.actionId, details }, at),
      progress: (message) => this.log(`${order.agent}: ${message}`),
      phase, pin, classification, commands, policyDigest, ...this.verification, ...options
    });
  }

  private async publishAcceptedFinalization(start: StartState, cursors: CursorsState): Promise<CursorsState> {
    if (cursors.publication.status !== "pending" && cursors.publication.status !== "failed") return cursors;
    const { finalSha, branch } = cursors.publication;
    let authority = this.authority(cursors, true);
    // One decision for opening, retrying, merging and reporting this pull request.
    const review = finalReviewOutcome(start, cursors);
    let openedUrl = cursors.publication.url;
    try {
      if (finalSha === null || branch === null) throw new Error("Pending publication is missing its final pin or branch.");
      const accepted = cursors.accepted.find((entry) => entry.stepId === "R7.finalize" && entry.productPin === finalSha);
      const authorizedPin = deriveBoundInputs(start, cursors, "R7.finalize", null)
        .find((input) => input.kind === "consensus")?.commitSha;
      const amendment = cursors.checkAmendments?.find((entry) => entry.authorizedPin === authorizedPin);
      const selected = selectVerification(this.rangeChanges(start.baselineSha, finalSha), start, "finalization", start.checks);
      const commands = amendedChecks(start, selected.commands, amendment?.additions);
      if ((accepted?.policyDigest !== undefined || amendment !== undefined) &&
          accepted?.policyDigest !== effectiveCheckDigest(start, commands, amendment?.additions)) {
        throw new Error("Final verification belongs to an old check policy; verify the effective commands before publication.");
      }
      if (amendment) {
        persistCheckAdditions(start.configPath, amendment.additions);
        this.log(`Accepted checks saved to ${start.configPath}: ${amendment.additions.map((entry) => entry.proposal.description).join("; ")}`);
      }
      this.log(commands.length ? `${commands.every((command) => /^(configure|build)(?:-|$)/.test(command.name)) ? "Build result" : "Configured check result"}: passed for ${finalSha} (${commands.map((command) => command.name).join(", ")}).` : NO_CHECKS);
      const repository = githubRepositoryFromOrigin(start.origin);
      if (repository === null) throw new Error(`Cannot derive a GitHub repository from origin ${start.origin}.`);
      const issueSnapshot = readGitHubIssueSnapshot(this.paths.issueSnapshot);
      if (issueSnapshot.number !== start.issue) {
        throw new Error(
          `GitHub issue snapshot number ${issueSnapshot.number} does not match start issue ${start.issue}.`
        );
      }
      this.log(`[WAIT] Pushing final branch ${branch}...`);
      await this.mirror.publishBranch(finalSha, branch);
      this.log(`[OK] Final branch ${branch} pushed.`);
      this.authority(authority, true);
      const draft = !review.merges;
      const { title, body } = formatFinalizationPullRequest({
        issue: start.issue,
        title: issueSnapshot.title,
        finalSha,
        draft,
        ...(finalReviewEnabled(start) ? { review } : {}),
        evidenceBranch: cursors.evidence.branch,
        evidenceTip: cursors.evidence.tip,
        ...(cursors.derived.consensus?.round === start.maxRevisionRounds &&
          (cursors.derived.consensus.algorithm === "revision-limit-active-roster-v1" || cursors.acceptedResponses.some((response) =>
            response.stepId === "R6.ballot" && response.round === start.maxRevisionRounds && response.disposition !== "approve")) ? { closeout: {
          round: cursors.derived.consensus.round,
          unanimousAfterDrop: cursors.derived.consensus.algorithm === "unanimous-active-roster-v1",
          followUps: cursors.accepted.filter((submission) => submission.stepId === "R6.follow-up" &&
            submission.followUp?.revisionCommitSha === cursors.derived.consensus?.consensusPin)
            .map((submission) => ({ agent: submission.agent, url: submission.followUp!.url })),
          droppedAgents: cursors.droppedAgents
        } } : {})
      });
      this.log(openedUrl === null ? "[WAIT] Opening the pull request..." : `[WAIT] Reusing pull request ${openedUrl}...`);
      const result = openedUrl === null ? await this.pullRequestOpener({
        repository,
        base: start.baseBranch,
        head: branch,
        title,
        body,
        draft
      }) : { url: openedUrl };
      openedUrl = result.url;
      this.log(`[OK] Pull request: ${result.url}`);
      this.authority(authority, true);
      if (review.chain !== null && review.chain.rounds.length > 0) {
        // The record goes up before any merge, and a retry must reuse this pull request.
        authority = this.mutate(authority, (current) => ({ ...current, publication: { ...current.publication, url: result.url } }));
        authority = await this.recordReviewComment(start, authority, result.url, finalSha);
      }
      if (review.merges) {
        this.log("[WAIT] Merging the pull request...");
        await this.pullRequestMerger({ url: result.url });
        this.log("[OK] Pull request merged.");
        this.authority(authority, true);
      }
      return this.mutate(authority, (current) => {
        appendJournal(
          this.paths,
          { type: "pr-created", agent: current.derived.implementationSelection?.reviser ?? undefined, details: { url: result.url, branch, finalSha } },
          this.now()
        );
        if (review.merges) {
          appendJournal(this.paths, { type: "pr-merged", details: { url: result.url, branch, finalSha } }, this.now());
        }
        return cursorsStateSchema.parse({
          ...current,
          publication: {
            status: "completed",
            finalSha,
            branch,
            url: result.url,
            error: null,
            attempts: current.publication.attempts + 1
          },
          updatedAt: this.now()
        });
      });
    } catch (error) {
      const latest = readCursorsState(this.paths);
      if (latest.stateRevision !== authority.stateRevision || latest.paused || latest.abandoned) return latest;
      const message = error instanceof Error ? error.message : String(error);
      this.log(`Owner action required: finalization publication failed: ${message}`);
      return this.mutate(latest, (current) => {
        appendJournal(
          this.paths,
          { type: "publication-failed", details: { error: message, branch, finalSha, url: openedUrl } },
          this.now()
        );
        return cursorsStateSchema.parse({
          ...current,
          publication: {
            status: "failed",
            finalSha,
            branch,
            url: openedUrl,
            error: message,
            attempts: current.publication.attempts + 1
          },
          updatedAt: this.now()
        });
      });
    }
  }

  /** Put every review and answer on the pull request. A failure is saved and retried; it never undoes publication. */
  private async recordReviewComment(start: StartState, cursors: CursorsState, url: string, finalSha: string): Promise<CursorsState> {
    const outcome = finalReviewOutcome(start, cursors);
    const saved = cursors.finalReview?.comment;
    if (!outcome.chain?.rounds.length || (saved?.finalSha === finalSha && saved.id !== null)) return cursors;
    const lock = containedPath(this.paths.issueRoot, "final-review-comment.lock");
    let token: string | null = null, id: number | null = null, warning: string | null = null;
    try {
      const repository = githubRepositoryFromOrigin(start.origin);
      const pull = Number(/\/pull\/([1-9]\d*)\/?$/.exec(url)?.[1]);
      if (repository === null || !Number.isSafeInteger(pull)) throw new Error(`Cannot identify the pull request from ${url}`);
      assertNoSymlink(this.paths.coordRoot, lock);
      for (let attempt = 0; attempt < 10 && token === null; attempt += 1) {
        if (attempt > 0) await this.sleep(start.pollIntervalMs);
        token = tryAcquireLock(this.paths.coordRoot, lock);
      }
      if (token === null) throw new Error("Another coordinator is still recording it");
      this.authority(cursors, true);
      const marker = finalReviewMarker(start.issueSessionId, finalSha);
      id = await publishFinalReviewComment({ repository, pull, marker, cwd: this.mirror.path, runner: this.githubRunner,
        body: renderFinalReviewComment({ repository, finalSha, marker, outcome }),
        bodyPath: containedPath(this.paths.issueRoot, "final-review-comment.md") });
    } catch (error) {
      if (error instanceof StateConflictError) throw error;
      warning = error instanceof Error ? error.message : String(error);
    } finally {
      if (token !== null) releaseLock(lock, token);
    }
    this.authority(cursors, true);
    this.log(warning === null ? `[OK] Final review record posted on ${url}.`
      : `[WARN] The final review record is not on ${url}: ${warning}. Run coord again for this issue to retry it.`);
    return this.mutate(cursors, (current) => {
      appendJournal(this.paths, { type: "final-review-comment", details: { url, finalSha, id, warning,
        eventId: `final-review-comment:${finalSha}:${id ?? sha256(warning ?? "")}` } }, this.now());
      return cursorsStateSchema.parse({ ...current, finalReview: { ...current.finalReview, comment: { finalSha, id, warning } }, updatedAt: this.now() });
    });
  }

  private persistDerivedDecision(
    cursors: CursorsState,
    kind: "plan-selection" | "implementation-selection" | "consensus",
    derive: (current: CursorsState, now: string, supersedes: string | null) => DerivedDecisionRecord | null,
    advance: Extract<MachineDecision, { type: "advance-step" }> |
      ((persisted: CursorsState) => Extract<MachineDecision, { type: "advance-step" }> | null)
  ): CursorsState {
    const slot =
      kind === "plan-selection"
        ? "planSelection"
        : kind === "implementation-selection"
          ? "implementationSelection"
          : "consensus";
    const lastEvent = readJournal(this.paths)
      .filter((event) => event.type === "decision-derived" && event.details.kind === kind)
      .at(-1);
    const lastDecisionId =
      typeof lastEvent?.details.decisionId === "string" ? lastEvent.details.decisionId : null;
    const next = this.mutate(cursors, (current) => {
      const existing = current.derived[slot];
      let record = derive(current, this.now(), existing?.decisionId ?? lastDecisionId);
      if (record === null) throw new Error(`Cannot derive ${kind} from the current accepted evidence.`);
      if (lastDecisionId === record.decisionId && lastEvent !== undefined) {
        record = {
          ...record,
          supersedes:
            typeof lastEvent.details.supersedes === "string" ? lastEvent.details.supersedes : null,
          decidedAt: lastEvent.at
        } as DerivedDecisionRecord;
      }
      if (existing?.decisionId === record.decisionId) return current;
      const event = appendJournal(
        this.paths,
        {
          type: "decision-derived",
          details: derivedDecisionJournalDetails(record)
        },
        record.decidedAt
      );
      record = { ...record, decidedAt: event.at } as DerivedDecisionRecord;
      return cursorsStateSchema.parse({
        ...current,
        derived: { ...current.derived, [slot]: record },
        // The first agreement stays the authority: a smaller roster may confirm it, never widen it.
        ...(record.kind !== "consensus" || !finalReviewEnabled(readStartState(this.paths)) || finalAuthority(current) !== null ? {}
          : { finalReview: { assignment: null, skipped: null, ...current.finalReview, authority: consensusAuthority(current, record) } }),
        updatedAt: record.decidedAt
      });
    });
    const transition = typeof advance === "function" ? advance(next) : advance;
    return transition === null ? next : this.advance(next, transition);
  }

  private applyDerivedPlanSelection(cursors: CursorsState): CursorsState {
    return this.persistDerivedDecision(
      cursors,
      "plan-selection",
      (current, now, supersedes) => computePlanSelectionDerived(current, now, supersedes),
      {
        type: "advance-step",
        from: "R3.plan-ballot",
        to: "R3.plan-revise",
        round: 1
      }
    );
  }

  private applyDerivedImplementationSelection(cursors: CursorsState): CursorsState {
    return this.persistDerivedDecision(
      cursors,
      "implementation-selection",
      (current, now, supersedes) => computeImplementationSelectionDerived(current, now, supersedes),
      {
      type: "advance-step",
      from: "R5.compare-ballot",
      to: "R6.revise",
      round: 1
      }
    );
  }

  private async applyDerivedConsensus(start: StartState, cursors: CursorsState, round: number): Promise<CursorsState> {
    const record = computeConsensusDerived(cursors, round, this.now());
    const capped = record?.algorithm === "revision-limit-active-roster-v1";
    let requiredPolicyDigest: string | undefined;
    if (reviewVerificationEnabled(start) && record !== null) {
      const author = cursors.derived.implementationSelection?.reviser ??
        record.inputs.find((entry) => entry.kind === "revision")?.agent;
      if (author === undefined) throw new StateConflictError("Cannot verify consensus pin without its authorized author.");
      const plan = await this.resolveFullVerificationPlan(start, cursors, author, record.consensusPin);
      this.authority(cursors);
      requiredPolicyDigest = plan.policyDigest;
      if (matchingReviewVerification(start, cursors, {
        productPin: record.consensusPin,
        policyDigest: requiredPolicyDigest,
        status: "passed"
      }) === undefined) {
        throw new StateConflictError(`Consensus pin ${record.consensusPin} lacks a passing coordinator review verification.`);
      }
    }
    return this.persistDerivedDecision(
      cursors,
      "consensus",
      (current, now, supersedes) => {
        const derived = computeConsensusDerived(current, round, now, supersedes);
        if (derived !== null && requiredPolicyDigest !== undefined) {
          if (matchingReviewVerification(start, current, {
            productPin: derived.consensusPin,
            policyDigest: requiredPolicyDigest,
            status: "passed"
          }) === undefined) {
            throw new StateConflictError(`Consensus pin ${derived.consensusPin} lacks a passing coordinator review verification.`);
          }
        }
        return derived;
      },
      (persisted) => {
        const next = capped ? { stepId: "R6.follow-up" as const, round } : postConsensusStep(start, persisted);
        return next === null ? null : { type: "advance-step", from: "R6.ballot", to: next.stepId, round: next.round };
      }
    );
  }

  private async applyDecisions(start: StartState, cursors: CursorsState, decisions: readonly MachineDecision[]): Promise<CursorsState> {
    let next = cursors;
    for (const decision of decisions) {
      if (next.paused || next.abandoned) return next;
      const previous = next;
      if (decision.type === "prepare-action") {
        if (bindOwnerGuidance(next, decision.stepId, decision.round, this.now()) !== next) {
          next = this.mutate(next, (current) => {
            // The revision CAS rejects concurrent owner changes; derive the
            // snapshot from the locked state as well, rather than a prior copy.
            const bound = bindOwnerGuidance(current, decision.stepId, decision.round, this.now());
            const snapshot = bound.ownerGuidance!.bound!;
            const event = appendJournal(this.paths, { type: "owner-guidance-bound", details: {
              stepId: snapshot.stepId, round: snapshot.round, generation: snapshot.generation,
              entryIds: snapshot.entries.map((entry) => entry.id),
              eventId: `guidance-bound:${snapshot.generation}:${snapshot.stepId}:${snapshot.round}`
            } }, snapshot.boundAt);
            return { ...bound, ownerGuidance: { ...bound.ownerGuidance!, bound: { ...snapshot, boundAt: event.at } } };
          });
        }
        this.logPhase(start, next);
        next = decision.stepId === "R6.final-review" ? this.reserveReview(start, next, decision.agent, decision.round)
          : await this.prepareAction(start, next, decision.agent, decision.stepId, decision.round);
      } else if (decision.type === "begin-amendment") next = this.beginAmendment(next, decision);
      else if (decision.type === "resolve-amendment") next = this.resolveAmendment(next, decision.approved);
      else if (decision.type === "accept-submission") next = this.accept(start, next, decision);
      else if (decision.type === "accept-response") next = this.acceptResponse(start, next, decision);
      else if (decision.type === "publish-ballot-batch") {
        next = await this.publishBallotBatch(start, next, decision);
      } else if (decision.type === "reissue-action") next = await this.reissue(start, next, decision.agent, decision.outstanding);
      else if (decision.type === "retry-verification") {
        next = this.mutate(next, (current) =>
          replaceCursor(current, decision.agent, { status: "intent", outstanding: [...decision.outstanding] }, this.now())
        );
      } else if (decision.type === "derive-plan-selection") {
        next = this.applyDerivedPlanSelection(next);
      } else if (decision.type === "derive-implementation-selection") {
        next = this.applyDerivedImplementationSelection(next);
      } else if (decision.type === "derive-consensus") {
        next = await this.applyDerivedConsensus(start, next, decision.round);
      } else if (decision.type === "advance-step") {
        next = this.advance(next, decision);
      } else if (decision.type === "retire-terminal-question") {
        next = this.mutate(next, (current) => {
          if (current.ownerQuestion?.id !== decision.questionId) return current;
          appendJournal(this.paths, { type: "owner-question-retired", details: {
            questionId: decision.questionId, reason: "third-revision closeout", eventId: `retire-question:${decision.questionId}`
          } }, this.now());
          return { ...current, ownerQuestion: null, updatedAt: this.now() };
        });
      } else if (decision.type === "owner-action-required") {
        if (next.ownerQuestion === null) {
          next = this.mutate(next, (current) => {
            const id = this.actionId();
            appendJournal(
              this.paths,
              {
                type: "owner-question",
                details: {
                  id,
                  kind: decision.kind,
                  round: decision.round,
                  allowedAnswers: decision.allowedAnswers,
                  reason: decision.reason
                }
              },
              this.now()
            );
            return cursorsStateSchema.parse({
              ...current,
              ownerQuestion: {
                id,
                kind: decision.kind,
                round: decision.round,
                allowedAnswers: [...decision.allowedAnswers],
                createdAt: this.now()
              },
              updatedAt: this.now()
            });
          });
        }
        this.log(
          `Owner action required: ${decision.reason}. Answer with: ${issueCommand(`answer ${next.ownerQuestion?.id ?? "<question-id>"} <${decision.allowedAnswers.join("|")}>`, start.issue, start.coordRoot)}`
        );
      }
      if (next.issueCursor.stepId !== previous.issueCursor.stepId ||
          next.issueCursor.round !== previous.issueCursor.round || next.completed !== previous.completed) {
        this.logPhase(start, next, previous);
      }
    }
    return this.retireActions(next);
  }

  private async waitForPoll(milliseconds: number, signal?: AbortSignal): Promise<void> {
    if (!signal) return this.sleep(milliseconds);
    if (signal.aborted) return;
    let onAbort!: () => void;
    const aborted = new Promise<void>(resolve => { onAbort = resolve; });
    signal.addEventListener("abort", onAbort, { once: true });
    try { await Promise.race([aborted, this.sleep(milliseconds, signal)]); }
    finally { signal.removeEventListener("abort", onAbort); }
  }

  private finishHooks(start: StartState, cursors: CursorsState, wait: boolean, signal?: AbortSignal): Promise<CursorsState> {
    if (!start.postComplete?.length) return Promise.resolve(cursors);
    const consensusSha = deriveBoundInputs(start, cursors, "R7.finalize", null).find(input => input.kind === "consensus")?.commitSha ??
      cursors.derived.consensus?.consensusPin ?? "";
    return runPostComplete(this.paths, start, cursors, {
      runner: this.processRunner, now: this.now, log: this.log, sleep: (ms, stop) => this.waitForPoll(ms, stop), wait, signal, consensusSha
    });
  }

  async runTick(options: { observeOnly?: boolean; signal?: AbortSignal } = {}): Promise<CursorsState> {
    const start = readStartState(this.paths);
    try {
      let cursors = readCursorsState(this.paths);
      this.rangesThisTick.clear();
      this.ownerAttemptsThisTick.clear();
      for (const request of this.ownerReminders.splice(0)) {
        if (cursors.abandoned || cursors.completed) break;
        this.ownerAttemptsThisTick.add(request.agent);
        await this.sendOwnerReminder(start, request);
        cursors = readCursorsState(this.paths);
      }
      if (cursors.abandoned) return cursors;
      if (cursors.completed) return options.observeOnly ? cursors : await this.finishHooks(start, cursors, false, options.signal);
      this.logPhase(start, cursors, undefined, false);
      for (const agent of start.agents) {
        if (cursors.activeRoster.includes(agent.id)) {
          ingestContainmentProbe(this.paths, agent.root, agent.id);
          this.ingestVerificationMeasurements(this.paths, agent.root, agent.id, start, this.now());
        }
      }
      for (const agent of cursors.activeRoster) {
        if (!this.ownerAttemptsThisTick.has(agent)) cursors = this.reconcileSubmitted(cursors, agent);
        // Observation only, so it also runs while held.
        this.consumeReady(cursors, agent);
      }
      if (cursors.paused) {
        // Observation-only while held: no preparation, delivery, acceptance or publication.
        for (const agent of cursors.activeRoster) {
          if (!cursors.paused) break;
          if (this.ownerAttemptsThisTick.has(agent)) continue;
          cursors = await this.observeResources(start, cursors, agent);
        }
        return cursors;
      }
      // A pause can be released after run() skips initialization but before
      // this read. Keep that poll effect-free until initialization succeeds.
      if (options.observeOnly === true) return cursors;
      cursors = this.retireActions(cursors);
      cursors = await this.superviseReview(start, cursors);
      if (cursors.paused) return cursors;
      const observations: EvidenceObservation[] = [];

      for (const dropped of cursors.droppedAgents) clearCompletion(agentRuntimePaths(this.paths, dropped).complete);
      for (const agent of cursors.activeRoster) {
      if (cursors.paused) return cursors;
      const cursor = cursors.agents[agent];
      if (cursor === undefined || cursor.actionId === null || cursor.stepId === null) continue;
      // A reserved final review has nothing to send or accept until it is published.
      if (cursor.status === "idle") continue;
      const runtime = agentRuntimePaths(this.paths, agent);
      const retry = cursors.finalRetry;
      const completion = retry && retry.agent === agent && retry.actionId === cursor.actionId
        ? { status: "valid" as const, kind: "sha" as const, sha: retry.submissionSha }
        : readCompletion(runtime.complete);
      if (cursors.actionSafety[agent]?.scrollbackWait !== undefined &&
          (completion.status !== "missing" || currentScrollbackWait(cursors, agent, readAgentLifecycle(this.paths)) === undefined)) {
        cursors = this.clearScrollbackWait(cursors, agent);
      }
      if (completion.status !== "missing") {
        const identity = `${cursor.actionId}:${JSON.stringify(completion)}`;
        if (this.receiptMessages.get(agent) !== identity) {
          this.receiptMessages.set(agent, identity);
          this.log(`[WAIT] ${agent}: completion marker received; checking the submission.`);
        }
      }
      if (!this.ownerAttemptsThisTick.has(agent) && this.terminal !== null && ["ordered", "intent", "verifying"].includes(cursor.status)) {
        cursors = this.ensureActionSafety(cursors, agent, cursor.actionId);
        cursors = await this.observeResources(start, cursors, agent);
        if (cursors.paused) return cursors;
        // A submitted review is settled before its reviewer's exit is considered.
        if (completion.status === "missing" || this.reviewAssignment(cursors, agent, cursor.actionId) === null) {
          cursors = await this.observeUnfinished(start, cursors, agent, cursor.actionId);
        }
        if (cursors.paused) return cursors;
      }
      if (completion.status === "missing") {
        if (this.ownerAttemptsThisTick.has(agent)) continue;
        if (this.terminal !== null) {
          if (cursor.status === "ordered") {
            cursors = await this.maybeLifecycleNudge(start, cursors, agent, cursor.actionId);
            if (cursors.paused) return cursors;
            cursors = await this.watchOwedWork(start, cursors, agent, cursor.actionId);
            if (cursors.paused) return cursors;
          }
        }
        continue;
      }

      if (completion.status === "malformed") {
        cursors = await this.reissue(start, cursors, agent, [completion.message]);
        continue;
      }

      const submissionMode = STEP_DEFINITIONS[cursor.stepId].submissionMode;
      const round = roundForStep(cursor.stepId, cursors.issueCursor.round);

      if (submissionMode === "response") {
        if (completion.kind !== "response") {
          cursors = await this.reissue(start, cursors, agent, [
            "response actions require a `response <actionId>` completion marker, not a commit SHA"
          ]);
          continue;
        }
        if (completion.actionId !== cursor.actionId) {
          cursors = await this.reissue(start, cursors, agent, [
            `response marker actionId ${completion.actionId} does not match ordered action ${cursor.actionId}`
          ]);
          continue;
        }

        const responsePath = agentResponsePath(this.paths, agent, cursor.actionId);
        const read = readAgentResponse(responsePath, this.paths.issueRoot);
        if (read.status === "missing") {
          cursors = await this.reissue(start, cursors, agent, [
            `response file is missing at ${responsePath}; write the JSON response before the completion marker`
          ]);
          continue;
        }
        if (read.status !== "read") {
          cursors = await this.reissue(start, cursors, agent, [
            `response file at ${responsePath} is ${read.status}`
          ]);
          continue;
        }

        const planChoices = acceptedAt(cursors, "R2.plan").map((submission) => submission.agent);
        const implementationChoices = acceptedAt(cursors, "R4.implement").map((submission) => submission.agent);
        const eligibleChoices =
          cursor.stepId === "R3.plan-ballot"
            ? planChoices
            : cursor.stepId === "R5.compare-ballot"
              ? implementationChoices
              : [];
        const parsed = parseBallotResponse(
          read.bytes.toString("utf8"),
          cursor.stepId,
          cursor.actionId,
          eligibleChoices
        );
        if (!parsed.ok) {
          cursors = await this.reissue(start, cursors, agent, parsed.outstanding);
          continue;
        }

        const digest = responseDigest(read.bytes);
        cursors = this.mutate(cursors, (current) => {
          appendJournal(
            this.paths,
            {
              type: "intent-seen",
              agent,
              actionId: cursor.actionId as string,
              details: { kind: "response", responseSha256: digest }
            },
            this.now()
          );
          return replaceCursor(current, agent, { status: "verifying", submissionSha: null }, this.now());
        });

        const value = parsed.value;
        observations.push({
          agent,
          actionId: cursor.actionId,
          submissionSha: digest,
          status: "satisfied",
          outstanding: [],
          responseSha256: digest,
          rationale: value.rationale,
          ...("requiredChanges" in value ? { requiredChanges: value.requiredChanges } : {}),
          ...("choice" in value ? { choice: value.choice } : {}),
          ...("disposition" in value ? { disposition: value.disposition } : {})
        });
        continue;
      }

      if (completion.kind !== "sha") {
        cursors = await this.reissue(start, cursors, agent, [
          "git actions require a 40-character commit SHA completion marker, not a response marker"
        ]);
        continue;
      }

      const replacement = retry?.repeated && retry.agent === agent && retry.actionId === cursor.actionId
        ? await this.replacementFinalization(start, cursors, retry) : undefined;
      const submissionSha = replacement?.submissionSha ?? completion.sha;
      cursors = this.mutate(cursors, (current) => {
        appendJournal(
          this.paths,
          { type: "intent-seen", agent, actionId: cursor.actionId as string, submissionSha, details: {} },
          this.now()
        );
        return replaceCursor(current, agent, { status: "verifying", submissionSha }, this.now());
      });
      const approvedPaths = await resolveApprovedPaths(this.mirror, cursors, cursor.stepId);
      this.authority(cursors);
      const order = buildOrder(
        this.paths,
        start,
        cursors,
        agent,
        cursor.stepId,
        round,
        cursor.actionId,
        cursor.outstanding,
        approvedPaths
      );
      let observation = replacement ?? await evaluateEvidence(order, submissionSha, this.mirror as EvidenceMirror, () =>
        this.authority(cursors)
      );
      this.authority(cursors);
      observation = await this.verifyFollowUpIssue(start, order, observation);
      this.authority(cursors);
      try {
        cursors = await this.prepareCheckAmendment(start, order, observation, cursors);
      } catch (error) {
        if (error instanceof StateConflictError) throw error;
        observation = { ...observation, status: "rejected", outstanding: [`Cannot adopt check proposal: ${error instanceof Error ? error.message : String(error)}`] };
      }
      const final = await this.verifyFinalizationChecks(start, order, observation, cursors);
      if (final.finalRetry) {
        const pending = final.finalRetry;
        const paused = this.mutate(cursors, current => {
          const now = this.now();
          appendJournal(this.paths, { type: "paused", agent, actionId: order.actionId, details: { finalRetry: pending } }, now);
          return setPaused({ ...current, finalRetry: pending }, true, now);
        });
        this.log(finalRetryMessage(start, pending, true));
        return paused;
      }
      if (final.correction) {
        this.authority(cursors);
        cursors = await this.reissue(start, cursors, agent, final.outstanding, final.correction);
        continue;
      }
      observation = final;
      this.authority(cursors);
      observation = await this.verifyCandidateChecks(start, order, observation, cursors);
      this.authority(cursors);
      const preAccepted = await this.verifyPreAcceptanceFullChecks(start, order, observation, cursors);
      if (preAccepted.pausedCursors !== undefined) return preAccepted.pausedCursors;
      cursors = preAccepted.cursors;
      observation = preAccepted.observation;
      this.authority(cursors);
      observation = await this.checkFinalReviewVerification(start, order, observation, cursors);
      this.authority(cursors);
      observations.push(observation);
      }

      if (cursors.paused) return cursors;

      const pendingBatch = pendingOrFailedBallotBatch(
        cursors,
        cursors.issueCursor.stepId,
        roundForStep(cursors.issueCursor.stepId, cursors.issueCursor.round)
      );
      if (pendingBatch !== null && pendingBatch.status === "pending") {
        cursors = await this.publishBallotBatch(start, cursors, {
          type: "publish-ballot-batch",
          stepId: cursors.issueCursor.stepId,
          round: roundForStep(cursors.issueCursor.stepId, cursors.issueCursor.round)
        });
      }

      if (observations.length > 0) cursors = await this.applyDecisions(start, cursors, decide({ start, cursors, observations }));
      if (cursors.paused) return cursors;
      // A late drop retains the publication record, but its reduced ballot
      // batch and decision must be ready before publication can resume.
      if (cursors.issueCursor.stepId === "R7.finalize" &&
        (cursors.publication.status === "pending" || cursors.publication.status === "failed")) {
        cursors = await this.publishAcceptedFinalization(start, cursors);
        if (cursors.publication.status !== "completed") return cursors;
      }

      for (let progress = 0; progress < 4; progress += 1) {
        const decisions = decide({ start, cursors }).filter((decision) => decision.type !== "wait");
        if (decisions.length === 0) break;
        cursors = await this.applyDecisions(start, cursors, decisions);
        if (cursors.paused) return cursors;
        if (cursors.issueCursor.stepId === "R7.finalize" &&
          (cursors.publication.status === "pending" || cursors.publication.status === "failed")) {
          cursors = await this.publishAcceptedFinalization(start, cursors);
          if (cursors.publication.status !== "completed") return cursors;
        }
        if (decisions.every((decision) => decision.type === "owner-action-required")) break;
      }
      cursors = await this.maybeRunReviewVerification(start, cursors);
      if (cursors.paused) return cursors;
      const waiting = cursors.activeRoster
        .map((agent) => {
          const cursor = cursors.agents[agent];
          if (cursor === undefined) return null;
          if (cursor.status === "idle" && cursor.actionId === null) return null;
          return `${agent}=${cursor.status}${cursor.outstanding.length > 0 ? `(${cursor.outstanding.length} correction(s))` : ""}`;
        })
        .filter((item): item is string => item !== null);
      this.verbose(
        `tick ${cursors.issueCursor.stepId ?? "done"} roster=${cursors.activeRoster.join(",")} waiting=${waiting.join(";") || "none"}`
      );
      return cursors.completed ? await this.finishHooks(start, cursors, false, options.signal) : cursors;
    } catch (error) {
      if (error instanceof StateConflictError) return readCursorsState(this.paths);
      throw error;
    } finally {
      this.ownerAttemptsThisTick.clear();
    }
  }

  async run(signal?: AbortSignal): Promise<void> {
    const stopped = () => signal?.aborted === true;
    if (stopped()) return;
    const start = readStartState(this.paths);
    let cursors = readCursorsState(this.paths);
    const finished = (state: CursorsState): boolean => state.completed || state.abandoned;
    if (finished(cursors)) {
      const retry = pendingReviewComment(cursors);
      if (retry) cursors = await this.recordReviewComment(start, cursors, retry.url, retry.finalSha);
      cursors = await this.finishHooks(start, cursors, true, signal);
      this.log(renderIssueReport(start, cursors, readAgentLifecycle(this.paths)).trimEnd());
      return;
    }
    this.logPhase(start, cursors);
    // Pauses retain the runner, not workflow authority. runTick remains
    // observation-only while held, and manual pause also stops quota reads.
    let initialized = false;
    let terminalsRestored = false;
    let diagnosed = false;
    let lastPausedReport: string | null = null;
    while (!stopped()) {
      cursors = readCursorsState(this.paths);
      try {
        if (!finished(cursors)) {
          if (!initialized && !cursors.paused) {
            await this.initializeEffects();
            initialized = true;
            terminalsRestored = true;
          } else if (!terminalsRestored) {
            await this.restoreTerminals();
            terminalsRestored = true;
          }
          if (!diagnosed) { await this.reportStartup(); diagnosed = true; }
          if (stopped()) return;
          cursors = await this.runTick({ observeOnly: !initialized, signal });
        }
      } catch (error) {
        // An owner command can revoke initialization authority during a slow
        // mirror/UI effect. Reobserve on the next poll; never mask real errors.
        if (!(error instanceof StateConflictError)) throw error;
        cursors = readCursorsState(this.paths);
      }
      if (stopped()) return;
      if (finished(cursors)) {
        cursors = await this.finishHooks(start, cursors, true, signal);
        this.log(renderIssueReport(start, cursors, readAgentLifecycle(this.paths)).trimEnd());
        return;
      }
      const report = cursors.paused ? renderIssueReport(start, cursors, readAgentLifecycle(this.paths)).trimEnd() : null;
      if (report !== null && report !== lastPausedReport) this.log(report);
      lastPausedReport = report;
      await this.waitForPoll(start.pollIntervalMs, signal);
    }
  }
}
