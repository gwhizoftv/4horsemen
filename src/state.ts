import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import {
  actionIdSchema,
  requiredChangesSchema,
  checkCommandSchema,
  finalCommandShape,
  installDirectorySchema,
  installPathSchema,
  checkProposalSchema,
  artifactCitationSchema,
  planAmendmentRequestSchema,
  agentIdSchema,
  citationDigestSchema,
  digestSchema,
  finalFixRecordSchema,
  finalReviewRecordSchema,
  FINAL_REVIEW_ROUNDS,
  gitShaSchema,
  followUpEvidenceSchema,
  issueSchema,
  issueSessionIdSchema,
  repositoryPathSchema
} from "./protocol.js";
import { githubLoginSchema, githubProfileSchema } from "./githubAuth.js";
import { githubRepositoryFromOrigin } from "./githubIssue.js";
import { sha256 } from "./hash.js";
import { assertNoSymlink, agentRuntimePaths, containedPath, type IssueRuntimePaths } from "./paths.js";
import { resourceEvidenceSchema } from "./resourceEvidence.js";
import {
  DEFAULT_MAX_REVISION_ROUNDS,
  DEFAULT_PR_POLICY,
  STEP_DEFINITIONS,
  type EvidenceId,
  type GateId,
  type PrPolicy,
  type WorkflowProfile,
  type WorkflowStepId
} from "./steps.js";

export const RUNTIME_FORMAT_VERSION = 4;

const LEGACY_RUNTIME_FORMAT_VERSIONS = new Set([2, 3]);

export const isLegacyRuntimeFormat = (value: unknown): value is 2 | 3 =>
  typeof value === "number" && LEGACY_RUNTIME_FORMAT_VERSIONS.has(value);

const RUNTIME_FORMAT_WIPE_MESSAGE =
  "Runtime format versions 2 and 3 are no longer supported. Wipe this issue with `coord wipe-issue <issue>` and start it again.";

const workflowProfileSchema = z.enum(["solo", "reviewed", "consensus"]);
const prPolicySchema = z.enum(["owner-only", "coord-open-unmerged", "coord-merged"]);
const deliverySchema = z.enum(["pull", "nudge", "both"]);
const stepIdSchema = z.enum([
  "R1.join",
  "R2.plan",
  "R3.review",
  "R3.plan-ballot",
  "R3.plan-revise",
  "R3.plan-verify",
  "R4.implement",
  "R4.amend-ballot",
  "R5.compare",
  "R5.compare-ballot",
  "R6.revise",
  "R6.ballot",
  "R6.follow-up",
  "R6.final-review",
  "R6.final-fix",
  "R7.finalize"
]);
const gateIdSchema = z.enum([
  "gate-1-join",
  "gate-2-plans",
  "gate-3-selection",
  "gate-4-implementations",
  "gate-5-comparison",
  "gate-6-consensus",
  "gate-7-finalized"
]);
const evidenceIdSchema = z.enum([
  "join-published",
  "plan-published",
  "review-published",
  "plan-response-accepted",
  "plan-revision-published",
  "plan-verification-accepted",
  "implementation-pinned",
  "amendment-response-accepted",
  "comparison-published",
  "comparison-response-accepted",
  "revision-pinned",
  "consensus-response-accepted",
  "follow-up-published",
  "final-review-published",
  "final-fix-pinned",
  "finalization-verified"
]);
const ballotStepIdSchema = z.enum(["R3.plan-ballot", "R3.plan-verify", "R5.compare-ballot", "R6.ballot", "R4.amend-ballot"]);
const timestampSchema = z.string().datetime({ offset: true });

export { checkCommandSchema, checkCacheSchema } from "./protocol.js";

/**
 * Local verification the agent-clone hooks run, declared as argument vectors so
 * the hook bodies never branch on an ecosystem marker or grep the product for a
 * script name. Absent means "undeclared" and fails an agent clone closed; the
 * two empty arrays are the explicit, recorded way to opt out.
 */
export const verifyConfigSchema = z
  .object({
    precommit: z.array(checkCommandSchema),
    prepush: z.array(checkCommandSchema)
  })
  .strict();

export const verifyPhaseSchema = z.enum(["precommit", "prepush"]);

/** Opt-in prose/image allowlist; never infer documentation from an extension. */
export const documentationProfileSchema = z.object({
  paths: z.array(repositoryPathSchema).min(1),
  verify: verifyConfigSchema,
  checks: z.array(checkCommandSchema)
}).strict();

/**
 * Critical path fragments, also exposed by the legacy hook-scope interface.
 * That compatibility interface is line-oriented, so whitespace is rejected
 * rather than producing an ambiguous token an older hook would mis-split.
 */
const pathTokenSchema = z
  .string()
  .min(1)
  .refine((value) => !/\s/.test(value), "workflow-critical entries must not contain whitespace");

const pathMatchShape = {
  prefixes: z.array(pathTokenSchema).default([]),
  files: z.array(pathTokenSchema).default([])
};

/**
 * Opt-in coordinator-owned verification. `local` (the default) keeps today's
 * hook behavior. `coordinator` binds hooks to `coordinated` only while a clone
 * is in an active coordinator run, and gates every implementation/revision pin
 * on `candidate`. Paths outside `covers` and every rule run the full `checks`.
 */
export const verificationPolicySchema = z
  .object({
    mode: z.enum(["local", "coordinator"]).default("local"),
    coordinated: verifyConfigSchema.optional(),
    candidate: z
      .object({
        checks: z.array(checkCommandSchema),
        covers: z.object(pathMatchShape).strict(),
        rules: z
          .array(
            z
              .object({
                ...pathMatchShape,
                add: z.union([z.literal("all"), z.array(z.string().min(1)).min(1)])
              })
              .strict()
          )
          .default([])
      })
      .strict()
      .optional(),
    maxConcurrentExpensive: z.number().int().min(1).max(8).default(1)
  })
  .strict();

/** What a workspace was installed against, so `coord doctor` can report drift. */
export const installStampSchema = z
  .object({
    installRoot: z.string().min(1),
    cliEntry: z.string().min(1),
    version: z.string().min(1),
    commit: gitShaSchema,
    /**
     * Digest of the hook bodies, shim template, and launcher template the
     * clones actually execute. The commit alone cannot see an uncommitted edit
     * to a canonical body, which is how a hook rewritten to `exit 0` passed
     * inspection while every clone ran it.
     */
    canonicalDigest: digestSchema,
    installedAt: timestampSchema,
    productRoot: z.string().min(1),
    cloneRoot: z.string().min(1),
    vendored: z.boolean(),
    /** Bootstrap commands were run in the install checkout. */
    bootstrapped: z.boolean(),
    /**
     * Coordination created the install checkout and may therefore delete it.
     * Running `pnpm install` inside somebody's existing clone is not ownership.
     */
    ownsInstallRoot: z.boolean(),
    wroteProductIgnore: z.boolean(),
    wroteAgentsMd: z.boolean(),
    /**
     * Resolved absolute mailbox root this workspace was installed against.
     * Optional so a stamp written before the mailbox existed still parses; a
     * reinstall fills it in.
     */
    completesRoot: z.string().min(1).optional()
  })
  .strict();

/**
 * `cursor` is the retained identity of an upgraded Grok participant: branches,
 * clones, journals and votes keep that spelling, but both name one seat. Use
 * this only to compare selections, never to rewrite stored evidence.
 */
export const agentSeat = (id: string): string => (id === "cursor" ? "grok" : id);
export const isGrokSeat = (id: string): boolean => agentSeat(id) === "grok";
/** The saved spelling of a requested agent, or the request itself when nothing matches. */
export const savedAgentId = (saved: readonly string[], requested: string): string =>
  saved.find((id) => agentSeat(id) === agentSeat(requested)) ?? requested;
const uniqueSeats = (ids: readonly string[]): boolean => new Set(ids.map(agentSeat)).size === ids.length;

const PROVIDER_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[^\s/\p{Cc}]+)+$/u;
export const MODEL_VALUE_PATTERN = /^[A-Za-z0-9][^\s\p{Cc}]*$/u;
export const EFFORT_VALUE_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const MODEL_SUPPORTED_SEATS = new Set(["codex", "claude", "antigravity", "muse", "grok", "copilot", "opencode"]);
const EFFORT_SUPPORTED_SEATS = new Set(["codex", "claude", "antigravity", "muse", "grok", "copilot"]);
export const supportsAgentModel = (id: string): boolean => MODEL_SUPPORTED_SEATS.has(agentSeat(id));
export const supportsAgentEffort = (id: string): boolean => EFFORT_SUPPORTED_SEATS.has(agentSeat(id));

export const ownerUiKindSchema = z.enum(["terminal", "xterm", "none"]);
export type OwnerUiKind = z.infer<typeof ownerUiKindSchema>;
const fonts = {
  fontFamily: z.string().max(256).regex(/^[^\p{Cc}]+$/u).trim().min(1).optional(),
  fontSize: z.number().int().min(6).max(72).optional()
};
export const themeNames = ["Basic", "Grass", "Pro", "Ocean", "Red Sands", "Claude 1", "Codex 1", "Cursor 1",
  "Gemini 1", "Grok 1", "Muse 1", "OpenCode 1", "Copilot 1"] as const;
const ownerUiSchema = z.union([ownerUiKindSchema, z.object({ kind: ownerUiKindSchema, ...fonts }).strict()]);
export type OwnerUi = z.infer<typeof ownerUiSchema>;
export const uiSettings = (ui?: OwnerUi) => typeof ui === "string" ? { kind: ui } : ui;
export const resolveOwnerUi = (ui?: OwnerUi, override?: OwnerUiKind) => {
  const settings = uiSettings(ui);
  const kind: OwnerUiKind = override ?? settings?.kind ?? (process.platform === "darwin" ? "terminal" : "none");
  return { kind, fontFamily: settings?.fontFamily ?? "monospace", fontSize: settings?.fontSize ?? 16 };
};
export type ViewerSettings = ReturnType<typeof resolveOwnerUi>;

