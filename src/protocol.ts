import { z } from "zod";

export const gitShaSchema = z.string().regex(/^[a-f0-9]{40}$/, "expected a lowercase 40-character Git SHA");
export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/, "expected a lowercase SHA-256 digest");
/** Git commit SHA (40) or private-response digest (64). */
export const citationDigestSchema = z
  .string()
  .regex(/^[a-f0-9]{40}$|^[a-f0-9]{64}$/, "expected a 40-character Git SHA or 64-character SHA-256 digest");
export const agentIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const issueSchema = z.number().int().positive();
export const issueSessionIdSchema = z.string().min(1).max(256);
export const actionIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    "expected an opaque UUID action id"
  );
export const repositoryPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((path) => !path.startsWith("/") && !path.split("/").includes(".."), "expected a safe repository-relative path");

/**
 * Which inputs a coordinator receipt may treat as equivalent. Absent means the
 * command is never cached; commands that read Git history, commit identity,
 * external services or undeclared environment must stay uncached.
 */
export const checkCacheSchema = z
  .object({
    inputs: z.enum(["tree", "tree-excluding-evidence"]),
    env: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).default([]),
    probes: z.array(z.array(z.string()).min(1)).default([]),
    /**
     * Untracked worktree inputs the command reads, such as installed
     * dependencies, hashed when the command runs and again afterwards.
     */
    dependencies: z.array(repositoryPathSchema).default([]),
    /**
     * Exact paths inside `dependencies` left out of the digest: tool state that
     * changes on every install or run (timestamps, caches) and is not an input.
     */
    dependencyExcludes: z.array(repositoryPathSchema).default([])
  })
  .strict();

export const checkCommandSchema = z
  .object({
    name: z.string().min(1),
    argv: z.array(z.string()).min(1).refine((args) => Boolean(args[0]?.trim()), "executable must not be blank"),
    /** Coordinator-run commands only: bounded by `maxConcurrentExpensive`. */
    expensive: z.boolean().optional(),
    cache: checkCacheSchema.optional(),
    /** Diagnostic re-runs after a failure; the original failure stays the outcome. */
    retry: z.number().int().min(0).max(2).optional()
  })
  .strict();

/** Only generated install prerequisites can select a directory. */
export const installPathSchema = repositoryPathSchema.refine((path) =>
  !/^[a-z]:/i.test(path) && !/[\\\p{Cc}]/u.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part.toLowerCase() !== ".git"),
  "expected a confined install path");
export const installDirectorySchema = z.union([z.literal("."), installPathSchema]);
export const finalCommandShape = checkCommandSchema.extend({ installCwd: installDirectorySchema.optional() });

/** An additive check proposal is reviewed with the code it names. */
export const checkProposalSchema = z.object({
  implementationCommitSha: gitShaSchema,
  commands: z.array(checkCommandSchema.pick({ name: true, argv: true })).min(1).max(32),
  entryPointPaths: z.array(repositoryPathSchema).min(1).max(100),
  description: z.string().trim().min(1).max(4000)
}).strict().refine((proposal) => new Set(proposal.commands.map((command) => command.name)).size === proposal.commands.length,
  "proposed command names must be unique");
export type CheckProposal = z.infer<typeof checkProposalSchema>;

export const artifactCitationSchema = z
  .object({
    agent: agentIdSchema,
    commitSha: gitShaSchema,
    path: repositoryPathSchema
  })
  .strict();

/** Non-whitespace rationale length in UTF-16 code units (JS string length after stripping whitespace). */
export const rationaleNonWhitespaceUtf16Length = (rationale: string): number =>
  rationale.replace(/\s/gu, "").length;

export const RATIONALE_MAX_NON_WHITESPACE_UTF16 = 1000;

const rationaleSchema = z
  .string()
  .min(1)
  .refine(
    (value) => rationaleNonWhitespaceUtf16Length(value) <= RATIONALE_MAX_NON_WHITESPACE_UTF16,
    `rationale non-whitespace content must be at most ${RATIONALE_MAX_NON_WHITESPACE_UTF16} UTF-16 code units`
  );

export const requiredChangesSchema = z.array(z.string().trim().pipe(rationaleSchema)).max(16);

const dispositionFields = {
  disposition: z.enum(["approve", "revise", "escalate"]),
  requiredChanges: requiredChangesSchema.default([])
};

type Disposition = { disposition: string; requiredChanges: string[] };
const validApproval = (vote: Disposition): boolean =>
  vote.disposition !== "approve" || vote.requiredChanges.length === 0;
const validPlanRevision = (vote: Disposition): boolean =>
  vote.disposition !== "revise" || vote.requiredChanges.length > 0;
const approvalError = "An approval must have no required changes.";
const revisionError = "A plan revision request must specify required changes.";

