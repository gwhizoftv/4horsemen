import { RESPONSE_MAX_BYTES } from "./ballotResponse.js";
import {
  COMPARISON_CRITERIA,
  COMPARISON_HEADER,
  COMPARISON_SEPARATOR,
  comparisonRow,
  computeInputSetHash,
  FINAL_REVIEW_OUTCOMES,
  revisionProductInputs
} from "./evidence.js";
import { FINAL_REVIEW_MAX_FINDINGS, FINAL_REVIEW_TEXT_MAX_UTF16, type FinalReviewFinding } from "./protocol.js";
import { isBallotStep, isProductWorkStep, PRESERVATION_NOTE, type BoundInput, type WorkflowStepId } from "./steps.js";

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
  reviewFindings?: readonly FinalReviewFinding[];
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
    case "R6.final-fix":
      return {
        ...withHash(ctx),
        artifact: "final-fix-ready",
        actionId: ctx.actionId ?? "<action-uuid>",
        round: ctx.round ?? 1,
        revisedBranchHead: PLACEHOLDER_SHA,
        ...(ctx.scopeHash === undefined ? {} : { scopeHash: ctx.scopeHash }),
        basedOn: revisionProductInputs(ctx.inputs).map((input) => input.commitSha),
        reviewSubmissionSha: ctx.inputs.find((input) => input.kind === "final-review")?.commitSha ?? PLACEHOLDER_SHA,
        dispositions: (ctx.reviewFindings ?? []).map((finding) => ({
          id: finding.id, disposition: "<fixed or rejected>", explanation: "<what changed, or why this is not a problem>"
        }))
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
        consensusSha: ctx.inputs.find((input) => input.kind === "consensus")?.commitSha ?? PLACEHOLDER_SHA,
        finalSha: PLACEHOLDER_SHA,
        // The coordinator runs the final profile independently at finalSha.
        // Do not prompt an agent to fabricate a successful coordinator result.
        checks: []
      };
    default:
      return null;
  }
};

