import { describe, expect, it } from "vitest";
import { findAgentLanguageViolations } from "../src/agentLanguage.js";
import {
  COMPARISON_HEADER,
  COMPARISON_SEPARATOR,
  comparisonRow,
  computeInputSetHash,
  evaluateEvidence,
  extractApprovedPaths,
  isFileMapPath,
  type EvidenceMirror
} from "../src/evidence.js";
import { FINAL_REVIEW_TEXT_MAX_UTF16 } from "../src/protocol.js";
import type { EvidenceId, InternalOrder, WorkflowStepId } from "../src/steps.js";

const sha = (character: string): string => character.repeat(40);

const order = (overrides: Partial<InternalOrder> = {}): InternalOrder => ({
  actionId: "179da8c7-ae22-47eb-b6eb-211ceea6b732",
  issue: 1,
  agent: "codex",
  stepId: "R2.plan",
  evidenceId: "plan-published",
  submissionMode: "git" as const,
  requiredPath: ".plans/issue-1/plan.md",
  responsePath: null,
  protocolPath: "/runtime/issue-1/agents/codex/protocol.md",
  commitPrefix: "Codex: ",
  completePath: "/runtime/issue-1/agents/codex/complete",
  branch: "issue-1/codex",
  round: null,
  issueSessionId: `issue-1:${sha("a")}`,
  baselineSha: sha("a"),
  automationDigest: "b".repeat(64),
  task: "Plan",
  inputs: [],
  approvedPaths: [],
  activeRoster: ["codex"],
  eligibleChoices: [],
  ...overrides
});

const mirror = (blob: string | null, overrides: Partial<EvidenceMirror> = {}): EvidenceMirror => ({
  fetchBranch: async () => ({ ok: true, ref: "refs/remotes/origin/issue-1/codex", tip: sha("f") }),
  isReachable: async () => true,
  isAncestor: async () => true,
  readBlob: async () => blob,
  changedPaths: async () => ["src/product.ts"],
  validatePhasePin: async () => ({ ok: true }),
  ...overrides
});

describe("agreed file-map amendments", () => {
  it.each(["R4.implement", "R6.revise"] as const)("admits a bound request, not readiness, from %s", async (stepId) => {
    const action = order({ stepId, evidenceId: stepId === "R4.implement" ? "implementation-pinned" : "revision-pinned",
      approvedPaths: ["src/product.ts"], scopeHash: "a".repeat(64) });
    const request = { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, agent: action.agent,
      issueSessionId: action.issueSessionId, actionId: action.actionId, inputSetHash: computeInputSetHash(action.inputs),
      scopeHash: action.scopeHash, explanation: "The regression assertion was omitted.",
      additionalPaths: [{ path: "test/product.test.ts", reason: "Tests the changed behavior." }] };
    const accepted = await evaluateEvidence(action, sha("e"), mirror(JSON.stringify(request)));
    expect(accepted).toMatchObject({ status: "satisfied", amendmentRequest: request });
    expect(accepted.productPin).toBeUndefined();
    for (const patch of [{ actionId: "10000000-0000-4000-8000-000000000001" }, { scopeHash: "b".repeat(64) },
      { inputSetHash: "c".repeat(64) }, { issueSessionId: "other" },
      { additionalPaths: [{ path: "src/product.ts", reason: "Already covered." }] }]) {
      expect((await evaluateEvidence(action, sha("e"), mirror(JSON.stringify({ ...request, ...patch })))).status).toBe("rejected");
    }
  });

  it.each(["R4.implement", "R6.revise"] as const)("enforces exact approved additions and current scope for %s", async (stepId) => {
    const input = { kind: "implementation", agent: "claude", commitSha: sha("2"), path: ".signals/issue-1/implementation-ready-claude.json" };
    const action = order({ stepId, evidenceId: stepId === "R4.implement" ? "implementation-pinned" : "revision-pinned",
      round: stepId === "R6.revise" ? 2 : null, inputs: [input], approvedPaths: ["src/product.ts"], scopeHash: "a".repeat(64) });
    const artifact = { protocolVersion: 1, issue: 1, issueSessionId: action.issueSessionId, agent: action.agent,
      inputSetHash: computeInputSetHash(action.inputs), ...(stepId === "R4.implement"
        ? { artifact: "implementation-ready", implementationCommitSha: sha("d"), approvedPaths: action.approvedPaths }
        : { artifact: "revision-ready", revisedBranchHead: sha("d"), basedOn: [input.commitSha], round: 2 }) };
    const verify = (target: InternalOrder, patch: object, changed = ["test/product.test.ts"]) =>
      evaluateEvidence(target, sha("e"), mirror(JSON.stringify({ ...artifact, ...patch }), { changedPaths: async () => changed }));
    expect((await verify(action, {})).status).toBe("rejected");
    const amended = { ...action, approvedPaths: ["src/product.ts", "test/product.test.ts"],
      exactApprovedPaths: ["test/product.test.ts"], scopeRequired: true, scopeHash: "b".repeat(64) };
    const ready = { scopeHash: amended.scopeHash, ...(stepId === "R4.implement" ? { approvedPaths: amended.approvedPaths } : {}) };
    expect((await verify(amended, ready)).status).toBe("satisfied");
    expect((await verify(amended, { ...ready, scopeHash: undefined })).status).toBe("rejected");
    expect((await verify(amended, { ...ready, scopeHash: action.scopeHash })).status).toBe("rejected");
    expect((await verify(amended, ready, ["test/product.test.ts/child"])).status).toBe("rejected");
    expect((await verify(amended, ready, ["src/other.ts"])).status).toBe("rejected");
  });

  it("admits a request for a bracketed framework route file", async () => {
    const action = order({ stepId: "R4.implement", evidenceId: "implementation-pinned", approvedPaths: ["src/product.ts"],
      scopeHash: "a".repeat(64) });
    const request = { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, agent: action.agent,
      issueSessionId: action.issueSessionId, actionId: action.actionId, inputSetHash: computeInputSetHash(action.inputs),
      scopeHash: action.scopeHash, explanation: "The selected plan omitted the dynamic route handler.",
      additionalPaths: [{ path: "environment/app/app/api/exceptions/[id]/resolve/route.ts", reason: "Handles the route." }] };
    expect(await evaluateEvidence(action, sha("e"), mirror(JSON.stringify(request))))
      .toMatchObject({ status: "satisfied", amendmentRequest: request });
  });
});