export const agentConfigSchema = z
  .object({
    id: agentIdSchema,
    root: z.string().min(1),
    launcher: z.string().min(1),
    delivery: deliverySchema.default("pull"),
    harnessProcess: z.string().min(1).optional(),
    /** One literal `--model` value (or OpenCode's provider/model; nested paths and : variants allowed). */
    model: z.string().regex(MODEL_VALUE_PATTERN,
      "model must be one id without a leading option, whitespace or control characters").optional(),
    /** One literal effort / reasoning-effort token passed to the agent CLI on launch. */
    effort: z.string().regex(EFFORT_VALUE_PATTERN,
      "effort must start with a letter and contain only letters, digits, '_' or '-' (no leading option, whitespace or control characters)").optional(),
    /** tmux send-keys before the nudge text (e.g. vim insert `i`). */
    nudgePrelude: z.array(z.string().min(1)).optional(),
    /** tmux send-keys after the nudge text (e.g. Enter or C-j). */
    nudgeSubmit: z.array(z.string().min(1)).optional(),
    /** macOS Terminal.app settings-set (profile) name for owner attach windows. */
    terminalProfile: z.string().min(1).optional(),
    xterm: z.object({ ...fonts, theme: z.enum(themeNames).optional() }).strict().optional(),
    /**
     * Only onboarding may discover this binding. Null opts out of future setup.
     */
    codexQuota: z
      .object({
        codexHome: z
          .string()
          .min(1)
          .refine((value) => isAbsolute(value) && resolve(value) === value, "codexHome must be an absolute canonical path"),
        accountId: z.string().trim().min(1),
        /**
         * The Codex CLI version the owner validated live for automatic
         * recovery. Without it, quota reads only enrich holds and every
         * resource hold waits for the owner.
         */
        validatedVersion: z.string().regex(/^\d+\.\d+\.\d+$/).optional()
      })
      .strict()
      .nullable()
      .optional()
  })
  .strict()
  .superRefine((agent, ctx) => {
    if (agent.model !== undefined && !supportsAgentModel(agent.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["model"],
        message: "model is only supported on the codex, claude, antigravity, muse, grok, copilot, and opencode agents"
      });
    }
    if (agent.model !== undefined && agent.id === "copilot" && agent.model.toLowerCase() === "auto") {
      ctx.addIssue({ code: "custom", path: ["model"],
        message: "copilot requires a concrete model id, not 'auto'; choose one from Copilot's /model list" });
    }
    if (agent.model !== undefined && agent.id === "opencode" && !PROVIDER_MODEL.test(agent.model)) {
      ctx.addIssue({ code: "custom", path: ["model"],
        message: "model must be provider/model without empty segments, whitespace or control characters" });
    }
    if (agent.effort !== undefined && !supportsAgentEffort(agent.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["effort"],
        message: agent.id === "opencode"
          ? "opencode has no interactive effort option; remove effort from its agent config"
          : "effort is only supported on the codex, claude, antigravity, muse, grok, and copilot agents"
      });
    }
    if (agent.id === "opencode" && agent.delivery !== "pull") {
      ctx.addIssue({ code: "custom", path: ["delivery"],
        message: "OpenCode requires pull delivery; automatic terminal delivery is not supported" });
    }
  });

/** Conditional future checks; never applied to a baseline lacking the entry point. */
export const adoptedCheckSchema = z.object({
  id: digestSchema,
  issue: issueSchema,
  proposal: checkProposalSchema,
  blobs: z.record(repositoryPathSchema, gitShaSchema),
  activationPins: z.array(gitShaSchema).default([])
}).strict();
export type AdoptedCheck = z.infer<typeof adoptedCheckSchema>;

export const dependencyInstallSchema = z.object({
  argv: checkCommandSchema.shape.argv.refine((args) => args.every((arg) => !arg.includes("\0")), "invalid install argument"),
  cwd: installDirectorySchema.default("."),
  outputPath: installPathSchema.optional()
}).strict();
export type DependencyInstall = z.infer<typeof dependencyInstallSchema>;

export const finalCheckCommandSchema = finalCommandShape.refine(
  (command) => command.installCwd === undefined || (command.name === "install" && command.cache === undefined),
  "installCwd is reserved for uncached install prerequisites"
);

export const checkAmendmentSchema = z.object({
  id: digestSchema,
  authorizedPin: gitShaSchema,
  additions: z.array(adoptedCheckSchema),
  commands: z.array(finalCheckCommandSchema),
  policyDigest: digestSchema,
  recordedAt: timestampSchema
}).strict();
export type CheckAmendment = z.infer<typeof checkAmendmentSchema>;

const postCompleteCommands = z.array(checkCommandSchema.pick({ name: true, argv: true }).extend({
  name: z.string().trim().min(1),
  timeoutMs: z.number().int().positive().max(2_147_483_647).optional()
}).strict());

export const postCompleteRecordSchema = z.object({
  name: z.string().min(1),
  status: z.enum(["pending", "running", "succeeded", "failed"]),
  exitCode: z.number().int().nullable(),
  logPath: z.string().nullable(),
  error: z.string().nullable(),
  pid: z.number().int().positive().nullable(),
  deadlineAt: timestampSchema.optional(),
  processIdentity: z.string().optional()
}).strict();
export type PostCompleteRecord = z.infer<typeof postCompleteRecordSchema>;

const remoteTokenSchema = (field: string) => z
  .string()
  .min(1)
  .refine((value) => !/^-|\s|\0/.test(value), `${field} must not start with '-', contain whitespace, or contain NUL`);

const remoteConfigSchema = z
  .object({
    name: remoteTokenSchema("remote name"),
    host: remoteTokenSchema("remote host"),
    repository: z.string().min(1).refine((value) => !value.includes("\0"), "remote repository must not contain NUL")
  })
  .strict();

export const coordinatorConfigSchema = z
  .object({
    ownerUi: ownerUiSchema.optional(),
    project: z.string().min(1),
    origin: z.string().min(1),
    agents: z.array(agentConfigSchema).min(1),
    branch: z.string().refine((value) => value.includes("{issue}") && value.includes("{agent}")),
    baseBranch: z.string().min(1).default("main"),
    profile: workflowProfileSchema.default("consensus"),
    maxRevisionRounds: z.literal(DEFAULT_MAX_REVISION_ROUNDS).default(DEFAULT_MAX_REVISION_ROUNDS),
    prPolicy: prPolicySchema.default(DEFAULT_PR_POLICY),
    /** Preferred independent reviewer of the final change; coord falls back in roster order. */
    finalReviewer: agentIdSchema.optional(),
    digestPaths: z
      .array(
        z
          .string()
          .min(1)
          .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), "digest path must be confined")
      )
      .default([]),
    contextPaths: z
      .array(
        z
          .string()
          .min(1)
          .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), "context path must be confined")
      )
      .default([]),
    remotes: z.array(remoteConfigSchema).default([]),
    checks: z.array(finalCheckCommandSchema),
    dependencyInstall: dependencyInstallSchema.nullable().optional(),
    postComplete: postCompleteCommands.optional(),
    adoptedChecks: z.array(adoptedCheckSchema).optional(),
    pollIntervalMs: z.number().int().min(100).max(60_000).default(1_000),
    toolchain: z.string().min(1).optional(),
    verify: verifyConfigSchema.optional(),
    documentation: documentationProfileSchema.optional(),
    verification: verificationPolicySchema.optional(),
    workflowCriticalPrefixes: z.array(pathTokenSchema).default([]),
    workflowCriticalFiles: z.array(pathTokenSchema).default([]),
    /**
     * Absolute root of the completion mailbox. Optional: a flat workspace
     * derives the sibling of the runtime directory. Nested or shared runtimes that do
     * not share that parent must state it, because the derived sibling would
     * put two products' receipts in one tree.
     */
    completesRoot: z.string().min(1).optional(),
    /**
     * The GitHub account this workspace's git and gh operations use (#227).
     * The optional public profile supplies the Git author. Absent selection means
     * ambient gh/git credentials, exactly as before the selection existed.
     */
    github: z.object({ account: githubLoginSchema, profile: githubProfileSchema.optional() }).strict()
      .refine(({ account, profile }) => !profile || profile.login.toLowerCase() === account.toLowerCase(),
        "GitHub author profile must match the selected account").optional(),
    coordination: installStampSchema.optional()
  })
  .strict()
  .superRefine((config, context) => {
    const ids = config.agents.map((agent) => agent.id);
    for (const [index, agent] of config.agents.entries()) {
      if (agent.codexQuota !== undefined && agent.id !== "codex") {
        context.addIssue({ code: "custom", message: "codexQuota is only valid on the codex agent", path: ["agents", index, "codexQuota"] });
      }
    }
    if (!uniqueSeats(ids)) {
      context.addIssue({ code: "custom", message: "agent ids must be unique (cursor and grok name one participant)", path: ["agents"] });
    }
    if (new Set(config.digestPaths).size !== config.digestPaths.length) {
      context.addIssue({ code: "custom", message: "digest paths must be unique", path: ["digestPaths"] });
    }
    if (new Set(config.contextPaths).size !== config.contextPaths.length) {
      context.addIssue({ code: "custom", message: "context paths must be unique", path: ["contextPaths"] });
    }
    if (new Set(config.remotes.map((remote) => remote.name)).size !== config.remotes.length) {
      context.addIssue({ code: "custom", message: "remote names must be unique", path: ["remotes"] });
    }
    refineVerificationPolicy(config.verification, config.checks, context);
  });

/**
 * A check name identifies one command everywhere it appears, so candidate
 * selection can deduplicate by name without dropping a different command a
 * risk rule required. Rules may only add commands the final gate declares.
 */
function refineVerificationPolicy(
  verification: z.infer<typeof verificationPolicySchema> | undefined,
  checks: readonly CheckCommand[],
  context: z.RefinementCtx
): void {
  if (verification === undefined) return;
  const issue = (message: string, path: (string | number)[]) =>
    context.addIssue({ code: "custom", message, path: ["verification", ...path] });
  if (verification.mode === "coordinator" && (verification.coordinated === undefined || verification.candidate === undefined)) {
    issue("coordinator mode requires both coordinated and candidate", ["mode"]);
  }
  const finalNames = checks.map((check) => check.name);
  if (new Set(finalNames).size !== finalNames.length) {
    context.addIssue({ code: "custom", message: "check names must be unique when verification is declared", path: ["checks"] });
  }
  const candidate = verification.candidate;
  if (candidate === undefined) return;
  const candidateNames = candidate.checks.map((check) => check.name);
  if (new Set(candidateNames).size !== candidateNames.length) issue("candidate check names must be unique", ["candidate", "checks"]);
  for (const [index, check] of candidate.checks.entries()) {
    const same = checks.find((entry) => entry.name === check.name);
    if (same !== undefined && ((same.installCwd ?? ".") !== "." || JSON.stringify(same.argv) !== JSON.stringify(check.argv))) {
      issue(`candidate check ${check.name} names a different command than the final check of that name`, ["candidate", "checks", index]);
    }
  }
  for (const [index, rule] of candidate.rules.entries()) {
    if (rule.add === "all") continue;
    for (const name of rule.add) {
      if (!finalNames.includes(name)) issue(`rule adds undeclared check ${name}`, ["candidate", "rules", index, "add"]);
    }
  }
}

/**
 * What an operator may hand to `coord install --declare`: the parts of a
 * workspace config that are the product's decision rather than the installer's.
 * Identity, agent roots, and the install stamp are deliberately absent — those
 * are derived from the arguments of the install itself, so a declaration file
 * cannot quietly redirect a clone.
 */
