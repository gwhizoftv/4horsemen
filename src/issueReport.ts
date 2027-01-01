import { NO_CHECKS } from "./projectChecks.js";
import { finalAuthority, finalReviewEnabled, finalReviewOutcome, selectFinalReviewer } from "./finalReview.js";
import { currentFinalRetry, currentReviewVerification, isGrokSeat, type BallotBatch, type CursorsState, type StartState } from "./state.js";
import { coordMergesPullRequest, describeWorkflowStep, roundForStep, type WorkflowStepId } from "./steps.js";
import { containmentCoverage } from "./agentLifecycle.js";
import { containmentPolicy } from "./shellGuard.js";
import { shellQuote } from "./agentHookSync.js";
import { redactDiagnostic } from "./resourceEvidence.js";
import { outstandingHooks } from "./postComplete.js";
import type { AgentLifecycleState } from "./agentLifecycle.js";

export const scrollbackWaitMessage = (agent: string): string =>
  `the ${agent} pane is scrolled back; scroll to the bottom to let coord send`;

/** A recorded delivery refusal, never merely an operator reading a working pane. */
export const currentScrollbackWait = (cursors: CursorsState, agent: string, lifecycle?: AgentLifecycleState) => {
  const safety = cursors.actionSafety[agent];
  const cursor = cursors.agents[agent];
  if (cursors.completed || cursors.abandoned || !cursors.activeRoster.includes(agent) ||
      cursor?.status !== "ordered" || cursor.actionId !== safety?.actionId) return undefined;
  const action = lifecycle?.agents[agent]?.action;
  if (action?.actionId === cursor.actionId && (action.delivery === "accepted" || action.workflowCompleteAt !== null)) return undefined;
  return safety?.scrollbackWait;
};

export const issueCommand = (command: string, issue: number, coordRoot: string): string =>
  `coord ${command} --issue ${issue} --coord-runtime ${shellQuote(coordRoot)}`;

const sharedFailureMessage = (failure: Pick<NonNullable<CursorsState["finalRetry"]>,
  "command" | "finalSha" | "candidateExcerpt" | "candidateLog" | "baselineSha" | "baselineExcerpt" | "baselineLog"> &
  { product: string; label: string }): string =>
  `Check ${failure.command} failed on both the ${failure.product} and frozen baseline.\n` +
  `${failure.label} ${failure.finalSha}: ${failure.candidateExcerpt} (log: ${failure.candidateLog})\n` +
  `Baseline ${failure.baselineSha}: ${failure.baselineExcerpt} (log: ${failure.baselineLog})\n`;

export const finalRetryMessage = (start: StartState, retry: NonNullable<CursorsState["finalRetry"]>, manualPaused: boolean): string => {
  if (retry.repeated) {
    return `Check ${retry.command} failed again on the unchanged approved commit.\n` +
      `Approved ${retry.finalSha}: ${retry.candidateExcerpt} (log: ${retry.candidateLog})\n` +
      `Previous failure log: ${retry.repeated.previousLog}\n${retry.repeated.baselineResult}` +
      (retry.baselineExcerpt ? `\n${retry.baselineExcerpt}` : "") +
      (retry.baselineLog ? ` (log: ${retry.baselineLog})` : "") + "\n" +
      (manualPaused ? `Repair the cause or have the agent submit a new cleanup commit, then run ${issueCommand("resume", start.issue, start.coordRoot)}.`
        : "Final verification of the approved commit is pending.");
  }
  return sharedFailureMessage({ ...retry, product: "approved commit", label: "Approved" }) +
  (manualPaused ? `Repair the shared failure and run ${issueCommand("resume", start.issue, start.coordRoot)} to verify the approved commit again.`
    : "Final verification of the approved commit is pending.");
};