describe("plan file-map path extraction", () => {
  it("accepts nested repository paths including monorepo prefixes", () => {
    expect(isFileMapPath("packages/core/src/domain/model.ts")).toBe(true);
    expect(isFileMapPath("apps/web/src/session/mapSessionVideo.test.ts")).toBe(true);
    expect(isFileMapPath("src/product.ts")).toBe(true);
    expect(isFileMapPath("test/product.test.ts")).toBe(true);
    expect(isFileMapPath("cmd/coord/main.go")).toBe(true);
    expect(isFileMapPath("packages/core/src/**")).toBe(true);
    expect(isFileMapPath("apps/web/")).toBe(true);
    expect(isFileMapPath("package.json")).toBe(true);
  });

  it("rejects identifiers, escapes, and coordination prefixes", () => {
    expect(isFileMapPath("VIDEO_DOMAINS")).toBe(false);
    expect(isFileMapPath("toDomain")).toBe(false);
    expect(isFileMapPath("workouts")).toBe(false);
    expect(isFileMapPath("/abs/path.ts")).toBe(false);
    expect(isFileMapPath("packages/../secret.ts")).toBe(false);
    expect(isFileMapPath(".plans/issue-1/plan.md")).toBe(false);
    expect(isFileMapPath(".signals/issue-1/participation-ready-codex.json")).toBe(false);
    expect(isFileMapPath(".code-reviews/issue-1/review.md")).toBe(false);
  });

  it("keeps monorepo file-map paths and drops bare identifiers from a plan", () => {
    const plan = `# Reuse and Scope
- \`packages/core/src/domain/read-only.ts\`

## Exact File Map
- \`packages/core/src/domain/model.ts\`
- \`apps/web/src/session/mapSessionVideo.test.ts\`
- \`VIDEO_DOMAINS\`
- \`toDomain\`
- \`workouts\`
- \`SessionVideo.tsx\`
`;
    expect(extractApprovedPaths(plan)).toEqual([
      "SessionVideo.tsx",
      "apps/web/src/session/mapSessionVideo.test.ts",
      "packages/core/src/domain/model.ts"
    ]);
  });

  it("expands a single bash brace group in backticked file-map paths", () => {
    const plan = `# Plan
- \`scripts/setup_{antigravity,claude,codex,cursor}.sh\`
- \`scripts/start_isolated_{antigravity,claude,codex}_agents.sh\`
- \`scripts/start_isolated_cursor_agents.sh\`
`;
    expect(extractApprovedPaths(plan)).toEqual([
      "scripts/setup_antigravity.sh",
      "scripts/setup_claude.sh",
      "scripts/setup_codex.sh",
      "scripts/setup_cursor.sh",
      "scripts/start_isolated_antigravity_agents.sh",
      "scripts/start_isolated_claude_agents.sh",
      "scripts/start_isolated_codex_agents.sh",
      "scripts/start_isolated_cursor_agents.sh"
    ]);
  });

  it("does not treat nested or empty brace groups as file-map paths", () => {
    expect(extractApprovedPaths("- `scripts/{a,{b,c}}.sh`\n")).toEqual([]);
    expect(extractApprovedPaths("- `scripts/{a,}.sh`\n")).toEqual([]);
  });

  it("accepts framework route files, directories, and trees with bracket, group, and dollar segments", () => {
    for (const path of [
      "app/api/exceptions/[id]/resolve/route.ts", "app/(dashboard)/page.tsx", "app/docs/[...slug]/page.tsx",
      "app/docs/[[...slug]]/page.tsx", "app/@modal/(.)photo/[id]/page.tsx", "app/@modal/(..)photo/[id]/page.tsx",
      "pages/[id].vue", "src/routes/+page@(app).svelte", "app/routes/$id.tsx", "app/routes/($lang)._index.tsx",
      "app/api/exceptions/[id]/", "app/(dashboard)/**", "automation/", "automation/**", ".gitignore", ".github/workflows/ci.yml"
    ]) {
      expect(isFileMapPath(path), path).toBe(true);
    }
  });

  it("rejects code expressions, single-segment route tokens, malformed delimiters, globs, and reserved segments", () => {
    for (const path of [
      "items[0]", "fn(x)", "fn()", "additionalPaths[0].path", "foo.bar(baz)", "$foo.bar", "[id]", "(group)", "[id]/",
      "(group)/", "[...slug]/**", "app/[]/page.tsx", "app/()/page.tsx", "app/[id/page.tsx", "app/[[id]/page.tsx",
      "app/[id]]/page.tsx", "app/([id)]/page.tsx", "isFileMapPath()/extractApprovedPaths()", "app/[id]/*.ts",
      "app/[id]/?.ts", "app/[!a]/page.tsx", "app/[a,b]/page.tsx", ".", "..", "./app/[id]/page.tsx", "app/./[id]/page.tsx",
      "app/[id]/../secret.ts", ".git/config", "app/[id]/.GIT/config", ".plans", ".plans/[id]/plan.md",
      "$HOME/.config/tool.json", "$lib/server/db.ts", "$(pwd)/scripts/setup.sh", "scripts/$(pwd)/setup.sh"
    ]) {
      expect(isFileMapPath(path), path).toBe(false);
    }
  });

  it("extracts framework route paths from a plan but not backticked code prose", () => {
    const plan = `# Plan
## Exact File Map
- \`app/api/exceptions/[id]/{resolve,dismiss}/route.ts\`
- \`app/(dashboard)/page.tsx\`
- \`app/docs/[[...slug]]/page.tsx\`
- \`app/routes/$id.tsx\`

Reads \`items[0]\`, calls \`fn(x)\`, \`additionalPaths[0].path\`, \`foo.bar(baz)\`, and \`isFileMapPath()/extractApprovedPaths()\`.
Writes \`$HOME/.config/tool.json\` from \`$(pwd)/scripts/setup.sh\` and imports \`$lib/server/db.ts\`.
`;
    expect(extractApprovedPaths(plan)).toEqual([
      "app/(dashboard)/page.tsx",
      "app/api/exceptions/[id]/dismiss/route.ts",
      "app/api/exceptions/[id]/resolve/route.ts",
      "app/docs/[[...slug]]/page.tsx",
      "app/routes/$id.tsx"
    ]);
  });
});

