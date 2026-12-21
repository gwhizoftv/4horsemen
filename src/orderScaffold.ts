import { computeInputSetHash, revisionProductInputs } from "./evidence.js";
import { PRESERVATION_NOTE, type BoundInput, type WorkflowStepId } from "./steps.js";

export type ArtifactScaffoldContext = {
  stepId: WorkflowStepId;
  issue: number;
  issueSessionId: string;
  agent: string;
  baselineSha: string;
  automationDigest: string;
  inputs: readonly BoundInput[];
  eligibleChoices: readonly string[];
  round: number | null;
  approvedPaths: readonly string[];
  actionId?: string;
  scopeHash?: string;
  requiredChangeIds?: readonly string[];
  followUp?: { repository: string; parentUrl: string; key: string };
  revisionLimit?: boolean;
};

const PLACEHOLDER_SHA = "<40-lowercase-hex-commit-sha>";

const common = (ctx: ArtifactScaffoldContext) => ({
  protocolVersion: 1 as const,
  issue: ctx.issue,
  issueSessionId: ctx.issueSessionId,
  agent: ctx.agent
});

const withHash = (ctx: ArtifactScaffoldContext) => ({
  ...common(ctx),
  inputSetHash: computeInputSetHash(ctx.inputs)
});

/**
 * Full minimal JSON body for JSON evidence steps. Known bindings are filled;
 * agent-authored commit SHAs use an explicit placeholder the agent must replace.
 */
export const artifactScaffoldValue = (ctx: ArtifactScaffoldContext): Record<string, unknown> | null => {
  switch (ctx.stepId) {
    case "R1.join":
      return {
        ...common(ctx),
        artifact: "participation-ready",
        baselineSha: ctx.baselineSha,
        automationDigest: ctx.automationDigest
      };
    case "R3.plan-ballot":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        choice: "<eligible-agent-id>",
        rationale: "<one sentence>",
        requiredChanges: []
      };
    case "R3.plan-verify":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        disposition: "approve",
        rationale: "<one sentence>",
        requiredChanges: []
      };
    case "R4.implement":
      return {
        ...withHash(ctx),
        artifact: "implementation-ready",
        implementationCommitSha: PLACEHOLDER_SHA,
        ...(ctx.scopeHash === undefined ? {} : { scopeHash: ctx.scopeHash }),
        approvedPaths: ctx.approvedPaths.length > 0 ? [...ctx.approvedPaths] : ["<path-from-selected-plan>"]
      };
    case "R5.compare-ballot":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        choice: "<eligible-agent-id>",
        rationale: "<one sentence>",
        requiredChanges: []
      };
    case "R6.revise":
      return {
        ...withHash(ctx),
        artifact: "revision-ready",
        round: ctx.round ?? 1,
        revisedBranchHead: PLACEHOLDER_SHA,
        ...(ctx.scopeHash === undefined ? {} : { scopeHash: ctx.scopeHash }),
        basedOn: revisionProductInputs(ctx.inputs).map((input) => input.commitSha)
      };
    case "R4.amend-ballot":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        disposition: "approve",
        rationale: "<one sentence>"
      };
    case "R6.ballot":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        disposition: "approve",
        rationale: "<one sentence>",
        requiredChanges: []
      };
    case "R6.follow-up":
      return {
        ...withHash(ctx), artifact: "follow-up-ready", actionId: ctx.actionId ?? "<action-uuid>",
        round: 3,
        revisionCommitSha: ctx.inputs.find((input) => input.kind === "revision")?.commitSha ?? PLACEHOLDER_SHA,
        followUpIssueUrl: "<https://github.com/owner/repository/issues/number>"
      };
    case "R7.finalize":
      return {
        ...common(ctx),
        artifact: "finalization",
        consensusSha: ctx.inputs[0]?.commitSha ?? PLACEHOLDER_SHA,
        finalSha: PLACEHOLDER_SHA,
        // The coordinator runs the final profile independently at finalSha.
        // Do not prompt an agent to fabricate a successful coordinator result.
        checks: []
      };
    default:
      return null;
  }
};

const PLAN_HEADINGS_BODY =
  "## Exact File List to be changed or deleted\n" +
  "(or Exact File Map / File Map / File Creation Order / Proposed Architecture)\n\n" +
  "## Exact file list to be created\n" +
  "(or Exact File Map / File Map / File Creation Order / Proposed Architecture)\n\n" +
  "## Reuse and Scope\n" +
  "(or Reuse / Scope and Reuse)\n" +
  "Name the existing functions, types, helpers, tests, and fixtures the implementation will reuse, " +
  "and justify every new file. Paths cited only here do not expand what the implementation may change; " +
  "also list every path intended for change in a file-list section above. " +
  `${PRESERVATION_NOTE}\n\n` +
  "## Tests\n" +
  "(or Test / Validation)\n" +
  "Propose the fewest focused tests that fail before the change and pass after it, and name the existing " +
  "test file each new case will join whenever one exists.\n\n" +
  "## Alternatives Rejected\n" +
  "(or Alternatives)\n\n" +
  "## Risks and Mitigations\n" +
  "(or Risks)\n\n" +
  "## Conclusion\n";