/** Why full checks paused the issue during review, or null when they did not. */
export const reviewFailureMessage = (start: StartState, cursors: CursorsState): string | null => {
  const record = currentReviewVerification(start, cursors)?.record;
  if (record?.awaitingOwner !== true) return null;
  const result = record.checkResults.at(-1);
  const command = result?.name ?? "selection";
  const excerpt = record.excerpt || record.failure || "", log = result?.logPath ?? "none";
  const shared = record.status === "baseline-failed";
  const summary = shared
    ? sharedFailureMessage({ product: "review target", label: "Review target", command, finalSha: record.productPin,
      candidateExcerpt: excerpt, candidateLog: log, baselineSha: start.baselineSha,
      baselineExcerpt: record.baselineExcerpt, baselineLog: record.baselineLog })
    : `Check ${command} failed on the review target, and no revision or review is left to correct it.\n` +
      `Review target ${record.productPin}: ${excerpt} (log: ${log})\n`;
  return summary + (cursors.manualPaused
    ? `Repair the ${shared ? "shared failure" : "cause"} and run ${issueCommand("resume", start.issue, start.coordRoot)} to verify the review target again.`
    : "Verification of the review target is pending.");
};

const stageNames: Record<WorkflowStepId, string> = {
  "R1.join": "checking agent readiness", "R2.plan": "writing plans", "R3.review": "reviewing plans",
  "R3.plan-ballot": "choosing a plan", "R3.plan-revise": "revising the plan",
  "R3.plan-verify": "verifying the plan", "R4.implement": "implementing", "R4.amend-ballot": "reviewing scope changes",
  "R5.compare": "reviewing implementations", "R5.compare-ballot": "choosing an implementation",
  "R6.revise": "revising", "R6.ballot": "reviewing the revision", "R6.follow-up": "filing follow-up issues",
  "R6.final-review": "reviewing the final change", "R6.final-fix": "answering the final review", "R7.finalize": "finalizing"
};

/** One or two words per step for an agent's browser tab. */
export const stepLabels: Record<WorkflowStepId, string> = {
  "R1.join": "plan", "R2.plan": "plan", "R3.plan-revise": "plan",
  "R3.review": "plan review", "R3.plan-ballot": "plan review", "R3.plan-verify": "plan review", "R4.amend-ballot": "plan review",
  "R4.implement": "coding", "R6.revise": "coding", "R6.final-fix": "coding",
  "R5.compare": "code review", "R5.compare-ballot": "code review", "R6.ballot": "code review", "R6.final-review": "code review",
  "R6.follow-up": "finishing", "R7.finalize": "finishing"
};

/** Where the whole issue is, shown beside its number. A cursor's own round is a "pass", to keep it apart from Round N. */
export const roundHeading = ({ completed, issueCursor: { stepId, round } }: Pick<CursorsState, "completed" | "issueCursor">): string => {
  // The cursor stays at R7.finalize after an issue completes.
  if (completed) return "finished";
  // Follow-up issues are filed once. That step's round is the revision limit that led to it.
  const pass = stepId === "R6.follow-up" ? 1 : roundForStep(stepId, round) ?? 1;
  return `Round ${stepId.slice(1, stepId.indexOf("."))}: ${stageNames[stepId]}${pass > 1 ? ` (pass ${pass})` : ""}`;
};

export const holdDescription = (reason: CursorsState["holds"][number]["reason"]): string => ({
  "nudge-loop": "automatic reminder limit reached; inspect the agent, then use r to confirm four more sends",
  "delivery-uncertain": "a reminder may have been partly typed; inspect the agent before allowing another send",
  "harness-gone": "the agent terminal is unavailable; restore it before releasing this hold",
  "vendor-wait": "the agent application is waiting for its own retry",
  "vendor-failure": "the agent application reported a failure; inspect its terminal",
  unobservable: "the terminal or its session cannot be identified; restore terminal access and session reports before releasing this hold"
})[reason];

const finalization = (cursors: CursorsState) =>
  [...cursors.accepted].reverse().find((submission) => submission.stepId === "R7.finalize");

const latestBatchByUpdatedAt = (batches: readonly BallotBatch[]): BallotBatch | null => {
  if (batches.length === 0) return null;
  return [...batches].sort((left, right) => left.updatedAt.localeCompare(right.updatedAt)).at(-1) ?? null;
};

/** One scoped recovery command, shared by immediate hold logs and status. */
export const holdRecoveryCommand = (issue: number, cursors: CursorsState, hold: CursorsState["holds"][number], coordRoot: string): string => {
  const uniqueAgent = cursors.activeRoster.includes(hold.agent) &&
    cursors.holds.filter((entry) => entry.agent === hold.agent).length === 1;
  return `coord resume --issue ${issue} ` +
    (uniqueAgent ? `--agent ${hold.agent}` : `--hold ${hold.id}`) +
    (hold.reason === "nudge-loop" ? " --reset-nudge-budget" : "") + ` --coord-runtime ${shellQuote(coordRoot)}`;
};