const commonArtifactFields = {
  protocolVersion: z.literal(1),
  issue: issueSchema,
  issueSessionId: issueSessionIdSchema,
  agent: agentIdSchema
} as const;

const commonPublishedBallotFields = {
  protocolVersion: z.literal(2),
  issue: issueSchema,
  issueSessionId: issueSessionIdSchema,
  agent: agentIdSchema,
  inputSetHash: digestSchema,
  actionId: actionIdSchema,
  responseSha256: digestSchema,
  rationale: rationaleSchema
} as const;

export const participationReadyArtifactSchema = z
  .object({
    ...commonArtifactFields,
    artifact: z.literal("participation-ready"),
    baselineSha: gitShaSchema,
    automationDigest: digestSchema
  })
  .strict();

/** Private agent response for plan and comparison ballots. */
export const planComparisonBallotResponseSchema = z
  .object({
    actionId: actionIdSchema,
    choice: agentIdSchema,
    requiredChanges: requiredChangesSchema.default([]),
    rationale: rationaleSchema
  })
  .strict();

/** Private agent response for consensus ballots. */
export const consensusBallotResponseSchema = z
  .object({
    actionId: actionIdSchema,
    ...dispositionFields,
    rationale: rationaleSchema
  })
  .strict()
  .refine(validApproval, approvalError);

export const planVerifyBallotResponseSchema = consensusBallotResponseSchema.refine(validPlanRevision, revisionError);

/** One plain path segment: letters, digits, and the punctuation Git trees commonly use. */
export const BASE_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9_.@+-]+$/;

/**
 * A plain segment plus the literal route delimiters web frameworks put in file
 * names (`[id]`, `[[...slug]]`, `(group)`, `$id`). Approved paths are matched
 * literally, never as globs, so `[` and `(` carry no pattern meaning here.
 */
const PRODUCT_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9_.@+$[\]()-]+$/;

/** Top-level directories that hold coordination evidence rather than product files. */
export const COORDINATION_ROOT_SEGMENTS: ReadonlySet<string> = new Set([".plans", ".signals", ".code-reviews"]);

/** One issue's own coordination folders, which a final reviewer never sees: they name the winner and quote earlier voting. */
export const issueCoordinationPaths = (issue: number): string[] =>
  [...COORDINATION_ROOT_SEGMENTS].map((root) => `${root}/issue-${issue}`);

/** True when every `[`/`(` closes with its own `]`/`)` around a non-empty body. */
const hasBalancedNonEmptyDelimiters = (segment: string): boolean => {
  const open: { close: string; at: number }[] = [];
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index];
    if (character === "[" || character === "(") {
      open.push({ close: character === "[" ? "]" : ")", at: index });
    } else if (character === "]" || character === ")") {
      const opened = open.pop();
      if (opened === undefined || opened.close !== character || opened.at === index - 1) return false;
    }
  }
  return open.length === 0;
};

/** One exact product path segment: no traversal, `.git`, wildcard, or malformed delimiter. */
export const isProductPathSegment = (segment: string): boolean =>
  PRODUCT_PATH_SEGMENT_PATTERN.test(segment) &&
  segment !== "." &&
  segment !== ".." &&
  segment.toLowerCase() !== ".git" &&
  hasBalancedNonEmptyDelimiters(segment);

const amendmentReasonSchema = rationaleSchema.refine((value) => value.trim().length > 0, "reason must not be blank");
export const amendmentPathSchema = repositoryPathSchema.refine((path) => {
  const segments = path.split("/");
  return segments.every(isProductPathSegment) && !COORDINATION_ROOT_SEGMENTS.has((segments[0] ?? "").toLowerCase());
}, "expected an exact product file path, not a directory, pattern, or coordination path");

export const planAmendmentRequestSchema = z.object({
  ...commonArtifactFields,
  artifact: z.literal("plan-amendment-request"),
  actionId: actionIdSchema,
  inputSetHash: digestSchema,
  scopeHash: digestSchema,
  explanation: amendmentReasonSchema,
  additionalPaths: z.array(z.object({ path: amendmentPathSchema, reason: amendmentReasonSchema }).strict()).min(1).max(100)
}).strict().refine((value) => new Set(value.additionalPaths.map((entry) => entry.path)).size === value.additionalPaths.length,
  "additional paths must be unique");

export const amendmentBallotResponseSchema = z.object({
  actionId: actionIdSchema,
  disposition: z.enum(["approve", "revise"]),
  rationale: amendmentReasonSchema
}).strict();