export const workspaceDeclarationSchema = z
  .object({
    ownerUi: ownerUiSchema.optional(),
    toolchain: z.string().min(1).optional(),
    verify: verifyConfigSchema.optional(),
    documentation: documentationProfileSchema.optional(),
    verification: verificationPolicySchema.optional(),
    workflowCriticalPrefixes: z.array(pathTokenSchema).optional(),
    workflowCriticalFiles: z.array(pathTokenSchema).optional(),
    checks: z.array(checkCommandSchema).optional(),
    dependencyInstall: dependencyInstallSchema.nullable().optional(),
    postComplete: postCompleteCommands.optional(),
    branch: z
      .string()
      .refine((value) => value.includes("{issue}") && value.includes("{agent}"))
      .optional(),
    prPolicy: prPolicySchema.optional(),
    finalReviewer: agentIdSchema.optional(),
    digestPaths: z
      .array(
        z
          .string()
          .min(1)
          .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), "digest path must be confined")
      )
      .optional(),
    contextPaths: z
      .array(
        z
          .string()
          .min(1)
          .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), "context path must be confined")
      )
      .optional(),
    pollIntervalMs: z.number().int().min(100).max(60_000).optional()
  })
  .strict();

export const verifiedGuardSchema = z.object({
  issue: issueSchema,
  version: z.string().trim().min(1).max(256).refine((version) => version.toLowerCase() !== "unknown"),
  binding: digestSchema,
  verifiedAt: timestampSchema
}).strict();
export type VerifiedGuard = z.infer<typeof verifiedGuardSchema>;
export const verifiedGuardsSchema = z.record(agentIdSchema, verifiedGuardSchema);

export const startStateSchema = z
  .object({
    ownerUi: ownerUiSchema.optional(),
    formatVersion: z.literal(RUNTIME_FORMAT_VERSION),
    issue: issueSchema,
    issueSessionId: issueSessionIdSchema,
    baselineSha: gitShaSchema,
    profile: workflowProfileSchema,
    originalRoster: z.array(agentIdSchema).min(1),
    branchTemplate: z.string().min(1),
    baseBranch: z.string().min(1),
    maxRevisionRounds: z.literal(DEFAULT_MAX_REVISION_ROUNDS),
    prPolicy: prPolicySchema,
    /**
     * Frozen reviewer preference for a new consensus run. Deliberately has no
     * read-time default: absent means the issue predates the final review and
     * keeps the earlier sequence through every recovery.
     */
    finalReviewer: agentIdSchema.optional(),
    /** Full checks must pass before consensus. Absent keeps the earlier sequence, also without a default. */
    reviewVerification: z.literal(true).optional(),
    automationDigest: digestSchema,
    automationDigestScheme: z.literal("sha256-length-prefixed-v1"),
    automationDigestSources: z
      .array(
        z
          .object({
            id: z.string().min(1),
            sha256: digestSchema
          })
          .strict()
      )
      .min(1),
    trustedSourceCommit: gitShaSchema,
    origin: z.string().min(1),
    /** Frozen like origin: resume, attach and the run loop keep the account the issue started with. */
    githubAccount: githubLoginSchema.optional(),
    githubProfile: githubProfileSchema.optional(),
    coordRoot: z.string().min(1),
    /**
     * Where this issue's receipts live, frozen for the issue session.
     *
     * Read from here rather than from config on resume: `coord install` may
     * rewrite config mid-issue, and a mailbox that moved under a running action
     * would leave the coordinator polling a tree no agent holds a grant to.
     *
     * Optional for the same reason `contextPaths` is defaulted — a `start.json`
     * written before this field existed must still parse under the strict
     * schema. Every issue started since carries it, and readers fall back to the
     * derived default only for those older documents.
     */
    completesRoot: z.string().min(1).optional(),
    configPath: z.string().min(1),
    agents: z.array(agentConfigSchema).min(1),
    /** Observed after fresh-start updates, before launch; absent on older runs. */
    agentVersions: z.record(agentIdSchema, z.string().trim().min(1).nullable()).optional(),
    /** Freeze the probe decision so rebuilding an order cannot change its digest. */
    guardReuse: verifiedGuardsSchema.optional(),
    checks: z.array(finalCheckCommandSchema),
    /** A later issue amendment may introduce the first product check. */
    dependencyInstall: dependencyInstallSchema.optional(),
    verify: verifyConfigSchema.optional(),
    pendingChecks: z.array(z.string()).optional(),
    postComplete: postCompleteCommands.optional(),
    project: z.string().min(1).optional(),
    productRoot: z.string().min(1).optional(),
    pollIntervalMs: z.number().int().min(100).max(60_000),
    documentation: documentationProfileSchema.optional(),
    /**
     * Frozen at start so a mid-issue `coord install` cannot switch hooks or
     * gates under a running issue. Absent (older start.json) means local mode.
     */
    verification: verificationPolicySchema.optional(),
    verificationDigest: digestSchema.optional(),
    workflowCriticalPrefixes: z.array(pathTokenSchema).optional(),
    workflowCriticalFiles: z.array(pathTokenSchema).optional(),
    /**
     * Advisory reading named in every action. Defaulted rather than required so
     * a start.json written before this field existed still parses under the
     * strict schema; see `StartStateInput` for the construction boundary.
     */
    contextPaths: z.array(z.string().min(1)).default([]),
    createdAt: timestampSchema
  })
  .strict()
  .refine(({ githubProfile, githubAccount }) => !githubProfile || githubProfile.login.toLowerCase() === githubAccount?.toLowerCase(),
    "GitHub author profile must match the frozen account")
  .refine(({ agents, originalRoster }) => uniqueSeats(agents.map((agent) => agent.id)) && uniqueSeats(originalRoster),
    "agent ids must be unique (cursor and grok name one participant)");

export const startStateHeaderSchema = z.object({
  formatVersion: z.union([z.literal(2), z.literal(3), z.literal(RUNTIME_FORMAT_VERSION)]),
  issue: issueSchema,
  originalRoster: z.array(agentIdSchema).min(1),
  createdAt: timestampSchema,
  configPath: z.string().min(1),
  completesRoot: z.string().min(1).optional()
});

const analyticsCursorsHeaderSchema = z.object({
  formatVersion: z.union([z.literal(2), z.literal(3), z.literal(RUNTIME_FORMAT_VERSION)]),
  activeRoster: z.array(agentIdSchema).min(1),
  completed: z.boolean()
});

export const agentCursorSchema = z
  .object({
    lastAcceptedActionId: z.string().uuid().nullable().default(null),
    stepId: stepIdSchema.nullable(),
    evidenceId: evidenceIdSchema.nullable(),
    actionId: z.string().uuid().nullable(),
    submissionMode: z.enum(["git", "response"]).nullable(),
    actionDigest: digestSchema.nullable(),
    status: z.enum([
      "idle",
      "ordered",
      "intent",
      "verifying",
      "waiting-peer",
      "paused",
      "complete",
      "failed",
      "dropped"
    ]),
    attempt: z.number().int().nonnegative(),
    submissionSha: gitShaSchema.nullable(),
    outstanding: z.array(z.string()),
    updatedAt: timestampSchema
  })
  .strict();

const derivedInputKindSchema = z.enum([
  "plan",
  "plan-ballot",
  "implementation",
  "comparison-ballot",
  "revision",
  "consensus-ballot"
]);

const derivedInputCitationSchema = z
  .object({
    kind: derivedInputKindSchema,
    agent: agentIdSchema,
    submissionSha: citationDigestSchema,
    path: z.string().min(1),
    productPin: gitShaSchema.optional(),
    evidenceCommitSha: gitShaSchema.optional(),
    actionId: actionIdSchema.optional()
  })
  .strict();

const derivedDecisionBaseSchema = z
  .object({
    inputSetHash: digestSchema,
    activeRoster: z.array(agentIdSchema).min(1),
    inputs: z.array(derivedInputCitationSchema).min(1),
    decidedAt: timestampSchema
  })
  .strict();

const planSelectionDecisionIdSchema = z
  .string()
  .regex(/^plan-selection:[a-f0-9]{64}$/, "expected a plan-selection decision identity");

const implementationSelectionDecisionIdSchema = z
  .string()
  .regex(/^implementation-selection:[a-f0-9]{64}$/, "expected an implementation-selection decision identity");

const consensusDecisionIdSchema = z
  .string()
  .regex(/^consensus:[a-f0-9]{64}:r[1-9][0-9]*$/, "expected a round-bound consensus decision identity");

const DRAW_ALGORITHM = "plurality-draw-v2";
const selectionBaseSchema = derivedDecisionBaseSchema.extend({
  algorithm: z.enum(["plurality-active-roster-v1", DRAW_ALGORITHM]),
  tiedAgents: z.array(agentIdSchema).optional()
});

const planSelectionSchema = selectionBaseSchema
  .extend({
    kind: z.literal("plan-selection"),
    decisionId: planSelectionDecisionIdSchema,
    supersedes: planSelectionDecisionIdSchema.nullable(),
    selectedAgents: z.array(agentIdSchema).min(1)
  })
  .strict()
  .refine((record) => record.decisionId === `plan-selection:${record.inputSetHash}`, {
    path: ["decisionId"],
    message: "decision identity must match the plan-selection input hash"
  });

const implementationSelectionSchema = selectionBaseSchema
  .extend({
    kind: z.literal("implementation-selection"),
    decisionId: implementationSelectionDecisionIdSchema,
    supersedes: implementationSelectionDecisionIdSchema.nullable(),
    winner: agentIdSchema,
    implementationPin: gitShaSchema,
    reviser: agentIdSchema
  })
  .strict()
  .refine((record) => record.decisionId === `implementation-selection:${record.inputSetHash}`, {
    path: ["decisionId"],
    message: "decision identity must match the implementation-selection input hash"
  });

// A historical decision is checked against its own electorate and citations, even after a drop.
const validSelection = (record: z.infer<typeof planSelectionSchema> | z.infer<typeof implementationSelectionSchema>) => {
  const { tiedAgents } = record;
  if (record.algorithm !== DRAW_ALGORITHM) return tiedAgents === undefined;
  if (tiedAgents === undefined) return false;
  const plan = record.kind === "plan-selection";
  const winner = plan ? record.selectedAgents[0]! : record.winner;
  const candidates = record.inputs.filter((input) => input.kind === (plan ? "plan" : "implementation"));
  const eligible = (agent: string) => record.activeRoster.includes(agent) && candidates.some((input) => input.agent === agent);
  if (!eligible(winner)) return false;
  if (plan) {
    if (record.selectedAgents.length !== 1) return false;
  } else if (record.reviser !== winner ||
    !candidates.some((input) => input.agent === winner && input.productPin === record.implementationPin)) return false;
  return tiedAgents.length === 0 || (tiedAgents.length >= 2 && tiedAgents.includes(winner) &&
    tiedAgents.every((agent, i) => eligible(agent) && (i === 0 || tiedAgents[i - 1]! < agent)));
};

export const planSelectionDerivedSchema = planSelectionSchema.refine(validSelection, "invalid plan winner or tied agents");
export const implementationSelectionDerivedSchema = implementationSelectionSchema.refine(
  validSelection, "invalid implementation winner, pin, reviser or tied agents"
);

