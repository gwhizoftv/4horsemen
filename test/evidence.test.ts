import { describe, expect, it } from "vitest";
import { findAgentLanguageViolations } from "../src/agentLanguage.js";
import {
  COMPARISON_TABLE_HEADER,
  COMPARISON_TABLE_SEPARATOR,
  computeInputSetHash,
  evaluateEvidence,
  extractApprovedPaths,
  isFileMapPath,
  type EvidenceMirror
} from "../src/evidence.js";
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

  it("validates weighted comparison rubrics, headings, pipes, checks, and auxiliary citations", async () => {
    const claudePin = sha("1");
    const codexPin = sha("2");
    const cursorPin = sha("3");
    const planSha = sha("4");
    const amendReqSha = sha("5");
    const amendBallotSha = sha("6");
    const proposalSha = sha("7");
    const baseInputs = [
      { agent: "claude", commitSha: claudePin, path: ".signals/issue-1/implementation-ready-claude.json", kind: "implementation" },
      { agent: "codex", commitSha: codexPin, path: ".signals/issue-1/implementation-ready-codex.json", kind: "implementation" },
      { agent: "cursor", commitSha: cursorPin, path: ".signals/issue-1/implementation-ready-cursor.json", kind: "implementation" },
      { agent: "codex", commitSha: planSha, path: ".plans/issue-1/plan.md", kind: "selected-plan" },
      { agent: "codex", commitSha: amendReqSha, path: ".signals/issue-1/implementation-ready-codex.json", kind: "approved-amendment-request" },
      { agent: "claude", commitSha: amendBallotSha, path: ".plans/issue-1/amendment-ballot-claude-1.json", kind: "amendment-approval" },
      { agent: "codex", commitSha: amendBallotSha, path: ".plans/issue-1/amendment-ballot-codex-1.json", kind: "amendment-approval" },
      { agent: "claude", commitSha: proposalSha, path: ".signals/issue-1/implementation-ready-claude.json", kind: "check-proposal" }
    ];
    const compareOrder = (overrides: Partial<InternalOrder> = {}) => order({
      stepId: "R5.compare",
      evidenceId: "comparison-published",
      requiredPath: ".code-reviews/issue-1/comparison.md",
      inputs: baseInputs,
      candidateResults: [
        { agent: "cursor", commitSha: cursorPin, results: [{ name: "lint", argv: ["pnpm", "lint"], exitCode: 0 }] },
        { agent: "claude", commitSha: claudePin, results: [{ name: "lint", argv: ["pnpm", "lint"], exitCode: 0 }] }
      ],
      ...overrides
    });
    const valid = [
      "## Comparison",
      "",
      `Supporting docs: plan \`${planSha}\`, amendment \`${amendReqSha}\`, approval \`${amendBallotSha}\`, proposal \`${proposalSha}\`.`,
      "",
      COMPARISON_TABLE_HEADER,
      COMPARISON_TABLE_SEPARATOR,
      `| claude | \`${claudePin}\` | 4 | 4 | 1 | 4 | 4 | 4 | 88.75 | 0 | 88.75 | Regression |`,
      `| codex | \`${codexPin}\` | 3 | 4 | 3 | unknown | 4 | 4 | 72.5 | 15 | 87.5 | none |`,
      `| cursor | \`${cursorPin}\` | 3 | 4 | 3 | 2 | 4 | 4 | 80 | 0 | 80 | none |`,
      "",
      "| File | Observation |",
      "| --- | --- |",
      "| src/product.ts | Unrelated findings table does not count as a second rubric. |",
      "",
      "### Evidence",
      "",
      "- claude / Regression / critical: repro producer | consumer || true",
      "  Finding: Recovery deletes the prior record when a write fails.",
      "  Repair: Retain the prior record until the replacement succeeds.",
      "- claude / Correctness / observed: recorded-check lint exit 0",
      "  Finding: Passes coordinator lint check and handles valid inputs.",
      "- codex / Correctness / observed: src/product.ts:12",
      "  Finding: Minor boundary mismatch on empty input.",
      "- codex / Regression / risk: src/product.ts:24-30",
      "  Finding: Inferred risk on retry ordering when state reloads.",
      "- codex / Test quality / unknown: no test run recorded for retry path",
      "  Resolve: Run focused retry tests against the codex worktree.",
      "- cursor / Correctness / observed: requirement issue #1 empty-input handling",
      "  Finding: Minor wording gap on empty input diagnostic.",
      "- cursor / Regression / risk: check lint exit 0",
      "  Finding: Lint passes; inferred risk on concurrent write.",
      "- cursor / Test quality / observed: test/product.test.ts:18",
      "  Finding: Mock passes for both right and wrong outputs."
    ].join("\n");

    expect(await evaluateEvidence(compareOrder(), sha("c"), mirror(valid))).toMatchObject({ status: "satisfied" });
    expect(await evaluateEvidence(compareOrder(), sha("c"), mirror(valid.replaceAll("\n", "\r\n")))).toMatchObject({ status: "satisfied" });
    expect(await evaluateEvidence(compareOrder(), sha("c"), mirror(valid.replace("## Comparison", "# Comparison")))).toMatchObject({ status: "satisfied" });
    expect(
      await evaluateEvidence(compareOrder(), sha("c"), mirror(valid.replace("## Comparison", "## Findings").replace("### Evidence", "## Evidence")))
    ).toMatchObject({ status: "satisfied" });

    // Two agents sharing one pin, an all-unknown row, and a 0 rating covered by one critical note.
    const sharedPin = sha("9");
    const sharedOrder = compareOrder({
      inputs: [
        { agent: "claude", commitSha: sharedPin, path: ".signals/issue-1/implementation-ready-claude.json", kind: "implementation" },
        { agent: "codex", commitSha: sharedPin, path: ".signals/issue-1/implementation-ready-codex.json", kind: "implementation" }
      ],
      candidateResults: undefined
    });
    const sharedDoc = [
      "## Comparison",
      "",
      COMPARISON_TABLE_HEADER,
      COMPARISON_TABLE_SEPARATOR,
      `| claude | \`${sharedPin}\` | 0 | 4 | 4 | 4 | 4 | 4 | 65 | 0 | 65 | Correctness |`,
      `| codex | \`${sharedPin}\` | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 100 | 100 | none |`,
      "",
      "- claude / Correctness / critical: check local-unit exit 1",
      "  Finding: Fails primary behavior check on valid input.",
      "  Repair: Return the parsed value instead of null.",
      "- codex / Correctness / unknown: worktree unreadable",
      "  Resolve: Inspect worktree and run unit tests.",
      "- codex / Coverage / unknown: worktree unreadable",
      "  Resolve: Compare implementation against the approved plan.",
      "- codex / Regression / unknown: worktree unreadable",
      "  Resolve: Check callers of the changed helper.",
      "- codex / Test quality / unknown: worktree unreadable",
      "  Resolve: Inspect new test assertions.",
      "- codex / Simplicity / unknown: worktree unreadable",
      "  Resolve: Review control flow in changed files.",
      "- codex / Scope / unknown: worktree unreadable",
      "  Resolve: Verify changed paths against the file map."
    ].join("\n");
    expect(await evaluateEvidence(sharedOrder, sha("c"), mirror(sharedDoc))).toMatchObject({ status: "satisfied" });

    // Independent focused reproduction is accepted even when a recorded check of the same name passed.
    const withIndependentRepro = valid.replace(
      "- claude / Correctness / observed: recorded-check lint exit 0",
      "- claude / Correctness / observed: repro lint failed on strict local fixture"
    );
    expect(await evaluateEvidence(compareOrder(), sha("c"), mirror(withIndependentRepro))).toMatchObject({ status: "satisfied" });

    // Unrelated local check name is accepted when candidateResults lacks that check name.
    const withUnrelatedCheck = valid.replace(
      "- cursor / Regression / risk: check lint exit 0",
      "- cursor / Regression / risk: check custom-focused exit 1"
    );
    expect(await evaluateEvidence(compareOrder(), sha("c"), mirror(withUnrelatedCheck))).toMatchObject({ status: "satisfied" });

    // Local mode (candidateResults absent) accepts check citations and rejects recorded-check claims.
    const localDoc = valid.replace("recorded-check lint exit 0", "check lint exit 0");
    expect(await evaluateEvidence(compareOrder({ candidateResults: undefined }), sha("c"), mirror(localDoc))).toMatchObject({ status: "satisfied" });
    const unrecordedResult = await evaluateEvidence(compareOrder({ candidateResults: undefined }), sha("c"), mirror(valid));
    expect(unrecordedResult.status).toBe("rejected");
    expect(unrecordedResult.outstanding.join(" ")).toContain("unrecorded coordinator check");
    expect(findAgentLanguageViolations(unrecordedResult.outstanding.join("\n"))).toEqual([]);

    const mutations: readonly [string, string, RegExp][] = [
      ["bare pin list", `## Comparison\n${[claudePin, codexPin, cursorPin, planSha, amendReqSha, amendBallotSha, proposalSha].join("\n")}\n`, /missing the required rubric table/],
      ["fenced table only", `## Comparison\n${[claudePin, codexPin, cursorPin, planSha, amendReqSha, amendBallotSha, proposalSha].join("\n")}\n\`\`\`md\n${valid}\n\`\`\`\n`, /missing the required rubric table/],
      ["tilde-fenced heading and table", `~~~\n${valid}\n~~~\n`, /missing a Comparison or Findings section/],
      ["fenced notes only", valid.replace("### Evidence\n\n", "### Evidence\n\n```md\n") + "\n```\n", /missing an evidence note/],
      ["altered header weight", valid.replace("Correctness 35", "Correctness 40"), /rubric table header must be exactly/],
      ["extra Choice column", valid.replace("| Critical |", "| Critical | Choice |").replace("| --- |", "| --- | --- |"), /rubric table header must be exactly/],
      ["duplicate rubric table", `${valid}\n\n${COMPARISON_TABLE_HEADER}\n${COMPARISON_TABLE_SEPARATOR}\n| claude | \`${claudePin}\` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |\n`, /exactly one rubric table/],
      ["missing self row with pin still in prose", valid.replace(`| codex | \`${codexPin}\` | 3 | 4 | 3 | unknown | 4 | 4 | 72.5 | 15 | 87.5 | none |\n`, "") + `\nProse pin ${codexPin}\n`, /missing candidate row for codex/],
      ["duplicate candidate row", valid.replace(`| cursor | \`${cursorPin}\` | 3 | 4 | 3 | 2 | 4 | 4 | 80 | 0 | 80 | none |`, `| codex | \`${codexPin}\` | 3 | 4 | 3 | unknown | 4 | 4 | 72.5 | 15 | 87.5 | none |`) + `\n${cursorPin}\n`, /duplicates candidate codex/],
      ["unbound adversarial candidate row", valid.replace(`| cursor | \`${cursorPin}\``, `| R5.compare | \`${cursorPin}\``), /unbound candidate/],
      ["swapped candidate pins", valid.replace(`| claude | \`${claudePin}\``, `| claude | \`${codexPin}\``).replace(`| codex | \`${codexPin}\``, `| codex | \`${claudePin}\``), /must cite pin/],
      ["short pin", valid.replace(`| claude | \`${claudePin}\``, `| claude | \`${claudePin.slice(0, 8)}\``) + `\n${claudePin}\n`, /must cite pin/],
      ["rating out of range", valid.replace("| 3 | 4 | 3 | 2 | 4 | 4 |", "| 5 | 4 | 3 | 2 | 4 | 4 |"), /rubric rating for cursor Correctness must be 0, 1, 2, 3, 4, or unknown/],
      ["non-integer rating", valid.replace("| 3 | 4 | 3 | 2 | 4 | 4 |", "| 3.5 | 4 | 3 | 2 | 4 | 4 |"), /rubric rating for cursor Correctness must be 0, 1, 2, 3, 4, or unknown/],
      ["placeholder rating", valid.replace("| 3 | 4 | 3 | 2 | 4 | 4 |", "| <0-4 or unknown> | 4 | 3 | 2 | 4 | 4 |"), /rubric rating for cursor Correctness must be 0, 1, 2, 3, 4, or unknown/],
      ["wrong Earned", valid.replace("| 80 | 0 | 80 |", "| 81 | 0 | 80 |"), /Earned for cursor must be 80/],
      ["unattainable 68 Earned", valid.replace("| 72.5 | 15 | 87.5 |", "| 68 | 15 | 83 |"), /Earned for codex must be 72\.5/],
      ["wrong Unknown", valid.replace("| 72.5 | 15 | 87.5 |", "| 72.5 | 20 | 87.5 |"), /Unknown for codex must be 15/],
      ["wrong Max", valid.replace("| 72.5 | 15 | 87.5 |", "| 72.5 | 15 | 72.5 |"), /Max for codex must be 87\.5/],
      ["non-plain decimal Earned", valid.replace("| 80 | 0 | 80 |", "| 80/100 | 0 | 80 |"), /Earned for cursor must be 80/],
      ["critical on non-deducted cell", valid.replace("| 88.75 | 0 | 88.75 | Regression |", "| 88.75 | 0 | 88.75 | Correctness |"), /must have a deducted numeric rating below 4/],
      ["critical note missing Repair line", valid.replace("  Repair: Retain the prior record until the replacement succeeds.\n", ""), /requires a nonblank Repair:/],
      ["critical flag without critical note", valid.replace("- claude / Regression / critical:", "- claude / Regression / observed:"), /missing a critical evidence note/],
      ["critical note omitted from Critical column", valid.replace("| 88.75 | 0 | 88.75 | Regression |", "| 88.75 | 0 | 88.75 | none |"), /must be listed in the Critical table column/],
      ["missing note for rating 3", valid.replace("- codex / Correctness / observed: src/product.ts:12\n  Finding: Minor boundary mismatch on empty input.\n", ""), /missing an evidence note for codex Correctness \(rating 3\)/],
      ["rating 0 with only risk note", valid.replace("| 3 | 4 | 3 | 2 | 4 | 4 | 80 | 0 | 80 |", "| 3 | 4 | 0 | 2 | 4 | 4 | 68.75 | 0 | 68.75 |"), /rating 0 for cursor Regression requires an observed or critical/],
      ["missing unknown Resolve", valid.replace("  Resolve: Run focused retry tests against the codex worktree.\n", ""), /requires a nonblank Resolve:/],
      ["placeholder Finding", valid.replace("  Finding: Minor boundary mismatch on empty input.", "  Finding: TBD"), /requires a nonblank Finding:/],
      ["placeholder repro source", valid.replace("repro producer | consumer || true", "repro ?"), /specific reproduction/],
      ["unknown note on numeric cell", valid.replace("- codex / Correctness / observed: src/product.ts:12\n  Finding: Minor boundary mismatch on empty input.", "- codex / Correctness / unknown: missing check\n  Resolve: Run unit test."), /table rating is numeric/],
      ["observed note on unknown cell", valid.replace("- codex / Test quality / unknown: no test run recorded for retry path\n  Resolve: Run focused retry tests against the codex worktree.", "- codex / Test quality / observed: test/product.test.ts:1\n  Finding: Observed."), /cannot use observed when the table rating is unknown/],
      ["unbound agent in note", valid + "\n- gate-5 / Correctness / observed: src/product.ts:1\n  Finding: Unbound.\n", /unbound candidate/],
      ["unknown criterion in note", valid + "\n- cursor / Speed / observed: src/product.ts:1\n  Finding: Invalid.\n", /unknown criterion/],
      ["unrecognized note label", valid.replace("  Repair: Retain the prior record until the replacement succeeds.", "  Fix: Retain the prior record."), /unrecognized label/],
      ["contradictory check exit", valid.replace("check lint exit 0", "check lint exit 1"), /contradicts recorded check exit 0/],
      ["contradictory recorded-check exit", valid.replace("recorded-check lint exit 0", "recorded-check lint exit 1"), /contradicts recorded check exit 0/],
      ["omitted selected-plan citation", valid.replace(planSha, ""), new RegExp(`bound selected-plan document ${planSha}`)],
      ["omitted amendment-request citation", valid.replace(amendReqSha, ""), new RegExp(`bound approved-amendment-request document ${amendReqSha}`)],
      ["omitted amendment-approval citation", valid.replace(amendBallotSha, ""), new RegExp(`bound amendment-approval document ${amendBallotSha}`)],
      ["omitted check-proposal citation", valid.replace(proposalSha, ""), new RegExp(`bound check-proposal document ${proposalSha}`)]
    ];

    for (const [label, mutated, pattern] of mutations) {
      const result = await evaluateEvidence(compareOrder(), sha("c"), mirror(mutated));
      expect(result.status, label).toBe("rejected");
      expect(result.outstanding.join("\n"), label).toMatch(pattern);
      expect(findAgentLanguageViolations(result.outstanding.join("\n")), label).toEqual([]);
      if (label.startsWith("omitted ")) {
        expect(result.outstanding.join("\n"), label).not.toContain("implementation pin");
      }
    }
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