const markdownHeadingScaffold = (ctx: ArtifactScaffoldContext): string => {
  switch (ctx.stepId) {
    case "R2.plan":
      return (
        "\n\nRequired markdown headings for this action (also in AGENTS.md; the list here is authoritative " +
        "for this action and may change). Each heading needs a non-empty body " +
        `(accepted aliases in parentheses):\n\n${PLAN_HEADINGS_BODY}`
      );
    case "R3.plan-revise": {
      const ids = ctx.requiredChangeIds ?? [];
      const idBlock =
        ids.length === 0
          ? ""
          : "\nAccount for every stipulated ballot change identifier below (1-based index into each bound ballot's " +
            "`requiredChanges` array) inside `## Review Dispositions`:\n" +
            `${ids.map((id) => `- \`${id}\``).join("\n")}\n`;
      return (
        "\n\nRequired markdown headings for this action (also in AGENTS.md; the list here is authoritative " +
        "for this action and may change). Each heading needs a non-empty body " +
        `(accepted aliases in parentheses):\n\n${PLAN_HEADINGS_BODY}\n` +
        "## Review Dispositions\n" +
        "(or Review Disposition)\n" +
        "Cite every bound review commit SHA and explicitly account for every objection or finding raised against " +
        "the selected plan, as well as every stipulated `requiredChanges` item from the bound ballots. Mark each " +
        "entry as incorporated (pointing to where the plan, file lists, or tests were updated) or rejected/deferred " +
        "(with a concrete justification and, where applicable, a test or boundary documenting the chosen behavior). " +
        "Paths cited only in `## Review Dispositions` or `## Reuse and Scope` do not expand what the implementation " +
        "may change; also list every path intended for change in a file-list section above." +
        `${idBlock}\n` +
        "Publish a new commit descending from the bound plan commit; do not resubmit the unchanged prior commit.\n"
      );
    }
    case "R3.review":
      return (
        "\n\nRequired markdown headings for this action (also in AGENTS.md; the list here is authoritative " +
        "for this action and may change). Each heading needs a non-empty body:\n\n" +
        "## Findings\n" +
        "(or Review Findings)\n\n" +
        "## Conclusion\n" +
        "(or Verdict)\n\n" +
        "Plan-review findings must state, in order: the plan claim or section; the rule that must hold; " +
        "a concrete failure if the plan is followed as written; then optionally the smallest correction. " +
        "The rule and the failure are the deliverable. Also evaluate whether the plan stays within the issue, " +
        "reuses existing code and test support, justifies every new file, and proposes only focused tests. " +
        `${PRESERVATION_NOTE}\n`
      );
    case "R5.compare":
      return (
        "\n\nRequired markdown headings for this action (also in AGENTS.md; the list here is authoritative " +
        "for this action and may change). Use a heading line that is exactly the section name " +
        "(no em dash or subtitle on the same line). Each heading needs a non-empty body:\n\n" +
        "## Comparison\n" +
        "(or Findings)\n\n" +
        "Cite every bound implementation pin SHA from the inputs list below.\n\n" +
        "When a finding reviews implementation code, state in order: file path and line number; " +
        "the rule that must hold; a concrete failure that follows from breaking it; then optionally " +
        "the smallest illustrative test — or a fix sketch if a test cannot express it. Prefer a test over a fix. " +
        "Also compare whether each implementation stays within the issue, reuses existing code and tests, " +
        `avoids unnecessary files or refactors, and adds only focused coverage. ${PRESERVATION_NOTE}\n`
      );
    default:
      return "";
  }
};