export const consensusDerivedSchema = derivedDecisionBaseSchema
  .extend({
    kind: z.literal("consensus"),
    algorithm: z.enum(["unanimous-active-roster-v1", "revision-limit-active-roster-v1"]),
    objectors: z.array(agentIdSchema).min(1).optional(),
    decisionId: consensusDecisionIdSchema,
    supersedes: consensusDecisionIdSchema.nullable(),
    round: z.number().int().min(1),
    consensusPin: gitShaSchema
  })
  .strict()
  .refine((record) => record.decisionId === `consensus:${record.inputSetHash}:r${record.round}`, {
    path: ["decisionId"],
    message: "decision identity must match the consensus input hash and round"
  })
  .refine((record) => record.algorithm === "unanimous-active-roster-v1"
    ? record.objectors === undefined
    : record.round === DEFAULT_MAX_REVISION_ROUNDS && record.objectors !== undefined &&
      JSON.stringify(record.objectors) === JSON.stringify(record.activeRoster.filter((agent) => record.objectors!.includes(agent))),
  { message: "revision-limit decisions require round three and distinct objectors in active roster order; unanimous decisions have no objectors" });

export const derivedStateSchema = z
  .object({
    planSelection: planSelectionDerivedSchema.nullable(),
    implementationSelection: implementationSelectionDerivedSchema.nullable(),
    consensus: consensusDerivedSchema.nullable()
  })
  .strict();

const checkResultSchema = z
  .object({
    name: z.string().min(1),
    argv: z.array(z.string()).min(1),
    exitCode: z.number().int(),
    reused: z.boolean().optional(),
    joined: z.boolean().optional(),
    receiptId: z.string().min(1).optional(),
    logPath: z.string().min(1).optional(),
    attempts: z.number().int().min(1).optional()
  })
  .strict();

export const acceptedSubmissionSchema = z
  .object({
    stepId: stepIdSchema,
    agent: agentIdSchema,
    round: z.number().int().min(1).nullable(),
    submissionSha: gitShaSchema,
    productPin: gitShaSchema.optional(),
    checkProposal: checkProposalSchema.optional(),
    policyDigest: digestSchema.optional(),
    followUp: followUpEvidenceSchema.optional(),
    finalReview: finalReviewRecordSchema.optional(),
    finalFix: finalFixRecordSchema.optional(),
    disposition: z.enum(["approve", "revise", "escalate"]).optional(),
    approvedPaths: z.array(z.string().min(1)).optional(),
    choice: agentIdSchema.optional(),
    checkResults: z.array(checkResultSchema).optional(),
    path: z.string().min(1),
    acceptedAt: timestampSchema
  })
  .strict();

export const acceptedResponseSchema = z
  .object({
    stepId: ballotStepIdSchema,
    requiredChanges: requiredChangesSchema.optional(),
    agent: agentIdSchema,
    actionId: actionIdSchema,
    round: z.number().int().min(1).nullable(),
    responseSha256: digestSchema,
    choice: agentIdSchema.optional(),
    disposition: z.enum(["approve", "revise", "escalate"]).optional(),
    rationale: z.string().min(1),
    path: z.string().min(1),
    acceptedAt: timestampSchema
  })
  .strict();

export const ballotBatchSchema = z
  .object({
    batchId: z.string().uuid(),
    kind: z.enum(["plan-ballot-batch", "plan-verify-ballot-batch", "comparison-ballot-batch", "consensus-ballot-batch", "amendment-ballot-batch"]),
    round: z.number().int().min(1).nullable(),
    inputSetHash: digestSchema,
    activeRoster: z.array(agentIdSchema),
    responses: z.array(
      z
        .object({
          agent: agentIdSchema,
          actionId: actionIdSchema,
          responseSha256: digestSchema
        })
        .strict()
    ),
    paths: z.array(z.string().min(1)),
    branch: z.string().min(1),
    parentSha: gitShaSchema,
    commitSha: gitShaSchema,
    status: z.enum(["pending", "published", "failed", "invalidated"]),
    attempts: z.number().int().nonnegative(),
    error: z.string().nullable(),
    supersedes: z.string().uuid().nullable(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema
  })
  .strict();

/**
 * Per-action resource observation budget (#140). Owner acknowledgment of a
 * hold keeps it: only genuinely new work starts a new episode.
 */
const resourceObservationSchema = z.object({
  starts: z.number().int().min(0).max(6).default(0),
  failures: z.number().int().min(0).max(3).default(0),
  /** Reservation persisted before any helper spawn; non-null across a crash means unknown outcome. */
  inFlight: z.string().uuid().nullable().default(null),
  nextAt: timestampSchema.nullable().default(null),
  consumedDeadlines: z.array(timestampSchema).max(16).default([]),
  /** Automatic observation is over for this action; only the owner can proceed. */
  terminal: z.string().min(1).nullable().default(null),
  /** Last failure episode turned into hold evidence; an owner release must not re-hold on it. */
  episode: z.string().min(1).max(512).nullable().default(null)
}).strict();

export const emptyResourceObservation = (): z.infer<typeof resourceObservationSchema> => ({
  starts: 0, failures: 0, inFlight: null, nextAt: null, consumedDeadlines: [], terminal: null, episode: null
});

const actionSafetySchema = z.object({
  actionId: z.string().uuid(),
  sends: z.number().int().nonnegative().default(0),
  lastSendAt: timestampSchema.nullable().default(null),
  reserved: z.boolean().default(false),
  deferrals: z.array(z.string()).default([]),
  scrollbackWait: z.object({ observedAt: timestampSchema, lastReminderAt: timestampSchema }).strict().optional(),
  holdGeneration: z.number().int().nonnegative().default(0),
  observationChecks: z.number().int().nonnegative().default(0),
  nextObservationAt: timestampSchema.nullable().default(null),
  activityAt: timestampSchema,
  resource: resourceObservationSchema.default(emptyResourceObservation)
}).strict();

const holdSchema = z.object({
  id: z.string().uuid(),
  agent: agentIdSchema,
  actionId: z.string().uuid(),
  sessionId: z.string().nullable(),
  reason: z.enum(["nudge-loop", "delivery-uncertain", "harness-gone", "unobservable", "vendor-wait", "vendor-failure"]),
  evidenceId: z.string(),
  observedAt: timestampSchema,
  /** Provider epoch only; `confidence` is deadline confidence, never cause confidence. */
  resetsAt: timestampSchema.nullable(),
  confidence: z.enum(["unknown", "exact"]),
  retryOwner: z.enum(["owner", "vendor"]),
  evidence: resourceEvidenceSchema.nullable().default(null)
}).strict().refine((hold) => (hold.confidence === "exact") === (hold.resetsAt !== null), "exact confidence requires a provider reset epoch");

export const pendingAmendmentSchema = z.object({
  sequence: z.number().int().positive(),
  request: artifactCitationSchema,
  proposal: planAmendmentRequestSchema,
  plans: z.array(artifactCitationSchema).min(1),
  activeRoster: z.array(agentIdSchema).min(1),
  resume: z.object({ stepId: z.enum(["R4.implement", "R6.revise", "R6.final-fix"]), round: z.number().int().positive().nullable() }).strict(),
  requestedAt: timestampSchema
}).strict();

export const amendmentDecisionSchema = pendingAmendmentSchema.extend({
  outcome: z.enum(["approved", "rejected", "cancelled"]),
  evidenceSha: gitShaSchema.nullable(),
  ballots: z.array(artifactCitationSchema),
  rationale: z.string(),
  decidedAt: timestampSchema
}).strict();

export const guidanceEntrySchema = z.object({
  id: z.string().uuid(),
  text: z.string().refine(
    (text) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text), "Guidance must be one line without control characters."
  ).pipe(z.string().trim().min(1).max(2000)),
  enqueuedAt: timestampSchema
}).strict();

const boundGuidanceSchema = z.object({
  stepId: stepIdSchema,
  round: z.number().int().positive().nullable(),
  generation: z.number().int().nonnegative(),
  boundAt: timestampSchema,
  entries: z.array(guidanceEntrySchema)
}).strict();

const ownerGuidanceSchema = z.object({
  pending: z.array(guidanceEntrySchema).max(32),
  generation: z.number().int().nonnegative().default(0),
  bound: boundGuidanceSchema.nullable(),
  // An amendment interrupts work; its ballot must not erase that work's advice.
  suspended: boundGuidanceSchema.nullable().default(null)
}).strict();

const emptyOwnerGuidance = (): z.infer<typeof ownerGuidanceSchema> => ({
  pending: [], generation: 0, bound: null, suspended: null
});

/**
 * What the voters agreed, saved with the decision itself. A later drop clears
 * the live decision and its roster no longer matches the verifying ballots, so
 * the review, the fixes and cleanup all resolve their product and scope here.
 */
const finalAuthoritySchema = z.object({
  consensus: consensusDerivedSchema,
  author: agentIdSchema,
  revision: artifactCitationSchema,
  plans: z.array(artifactCitationSchema),
  verification: z.object({
    batchId: z.string().uuid(),
    commitSha: gitShaSchema,
    voters: z.array(z.object({ agent: agentIdSchema, responseSha256: digestSchema }).strict()).min(1)
  }).strict().nullable()
}).strict();

/** One review order, reserved before its reviewer's CLI is restarted. */
const finalReviewAssignmentSchema = z.object({
  actionId: actionIdSchema,
  agent: agentIdSchema,
  round: z.number().int().min(1).max(FINAL_REVIEW_ROUNDS),
  targetSha: gitShaSchema,
  reservedAt: timestampSchema,
  /** The session being replaced, and exactly where; saved before the restart. */
  restart: z.object({
    token: z.string().uuid(),
    sessionId: z.string().min(1).nullable(),
    windowId: z.string().min(1),
    paneId: z.string().min(1),
    panePid: z.number().int().positive(),
    startedAt: timestampSchema,
    /** One initial Antigravity prompt per launch, even across a hold release. */
    firstSend: z.object({ digest: digestSchema, at: timestampSchema }).strict().optional(),
    /** The reviewer can exit before it has a conversation ID to lose. */
    exited: z.literal(true).optional()
  }).strict().nullable(),
  /** The replacement session proven different and unused; only it may receive the order. */
  sessionId: z.string().min(1).nullable(),
  /** Set when that session's process exited with the review still owed. */
  lostSessionId: z.string().min(1).nullable(),
  waiting: z.string().min(1).nullable(),
  /** Set while coord cannot identify the reviewer's terminal or session; cleared as soon as it can. */
  unidentifiedSince: timestampSchema.optional()
}).strict();

const finalReviewStateSchema = z.object({
  authority: finalAuthoritySchema.nullable(),
  assignment: finalReviewAssignmentSchema.nullable(),
  skipped: z.object({
    by: z.enum(["owner", "coordinator"]),
    reason: z.string().min(1),
    at: timestampSchema
  }).strict().nullable(),
  comment: z.object({
    finalSha: gitShaSchema,
    id: z.number().int().positive().nullable(),
    warning: z.string().min(1).nullable()
  }).strict().optional()
}).strict();