describe("evidence evaluation", () => {
  it("validates a plan at the submitted SHA and extracts its approved file map", async () => {
    const plan = `# Plan

## Exact File Map
- \`src/product.ts\`
- \`test/product.test.ts\`

## Reuse and Scope
### Existing helper
Reuse the existing product helper at \`src/existing-helper.ts\`; no new files are needed.

## Tests
Run tests.

## Alternatives Rejected
None.

## Risks and Mitigations
Keep pins immutable.

## Conclusion
Implement it.
`;
    const result = await evaluateEvidence(order(), sha("c"), mirror(plan));
    expect(result).toMatchObject({
      status: "satisfied",
      approvedPaths: ["src/product.ts", "test/product.test.ts"]
    });
  });

  it("checks plan ancestry and exact disposition citations without granting rejected scope", async () => {
    const action = order({ stepId: "R3.plan-revise", evidenceId: "plan-revision-published", round: 2,
      inputs: [{ kind: "selected-plan", agent: "codex", commitSha: sha("b"), path: order().requiredPath },
        { kind: "review", agent: "claude", commitSha: sha("d"), path: ".plans/issue-1/review.md" }],
      requiredChangeIds: ["[ballot:claude#1]", "[verification-1:codex#2]"] });
    const plan = "## File Map\n`src/product.ts`\n## Reuse\nOriginal.\n## Tests\nTest.\n" +
      "## Alternatives\nNone.\n## Risks\nLow.\n## Conclusion\nProceed.\n";
    const heading = "\n## Review Dispositions\n";
    const body = `${sha("d")} [ballot:claude#1] Incorporated in Tests.\n` +
      "[verification-1:codex#2] Rejected because `src/extra.ts` is outside scope.\n" +
      "~~~md\n## File Map\n`src/quoted.ts`\n~~~\n";
    const valid = plan + heading + body;
    expect(await evaluateEvidence(action, sha("c"), mirror(valid))).toMatchObject({
      status: "satisfied", approvedPaths: ["src/product.ts"]
    });
    for (const example of ["show inline syntax", "```show `inline` syntax```"]) {
      const withReuse = plan.replace("## Reuse\nOriginal.", heading + body +
        "## Design\n" + example + "\n## Reuse and Scope\nReuse `src/reuse-only.ts`.");
      expect(await evaluateEvidence(action, sha("c"), mirror(withReuse))).toMatchObject({
        status: "satisfied", approvedPaths: ["src/product.ts"]
      });
    }
    for (const invalid of [plan, plan + heading, valid.replace(sha("d"), ""), valid.replace("#1]", "#10]"),
      valid.replace("[verification-1:codex#2]", ""), plan + "```md" + heading + body + "```"]) {
      expect((await evaluateEvidence(action, sha("c"), mirror(invalid))).status).toBe("rejected");
    }
    expect((await evaluateEvidence(action, sha("b"), mirror(valid))).status).toBe("rejected");
    expect((await evaluateEvidence(action, sha("c"), mirror(valid, { isAncestor: async () => false }))).status).toBe("rejected");
    let paused = false;
    const interrupted = mirror(valid, { isAncestor: async () => { paused = true; return true; } });
    await expect(evaluateEvidence(action, sha("c"), interrupted, () => {
      if (paused) throw new Error("paused during ancestry check");
    })).rejects.toThrow("paused during ancestry check");
  });

  it("accepts the split changed/created file-list headings", async () => {
    const plan = `# Plan

## Exact File List to be changed or deleted
- \`src/product.ts\`

## Exact file list to be created
- \`test/product.test.ts\`

## Reuse and Scope
Reuse the existing product helper at \`src/existing-helper.ts\`; no new files are needed.

## Tests
Run tests.

## Alternatives Rejected
None.

## Risks and Mitigations
Keep pins immutable.

## Conclusion
Implement it.
`;
    const result = await evaluateEvidence(order(), sha("c"), mirror(plan));
    expect(result).toMatchObject({
      status: "satisfied",
      approvedPaths: ["src/product.ts", "test/product.test.ts"]
    });
  });

  it("rejects a plan that omits the reuse and scope section", async () => {
    const plan = `# Plan

## Exact File Map
- \`src/product.ts\`

## Tests
Run tests.

## Alternatives Rejected
None.

## Risks and Mitigations
Keep pins immutable.

## Conclusion
Implement it.
`;
    const result = await evaluateEvidence(order(), sha("c"), mirror(plan));
    expect(result).toMatchObject({
      status: "rejected",
      outstanding: expect.arrayContaining(["plan is missing a non-empty Reuse and Scope section"])
    });
  });

  it("extracts monorepo file-map paths from a plan and ignores identifiers", async () => {
    const plan = `# Plan

## Exact File Map
- \`packages/core/src/domain/model.ts\`
- \`apps/web/src/session/mapSessionVideo.test.ts\`
- \`VIDEO_DOMAINS\`
- \`toDomain\`

## Scope and Reuse
Reuse the existing helper at \`packages/core/src/domain/existing.ts\`; no new files are needed.

## Tests
Run tests.

## Alternatives Rejected
None.

## Risks and Mitigations
Keep pins immutable.

## Conclusion
Implement it.
`;
    const result = await evaluateEvidence(order(), sha("c"), mirror(plan));
    expect(result).toMatchObject({
      status: "satisfied",
      approvedPaths: [
        "apps/web/src/session/mapSessionVideo.test.ts",
        "packages/core/src/domain/model.ts"
      ]
    });
  });

  it("accepts implementation changes under an extracted packages/ file-map entry", async () => {
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const approvedPaths = ["packages/core/src/domain/model.ts"];
    const action = order({
      stepId: "R4.implement",
      evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json",
      inputs,
      approvedPaths
    });
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "implementation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: sha("d"),
      approvedPaths
    });
    expect(
      await evaluateEvidence(
        action,
        sha("e"),
        mirror(blob, { changedPaths: async () => ["packages/core/src/domain/model.ts"] })
      )
    ).toMatchObject({ status: "satisfied", productPin: sha("d") });
  });

  it("returns retry without an artifact verdict when origin fetch fails", async () => {
    const result = await evaluateEvidence(
      order(),
      sha("c"),
      mirror(null, { fetchBranch: async () => ({ ok: false, transient: true, error: "network timeout" }) })
    );
    expect(result).toMatchObject({ status: "retry", outstanding: ["origin fetch failed: network timeout"] });
  });

  it("treats a permanently absent expected branch as rejected evidence", async () => {
    const result = await evaluateEvidence(
      order(),
      sha("c"),
      mirror(null, { fetchBranch: async () => ({ ok: false, transient: false, error: "remote ref missing" }) })
    );
    expect(result).toMatchObject({ status: "rejected" });
    expect(result.outstanding.join(" ")).toContain("could not be fetched");
  });

  it("checks participation-readiness session, baseline, and digest fields", async () => {
    const action = order({
      stepId: "R1.join",
      evidenceId: "join-published",
      requiredPath: ".signals/issue-1/participation-ready-codex.json"
    });
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "participation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      baselineSha: sha("0"),
      automationDigest: action.automationDigest
    });
    expect(await evaluateEvidence(action, sha("c"), mirror(blob))).toMatchObject({
      status: "rejected",
      outstanding: ["participation-readiness baselineSha does not match the issue baseline"]
    });
  });

  it("rejects implementation paths outside the selected plan map", async () => {
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const action = order({
      stepId: "R4.implement",
      evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json",
      inputs,
      approvedPaths: ["src/product.ts"]
    });
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "implementation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: sha("d"),
      approvedPaths: ["src/product.ts"]
    });
    const result = await evaluateEvidence(
      action,
      sha("e"),
      mirror(blob, { changedPaths: async () => ["src/product.ts", "docs/unapproved.md"] })
    );
    expect(result.status).toBe("rejected");
    expect(result.outstanding.join(" ")).toContain("docs/unapproved.md");
  });

  it("extracts a bracketed route from a plan and matches it literally, not as a glob class", async () => {
    const route = "app/api/exceptions/[id]/resolve/route.ts";
    const plan = `# Plan

## Exact File Map
- \`${route}\`

## Reuse and Scope
Reuse the existing handler.

## Tests
Run tests.

## Alternatives Rejected
None.

## Risks and Mitigations
None.

## Conclusion
Implement it.
`;
    expect(await evaluateEvidence(order(), sha("c"), mirror(plan))).toMatchObject({ status: "satisfied", approvedPaths: [route] });
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const action = order({ stepId: "R4.implement", evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json", inputs, approvedPaths: [route] });
    const blob = JSON.stringify({ protocolVersion: 1, artifact: "implementation-ready", issue: 1,
      issueSessionId: action.issueSessionId, agent: "codex", inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: sha("d"), approvedPaths: [route] });
    const verify = (changed: string[]) => evaluateEvidence(action, sha("e"), mirror(blob, { changedPaths: async () => changed }));
    expect((await verify([route])).status).toBe("satisfied");
    // A glob character class `[id]` would match the one-letter directory `i`; literal matching must not.
    const globbed = await verify(["app/api/exceptions/i/resolve/route.ts"]);
    expect(globbed.status).toBe("rejected");
    expect(globbed.outstanding.join(" ")).toContain("app/api/exceptions/i/resolve/route.ts");
  });

  it.each(["automation", "automation/", "automation/**"] as const)(
    "accepts Git's per-file listing for a deleted directory when the map names %s",
    async (mapEntry) => {
      const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
      const action = order({
        stepId: "R4.implement",
        evidenceId: "implementation-pinned",
        requiredPath: ".signals/issue-1/implementation-ready-codex.json",
        inputs,
        approvedPaths: [mapEntry]
      });
      const blob = JSON.stringify({
        protocolVersion: 1,
        artifact: "implementation-ready",
        issue: 1,
        issueSessionId: action.issueSessionId,
        agent: "codex",
        inputSetHash: computeInputSetHash(inputs),
        implementationCommitSha: sha("d"),
        approvedPaths: [mapEntry]
      });
      const result = await evaluateEvidence(
        action,
        sha("e"),
        mirror(blob, {
          changedPaths: async () => ["automation/src/foo.ts", "automation/package.json"]
        })
      );
      expect(result).toMatchObject({ status: "satisfied", productPin: sha("d") });
    }
  );

  it.each([
    ["implementation-pinned" as EvidenceId, "R4.implement" as WorkflowStepId, "the implementation signal"],
    ["revision-pinned" as EvidenceId, "R6.revise" as WorkflowStepId, "the revision signal"]
  ])(
    "names %s in outcome language, never by its evidence id, in pin-lineage rejections",
    async (evidenceId, stepId, subject) => {
      const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
      const action = order({
        stepId,
        evidenceId,
        requiredPath: ".signals/issue-1/implementation-ready-codex.json",
        inputs,
        approvedPaths: ["src/product.ts"],
        ...(stepId === "R6.revise" ? { round: 1 } : {})
      });
      const blob = JSON.stringify(
        stepId === "R6.revise"
          ? {
              protocolVersion: 1,
              artifact: "revision-ready",
              issue: 1,
              issueSessionId: action.issueSessionId,
              agent: "codex",
              inputSetHash: computeInputSetHash(inputs),
              round: 1,
              revisedBranchHead: sha("d"),
              basedOn: [sha("2")]
            }
          : {
              protocolVersion: 1,
              artifact: "implementation-ready",
              issue: 1,
              issueSessionId: action.issueSessionId,
              agent: "codex",
              inputSetHash: computeInputSetHash(inputs),
              implementationCommitSha: sha("d"),
              approvedPaths: ["src/product.ts"]
            }
      );
      // Echo the subject the evaluator supplies, exactly as pinValidation does.
      const result = await evaluateEvidence(
        action,
        sha("e"),
        mirror(blob, {
          validatePhasePin: async ({ subject: supplied }) => ({
            ok: false,
            reason: "history-rewrite",
            details: `${supplied} pins ${sha("d")}, which is not an ancestor of current origin tip.`
          })
        })
      );
      const outstanding = result.outstanding.join(" ");
      expect(outstanding).toContain(subject);
      expect(outstanding).not.toContain(evidenceId);
    }
  );

  it("does not let an implementation rewrite the bound file map to a directory prefix", async () => {
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const action = order({
      stepId: "R4.implement",
      evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json",
      inputs,
      approvedPaths: ["automation"]
    });
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "implementation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: sha("d"),
      approvedPaths: ["automation/"]
    });
    const result = await evaluateEvidence(action, sha("e"), mirror(blob));
    expect(result.status).toBe("rejected");
    expect(result.outstanding.join(" ")).toContain("do not match the selected plan file map");
  });

  it("does not treat a file map entry as a prefix of a sibling path", async () => {
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const action = order({
      stepId: "R4.implement",
      evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json",
      inputs,
      approvedPaths: ["src/product.ts"]
    });
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "implementation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: sha("d"),
      approvedPaths: ["src/product.ts"]
    });
    const result = await evaluateEvidence(
      action,
      sha("e"),
      mirror(blob, { changedPaths: async () => ["src/product.ts.bak", "src/other.ts"] })
    );
    expect(result.status).toBe("rejected");
    expect(result.outstanding.join(" ")).toContain("src/product.ts.bak");
    expect(result.outstanding.join(" ")).toContain("src/other.ts");
  });

  it("does not treat a directory glob as a string prefix of a sibling name", async () => {
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const action = order({
      stepId: "R4.implement",
      evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json",
      inputs,
      approvedPaths: ["automation/**"]
    });
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "implementation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: sha("d"),
      approvedPaths: ["automation/**"]
    });
    const result = await evaluateEvidence(
      action,
      sha("e"),
      mirror(blob, { changedPaths: async () => ["automation-extra/foo.ts"] })
    );
    expect(result.status).toBe("rejected");
    expect(result.outstanding.join(" ")).toContain("automation-extra/foo.ts");
  });

  it("rejects a coordination signal commit used as its own product pin", async () => {
    const inputs = [{ agent: "codex", commitSha: sha("2"), path: ".plans/issue-1/plan.md", kind: "selected-plan" }];
    const action = order({
      stepId: "R4.implement",
      evidenceId: "implementation-pinned",
      requiredPath: ".signals/issue-1/implementation-ready-codex.json",
      inputs,
      approvedPaths: ["src/product.ts"]
    });
    const submission = sha("d");
    const blob = JSON.stringify({
      protocolVersion: 1,
      artifact: "implementation-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(inputs),
      implementationCommitSha: submission,
      approvedPaths: ["src/product.ts"]
    });
    const result = await evaluateEvidence(action, submission, mirror(blob));
    expect(result.outstanding).toContain("product pin must differ from the coordination signal commit");
  });

  it.each([
    ["R1.join", "join-published"],
    ["R2.plan", "plan-published"],
    ["R3.review", "review-published"],
    ["R3.plan-ballot", "plan-response-accepted"],
    ["R4.implement", "implementation-pinned"],
    ["R5.compare", "comparison-published"],
    ["R5.compare-ballot", "comparison-response-accepted"],
    ["R6.revise", "revision-pinned"],
    ["R6.ballot", "consensus-response-accepted"],
    ["R7.finalize", "finalization-verified"]
  ] as const)("rejects missing required-path evidence for %s", async (stepId, evidenceId) => {
    const result = await evaluateEvidence(
      order({ stepId: stepId as WorkflowStepId, evidenceId: evidenceId as EvidenceId, requiredPath: `.missing/${stepId}` }),
      sha("c"),
      mirror(null)
    );
    expect(result).toMatchObject({ status: "rejected" });
    expect(result.outstanding.join(" ")).toContain("is missing");
  });

  it.each([
    ["R1.join", "join-published"],
    ["R3.plan-ballot", "plan-response-accepted"],
    ["R4.implement", "implementation-pinned"],
    ["R5.compare-ballot", "comparison-response-accepted"],
    ["R6.revise", "revision-pinned"],
    ["R6.ballot", "consensus-response-accepted"],
    ["R7.finalize", "finalization-verified"]
  ] as const)("rejects malformed structured evidence for %s", async (stepId, evidenceId) => {
    const result = await evaluateEvidence(
      order({ stepId: stepId as WorkflowStepId, evidenceId: evidenceId as EvidenceId }),
      sha("c"),
      mirror("not-json")
    );
    expect(result).toMatchObject({ status: "rejected" });
    expect(result.outstanding.join(" ")).toMatch(/invalid|artifact/);
  });

  it.each([
    ["R2.plan", "plan-published"],
    ["R3.review", "review-published"],
    ["R5.compare", "comparison-published"]
  ] as const)("rejects mechanically incomplete markdown evidence for %s", async (stepId, evidenceId) => {
    const result = await evaluateEvidence(
      order({ stepId: stepId as WorkflowStepId, evidenceId: evidenceId as EvidenceId }),
      sha("c"),
      mirror("# Incomplete\n")
    );
    expect(result).toMatchObject({ status: "rejected" });
  });

  it("rejects repository artifacts for plan ballot response steps", async () => {
    const plan = { agent: "claude", commitSha: sha("1"), path: ".plans/issue-1/plan.md", kind: "plan" };
    const review = { agent: "claude", commitSha: sha("2"), path: ".plans/issue-1/review.md", kind: "review" };
    const ballotOrder = order({
      stepId: "R3.plan-ballot",
      evidenceId: "plan-response-accepted",
      submissionMode: "response",
      requiredPath: "",
      responsePath: "/runtime/issue-1/agents/codex/responses/179da8c7-ae22-47eb-b6eb-211ceea6b732.json",
      inputs: [plan, review],
      activeRoster: ["codex", "claude"],
      eligibleChoices: ["claude"]
    });
    const result = await evaluateEvidence(ballotOrder, sha("c"), mirror("{}"));
    expect(result).toMatchObject({ status: "rejected" });
    expect(result.outstanding).toContain("ballot steps cannot be satisfied through a repository artifact");
  });

  it("rejects a comparison that omits a bound implementation pin", async () => {
    const input = {
      agent: "claude",
      commitSha: sha("2"),
      path: ".signals/issue-1/implementation-ready-claude.json",
      kind: "implementation"
    };
    const action = order({
      stepId: "R5.compare",
      evidenceId: "comparison-published",
      requiredPath: ".code-reviews/issue-1/comparison.md",
      inputs: [input]
    });
    const result = await evaluateEvidence(action, sha("c"), mirror("# Comparison\n\nNo bound pin is cited.\n"));
    expect(result).toMatchObject({ status: "rejected" });
    expect(result.outstanding).toContain(`comparison does not cite implementation pin ${input.commitSha}`);
  });

  it("rejects repository artifacts for comparison ballot response steps", async () => {
    const implementation = {
      agent: "claude",
      commitSha: sha("2"),
      path: ".signals/issue-1/implementation-ready-claude.json",
      kind: "implementation"
    };
    const action = order({
      stepId: "R5.compare-ballot",
      evidenceId: "comparison-response-accepted",
      submissionMode: "response",
      requiredPath: "",
      responsePath: "/runtime/issue-1/agents/codex/responses/179da8c7-ae22-47eb-b6eb-211ceea6b732.json",
      inputs: [implementation],
      activeRoster: ["claude", "codex"],
      eligibleChoices: ["claude"]
    });
    const result = await evaluateEvidence(action, sha("c"), mirror("{}"));
    expect(result).toMatchObject({ status: "rejected" });
    expect(result.outstanding).toContain("ballot steps cannot be satisfied through a repository artifact");
  });

  it.each([1, 2])("requires revision lineage, approved paths, and immutable phase separation in round %s", async (round) => {
    const input = {
      agent: "claude",
      commitSha: sha("2"),
      path: round === 1 ? ".signals/issue-1/implementation-ready-claude.json" : ".signals/issue-1/revision-ready-claude-round-1.json",
      kind: round === 1 ? "implementation" : "prior-revision"
    };
    const ballots = round === 1 ? [] : ["claude", "codex"].map((agent) => ({
      agent, kind: "consensus-ballot", commitSha: sha("3"),
      path: `.code-reviews/issue-1/consensus-ballot-${agent}-round-1.json`
    }));
    const action = order({
      stepId: "R6.revise",
      evidenceId: "revision-pinned",
      requiredPath: `.signals/issue-1/revision-ready-codex-round-${round}.json`,
      round,
      inputs: [input, ...ballots],
      approvedPaths: ["src/product.ts"]
    });
    const artifact = {
      protocolVersion: 1,
      artifact: "revision-ready",
      issue: 1,
      issueSessionId: action.issueSessionId,
      agent: "codex",
      inputSetHash: computeInputSetHash(action.inputs),
      round,
      revisedBranchHead: sha("d"),
      basedOn: [input.commitSha]
    };
    const unrelated = await evaluateEvidence(
      action,
      sha("e"),
      mirror(JSON.stringify(artifact), {
        isAncestor: async (base, tip) => !(base === input.commitSha && tip === artifact.revisedBranchHead)
      })
    );
    expect(unrelated.outstanding.join(" ")).toContain("does not descend from its exact authorized input pin");

    const escaped = await evaluateEvidence(
      action,
      sha("e"),
      mirror(JSON.stringify(artifact), { changedPaths: async () => ["docs/unapproved.md"] })
    );
    expect(escaped.outstanding.join(" ")).toContain("outside the approved file map");

    const postPin = await evaluateEvidence(
      action,
      sha("e"),
      mirror(JSON.stringify(artifact), {
        changedPaths: async () => ["src/product.ts"],
        validatePhasePin: async () => ({ ok: false, reason: "post-pin-implementation-change", details: "post-pin product change" })
      })
    );
    expect(postPin.outstanding).toContain("post-pin product change");

    expect(
      await evaluateEvidence(
        action,
        sha("e"),
        mirror(JSON.stringify(artifact), {
          isAncestor: async (base) => base !== sha("3"),
          changedPaths: async () => ["src/product.ts"]
        })
      )
    ).toMatchObject({ status: "satisfied", productPin: artifact.revisedBranchHead });
    if (ballots.length > 0) {
      const extraParent = await evaluateEvidence(action, sha("e"), mirror(JSON.stringify({
        ...artifact, basedOn: [input.commitSha, ballots[0]!.commitSha]
      })));
      expect(extraParent.status).toBe("rejected");
      expect(extraParent.outstanding).toContain("revision basedOn pins do not equal bound inputs");
      expect(extraParent.outstanding).not.toContain("revision must be based on exactly one authorized product pin");
    }
  });
});


