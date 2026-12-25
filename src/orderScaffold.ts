import { RESPONSE_MAX_BYTES } from "./ballotResponse.js";
import {
  COMPARISON_CRITERIA,
  COMPARISON_TABLE_HEADER,
  COMPARISON_TABLE_SEPARATOR,
  computeInputSetHash,
  revisionProductInputs
} from "./evidence.js";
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
    case "R5.compare": {
      const implementations = ctx.inputs.filter((input) => input.kind === "implementation");
      const auxiliary: BoundInput[] = [];
      const seenAuxiliary = new Set<string>();
      for (const input of ctx.inputs) {
        if (input.kind === "implementation") continue;
        const key = `${input.kind}\0${input.commitSha}`;
        if (seenAuxiliary.has(key)) continue;
        seenAuxiliary.add(key);
        auxiliary.push(input);
      }
      const rows = (implementations.length > 0
        ? implementations.map((input) => `| ${input.agent} | \`${input.commitSha}\` | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <earned> | <unknown> | <max> | none |`)
        : [`| <agent> | \`${PLACEHOLDER_SHA}\` | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <0-4 or unknown> | <earned> | <unknown> | <max> | none |`]
      ).join("\n");
      const criteriaList = COMPARISON_CRITERIA
        .map((criterion) => `- ${criterion.name} (${criterion.weight}): ${criterion.question}`)
        .join("\n");
      const auxiliarySection = auxiliary.length === 0 ? "" :
        "\n\nCite these supporting documents outside the rubric table (do not add them as candidate rows):\n" +
        auxiliary.map((input) => `- ${input.kind} (${input.agent}): \`${input.commitSha}\` at \`${input.path}\``).join("\n") +
        (auxiliary.some((input) => input.kind === "check-proposal")
          ? "\nReview each bound check-proposal document with its product code." : "");
      return (
        "\n\nRequired markdown headings for this action (also in protocol.md; the list here is authoritative " +
        "for this action and may change). Use a heading line that is exactly the section name " +
        "(no em dash or subtitle on the same line). Each heading needs a non-empty body:\n\n" +
        "## Comparison\n" +
        "(or Findings)\n\n" +
        `Assess every bound implementation candidate (including your own) against repository issue #${ctx.issue} ` +
        "and the bound approved plan and amendment documents. Cite every bound implementation pin SHA in the rubric table " +
        "and cite supporting non-implementation documents outside the table. Keep your final ballot choice private; " +
        "do not reveal your vote or declare a winner in this comparison.\n\n" +
        "Include exactly one rubric table with this sole header and one row per bound implementation:\n\n" +
        `${COMPARISON_TABLE_HEADER}\n${COMPARISON_TABLE_SEPARATOR}\n${rows}${auxiliarySection}\n\n` +
        "Criteria and weights (apply the same anchors to every candidate; higher always means better):\n" +
        `${criteriaList}\n\n` +
        "Rating anchors: 4 fully supported, 3 minor gap, 2 material bounded gap, 1 major gap, " +
        "0 demonstrated failure, or literal `unknown` when evidence is unavailable (never auto-zero or full credit). " +
        "Compute exact Earned = sum(weight * rating / 4) for known ratings, Unknown = sum(weight) for unknown ratings, " +
        "and Max = Earned + Unknown (plain decimals). Show incomplete candidates as the Earned-Max interval without ranking either endpoint as the actual score. " +
        "In Critical write `none` or a comma-separated set of criterion names matching the critical notes on deducted numeric cells.\n\n" +
        "Place keyed evidence notes below the table (require a note for every deduction including 3, every `unknown`, every critical flag, " +
        "and at least one note per candidate; cite decisive strengths too). Colons in paths, shell pipelines (`|`) and logical OR (`||`) " +
        "are literal text inside a field; only a separate indented `Repair:` line supplies a repair:\n\n" +
        "- <agent> / <criterion> / <observed|risk|unknown|critical>: <source or missing evidence>\n" +
        "  Finding: <explanation or impact; required for observed, risk, critical>\n" +
        "  Resolve: <how to settle missing evidence; required for unknown>\n" +
        "  Repair: <concrete repair; required for critical>\n\n" +
        "Valid sources for `observed`, `risk`, and `critical`: `path/file.ext:line` (positive line number), " +
        "`requirement <specific criterion>`, `repro <command and observed result>`, `check <name> exit <code>` " +
        "(cross-checked against recorded results when present for that agent, pin and check name; accepted locally when absent without claiming coordinator ownership), " +
        "or `recorded-check <name> exit <code>` (must match a recorded coordinator result and exit code). " +
        "Cite an independent focused run as `repro <command and observed result>`, even when a recorded run of that name differs. " +
        "Rating 0 requires `observed` or `critical`. One `critical` note satisfies both the Critical flag and the deduction (including 0) without duplicating findings. " +
        "Count each defect once unless independent evidence supports a second problem. A demonstrated critical failure takes precedence over the total; " +
        "if every candidate has a blocker, retain all blockers in the review.\n\n" +
        "When a finding reviews implementation code, state in order: file path and line number; " +
        "the rule that must hold; a concrete failure that follows from breaking it; then optionally " +
        "the smallest illustrative test — or a fix sketch if a test cannot express it. Prefer a test over a fix. " +
        "Also compare whether each implementation stays within the issue, reuses existing code and tests, " +
        "avoids unnecessary files or refactors, and adds only focused coverage.\n\n" + PRESERVATION_NOTE
      );
    }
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
  const comparisonBallotGuidance = ctx.stepId === "R5.compare-ballot"
    ? "\n\nConsult your own comparison before voting. Retain one private vote per active reviewer; rubric points do not elect a winner. " +
      "A demonstrated critical failure takes precedence over a higher score. If every candidate has a blocker, retain all blockers in your comparison and applicable requiredChanges, " +
      "and explain privately why your chosen starting point is the safest to repair. In rationale, explain any departure from your highest complete score and any consequential uncertainty affecting your choice."
    : "";
  const reviewChecks = ctx.inputs.some((input) => input.kind === "check-proposal") ? "\n\nReview each bound check-proposal signal with its product code. The normal review decision authorizes these additional commands for final verification and eligible future issues.\n" : "";
  return reviewChecks + checks + filing + conclusion + changes + comparisonBallotGuidance + preamble + "```json\n" + `${json}\n` + "```" + request;
};