/** The full configured checks of one product commit under one check policy. */
const reviewVerificationRecordSchema = z.object({
  productPin: gitShaSchema,
  policyDigest: digestSchema,
  status: z.enum(["pending", "passed", "failed", "baseline-failed"]),
  checkResults: z.array(checkResultSchema),
  failure: z.string().optional(),
  excerpt: z.string().optional(),
  baselineExcerpt: z.string().optional(),
  baselineLog: z.string().optional(),
  /** Saved with a manual pause; the first tick after the owner resumes checks this target again. */
  awaitingOwner: z.literal(true).optional(),
  updatedAt: timestampSchema
}).strict();

const reviewVerificationStateSchema = z.object({
  issueSessionId: issueSessionIdSchema,
  baselineSha: gitShaSchema,
  /** The one submission being decided. `actionId` is set while it is not accepted yet. */
  binding: z.object({
    stepId: z.enum(["R6.revise", "R6.ballot", "R6.final-review", "R6.final-fix"]),
    round: z.number().int().min(1),
    agent: agentIdSchema,
    actionId: actionIdSchema.nullable(),
    submissionSha: gitShaSchema,
    productPin: gitShaSchema,
    policyDigest: digestSchema
  }).strict(),
  records: z.array(reviewVerificationRecordSchema)
}).strict();

export const cursorsStateSchema = z
  .object({
    formatVersion: z.literal(RUNTIME_FORMAT_VERSION),
    stateRevision: z.number().int().nonnegative(),
    issueCursor: z
      .object({
        stepId: stepIdSchema,
        gateId: gateIdSchema,
        round: z.number().int().min(1).nullable()
      })
      .strict(),
    activeRoster: z.array(agentIdSchema).min(1),
    droppedAgents: z.array(agentIdSchema),
    // Absence keeps pre-draw issues on the roster rule for their entire lifetime.
    selectionPolicy: z.object({
      algorithm: z.literal(DRAW_ALGORITHM),
      issue: issueSchema,
      repositoryHash: digestSchema
    }).strict().optional(),
    derived: derivedStateSchema,
    ownerGuidance: ownerGuidanceSchema.default(emptyOwnerGuidance),
    amendmentSequence: z.number().int().nonnegative().default(0),
    pendingAmendment: pendingAmendmentSchema.nullable().default(null),
    amendments: z.array(amendmentDecisionSchema).default([]),
    checkAmendments: z.array(checkAmendmentSchema).optional(),
    /** Present once an enabled run concludes its consensus or records a skip. */
    finalReview: finalReviewStateSchema.optional(),
    reviewVerification: reviewVerificationStateSchema.optional(),
    postComplete: z.array(postCompleteRecordSchema).optional(),
    // Publication precedes hooks and cleanup. Older runs have no teardown record.
    teardown: z.object({
      exitCode: z.union([z.literal(0), z.literal(1), z.literal(2)]).nullable(),
      refused: z.array(z.object({ agent: agentIdSchema, reason: z.string() }).strict()).optional(),
      warning: z.string().optional(),
      error: z.string().optional()
    }).strict().optional(),
    finalFailure: z.object({
      agent: agentIdSchema, actionId: actionIdSchema, finalSha: gitShaSchema, policyDigest: digestSchema, log: z.string()
    }).strict().optional(),
    finalRetry: z.object({
      issueSessionId: z.string(), actionId: actionIdSchema, agent: agentIdSchema, submissionSha: gitShaSchema,
      consensusSha: gitShaSchema, finalSha: gitShaSchema, baselineSha: gitShaSchema, policyDigest: digestSchema,
      command: z.string(), candidateExcerpt: z.string(), baselineExcerpt: z.string().optional(),
      candidateLog: z.string(), baselineLog: z.string().optional(),
      repeated: z.object({ previousLog: z.string(), baselineResult: z.string() }).strict().optional()
    }).strict().optional(),
    // Durable cleanup intent: never delete an old request before its transition is saved.
    amendmentRetirements: z.array(z.object({ agent: agentIdSchema, actionId: z.string().uuid() }).strict()).default([]),
    ownerQuestion: z
      .object({
        id: z.string().uuid(),
        kind: z.enum(["ballot-escalation", "revision-limit", "plan-ballot-escalation", "plan-revision-limit"]),
        round: z.number().int().min(1),
        allowedAnswers: z.array(z.enum(["retry", "revise", "abandon"])).min(1),
        createdAt: timestampSchema
      })
      .strict()
      .nullable(),
    lastOwnerAnswer: z
      .object({
        questionId: z.string().uuid(),
        answer: z.enum(["retry", "revise", "abandon"]),
        answeredAt: timestampSchema
      })
      .strict()
      .nullable(),
    publication: z
      .object({
        status: z.enum(["not-required", "pending", "completed", "failed"]),
        finalSha: gitShaSchema.nullable(),
        branch: z.string().min(1).nullable(),
        url: z.string().url().nullable(),
        error: z.string().min(1).nullable(),
        attempts: z.number().int().nonnegative()
      })
      .strict(),
    evidence: z
      .object({
        branch: z.string().min(1).nullable(),
        tip: gitShaSchema.nullable()
      })
      .strict(),
    paused: z.boolean(),
    manualPaused: z.boolean().default(false),
    holds: z.array(holdSchema).default([]),
    actionSafety: z.record(agentIdSchema, actionSafetySchema).default({}),
    /** Codex bindings whose one-time initial check was already triggered (#140). */
    resourceBindingChecks: z.record(agentIdSchema, timestampSchema).default({}),
    abandoned: z.boolean(),
    completed: z.boolean(),
    agents: z.record(agentIdSchema, agentCursorSchema),
    accepted: z.array(acceptedSubmissionSchema),
    acceptedResponses: z.array(acceptedResponseSchema),
    ballotBatches: z.array(ballotBatchSchema),
    updatedAt: timestampSchema
  })
  .strict();

const journalEventTypeSchema = z.enum([
  "started",
  "check-amendment-recorded",
  "action-prepared",
  "nudged",
  "agent-lifecycle",
  "agent-usage",
  "agent-observability-degraded",
  "agent-observability-recovered",
  "nudge-deferred",
  "hold-created",
  "hold-released",
  "hold-updated",
  "resource-observation",
  "intent-seen",
  "verify-result",
  "gate-advanced",
  "owner-question",
  "owner-answer",
  "owner-question-retired",
  "owner-guidance-queued",
  "owner-guidance-bound",
  "agent-dropped",
  "paused",
  "resumed",
  "action-restarted",
  "abandoned",
  "final-check",
  "baseline-check",
  "verification-run",
  "candidate-check",
  "verification-reused",
  "verification-joined",
  "post-complete-hook",
  "publication-pending",
  "publication-failed",
  "pr-created",
  "pr-merged",
  "decision-derived",
  "response-accepted",
  "ballot-batch-pending",
  "ballot-batch-published",
  "ballot-batch-failed",
  "ballot-batch-invalidated",
  "clone-readiness-refused",
  "amendment-requested",
  "amendment-decided",
  "final-review-assigned",
  "final-review-restarted",
  "final-review-accepted",
  "final-fix-accepted",
  "final-review-skipped",
  "final-review-comment"
]);

export const journalEventSchema = z
  .object({
    // Durable journal *files* still reject formats 2/3 via assertRuntimeFormat in
    // readJournal (wipe/restart). The schema allows 3 only so in-memory fixtures
    // outside the approved path map can parse without silently rewriting bytes.
    formatVersion: z.union([z.literal(RUNTIME_FORMAT_VERSION), z.literal(3)]),
    sequence: z.number().int().nonnegative(),
    at: timestampSchema,
    type: journalEventTypeSchema,
    agent: agentIdSchema.optional(),
    actionId: z.string().uuid().optional(),
    submissionSha: gitShaSchema.optional(),
    details: z.record(z.string(), z.unknown()).default({})
  })
  .strict();

export type CoordinatorConfig = z.infer<typeof coordinatorConfigSchema>;
export type AgentConfig = z.infer<typeof agentConfigSchema>;
export type CheckCommand = z.infer<typeof finalCheckCommandSchema>;
export type VerifyConfig = z.infer<typeof verifyConfigSchema>;
export type VerifyPhase = z.infer<typeof verifyPhaseSchema>;
export type VerificationPolicy = z.infer<typeof verificationPolicySchema>;
export type InstallStamp = z.infer<typeof installStampSchema>;
export type WorkspaceDeclaration = z.infer<typeof workspaceDeclarationSchema>;
export type StartState = z.infer<typeof startStateSchema>;
export type StartStateHeader = z.infer<typeof startStateHeaderSchema>;
export type AgentCursor = z.infer<typeof agentCursorSchema>;
export type AcceptedSubmission = z.infer<typeof acceptedSubmissionSchema>;
export type AcceptedResponse = z.infer<typeof acceptedResponseSchema>;
export type BallotBatch = z.infer<typeof ballotBatchSchema>;
export type DerivedInputKind = z.infer<typeof derivedInputKindSchema>;
export type DerivedInputCitation = z.infer<typeof derivedInputCitationSchema>;
export type PlanSelectionDerived = z.infer<typeof planSelectionDerivedSchema>;
export type ImplementationSelectionDerived = z.infer<typeof implementationSelectionDerivedSchema>;
export type ConsensusDerived = z.infer<typeof consensusDerivedSchema>;
export type DerivedState = z.infer<typeof derivedStateSchema>;
export type FinalAuthority = z.infer<typeof finalAuthoritySchema>;
export type FinalReviewAssignment = z.infer<typeof finalReviewAssignmentSchema>;
export type FinalReviewState = z.infer<typeof finalReviewStateSchema>;
// Preserve source compatibility for clients constructing pre-amendment state;
// durable reads still validate and fill the new defaults with the schema.
type AmendmentStateKeys = "amendmentSequence" | "pendingAmendment" | "amendments" | "amendmentRetirements" | "ownerGuidance";
export type CursorsState = Omit<z.infer<typeof cursorsStateSchema>, AmendmentStateKeys> &
  Partial<Pick<z.infer<typeof cursorsStateSchema>, AmendmentStateKeys>>;
export type JournalEvent = z.infer<typeof journalEventSchema>;

/** Owner operations can change phase without a gate-advanced event. */
export const ownerPhaseTransition = (event: JournalEvent) => {
  if (event.type !== "owner-answer" && event.type !== "agent-dropped" && event.type !== "amendment-decided") return null;
  const from = cursorsStateSchema.shape.issueCursor.safeParse(event.details.phaseFrom);
  const to = cursorsStateSchema.shape.issueCursor.safeParse(event.details.phaseTo);
  return from.success && to.success ? { from: from.data, to: to.data } : null;
};

export const enqueueOwnerGuidance = (
  cursors: CursorsState, entry: z.infer<typeof guidanceEntrySchema>
): CursorsState => {
  if (cursors.completed || cursors.abandoned) throw new Error("Cannot steer a completed or abandoned issue.");
  const guidance = cursors.ownerGuidance ?? emptyOwnerGuidance();
  const parsed = guidanceEntrySchema.parse(entry);
  if (guidance.pending.some((value) => value.id === parsed.id)) return cursors;
  if (guidance.pending.length >= 32) throw new Error("Owner guidance queue is full (32 entries).");
  return { ...cursors, ownerGuidance: { ...guidance, pending: [...guidance.pending, parsed] }, updatedAt: parsed.enqueuedAt };
};