/** Reviewer, waits, results and what is left for the owner; empty on runs without a final review. */
const finalReviewLines = (start: StartState, cursors: CursorsState): string[] => {
  if (!finalReviewEnabled(start)) return [];
  const outcome = finalReviewOutcome(start, cursors);
  const lines: string[] = [];
  const author = finalAuthority(cursors)?.author;
  // A skip while manually paused leaves the step here until the run resumes.
  const active = !cursors.completed && !cursors.abandoned && cursors.issueCursor.stepId === "R6.final-review" && outcome.skipped === null;
  if (author !== undefined) {
    for (const { round, review, fix } of outcome.chain?.rounds ?? []) {
      const count = (severity: string) => review.finalReview.findings.filter((finding) => finding.severity === severity).length;
      const answered = (disposition: string) => fix?.finalFix.dispositions.filter((entry) => entry.disposition === disposition).length;
      lines.push(`Final review ${round} by ${review.agent}: ${count("blocking")} blocking, ${count("minor")} minor; ${
        fix === null ? "no response from the author" : `the author fixed ${answered("fixed")} and rejected ${answered("rejected")}`}.`);
    }
    if (active) {
      const { agent, passedOver } = selectFinalReviewer(start, cursors, author);
      for (const entry of passedOver) lines.push(`Not the final reviewer: ${entry.agent}, which ${entry.reason}.`);
      const assignment = cursors.finalReview?.assignment;
      lines.push(assignment == null ? `Final reviewer: ${agent ?? "(none eligible)"}.`
        : assignment.waiting !== null ? `[WAIT] Final review ${assignment.round} by ${assignment.agent}: ${assignment.waiting}.`
          : `Final review ${assignment.round} by ${assignment.agent}: ${assignment.sessionId === null ? "starting a new session" : "under way in a new session"}.`,
      `Begin this review again: ${issueCommand(`restart-action --agent ${assignment?.agent ?? agent ?? "<agent>"}`, start.issue, start.coordRoot)}`,
      `Continue without it: ${issueCommand("skip-final-review", start.issue, start.coordRoot)}`);
    }
  }
  if (outcome.skipped !== null) lines.push(`[WARN] Final review skipped: ${outcome.skipped}.`);
  if (cursors.completed || cursors.issueCursor.stepId === "R7.finalize") {
    for (const warning of outcome.warnings) lines.push(`[WARN] ${warning} You must review it before merging.`);
  }
  const comment = cursors.finalReview?.comment;
  if (comment != null && comment.warning !== null) {
    lines.push(`[WARN] The final review record is not on the pull request: ${comment.warning}. Run coord ${start.issue} again to retry it.`);
  }
  return lines;
};

const cleanupPending = (start: StartState, state: CursorsState): boolean =>
  state.teardown?.exitCode === null || outstandingHooks(start, state);

export function completionStatus(start: StartState, state: CursorsState) {
  if (state.teardown?.exitCode || state.teardown?.warning || state.finalReview?.comment?.warning != null ||
      state.postComplete?.some(row => row.status === "failed"))
    return "Needs attention";
  if (cleanupPending(start, state)) return "Cleanup pending";
  return "Complete";
}

function completionLines(start: StartState, state: CursorsState) {
  const lines: string[] = [];
  if ((start.postComplete?.length ?? 0) > (state.postComplete?.length ?? 0)) {
    lines.push(`[WAIT] Post-completion hooks have not all started. If the coordinator stopped, run coord ${start.issue} again.`);
  }
  for (const hook of state.postComplete ?? []) {
    if (hook.status === "succeeded") continue;
    const error = redactDiagnostic(hook.error);
    const code = hook.exitCode === null ? "" : ` (exit ${hook.exitCode})`;
    lines.push(`[${hook.status === "failed" ? "WARN" : "WAIT"}] Post-completion hook '${hook.name}' ${hook.status}${code}.` +
      (error ? " " + error : "") + (hook.logPath ? " Log: " + hook.logPath : ""));
  }
  const cleanup = state.teardown;
  if (!cleanup) return lines;
  if (cleanup.exitCode === null) lines.push(`[WAIT] Cleanup is pending. If the coordinator stopped, run coord ${start.issue} again.`);
  else lines.push(`Cleanup exited with code ${cleanup.exitCode}.`);
  if (cleanup.warning) lines.push(`[WARN] ${cleanup.warning}`);
  if (cleanup.error) lines.push(`[ACTION] ${cleanup.error}`);
  for (const row of cleanup.refused ?? []) lines.push(`[ACTION] Clone reset refused for ${row.agent}: ${row.reason}`);
  if (cleanup.refused?.length) lines.push(`Resolve the reported problems, then run coord reset-clones ${start.issue} ` +
    `--config ${shellQuote(start.configPath)} --coord-runtime ${shellQuote(start.coordRoot)}.`);
  return lines;
}

