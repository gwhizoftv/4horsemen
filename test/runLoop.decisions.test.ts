import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readAction, writeAction } from "../src/action.js";
import { computeInputSetHash } from "../src/evidence.js";
import { finalReviewOutcome } from "../src/finalReview.js";
import { electionRows } from "../src/electionAnalytics.js";
import * as hash from "../src/hash.js";
import { observeAgentLifecycle, orderAgentAction, readAgentLifecycle, recordAgentReady } from "../src/agentLifecycle.js";
import type { materializeFinalReview } from "../src/materializedInputs.js";
import { BareMirror } from "../src/mirror.js";
import { agentResponsePath, agentRuntimePaths, issueRuntimePaths } from "../src/paths.js";
import {
  buildOrder,
  computeDerivedInputSetHash,
  computeImplementationSelectionDerived,
  computePlanSelectionDerived,
  computeConsensusDerived,
  deriveBoundInputs,
  CoordinatorRunLoop,
  derivedDecisionJournalDetails,
  deterministicWinner,
  resolveApprovedPaths
} from "../src/runLoop.js";
import {
  cursorsStateSchema,
  appendJournal,
  initialCursors,
  mutateCursorsState,
  readAnalyticsRuntime,
  emptyResourceObservation,
  readCursorsState,
  readJournal,
  readStartState,
  setPaused,
  writeCursorsState
} from "../src/state.js";
import { STEP_DEFINITIONS } from "../src/steps.js";
import type { TerminalAdapter } from "../src/terminal.js";
import { TmuxController, WAKE_UP_TEXT, withCursor } from "../src/tmux.js";
import { writeAgentResponse } from "../src/ballotResponse.js";
import { canonicalBallotPath } from "../src/ballotPublication.js";
import { applyOwnerAnswer, dropOwnerAgent, setOwnerPause, skipFinalReview } from "../src/ownerControls.js";
import type { AcceptedResponse, BallotBatch, CursorsState } from "../src/state.js";
import { decide } from "../src/machine.js";
import { followUpKey } from "../src/githubIssue.js";
import { createHash, randomUUID } from "node:crypto";
import { unknownRange } from "./support/plainHistory.js";
import { actionIdFor, fixture } from "./support/runLoopFixture.js";

// These tests decide when a final review may appear; the canary builds its real checkout.
vi.mock("../src/materializedInputs.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/materializedInputs.js")>(),
  materializeFinalReview: async (input: { baselineSha: string }): ReturnType<typeof materializeFinalReview> => ({ inputSetHash: "c".repeat(64), packetDir: "/packet",
    manifestPath: "/packet/manifest.json", entries: [], worktrees: [], omitted: [],
    review: { localPath: "/checkout", issuePath: "/packet/issue.md", baselineSha: input.baselineSha, targetSha: gitShaFixture("revision") } })
}));

const responseDigestFixture = (seed: string): string =>
  createHash("sha256").update(seed, "utf8").digest("hex");
const gitShaFixture = (seed: string): string =>
  createHash("sha256").update(`git:${seed}`, "utf8").digest("hex").slice(0, 40);

const acceptedResponseFixture = (input: {
  stepId: AcceptedResponse["stepId"];
  agent: string;
  round?: number | null;
  choice?: string;
  disposition?: AcceptedResponse["disposition"];
  acceptedAt?: string;
  actionId?: string;
  responseSha256?: string;
  rationale?: string;
  path?: string;
}): AcceptedResponse => {
  const actionId = input.actionId ?? actionIdFor(input.agent);
  return {
    stepId: input.stepId,
    agent: input.agent,
    actionId,
    round: input.round === undefined ? null : input.round,
    responseSha256: input.responseSha256 ?? responseDigestFixture(input.agent),
    rationale: input.rationale ?? "fixture rationale",
    path: input.path ?? `/runtime/accepted-responses/${input.agent}/${actionId}.json`,
    acceptedAt: input.acceptedAt ?? "2026-08-11T12:00:00.000Z",
    ...(input.choice === undefined ? {} : { choice: input.choice }),
    ...(input.disposition === undefined ? {} : { disposition: input.disposition })
  };
};
const publishedBallotBatchFixture = (input: {
  kind: BallotBatch["kind"];
  activeRoster: readonly string[];
  issue?: number;
  round?: number | null;
  commitSha?: string;
  parentSha?: string;
  inputSetHash?: string;
  createdAt?: string;
  status?: BallotBatch["status"];
  batchId?: string;
}): BallotBatch => {
  const now = input.createdAt ?? "2026-08-11T12:00:00.000Z";
  const round = input.round === undefined ? null : input.round;
  return {
    batchId: input.batchId ?? "20000000-0000-4000-8000-000000000001",
    kind: input.kind,
    round,
    inputSetHash: input.inputSetHash ?? responseDigestFixture("batch"),
    activeRoster: [...input.activeRoster],
    responses: input.activeRoster.map((agent) => ({
      agent,
      actionId: actionIdFor(agent),
      responseSha256: responseDigestFixture(agent)
    })),
    paths: input.activeRoster.map((agent) => canonicalBallotPath(input.kind, input.issue ?? 1, agent, round)),
    branch: `issue-${input.issue ?? 1}/coordinator-evidence`,
    parentSha: input.parentSha ?? gitShaFixture("a"),
    commitSha: input.commitSha ?? gitShaFixture("b"),
    status: input.status ?? "published",
    attempts: 1,
    error: null,
    supersedes: null,
    createdAt: now,
    updatedAt: now
  };
};