/** Retire a cohort identity without consuming advice before an actual order exists. */
export const resetOwnerGuidance = (cursors: CursorsState): CursorsState => {
  const guidance = cursors.ownerGuidance ?? emptyOwnerGuidance();
  return { ...cursors, ownerGuidance: { ...guidance, generation: guidance.generation + 1 } };
};

export const bindOwnerGuidance = (
  cursors: CursorsState, stepId: WorkflowStepId, round: number | null, now: string
): CursorsState => {
  const guidance = cursors.ownerGuidance ?? emptyOwnerGuidance();
  const matches = (bound: z.infer<typeof boundGuidanceSchema> | null): boolean =>
    bound !== null && bound.stepId === stepId && bound.round === round;
  if (matches(guidance.bound) && guidance.bound!.generation === guidance.generation) return cursors;
  // Upgrading an issue with an existing in-flight cohort must not inject queued
  // text into just the remaining recipients. Its first snapshot is empty.
  const inFlight = guidance.bound === null && guidance.generation === 0 && (
    Object.values(cursors.agents).some((cursor) => cursor.stepId === stepId && cursor.actionId !== null) ||
    cursors.accepted.some((value) => value.stepId === stepId && value.round === round) ||
    cursors.acceptedResponses.some((value) => value.stepId === stepId && value.round === round)
  );
  const restored = matches(guidance.suspended) ? guidance.suspended!.entries : [];
  return { ...cursors, ownerGuidance: {
    ...guidance,
    pending: inFlight ? guidance.pending : [],
    bound: { stepId, round, generation: guidance.generation, boundAt: now,
      entries: inFlight ? [] : [...restored, ...guidance.pending] },
    suspended: stepId === "R4.amend-ballot" ? guidance.suspended : null
  }, updatedAt: now };
};

export const ownerGuidanceFor = (cursors: CursorsState, stepId: WorkflowStepId, round: number | null): string[] => {
  const guidance = cursors.ownerGuidance;
  const bound = guidance?.bound;
  return bound != null && bound.stepId === stepId && bound.round === round && bound.generation === guidance?.generation
    ? bound.entries.map((entry) => entry.text) : [];
};

export const suspendOwnerGuidance = (cursors: CursorsState): CursorsState => {
  const next = resetOwnerGuidance(cursors);
  return { ...next, ownerGuidance: { ...next.ownerGuidance!, suspended: cursors.ownerGuidance?.bound ?? null } };
};

/**
 * A Zod `.default()` is only optional on the *input* side; `z.infer` reports the
 * parsed output, where the field is present. Omitting `contextPaths` here and
 * re-adding it as optional keeps every existing typed initializer compiling —
 * a defaulted field must not become a required constructor argument.
 */
export type StartStateInput = Omit<
  StartState,
  "formatVersion" | "createdAt" | "contextPaths" | "completesRoot" | "workflowCriticalPrefixes" | "workflowCriticalFiles"
> & {
  createdAt?: string;
  contextPaths?: readonly string[];
  workflowCriticalPrefixes?: readonly string[];
  workflowCriticalFiles?: readonly string[];
  /**
   * Omitted by callers: it is taken from the `IssueRuntimePaths` the state is
   * written with, so `start.json` cannot record a mailbox other than the one
   * the coordinator is actually using for this issue.
   */
  completesRoot?: string;
};

const assertRuntimeFormat = (path: string, value: unknown): void => {
  if (typeof value !== "object" || value === null || !("formatVersion" in value)) return;
  const formatVersion = (value as { formatVersion: unknown }).formatVersion;
  if (typeof formatVersion === "number" && LEGACY_RUNTIME_FORMAT_VERSIONS.has(formatVersion)) {
    throw new Error(`Invalid ${path}: ${RUNTIME_FORMAT_WIPE_MESSAGE}`);
  }
};

const readJsonSource = (path: string) => {
  try {
    const source = readFileSync(path, "utf8");
    return { source, value: JSON.parse(source) as unknown };
  } catch (error) {
    throw new Error(`Cannot parse ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
};

const readJsonFile = (path: string): unknown => readJsonSource(path).value;

const parseUncheckedFile = <T>(path: string, schema: z.ZodType<T>): T => {
  const result = schema.safeParse(readJsonFile(path));
  if (!result.success) {
    throw new Error(`Invalid ${path}: ${z.prettifyError(result.error)}`);
  }
  return result.data;
};

const parseFile = <T>(path: string, schema: z.ZodType<T>, value = readJsonFile(path)): T => {
  assertRuntimeFormat(path, value);
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid ${path}: ${z.prettifyError(result.error)}`);
  }
  return result.data;
};

export const atomicWriteJson = (root: string, path: string, value: unknown): void => {
  const safePath = containedPath(root, relative(root, path));
  mkdirSync(dirname(safePath), { recursive: true, mode: 0o700 });
  assertNoSymlink(root, dirname(safePath));
  const temporary = containedPath(dirname(safePath), `.${randomUUID()}.tmp`);
  const handle = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temporary, safePath);
  const directory = openSync(dirname(safePath), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
};

export const readConfig = (path: string): CoordinatorConfig => parseFile(path, coordinatorConfigSchema);
/** Keep the exact input validated before a workspace claim for comparison under the claim. */
export const readConfigSnapshot = (path: string) => {
  const { source, value } = readJsonSource(path);
  return { source, config: parseFile(path, coordinatorConfigSchema, value) };
};
export const readStartState = (paths: IssueRuntimePaths): StartState => parseFile(paths.start, startStateSchema);
export const readStartStateHeader = (paths: IssueRuntimePaths): StartStateHeader =>
  parseUncheckedFile(paths.start, startStateHeaderSchema);
export const readCursorsState = (paths: IssueRuntimePaths): CursorsState => parseFile(paths.cursors, cursorsStateSchema);

export const initialCursors = (start: StartState, now = new Date().toISOString()): CursorsState => {
  const repository = githubRepositoryFromOrigin(start.origin);
  const agents: Record<string, AgentCursor> = {};
  for (const agent of start.originalRoster) {
    agents[agent] = {
      lastAcceptedActionId: null,
      stepId: null,
      evidenceId: null,
      actionId: null,
      actionDigest: null,
      submissionMode: null,
      status: "idle",
      attempt: 0,
      submissionSha: null,
      outstanding: [],
      updatedAt: now
    };
  }
  return cursorsStateSchema.parse({
    formatVersion: RUNTIME_FORMAT_VERSION,
    stateRevision: 0,
    issueCursor: { stepId: "R2.plan", gateId: "gate-2-plans", round: null },
    activeRoster: start.originalRoster,
    droppedAgents: [],
    selectionPolicy: {
      algorithm: DRAW_ALGORITHM,
      issue: start.issue,
      repositoryHash: sha256(repository === null ? `origin:${start.origin}` : `github:${repository.toLowerCase()}`)
    },
    derived: { planSelection: null, implementationSelection: null, consensus: null },
    ownerQuestion: null,
    lastOwnerAnswer: null,
    publication: {
      status: "not-required",
      finalSha: null,
      branch: null,
      url: null,
      error: null,
      attempts: 0
    },
    evidence: { branch: null, tip: null },
    paused: false,
    abandoned: false,
    completed: false,
    agents,
    accepted: [],
    acceptedResponses: [],
    ballotBatches: [],
    updatedAt: now
  });
};

export const hookSeatSnapshotSchema = z
  .object({
    formatVersion: z.literal(1),
    issue: issueSchema,
    issueSessionId: issueSessionIdSchema,
    agent: agentIdSchema,
    clone: z.string().min(1),
    active: z.boolean(),
    stepId: stepIdSchema.nullable(),
    actionId: actionIdSchema.nullable(),
    actionDigest: digestSchema.nullable(),
    submissionMode: z.enum(["git", "response"]).nullable()
  })
  .strict();

export type HookSeatSnapshot = z.infer<typeof hookSeatSnapshotSchema>;

export const hookSeatSnapshotPath = (paths: IssueRuntimePaths, agent: string): string =>
  containedPath(agentRuntimePaths(paths, agent).root, "hook-seat.json");

const writeCopilotHookSeatSnapshot = (paths: IssueRuntimePaths, start: StartState, cursors: CursorsState): void => {
  const seat = start.agents.find((entry) => entry.id === "copilot");
  if (seat === undefined) return;
  const agentRoot = agentRuntimePaths(paths, "copilot").root;
  if (!existsSync(agentRoot)) return;
  const cursor = cursors.agents.copilot;
  const snapshot = hookSeatSnapshotSchema.parse({
    formatVersion: 1,
    issue: start.issue,
    issueSessionId: start.issueSessionId,
    agent: "copilot",
    clone: resolve(dirname(start.configPath), seat.root),
    active: !cursors.completed && !cursors.abandoned && cursors.activeRoster.includes("copilot"),
    stepId: cursor?.stepId ?? null,
    actionId: cursor?.actionId ?? null,
    actionDigest: cursor?.actionDigest ?? null,
    submissionMode: cursor?.submissionMode ?? null
  });
  atomicWriteJson(paths.coordRoot, hookSeatSnapshotPath(paths, "copilot"), snapshot);
};

