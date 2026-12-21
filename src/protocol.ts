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
export const REQUIRED_CHANGES_MAX_ITEMS = 16;

const rationaleSchema = z
  .string()
  .min(1)
  .refine(
    (value) => rationaleNonWhitespaceUtf16Length(value) <= RATIONALE_MAX_NON_WHITESPACE_UTF16,
    `rationale non-whitespace content must be at most ${RATIONALE_MAX_NON_WHITESPACE_UTF16} UTF-16 code units`
  );

const requiredChangeItemSchema = z
  .string()
  .trim()
  .min(1, "required change must not be blank")
  .refine(
    (value) => rationaleNonWhitespaceUtf16Length(value) <= RATIONALE_MAX_NON_WHITESPACE_UTF16,
    `required change non-whitespace content must be at most ${RATIONALE_MAX_NON_WHITESPACE_UTF16} UTF-16 code units`
  );

export const requiredChangesListSchema = z
  .array(requiredChangeItemSchema)
  .max(REQUIRED_CHANGES_MAX_ITEMS, `requiredChanges may contain at most ${REQUIRED_CHANGES_MAX_ITEMS} items`);

export const requiredChangesSchema = requiredChangesListSchema.default([]);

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
    rationale: rationaleSchema,
    requiredChanges: requiredChangesSchema
  })
  .strict();

/** Private agent response for consensus ballots. */
export const consensusBallotResponseSchema = z
  .object({
    actionId: actionIdSchema,
    disposition: z.enum(["approve", "revise", "escalate"]),
    rationale: rationaleSchema,
    requiredChanges: requiredChangesSchema
  })
  .strict()
  .refine(
    (value) => value.disposition !== "approve" || value.requiredChanges.length === 0,
    { path: ["requiredChanges"], message: "approve ballots must not include requiredChanges" }
  );

/** Private agent response for plan-verification ballots. */
export const planVerifyBallotResponseSchema = z
  .object({
    actionId: actionIdSchema,
    disposition: z.enum(["approve", "revise", "escalate"]),
    rationale: rationaleSchema,
    requiredChanges: requiredChangesSchema
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.disposition === "approve" && value.requiredChanges.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["requiredChanges"],
        message: "approve ballots must not include requiredChanges"
      });
    }
    if (value.disposition === "revise" && value.requiredChanges.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["requiredChanges"],
        message: "revise plan-verification ballots require at least one requiredChanges entry"
      });
    }
  });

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
    plans: z.array(artifactCitationSchema).min(1),
    reviews: z.array(artifactCitationSchema),
    choice: agentIdSchema,
    requiredChanges: requiredChangesSchema
  })
  .strict();

/** Coordinator-published canonical plan-verification ballot (protocol version 2). */
export const planVerifyBallotArtifactSchema = z
  .object({
    ...commonPublishedBallotFields,
    artifact: z.literal("plan-verify-ballot"),
    round: z.number().int().min(1),
    revisedPlan: artifactCitationSchema,
    disposition: z.enum(["approve", "revise", "escalate"]),
    requiredChanges: requiredChangesSchema
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.disposition === "approve" && value.requiredChanges.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["requiredChanges"],
        message: "approve ballots must not include requiredChanges"
      });
    }
    if (value.disposition === "revise" && value.requiredChanges.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["requiredChanges"],
        message: "revise plan-verification ballots require at least one requiredChanges entry"
      });
    }
  });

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
    implementations: z.array(artifactCitationSchema).min(1),
    choice: agentIdSchema,
    requiredChanges: requiredChangesSchema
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

/** Coordinator-published canonical consensus ballot (protocol version 2). */
export const consensusBallotArtifactSchema = z
  .object({
    ...commonPublishedBallotFields,
    artifact: z.literal("consensus-ballot"),
    round: z.number().int().min(1),
    revisionCommitSha: gitShaSchema,
    disposition: z.enum(["approve", "revise", "escalate"]),
    requiredChanges: requiredChangesSchema
  })
  .strict()
  .refine(
    (value) => value.disposition !== "approve" || value.requiredChanges.length === 0,
    { path: ["requiredChanges"], message: "approve ballots must not include requiredChanges" }
  );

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
  consensusBallotArtifactSchema,
  finalizationArtifactSchema,
  followUpIssueArtifactSchema,
  planAmendmentRequestSchema,
  amendmentBallotArtifactSchema
]);

export type ParticipationReadyArtifact = z.infer<typeof participationReadyArtifactSchema>;
export type PlanComparisonBallotResponse = z.infer<typeof planComparisonBallotResponseSchema>;
export type ConsensusBallotResponse = z.infer<typeof consensusBallotResponseSchema>;
export type PlanVerifyBallotResponse = z.infer<typeof planVerifyBallotResponseSchema>;
export type AmendmentBallotResponse = z.infer<typeof amendmentBallotResponseSchema>;
export type PlanComparisonBallotResponseInput = z.input<typeof planComparisonBallotResponseSchema>;
export type ConsensusBallotResponseInput = z.input<typeof consensusBallotResponseSchema>;
export type PlanVerifyBallotResponseInput = z.input<typeof planVerifyBallotResponseSchema>;
export type AmendmentBallotResponseInput = z.input<typeof amendmentBallotResponseSchema>;
export type PlanBallotArtifact = z.infer<typeof planBallotArtifactSchema>;
export type PlanVerifyBallotArtifact = z.infer<typeof planVerifyBallotArtifactSchema>;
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