const comparisonRubric = (ctx: ArtifactScaffoldContext): string => {
  const rows = ctx.inputs.filter((input) => input.kind === "implementation").map((input) => comparisonRow([
    input.agent, `\`${input.commitSha}\``, ...COMPARISON_CRITERIA.map(() => "<rating>"), "<earned>", "<unknown>", "<max>", "<none or criteria>"
  ]));
  const documents = [...new Set(ctx.inputs.filter((input) => input.kind !== "implementation")
    .map((input) => `- ${input.kind} from ${input.agent}: \`${input.commitSha}\``))];
  return (
    `Judge requirements against issue #${ctx.issue} and the bound documents. Fill in this table under the heading, outside code fences. ` +
    "Keep its header and one row per implementation, including your own:\n\n" +
    [COMPARISON_HEADER, COMPARISON_SEPARATOR, ...rows].join("\n") + "\n\n" +
    (documents.length === 0 ? "" :
      "Copy these citations below the table. They are context, not candidates; review any check proposal with its code:\n\n" +
      documents.join("\n") + "\n\n") +
    "Ask the same questions of every implementation:\n\n" +
    "- Correctness: does the behavior work for realistic inputs, boundaries and failure modes?\n" +
    "- Coverage: which explicit issue and approved-plan requirements are delivered, partial or missing?\n" +
    "- Regression: what concrete interaction threatens existing behavior, interfaces, environments or recovery? Higher means safer.\n" +
    "- Test quality: would the tests catch the original failure and meaningful regressions at the real boundary? A green suite alone does not show this.\n" +
    "- Simplicity: is it maintainable, reusing working mechanisms without needless complexity, dependencies or duplication?\n" +
    "- Scope: does it stay focused within the approved work? Do not reward omissions.\n\n" +
    "Rate each 4 (fully supported), 3 (minor gap), 2 (material but bounded gap), 1 (major gap), 0 (demonstrated failure) or " +
    "unknown (evidence unavailable; neither zero nor full credit). Earned is the sum of weight x rating / 4 over known ratings, " +
    "Unknown is the total weight of unknown ratings, and Max is Earned plus Unknown. " +
    "Read an incomplete row as the range Earned to Max; neither end is its score.\n\n" +
    "Below the table, add a note for every rating under 4, every unknown and every critical failure, " +
    "and at least one per implementation. Cite decisive strengths too. Use exactly these forms. Indent the labeled lines directly below the note, with no blank line between them:\n\n" +
    "```markdown\n" +
    "- <agent> / Test quality / observed: src/example.test.ts:42\n" +
    "  Finding: <rule and concrete failure>\n" +
    "- <agent> / Correctness / unknown: <missing evidence>\n" +
    "  Resolve: <what would settle it>\n" +
    "- <agent> / Regression / critical: repro producer | consumer\n" +
    "  Finding: <rule and demonstrated impact>\n" +
    "  Repair: <required repair>\n" +
    "```\n\n" +
    "Use observed for a demonstrated result and risk for an inference; a 0 needs observed or critical, and an unknown rating takes only unknown notes. " +
    "A source is `<file>:<line>`, `requirement <specific criterion>`, `repro <command and observed result>` or `check <name> exit <code>`. " +
    "Use `recorded-check <name> exit <code>` only for a result the coordinator lists for that pin, " +
    "and repro for a small check you wrote and ran yourself, not for a run of an implementation's own tests. " +
    "Everything after the kind's colon is literal, including pipes; only a Repair line supplies a repair.\n\n" +
    "In Critical write none, or the comma-separated criterion names that have critical notes. " +
    "A demonstrated critical failure outranks the total. One critical note also covers that criterion's deduction. " +
    "If every implementation has a critical failure, keep each one and its repair in the report. " +
    "Count a defect once unless independent evidence shows a second problem: a missing option is Coverage, a wrong result is Correctness, " +
    "and a test shown to pass for both right and wrong output is Test quality.\n\n" +
    "Do not state or hint at your ballot choice in this comparison; it stays private until the ballots are published.\n\n"
  );
};

const finalReviewScaffold = (ctx: ArtifactScaffoldContext): string =>
  "\n\nReview the whole change from the issue baseline to the bound review target. Read the frozen issue, the approved plan and the " +
  "listed amendments first, then the complete diff and as much unchanged code as you need. " +
  ((ctx.round ?? 1) > 1
    ? "The previous final review and the author's answers are bound too. Check that each claimed fix works, reconsider each rejection on its merits, " +
      "and review the whole change again rather than only what moved. "
    : "") +
  "Judge the code on its own evidence. Do not look up earlier comparisons, ballots or competing implementations in Git history or on peer branches.\n\n" +
  "Block only on a demonstrable bug, a broken or missing requirement, or a regression. Everything else is minor. " +
  "Write exactly this structure at the required path, with one `###` entry per finding, or the single word None under Findings:\n\n" +
  "```markdown\n" +
  `Action: ${ctx.actionId ?? "<action-uuid>"}\n` +
  `Round: ${ctx.round ?? 1}\n` +
  `Input set hash: ${computeInputSetHash(ctx.inputs)}\n` +
  `Reviewed commit: ${ctx.inputs.find((input) => input.kind === "review-target")?.commitSha ?? PLACEHOLDER_SHA}\n\n` +
  "## Findings\n\n" +
  "### <short-unique-id>\n" +
  "Severity: <blocking or minor>\n" +
  "Location: <repository-path>:<line>\n" +
  "Rule: <the rule that must hold>\n" +
  "Failure: <the concrete failure that follows from breaking it; optionally the smallest test that shows it>\n\n" +
  "## Verdict\n\n" +
  `Outcome: <${FINAL_REVIEW_OUTCOMES.blocked} or ${FINAL_REVIEW_OUTCOMES.clear}>\n` +
  "<short explanation>\n" +
  "```\n\n" +
  `Use at most ${FINAL_REVIEW_MAX_FINDINGS} findings. IDs are 1-32 letters, digits, underscores or hyphens. ` +
  `Keep each rule, failure and verdict within ${FINAL_REVIEW_TEXT_MAX_UTF16.toLocaleString("en-US")} UTF-16 units. ` +
  "Any blocking finding makes the outcome \"" + FINAL_REVIEW_OUTCOMES.blocked + "\". Add no other headings or text.";