export const amendmentBallotArtifactSchema = z.object({
  ...commonPublishedBallotFields,
  artifact: z.literal("amendment-ballot"),
  sequence: z.number().int().positive(),
  request: artifactCitationSchema,
  plans: z.array(artifactCitationSchema).min(1),
  priorApprovals: z.array(artifactCitationSchema),
  disposition: z.enum(["approve", "revise"])
}).strict();

export type PlanAmendmentRequest = z.infer<typeof planAmendmentRequestSchema>;
export type AmendmentBallotArtifact = z.infer<typeof amendmentBallotArtifactSchema>;

/** Coordinator-published canonical plan ballot (protocol version 2). */
export const planBallotArtifactSchema = z
  .object({
    ...commonPublishedBallotFields,
    artifact: z.literal("plan-ballot"),
    requiredChanges: requiredChangesSchema.default([]),
    plans: z.array(artifactCitationSchema).min(1),
    reviews: z.array(artifactCitationSchema),
    choice: agentIdSchema
  })
  .strict();

export const implementationReadyArtifactSchema = z
  .object({
    ...commonArtifactFields,
    artifact: z.literal("implementation-ready"),
    inputSetHash: digestSchema,
    implementationCommitSha: gitShaSchema,
    checkProposal: checkProposalSchema.optional(),
    scopeHash: digestSchema.optional(),
    approvedPaths: z.array(repositoryPathSchema).min(1)
  })
  .strict();

/** Coordinator-published canonical comparison ballot (protocol version 2). */
export const comparisonBallotArtifactSchema = z
  .object({
    ...commonPublishedBallotFields,
    artifact: z.literal("comparison-ballot"),
    requiredChanges: requiredChangesSchema.default([]),
    implementations: z.array(artifactCitationSchema).min(1),
    choice: agentIdSchema
  })
  .strict();

export const revisionReadyArtifactSchema = z
  .object({
    ...commonArtifactFields,
    artifact: z.literal("revision-ready"),
    inputSetHash: digestSchema,
    round: z.number().int().min(1),
    revisedBranchHead: gitShaSchema,
    checkProposal: checkProposalSchema.optional(),
    scopeHash: digestSchema.optional(),
    basedOn: z.array(gitShaSchema).min(1)
  })
  .strict();

export const FINAL_REVIEW_ROUNDS = 3;
export const FINAL_REVIEW_MAX_FINDINGS = 50;
export const FINAL_REVIEW_TEXT_MAX_UTF16 = 2000;
export const FINDING_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

const finalReviewTextSchema = z.string().max(FINAL_REVIEW_TEXT_MAX_UTF16,
  `text must be at most ${FINAL_REVIEW_TEXT_MAX_UTF16} UTF-16 code units`)
  .refine((value) => value.trim().length > 0, "text must not be blank");
const findingIdSchema = z.string().regex(FINDING_ID_PATTERN, "expected a finding ID of 1-32 letters, digits, underscores or hyphens");

export const finalReviewFindingSchema = z.object({
  id: findingIdSchema,
  severity: z.enum(["blocking", "minor"]),
  path: repositoryPathSchema,
  line: z.number().int().positive().refine(Number.isSafeInteger, "expected a safe integer line"),
  rule: finalReviewTextSchema,
  failure: finalReviewTextSchema
}).strict();

const uniqueIds = (items: readonly { id: string }[]): boolean => new Set(items.map((item) => item.id)).size === items.length;

/** A validated final review, kept with its accepted submission. */
export const finalReviewRecordSchema = z.object({
  actionId: actionIdSchema,
  inputSetHash: digestSchema,
  reviewedSha: gitShaSchema,
  verdict: finalReviewTextSchema,
  findings: z.array(finalReviewFindingSchema).max(FINAL_REVIEW_MAX_FINDINGS).refine(uniqueIds, "finding IDs must be unique")
}).strict();

const findingDispositionsSchema = z.array(z.object({
  id: findingIdSchema,
  disposition: z.enum(["fixed", "rejected"]),
  explanation: finalReviewTextSchema
}).strict()).min(1).max(FINAL_REVIEW_MAX_FINDINGS).refine(uniqueIds, "finding IDs must be unique");

export const finalFixReadyArtifactSchema = revisionReadyArtifactSchema.extend({
  artifact: z.literal("final-fix-ready"),
  actionId: actionIdSchema,
  round: z.number().int().min(1).max(FINAL_REVIEW_ROUNDS),
  reviewSubmissionSha: gitShaSchema,
  dispositions: findingDispositionsSchema
}).strict();

/** The author's validated answer to one final review. */
export const finalFixRecordSchema = z.object({
  actionId: actionIdSchema,
  inputSetHash: digestSchema,
  reviewSubmissionSha: gitShaSchema,
  parentSha: gitShaSchema,
  dispositions: findingDispositionsSchema
}).strict();

