import { RESPONSE_MAX_BYTES } from "./ballotResponse.js";
import { COMPARISON_COLUMNS, COMPARISON_CRITERIA, computeInputSetHash, revisionProductInputs } from "./evidence.js";
import { isBallotStep, PRESERVATION_NOTE, type BoundInput, type WorkflowStepId } from "./steps.js";

export type ArtifactScaffoldContext = {
  stepId: WorkflowStepId;
  issue: number;
  issueSessionId: string;
  agent: string;
  baselineSha: string;
  automationDigest: string;
  inputs: readonly BoundInput[];
  eligibleChoices: readonly string[];
  requiredChangeIds?: readonly string[];
  round: number | null;
  approvedPaths: readonly string[];
  actionId?: string;
  scopeHash?: string;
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
    case "R5.compare-ballot":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        choice: "<eligible-agent-id>",
        requiredChanges: [],
        rationale: "<one sentence>"
      };
    case "R4.implement":
      return {
        ...withHash(ctx),
        artifact: "implementation-ready",
        implementationCommitSha: PLACEHOLDER_SHA,
        ...(ctx.scopeHash === undefined ? {} : { scopeHash: ctx.scopeHash }),
        approvedPaths: ctx.approvedPaths.length > 0 ? [...ctx.approvedPaths] : ["<path-from-selected-plan>"]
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
    case "R3.plan-verify":
    case "R4.amend-ballot":
    case "R6.ballot":
      return {
        actionId: ctx.actionId ?? "<action-uuid>",
        disposition: "approve",
        ...(ctx.stepId === "R4.amend-ballot" ? {} : { requiredChanges: [] }),
        rationale: "<one sentence>"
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

const comparisonScaffold = ({ inputs, issue }: ArtifactScaffoldContext): string => {
  const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const table = [
    row(COMPARISON_COLUMNS),
    row(COMPARISON_COLUMNS.map(() => "---")),
    ...inputs.filter(input => input.kind === "implementation").map(input =>
      row([input.agent, input.commitSha, ...COMPARISON_CRITERIA.map(() => "?"), "?", "?", "?", "?"]))
  ];
  const documents = inputs.filter(input => input.kind !== "implementation")
    .map(input => `- ${input.kind} from ${input.agent} at ${input.commitSha}`);
  return `Keep your choice private until ballot publication. Assess each exact implementation once, including your own.
Read repository issue #${issue} and the approved plan and amendments. Review any check proposals with their code.
If you cannot establish a requirement from available evidence, mark the affected criterion unknown.
Replace every ? and preserve the header, separator and pin pairs. Keep supporting document citations outside the table.

${[table.join("\n"), documents.join("\n")].filter(Boolean).join("\n\n")}

Use 4 fully supported, 3 minor gap, 2 material but bounded gap, 1 major gap, 0 demonstrated failure, or unknown for unavailable evidence.
Check realistic behavior, boundaries and failures for Correctness. For Coverage identify delivered, partial and missing requirements.
For Regression consider concrete risks to existing behavior, interfaces, platforms and recovery. Higher is safer.
For Test quality ask whether tests would catch the original failure and regressions at the real boundary.
For Simplicity assess reuse, clarity, dependencies and duplication.
For Scope assess focus within approved work. Never reward missing work. Count each defect once unless independent evidence shows another problem.

Earned sums weight × rating / 4 for known cells. Unknown sums unavailable weights. Max = Earned + Unknown.
Give exact decimal numbers. Incomplete scores span Earned to Max. Never rank them by assuming either endpoint.
Critical is none or the comma-separated names of deducted numeric criteria with demonstrated blockers. These take precedence over points.

Below the table, cite each deduction, unknown, blocker and decisive difference, with at least one note per candidate.
Use the column name without its weight. Keep pipes and colons literal within fields. Use adjacent indented lines as shown.

Use observed for direct evidence and risk for an inference. A zero needs observed or critical evidence.
A critical note covers the deduction and must give the impact and a separate repair.

- <agent> / <criterion> / observed: <source>
  Finding: <rule and concrete result>
- <agent> / <criterion> / critical: <source>
  Finding: <rule, demonstrated failure and impact>
  Repair: <required repair>
- <agent> / <criterion> / unknown: <what is missing>
  Resolve: <what would establish it>

Sources can be path:line, requirement <specific criterion>, repro <command and result> or check <name> exit <integer>.
Use recorded-check <name> exit <integer> only for an exact coordinator result. A local check must agree with any record for that agent, pin and check name.
Use repro for independent focused investigations. Missing results are unknown and passing checks alone cannot establish test quality.

`;
};

const markdownHeadingScaffold = (ctx: ArtifactScaffoldContext): string => {
  switch (ctx.stepId) {
    case "R2.plan":
    case "R3.plan-revise":
      return (
        "\n\nRequired markdown headings for this action (also in protocol.md; the list here is authoritative " +
        "for this action and may change). Each heading needs a non-empty body " +
        "(accepted aliases in parentheses):\n\n" +
        "## Exact File List to be changed or deleted\n" +
        "(or Exact File Map / File Map / File Creation Order / Proposed Architecture)\n\n" +
        "## Exact file list to be created\n" +
        "(or Exact File Map / File Map / File Creation Order / Proposed Architecture)\n\n" +
        "## Reuse and Scope\n" +
        "(or Reuse / Scope and Reuse)\n" +
        "Name the existing functions, types, helpers, tests, and fixtures the implementation will reuse, " +
        "and justify every new file. Paths cited only here do not expand what the implementation may change; " +
        "also list every path intended for change in a file-list section above.\n\n" +
        "## Tests\n" +
        "(or Test / Validation)\n" +
        "Propose the fewest focused tests that fail before the change and pass after it, and name the existing " +
        "test file each new case will join whenever one exists.\n\n" +
        "## Alternatives Rejected\n" +
        "(or Alternatives)\n\n" +
        "## Risks and Mitigations\n" +
        "(or Risks)\n\n" +
        "## Conclusion\n" +
        (ctx.stepId === "R3.plan-revise" ?
          "\n## Review Dispositions\nPublish a new commit descending from the bound plan. Cite each full review commit SHA here, " +
          "even for a review with no relevant findings. Account for every finding about this plan and each required change. " +
          "Mark each incorporated (where) or rejected/deferred (why, with a test or boundary where applicable). " +
          "Paths cited only in this section do not authorize edits." +
          (ctx.requiredChangeIds?.length ? "\nInclude each change ID verbatim.\n" + ctx.requiredChangeIds.join(" ") : "") : "")
      );
    case "R3.review":
      return (
        "\n\nRequired markdown headings for this action (also in protocol.md; the list here is authoritative " +
        "for this action and may change). Each heading needs a non-empty body:\n\n" +
        "## Findings\n" +
        "(or Review Findings)\n\n" +
        "## Conclusion\n" +
        "(or Verdict)\n\n" +
        "Plan-review findings must state, in order: the plan claim or section; the rule that must hold; " +
        "a concrete failure if the plan is followed as written; then optionally the smallest correction. " +
        "The rule and the failure are the deliverable. Also evaluate whether the plan stays within the issue, " +
        "reuses existing code and test support, justifies every new file, and proposes only focused tests.\n\n" + PRESERVATION_NOTE
      );
    case "R5.compare":
      return (
        "\n\nRequired markdown headings for this action (also in protocol.md; the list here is authoritative " +
        "for this action and may change). Use a heading line that is exactly the section name " +
        "(no em dash or subtitle on the same line). Each heading needs a non-empty body:\n\n" +
        "## Comparison\n" +
        "(or Findings)\n\n" +
        "Cite every bound implementation pin SHA from the inputs list below.\n\n" +
        comparisonScaffold(ctx) +
        "When a finding reviews implementation code, state in order: file path and line number; " +
        "the rule that must hold; a concrete failure that follows from breaking it; then optionally " +
        "the smallest illustrative test — or a fix sketch if a test cannot express it. Prefer a test over a fix. " +
        "Also compare whether each implementation stays within the issue, reuses existing code and tests, " +
        "avoids unnecessary files or refactors, and adds only focused coverage.\n\n" + PRESERVATION_NOTE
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
  const isResponse = isBallotStep(ctx.stepId);
  const comparison = ctx.stepId === "R5.compare-ballot"
    ? "\n\nConsult your own comparison. Cast one private vote. Scores do not elect a winner. " +
      "Explain any departure from the highest complete score and any uncertainty affecting your choice in rationale. " +
      "Critical failures take precedence. If all candidates are blocked, explain which is safest to repair and why. " +
      "Keep the blockers in the reviews and put applicable repairs in requiredChanges. Selection never waives verification or revision approval."
    : "";
  const changes = isResponse && ctx.stepId !== "R4.amend-ballot"
    ? "\n\nList concrete requiredChanges separately, up to 16 nonblank strings of at most 1,000 non-whitespace UTF-16 units each. " +
      `Use [] when none are needed. Keep the entire response within ${RESPONSE_MAX_BYTES.toLocaleString("en-US")} bytes.` +
      (ctx.stepId === "R3.plan-verify" || ctx.stepId === "R6.ballot"
        ? " Choose approve, revise or escalate. Approval requires []. On revise, list the outstanding changes." : "") +
      (ctx.stepId === "R3.plan-verify"
        ? " A revision request requires at least one change." +
          (ctx.requiredChangeIds?.length ? " Check each of these IDs against the bound ballots.\n" + ctx.requiredChangeIds.join(" ") : "") : "")
    : "";
  const preamble = isResponse
    ? `\n\nWrite this JSON to the response path (replace any \`<...>\` placeholders):\n\n`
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
  return reviewChecks + checks + filing + conclusion + comparison + changes + preamble + "```json\n" + `${json}\n` + "```" + request;
};