describe("final review evidence", () => {
  const reviewOrder = order({ stepId: "R6.final-review", evidenceId: "final-review-published", round: 1,
    requiredPath: ".code-reviews/issue-1/final-review-codex-round-1.md",
    inputs: [{ kind: "review-target", agent: "claude", commitSha: sha("2"), path: "." }] });
  const entry = (id: string, severity = "blocking", failure = "A replay loses the record.") =>
    `### ${id}\n\nSeverity: ${severity}\nLocation: src/product.ts:12\nRule: Every record survives a replay.\nFailure: ${failure}\n\n`;
  const document = (findings: string, outcome = "blockers found", reviewed = sha("2")) =>
    `Action: ${reviewOrder.actionId}\nRound: 1\nInput set hash: ${computeInputSetHash(reviewOrder.inputs)}\nReviewed commit: ${reviewed}\n\n` +
    `## Findings\n\n${findings}\n## Verdict\n\nOutcome: ${outcome}\nThe replay path needs work.\n`;
  const reviewed = (body: string) => evaluateEvidence(reviewOrder, sha("e"), mirror(body));

  it("accepts a complete review of the exact commit and rejects anything it cannot place", async () => {
    const accepted = await reviewed(document(entry("B1", "blocking", "A replay loses the record:\n\n```ts\n## not a heading\n```") + entry("M1", "minor")));
    expect(accepted).toMatchObject({ status: "satisfied", finalReview: { reviewedSha: sha("2"),
      findings: [{ id: "B1", severity: "blocking", path: "src/product.ts", line: 12 }, { id: "M1", severity: "minor" }] } });
    for (const outcome of ["no blockers", "`no blockers`", "`No blockers`."]) {
      expect((await reviewed(document("None\n", outcome))).finalReview?.findings, outcome).toEqual([]);
    }
    const long = "x".repeat(FINAL_REVIEW_TEXT_MAX_UTF16 + 1);
    for (const [body, problem] of [
      [document(entry("B1"), "blockers found", sha("3")), "Reviewed commit must be"],
      [document(entry("B1"), "no blockers"), "contradicts"],
      [document("None\n"), "contradicts"],
      [document(""), "must list each finding or say None"],
      [document(`None\n\n${entry("B1")}`), "says None but also lists"],
      [document(entry("B1") + entry("B1", "minor")), "unique"],
      [document(entry("B1", "major")), "Severity must be"],
      [document(entry("B1", "blocking", "TBD")), "concrete explanation"],
      [document(entry("B1", "blocking", long)), "finding B1: failure"],
      [document(entry("B1").replace("src/product.ts:12", "src/product.ts")), "Location must be"],
      [document(entry("B1").replace(/^Rule:.*\n/m, "")), "once each, in that order"],
      [document(`Also check this.\n\n${entry("B1")}`), "unrecognized text"],
      [document(Array.from({ length: 51 }, (_, index) => entry(`B${index}`)).join("")), "at most 50"]
    ] as const) {
      const result = await reviewed(body);
      expect(result.status, problem).toBe("rejected");
      expect(result.outstanding.join("\n")).toContain(problem);
    }
  });

  it("accepts one product line that answers every finding, and rejects false, missing or stale answers", async () => {
    const finding = (id: string, severity: "blocking" | "minor") => ({ id, severity, path: "src/product.ts", line: 12, rule: "Rule.", failure: "Failure." });
    const action = order({ stepId: "R6.final-fix", evidenceId: "final-fix-pinned", round: 1, requiredPath: ".signals/issue-1/final-fix-ready-codex-round-1.json",
      inputs: [{ kind: "final-review", agent: "claude", commitSha: sha("3"), path: ".code-reviews/issue-1/final-review-claude-round-1.md" },
        { kind: "prior-revision", agent: "codex", commitSha: sha("2"), path: ".signals/issue-1/revision-ready-codex-round-1.json" }],
      approvedPaths: ["src/product.ts"], scopeHash: "a".repeat(64), reviewFindings: [finding("B1", "blocking"), finding("M1", "minor")] });
    const answers = (b1: string, m1: string) => [{ id: "B1", disposition: b1, explanation: "Records are kept now." },
      { id: "M1", disposition: m1, explanation: "The name is the public API." }];
    const signal = { protocolVersion: 1, issue: 1, issueSessionId: action.issueSessionId, agent: "codex", artifact: "final-fix-ready",
      actionId: action.actionId, inputSetHash: computeInputSetHash(action.inputs), scopeHash: action.scopeHash, round: 1,
      revisedBranchHead: sha("d"), basedOn: [sha("2")], reviewSubmissionSha: sha("3"), dispositions: answers("fixed", "rejected") };
    const check = (patch: object = {}, overrides: Partial<EvidenceMirror> = {}) =>
      evaluateEvidence(action, sha("e"), mirror(JSON.stringify({ ...signal, ...patch }), overrides));
    expect(await check()).toMatchObject({ status: "satisfied", productPin: sha("d"),
      finalFix: { parentSha: sha("2"), reviewSubmissionSha: sha("3"), dispositions: signal.dispositions } });
    const none = { changedPaths: async () => [".signals/issue-1/revision-ready-codex-round-1.json"] };
    expect((await check({ revisedBranchHead: sha("2"), dispositions: answers("rejected", "rejected") }, none)).status).toBe("satisfied");
    for (const [patch, problem, overrides] of [
      [{ dispositions: signal.dispositions.slice(0, 1) }, "missing: M1"],
      [{ dispositions: [...signal.dispositions, { id: "B9", disposition: "fixed", explanation: "Done." }] }, "no finding named: B9"],
      [{ dispositions: [signal.dispositions[0], signal.dispositions[0]] }, "unique"],
      [{ dispositions: [{ ...signal.dispositions[0], explanation: " " }, signal.dispositions[1]] }, "explanation"],
      [{}, "marked fixed but the product has not changed", none],
      [{ dispositions: answers("rejected", "rejected") }, "must stay at the reviewed commit"],
      [{ reviewSubmissionSha: sha("4") }, "must cite the bound review"],
      [{ actionId: "10000000-0000-4000-8000-000000000001" }, "does not match the current action"],
      [{ round: 2 }, "round must be 1"],
      [{ basedOn: [sha("9")] }, "basedOn"],
      [{ scopeHash: "b".repeat(64) }, "scopeHash"],
      [{}, "does not descend", { isAncestor: async (base: string) => base !== sha("2") }],
      [{}, "outside the approved file map: src/other.ts", { changedPaths: async () => ["src/other.ts"] }]
    ] as [object, string, Partial<EvidenceMirror>?][]) {
      const result = await check(patch, overrides);
      expect(result.status, problem).toBe("rejected");
      expect(result.outstanding.join("\n")).toContain(problem);
    }
  });
});