const markdownHeadingScaffold = (ctx: ArtifactScaffoldContext): string => {
  switch (ctx.stepId) {
    case "R6.final-review":
      return finalReviewScaffold(ctx);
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
        comparisonRubric(ctx) +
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
  const changes = isResponse && ctx.stepId !== "R4.amend-ballot"
    ? "\n\nList concrete requiredChanges separately, up to 16 nonblank strings of at most 1,000 non-whitespace UTF-16 units each. " +
      `Use [] when none are needed. Keep the entire response within ${RESPONSE_MAX_BYTES.toLocaleString("en-US")} bytes.` +
      (ctx.stepId === "R3.plan-verify" || ctx.stepId === "R6.ballot"
        ? " Choose approve, revise or escalate. Approval requires []. On revise, list the outstanding changes." : "") +
      (ctx.stepId === "R3.plan-verify"
        ? " A revision request requires at least one change." +
          (ctx.requiredChangeIds?.length ? " Check each of these IDs against the bound ballots.\n" + ctx.requiredChangeIds.join(" ") : "") : "")
    : "";
  const exceptions = ctx.stepId === "R5.compare-ballot"
    ? "\n\nConsult your own published comparison. Scores inform your vote; they do not elect a winner. " +
      "In rationale, explain any departure from your highest complete score and any uncertainty that affected the choice, using more than one sentence if needed. " +
      "A demonstrated critical failure outranks points. List the repairs your choice needs in requiredChanges. " +
      "If every implementation has a critical failure, explain which is the safest starting point to repair and why."
    : "";
  const preamble = isResponse
    ? `\n\nWrite this JSON to the response path (replace any \`<...>\` placeholders):\n\n`
    : `\n\nWrite this JSON to the required path (replace any \`<...>\` placeholders; keep bound citations and digests exact):\n\n`;
  const request = ctx.scopeHash !== undefined && isProductWorkStep(ctx.stepId)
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
  const checks = isProductWorkStep(ctx.stepId)
    ? '\n\nWhen adding a new build/test entry point, optionally add "checkProposal" to this signal: { "implementationCommitSha": "<the product pin in this signal>", "commands": [{ "name": "<new check name>", "argv": ["<executable>", "<argument>"] }], "entryPointPaths": ["<tracked script or metadata path>"], "description": "<what these ordered commands check>" }. Use commands only to add requirements; do not remove or replace required checks. Existing commands automatically pick up new test cases. Review the bound proposal signals along with their code. Pending proposals carry through revisions when omitted; an explicit proposal for the same entry-point paths corrects that pending proposal before adoption. Coordination runs accepted additions before publication and saves them for eligible future issues; agents must not edit runtime settings.\n'
    : '';
  const reviewChecks = ctx.inputs.some((input) => input.kind === "check-proposal") ? "\n\nReview each bound check-proposal signal with its product code. The normal review decision authorizes these additional commands for final verification and eligible future issues.\n" : "";
  const answers = ctx.stepId === "R6.final-fix"
    ? "\n\nGive every finding, including the minor ones, exactly one disposition: `fixed` when the product change resolves it, or `rejected` with your technical reason. " +
      `Keep each explanation within ${FINAL_REVIEW_TEXT_MAX_UTF16.toLocaleString("en-US")} UTF-16 units. ` +
      "Any `fixed` finding needs a real product change. If you reject every finding, set revisedBranchHead to the bound prior revision unchanged."
    : "";
  return reviewChecks + checks + answers + filing + conclusion + changes + exceptions + preamble + "```json\n" + `${json}\n` + "```" + request;
};