export const readHookSeatSnapshot = (paths: IssueRuntimePaths, agent: string): HookSeatSnapshot => {
  const path = hookSeatSnapshotPath(paths, agent);
  assertNoSymlink(paths.coordRoot, path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Cannot parse ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const result = hookSeatSnapshotSchema.safeParse(parsed);
  if (!result.success) throw new Error(`Invalid ${path}: ${z.prettifyError(result.error)}`);
  return result.data;
};

export const initializeOperationalState = (
  paths: IssueRuntimePaths,
  input: StartStateInput,
  now = new Date().toISOString()
): { start: StartState; cursors: CursorsState } => {
  if (existsSync(paths.start) || existsSync(paths.cursors) || existsSync(paths.journal)) {
    throw new Error(`Runtime state already exists for issue ${input.issue}. Use resume or abandon it explicitly.`);
  }
  const start = startStateSchema.parse({
    ...input,
    formatVersion: RUNTIME_FORMAT_VERSION,
    completesRoot: input.completesRoot ?? paths.completesRoot,
    createdAt: input.createdAt ?? now
  });
  const cursors = initialCursors(start, now);
  atomicWriteJson(paths.coordRoot, paths.start, start);
  atomicWriteJson(paths.coordRoot, paths.cursors, cursors);
  writeCopilotHookSeatSnapshot(paths, start, cursors);
  appendJournal(paths, { type: "started", details: {
    issue: start.issue, profile: start.profile, stepId: cursors.issueCursor.stepId
  } }, now);
  return { start, cursors };
};

export type JournalEventInput = Omit<JournalEvent, "formatVersion" | "sequence" | "at">;

export const readJournal = (paths: IssueRuntimePaths): JournalEvent[] => {
  if (!existsSync(paths.journal)) return [];
  const lines = readFileSync(paths.journal, "utf8").split("\n").filter((line) => line !== "");
  return lines.map((line, index) => {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      throw new Error(`Invalid journal line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
    assertRuntimeFormat(`journal line ${index + 1}`, value);
    return journalEventSchema.parse(value);
  });
};

export type AnalyticsRuntimeState = {
  start: Pick<StartState, "issue" | "originalRoster" | "createdAt">;
  activeRoster: string[];
  profile?: WorkflowProfile;
  completed: boolean;
  abandoned: boolean;
  derived: Pick<DerivedState, "planSelection" | "implementationSelection">;
  ballotBatches: Pick<BallotBatch, "kind" | "round" | "status" | "commitSha" | "activeRoster" | "responses" | "paths">[];
  acceptedResponses: Pick<AcceptedResponse, "stepId" | "round" | "agent" | "path" | "actionId" | "responseSha256" | "choice">[];
  gitBallots: Pick<AcceptedSubmission, "stepId" | "round" | "agent" | "path" | "submissionSha" | "choice">[];
  journal: JournalEvent[];
  source: {
    formatVersion: number;
    legacy: boolean;
    skippedJournalRecords: number;
  };
};

export const readJournalForAnalytics = (
  paths: IssueRuntimePaths
): { events: JournalEvent[]; formatVersion: number; skipped: number } => {
  if (!existsSync(paths.journal)) {
    throw new Error(`No journal exists for issue ${paths.issue}.`);
  }
  const lines = readFileSync(paths.journal, "utf8").split("\n").filter((line) => line !== "");
  const events: JournalEvent[] = [];
  let formatVersion: number | null = null;
  let skipped = 0;
  for (const [index, line] of lines.entries()) {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      throw new Error(`Invalid journal line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (typeof value !== "object" || value === null) {
      throw new Error(`Invalid journal line ${index + 1}: expected an object.`);
    }
    const raw = value as Record<string, unknown>;
    const rowFormat = raw.formatVersion;
    if (rowFormat !== RUNTIME_FORMAT_VERSION && !isLegacyRuntimeFormat(rowFormat)) {
      throw new Error(`Invalid journal line ${index + 1}: unsupported runtime format ${String(rowFormat)}.`);
    }
    if (formatVersion === null) formatVersion = rowFormat;
    else if (formatVersion !== rowFormat) {
      throw new Error(`Invalid journal line ${index + 1}: mixed runtime format versions.`);
    }
    if (!journalEventTypeSchema.safeParse(raw.type).success) {
      skipped += 1;
      continue;
    }
    const parsed = journalEventSchema.safeParse({ ...raw, formatVersion: RUNTIME_FORMAT_VERSION });
    if (!parsed.success) {
      throw new Error(`Invalid journal line ${index + 1}: ${z.prettifyError(parsed.error)}`);
    }
    events.push(parsed.data);
  }
  if (formatVersion === null) throw new Error(`No journal exists for issue ${paths.issue}.`);
  return { events, formatVersion, skipped };
};

export class UnfinishedLegacyRun extends Error {
  constructor(issue: number, readonly abandoned: boolean) {
    super(`Legacy runtime for issue ${issue} is not completed; analytics will not make it resumable.`);
  }
}

// Optional historical evidence must never prevent reading the timing records.
const legacyBallot = acceptedSubmissionSchema.pick({
  stepId: true, round: true, agent: true, submissionSha: true, path: true
}).extend({ choice: agentIdSchema.optional().catch(undefined) }).strip();

const legacyAnalyticsCursors = analyticsCursorsHeaderSchema.extend({
  abandoned: z.boolean().catch(false),
  derived: z.object({
    planSelection: planSelectionDerivedSchema.nullable().catch(null),
    implementationSelection: implementationSelectionDerivedSchema.nullable().catch(null)
  }).catch({ planSelection: null, implementationSelection: null }),
  accepted: z.array(z.unknown()).catch([])
});

const selectionStep = ({ stepId }: { stepId: WorkflowStepId }) =>
  stepId === "R3.plan-ballot" || stepId === "R5.compare-ballot";

/** Read legacy state for analytics without weakening any operational parser. */
export const readAnalyticsRuntime = (paths: IssueRuntimePaths): AnalyticsRuntimeState => {
  const rawStart = readJsonFile(paths.start);
  const header = startStateHeaderSchema.parse(rawStart);
  if (!isLegacyRuntimeFormat(header.formatVersion)) {
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    return {
      start,
      activeRoster: cursors.activeRoster,
      profile: start.profile,
      completed: cursors.completed,
      abandoned: cursors.abandoned,
      derived: { planSelection: cursors.derived.planSelection, implementationSelection: cursors.derived.implementationSelection },
      ballotBatches: cursors.ballotBatches
        .filter(({ kind }) => kind === "plan-ballot-batch" || kind === "comparison-ballot-batch")
        .map(({ kind, round, status, commitSha, activeRoster, responses, paths }) =>
          ({ kind, round, status, commitSha, activeRoster, responses, paths })),
      acceptedResponses: cursors.acceptedResponses.filter(selectionStep).map(
        ({ stepId, round, agent, path, actionId, responseSha256, choice }) =>
          ({ stepId, round, agent, path, actionId, responseSha256, choice })
      ),
      gitBallots: [],
      journal: readJournal(paths),
      source: { formatVersion: RUNTIME_FORMAT_VERSION, legacy: false, skippedJournalRecords: 0 }
    };
  }

  const cursors = parseUncheckedFile(paths.cursors, legacyAnalyticsCursors);
  if (cursors.formatVersion !== header.formatVersion) {
    throw new Error("Legacy start.json and cursors.json use different runtime formats.");
  }
  if (!cursors.completed) {
    throw new UnfinishedLegacyRun(header.issue, cursors.abandoned);
  }
  const journal = readJournalForAnalytics(paths);
  if (journal.formatVersion !== header.formatVersion) {
    throw new Error("Legacy start.json and journal.jsonl use different runtime formats.");
  }
  const profile = z.object({ profile: workflowProfileSchema }).safeParse(rawStart).data?.profile ??
    workflowProfileSchema.safeParse(journal.events.find((event) => event.type === "started")?.details.profile).data;
  return {
    start: header,
    activeRoster: cursors.activeRoster,
    profile,
    completed: cursors.completed,
    abandoned: cursors.abandoned,
    derived: header.formatVersion === 3 ? cursors.derived : { planSelection: null, implementationSelection: null },
    ballotBatches: [],
    acceptedResponses: [],
    gitBallots: header.formatVersion === 3 ? cursors.accepted.flatMap((entry) => {
      const ballot = legacyBallot.safeParse(entry);
      return ballot.success && selectionStep(ballot.data) ? [ballot.data] : [];
    }) : [],
    journal: journal.events,
    source: {
      formatVersion: header.formatVersion,
      legacy: true,
      skippedJournalRecords: journal.skipped
    }
  };
};

/** Read only the final journal record; append cost must not grow with issue age. */
const nextJournalSequence = (path: string): number => {
  if (!existsSync(path)) return 0;
  const handle = openSync(path, "r");
  try {
    let position = fstatSync(handle).size;
    if (position === 0) return 0;
    let suffix = Buffer.alloc(0);
    while (position > 0) {
      const start = Math.max(0, position - 4096);
      const chunk = Buffer.alloc(position - start);
      readSync(handle, chunk, 0, chunk.length, start);
      suffix = Buffer.concat([chunk, suffix]);
      position = start;
      const text = suffix.toString("utf8").replace(/\n+$/, "");
      const boundary = text.lastIndexOf("\n");
      if (boundary < 0 && position > 0) continue;
      const line = text.slice(boundary + 1);
      if (line === "") return 0;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line) as unknown;
      } catch (error) {
        throw new Error(`Invalid final journal line: ${error instanceof Error ? error.message : String(error)}`);
      }
      return journalEventSchema.parse(parsed).sequence + 1;
    }
    return 0;
  } finally {
    closeSync(handle);
  }
};

export const appendJournal = (
  paths: IssueRuntimePaths,
  input: JournalEventInput,
  now = new Date().toISOString()
): JournalEvent => {
  mkdirSync(dirname(paths.journal), { recursive: true, mode: 0o700 });
  const lockPath = `${paths.journal}.lock`;
  const lock = acquireExclusiveLock(lockPath);
  try {
    // A derived decision is content-addressed.  The journal is written before
    // cursor replacement, so a process can die after the durable append but
    // before the state file is renamed.  Reusing the event by identity makes
    // that retry exact-once and also preserves its original decidedAt value.
    const identity = input.type === "decision-derived" ? "decisionId" : "eventId";
    if (typeof input.details[identity] === "string") {
      const existing = readJournal(paths).find(
        (event) =>
          event.type === input.type &&
          event.details[identity] === input.details[identity]
      );
      if (existing !== undefined) return existing;
    }
    const event = journalEventSchema.parse({
      ...input,
      formatVersion: RUNTIME_FORMAT_VERSION,
      sequence: nextJournalSequence(paths.journal),
      at: now
    });
    assertNoSymlink(paths.coordRoot, dirname(paths.journal));
    const handle = openSync(paths.journal, "a", 0o600);
    try {
      writeFileSync(handle, `${JSON.stringify(event)}\n`, "utf8");
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    return event;
  } finally {
    closeSync(lock);
    if (existsSync(lockPath)) unlinkSync(lockPath);
  }
};

export const writeCursorsState = (paths: IssueRuntimePaths, cursors: CursorsState): void => {
  const validated = cursorsStateSchema.parse(cursors);
  atomicWriteJson(paths.coordRoot, paths.cursors, validated);
  if (validated.agents.copilot !== undefined && existsSync(paths.start)) {
    writeCopilotHookSeatSnapshot(paths, readStartState(paths), validated);
  }
};

export class StateConflictError extends Error {
  override readonly name = "StateConflictError";
}

const cursorLockPath = (paths: IssueRuntimePaths): string => `${paths.cursors}.lock`;

const processIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
};

export const acquireExclusiveLock = (lockPath: string): number => {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    try {
      const handle = openSync(lockPath, "wx", 0o600);
      writeFileSync(handle, `${process.pid}\n`, "utf8");
      fsyncSync(handle);
      return handle;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      try {
        const owner = Number(readFileSync(lockPath, "utf8").trim());
        if (Number.isInteger(owner) && owner > 0 && !processIsAlive(owner)) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // The owner may be between exclusive creation and writing its pid.
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  throw new Error(`Timed out waiting for coordinator state lock ${lockPath}.`);
};

const activeFinalAction = (cursors: CursorsState, record: { agent: string; actionId: string }) => {
  const cursor = cursors.agents[record.agent];
  return !cursors.completed && !cursors.abandoned && cursors.issueCursor.stepId === "R7.finalize" &&
    cursors.activeRoster.includes(record.agent) && cursor?.stepId === "R7.finalize" && cursor.actionId === record.actionId;
};

// A correction clears the submission marker but keeps the same action.
const currentFinalFailure = (cursors: CursorsState) => {
  const failure = cursors.finalFailure;
  return failure && activeFinalAction(cursors, failure) ? failure : undefined;
};

export const currentFinalRetry = (cursors: CursorsState) => {
  const retry = cursors.finalRetry;
  return retry && activeFinalAction(cursors, retry) && cursors.agents[retry.agent]?.submissionSha === retry.submissionSha
    ? retry : undefined;
};

export type ReviewVerificationState = z.infer<typeof reviewVerificationStateSchema>;
export type ReviewVerificationRecord = z.infer<typeof reviewVerificationRecordSchema>;

/** The live check of the submission being decided; undefined once anything it is bound to has changed. */
export const currentReviewVerification = (
  start: Pick<StartState, "issueSessionId" | "baselineSha" | "reviewVerification">, cursors: CursorsState
): { binding: ReviewVerificationState["binding"]; record: ReviewVerificationRecord } | undefined => {
  const state = cursors.reviewVerification;
  if (!start.reviewVerification || state === undefined || cursors.completed || cursors.abandoned ||
      state.issueSessionId !== start.issueSessionId || state.baselineSha !== start.baselineSha) return undefined;
  const { binding } = state;
  if (cursors.issueCursor.stepId !== binding.stepId || cursors.issueCursor.round !== binding.round) return undefined;
  const cursor = cursors.agents[binding.agent];
  const live = binding.actionId !== null
    ? cursor?.actionId === binding.actionId && cursor.submissionSha === binding.submissionSha
    : cursors.accepted.some((entry) => entry.agent === binding.agent && entry.submissionSha === binding.submissionSha &&
      entry.productPin === binding.productPin);
  const record = state.records.find((entry) => entry.productPin === binding.productPin && entry.policyDigest === binding.policyDigest);
  return live && record !== undefined ? { binding, record } : undefined;
};

/** Whether full checks allow this product to go on. Anything but a live matching result is pending. */
export const reviewVerificationStatus = (
  start: StartState, cursors: CursorsState, productPin: string | undefined
): ReviewVerificationRecord["status"] => {
  if (!start.reviewVerification) return "passed";
  const current = currentReviewVerification(start, cursors);
  return current !== undefined && current.binding.productPin === productPin ? current.record.status : "pending";
};

/** The revision under ballot, or null when its consensus is already recorded and only its roster is being confirmed. */
export const undecidedRevision = (cursors: CursorsState, round: number): AcceptedSubmission | null => {
  const revision = cursors.accepted.find((entry) => entry.stepId === "R6.revise" && entry.round === round &&
    entry.agent === cursors.derived.implementationSelection?.reviser && cursors.activeRoster.includes(entry.agent));
  const { consensus } = cursors.derived;
  return revision === undefined || (consensus?.round === round && consensus.consensusPin === revision.productPin) ? null : revision;
};

/**
 * Apply one short local state transition under an exclusive lock. Slow Git,
 * tmux, check, and publication effects must happen outside this callback and
 * use expectedRevision when committing their result.
 */
export const mutateCursorsState = (
  paths: IssueRuntimePaths,
  mutation: (current: CursorsState) => CursorsState,
  expectedRevision?: number
): { applied: boolean; state: CursorsState } => {
  const handle = acquireExclusiveLock(cursorLockPath(paths));
  try {
    const current = readCursorsState(paths);
    if (expectedRevision !== undefined && current.stateRevision !== expectedRevision) {
      return { applied: false, state: current };
    }
    const candidate = mutation(current);
    const state = cursorsStateSchema.parse({
      ...candidate, finalRetry: currentFinalRetry(candidate), finalFailure: currentFinalFailure(candidate),
      stateRevision: current.stateRevision + 1
    });
    writeCursorsState(paths, state);
    return { applied: true, state };
  } finally {
    closeSync(handle);
    if (existsSync(cursorLockPath(paths))) unlinkSync(cursorLockPath(paths));
  }
};

export const requireStateMutation = (
  paths: IssueRuntimePaths,
  expectedRevision: number,
  mutation: (current: CursorsState) => CursorsState
): CursorsState => {
  // This compare-and-swap is the authority boundary for effects: without it,
  // a delayed Git/tmux/check result could overwrite a concurrent owner control.
  const result = mutateCursorsState(paths, mutation, expectedRevision);
  if (!result.applied) throw new StateConflictError("Coordinator state changed during an effect; re-observation is required.");
  return result.state;
};

export const replaceCursor = (
  cursors: CursorsState,
  agent: string,
  patch: Partial<AgentCursor>,
  now = new Date().toISOString()
): CursorsState => {
  const current = cursors.agents[agent];
  if (current === undefined) throw new Error(`Unknown agent ${agent}.`);
  return cursorsStateSchema.parse({
    ...cursors,
    agents: { ...cursors.agents, [agent]: { ...current, ...patch, updatedAt: now } },
    updatedAt: now
  });
};

export const setPaused = (cursors: CursorsState, paused: boolean, now = new Date().toISOString()): CursorsState =>
  cursorsStateSchema.parse({ ...cursors, manualPaused: paused, paused: paused || cursors.holds.length > 0, updatedAt: now });

/** Scoped owner recovery never releases another hold or a manual pause. */
export const releaseHold = (cursors: CursorsState, id: string, resetBudget: boolean, now: string): CursorsState => {
  const hold = cursors.holds.find((entry) => entry.id === id);
  if (hold === undefined) throw new Error(`Unknown hold ${id}.`);
  if (cursors.abandoned || cursors.completed || cursors.agents[hold.agent]?.actionId !== hold.actionId) {
    throw new Error("Cannot release a hold for retired work.");
  }
  if (hold.reason === "nudge-loop" && !resetBudget) throw new Error("Nudge-loop release requires --reset-nudge-budget.");
  if (resetBudget && hold.reason !== "nudge-loop") throw new Error("Only a nudge-loop hold permits --reset-nudge-budget.");
  const safety = cursors.actionSafety[hold.agent];
  if (safety === undefined || safety.actionId !== hold.actionId) throw new Error("Hold action safety is missing.");
  const holds = cursors.holds.filter((entry) => entry.id !== id);
  return cursorsStateSchema.parse({
    ...cursors, holds, paused: cursors.manualPaused || holds.length > 0, updatedAt: now,
    actionSafety: { ...cursors.actionSafety, [hold.agent]: {
      ...safety,
      ...(resetBudget ? { sends: 0, lastSendAt: null } : {}),
      reserved: false,
      // An acknowledgment is not immunity to a still-active local condition.
      // A fresh observation may create a distinct, crash-idempotent hold.
      holdGeneration: safety.holdGeneration + 1,
      observationChecks: 0, nextObservationAt: null, activityAt: now
    } }
  });
};

/**
 * Automatic release of one cleared resource hold (#140). Unlike the owner's
 * `releaseHold`, it leaves action safety verbatim — sends, last send, any
 * uncertain reservation, hold generation and the observation budget — and it
 * cannot touch manual pause or any other hold.
 */
export const releaseResourceHold = (cursors: CursorsState, id: string, now: string): CursorsState => {
  const hold = cursors.holds.find((entry) => entry.id === id);
  if (hold === undefined) throw new Error(`Unknown hold ${id}.`);
  if (cursors.abandoned || cursors.completed || cursors.agents[hold.agent]?.actionId !== hold.actionId) {
    throw new Error("Cannot release a hold for retired work.");
  }
  if (hold.reason !== "vendor-failure" || hold.evidence?.failureClass !== "usage-window") {
    throw new Error("Only a usage-window resource hold can be released automatically.");
  }
  const holds = cursors.holds.filter((entry) => entry.id !== id);
  return cursorsStateSchema.parse({ ...cursors, holds, paused: cursors.manualPaused || holds.length > 0, updatedAt: now });
};

/**
 * Every decision identity includes the ordered active roster, so any drop
 * invalidates all decisions that have already been derived.  The owner drop
 * path immediately recomputes the slots whose prerequisites are still
 * complete and journals their supersession; this lower-level helper fails
 * closed for callers that cannot do that recomputation themselves.
 */
export const invalidateDerivedForDrop = (derived: DerivedState, agent: string): DerivedState => {
  void derived;
  void agent;
  return { planSelection: null, implementationSelection: null, consensus: null };
};

export const dropAgent = (cursors: CursorsState, agent: string, now = new Date().toISOString()): CursorsState => {
  if (!cursors.activeRoster.includes(agent)) throw new Error(`${agent} is not active.`);
  if (cursors.activeRoster.length === 1) throw new Error("Cannot drop the final active agent.");
  const activeRoster = cursors.activeRoster.filter((candidate) => candidate !== agent);
  const current = cursors.agents[agent];
  if (current === undefined) throw new Error(`Unknown agent ${agent}.`);
  const pending = cursors.pendingAmendment ?? null;
  const agents = { ...cursors.agents };
  if (pending !== null) {
    for (const id of activeRoster) {
      const cursor = agents[id];
      if (cursor !== undefined) agents[id] = { ...cursor,
        stepId: pending.resume.stepId,
        evidenceId: STEP_DEFINITIONS[pending.resume.stepId].evidenceId,
        actionId: null, actionDigest: null, submissionMode: null, submissionSha: null,
        status: "idle", outstanding: [], updatedAt: now };
    }
  }
  return cursorsStateSchema.parse({
    ...cursors,
    ...(pending === null ? {} : {
      issueCursor: { stepId: pending.resume.stepId,
        gateId: STEP_DEFINITIONS[pending.resume.stepId].gateId,
        round: pending.resume.round },
      pendingAmendment: null,
      amendments: [...(cursors.amendments ?? []), { ...pending, outcome: "cancelled", evidenceSha: null, ballots: [],
        rationale: `Roster changed: ${agent} was dropped; resubmit against the current selected plan if still needed.`, decidedAt: now }]
    }),
    activeRoster,
    droppedAgents: [...cursors.droppedAgents, agent],
    derived: invalidateDerivedForDrop(cursors.derived, agent),
    agents: {
      ...agents,
      [agent]: {
        ...current,
        status: "dropped",
        actionId: null,
        submissionMode: null,
        actionDigest: null,
        submissionSha: null,
        outstanding: [],
        updatedAt: now
      }
    },
    // A completed final review stays attributed to its author; only an
    // unfilled round passes to the next reviewer.
    accepted: cursors.accepted.filter(
      (submission) => submission.agent !== agent || submission.stepId !== cursors.issueCursor.stepId ||
        submission.finalReview !== undefined
    ),
    acceptedResponses: cursors.acceptedResponses.filter(
      (response) => response.agent !== agent || response.stepId !== cursors.issueCursor.stepId
    ),
    ballotBatches: cursors.ballotBatches.map((batch) =>
      batch.status === "published" || batch.status === "invalidated"
        ? batch
        : {
            ...batch,
            status: "invalidated" as const,
            error: batch.error ?? `invalidated by drop of ${agent}`,
            updatedAt: now
          }
    ),
    updatedAt: now
  });
};

export type StateTypeExports = {
  profile: WorkflowProfile;
  prPolicy: PrPolicy;
  stepId: WorkflowStepId;
  gateId: GateId;
  evidenceId: EvidenceId;
};