function publicationLines(start: StartState, cursors: CursorsState, merges: boolean, pin: string | null): string[] {
  const lines: string[] = [];
  const url = cursors.publication.url;
  if (url !== null) lines.push(`Pull request: ${url}`);
  else if (pin !== null && cursors.publication.status === "not-required") {
    lines.push(
      `Pull request: none (legacy owner-only). Open a PR from the final commit, not from issue-${start.issue}/<agent>.`
    );
  } else if (cursors.publication.status === "failed") {
    lines.push(`Pull request: not opened (${cursors.publication.error ?? "publication failed"})`);
  } else if (cursors.completed) {
    lines.push("Pull request: pending publication");
  }
  if (cursors.publication.status === "completed" && url !== null) {
    lines.push(
      merges
        ? "Merge: coordinator merged this PR."
        : "Merge: owner merges this PR (draft until you mark it ready)."
    );
  } else if (cursors.publication.status === "failed" && url !== null && merges) {
    lines.push(`Merge: coordinator merge failed (${cursors.publication.error}). Merge at the URL above.`);
  }
  if (cursors.publication.error !== null && cursors.publication.status === "failed") {
    lines.push(`Error: ${cursors.publication.error}`);
  }
  return lines;
}

export function runOutcome(start: StartState, state: CursorsState, reopened = false): { code: number; text: string } {
  const r7 = finalization(state);
  const pin = state.publication.finalSha ?? r7?.productPin ?? null;
  const merges = state.completed || state.issueCursor.stepId === "R7.finalize"
    ? finalReviewOutcome(start, state).merges
    : coordMergesPullRequest(start.prPolicy);
  let code: number;
  let lines: string[];
  if (state.abandoned) {
    code = 4;
    lines = [`Issue ${start.issue}: Abandoned`];
  } else if (state.completed) {
    const pending = cleanupPending(start, state);
    const status = completionStatus(start, state);
    const failedPublication = state.publication.status === "failed";
    const header = pending
      ? `Issue ${start.issue}: Completed, but cleanup did not finish. Run coord ${start.issue} on the server to resume it.`
      : `Issue ${start.issue}: ${status}`;
    code = pending || failedPublication || status !== "Complete" ? 3 : 0;
    lines = [header, ...finalReviewLines(start, state), ...completionLines(start, state)];
  } else {
    code = 4;
    lines = [
      `Issue ${start.issue}: Detached`,
      reopened
        ? `The session was opened again. Run coord ${start.issue} to view the new one.`
        : `Resume with coord ${start.issue}.`
    ];
  }
  lines.push(...publicationLines(start, state, merges, pin));
  return { code, text: lines.join("\n") };
}

/**
 * What the owner needs after a run: who won, which commit is the PR head,
 * which branch coord pushed, evidence publication state, and whether they
 * still have to merge. Never exposes ballot choices, dispositions, rationales,
 * or pending response bytes.
 */