describe("follow-up filing receipts", () => {
  it("binds a receipt to this action, published ballot set and exact revision", async () => {
    const action = order({ stepId: "R6.follow-up", evidenceId: "follow-up-published", round: 3,
      requiredPath: ".signals/issue-1/follow-up-ready-codex-round-3.json",
      inputs: [
        { agent: "claude", kind: "revision", commitSha: sha("c"), path: ".signals/issue-1/revision.json" },
        { agent: "codex", kind: "consensus-ballot", commitSha: sha("d"), path: ".code-reviews/issue-1/ballot.json" }
      ] });
    const receipt = { protocolVersion: 1, issue: 1, issueSessionId: action.issueSessionId, agent: "codex",
      artifact: "follow-up-ready", actionId: action.actionId, inputSetHash: computeInputSetHash(action.inputs),
      round: 3, revisionCommitSha: sha("c"), followUpIssueUrl: "https://github.com/acme/app/issues/2" };
    expect(await evaluateEvidence(action, sha("f"), mirror(JSON.stringify(receipt))))
      .toMatchObject({ status: "satisfied", followUpRequest: receipt });
    for (const patch of [{ actionId: "10000000-0000-4000-8000-000000000001" }, { inputSetHash: "a".repeat(64) },
      { issue: 2 }, { agent: "claude" }, { round: 2 }, { revisionCommitSha: sha("b") }, { issueSessionId: "old-session" }]) {
      expect((await evaluateEvidence(action, sha("f"), mirror(JSON.stringify({ ...receipt, ...patch })))).status).toBe("rejected");
    }
  });
});

