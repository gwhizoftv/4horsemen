import { describe, expect, it } from "vitest";
import {
  comparisonBallotArtifactSchema,
  consensusBallotArtifactSchema,
  checkProposalSchema,
  planAmendmentRequestSchema,
  consensusBallotResponseSchema,
  implementationReadyArtifactSchema,
  participationReadyArtifactSchema,
  parseJsonWithSchema,
  planBallotArtifactSchema,
  planComparisonBallotResponseSchema,
  planVerifyBallotArtifactSchema,
  planVerifyBallotResponseSchema,
  publishedArtifactSchema,
  RATIONALE_MAX_NON_WHITESPACE_UTF16,
  REQUIRED_CHANGES_MAX_ITEMS,
  revisionReadyArtifactSchema
} from "../src/protocol.js";

const common = {
  protocolVersion: 1 as const,
  issue: 1,
  issueSessionId: `issue-1:${"a".repeat(40)}`,
  agent: "codex"
};

const actionId = "b2337d85-6617-4e9f-8ace-901453764aa4";
const digest = "c".repeat(64);

describe("published protocol schemas", () => {
  it("accepts only bounded exact additive request paths with nonblank reasons", () => {
    const request = { ...common, artifact: "plan-amendment-request", actionId, inputSetHash: digest,
      scopeHash: digest, explanation: "The original behavior needs its regression test.",
      additionalPaths: [{ path: "test/product.test.ts", reason: "Existing assertion needs updating." }] };
    expect(planAmendmentRequestSchema.parse(request)).toEqual(request);
    for (const path of ["/test/a.ts", "../a.ts", "test/./a.ts", "test//a.ts", "test/", "test/**", "test/{a,b}.ts", ".git/config", ".plans/issue-1/plan.md"]) {
      expect(planAmendmentRequestSchema.safeParse({ ...request, additionalPaths: [{ path, reason: "needed" }] }).success, path).toBe(false);
    }
    for (const patch of [{ explanation: " " }, { explanation: undefined },
      { explanation: undefined, rationale: request.explanation }, { rationale: request.explanation }, { additionalPaths: [] },
      { additionalPaths: [...request.additionalPaths, ...request.additionalPaths] },
      { additionalPaths: [{ path: "test/a.ts", reason: " " }] }, { surprise: true }]) {
      expect(planAmendmentRequestSchema.safeParse({ ...request, ...patch }).success).toBe(false);
    }
  });
  it("accepts literal framework route paths and still rejects patterns and malformed delimiters", () => {
    const request = { ...common, artifact: "plan-amendment-request", actionId, inputSetHash: digest,
      scopeHash: digest, explanation: "The selected plan omitted the dynamic route handler.",
      additionalPaths: [{ path: "test/product.test.ts", reason: "Existing assertion needs updating." }] };
    const parses = (path: string): boolean =>
      planAmendmentRequestSchema.safeParse({ ...request, additionalPaths: [{ path, reason: "needed" }] }).success;
    for (const path of [
      "environment/app/app/api/exceptions/[id]/resolve/route.ts", "app/(dashboard)/page.tsx", "app/docs/[...slug]/page.tsx",
      "app/docs/[[...slug]]/page.tsx", "app/@modal/(..)photo/[id]/page.tsx", "pages/[id].vue", "src/routes/+page@(app).svelte",
      "app/routes/$id.tsx", "app/routes/($lang)._index.tsx"
    ]) {
      expect(parses(path), path).toBe(true);
    }
    for (const path of [
      "app/[id]/*", "app/[id]/**", "app/[id]/?.ts", "app/[id]/{a,b}.ts", "app/[!a]/page.tsx", "app/[^a]/page.tsx",
      "app/[id]/", "app/(dashboard)/", ".", "..", "app/[id]/../secret.ts", "app/./[id]/page.tsx", "app/[id]/.GIT/hooks",
      ".plans/[id]/plan.md", ".signals/issue-1/ready.json", ".code-reviews/issue-1/review.md", "app/[id/page.tsx",
      "app/id]/page.tsx", "app/[[id]/page.tsx", "app/[id]]/page.tsx", "app/(dashboard/page.tsx", "app/([id)]/page.tsx",
      "app/[]/page.tsx", "app/[[]]/page.tsx", "app/()/page.tsx"
    ]) {
      expect(parses(path), path).toBe(false);
    }
  });
  it("accepts a strict participation-readiness artifact and rejects unknown or stale shapes", () => {
    const join = {
      ...common,
      artifact: "participation-ready" as const,
      baselineSha: "a".repeat(40),
      automationDigest: "b".repeat(64)
    };
    expect(participationReadyArtifactSchema.parse(join)).toEqual(join);
    expect(participationReadyArtifactSchema.safeParse({ ...join, surprise: true }).success).toBe(false);
    expect(participationReadyArtifactSchema.safeParse({ ...join, baselineSha: "ABC" }).success).toBe(false);
    expect(participationReadyArtifactSchema.safeParse({ ...join, artifact: "join" }).success).toBe(false);
  });

  it("validates implementation pins and approved repository paths", () => {
    const parsed = implementationReadyArtifactSchema.safeParse({
      ...common,
      artifact: "implementation-ready",
      inputSetHash: "c".repeat(64),
      implementationCommitSha: "d".repeat(40),
      approvedPaths: ["src/machine.ts", "test/machine.test.ts"]
    });
    expect(parsed.success).toBe(true);
    expect(
      implementationReadyArtifactSchema.safeParse({
        ...common,
        artifact: "implementation-ready",
        inputSetHash: "c".repeat(64),
        implementationCommitSha: "d".repeat(40),
        approvedPaths: ["../escape"]
      }).success
    ).toBe(false);
  });

  it("binds revision rounds and based-on pins", () => {
    expect(
      revisionReadyArtifactSchema.safeParse({
        ...common,
        artifact: "revision-ready",
        inputSetHash: "c".repeat(64),
        round: 0,
        revisedBranchHead: "d".repeat(40),
        basedOn: ["e".repeat(40)]
      }).success
    ).toBe(false);
  });

  it("reports JSON and schema errors without returning unchecked values", () => {
    expect(parseJsonWithSchema("{", participationReadyArtifactSchema)).toMatchObject({ ok: false });
    expect(parseJsonWithSchema(JSON.stringify({ nope: true }), participationReadyArtifactSchema)).toMatchObject({ ok: false });
  });

  it("rejects the removed coordinator-derived artifact discriminators", () => {
    for (const artifact of ["selection", "reviser-authorization", "consensus-declaration"]) {
      expect(publishedArtifactSchema.safeParse({ ...common, artifact }).success).toBe(false);
    }
  });

  it("accepts private ballot responses and rejects envelope fields", () => {
    expect(
      planComparisonBallotResponseSchema.safeParse({
        actionId,
        choice: "claude",
        rationale: "Prefer this plan."
      }).success
    ).toBe(true);
    expect(
      planComparisonBallotResponseSchema.safeParse({
        actionId,
        choice: "claude",
        rationale: "Prefer this plan.",
        agent: "codex"
      }).success
    ).toBe(false);
    expect(
      consensusBallotResponseSchema.safeParse({
        actionId,
        disposition: "revise",
        rationale: "Needs another pass."
      }).success
    ).toBe(true);
  });

  it("requires protocol v2 provenance on published ballot artifacts", () => {
    const plan = {
      protocolVersion: 2 as const,
      issue: 1,
      issueSessionId: common.issueSessionId,
      agent: "codex",
      inputSetHash: digest,
      actionId,
      responseSha256: digest,
      rationale: "Prefer this plan.",
      artifact: "plan-ballot" as const,
      plans: [{ agent: "claude", commitSha: "a".repeat(40), path: ".plans/issue-1/plan.md" }],
      reviews: [],
      choice: "claude"
    };
    expect(planBallotArtifactSchema.parse(plan)).toEqual({ ...plan, requiredChanges: [] });
    expect(planBallotArtifactSchema.safeParse({ ...plan, protocolVersion: 1 }).success).toBe(false);
    expect(
      comparisonBallotArtifactSchema.safeParse({
        ...plan,
        artifact: "comparison-ballot",
        implementations: [{ agent: "claude", commitSha: "a".repeat(40), path: ".signals/x.json" }],
        plans: undefined,
        reviews: undefined
      }).success
    ).toBe(false);
  });

  it("validates structured requiredChanges across private and published ballot schemas", () => {
    expect(
      planComparisonBallotResponseSchema.parse({
        actionId,
        choice: "claude",
        rationale: "Good basis.",
        requiredChanges: ["  Add fired guard to force_gc_eligible  "]
      })
    ).toMatchObject({ requiredChanges: ["Add fired guard to force_gc_eligible"] });
    expect(
      planComparisonBallotResponseSchema.parse({ actionId, choice: "claude", rationale: "Clean." }).requiredChanges
    ).toEqual([]);
    for (const bad of [
      ["   "],
      Array.from({ length: REQUIRED_CHANGES_MAX_ITEMS + 1 }, (_, i) => `item ${i}`),
      ["x".repeat(RATIONALE_MAX_NON_WHITESPACE_UTF16 + 1)]
    ]) {
      expect(
        planComparisonBallotResponseSchema.safeParse({
          actionId,
          choice: "claude",
          rationale: "Bad list.",
          requiredChanges: bad
        }).success
      ).toBe(false);
    }

    expect(
      consensusBallotResponseSchema.safeParse({
        actionId,
        disposition: "approve",
        rationale: "LGTM.",
        requiredChanges: ["Do not allow this"]
      }).success
    ).toBe(false);
    expect(
      consensusBallotResponseSchema.parse({
        actionId,
        disposition: "revise",
        rationale: "Fix guard.",
        requiredChanges: ["Add guard"]
      }).requiredChanges
    ).toEqual(["Add guard"]);

    expect(
      planVerifyBallotResponseSchema.safeParse({
        actionId,
        disposition: "approve",
        rationale: "Verified.",
        requiredChanges: []
      }).success
    ).toBe(true);
    expect(
      planVerifyBallotResponseSchema.safeParse({
        actionId,
        disposition: "approve",
        rationale: "Verified.",
        requiredChanges: ["Still want X"]
      }).success
    ).toBe(false);
    expect(
      planVerifyBallotResponseSchema.safeParse({
        actionId,
        disposition: "revise",
        rationale: "Missing item.",
        requiredChanges: []
      }).success
    ).toBe(false);
    expect(
      planVerifyBallotResponseSchema.safeParse({
        actionId,
        disposition: "revise",
        rationale: "Missing item.",
        requiredChanges: ["Account for review finding 2"]
      }).success
    ).toBe(true);
    expect(
      planVerifyBallotResponseSchema.safeParse({
        actionId,
        disposition: "escalate",
        rationale: "Conflicting requirements.",
        requiredChanges: []
      }).success
    ).toBe(true);

    const publishedVerify = {
      protocolVersion: 2 as const,
      issue: 1,
      issueSessionId: common.issueSessionId,
      agent: "codex",
      inputSetHash: digest,
      actionId,
      responseSha256: digest,
      rationale: "Needs fix.",
      artifact: "plan-verify-ballot" as const,
      round: 1,
      revisedPlan: { agent: "claude", commitSha: "b".repeat(40), path: ".plans/issue-1/plan.md" },
      disposition: "revise" as const,
      requiredChanges: ["Include test for watermark"]
    };
    expect(publishedArtifactSchema.parse(publishedVerify)).toEqual(publishedVerify);
    expect(planVerifyBallotArtifactSchema.safeParse({ ...publishedVerify, requiredChanges: [] }).success).toBe(false);
    expect(
      consensusBallotArtifactSchema.safeParse({
        protocolVersion: 2,
        issue: 1,
        issueSessionId: common.issueSessionId,
        agent: "codex",
        inputSetHash: digest,
        actionId,
        responseSha256: digest,
        rationale: "Done.",
        artifact: "consensus-ballot",
        round: 1,
        revisionCommitSha: "b".repeat(40),
        disposition: "approve",
        requiredChanges: ["forbidden on approve"]
      }).success
    ).toBe(false);
  });
});

it("accepts additive check proposals without allowing removal, cache shortcuts or malformed commands", () => {
  const proposal = { implementationCommitSha: "a".repeat(40), commands: [{ name: "native", argv: ["sh", "scripts/check.sh", "two words"] }], entryPointPaths: ["scripts/check.sh"], description: "Native regression tests" };
  expect(checkProposalSchema.parse(proposal)).toEqual(proposal);
  for (const patch of [{ remove: ["old"] }, { commands: [] }, { commands: [{ name: "native", argv: [] }] },
    { commands: [{ ...proposal.commands[0], cache: {} }] }, { description: " " }, { entryPointPaths: ["../outside"] }]) {
    expect(checkProposalSchema.safeParse({ ...proposal, ...patch }).success).toBe(false);
  }
});