export const renderIssueReport = (
  start: StartState,
  cursors: CursorsState,
  lifecycle?: import("./agentLifecycle.js").AgentLifecycleState
): string => {
  const r7 = finalization(cursors);
  const acceptedImplementation = cursors.accepted
    .filter(
      (submission) =>
        submission.stepId === "R4.implement" && cursors.activeRoster.includes(submission.agent)
    )
    .at(-1);
  const pin = cursors.publication.finalSha ?? r7?.productPin ?? null;
  const chosen =
    cursors.derived.implementationSelection?.winner ?? acceptedImplementation?.agent ?? r7?.agent;
  const implementationPin =
    cursors.derived.implementationSelection?.implementationPin ??
    acceptedImplementation?.productPin ??
    r7?.productPin ??
    null;
  const branch = cursors.publication.branch;
  const result = cursors.completed ? completionStatus(start, cursors) : undefined;
  const phase = cursors.abandoned
    ? "abandoned"
    : cursors.paused
      ? "paused"
      : result
        ? result.toLowerCase()
        : (stageNames[cursors.issueCursor.stepId] ?? "running");
  // Until finalization the configured policy stands: a later review can still clear an objection.
  const merges = cursors.completed || cursors.issueCursor.stepId === "R7.finalize"
    ? finalReviewOutcome(start, cursors).merges : coordMergesPullRequest(start.prPolicy);
  const needsAction = cursors.paused || cursors.holds.length > 0 || cursors.ownerQuestion != null || cursors.publication.status === "failed";
  // A finished issue has no live containment risk; post-run agent state must not downgrade it.
  const uncertain = !cursors.completed && lifecycle !== undefined && cursors.activeRoster.some((id) => {
    const entry = lifecycle.agents[id];
    const root = start.agents.find((agent) => agent.id === id)?.root;
    return entry === undefined || entry.health !== "healthy" ||
      containmentCoverage(entry, root === undefined ? null : containmentPolicy(root, id)?.binding ?? null,
        start.guardReuse?.[id]).hook !== "active";
  });
  const cue = needsAction || result === "Needs attention" ? "[ACTION]" : uncertain ? "[WARN]" : result === "Complete" ? "[OK]" : "[WAIT]";
  // Labeled, not bare dashes: the report lands between log lines and the
  // interactive prompt, so the owner must see exactly where it begins and ends.
  const lines = [
    `==== coord status: issue ${start.issue} ====`,
    `${cue} Issue ${start.issue}: ${phase}`,
    `Pull request handling: ${cursors.completed && cursors.publication.status === "not-required" ? "you open and merge it (legacy owner-only)" : merges ? "coordinator opens and merges it" : "coordinator opens a draft; you review and merge"}.`,
    `Chosen agent: ${chosen ?? "(not selected yet)"}`,
    `Implementation commit: ${implementationPin ?? "(none)"}`,
    `Final commit (PR head): ${pin ?? "(none)"}`,
    `Published branch: ${branch ?? "(not pushed yet)"}`
  ];
  const startingModels = start.agents
    .filter((agent) => agent.model !== undefined)
    .map((agent) => `${agent.id}=${agent.model}`);
  if (startingModels.length > 0) {
    lines.push(`Starting models: ${startingModels.join(", ")}`);
  }
  const retry = currentFinalRetry(cursors);
  if (retry && retry.issueSessionId === start.issueSessionId && retry.baselineSha === start.baselineSha) {
    lines.push(finalRetryMessage(start, retry, cursors.manualPaused));
  }
  const reviewFailure = reviewFailureMessage(start, cursors);
  if (reviewFailure !== null) lines.push(reviewFailure);
  const amendment = cursors.checkAmendments?.at(-1);
  if ((amendment?.commands ?? start.checks).length === 0) lines.push(NO_CHECKS);
  for (const pending of start.pendingChecks ?? []) lines.push(`Pending future check: ${pending}`);
  if (amendment) {
    lines.push(`Added checks for ${amendment.authorizedPin}: ${amendment.additions.map((entry) => entry.proposal.description).join("; ")}`);
    lines.push(`Effective check policy: ${amendment.policyDigest}`);
    const checked = cursors.accepted.find((entry) => entry.stepId === "R7.finalize" && entry.policyDigest === amendment.policyDigest);
    lines.push(checked ? `Added checks verified at ${checked.productPin}.` : "Added checks await successful final verification.");
  }
  const conclusion = cursors.derived.consensus;
  if (conclusion?.round === start.maxRevisionRounds &&
    (conclusion.algorithm === "revision-limit-active-roster-v1" || cursors.acceptedResponses.some((response) =>
      response.stepId === "R6.ballot" && response.round === conclusion.round && response.disposition !== "approve"))) {
    lines.push(conclusion.algorithm === "unanimous-active-roster-v1"
      ? `Conclusion: remaining active agents unanimously approved revision ${conclusion.round} after agent drops; historical objections remain recorded.`
      : `Conclusion: revision ${conclusion.round} limit reached; objections deferred, not unanimous approval.`);
    for (const agent of conclusion.objectors ?? []) {
      if (!cursors.activeRoster.includes(agent)) continue;
      const receipt = cursors.accepted.find((submission) => submission.stepId === "R6.follow-up" &&
        submission.agent === agent && submission.followUp?.revisionCommitSha === conclusion.consensusPin);
      lines.push(receipt?.followUp === undefined
        ? `Follow-up pending: ${agent}. Inspect its action/access.` +
          (agent === cursors.derived.implementationSelection?.reviser
            ? " The authorized reviser must remain active; repair its filing access."
            : ` ${issueCommand(`drop ${agent}`, start.issue, start.coordRoot)} removes it from the remaining obligations.`)
        : `Follow-up filed by ${agent}: ${receipt.followUp.url}`);
    }
    if (cursors.droppedAgents.length > 0) lines.push(`Dropped agents: ${cursors.droppedAgents.join(", ")}; historical objections are not approvals or filing receipts.`);
  }
  lines.push(...finalReviewLines(start, cursors));
  if (cursors.completed) lines.push(...completionLines(start, cursors));
  if (cursors.manualPaused) lines.push(`Manual pause: active (${issueCommand("resume", start.issue, start.coordRoot)} clears only this pause).`);
  for (const agent of cursors.activeRoster) {
    const wait = currentScrollbackWait(cursors, agent, lifecycle);
    if (wait === undefined) continue;
    lines.push(cursors.paused
      ? `[WAIT] Last observed scrollback wait for ${agent} at ${wait.lastReminderAt}; automatic delivery is paused.`
      : `[WAIT] ${scrollbackWaitMessage(agent)}`);
  }
  for (const hold of cursors.holds) {
    const sends = cursors.actionSafety[hold.agent]?.sends ?? 0;
    const evidence = hold.evidence ?? null;
    const cause = evidence === null ? "No provider failure confirmed" : `cause ${evidence.failureClass} (${evidence.vendor}, ${evidence.classConfidence})`;
    // An exact provider epoch is when to recheck, never a promise of availability.
    const reset = hold.resetsAt === null ? "provider recovery time unknown" : `provider reset ${hold.resetsAt} (recheck time, not guaranteed availability)`;
    lines.push(`[ACTION] Hold ${hold.id}: ${hold.agent}: ${holdDescription(hold.reason)}; sends ${sends}/4.`);
    lines.push(`${cause}; ${reset}. Who acts next: ${hold.retryOwner === "vendor" ? "the agent application's own retry" : "you"}.`);
    if (evidence !== null && evidence.windows.length > 0) {
      lines.push(`Blocked windows: ${evidence.windows.map((window) =>
        `${window.limitId}/${window.window} ${window.usedPercent ?? "?"}% (resets ${window.resetsAt ?? "unknown"})`).join("; ")}.`);
    }
    if (evidence?.detail !== null && evidence?.detail !== undefined) lines.push(`Vendor detail (redacted): ${evidence.detail}`);
    lines.push(`Recovery: inspect the agent, then ${holdRecoveryCommand(start.issue, cursors, hold, start.coordRoot)}`);
  }
  if (cursors.paused) {
    lines.push("The running coordinator waits and continues after all pauses are released; add --run to resume only if the coordinator was stopped.");
  }
  for (const agent of new Set(cursors.holds.map((hold) => hold.agent))) {
    const safety = cursors.actionSafety[agent];
    const resource = safety?.resource;
    if (resource === undefined || (resource.starts === 0 && resource.nextAt === null && resource.terminal === null)) continue;
    if (resource.terminal !== null) {
      lines.push(`Resource observation (${agent}): stopped (${resource.terminal}); owner release required.`);
      if (resource.terminal.includes("reaped")) {
        lines.push(`Before any further quota read, confirm no codex app-server is running for the bound home, then remove its record under ${start.coordRoot}/resource-bindings/.`);
      }
    } else if (resource.nextAt !== null) {
      lines.push(`Resource observation (${agent}): next automatic check at ${resource.nextAt}; quota reads ${resource.starts}/6.`);
    } else {
      lines.push(`Resource observation (${agent}): none scheduled; owner release required. Quota reads ${resource.starts}/6.`);
    }
  }
  lines.push(...publicationLines(start, cursors, merges, pin));

  const evidenceBranch = cursors.evidence.branch;
  const evidenceTip = cursors.evidence.tip;
  if (evidenceBranch !== null) {
    lines.push(
      `Evidence branch: ${evidenceBranch}` +
        (evidenceTip !== null ? ` (latest published tip ${evidenceTip})` : " (no published tip yet)")
    );
  } else {
    lines.push("Evidence branch: (none yet)");
  }

  const pending = cursors.ballotBatches.filter((batch) => batch.status === "pending");
  const failed = cursors.ballotBatches.filter((batch) => batch.status === "failed");
  const pendingLatest = latestBatchByUpdatedAt(pending);
  const failedLatest = latestBatchByUpdatedAt(failed);
  if (pendingLatest !== null) {
    lines.push(
      `Evidence publication: pending (${pendingLatest.kind}` +
        (pendingLatest.round === null ? "" : ` round ${pendingLatest.round}`) +
        `, commit ${pendingLatest.commitSha})`
    );
  } else if (failedLatest !== null) {
    lines.push(
      `Evidence publication: failed (${failedLatest.kind}` +
        (failedLatest.round === null ? "" : ` round ${failedLatest.round}`) +
        `${failedLatest.error === null ? "" : `: ${failedLatest.error}`})`
    );
  } else if (cursors.ballotBatches.some((batch) => batch.status === "published")) {
    lines.push("Evidence publication: published");
  }

  if (lifecycle !== undefined) {
    for (const agent of start.agents) {
      const entry = lifecycle.agents[agent.id];
      if (!cursors.activeRoster.includes(agent.id)) continue;
      if (entry === undefined) { lines.push(`[WARN] Agent ${agent.id}: no activity report yet; inspect the terminal and hook setup.`); continue; }
      const alert = entry.degradedCause === null ? "" : `, alert=${entry.degradedCause}`;
      // Completed runs are judged by their in-run corroboration, not the clone's later policy bytes.
      const coverage = containmentCoverage(entry, cursors.completed ? undefined : containmentPolicy(agent.root, agent.id)?.binding ?? null,
        start.guardReuse?.[agent.id]);
      const probe = entry.containment?.probe;
      const delivery = { ordered: "task file published; not yet sent", injected: "task message sent",
        accepted: "agent acknowledged the task" };
      const watchdog = entry.action?.waitReportedAt != null ? "; quiet, waiting on the owner"
        : entry.action?.resentAt != null ? "; resent after a quiet minute" : "";
      lines.push(
        `Agent ${agent.id}: ${entry.action === null ? "no current task" : delivery[entry.action.delivery]}` +
        `${entry.ready === null ? "" : "; ready for its next action"}${watchdog}; activity reports ${entry.health}${alert}` +
        `, containment hook=${coverage.hook}` +
        (coverage.reused ? `, reused from issue ${coverage.reused.issue}` : "") +
        ` shim=${coverage.shim}` +
        (entry.sessionId === null ? " (session identity unavailable)" : "") +
        (probe ? ` (agent-observed ${probe.at}, session=${probe.sessionId}, vendor=${probe.vendorVersion}, policy=${probe.policyRevision})` : "")
      );
      if (entry.action?.workflowCompleteAt != null) lines.push(`  [OK] ${agent.id}: submission validated and accepted.`);
      if (isGrokSeat(agent.id)) {
        const guard = cursors.completed || containmentPolicy(agent.root, agent.id) !== null ? "" : "; its Git guard is missing or changed, so re-run coord install";
        lines.push(`  [WARN] ${agent.id}: runs Grok Build, which reports no turn, token or usage signals; follow its terminal and ready receipts${guard}.`);
      }
      if (coverage.hook !== "active") lines.push(`  [WARN] ${agent.id}: runtime hook trust/activity not yet verified; inspect the terminal's trust prompt and hook setup.`);
    }
  }
  lines.push(`Active step: ${stageNames[cursors.issueCursor.stepId]} (${describeWorkflowStep(cursors.issueCursor.stepId, cursors.issueCursor.round)})`,
    `Active roster: ${cursors.activeRoster.join(", ")}`, `Queued guidance: ${cursors.ownerGuidance?.pending.length ?? 0}`,
    `==== end coord status: issue ${start.issue} ====`);
  return `${lines.join("\n")}\n`;
};