it.each(["R4.implement", "R6.revise"] as const)("binds additive check proposals to exact code in %s", async (stepId) => {
  const input = { kind: "implementation", agent: "codex", commitSha: sha("b"), path: ".signals/issue-1/implementation-ready-codex.json" };
  const action = order({ stepId, evidenceId: stepId === "R4.implement" ? "implementation-pinned" : "revision-pinned", inputs: [input], round: stepId === "R6.revise" ? 1 : null, approvedPaths: ["src/product.ts"], requiredChecks: [{ name: "existing", argv: ["old"] }] });
  const checkProposal = { implementationCommitSha: sha("d"), commands: [{ name: "native", argv: ["sh", "scripts/check.sh"] }], entryPointPaths: ["scripts/check.sh"], description: "Native tests" };
  const signal = { protocolVersion: 1, issue: 1, agent: "codex", issueSessionId: action.issueSessionId, inputSetHash: computeInputSetHash(action.inputs), checkProposal,
    ...(stepId === "R4.implement" ? { artifact: "implementation-ready", implementationCommitSha: sha("d"), approvedPaths: action.approvedPaths } : { artifact: "revision-ready", revisedBranchHead: sha("d"), basedOn: [sha("b")], round: 1 }) };
  const check = (proposal: typeof checkProposal, regular = true) => evaluateEvidence(action, sha("e"), mirror(JSON.stringify({ ...signal, checkProposal: proposal }), {
    readBlob: async (pin, path, options) => {
      if (proposal.entryPointPaths.includes(path)) {
        expect(pin).toBe(sha("d"));
        expect(options).toEqual({ regularFileOnly: true });
        return regular ? "exit 0" : null;
      }
      return JSON.stringify({ ...signal, checkProposal: proposal });
    }
  }));
  expect(await check(checkProposal)).toMatchObject({ status: "satisfied", checkProposal });
  expect((await check({ ...checkProposal, implementationCommitSha: sha("c") })).status).toBe("rejected");
  expect((await check(checkProposal, false)).status).toBe("rejected");
  for (const path of ["scripts", "check-link"]) {
    expect((await check({ ...checkProposal, entryPointPaths: [path] }, false)).status).toBe("rejected");
  }
  for (const path of [".ci/test.sh", ".github/scripts/check.sh"]) {
    expect((await check({ ...checkProposal, entryPointPaths: [path] })).status).toBe("satisfied");
  }
  expect((await check({ ...checkProposal, entryPointPaths: [".signals/issue-1/ready.json"] })).status).toBe("rejected");
  expect((await check({ ...checkProposal, commands: [{ name: "existing", argv: ["replacement"] }] })).status).toBe("rejected");
});