export type FinalReviewFinding = z.infer<typeof finalReviewFindingSchema>;
export type FinalReviewRecord = z.infer<typeof finalReviewRecordSchema>;
export type FinalFixRecord = z.infer<typeof finalFixRecordSchema>;
export type FinalFixReadyArtifact = z.infer<typeof finalFixReadyArtifactSchema>;

/** Coordinator-published canonical consensus ballot (protocol version 2). */
export const consensusBallotArtifactSchema = z
  .object({
    ...commonPublishedBallotFields,
    artifact: z.literal("consensus-ballot"),
    round: z.number().int().min(1),
    revisionCommitSha: gitShaSchema,
    ...dispositionFields
  })
  .strict()
  .refine(validApproval, approvalError);

export const planVerifyBallotArtifactSchema = z.object({
  ...commonPublishedBallotFields,
  artifact: z.literal("plan-verify-ballot"),
  round: z.number().int().positive(),
  revisedPlan: artifactCitationSchema,
  ...dispositionFields
}).strict().refine(validApproval, approvalError).refine(validPlanRevision, revisionError);

export type PlanVerifyBallotArtifact = z.infer<typeof planVerifyBallotArtifactSchema>;

/** Agent-published proof of filing after the final ballot batch is public. */
export const followUpIssueArtifactSchema = z.object({
  ...commonArtifactFields,
  artifact: z.literal("follow-up-ready"),
  actionId: actionIdSchema,
  inputSetHash: digestSchema,
  round: z.literal(3),
  revisionCommitSha: gitShaSchema,
  followUpIssueUrl: z.string().url()
}).strict();

/** Stored only after the coordinator has checked the remote issue. */
export const followUpEvidenceSchema = z.object({
  number: issueSchema,
  url: z.string().url(),
  revisionCommitSha: gitShaSchema
}).strict();
export type FollowUpEvidence = z.infer<typeof followUpEvidenceSchema>;
export type FollowUpIssueArtifact = z.infer<typeof followUpIssueArtifactSchema>;

export const finalizationArtifactSchema = z
  .object({
    ...commonArtifactFields,
    artifact: z.literal("finalization"),
    consensusSha: gitShaSchema,
    finalSha: gitShaSchema,
    checks: z.array(
      z
        .object({
          argv: z.array(z.string().min(1)).min(1),
          exitCode: z.number().int()
        })
        .strict()
    )
  })
  .strict();

export const publishedArtifactSchema = z.discriminatedUnion("artifact", [
  participationReadyArtifactSchema,
  planBallotArtifactSchema,
  planVerifyBallotArtifactSchema,
  implementationReadyArtifactSchema,
  comparisonBallotArtifactSchema,
  revisionReadyArtifactSchema,
  finalFixReadyArtifactSchema,
  consensusBallotArtifactSchema,
  finalizationArtifactSchema,
  followUpIssueArtifactSchema,
  planAmendmentRequestSchema,
  amendmentBallotArtifactSchema
]);

export type ParticipationReadyArtifact = z.infer<typeof participationReadyArtifactSchema>;
export type PlanComparisonBallotResponse = z.infer<typeof planComparisonBallotResponseSchema>;
export type ConsensusBallotResponse = z.infer<typeof consensusBallotResponseSchema>;
export type PlanBallotArtifact = z.infer<typeof planBallotArtifactSchema>;
export type ImplementationReadyArtifact = z.infer<typeof implementationReadyArtifactSchema>;
export type ComparisonBallotArtifact = z.infer<typeof comparisonBallotArtifactSchema>;
export type RevisionReadyArtifact = z.infer<typeof revisionReadyArtifactSchema>;
export type ConsensusBallotArtifact = z.infer<typeof consensusBallotArtifactSchema>;
export type FinalizationArtifact = z.infer<typeof finalizationArtifactSchema>;
export type PublishedArtifact = z.infer<typeof publishedArtifactSchema>;

export type JsonResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const parseJsonWithSchema = <T>(raw: string, schema: z.ZodType<T>): JsonResult<T> => {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    return { ok: false, error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: z.prettifyError(parsed.error) };
  }
  return { ok: true, value: parsed.data };
};

export const validateCommonArtifactFields = (
  artifact: { issue: number; issueSessionId: string; agent: string },
  expected: { issue: number; issueSessionId: string; agent: string }
): string[] => {
  const outstanding: string[] = [];
  if (artifact.issue !== expected.issue) outstanding.push(`artifact issue must be ${expected.issue}`);
  if (artifact.issueSessionId !== expected.issueSessionId) outstanding.push("artifact issueSessionId is stale or incorrect");
  if (artifact.agent !== expected.agent) outstanding.push(`artifact agent must be ${expected.agent}`);
  return outstanding;
};