export const renderArtifactScaffold = (ctx: ArtifactScaffoldContext): string => {
  const markdown = markdownHeadingScaffold(ctx);
  if (markdown !== "") return markdown;
  const value = artifactScaffoldValue(ctx);
  if (value === null) return "";
  const json = JSON.stringify(value, null, 2);
  const isResponse =
    ctx.stepId === "R3.plan-ballot" ||
    ctx.stepId === "R3.plan-verify" ||
    ctx.stepId === "R5.compare-ballot" ||
    ctx.stepId === "R6.ballot" ||
    ctx.stepId === "R4.amend-ballot";
  const requiredChangesNote =
    ctx.stepId === "R3.plan-verify"
      ? "\n\nUse `requiredChanges` to list each concrete missing change (non-empty array required when `disposition` is `\"revise\"`; must be `[]` when `disposition` is `\"approve\"`). The complete JSON response must fit within 64 KiB."
      : ctx.stepId === "R6.ballot"
        ? "\n\nUse `requiredChanges` to list concrete changes required on `\"revise\"` or `\"escalate\"`; it must be `[]` when `disposition` is `\"approve\"`. The complete JSON response must fit within 64 KiB."
        : ctx.stepId === "R3.plan-ballot" || ctx.stepId === "R5.compare-ballot"
          ? "\n\nUse `requiredChanges` to list concrete changes that must be incorporated before acceptance (or `[]` when none). The complete JSON response must fit within 64 KiB."
          : "";
  const preamble = isResponse
    ? `${requiredChangesNote}\n\nWrite this JSON to the response path (replace any \`<...>\` placeholders):\n\n`
    : `\n\nWrite this JSON to the required path (replace any \`<...>\` placeholders; keep bound citations and digests exact):\n\n`;
  const request = ctx.scopeHash !== undefined && (ctx.stepId === "R4.implement" || ctx.stepId === "R6.revise")
    ? "\n\nIf the selected plan overlooked a necessary file, do not claim readiness or change the approved map yourself. " +
      "Instead, write the following alternative JSON at the same required path, commit and push ONLY that request artifact " +
      "(leave unfinished product edits unstaged), and submit its commit SHA using the same completion instructions. " +
      "The request is not approval; wait for the coordinator's new action before using additional paths. " +
      "Explain why each exact file is needed for the original behavior, not new scope. Product checks still apply to the eventual implementation.\n\n```json\n" +
      JSON.stringify({ ...withHash(ctx), artifact: "plan-amendment-request", actionId: ctx.actionId ?? "<action-uuid>",
        scopeHash: ctx.scopeHash, explanation: "<discovered omission>",
        additionalPaths: [{ path: "<exact-product-file-path>", reason: "<why the original plan needs this file>" }] }, null, 2) + "\n```"
    : "";
  const filing = ctx.stepId === "R6.follow-up" && ctx.followUp !== undefined
    ? `\n\nThe final ballot batch is published. You must file your remaining objections in ${ctx.followUp.repository}. ` +
      `First search all issue states in that exact repository for tracking key ${ctx.followUp.key}; ` +
      "inspect and reuse your matching issue on retry. If a prior creation result is uncertain, reconcile it before creating anything. " +
      "Create one issue containing all your remaining objections, concrete failures, and expected behavior; use a descriptive title. " +
      `Use gh issue create --repo ${ctx.followUp.repository} with --body-file for the multiline body. ` +
      "Include these exact separate lines (the parent link must not use a closing keyword):\n\n" +
      `Related to ${ctx.followUp.parentUrl}\nRevision: ${ctx.inputs.find((input) => input.kind === "revision")?.commitSha ?? PLACEHOLDER_SHA}\nTracking key: ${ctx.followUp.key}\n` +
      "\nThen publish the receipt below for that issue. If access is unavailable, report the specific blocker; do not claim filing succeeded."
    : "";
  const conclusion = ctx.stepId === "R7.finalize" && ctx.revisionLimit === true
    ? "\n\nThis revision concluded at the three-revision limit with objections recorded in linked follow-up issues. " +
      "It was not unanimously approved. The legacy consensusSha field names the exact authorized final revision; only the usual current-issue cleanup is permitted."
    : "";
  const checks = ["R4.implement", "R6.revise"].includes(ctx.stepId)
    ? '\n\nWhen adding a new build/test entry point, optionally add "checkProposal" to this signal: { "implementationCommitSha": "<the product pin in this signal>", "commands": [{ "name": "<new check name>", "argv": ["<executable>", "<argument>"] }], "entryPointPaths": ["<tracked script or metadata path>"], "description": "<what these ordered commands check>" }. Use commands only to add requirements; do not remove or replace required checks. Existing commands automatically pick up new test cases. Review the bound proposal signals along with their code. Pending proposals carry through revisions when omitted; an explicit proposal for the same entry-point paths corrects that pending proposal before adoption. Coordination runs accepted additions before publication and saves them for eligible future issues; agents must not edit runtime settings.\n'
    : '';
  const reviewChecks = ctx.inputs.some((input) => input.kind === "check-proposal") ? "\n\nReview each bound check-proposal signal with its product code. The normal review decision authorizes these additional commands for final verification and eligible future issues.\n" : "";
  return reviewChecks + checks + filing + conclusion + preamble + "```json\n" + `${json}\n` + "```" + request;
};