describe("weighted comparison evidence", () => {
  const candidate = (agent: string, pin: string) =>
    ({ agent, commitSha: sha(pin), path: `.signals/issue-1/implementation-ready-${agent}.json`, kind: "implementation" });
  const documents = [
    { agent: "codex", commitSha: sha("4"), path: ".plans/issue-1/plan.md", kind: "selected-plan" },
    { agent: "claude", commitSha: sha("5"), path: ".signals/issue-1/implementation-ready-claude.json", kind: "approved-amendment-request" },
    ...["claude", "codex"].map((agent) =>
      ({ agent, commitSha: sha("6"), path: `.plans/issue-1/amendment-ballot-${agent}-1.json`, kind: "amendment-approval" })),
    { agent: "cursor", commitSha: sha("7"), path: ".signals/issue-1/implementation-ready-cursor.json", kind: "check-proposal" }
  ];
  const action = order({
    stepId: "R5.compare", evidenceId: "comparison-published", requiredPath: ".code-reviews/issue-1/comparison.md",
    inputs: [candidate("codex", "1"), candidate("claude", "2"), candidate("cursor", "3"), ...documents],
    candidateResults: [{ agent: "codex", commitSha: sha("1"), results: [{ name: "lint", argv: ["lint"], exitCode: 0 }] }]
  });
  const row = (agent: string, pin: string, ...cells: string[]) => comparisonRow([agent, `\`${sha(pin)}\``, ...cells]);
  const codexRow = row("codex", "1", "3", "4", "3", "2", "4", "4", "80", "0", "80", "none");
  const claudeRow = row("claude", "2", "3", "4", "3", "unknown", "4", "4", "72.5", "15", "87.5", "none");
  const cursorRow = row("cursor", "3", "4", "4", "1", "4", "4", "4", "88.75", "0", "88.75", "Regression");
  const table = [COMPARISON_HEADER, COMPARISON_SEPARATOR, codexRow, claudeRow, cursorRow].join("\n");
  const repair = "  Repair: Keep the previous record until the replacement succeeds.\n";
  const notes = `- codex / Correctness / observed: src/parse.ts:12
  Finding: Empty input must be rejected. It returns zero.
- codex / Regression / risk: requirement keep the old flag
  Finding: The alias may be dropped.
- codex / Test quality / observed: check lint exit 0
  Finding: No recorded check exercises the
    failing boundary.
- claude / Correctness / observed: \`src/a b.ts:4-9\`
  Finding: Rounding is wrong at the limit.
- claude / Regression / risk: src/b.ts:7
  Finding: Startup order changes.
- claude / Test quality / unknown: no result for the macOS suite
  Resolve: Run that suite at this pin.
- cursor / Regression / critical: repro printf x | consumer || echo lost: 1
  Finding: Recovery must keep the last good record. A failed write deletes it.
${repair}`;
  const citations = documents.map((input) => `- ${input.kind}: ${input.commitSha}`).join("\n");
  // Every pin stays in prose, so the former substring check would accept each broken report.
  const report = `## Comparison\n\nPins ${["1", "2", "3"].map(sha).join(" ")}\n\n${table}\n\n${citations}\n\n### Evidence\n\n${notes}`;
  const evaluate = (blob: string, target = action) => evaluateEvidence(target, sha("c"), mirror(blob));
  const replaced = (from: string, to: string): string => {
    expect(report.split(from), from).toHaveLength(2);
    return report.replace(from, () => to);
  };

  it.each<readonly [string, string]>([
    ["complete, incomplete and blocked candidates", report],
    ["a top-level heading with nested notes", report.replace("## Comparison", "# Comparison")],
    ["the alternate heading with sibling notes", report.replace("## Comparison", "## Findings").replace("### Evidence", "## Evidence")],
    ["CRLF line endings", report.replaceAll("\n", "\r\n")],
    ["an unrelated table, ordinary bullets and a fenced example",
      `${report}\n- src / test / docs: all updated\n\n| Agent | Pin | Finding |\n|---|---|---|\n| codex | ${sha("1")} | Slow |\n\n~~~\n${table}\n~~~\n`],
    ["an unrecorded check", report.replace("check lint exit 0", "check focused exit 1")],
    ["a matching recorded check", report.replace("check lint exit 0", "recorded-check lint exit 0")],
    ...["Makefile:12", "`src/parse.ts:12`", "src/parse.ts:12-20", "src/parse.ts:12, src/print.ts:4"].map((source) =>
      [`the source ${source}`, report.replace("src/parse.ts:12", source)] as const),
    ["a findings table with a pin and a count", `${report}\n| File | Pin | Retried writes |\n|---|---|---|\n| src/save.ts | ${sha("1")} | 3 |\n`],
    ["redundant trailing zeros", report.replace("| 88.75 | 0 | 88.75 |", "| 88.750 | 0 | 88.7500 |")],
    ["an independent run that differs from the record", report.replace("check lint exit 0", "repro pnpm lint exits 1")]
  ])("accepts %s", async (_name, blob) => {
    expect((await evaluate(blob)).outstanding).toEqual([]);
  });

  it("accepts check citations without recorded results and all-unknown or shared-pin candidates", async () => {
    expect((await evaluate(report, { ...action, candidateResults: undefined })).outstanding).toEqual([]);
    const shared = { ...action, inputs: action.inputs.map((input) => input.agent === "claude" && input.kind === "implementation"
      ? { ...input, commitSha: sha("1") } : input) };
    const names = ["Correctness", "Coverage", "Regression", "Test quality", "Simplicity", "Scope"];
    const blob = report.replace(claudeRow, row("claude", "1", ...names.map(() => "unknown"), "0", "100", "100", "none"))
      .replace(/- claude \/[\s\S]*(?=- cursor \/)/, names.map((name) =>
        `- claude / ${name} / unknown: the pin does not build here\n  Resolve: Build it on Linux.\n`).join(""));
    expect((await evaluate(blob, shared)).outstanding).toEqual([]);
  });

  it.each([
    ["a bare pin list", () => report.replace(table, ""), "exactly one rating table"],
    ["a fenced table", () => report.replace(table, `\`\`\`\n${table}\n\`\`\``), "exactly one rating table"],
    ["a second table", () => `${report}\n${table}\n`, "exactly one rating table"],
    ["an altered weight", () => replaced("Correctness 35", "Correctness 40"), "exactly one rating table"],
    ["an extra column", () => replaced("| Critical |", "| Critical | Choice |"), "exactly one rating table"],
    ["a missing separator", () => replaced(`${COMPARISON_SEPARATOR}\n`, ""), "separator row"],
    ["an omitted self row", () => replaced(`${codexRow}\n`, ""), `no row for codex at ${sha("1")}`],
    ["a duplicate row", () => replaced(codexRow, `${codexRow}\n${codexRow}`), "row 2 repeats codex"],
    ["an unbound row", () => replaced(codexRow, `${codexRow}\n${codexRow.replace("codex", "ghost")}`), "row 2 does not name a bound"],
    ["a swapped pin", () => replaced(codexRow, codexRow.replace(sha("1"), sha("2"))), "row 1 does not name a bound"],
    ["a detached row", () => replaced(claudeRow, `\n${claudeRow}`), "must be contiguous"],
    ["a detached duplicate", () => `${report}\n${codexRow}\n`, "must be contiguous"],
    ["a detached unbound row", () => `${report}\n${codexRow.replace("codex", "ghost")}\n`, "must be contiguous"],
    ["a short row", () => replaced(codexRow, codexRow.replace(" none |", "")), "row 1 must have 12 cells"],
    ...["5", "3.5", "-1", "", "N/A", "<rating>"].map((rating) => [`rating "${rating}"`,
      () => replaced(codexRow, codexRow.replace("| 3 |", `| ${rating} |`)), "codex / Correctness must be 0, 1, 2, 3, 4 or unknown"] as const),
    ["wrong Earned", () => replaced(codexRow, codexRow.replace("| 80 | 0", "| 81 | 0")), "codex / Earned must be 80"],
    ["a partly numeric total", () => replaced(codexRow, codexRow.replace("| 80 | 0", "| 80pts | 0")), "codex / Earned must be 80"],
    ["an excess fraction", () => replaced(cursorRow, cursorRow.replace("| 88.75 |", "| 88.750000000000001 |")), "cursor / Earned must be 88.75"],
    ["wrong Unknown", () => replaced(claudeRow, claudeRow.replace("| 15 |", "| 0 |")), "claude / Unknown must be 15"],
    ["wrong Max", () => replaced(claudeRow, claudeRow.replace("| 87.5 |", "| 72.5 |")), "claude / Max must be 87.5"],
    ["an unsupported deduction", () => replaced("- codex / Correctness / observed", "- codex / Scope / observed"), "codex / Correctness is below 4"],
    ["an inferred zero", () => replaced(codexRow, codexRow.replace("| 3 | 2 |", "| 0 | 2 |")), "codex / Regression is 0"],
    ["an unknown without its note", () => replaced("claude / Test quality / unknown: no", "claude / Test quality / risk: requirement no"), "claude / Test quality is unknown"],
    ["an unknown note on a numeric rating", () => `${report}- codex / Scope / unknown: no diff\n  Resolve: Read it.\n`, "codex / Scope has an unknown note but a numeric rating"],
    ...["observed", "risk"].map((kind) => [`a conflicting ${kind} note on an unknown`,
      () => `${report}- claude / Test quality / ${kind}: test/a.test.ts:1\n  Finding: Passed locally.\n`, "claude / Test quality is unknown and takes only"] as const),
    ["an unbound note", () => replaced("- codex / Correctness", "- ghost / Correctness"), "evidence note 1 must start"],
    ["an unlisted criterion", () => replaced("- codex / Correctness", "- codex / Speed"), "evidence note 1 must start"],
    ["an unlisted kind", () => replaced("codex / Correctness / observed", "codex / Correctness / seen"), "evidence note 1 must start"],
    ...["looks wrong", "looks:12", "foo:1 anything", "<path>:12", "src/<file>.ts:12", "src/parse.ts:0", "src/parse.ts:20-10"].map((source) =>
      [`the source ${source}`, () => replaced("src/parse.ts:12", source), "codex / Correctness / observed needs a source"] as const),
    ["a placeholder blocker source", () => replaced("repro printf x | consumer || echo lost: 1", "<path>:42"), "cursor / Regression / critical needs a source"],
    ["a Resolve line on a finding", () => replaced("  Finding: Startup order changes.\n", "  Finding: Startup order changes.\n  Resolve: Run it.\n"), "claude / Regression / risk does not take a `Resolve:`"],
    ["a Repair line on an unknown", () => replaced("  Resolve: Run that suite at this pin.\n", "  Resolve: Run that suite at this pin.\n  Repair: Fix it.\n"), "claude / Test quality / unknown does not take a `Repair:`"],
    ["a conflicting second repair", () => replaced(repair, `${repair}  Repair: Delete the old record.\n`), "cursor / Regression / critical repeats a labeled line"],
    ["a placeholder finding", () => replaced("Empty input must be rejected. It returns zero.", "TBD"), "completed, indented `Finding:`"],
    ["an unresolved unknown", () => replaced("  Resolve: Run that suite at this pin.\n", ""), "completed, indented `Resolve:`"],
    ["a fenced note", () => replaced(notes, `\`\`\`\n${notes}\`\`\`\n`), "codex needs at least one evidence note"],
    ["a blocker without its repair", () => replaced(repair, ""), "cursor / Regression / critical needs a completed, indented `Repair:`"],
    ["an unflagged blocker", () => replaced(cursorRow, cursorRow.replace("| Regression |", "| none |")), "cursor / Critical must be none or"],
    ["a flag without a blocker", () => replaced(codexRow, codexRow.replace("| none |", "| Correctness |")), "codex / Critical must be none or"],
    ["a blocker with full credit", () => replaced(cursorRow, cursorRow.replace("| 1 |", "| 4 |").replaceAll("88.75", "100")), "needs a numeric rating below 4"],
    ["a contradicted check", () => replaced("check lint exit 0", "check lint exit 1"), "contradicts the exit code"],
    ["an unsupported recorded claim", () => replaced("check lint exit 0", "recorded-check focused exit 0"), "does not match a coordinator result"],
    ...documents.filter((input) => input.agent !== "claude" || input.kind !== "amendment-approval").map((input) => [`an uncited ${input.kind}`,
      () => report.replaceAll(input.commitSha, "omitted"), `does not cite bound ${input.kind} commit ${input.commitSha}`] as const),
    ["a plan citation with an extra digit", () => replaced(`selected-plan: ${sha("4")}`, `selected-plan: ${sha("4")}8`), `does not cite bound selected-plan commit ${sha("4")}`]
  ] as const)("rejects %s", async (_name, build, message) => {
    const result = await evaluate(build());
    expect(result.status).toBe("rejected");
    expect(result.outstanding.join("\n")).toContain(message);
    expect(findAgentLanguageViolations(result.outstanding.join("\n"))).toEqual([]);
  });

  it("reports a missing document once, without calling it an implementation", async () => {
    const result = await evaluate(report.replaceAll(sha("6"), "omitted"));
    expect(result.outstanding).toEqual([`comparison does not cite bound amendment-approval commit ${sha("6")}; cite it outside the table`]);
  });
});