describe("effectful run loop", () => {
  describe("plurality selection", () => {
    const origin = "https://github.com/example/project.git";
    const now = "2026-08-11T17:00:00.000Z";
    const pair = ["claude", "codex"];
    const trio = [...pair, "cursor"];
    const selectionTick = (paths: ReturnType<typeof issueRuntimePaths>, at?: string) => {
      // After deriving, the same tick prepares a revision order from the fixture's synthetic pins.
      const mirror = new BareMirror(paths.mirror, origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
      return new CoordinatorRunLoop(paths, { tmux: null, mirror, log: () => undefined, now: at ? () => at : undefined }).runTick();
    };
    const permutations = <T,>(xs: T[]): T[][] => xs.length < 2 ? [xs] :
      xs.flatMap((x, i) => permutations(xs.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));

    // Publication always follows the roster, even when the responses arrived in a different order.
    const publication = (state: CursorsState): BallotBatch => {
      const batch = publishedBallotBatchFixture({
        kind: state.issueCursor.stepId === "R3.plan-ballot" ? "plan-ballot-batch" : "comparison-ballot-batch",
        activeRoster: state.activeRoster, issue: state.selectionPolicy?.issue
      });
      batch.responses = state.activeRoster.map((agent) => {
        const { actionId, responseSha256 } = state.acceptedResponses.find((vote) => vote.agent === agent)!;
        return { agent, actionId, responseSha256 };
      });
      return batch;
    };

    const election = (base: CursorsState, stepId: "R3.plan-ballot" | "R5.compare-ballot", choices = base.activeRoster) => {
      const plan = stepId === "R3.plan-ballot";
      const issue = base.selectionPolicy?.issue ?? 1;
      const state = cursorsStateSchema.parse({
        ...base,
        issueCursor: { stepId, gateId: plan ? "gate-3-selection" : "gate-5-comparison", round: null },
        accepted: base.activeRoster.map((agent) => ({
          stepId: plan ? "R2.plan" : "R4.implement", agent, round: null,
          submissionSha: gitShaFixture(agent), acceptedAt: now,
          path: plan ? `.plans/issue-${issue}/plan.md` : `.signals/issue-${issue}/implementation-ready-${agent}.json`,
          ...(plan ? {} : { productPin: gitShaFixture(`product-${agent}`) })
        })),
        acceptedResponses: base.activeRoster.map((agent, i) => acceptedResponseFixture({
          stepId, agent, choice: choices[i], actionId: actionIdFor(agent, i + 1),
          path: canonicalBallotPath(plan ? "plan-ballot-batch" : "comparison-ballot-batch", issue, agent, null),
          responseSha256: responseDigestFixture(`${agent}-${choices[i]}`)
        }))
      });
      const batch = publication(state);
      state.ballotBatches = [batch];
      state.evidence = { branch: batch.branch, tip: batch.commitSha };
      return state;
    };

    it.each([
      [1, "codex", "claude", "codex", "claude"],
      [4, "codex", "claude", "cursor", "cursor"],
      [7, "claude", "codex", "claude", "codex"]
    ] as const)("reproduces both draws across independent order permutations for issue %i",
      (issue, plan2, impl2, plan3, impl3) => {
        const start = readStartState(fixture({ origin }).paths);
        for (const [originalRoster, plan, implementation] of [[pair, plan2, impl2], [trio, plan3, impl3]] as const) {
          const base = initialCursors({ ...start, issue, originalRoster }, now);
          for (const step of ["R3.plan-ballot", "R5.compare-ballot"] as const) {
            const state = election(base, step);
            const submissions = permutations(state.accepted);
            const votes = permutations(state.acceptedResponses);
            for (const activeRoster of permutations(originalRoster)) {
              state.activeRoster = activeRoster;
              state.ballotBatches = [publication(state)];
              for (const accepted of submissions) for (const acceptedResponses of votes) {
                const current = { ...state, accepted, acceptedResponses };
                const record = step === "R3.plan-ballot"
                  ? computePlanSelectionDerived(current, now)
                  : computeImplementationSelectionDerived(current, now);
                expect(record?.tiedAgents).toEqual(originalRoster);
                if (step === "R3.plan-ballot") {
                  expect(record).toMatchObject({ selectedAgents: [plan] });
                } else {
                  expect(record).toMatchObject({ winner: implementation, reviser: implementation,
                    implementationPin: gitShaFixture(`product-${implementation}`) });
                }
              }
            }
          }
        }
      });

    it("selects only the two leaders at 2–2–1 and the sole leader at 2–1–1, binding the reviser and pin", () => {
      const start = readStartState(fixture({ origin }).paths);
      for (const split of [
        { voters: [...trio, "antigravity", "opencode"], choices: [...trio, ...pair], plan: "codex", winner: "claude", ties: pair },
        { voters: [...trio, "antigravity"], choices: [...trio, "cursor"], plan: "cursor", winner: "cursor", ties: [] }
      ]) {
        const { voters, choices, plan, winner, ties } = split;
        const issue = { ...start, issue: 4, originalRoster: voters };
        const base = initialCursors(issue, now);
        expect(computePlanSelectionDerived(election(base, "R3.plan-ballot", choices), now))
          .toMatchObject({ selectedAgents: [plan], tiedAgents: ties });
        const cursors = election(base, "R5.compare-ballot", choices);
        const record = computeImplementationSelectionDerived(cursors, now)!;
        const pin = gitShaFixture(`product-${winner}`);
        expect(derivedDecisionJournalDetails(record)).toMatchObject({
          algorithm: "plurality-draw-v2", tiedAgents: ties, winner, reviser: winner, implementationPin: pin
        });
        cursors.derived.implementationSelection = record;
        cursors.issueCursor = { stepId: "R6.revise", gateId: "gate-6-consensus", round: 1 };
        expect(deriveBoundInputs(issue, cursors, "R6.revise", 1).filter((input) => input.kind === "implementation"))
          .toEqual([expect.objectContaining({ agent: winner, commitSha: pin })]);
        expect(decide({ start: issue, cursors })).toEqual([{ type: "prepare-action", agent: winner, stepId: "R6.revise", round: 1 }]);
      }
    });

    it("redraws only equal minima and records the entire vote tie", () => {
      const cursors = election(readCursorsState(fixture({ origin, roster: trio }).paths), "R3.plan-ballot");
      const original = hash.sha256;
      const draws: string[] = [];
      const spy = vi.spyOn(hash, "sha256").mockImplementation((input) => {
        if (typeof input !== "string" || !input.includes("R3.plan-ballot")) return original(input);
        draws.push(input);
        if (draws.length > 5) throw new Error("unexpected extra collision round");
        if (input.endsWith("1:1")) return (input.endsWith("5:codex1:1") ? "1" : "2").repeat(64);
        return (input.endsWith("cursor") ? "f" : "0").repeat(64);
      });
      try {
        expect(computePlanSelectionDerived(cursors, now)).toMatchObject({ selectedAgents: ["codex"], tiedAgents: trio });
        expect(draws).toHaveLength(5);
        expect(draws.slice(3)).toEqual(draws.slice(0, 2).map((score) => score + "1:1"));
      } finally {
        spy.mockRestore();
      }
    });

    it("ignores ineligible choices and requires complete matching publication and a winning pin", () => {
      const base = readCursorsState(fixture({ origin }).paths);
      for (const [step, derive] of [
        ["R3.plan-ballot", computePlanSelectionDerived], ["R5.compare-ballot", computeImplementationSelectionDerived]
      ] as const) {
        const state = election(base, step);
        expect(derive({ ...state, acceptedResponses: state.acceptedResponses.slice(1) }, now)).toBeNull();
        expect(derive({ ...state, ballotBatches: [] }, now)).toBeNull();
        const batch = state.ballotBatches[0]!;
        expect(derive({ ...state, ballotBatches: [{ ...batch, status: "pending" }] }, now)).toBeNull();
        expect(derive(election(base, step, ["foreign", "foreign"]), now)).toBeNull();
        expect(deterministicWinner(state, step, ["claude"])).toBe("claude");
        batch.responses[0]!.responseSha256 = responseDigestFixture("stale");
        expect(derive(state, now)).toBeNull();
      }
      const missingPin = election(base, "R5.compare-ballot");
      delete missingPin.accepted[0]!.productPin;
      expect(computeImplementationSelectionDerived(missingPin, now)).toBeNull();
    });

    it("binds policy, ordered roster and exact citations without using them all as draw inputs", () => {
      const base = readCursorsState(fixture().paths);
      const state = election(base, "R3.plan-ballot");
      const decision = computePlanSelectionDerived(state, now)!;
      expect(decision.inputs.map((input) => input.kind)).toEqual(["plan", "plan", "plan-ballot", "plan-ballot"]);
      expect(decision.selectedAgents).toEqual(["claude"]);
      const raw = computeDerivedInputSetHash("plan-selection", pair, decision.inputs);
      const reversed = [...pair].reverse();
      expect(computeDerivedInputSetHash("plan-selection", reversed, decision.inputs)).not.toBe(raw);
      expect(computeDerivedInputSetHash("implementation-selection", pair, decision.inputs)).not.toBe(raw);
      const repo = responseDigestFixture("origin:/origin.git");
      expect(decision.inputSetHash).toBe(responseDigestFixture(`17:plurality-draw-v264:${repo}1:164:${raw}`));

      const reordered = { ...state, activeRoster: reversed };
      reordered.ballotBatches = [publication(reordered)];
      const republished = election(base, "R3.plan-ballot");
      republished.ballotBatches[0]!.commitSha = gitShaFixture("republished");
      const reissued = election(base, "R3.plan-ballot");
      reissued.acceptedResponses[0] = acceptedResponseFixture({
        stepId: "R3.plan-ballot", agent: "claude", choice: "claude", actionId: actionIdFor("claude", 9),
        responseSha256: responseDigestFixture("new response"), rationale: "Same vote."
      });
      reissued.ballotBatches = [publication(reissued)];
      for (const variant of [reordered, republished, reissued]) {
        const next = computePlanSelectionDerived(variant, now)!;
        expect(next.decisionId).not.toBe(decision.decisionId);
        expect(next).toMatchObject({ selectedAgents: decision.selectedAgents, tiedAgents: pair });
      }

      const implementations = election(base, "R5.compare-ballot");
      const before = computeImplementationSelectionDerived(implementations, now)!;
      implementations.accepted[0]!.productPin = gitShaFixture("replacement");
      const after = computeImplementationSelectionDerived(implementations, now)!;
      expect(after.decisionId).not.toBe(before.decisionId);
      expect(after).toMatchObject({ winner: before.winner, tiedAgents: pair, implementationPin: gitShaFixture("replacement") });
    });

    it.each([false, true])("admits only the bound published implementation election (legacy: %s)", (legacy) => {
      const { paths } = fixture({ origin });
      const state = election(readCursorsState(paths), "R5.compare-ballot");
      if (legacy) delete state.selectionPolicy;
      state.derived.implementationSelection = computeImplementationSelectionDerived(state, now)!;
      writeCursorsState(paths, state);
      const run = readAnalyticsRuntime(paths);
      run.acceptedResponses.reverse();
      const decision = run.derived.implementationSelection!;
      expect(electionRows(run)[1].election).toMatchObject({
        winner: decision.winner, algorithm: decision.algorithm, leaders: pair, category: "tie-break"
      });
      const invalid: ((copy: typeof run) => void)[] = [
        (r) => { r.ballotBatches[0].status = "pending"; },
        (r) => { r.ballotBatches[0].status = "failed"; },
        (r) => { r.ballotBatches[0].status = "invalidated"; },
        (r) => { r.ballotBatches[0].round = 1; },
        (r) => { r.ballotBatches[0].activeRoster.reverse(); },
        (r) => { r.ballotBatches[0].responses.pop(); },
        (r) => { r.ballotBatches[0].commitSha = gitShaFixture("other"); },
        (r) => { r.ballotBatches[0].paths.reverse(); },
        (r) => { r.acceptedResponses[0].stepId = "R3.plan-ballot"; },
        (r) => { r.acceptedResponses[0].round = 1; },
        (r) => { r.acceptedResponses[0].actionId = actionIdFor("discarded"); },
        (r) => { r.acceptedResponses[0].responseSha256 = responseDigestFixture("unbound"); },
        (r) => { r.acceptedResponses[0].path = "other"; },
        (r) => { r.acceptedResponses[0].choice = "private"; },
        (r) => { r.acceptedResponses.push(r.acceptedResponses[0]); },
        (r) => { r.derived.implementationSelection!.reviser = "other"; },
        (r) => { r.derived.implementationSelection!.implementationPin = gitShaFixture("other"); }
      ];
      if (!legacy) invalid.push((r) => { r.derived.implementationSelection!.tiedAgents = []; });
      for (const mutate of invalid) {
        const copy = structuredClone(run);
        mutate(copy);
        expect(electionRows(copy)[1], String(mutate)).toEqual({
          issue: 1, stage: "implementation", election: null, reason: "missing", superseded: 0
        });
      }
      appendJournal(paths, { type: "decision-derived", details: derivedDecisionJournalDetails(decision) }, now);
      const dropped = pair.find((agent) => agent !== decision.winner)!;
      appendJournal(paths, { type: "agent-dropped", agent: dropped, details: {} }, now);
      writeCursorsState(paths, { ...state, activeRoster: [decision.winner] });
      const retained = electionRows(readAnalyticsRuntime(paths))[1];
      expect(retained.superseded).toBe(0);
      expect(retained.election?.ballots).toHaveLength(2);
    });

    it.each([false, true])("deduplicates a derived journal append left durable before cursor replacement (legacy: %s)", async (legacy) => {
      const { paths } = fixture({ origin });
      const state = election(readCursorsState(paths), "R3.plan-ballot");
      if (legacy) delete state.selectionPolicy;
      writeCursorsState(paths, state);
      const record = computePlanSelectionDerived(readCursorsState(paths), now)!;
      const details = derivedDecisionJournalDetails(record);
      if (legacy) {
        expect(record.inputSetHash).toBe(computeDerivedInputSetHash("plan-selection", pair, record.inputs));
        expect(details).toMatchObject({ algorithm: "plurality-active-roster-v1", selectedAgents: ["claude"] });
        expect(details).not.toHaveProperty("tiedAgents");
      } else {
        expect(details).toMatchObject({ algorithm: "plurality-draw-v2", selectedAgents: ["codex"], tiedAgents: pair });
      }
      const event = appendJournal(paths, { type: "decision-derived", details }, now);
      expect(electionRows(readAnalyticsRuntime(paths))[0]).toMatchObject({ election: null, reason: "pending", superseded: 0 });
      const after = await selectionTick(paths, "2026-08-11T18:00:00.000Z");
      expect(electionRows(readAnalyticsRuntime(paths))[0]).toMatchObject({
        election: { winner: legacy ? "claude" : "codex", category: "tie-break" }, superseded: 0
      });
      expect(after.issueCursor).toMatchObject({ stepId: "R3.plan-revise", round: 1 });
      expect(after.derived.planSelection).toEqual(record);
      expect(after.selectionPolicy).toEqual(state.selectionPolicy);
      expect(readJournal(paths).filter((entry) => entry.type === "decision-derived")).toEqual([event]);
      if (legacy) {
        const vote = election({ ...after, activeRoster: [...pair].reverse() }, "R5.compare-ballot");
        expect(computeImplementationSelectionDerived(vote, now))
          .toMatchObject({ winner: "codex", algorithm: "plurality-active-roster-v1" });
      }
    });

    it.each([["codex", "claude"], ["cursor", "codex"]])("reopens a tied selection after dropping %s", async (dropped, winner) => {
      const { paths } = fixture({ origin, roster: ["cursor", ...pair] });
      const state = election(readCursorsState(paths), "R3.plan-ballot");
      writeCursorsState(paths, state);
      const first = await selectionTick(paths);
      expect(first.derived.planSelection?.selectedAgents).toEqual(["codex"]);
      const decisions = () => readJournal(paths).filter((event) => event.type === "decision-derived");
      const [prior] = decisions();
      const stale = { ...state.ballotBatches[0], status: "pending" as const, batchId: actionIdFor("stale"),
        commitSha: gitShaFixture("stale") };
      first.ballotBatches.push(stale);
      writeCursorsState(paths, first);
      appendJournal(paths, { type: "response-accepted", agent: dropped, details: { choice: "discarded" } }, now);
      const reduced = dropOwnerAgent(paths, dropped);
      expect(reduced.ballotBatches[1].status).toBe("invalidated");
      expect(electionRows(readAnalyticsRuntime(paths))[0]).toMatchObject({ election: null, reason: "pending", superseded: 1 });
      expect(reduced.issueCursor.stepId).toBe("R3.plan-ballot");
      expect(reduced.derived.planSelection).toBeNull();
      expect(computePlanSelectionDerived(reduced, now)).toBeNull();
      const batch = publication(reduced);
      batch.batchId = actionIdFor("new");
      batch.commitSha = gitShaFixture("reduced");
      reduced.ballotBatches.push(batch);
      reduced.evidence.tip = batch.commitSha;
      writeCursorsState(paths, reduced);
      const after = await selectionTick(paths);
      expect(after.selectionPolicy).toEqual(first.selectionPolicy);
      expect(after.derived.planSelection).toMatchObject({
        selectedAgents: [winner], tiedAgents: trio.filter((id) => id !== dropped),
        supersedes: first.derived.planSelection!.decisionId
      });
      expect(after.ballotBatches[0]).toEqual(state.ballotBatches[0]);
      expect(decisions()).toEqual([prior, expect.objectContaining({ details: derivedDecisionJournalDetails(after.derived.planSelection!) })]);
      appendJournal(paths, { type: "decision-derived", details: prior.details }, now);
      const report = electionRows(readAnalyticsRuntime(paths))[0];
      expect(report).toMatchObject({ superseded: 1, election: { winner, category: "tie-break" } });
      expect(report.election?.ballots).toEqual(reduced.activeRoster.map((voter) => ({ voter, choice: voter })));
    });
  });

  it.each(["rejected", "published", "advanced"])("binds only a published approved revision after dropping to its author (%s)", async (stage) => {
    const approved = stage !== "rejected";
    const { paths } = fixture();
    const start = readStartState(paths);
    const current = readCursorsState(paths);
    const { activeRoster, updatedAt: now } = current;
    const plan = { agent: "codex", path: ".plans/issue-1/plan.md", acceptedAt: now };
    const original = { ...plan, stepId: "R2.plan" as const, round: null, submissionSha: "1".repeat(40), approvedPaths: ["old.ts"] };
    const draft = { ...plan, stepId: "R3.plan-revise" as const, round: 1, submissionSha: "2".repeat(40), approvedPaths: ["draft.ts"] };
    const final = { ...draft, round: 2, submissionSha: "3".repeat(40), approvedPaths: ["new.ts"] };
    const state = cursorsStateSchema.parse({
      ...current,
      issueCursor: { stepId: "R3.plan-verify", gateId: "gate-3-selection", round: 2 },
      accepted: [original, { ...original, agent: "claude" }, draft, final],
      acceptedResponses: activeRoster.flatMap((agent) => [
        acceptedResponseFixture({ stepId: "R3.plan-ballot", agent, choice: "codex" }),
        acceptedResponseFixture({ stepId: "R3.plan-verify", agent, round: 1, disposition: "revise" }),
        acceptedResponseFixture({ stepId: "R3.plan-verify", agent, round: 2,
          disposition: approved || agent === "codex" ? "approve" : "revise" })
      ]),
      ballotBatches: [publishedBallotBatchFixture({ kind: "plan-ballot-batch", activeRoster }),
        ...[1, 2].map((round) => publishedBallotBatchFixture({ kind: "plan-verify-ballot-batch", activeRoster, round }))]
    });
    state.derived.planSelection = computePlanSelectionDerived(state, now);
    expect(state.derived.planSelection?.selectedAgents).toEqual(["codex"]);
    writeCursorsState(paths, state);
    const bound = (step: "R4.implement" | "R6.revise") =>
      buildOrder(paths, start, state, "codex", step, step === "R6.revise" ? 1 : null, actionIdFor("codex"));
    if (approved) {
      expect(bound("R4.implement").approvedPaths).toEqual(["new.ts"]);
      expect(bound("R6.revise").scopeHash).toBe(bound("R4.implement").scopeHash);
      const legacy = { ...state, accepted: [original] };
      const prior = buildOrder(paths, start, legacy, "codex", "R4.implement", null, actionIdFor("codex"));
      expect(prior.scopeHash).not.toBe(bound("R4.implement").scopeHash);
      expect(prior.inputs[0]?.commitSha).toBe(original.submissionSha);
      for (const step of ["R4.implement", "R6.revise"] as const) {
        expect(await resolveApprovedPaths({ readBlob: async (sha) => {
          expect(sha).toBe(final.submissionSha);
          return "`new.ts`";
        } }, state, step)).toEqual(["new.ts"]);
      }
      expect(deriveBoundInputs(start, { ...state, ballotBatches: [] }, "R4.implement", null)).toEqual([]);
    } else {
      expect(bound("R4.implement").inputs).toEqual([]);
    }
    if (stage === "advanced") {
      // Replay before the cursor write, then approve the same plan in a fresh batch.
      const loop = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined });
      const batch = state.ballotBatches.find((item) => item.round === 2)!;
      for (const pin of ["4", "5"]) {
        batch.commitSha = pin.repeat(40);
        batch.batchId = randomUUID();
        for (const entry of batch.responses) {
          entry.actionId = randomUUID();
          const vote = state.acceptedResponses.find((item) => item.round === 2 && item.agent === entry.agent)!;
          vote.actionId = entry.actionId;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          writeCursorsState(paths, state);
          await loop["applyDecisions"](start, state, decide({ start, cursors: state }));
        }
      }
      const approvals = readJournal(paths).filter((event) => event.type === "gate-advanced" &&
        event.details.approvedPlanSha === final.submissionSha);
      expect(approvals).toHaveLength(2);
    }
    const dropped = dropOwnerAgent(paths, "claude");
    expect(dropped.issueCursor.stepId).toBe("R4.implement");
    expect(deriveBoundInputs(start, dropped, "R4.implement", null)).toEqual([{
      kind: "selected-plan", agent: "codex", path: plan.path, commitSha: approved ? final.submissionSha : original.submissionSha
    }]);
  });

  it.each(["retry", "revise"] as const)("routes owner %s back into plan verification", (answer) => {
    const { paths } = fixture();
    const round = answer === "retry" ? 3 : 2;
    const questionId = actionIdFor("codex");
    mutateCursorsState(paths, (current) => ({ ...current,
      issueCursor: { stepId: "R3.plan-verify", gateId: "gate-3-selection", round },
      acceptedResponses: [1, round].map((r) => acceptedResponseFixture({
        stepId: "R3.plan-verify", round: r, agent: "codex", disposition: "escalate"
      })),
      ownerQuestion: { id: questionId, kind: "plan-ballot-escalation", round,
        allowedAnswers: round === 3 ? ["retry", "abandon"] : ["retry", "revise", "abandon"], createdAt: current.updatedAt }
    }));
    applyOwnerAnswer(paths, questionId, answer);
    const after = readCursorsState(paths);
    expect(after.issueCursor).toEqual({ gateId: "gate-3-selection", round: 3,
      stepId: answer === "retry" ? "R3.plan-verify" : "R3.plan-revise" });
    expect(after.acceptedResponses.map((vote) => vote.round)).toEqual(answer === "retry" ? [1] : [1, 2]);
  });

  it("re-extracts brace-expanded plan paths when binding implement actions", async () => {
    const { paths } = fixture();
    const plan = `# Plan
## Exact File Map
- \`scripts/setup_{claude,codex}.sh\`
- \`src/product.ts\`
`;
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
        derived: {
          ...current.derived,
          planSelection: {
            kind: "plan-selection",
            algorithm: "plurality-active-roster-v1",
            inputSetHash: "e".repeat(64),
            activeRoster: current.activeRoster,
            inputs: [
              {
                kind: "plan",
                agent: "codex",
                submissionSha: "b".repeat(40),
                path: ".plans/issue-1/plan.md"
              }
            ],
            decisionId: `plan-selection:${"e".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            selectedAgents: ["codex"]
          }
        },
        accepted: [
          {
            stepId: "R2.plan",
            agent: "codex",
            round: null,
            submissionSha: "c".repeat(40),
            path: ".plans/issue-1/plan.md",
            approvedPaths: ["src/product.ts"],
            acceptedAt: now
          }
        ]
      })
    );
    const cursors = readCursorsState(paths);
    const approved = await resolveApprovedPaths({ readBlob: async () => plan }, cursors, "R4.implement");
    expect(approved).toEqual(["scripts/setup_claude.sh", "scripts/setup_codex.sh", "src/product.ts"]);
    const order = buildOrder(paths, readStartState(paths), cursors, "codex", "R4.implement", null, undefined, [], approved);
    expect(order.approvedPaths).toEqual(approved);
    const amended = cursorsStateSchema.parse({ ...cursors, amendmentSequence: 1, amendments: [{
      sequence: 1, request: { agent: "codex", commitSha: "d".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" },
      proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: readStartState(paths).issueSessionId,
        agent: "codex", actionId: actionIdFor("codex"), inputSetHash: responseDigestFixture("input"), scopeHash: order.scopeHash,
        explanation: "Necessary regression", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] },
      plans: [{ agent: "codex", commitSha: "c".repeat(40), path: ".plans/issue-1/plan.md" }],
      activeRoster: cursors.activeRoster, resume: { stepId: "R4.implement", round: null }, requestedAt: now,
      outcome: "approved", evidenceSha: "e".repeat(40),
      ballots: [{ agent: "codex", commitSha: "e".repeat(40), path: ".plans/issue-1/amendment-ballot-codex-1.json" }],
      rationale: "", decidedAt: now
    }] });
    const effective = await resolveApprovedPaths({ readBlob: async () => plan }, amended, "R4.implement");
    expect(effective).toEqual([...approved, "test/product.test.ts"]);
    const amendedOrder = buildOrder(paths, readStartState(paths), amended, "codex", "R4.implement", null, undefined, [], effective);
    expect(amendedOrder.scopeHash).not.toBe(order.scopeHash);
    expect(amendedOrder.scopeRequired).toBe(true);
    expect(amendedOrder.exactApprovedPaths).toEqual(["test/product.test.ts"]);
    expect(amendedOrder.scopeInputs).toHaveLength(2);
    // Even a replacement plan with identical text is a different authority.
    const replaced = cursorsStateSchema.parse({ ...amended, accepted: amended.accepted.map((entry) => ({ ...entry, submissionSha: "f".repeat(40) })) });
    expect(await resolveApprovedPaths({ readBlob: async () => plan }, replaced, "R4.implement")).toEqual(approved);
    expect(buildOrder(paths, readStartState(paths), replaced, "codex", "R4.implement", null).scopeInputs).toEqual([]);
  });

  it.each([true, false])("binds only a matching accepted amendment request (matches=%s) and records ready", async (matches) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const base = readCursorsState(paths);
    const id = actionIdFor("codex");
    const sha = "d".repeat(40);
    const planSha = "c".repeat(40);
    const seeded = cursorsStateSchema.parse({ ...base, activeRoster: ["codex"],
      issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
      agents: { ...base.agents, codex: { ...base.agents.codex, actionId: id, status: "ordered", stepId: "R4.implement",
        evidenceId: "implementation-pinned", submissionMode: "git" } },
      accepted: [{ stepId: "R2.plan", agent: "codex", round: null, submissionSha: planSha,
        path: ".plans/issue-1/plan.md", approvedPaths: ["src/product.ts"], acceptedAt: start.createdAt }]
    });
    writeCursorsState(paths, seeded);
    const order = buildOrder(paths, start, seeded, "codex", "R4.implement", null, id);
    const request = { protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId, agent: "codex",
      artifact: "plan-amendment-request", actionId: matches ? id : actionIdFor("codex", 1), inputSetHash: computeInputSetHash(order.inputs), scopeHash: order.scopeHash,
      explanation: "Regression coverage omitted", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] };
    const runtime = agentRuntimePaths(paths, "codex");
    writeAction(paths.coordRoot, runtime.action, order);
    writeFileSync(runtime.complete, sha);
    writeFileSync(runtime.ready, `ready ${id}`);
    const mirror = new BareMirror(paths.mirror, start.origin, async (args) => {
      if (args[2] === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${sha}\n`), stderr: "" };
      if (args[2] === "show") return { exitCode: 0, stdout: Buffer.from(args.at(-1)?.includes(".plans/")
        ? "## Exact File Map\n`src/product.ts`\n" : JSON.stringify(request)), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    appendJournal(paths, { type: "gate-advanced", details: { from: "R3.plan-ballot", to: "R4.implement", round: null } }, at(10));
    const messages: string[] = [];
    let now = at(30);
    const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror, now: () => now,
      log: (message) => messages.push(message) });
    const after = await loop.runTick();
    if (!matches) {
      expect(after.pendingAmendment).toBeNull();
      expect(after.agents.codex.lastAcceptedActionId).toBeNull();
      expect(after.agents.codex.outstanding).toContain("amendment request actionId does not match the current action");
      expect(existsSync(runtime.ready)).toBe(false);
      expect(readAgentLifecycle(paths).agents.codex.ready?.actionId).toBe(id);
      return;
    }
    expect(after.pendingAmendment?.proposal.actionId).toBe(id);
    expect(after.agents.codex.lastAcceptedActionId).toBe(id);
    expect(after.agents.claude.lastAcceptedActionId).toBeNull();
    expect(existsSync(runtime.ready)).toBe(false);
    expect(readAgentLifecycle(paths).agents.codex.ready?.actionId).toBe(id);
    expect(messages).toContain(`Issue 1: R4.implement → R4.amend-ballot (round 1); R4.implement took 20.000s; started at ${at(30)}`);
    const voted = mutateCursorsState(paths, (current) => ({ ...current,
      acceptedResponses: [acceptedResponseFixture({ stepId: "R4.amend-ballot", agent: "codex", round: 1, disposition: "approve",
        path: ".plans/issue-1/amendment-ballot-codex-1.json" })],
      ballotBatches: [publishedBallotBatchFixture({ kind: "amendment-ballot-batch", activeRoster: ["codex"], round: 1 })]
    })).state;
    now = at(40);
    const resumed = await loop["applyDecisions"](start, voted, [{ type: "resolve-amendment", approved: true }]);
    now = at(45);
    await loop["applyDecisions"](start, resumed, [{ type: "advance-step", from: "R4.implement", to: "R5.compare", round: null }]);
    expect(messages.slice(-2)).toEqual([
      `Issue 1: R4.amend-ballot (round 1) → R4.implement; R4.amend-ballot (round 1) took 10.000s; started at ${at(40)}`,
      `Issue 1: R4.implement → R5.compare; R4.implement took 5.000s; started at ${at(45)}`
    ]);
  });

  it("recovers durable amendment retirements before preparing votes and refuses delayed old markers", async () => {
    const { paths } = fixture();
    const base = readCursorsState(paths);
    const start = readStartState(paths);
    const actionId = actionIdFor("codex");
    const now = start.createdAt;
    const pending = {
      sequence: 1, request: { agent: "codex", commitSha: "d".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" },
      proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: start.issueSessionId,
        agent: "codex", actionId, inputSetHash: "e".repeat(64), scopeHash: "f".repeat(64),
        explanation: "Necessary regression", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] },
      plans: [{ agent: "codex", commitSha: "c".repeat(40), path: ".plans/issue-1/plan.md" }],
      activeRoster: base.activeRoster, resume: { stepId: "R4.implement", round: null }, requestedAt: now
    };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...base, paused: true, manualPaused: true,
      issueCursor: { stepId: "R4.amend-ballot", gateId: "gate-4-implementations", round: 1 },
      amendmentSequence: 1, pendingAmendment: pending, amendmentRetirements: [{ agent: "codex", actionId }]
    }));
    const runtime = agentRuntimePaths(paths, "codex");
    writeFileSync(runtime.action, "old action");
    writeFileSync(runtime.complete, "d".repeat(40));
    const responsePath = agentResponsePath(paths, "codex", actionId);
    writeAgentResponse(responsePath, paths.issueRoot, { actionId, disposition: "approve", rationale: "old vote" });
    const mirror = new BareMirror(paths.mirror, "/origin.git");
    mirror.readBlob = async () => "bound document";
    let loop = new CoordinatorRunLoop(paths, { tmux: null, mirror });
    await loop.runTick();
    expect(existsSync(runtime.complete)).toBe(true); // pause blocks even retirement effects
    mutateCursorsState(paths, (current) => setPaused(current, false));
    loop = new CoordinatorRunLoop(paths, { tmux: null, mirror });
    await loop.runTick();
    const fresh = readAction(runtime.action);
    expect(fresh.actionId).not.toBe(actionId);
    expect(fresh.submissionMode).toBe("response");
    expect(existsSync(runtime.complete)).toBe(false);
    expect(existsSync(responsePath)).toBe(false);
    expect(readCursorsState(paths).amendmentRetirements).toEqual([]);
    writeFileSync(runtime.complete, `response ${actionId}`);
    await loop.runTick();
    expect(readCursorsState(paths).acceptedResponses).toEqual([]);
    expect(readAction(runtime.action).actionId).toBe(fresh.actionId);
    expect(readAction(runtime.action).body).toContain("does not match ordered action");
    expect(readCursorsState(paths).amendments).toEqual([]);
  });

  it("refreshes in-flight approved paths and sends the refreshed action to a fresh session", async () => {
    const { paths } = fixture();
    const plan = `# Plan
## Exact File Map
- \`scripts/setup_{claude,codex}.sh\`
- \`src/product.ts\`
`;
    const now = "2026-08-11T17:00:00.000Z";
    const actionId = "10000000-0000-4000-8000-000000000001";
    const start = readStartState(paths);
    writeFileSync(
      paths.start,
      `${JSON.stringify(
        {
          ...start,
          agents: start.agents.map((agent) =>
            agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent
          )
        },
        null,
        2
      )}\n`
    );
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
        derived: {
          ...current.derived,
          planSelection: {
            kind: "plan-selection",
            algorithm: "plurality-active-roster-v1",
            inputSetHash: "e".repeat(64),
            activeRoster: current.activeRoster,
            inputs: [
              {
                kind: "plan",
                agent: "codex",
                submissionSha: "b".repeat(40),
                path: ".plans/issue-1/plan.md"
              }
            ],
            decisionId: `plan-selection:${"e".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            selectedAgents: ["codex"]
          }
        },
        agents: {
          ...current.agents,
          claude: {
            ...current.agents.claude!,
            stepId: "R4.implement",
            evidenceId: "implementation-pinned",
            actionId: null,
            status: "waiting-peer",
            attempt: 1,
            submissionSha: null,
            outstanding: [],
            updatedAt: now
          },
          codex: {
            ...current.agents.codex!,
            stepId: "R4.implement",
            evidenceId: "implementation-pinned",
            actionId,
            status: "ordered",
            attempt: 1,
            submissionSha: null,
            outstanding: ["implementation changes paths outside the approved file map: scripts/setup_codex.sh"],
            updatedAt: now
          }
        },
        accepted: [
          {
            stepId: "R2.plan",
            agent: "codex",
            round: null,
            submissionSha: "c".repeat(40),
            path: ".plans/issue-1/plan.md",
            approvedPaths: ["src/product.ts"],
            acceptedAt: now
          }
        ]
      })
    );
    const stale = buildOrder(
      paths,
      readStartState(paths),
      readCursorsState(paths),
      "codex",
      "R4.implement",
      null,
      actionId,
      ["implementation changes paths outside the approved file map: scripts/setup_codex.sh"],
      ["src/product.ts"]
    );
    writeAction(paths.coordRoot, agentRuntimePaths(paths, "codex").action, stale);
    expect(readAction(agentRuntimePaths(paths, "codex").action).body).toMatch(
      /"approvedPaths": \[\s*"src\/product\.ts"\s*\]/
    );
    observeAgentLifecycle(paths, "codex", {
      kind: "session-start",
      eventName: "SessionStart",
      sessionId: "session-1"
    });

    const mirror = {
      path: paths.mirror,
      async initialize() {},
      async fetchBranch() {
        return { ok: false as const, details: "unused" };
      },
      async readBlob() {
        return plan;
      },
      async changedPaths() {
        return [];
      },
      async materializeWorktree() {},
      async removeWorktree() {},
      async publishBranch() {}
    };
    let literalNudges = 0;
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: withCursor("────\n› \n────\n", 1, { shape: "bar" }), stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) literalNudges += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux, mirror: mirror as never });
    await loop.runTick();
    const body = readAction(agentRuntimePaths(paths, "codex").action).body;
    expect(body).toContain("scripts/setup_claude.sh");
    expect(body).toContain("scripts/setup_codex.sh");
    expect(literalNudges).toBeGreaterThan(0);
  });
});

describe("third revision closeout", () => {
  const terminalFixture = (disposition: "revise" | "escalate" | "approve" = "revise") => {
    const { paths } = fixture({ origin: "https://github.com/acme/app.git" });
    const start = readStartState(paths);
    const base = readCursorsState(paths);
    const now = base.updatedAt;
    const revision = { stepId: "R6.revise", agent: "codex", round: 3, submissionSha: "d".repeat(40),
      productPin: "e".repeat(40), path: ".signals/issue-1/revision-ready-codex-round-3.json", acceptedAt: now };
    const cursors = cursorsStateSchema.parse({ ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 3 },
      accepted: [revision],
      derived: { ...base.derived, implementationSelection: {
        kind: "implementation-selection", algorithm: "plurality-active-roster-v1", inputSetHash: "b".repeat(64),
        activeRoster: base.activeRoster, inputs: [{ kind: "implementation", agent: "codex", submissionSha: "c".repeat(40),
          path: ".signals/issue-1/implementation-ready-codex.json", productPin: "f".repeat(40) }],
        decisionId: `implementation-selection:${"b".repeat(64)}`, supersedes: null, decidedAt: now,
        winner: "codex", reviser: "codex", implementationPin: "f".repeat(40)
      } },
      acceptedResponses: base.activeRoster.map((agent) => acceptedResponseFixture({ stepId: "R6.ballot", agent, round: 3,
        disposition: agent === "claude" ? disposition : "approve" })),
      ballotBatches: [publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: base.activeRoster, round: 3 })]
    });
    writeCursorsState(paths, cursors);
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    return { paths, start, cursors, mirror, now, revision };
  };

  it("binds comparison ballots and comparisons on revision round 1", () => {
    const { paths, start, cursors, revision, now } = terminalFixture();
    const implementation = { ...revision, stepId: "R4.implement", round: null,
      submissionSha: "c".repeat(40), productPin: "f".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" };
    const comparisons = cursors.activeRoster.map((agent) => ({ stepId: "R5.compare" as const, agent, round: null,
      submissionSha: gitShaFixture(`comparison-${agent}`), path: ".code-reviews/issue-1/comparison.md", acceptedAt: now }));
    const batch = publishedBallotBatchFixture({ kind: "comparison-ballot-batch", activeRoster: cursors.activeRoster });
    const seeded = cursorsStateSchema.parse({ ...cursors,
      accepted: [implementation, ...comparisons, { ...comparisons[0], agent: "dropped" }],
      acceptedResponses: cursors.activeRoster.map((agent) => acceptedResponseFixture({
        stepId: "R5.compare-ballot", agent, choice: "codex"
      })),
      ballotBatches: [batch]
    });
    const productInput = { kind: "implementation", agent: implementation.agent,
      commitSha: implementation.productPin, path: implementation.path };
    const reviews = comparisons.map((comparison) => ({ kind: "review", agent: comparison.agent,
      commitSha: comparison.submissionSha, path: comparison.path }));
    const expected = [productInput, ...batch.responses.map((response, index) => ({
      kind: "consensus-ballot", agent: response.agent, commitSha: batch.commitSha, path: batch.paths[index]
    })), ...reviews];
    expect(buildOrder(paths, start, seeded, "codex", "R6.revise", 1).inputs).toEqual(expected);
    expect(deriveBoundInputs(start, seeded, "R6.revise", null)).toEqual(expected);
    expect(deriveBoundInputs(start, { ...seeded, ballotBatches: [] }, "R6.revise", 1)).toEqual([productInput, ...reviews]);
    expect(deriveBoundInputs(start, { ...seeded, accepted: comparisons }, "R6.revise", 1)).toEqual([]);
  });

  it.each([2, 3])("binds the previous published ballots for revision round %s", (round) => {
    const { paths, start, cursors, revision } = terminalFixture();
    const priorRevision = { ...revision, round: round - 1,
      path: `.signals/issue-1/revision-ready-codex-round-${round - 1}.json` };
    const implementation = { ...revision, stepId: "R4.implement", round: null,
      submissionSha: "c".repeat(40), productPin: "f".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" };
    const batch = publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: cursors.activeRoster,
      round: round - 1 });
    const seeded = cursorsStateSchema.parse({ ...cursors,
      accepted: [implementation, priorRevision],
      acceptedResponses: cursors.acceptedResponses.map((response) => ({ ...response, round: round - 1 })),
      ballotBatches: [...cursors.ballotBatches, batch]
    });
    const priorInput = { kind: "prior-revision", agent: priorRevision.agent,
      commitSha: priorRevision.productPin, path: priorRevision.path };
    const order = buildOrder(paths, start, seeded, "codex", "R6.revise", round);
    expect(order.inputs).toEqual([priorInput, ...batch.responses.map((response, index) => ({
      kind: "consensus-ballot", agent: response.agent, commitSha: batch.commitSha, path: batch.paths[index]
    }))]);
    expect(deriveBoundInputs(start, { ...seeded, ballotBatches: [] }, "R6.revise", round)).toEqual([priorInput]);
    expect(deriveBoundInputs(start, seeded, "R6.revise", 1)).toEqual([{
      kind: "implementation", agent: implementation.agent, commitSha: implementation.productPin, path: implementation.path
    }]);
  });

  it.each(["revise", "escalate", "approve"] as const)("derives exact published terminal evidence for %s", (disposition) => {
    const { cursors, now, revision } = terminalFixture(disposition);
    const derived = computeConsensusDerived(cursors, 3, now)!;
    expect(derived.consensusPin).toBe(revision.productPin);
    expect(derived.algorithm).toBe(disposition === "approve" ? "unanimous-active-roster-v1" : "revision-limit-active-roster-v1");
    expect(derived.objectors).toEqual(disposition === "approve" ? undefined : ["claude"]);
    expect(computeConsensusDerived({ ...cursors, ballotBatches: [] }, 3, now)).toBeNull();
    expect(computeConsensusDerived({ ...cursors, acceptedResponses: cursors.acceptedResponses.slice(1) }, 3, now)).toBeNull();
    expect(computeConsensusDerived({ ...cursors, accepted: [] }, 3, now)).toBeNull();
    const wrongReviser = { ...cursors, accepted: [{ ...cursors.accepted[0]!, agent: "claude" }] };
    expect(computeConsensusDerived(wrongReviser, 3, now)).toBeNull();
    const staleBatch = { ...cursors, ballotBatches: [{ ...cursors.ballotBatches[0]!, responses: [] }] };
    expect(computeConsensusDerived(staleBatch, 3, now)).toBeNull();
    const earlier = cursorsStateSchema.parse({ ...cursors,
      accepted: [{ ...revision, round: 2 }],
      acceptedResponses: cursors.acceptedResponses.map((entry) => ({ ...entry, round: 2 })),
      ballotBatches: [publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: cursors.activeRoster, round: 2 })] });
    expect(computeConsensusDerived(earlier, 2, now)?.algorithm ?? null)
      .toBe(disposition === "approve" ? "unanimous-active-roster-v1" : null);
  });

  it.each(["revision-limit", "ballot-escalation"] as const)("retires a legacy %s question once without recording a human answer", async (kind) => {
    const { paths, cursors, mirror, revision } = terminalFixture("escalate");
    const question = { id: actionIdFor("codex"), kind, round: 3, allowedAnswers: ["retry", "abandon"], createdAt: cursors.updatedAt };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors, ownerQuestion: question }));
    expect(() => applyOwnerAnswer(paths, question.id, "retry")).toThrow(/retry cannot discard/);
    const loop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    const after = await loop().runTick();
    expect(after.ownerQuestion).toBeNull();
    expect(after.lastOwnerAnswer).toBeNull();
    expect(after.acceptedResponses).toEqual(cursors.acceptedResponses);
    expect(after.derived.consensus).toMatchObject({ algorithm: "revision-limit-active-roster-v1", consensusPin: revision.productPin });
    expect(after.issueCursor.stepId).toBe("R6.follow-up");
    await loop().runTick();
    expect(readJournal(paths).filter((entry) => entry.type === "owner-question-retired")).toHaveLength(1);
    expect(readJournal(paths).filter((entry) => entry.type === "owner-answer")).toHaveLength(0);
    expect(readJournal(paths).filter((entry) => entry.type === "decision-derived")).toHaveLength(1);
  });

  it("recovers journal-before-state closeout without erasing receipts or bypassing a pause", async () => {
    const { paths, cursors, mirror, now, revision } = terminalFixture();
    const record = computeConsensusDerived(cursors, 3, now)!;
    appendJournal(paths, { type: "decision-derived", details: derivedDecisionJournalDetails(record) }, now);
    const receipt = { stepId: "R6.follow-up", agent: "claude", round: 3, submissionSha: "a".repeat(40),
      path: ".signals/issue-1/follow-up-ready-claude-round-3.json", acceptedAt: now,
      followUp: { number: 2, url: "https://github.com/acme/app/issues/2", revisionCommitSha: revision.productPin } };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors, manualPaused: true, paused: true, accepted: [...cursors.accepted, receipt] }));
    const loop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    const paused = await loop().runTick();
    expect(paused.derived.consensus).toBeNull();
    mutateCursorsState(paths, (current) => setPaused(current, false));
    const recovered = await loop().runTick();
    expect(recovered.derived.consensus?.decisionId).toBe(record.decisionId);
    expect(recovered.derived.consensus?.decidedAt).toBe(now);
    expect(recovered.accepted).toContainEqual(receipt);
    expect(recovered.issueCursor.stepId).toBe("R7.finalize");
    expect(readJournal(paths).filter((entry) => entry.type === "decision-derived")).toHaveLength(1);
  });

  it("verifies follow-up issues as the GitHub account frozen into start state", async () => {
    const { paths } = fixture({ origin: "https://github.com/acme/app.git" });
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), githubAccount: "acct" }));
    const start = readStartState(paths);
    const calls: { argv: readonly string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined,
      mirror: new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" })),
      processRunner: async (argv, _cwd, options) => {
        calls.push({ argv, env: options?.env });
        return argv[2] === "token" ? { exitCode: 0, stdout: "tok-acct\n", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "HTTP 401: Bad credentials" };
      } });
    type FollowUpOrder = Parameters<CoordinatorRunLoop["verifyFollowUpIssue"]>[1];
    type Observation = Parameters<CoordinatorRunLoop["verifyFollowUpIssue"]>[2];
    const observed = await loop.verifyFollowUpIssue(start, { stepId: "R6.follow-up", agent: "claude" } as FollowUpOrder, {
      agent: "claude", actionId: randomUUID(), submissionSha: "a".repeat(40), status: "satisfied", outstanding: [],
      followUpRequest: { revisionCommitSha: "e".repeat(40), followUpIssueUrl: "https://github.com/acme/app/issues/2" } as Observation["followUpRequest"]
    });
    const view = calls.find((call) => call.argv[1] === "issue")!;
    expect(view.argv.slice(0, 3)).toEqual(["gh", "issue", "view"]);
    expect(view.env?.GH_TOKEN).toBe("tok-acct");
    expect(observed.status).toBe("retry");
    expect(observed.outstanding.join("\n")).toContain("GitHub authentication for acct has expired or been revoked.\nRun: coord auth login");
  });

  it.each(["outage", "pause"] as const)("preserves a receipt through %s and restart, then finalizes the same revision", async (interruption) => {
    const { paths, start, mirror, revision } = terminalFixture();
    await new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined }).runTick();
    const before = readCursorsState(paths);
    const actionId = before.agents.claude!.actionId!;
    const order = buildOrder(paths, start, before, "claude", "R6.follow-up", 3, actionId);
    expect(order.inputs.filter((input) => input.kind === "consensus-ballot")).toHaveLength(2);
    const receipt = { protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId, agent: "claude", artifact: "follow-up-ready",
      actionId, inputSetHash: computeInputSetHash(order.inputs), round: 3, revisionCommitSha: revision.productPin,
      followUpIssueUrl: "https://github.com/acme/app/issues/2" };
    vi.spyOn(mirror, "fetchBranch").mockResolvedValue({ ok: true, ref: "refs/remotes/origin/issue-1/claude", tip: "a".repeat(40) });
    vi.spyOn(mirror, "isReachable").mockResolvedValue(true);
    vi.spyOn(mirror, "readBlob").mockImplementation(async (_sha, path) => path === order.requiredPath ? JSON.stringify(receipt) : null);
    const runtime = agentRuntimePaths(paths, "claude");
    writeFileSync(runtime.complete, "a".repeat(40));
    const unavailable = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined,
      processRunner: async () => {
        if (interruption === "pause") mutateCursorsState(paths, (current) => setPaused(current, true));
        return { exitCode: 1, stdout: "", stderr: "network timeout" };
      } });
    await unavailable.runTick();
    expect(readCursorsState(paths).agents.claude!.actionId).toBe(actionId);
    expect(readCursorsState(paths).accepted.filter((entry) => entry.stepId === "R6.follow-up")).toHaveLength(0);
    expect(existsSync(runtime.complete)).toBe(true);
    if (interruption === "pause") {
      expect(readCursorsState(paths).manualPaused).toBe(true);
      mutateCursorsState(paths, (current) => setPaused(current, false));
    }
    const calls: string[][] = [];
    const restored = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined,
      processRunner: async (argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ number: 2, title: "Remaining objections", url: receipt.followUpIssueUrl,
          body: ["All remaining objections", "Related to https://github.com/acme/app/issues/1", `Revision: ${revision.productPin}`,
            `Tracking key: ${followUpKey(start.issueSessionId, "claude", revision.productPin)}`].join("\n") }) };
      } });
    const after = await restored.runTick();
    expect(after.accepted.find((entry) => entry.stepId === "R6.follow-up")?.followUp).toEqual({
      number: 2, url: receipt.followUpIssueUrl, revisionCommitSha: revision.productPin
    });
    expect(after.issueCursor.stepId).toBe("R7.finalize");
    expect(deriveBoundInputs(start, after, "R7.finalize", null)[0]?.commitSha).toBe(revision.productPin);
    expect(existsSync(runtime.complete)).toBe(false);
    await restored.runTick();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 3)).toEqual(["gh", "issue", "view"]);
  });

  it("drops only a late non-reviser, republishes the reduced final batch and preserves the revision with one survivor", () => {
    const { paths, start, cursors, now, revision } = terminalFixture();
    const conclusion = computeConsensusDerived(cursors, 3, now)!;
    writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors,
      issueCursor: { stepId: "R6.follow-up", gateId: "gate-6-consensus", round: 3 },
      derived: { ...cursors.derived, consensus: conclusion } }));
    expect(() => dropOwnerAgent(paths, "codex")).toThrow(/authorized reviser/);
    const dropped = dropOwnerAgent(paths, "claude");
    expect(dropped.activeRoster).toEqual(["codex"]);
    expect(dropped.acceptedResponses).toEqual(cursors.acceptedResponses);
    expect(dropped.derived.implementationSelection).toEqual(cursors.derived.implementationSelection);
    expect(decide({ start, cursors: dropped })).toEqual([{ type: "publish-ballot-batch", stepId: "R6.ballot", round: 3 }]);
    const republished = { ...dropped, ballotBatches: [...dropped.ballotBatches,
      publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: ["codex"], round: 3, commitSha: "9".repeat(40) })] };
    const successor = computeConsensusDerived(republished, 3, now)!;
    expect(successor.consensusPin).toBe(revision.productPin);
    expect(successor.supersedes).toBe(conclusion.decisionId);
    expect(successor.algorithm).toBe("unanimous-active-roster-v1");
    const final = { ...republished, derived: { ...republished.derived, consensus: successor } };
    expect(decide({ start, cursors: final })).toEqual([{ type: "advance-step", from: "R6.ballot", to: "R7.finalize", round: null }]);
    expect(deriveBoundInputs(start, final, "R7.finalize", null)[0]?.commitSha).toBe(revision.productPin);
  });

  it.each([null, "https://github.com/acme/app/pull/4"])(
    "preserves checked finalization across a late drop and retries publication with stored URL %s", async (url) => {
      const { paths, start, cursors, mirror, now, revision } = terminalFixture();
      writeFileSync(paths.start, JSON.stringify({ ...start, prPolicy: "coord-merged" }));
      writeFileSync(paths.issueSnapshot, JSON.stringify({ repository: "acme/app", number: 1,
        title: "Conclude development", body: "", url: "https://github.com/acme/app/issues/1" }));
      const finalSha = "9".repeat(40);
      const finalization = { stepId: "R7.finalize", agent: "codex", round: null, submissionSha: "8".repeat(40),
        productPin: finalSha, path: ".signals/issue-1/finalization-ready-codex.json", acceptedAt: now,
        checkResults: [{ name: "check", argv: ["pnpm", "check"], exitCode: 0 }] };
      const publication = { status: "failed", finalSha, branch: "issue-1/codex-final", url,
        error: url === null ? "GitHub unavailable" : "protected branch", attempts: 1 };
      writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors,
        issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
        derived: { ...cursors.derived, consensus: computeConsensusDerived(cursors, 3, now) },
        accepted: [...cursors.accepted, finalization, { stepId: "R6.follow-up", agent: "claude", round: 3,
          submissionSha: "7".repeat(40), path: ".signals/issue-1/follow-up-ready-claude-round-3.json", acceptedAt: now,
          followUp: { number: 2, url: "https://github.com/acme/app/issues/2", revisionCommitSha: revision.productPin } }],
        publication }));
      const dropped = dropOwnerAgent(paths, "claude");
      expect(dropped.publication).toEqual(publication);
      expect(dropped.accepted).toContainEqual(finalization);
      const batch = publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: ["codex"], round: 3,
        commitSha: "6".repeat(40), batchId: randomUUID(), status: "pending" });
      writeCursorsState(paths, cursorsStateSchema.parse({ ...dropped, ballotBatches: [...dropped.ballotBatches, batch] }));
      const fetch = vi.spyOn(mirror, "fetchBranch").mockRejectedValue(new Error("network timeout"));
      const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue(undefined);
      const opener = vi.fn(async (input: { body: string }) => {
        expect(input.body).toContain("Remaining active agents unanimously approved revision 3");
        expect(input.body).toContain("Dropped agents: claude");
        expect(input.body).toContain("https://github.com/acme/app/issues/2");
        expect(input.body).not.toContain("not unanimous approval");
        return { url: "https://github.com/acme/app/pull/4" };
      });
      const merger = vi.fn(async () => undefined);
      const loop = () => new CoordinatorRunLoop(paths, { mirror, inspectRange: unknownRange, tmux: null, log: () => undefined,
        pullRequestOpener: opener, pullRequestMerger: merger });
      const waiting = await loop().runTick();
      expect(waiting.issueCursor.stepId).toBe("R6.ballot");
      expect(waiting.publication).toEqual(publication);
      expect(publish).not.toHaveBeenCalled();
      expect(opener).not.toHaveBeenCalled();
      expect(merger).not.toHaveBeenCalled();
      fetch.mockResolvedValue({ ok: true, ref: "refs/remotes/origin/issue-1/coordinator-evidence", tip: batch.commitSha });
      const recovered = await loop().runTick();
      expect(recovered.derived.consensus).toMatchObject({ algorithm: "unanimous-active-roster-v1", consensusPin: revision.productPin });
      expect(recovered.accepted).toContainEqual(finalization);
      expect(recovered.publication).toMatchObject({ status: "completed", finalSha, url: "https://github.com/acme/app/pull/4", attempts: 2 });
      expect(recovered.completed).toBe(true);
      expect(publish).toHaveBeenCalledExactlyOnceWith(finalSha, publication.branch);
      expect(opener).toHaveBeenCalledTimes(url === null ? 1 : 0);
      expect(merger).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/acme/app/pull/4" });
      expect(recovered.agents.codex?.actionId).toBeNull();
    }
  );
});

describe("independent final review", () => {
  const pins = { implementation: gitShaFixture("implementation"), revision: gitShaFixture("revision"), fixed: gitShaFixture("fixed") };
  /** An agreed revision whose approved plan and file map have their full voting record. */
  const agreedFixture = (roster: string[], round: number, planVotes: Record<string, string> = {}) => {
    const { paths } = fixture({ origin: "https://github.com/acme/app.git", prPolicy: "coord-merged", roster });
    const now = "2026-08-11T12:00:00.000Z";
    const saved = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...saved, finalReviewer: "claude",
      agents: saved.agents.map((agent) => ({ ...agent, delivery: "both", harnessProcess: agent.id })) }));
    writeFileSync(paths.issueSnapshot, JSON.stringify({ repository: "acme/app", number: 1, title: "Issue", body: "Body", url: "https://github.com/acme/app/issues/1" }));
    const submission = (stepId: "R3.plan-revise" | "R4.implement" | "R6.revise", at: number | null, extra: object) => ({ stepId, agent: "codex", round: at,
      submissionSha: gitShaFixture(stepId), path: STEP_DEFINITIONS[stepId].requiredPath(1, "codex", at), acceptedAt: now, ...extra });
    const drafts = roster.map((agent) => ({ stepId: "R2.plan", agent, round: null, submissionSha: gitShaFixture(`plan-${agent}`), path: ".plans/issue-1/plan.md", acceptedAt: now }));
    const plan = submission("R3.plan-revise", 1, { approvedPaths: ["src/a.ts"] });
    const implementation = submission("R4.implement", null, { productPin: pins.implementation });
    const batch = (kind: BallotBatch["kind"], at: number, voters = roster) =>
      publishedBallotBatchFixture({ kind, activeRoster: voters, round: at, batchId: randomUUID(), commitSha: gitShaFixture(randomUUID()) });
    const decision = (kind: string, input: object) => ({ kind, algorithm: "plurality-active-roster-v1", inputSetHash: "b".repeat(64), activeRoster: roster,
      inputs: [input], decisionId: `${kind}:${"b".repeat(64)}`, supersedes: null, decidedAt: now });
    const amendment = { sequence: 1, request: { agent: "codex", commitSha: gitShaFixture("request"), path: ".signals/issue-1/request.json" },
      proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: saved.issueSessionId, agent: "codex", actionId: actionIdFor("codex"),
        inputSetHash: "e".repeat(64), scopeHash: "f".repeat(64), explanation: "Regression", additionalPaths: [{ path: "test/a.test.ts", reason: "Regression" }] },
      plans: [{ agent: "codex", commitSha: plan.submissionSha, path: plan.path }], activeRoster: roster, resume: { stepId: "R4.implement", round: null },
      requestedAt: now, outcome: "approved", evidenceSha: gitShaFixture("votes"), ballots: [], rationale: "Approved", decidedAt: now };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...readCursorsState(paths), amendments: [amendment], amendmentSequence: 1,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round },
      accepted: [...drafts, plan, implementation, submission("R6.revise", round, { productPin: pins.revision })],
      derived: { consensus: null,
        planSelection: { ...decision("plan-selection", { kind: "plan", agent: "codex", submissionSha: gitShaFixture("plan"), path: ".plans/issue-1/plan.md" }), selectedAgents: ["codex"] },
        implementationSelection: { ...decision("implementation-selection", { kind: "implementation", agent: "codex", submissionSha: implementation.submissionSha,
          path: implementation.path, productPin: pins.implementation }), winner: "codex", reviser: "codex", implementationPin: pins.implementation } },
      acceptedResponses: [...(["R3.plan-verify", "R6.ballot"] as const).flatMap((stepId) => roster.map((agent) =>
        acceptedResponseFixture({ stepId, agent, round: stepId === "R6.ballot" ? round : 1, disposition: "approve" }))),
      ...roster.flatMap((agent) => [acceptedResponseFixture({ stepId: "R3.plan-ballot", agent, choice: planVotes[agent] ?? "codex" }),
        acceptedResponseFixture({ stepId: "R5.compare-ballot", agent, choice: "codex" })])],
      ballotBatches: [batch("plan-verify-ballot-batch", 1), batch("consensus-ballot-batch", round)] }));
    const mirror = new BareMirror(paths.mirror, saved.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    const tick = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined }).runTick();
    /** Publish the remaining voters' ballots, as the coordinator does after a drop. */
    const republish = (voters: string[]) => mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current,
      ballotBatches: [...current.ballotBatches, batch("consensus-ballot-batch", round, voters)] }));
    const evidence = (stepId: "R6.final-review" | "R6.final-fix", agent: string, at: number, extra: object) => mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({ ...current, finalReview: { ...current.finalReview, assignment: null },
        accepted: [...current.accepted, { stepId, agent, round: at, acceptedAt: now, submissionSha: gitShaFixture(`${stepId}-${at}`),
          path: STEP_DEFINITIONS[stepId].requiredPath(1, agent, at), ...extra }] }));
    const start = () => readStartState(paths);
    /** What the coordinator would have ordered this round to read. */
    const common = (stepId: "R6.final-review" | "R6.final-fix", at: number) => ({ actionId: actionIdFor("r"),
      inputSetHash: computeInputSetHash(deriveBoundInputs(start(), readCursorsState(paths), stepId, at)) });
    const review = (agent: string, at: number, reviewedSha: string, findings: object[]) => evidence("R6.final-review", agent, at,
      { finalReview: { ...common("R6.final-review", at), reviewedSha, verdict: "Reviewed.", findings } });
    const block = (agent: string, at: number, reviewedSha: string) => review(agent, at, reviewedSha,
      [{ id: "B1", severity: "blocking", path: "src/a.ts", line: 1, rule: "Rule.", failure: "Failure." }]);
    const answer = (at: number, parentSha: string, productPin: string, extra: object = {}) => evidence("R6.final-fix", "codex", at, { productPin, ...extra,
      finalFix: { ...common("R6.final-fix", at), parentSha, reviewSubmissionSha: gitShaFixture(`R6.final-review-${at}`),
        dispositions: [{ id: "B1", disposition: productPin === parentSha ? "rejected" : "fixed", explanation: "Because." }] } });
    /** Nothing may be authorized: no cleanup input, no further order and no merge. */
    const expectStopped = async () => {
      const orders = (state: CursorsState) => Object.values(state.agents).map((agent) => agent.actionId);
      const before = orders(readCursorsState(paths));
      const cursors = await tick();
      expect(cursors.issueCursor.stepId).not.toBe("R7.finalize");
      expect(cursors.finalReview?.assignment).toBeNull();
      expect(orders(cursors)).toEqual(before);
      expect(deriveBoundInputs(start(), cursors, "R7.finalize", null)).toEqual([]);
      expect(finalReviewOutcome(start(), cursors).merges).toBe(false);
    };
    return { paths, mirror, tick, republish, review, block, answer, expectStopped, start };
  };

  it.each([false, true])("finalizes the agreed product, not the original implementation, after an early drop to one (fix accepted: %s)", async (fixed) => {
    const run = agreedFixture(["claude", "codex"], 1);
    const entered = await run.tick();
    expect(entered.issueCursor).toMatchObject({ stepId: "R6.final-review", round: 1 });
    expect(entered.reviewVerification).toBeUndefined(); // Started before the feature: no review checks.
    if (fixed) {
      run.block("claude", 1, pins.revision);
      run.answer(1, pins.revision, pins.fixed);
    }
    dropOwnerAgent(run.paths, "claude");
    run.republish(["codex"]);
    const after = await run.tick();
    expect(after.issueCursor.stepId).toBe("R7.finalize");
    expect(deriveBoundInputs(run.start(), after, "R7.finalize", null)).toMatchObject([{ kind: "consensus", commitSha: fixed ? pins.fixed : pins.revision }]);
    const outcome = finalReviewOutcome(run.start(), after);
    expect(outcome.skipped).toContain("no eligible reviewer: claude was dropped");
    expect(outcome.merges).toBe(!fixed);
    expect(outcome.unreviewed).toEqual(fixed ? { from: pins.revision, to: pins.fixed } : null);
    expect(readJournal(run.paths).filter((event) => event.type === "final-review-skipped")).toHaveLength(1);
  });

  it.each([[1, false], [1, true], [3, false]])("keeps the approved plan, amendment and review history when the roster shrinks to two (agreed in round %s, fix accepted: %s)", async (round, answered) => {
    const run = agreedFixture(["claude", "codex", "antigravity"], round);
    await run.tick();
    run.block("claude", 1, pins.revision);
    const before = buildOrder(run.paths, run.start(), await run.tick(), "codex", "R6.final-fix", 1);
    expect(before.approvedPaths).toEqual(["src/a.ts", "test/a.test.ts"]);
    if (answered) run.answer(1, pins.revision, pins.fixed);
    const { accepted } = readCursorsState(run.paths);
    dropOwnerAgent(run.paths, "claude");
    // Only the ballots of the remaining voters are published again; nothing is planned or built again.
    expect(readCursorsState(run.paths)).toMatchObject({ accepted, issueCursor: { stepId: "R6.ballot", round } });
    run.republish(["codex", "antigravity"]);
    const after = await run.tick();
    expect(after.issueCursor).toMatchObject(answered ? { stepId: "R6.final-review", round: 2 } : { stepId: "R6.final-fix", round: 1 });
    expect(after.derived.consensus?.activeRoster).toEqual(["codex", "antigravity"]);
    expect(await resolveApprovedPaths(run.mirror, after, "R6.final-fix")).toEqual(before.approvedPaths);
    const again = buildOrder(run.paths, run.start(), after, "codex", "R6.final-fix", 1);
    expect({ inputs: again.inputs, scopeHash: again.scopeHash }).toEqual({ inputs: before.inputs, scopeHash: before.scopeHash });
    expect(again.inputs.filter((input) => input.kind === "prior-revision")).toMatchObject([{ commitSha: pins.revision }]);
    // The dropped reviewer's accepted round stands; one other agent takes the next.
    if (!answered) run.answer(1, pins.revision, pins.fixed);
    if (!answered) await run.tick();
    const next = await run.tick();
    expect(next.accepted.slice(0, accepted.length)).toEqual(accepted);
    expect(next.finalReview?.assignment).toMatchObject({ agent: "antigravity", round: 2, targetSha: pins.fixed });
    expect(deriveBoundInputs(run.start(), next, "R6.final-review", 2).map((input) => input.kind)).toEqual(["selected-plan", "review-target", "final-review", "final-fix"]);
  });

  it("withdraws the agreed revision and its reviews when the remaining votes elect another plan", async () => {
    const run = agreedFixture(["claude", "codex", "antigravity"], 1, { codex: "antigravity", antigravity: "claude" });
    await run.tick();
    run.block("claude", 1, pins.revision);
    dropOwnerAgent(run.paths, "claude");
    const after = readCursorsState(run.paths);
    expect(after.issueCursor.stepId).toBe("R3.plan-ballot");
    expect(after.finalReview).toBeUndefined();
    expect(after.accepted.every((entry) => entry.stepId === "R2.plan")).toBe(true);
  });

  it.each(["missing", "no longer an approval", "a different response", "from another batch"])("stops when a former voter's plan approval is %s", async (change) => {
    const run = agreedFixture(["claude", "codex", "antigravity"], 3);
    await run.tick();
    run.block("claude", 1, pins.revision);
    dropOwnerAgent(run.paths, "claude");
    run.republish(["codex", "antigravity"]);
    mutateCursorsState(run.paths, (current) => cursorsStateSchema.parse({ ...current,
      ballotBatches: change !== "from another batch" ? current.ballotBatches
        : current.ballotBatches.map((batch) => batch.kind === "plan-verify-ballot-batch" ? { ...batch, batchId: randomUUID() } : batch),
      acceptedResponses: current.acceptedResponses.flatMap((vote) => vote.agent !== "claude" || vote.stepId !== "R3.plan-verify" || change === "from another batch" ? [vote]
        : change === "missing" ? [] : [change === "a different response" ? { ...vote, responseSha256: "0".repeat(64) } : { ...vote, disposition: "revise" as const }]) }));
    await run.expectStopped();
    expect(await resolveApprovedPaths(run.mirror, readCursorsState(run.paths), "R6.final-fix")).toEqual([]);
  });

  it.each([null, "R6.final-review", "R6.final-fix"])("replays reviews and fixes only with the exact inputs of their round (corrupted: %s)", async (corrupted) => {
    const run = agreedFixture(["claude", "codex"], 1);
    await run.tick();
    run.block("claude", 1, pins.revision);
    // This answer keeps the commit and proposes a check, neither of which was there for review 1.
    run.answer(1, pins.revision, pins.revision, { checkProposal: { implementationCommitSha: pins.revision, commands: [{ name: "extra", argv: ["true"] }],
      entryPointPaths: ["package.json"], description: "Extra check" } });
    run.block("claude", 2, pins.revision);
    run.answer(2, pins.revision, pins.fixed);
    run.review("claude", 3, pins.fixed, []);
    mutateCursorsState(run.paths, (current) => cursorsStateSchema.parse({ ...current, accepted: current.accepted.map((entry) =>
      entry.stepId !== corrupted || entry.round !== 1 ? entry : { ...entry,
        ...(entry.finalReview === undefined ? {} : { finalReview: { ...entry.finalReview, inputSetHash: "0".repeat(64) } }),
        ...(entry.finalFix === undefined ? {} : { finalFix: { ...entry.finalFix, inputSetHash: "0".repeat(64) } }) }) }));
    if (corrupted !== null) return run.expectStopped();
    const after = await run.tick();
    expect(after.issueCursor.stepId).toBe("R7.finalize");
    expect(deriveBoundInputs(run.start(), after, "R7.finalize", null)[0]).toMatchObject({ kind: "consensus", commitSha: pins.fixed });
    expect(finalReviewOutcome(run.start(), after)).toMatchObject({ merges: true, warnings: [] });
  });

  /** A scripted terminal and hooks for the reviewer; every tick uses a new coordinator. */
  const reviewerFixture = async (reported = true, reviewer = "claude") => {
    const run = agreedFixture([reviewer, "codex"], 1);
    const { paths, mirror } = run;
    let clock = Date.parse("2026-08-11T13:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const earlier = actionIdFor(reviewer, 7);
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current,
      agents: { ...current.agents, [reviewer]: { ...current.agents[reviewer], lastAcceptedActionId: earlier } } }));
    const observe = (kind: Parameters<typeof observeAgentLifecycle>[2]["kind"], sessionId?: string, reviewLaunch?: string) => {
      clock += 1000;
      observeAgentLifecycle(paths, reviewer, { kind, eventName: kind, sessionId, reviewLaunch, turnId: "turn" }, now());
    };
    if (reported) observe("session-start", "old");
    orderAgentAction(paths, reviewer, earlier, "d".repeat(64), now());
    if (reported) observe("prompt-submitted", "old");
    const pane = { windowId: "@1", paneId: "%1", panePid: 100, dead: false, token: null as string | null };
    const script = { crash: null as "before" | "after" | null, launches: 0, sends: [] as string[], unseen: false, reminders: 0, texts: [] as [string, string][], beforeText: null as (() => void) | null,
      /** Restart attempts that were saved, and whether tmux refuses to carry them out. */
      attempts: 0, refuse: false, screen: "", nudge: null as ((reserve: () => void) => object) | null };
    const terminal = {
      target: (issue: number, agent: string) => `coord-${issue}:${agent}`,
      inspectPane: async () => script.unseen ? { alive: false, foreground: "", ownerTyping: false, inputOff: false, unknown: true }
        : { alive: !pane.dead, foreground: reviewer, ownerTyping: false, inputOff: false },
      capturePane: async () => script.screen, identifyPane: async () => script.unseen ? null : { ...pane },
      // Like tmux, an ordinary restore relaunches the CLI in every dead pane it is given.
      ensureSession: async (_issue: number, agents: { id: string }[]) => {
        if (!pane.dead || !agents.some((agent) => agent.id === reviewer)) return;
        Object.assign(pane, { panePid: pane.panePid + 1, dead: false });
        script.launches += 1;
      },
      openOwnerAgentClients: async () => ({ status: "already-open", count: 2 }),
      restartPane: async (_issue: number, _agent: unknown, _seen: unknown, token: string, begin: () => void) => {
        begin();
        script.attempts += 1;
        if (script.crash === "before") throw new Error("coordinator stopped");
        if (script.refuse) return { status: "deferred", reason: "its terminal refused the restart: bad command" };
        Object.assign(pane, { panePid: pane.panePid + 1, dead: false, token });
        script.launches += 1;
        if (script.crash === "after") throw new Error("coordinator stopped");
        return { status: "restarted" };
      },
      remind: async (_issue: number, agent: { id: string }, text: string, assert: () => void, onBegin: () => void) => {
        onBegin();
        // A relaunch between keys must stop the rest.
        if (script.beforeText !== null) { script.beforeText(); assert(); }
        if (agent.id === reviewer) script.reminders += 1;
        script.texts.push([agent.id, text]);
        return { status: "sent", reason: "sent", stage: "complete" };
      },
      nudge: async (_issue: number, agent: { id: string }, _path: string, _assert: () => void, actionId: string, _digest: string, reserve: () => void) => {
        if (agent.id === reviewer && script.nudge !== null) return script.nudge(reserve);
        reserve();
        if (agent.id === reviewer) script.sends.push(actionId);
        return { status: "sent", reason: "sent", stage: "complete" };
      }
    } as unknown as TerminalAdapter;
    const messages: string[] = [];
    const loop = () => new CoordinatorRunLoop(paths, { mirror, terminal, now, log: (text) => messages.push(text), sleep: async () => undefined,
      transcriptRoots: { claude: null, codex: null } });
    const tick = () => { clock += 1000; return loop().runTick(); };
    const runtime = agentRuntimePaths(paths, reviewer);
    const assignment = () => readCursorsState(paths).finalReview!.assignment!;
    const idle = () => { observe("stopped", "old"); recordAgentReady(paths, reviewer, earlier, now()); };
    return { ...run, messages, loop, tick, observe, idle, pane, script, runtime, assignment, now, advance: (ms: number) => { clock += ms; },
      /** The owner presses `n` for the reviewer, which the next poll handles first. */
      remind: () => {
        const coordinator = loop();
        coordinator.reminders().find((entry) => entry.label === reviewer)!.request();
        clock += 1000;
        return coordinator.runTick();
      },
      /** What starting coord does to the terminals. */
      startup: () => loop().restoreTerminals() };
  };

  const restartedAgy = async () => {
    const run = await reviewerFixture(true, "antigravity");
    await run.tick();
    await run.tick();
    run.idle();
    await run.tick();
    const token = run.assignment().restart!.token;
    return { ...run, token, release: (hold: { id: string }) => setOwnerPause(run.paths, false, { hold: hold.id }, run.now()) };
  };

  it.each(["during send", "after hold"])("delivers once when Antigravity identifies the review conversation %s", async (when) => {
    const { paths, runtime, start, mirror, token, tick, assignment, script, observe, advance, release, remind, messages } = await restartedAgy();
    const { actionId, round } = assignment();
    const entry = () => readAgentLifecycle(paths).agents.antigravity!;
    if (when === "after hold") {
      advance(300_000);
      const held = await tick();
      expect(held.holds).toMatchObject([{ reason: "unobservable" }]);
      observe("status", "unrelated");
      expect((await tick()).paused).toBe(true);
      release(held.holds[0]!);
      await tick();
      expect(existsSync(runtime.action)).toBe(false);
      expect(entry().sessionId).toBe("old");
    } else {
      script.nudge = (reserve) => {
        reserve();
        script.sends.push(actionId);
        observe("status", "real", token);
        return { status: "sent", reason: "sent", stage: "complete" };
      };
    }
    observe("status", undefined, token);
    observe("status", "other", randomUUID());
    await tick();
    expect(script.sends).toEqual([actionId]);
    const injected = entry().action!;
    expect(injected).toMatchObject({ actionId, delivery: "injected" });
    if (when === "after hold") {
      // A stop just after writing the order must not charge another send on adoption.
      mutateCursorsState(paths, (state) => ({ ...state, agents: { ...state.agents,
        antigravity: { ...state.agents.antigravity!, status: "idle", actionDigest: null } } }));
      await tick();
      await remind();
      advance(300_000);
      const held = await tick();
      expect(held.holds).toMatchObject([{ reason: "unobservable" }]);
      observe("status", "unrelated");
      release(held.holds[0]!);
      await tick();
      observe("tool-activity", "real", token);
      const before = entry().action;
      observe("status", "real", token);
      expect(entry().action).toEqual(before);
    }
    observe("status", "other");
    observe("status", "old", token);
    await tick();
    expect(assignment()).toMatchObject({ actionId, sessionId: "real", waiting: null });
    expect(entry()).toMatchObject({ sessionId: "real", retiredSessionIds: ["old"], freshSession: false,
      action: { delivery: "injected", injectedAt: injected.injectedAt, sentHoldGeneration: injected.sentHoldGeneration } });
    script.screen = "idle";
    for (let i = 0; i < 3; i++) { advance(300_000); await tick(); }
    expect(script).toMatchObject({ launches: 1, sends: [actionId], reminders: 0 });
    expect(messages.join("\n")).not.toContain("no longer the session confirmed");
    const order = buildOrder(paths, start(), readCursorsState(paths), "antigravity", "R6.final-review", round, actionId);
    vi.spyOn(mirror, "fetchBranch").mockResolvedValue({ ok: true, ref: "refs/remotes/origin/issue-1/antigravity", tip: "a".repeat(40) });
    vi.spyOn(mirror, "isReachable").mockResolvedValue(true);
    vi.spyOn(mirror, "readBlob").mockImplementation(async (_, path) => path !== order.requiredPath ? null :
      `Action: ${actionId}\nRound: 1\nInput set hash: ${computeInputSetHash(order.inputs)}\nReviewed commit: ${pins.revision}\n\n` +
      "## Findings\n\nNone\n\n## Verdict\n\nOutcome: no blockers\nThe whole change was read.\n");
    writeFileSync(runtime.complete, "a".repeat(40));
    expect((await tick()).issueCursor.stepId).toBe("R7.finalize");
    expect(readJournal(paths).filter((event) => event.type === "final-review-accepted")).toHaveLength(1);
  });

  it.each(["no mark", "wrong mark", "old PID", "invocation", "owner ID"])("blocks an unproven or used Antigravity launch (%s)", async (why) => {
    const { token, observe, pane, tick, runtime, script, remind } = await restartedAgy();
    if (why === "no mark") pane.token = null;
    if (why === "wrong mark") pane.token = randomUUID();
    if (why === "old PID") pane.panePid = 100;
    if (why === "invocation") observe("tool-activity", undefined, token);
    observe("status", undefined, token);
    if (why === "owner ID") observe("status", "owner", token);
    await tick();
    await remind();
    expect(existsSync(runtime.action)).toBe(false);
    expect(script).toMatchObject({ sends: [], reminders: 0 });
  });

  it.each([undefined, "early"])("guards the first owner copy without spending automatic credit (initial ID %s)", async (id) => {
    const { paths, token, observe, tick, script, assignment, remind } = await restartedAgy();
    observe("status", id, token);
    script.nudge = () => ({ status: "busy", reason: "owner-typing", stage: "gate" });
    await tick();
    expect(assignment().restart?.firstSend).toBeUndefined();
    // The automatic check still refuses the screen; the owner's copy does not ask it.
    const sent = await remind();
    expect(sent.actionSafety.antigravity?.sends).toBe(0);
    expect(assignment().restart?.firstSend?.digest).toBe(sent.agents.antigravity!.actionDigest);
    if (!id) {
      await remind();
      observe("status", "real", token);
    }
    await tick();
    expect(script).toMatchObject({ reminders: 1, sends: [] });
    expect(script.texts).toEqual([["antigravity", expect.stringContaining(assignment().actionId)]]);
    expect(readAgentLifecycle(paths).agents.antigravity).toMatchObject({
      sessionId: id ?? "real", sessionUsed: true, action: { delivery: "injected" }
    });
  });

  it("keeps owner text from a reviewer whose review is unsent, but not from the others", async () => {
    const { paths, loop, script } = await restartedAgy();
    const entry = () => readAgentLifecycle(paths).agents.antigravity;
    const before = entry();
    const coordinator = loop();
    for (const text of [undefined, "use the smaller fix"]) {
      for (const item of coordinator.reminders()) item.request(text);
    }
    await coordinator.runTick();
    expect(script.texts).toEqual([["codex", WAKE_UP_TEXT], ["codex", "use the smaller fix"]]);
    expect(entry()).toEqual(before);
    expect(readJournal(paths).filter((event) => event.agent === "antigravity" && event.details.owner === true)).toMatchObject(
      ["wake-up", "guidance"].map((messageKind) => ({ type: "nudge-deferred", details: { messageKind, outcome: "failed",
        detail: expect.stringContaining("its final review has not been sent yet") } })));
  });

  it.each(["same", "before", "during"])("sends owner text after the review only to the launch it was given to (relaunch: %s)", async (relaunch) => {
    const { paths, token, observe, tick, script, remind, loop, messages } = await restartedAgy();
    observe("status", "real", token);
    script.nudge = () => ({ status: "busy", reason: "owner-typing", stage: "gate" });
    await tick(); await remind();
    script.texts.length = 0;
    const change = () => mutateCursorsState(paths, (state) => ({ ...state, finalReview: { ...state.finalReview!, assignment: {
      ...state.finalReview!.assignment!, restart: { ...state.finalReview!.assignment!.restart!, token: randomUUID() } } } }));
    if (relaunch === "before") change();
    script.beforeText = relaunch === "during" ? change : null;
    const coordinator = loop();
    coordinator.reminders().find((item) => item.label === "antigravity")!.request("one more thing");
    await coordinator.runTick();
    expect(script.texts).toEqual(relaunch === "same" ? [["antigravity", "one more thing"]] : []);
    if (relaunch !== "same") expect(messages.join("\n")).toContain("antigravity: guidance ");
  });

  it.each([undefined, "one more thing"])("keeps other owner text from a relaunched reviewer until its new launch gets the review (%s)", async (text) => {
    const { paths, token, observe, tick, script, remind, loop, pane, release, runtime, assignment } = await restartedAgy();
    observe("status", undefined, token);
    script.nudge = () => ({ status: "busy", reason: "owner-typing", stage: "gate" });
    await tick(); await remind();
    pane.dead = true;
    release((await tick()).holds[0]!);
    await tick();
    const relaunched = assignment().restart!;
    expect(relaunched.token).not.toBe(token);
    observe("status", undefined, relaunched.token);
    // The first launch's delivery is still on record.
    expect(readAgentLifecycle(paths).agents.antigravity!.action).toMatchObject({ actionId: assignment().actionId, delivery: "injected" });
    script.texts.length = 0;
    const ask = async (guidance?: string) => {
      const coordinator = loop();
      coordinator.reminders().find((item) => item.label === "antigravity")!.request(guidance);
      await coordinator.runTick();
    };
    // Without its action file, `n` would be a check-in.
    const action = readFileSync(runtime.action);
    if (text === undefined) rmSync(runtime.action);
    await ask(text);
    expect(script.texts).toEqual([]);
    expect(assignment().restart!.firstSend).toBeUndefined();
    writeFileSync(runtime.action, action);
    await ask();
    expect(script.texts).toEqual([["antigravity", expect.stringContaining(assignment().actionId)]]);
    expect(assignment().restart!.firstSend).toBeDefined();
  });

  it("keeps an uncertain first copy spent until a proven relaunch after exit", async () => {
    const { token, observe, pane, tick, script, assignment, release, advance } = await restartedAgy();
    observe("status", undefined, token);
    script.nudge = (reserve) => { reserve(); throw new Error("lost tmux"); };
    const held = await tick();
    expect(held.holds).toMatchObject([{ reason: "delivery-uncertain" }]);
    script.nudge = null;
    release(held.holds[0]!);
    advance(120_000);
    await tick();
    expect(script.sends).toEqual([]);
    pane.dead = true;
    const gone = await tick();
    expect(gone.holds).toMatchObject([{ reason: "harness-gone" }]);
    release(gone.holds[0]!);
    await tick();
    observe("status", "late", token);
    advance(300_000);
    observe("status", undefined, assignment().restart!.token);
    await tick();
    expect(script).toMatchObject({ launches: 2, sends: [assignment().actionId] });
  });

  it("keeps the reviewer in place until its pinned Node is available", async () => {
    const { paths, tick, idle, script, assignment } = await reviewerFixture();
    const start = readStartState(paths);
    const root = join(paths.coordRoot, "..", "reviewer");
    mkdirSync(root);
    writeFileSync(paths.start, JSON.stringify({ ...start, agents: start.agents.map(agent =>
      agent.id === "claude" ? { ...agent, root } : agent) }));
    const pin = join(root, ".nvmrc");
    writeFileSync(pin, "99.99.99\n");
    vi.stubEnv("NVM_DIR", root);
    try {
      await tick();
      await tick();
      idle();
      await tick();
      expect(assignment()).toMatchObject({ restart: null, waiting: expect.stringContaining("nvm install 99.99.99") });
      expect(script.attempts).toBe(0);
      rmSync(pin);
      await tick();
      expect(script.launches).toBe(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it("restarts the reviewer once and publishes only to a proven new and unused session, through every restart of coord", async () => {
    const { paths, tick, observe, idle, pane, script, runtime, assignment, now, advance } = await reviewerFixture();
    const untouched = () => { expect(existsSync(runtime.action)).toBe(false); expect(script.sends).toEqual([]); };
    await tick(); // consensus
    await tick();
    const { actionId } = assignment();
    // The reviewer's last turn is still running, so its process stays, even with a receipt already written.
    writeFileSync(runtime.ready, `ready ${actionIdFor("claude", 7)}\n`);
    await tick();
    expect(assignment()).toMatchObject({ actionId, restart: null, waiting: "its last turn has not finished" });
    idle();
    script.crash = "before"; // saved, but the process was never replaced
    await expect(tick()).rejects.toThrow("coordinator stopped");
    expect(script.launches).toBe(0);
    script.crash = "after"; // replaced, but coord stopped before hearing so
    await expect(tick()).rejects.toThrow("coordinator stopped");
    script.crash = null;
    await tick();
    observe("status", "old"); // the exiting session's last report proves nothing
    await tick();
    expect(script.launches).toBe(1);
    expect(pane.token).toBe(assignment().restart!.token);
    // Time alone proves nothing either: coord asks the owner, and a release does not restart it again.
    advance(300_000);
    const held = await tick();
    expect(held.holds).toMatchObject([{ agent: "claude", actionId, reason: "unobservable" }]);
    setOwnerPause(paths, false, { hold: held.holds[0]!.id }, now());
    await tick();
    expect(script.launches).toBe(1);
    untouched();
    observe("status", "new");
    await tick();
    expect(readAction(runtime.action).actionId).toBe(actionId);
    expect(assignment()).toMatchObject({ actionId, sessionId: "new", waiting: null });
    expect(script.sends).toEqual([actionId]);

    // Stopping between the file write and the cursor save adopts the published file.
    const { actionDigest } = readCursorsState(paths).agents.claude!;
    mutateCursorsState(paths, (current) => ({ ...current, agents: { ...current.agents, claude: { ...current.agents.claude!, status: "idle", actionDigest: null } } }));
    await tick();
    expect(readCursorsState(paths).agents.claude).toMatchObject({ actionId, status: "ordered", actionDigest });
    expect(script).toMatchObject({ launches: 1, sends: [actionId] });
    expect(readJournal(paths).filter((event) => event.type === "final-review-assigned")).toHaveLength(1);
  });

  it.each(["session", "terminal", "terminal after a while"])("asks the owner when it cannot identify the reviewer's %s before a restart, and keeps the review", async (missing) => {
    const { paths, tick, observe, idle, script, assignment, now, advance } = await reviewerFixture(missing !== "session");
    script.unseen = missing === "terminal";
    await tick();
    await tick();
    const { actionId } = assignment();
    if (missing === "terminal after a while") {
      // A reviewer still at work is seen, so no time limit applies to it, and a short gap needs nobody.
      advance(7_200_000);
      for (const unseen of [false, true, false, true]) {
        script.unseen = unseen;
        expect((await tick()).holds).toEqual([]);
        // Each gap starts its own wait.
        expect(assignment()).toMatchObject(unseen ? { unidentifiedSince: now() } : { waiting: "its last turn has not finished" });
        advance(200_000);
      }
      expect((await tick()).holds).toEqual([]);
    }
    advance(300_000);
    const held = await tick();
    expect(held.holds).toMatchObject([{ agent: "claude", actionId, reason: "unobservable" }]);
    // A release allows another full wait, then coord asks again.
    setOwnerPause(paths, false, { hold: held.holds[0]!.id }, now());
    expect((await tick()).holds).toEqual([]);
    advance(300_000);
    const again = await tick();
    expect(again.holds).toMatchObject([{ actionId, reason: "unobservable" }]);
    expect(script).toMatchObject({ launches: 0, sends: [] });
    if (missing === "session") {
      skipFinalReview(paths);
      expect(readCursorsState(paths)).toMatchObject({ holds: [], paused: false, finalReview: { assignment: null, skipped: { by: "owner" } } });
      return;
    }
    // Once it is seen again the same review goes on.
    setOwnerPause(paths, false, { hold: again.holds[0]!.id }, now());
    script.unseen = false;
    idle();
    await tick();
    observe("status", "new");
    await tick();
    expect(assignment()).toMatchObject({ actionId, sessionId: "new" });
    expect(script).toMatchObject({ launches: 1, sends: [actionId] });
  });

  /** Up to the first send: a reviewer restarted once, with its review published to session "new". */
  const publishedFixture = async () => {
    const run = await reviewerFixture();
    await run.tick();
    await run.tick();
    run.idle();
    await run.tick();
    run.observe("status", "new");
    return { ...run, publish: run.tick, release: (hold: { id: string }) => setOwnerPause(run.paths, false, { hold: hold.id }, run.now()) };
  };

  it("keeps a reviewer whose earlier message was never confirmed, even in a session that looks unused", async () => {
    const { paths, tick, observe, script, assignment, now } = await reviewerFixture(false);
    observe("session-start", "old");
    const sentAt = now();
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, actionSafety: { ...current.actionSafety, claude: {
      actionId: actionIdFor("claude", 7), sends: 1, lastSendAt: sentAt, reserved: true, deferrals: [], holdGeneration: 0, observationChecks: 0,
      nextObservationAt: null, activityAt: sentAt, resource: emptyResourceObservation() } } }));
    await tick();
    await tick();
    expect(readAgentLifecycle(paths).agents.claude).toMatchObject({ freshSession: true, sessionUsed: false, idleEvidence: { turnEndedAt: null } });
    expect(assignment()).toMatchObject({ restart: null, waiting: "an earlier message to it was never confirmed" });
    expect(script.attempts).toBe(0);
    // A turn that finishes after that message settles it.
    observe("prompt-submitted", "old");
    await tick();
    expect(script.attempts).toBe(0);
    observe("stopped", "old");
    recordAgentReady(paths, "claude", actionIdFor("claude", 7), now());
    await tick();
    expect(script).toMatchObject({ attempts: 1, launches: 1 });
  });

  it("retries a refused restart at most once a minute, then asks the owner", async () => {
    const { paths, tick, idle, script, assignment, advance, now } = await reviewerFixture();
    await tick();
    await tick();
    idle();
    script.refuse = true;
    for (let poll = 0; poll < 10; poll += 1) expect((await tick()).holds).toEqual([]);
    expect(script.attempts).toBe(1);
    expect(assignment().waiting).toBe("its terminal refused the restart: bad command");
    let holds = readCursorsState(paths).holds;
    for (let minute = 0; minute < 10 && holds.length === 0; minute += 1) {
      advance(60_000);
      holds = (await tick()).holds;
    }
    expect(holds).toMatchObject([{ agent: "claude", reason: "unobservable" }]);
    expect(script).toMatchObject({ attempts: 6, launches: 0 });
    expect(readJournal(paths).filter((event) => event.type === "final-review-restarted")).toHaveLength(6);
    // A release tries again at once.
    script.refuse = false;
    advance(1000);
    setOwnerPause(paths, false, { hold: holds[0]!.id }, now());
    await tick();
    expect(script).toMatchObject({ attempts: 7, launches: 1 });
  });

  it("asks the owner when the terminal of a review under way stays missing, and goes on once it is back", async () => {
    const { publish, tick, release, script, assignment, advance, now } = await publishedFixture();
    await publish();
    const { actionId } = assignment();
    advance(7_200_000); // a long review is normal
    for (const unseen of [true, false, true]) {
      script.unseen = unseen;
      expect((await tick()).holds).toEqual([]);
      expect(assignment()).toMatchObject(unseen ? { unidentifiedSince: now(), waiting: expect.stringContaining("cannot be identified") } : { waiting: null });
      if (unseen) advance(200_000);
    }
    expect((await tick()).holds).toEqual([]);
    advance(100_000);
    const held = await tick();
    expect(held.holds).toMatchObject([{ agent: "claude", actionId, reason: "unobservable" }]);
    release(held.holds[0]!);
    script.unseen = false;
    expect((await tick()).holds).toEqual([]);
    expect(assignment()).toMatchObject({ actionId, sessionId: "new", lostSessionId: null, waiting: null });
    expect(script.launches).toBe(1);
  });

  it("sends nothing to a replacement window before its CLI has reported a session", async () => {
    const { publish, tick, remind, pane, script, assignment, advance } = await publishedFixture();
    script.screen = "❯ \n-- INSERT --\n";
    await publish();
    const { actionId } = assignment();
    expect(script.sends).toEqual([actionId]);
    Object.assign(pane, { windowId: "@9", paneId: "%9", panePid: 900, token: null });
    // Long enough for the ordinary single resend to a quiet agent.
    for (let minute = 0; minute < 8; minute += 1) {
      advance(60_000);
      expect((await tick()).holds).toEqual([]);
    }
    await remind();
    expect(script).toMatchObject({ sends: [actionId], reminders: 0 });
    expect(assignment()).toMatchObject({ actionId, sessionId: "new" });
    expect(assignment().waiting).toContain("its terminal window was replaced; begin this review again with coord restart-action --agent claude");
    // In the window coord launched, both would have been sent.
    Object.assign(pane, { windowId: "@1", paneId: "%1", token: assignment().restart!.token });
    await remind();
    expect(script.reminders).toBe(1);
    for (let minute = 0; minute < 8; minute += 1) { advance(60_000); await tick(); }
    expect(script.sends).toEqual([actionId, actionId]);
  });

  it("restarts the reviewer after one release when its CLI exits just before the first send", async () => {
    const { publish, tick, release, pane, script, assignment } = await publishedFixture();
    script.nudge = () => { pane.dead = true; return { status: "gone", reason: "pane-dead", stage: "gate" }; };
    const held = await publish();
    const { actionId } = assignment();
    expect(held.holds).toMatchObject([{ agent: "claude", actionId, reason: "harness-gone" }]);
    expect(assignment()).toMatchObject({ sessionId: null, lostSessionId: "new" });
    script.nudge = null;
    release(held.holds[0]!);
    expect((await tick()).holds).toEqual([]);
    expect(script.launches).toBe(2);
  });

  it("does not take an unreadable terminal for an exit at the first send", async () => {
    const { publish, tick, script, assignment } = await publishedFixture();
    script.nudge = () => ({ status: "busy", reason: "pane-unknown", stage: "gate" });
    expect((await publish()).holds).toEqual([]);
    expect(assignment()).toMatchObject({ sessionId: "new", lostSessionId: null });
    script.nudge = null;
    await tick();
    expect(script).toMatchObject({ launches: 1, sends: [assignment().actionId] });
  });

  it("does not hand the review to a new session that was already used", async () => {
    const { tick, observe, idle, script, runtime, assignment, paths } = await reviewerFixture();
    await tick();
    await tick();
    idle();
    await tick();
    observe("status", "new");
    observe("prompt-submitted", "new"); // the owner typed first
    observe("stopped", "new");
    await tick();
    expect(assignment().waiting).toContain("used before coord could give it the review");
    expect(existsSync(runtime.action)).toBe(false);
    expect(script.sends).toEqual([]);
    // Skipping is the way out; the agreed product goes on unchanged.
    skipFinalReview(paths);
    expect(() => skipFinalReview(paths)).toThrow("nothing to skip");
    const after = await tick();
    expect(after.issueCursor.stepId).toBe("R7.finalize");
    expect(finalReviewOutcome(readStartState(paths), after)).toMatchObject({ skipped: "the owner skipped it", merges: true, chain: { pin: pins.revision } });
  });

  it("resumes the same review in a new session after its CLI exits, corrects it and accepts it once", async () => {
    const { paths, start, mirror, tick, observe, idle, pane, script, runtime, assignment, advance, startup } = await reviewerFixture();
    await tick();
    await tick();
    idle();
    await tick();
    observe("status", "new");
    await tick();
    const { actionId, round } = assignment();
    observe("prompt-submitted", "new");
    pane.dead = true;
    await startup(); // an exit while coord was stopped is left to the review as well
    const held = await tick();
    expect(held.holds).toMatchObject([{ agent: "claude", actionId, reason: "harness-gone" }]);
    await startup();
    await tick();
    expect(script.launches).toBe(1); // nothing restarts without the owner's release
    advance(60_000);
    setOwnerPause(paths, false, { hold: held.holds[0]!.id }, new Date(Date.parse(held.updatedAt) + 60_000).toISOString());
    await tick();
    expect(script.launches).toBe(2);
    expect(script.sends).toEqual([actionId]);
    observe("status", "newer");
    advance(300_000); // the ordinary wait before repeating a message
    await tick();
    await tick();
    expect(assignment()).toMatchObject({ actionId, round, sessionId: "newer", lostSessionId: null });
    expect(script.sends).toEqual([actionId, actionId]);
    observe("stopped", "new"); // late evidence from the lost session is refused
    expect(readAgentLifecycle(paths).agents.claude).toMatchObject({ sessionId: "newer", idleEvidence: { turnEndedAt: null } });

    observe("prompt-submitted", "newer");
    const order = buildOrder(paths, start(), readCursorsState(paths), "claude", "R6.final-review", round, actionId);
    const review = (outcome: string) => `Action: ${actionId}\nRound: 1\nInput set hash: ${computeInputSetHash(order.inputs)}\nReviewed commit: ${pins.revision}\n\n` +
      `## Findings\n\nNone\n\n## Verdict\n\nOutcome: ${outcome}\nThe whole change was read.\n`;
    let blob = review("blockers found");
    vi.spyOn(mirror, "fetchBranch").mockResolvedValue({ ok: true, ref: "refs/remotes/origin/issue-1/claude", tip: "a".repeat(40) });
    vi.spyOn(mirror, "isReachable").mockResolvedValue(true);
    vi.spyOn(mirror, "readBlob").mockImplementation(async (_sha, path) => path === order.requiredPath ? blob : null);
    writeFileSync(runtime.complete, "a".repeat(40));
    await tick();
    expect(readAction(runtime.action)).toMatchObject({ actionId });
    expect(readAction(runtime.action).body).toContain("the verdict contradicts the findings");
    blob = review("no blockers");
    pane.dead = true; // submitted work counts even if its session has exited since
    writeFileSync(runtime.complete, "a".repeat(40));
    await startup();
    const after = await tick();
    await tick();
    expect(after.accepted.filter((entry) => entry.stepId === "R6.final-review")).toMatchObject([{ round: 1, finalReview: { reviewedSha: pins.revision, findings: [] } }]);
    expect(after.issueCursor.stepId).toBe("R7.finalize");
    expect(script.launches).toBe(2);
    expect(readJournal(paths).filter((event) => event.type === "final-review-accepted")).toHaveLength(1);
  });

  it("holds a review whose CLI exited before its first send, and says how to go on after the whole terminal was lost", async () => {
    const { paths, tick, observe, idle, pane, script, assignment, startup } = await reviewerFixture();
    await tick();
    await tick();
    idle();
    await tick();
    observe("status", "new");
    await tick();
    const { actionId } = assignment();
    // A new terminal server: another pane, without the launch mark, where another session reports.
    Object.assign(pane, { panePid: 900, token: null });
    observe("status", "other");
    await tick();
    expect(assignment()).toMatchObject({ actionId, sessionId: "new" });
    expect(assignment().waiting).toContain("begin this review again with coord restart-action --agent claude");
    expect(script.sends).toEqual([actionId]);

    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current,
      actionSafety: { ...current.actionSafety, claude: { ...current.actionSafety.claude!, sends: 0, lastSendAt: null } } }));
    pane.dead = true;
    await startup();
    expect((await tick()).holds).toMatchObject([{ agent: "claude", actionId, reason: "harness-gone" }]);
    expect(assignment()).toMatchObject({ actionId, sessionId: null, lostSessionId: "new" });
    expect(script.launches).toBe(1);
  });
});
