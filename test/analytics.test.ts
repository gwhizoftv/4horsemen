import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildAnalytics, renderAnalytics } from "../src/analytics.js";
import { canonicalBallotPath } from "../src/ballotPublication.js";
import { evaluateElections, renderElectionSummary, summarizeStage, type ElectionStage } from "../src/electionAnalytics.js";
import { journalEventSchema, startStateSchema, type ElectionEvidence, type JournalEvent } from "../src/state.js";
import { verificationMeasurement } from "../src/verificationLog.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "support", "fixtures");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const start = startStateSchema.parse({
  formatVersion: 4,
  issue: 89,
  issueSessionId: `issue-89:${"a".repeat(40)}`,
  baselineSha: "a".repeat(40),
  profile: "consensus",
  originalRoster: ["claude", "codex"],
  branchTemplate: "issue-{issue}/{agent}",
  baseBranch: "main",
  maxRevisionRounds: 3,
  prPolicy: "owner-only",
  automationDigest: "b".repeat(64),
  automationDigestScheme: "sha256-length-prefixed-v1",
  automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
  trustedSourceCommit: "c".repeat(40),
  origin: "https://github.com/example/fixture.git",
  coordRoot: "/runtime",
  configPath: "/runtime/config.json",
  agents: [
    { id: "claude", root: "/clone-claude", launcher: "start-claude.sh", delivery: "pull" },
    { id: "codex", root: "/clone-codex", launcher: "start-codex.sh", delivery: "pull" }
  ],
  checks: [{ name: "true", argv: ["true"] }],
  pollIntervalMs: 1000,
  createdAt: "2026-08-21T00:00:00.000Z"
});

describe("verification measurements", () => {
  it("separates skips and artifact validation, sums runners, and unions concurrent wait", () => {
    const journal: JournalEvent[] = [journalEventSchema.parse({ formatVersion: 4, sequence: 0,
      at: start.createdAt, type: "started", details: { issue: start.issue } })];
    for (const [index, from, to] of [[0, 0, 10], [1, 5, 20], [2, 30, 30]]) {
      const measurement = verificationMeasurement({ trigger: "hook", phase: "precommit", inputIdentity: "index:tree",
        classification: index === 2 ? "coordination" : "product", reason: "test", command: index === 2 ? null : { name: "test", argv: ["true"] },
        exitCode: index === 1 ? 1 : 0, skipReason: index === 2 ? "evidence only" : null,
        startedAt: new Date(Date.parse(start.createdAt) + from! * 1000).toISOString(),
        completedAt: new Date(Date.parse(start.createdAt) + to! * 1000).toISOString() });
      journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: index! + 1, at: measurement.completedAt,
        type: "verification-run", details: { ...measurement, source: "advisory hook observation" } }));
    }
    journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: 4, at: start.createdAt, type: "verify-result", details: {} }));
    journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: 5, at: start.createdAt, type: "final-check", details: { durationMs: 999 } }));
    const report = buildAnalytics({ start, journal });
    expect(report.verification).toEqual({ recordedRunners: 2, skipped: 1, artifactValidations: 1,
      aggregateRunnerMs: 25_000, criticalPathWaitMs: 20_000, byPhase: { precommit: 2 },
      byTrigger: { hook: { runners: 2, runnerMs: 25_000 }, candidate: { runners: 0, runnerMs: 0 }, final: { runners: 0, runnerMs: 0 } },
      reused: 0, joined: 0, avoidedMs: 0, queueWaitMs: 0 });
    expect(renderAnalytics(report)).toContain("manual commands are unobserved");
    expect(buildAnalytics({ start, journal: journal.slice(0, 1) }).verification).toMatchObject({ recordedRunners: 0,
      aggregateRunnerMs: null, criticalPathWaitMs: null });
  });
});

describe("coordinator verification measurements", () => {
  it("splits runners by trigger, counts reused and joined results, and adds queue wait to the critical path", () => {
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    const rows: Array<[Parameters<typeof verificationMeasurement>[0], number]> = [
      [{ trigger: "hook", phase: "precommit", inputIdentity: "index:tree", classification: "product", reason: "test",
        command: { name: "lint", argv: ["lint"] }, exitCode: 0, skipReason: null, startedAt: at(0), completedAt: at(4) }, 0],
      [{ trigger: "coordinator", phase: "candidate", inputIdentity: "a..b", classification: "product", reason: "test",
        command: { name: "test:system", argv: ["sys"] }, exitCode: 0, skipReason: null, startedAt: at(20), completedAt: at(30),
        queueWaitMs: 5_000, cacheReason: "miss: no receipt" }, 0],
      [{ trigger: "coordinator", phase: "finalization", inputIdentity: "a..c", classification: "product", reason: "test",
        command: { name: "build", argv: ["build"] }, exitCode: 0, skipReason: null, startedAt: at(40), completedAt: at(43),
        cacheReason: "not cached: no cache declaration" }, 0]
    ];
    const journal: JournalEvent[] = [journalEventSchema.parse({ formatVersion: 4, sequence: 0,
      at: start.createdAt, type: "started", details: { issue: start.issue } })];
    for (const [input] of rows) {
      const measurement = verificationMeasurement(input);
      journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: journal.length, at: measurement.completedAt,
        type: "verification-run", details: measurement }));
    }
    for (const type of ["verification-reused", "verification-joined"] as const) {
      journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: journal.length, at: at(50), type,
        details: { phase: "finalization", name: "test:system", receiptId: "f".repeat(64), originalDurationMs: 10_000 } }));
    }
    const report = buildAnalytics({ start, journal });
    expect(report.verification).toMatchObject({
      recordedRunners: 3,
      byTrigger: { hook: { runners: 1, runnerMs: 4_000 }, candidate: { runners: 1, runnerMs: 10_000 }, final: { runners: 1, runnerMs: 3_000 } },
      reused: 1, joined: 1, avoidedMs: 20_000, queueWaitMs: 5_000,
      // [0,4] + [15,30] (queue wait from 15 s) + [40,43]
      criticalPathWaitMs: 22_000
    });
    expect(renderAnalytics(report)).toContain("Reused results=1; joined runs=1");
  });
});

/** One finished run with a single published election; choices maps each voter, in roster order, to a candidate. */
const electionRun = (
  issue: number, stage: ElectionStage, choices: Record<string, string>, winner: string,
  { candidates = Object.keys(choices), draw = false }: { candidates?: string[]; draw?: boolean } = {}
) => {
  const plan = stage === "plan";
  const activeRoster = Object.keys(choices);
  const kind = plan ? "plan-ballot-batch" as const : "comparison-ballot-batch" as const;
  const commitSha = "c".repeat(40), responseSha256 = "d".repeat(64), productPin = "e".repeat(40), inputSetHash = "f".repeat(64);
  const actionId = "10000000-0000-4000-8000-000000000001";
  const path = (agent: string) => canonicalBallotPath(kind, issue, agent, null);
  const counts = candidates.map((agent) => Object.values(choices).filter((choice) => choice === agent).length);
  const leaders = candidates.filter((_, index) => counts[index] === Math.max(...counts)).sort();
  const decision = {
    inputSetHash, activeRoster, supersedes: null, decidedAt: start.createdAt,
    ...(draw ? { algorithm: "plurality-draw-v2" as const, tiedAgents: leaders.length > 1 ? leaders : [] }
      : { algorithm: "plurality-active-roster-v1" as const }),
    inputs: [
      ...candidates.map((agent) => ({ kind: plan ? "plan" as const : "implementation" as const, agent,
        submissionSha: "a".repeat(40), path: "artifact", ...(plan ? {} : { productPin }) })),
      ...activeRoster.map((agent) => ({ kind: plan ? "plan-ballot" as const : "comparison-ballot" as const, agent,
        submissionSha: responseSha256, path: path(agent), evidenceCommitSha: commitSha, actionId }))
    ]
  };
  const evidence: ElectionEvidence = {
    formatVersion: 4, profile: "consensus", completed: true, abandoned: false, activeRoster,
    planSelection: plan ? { ...decision, kind: "plan-selection", decisionId: `plan-selection:${inputSetHash}`, selectedAgents: [winner] } : null,
    implementationSelection: plan ? null : { ...decision, kind: "implementation-selection",
      decisionId: `implementation-selection:${inputSetHash}`, winner, reviser: winner, implementationPin: productPin },
    batches: [{ kind, round: null, activeRoster, commitSha, status: "published", paths: activeRoster.map(path),
      responses: activeRoster.map((agent) => ({ agent, actionId, responseSha256 })) }],
    responses: activeRoster.map((agent) => ({ stepId: plan ? "R3.plan-ballot" : "R5.compare-ballot", agent, actionId,
      round: null, responseSha256, choice: choices[agent]!, path: path(agent) })),
    submissions: []
  };
  return { evidence, result: evaluateElections(issue, evidence, []) };
};

describe("selection analytics", () => {
  it.each([
    [["a", "a", "a"], "a", "unanimous", ["a"], 3, 3],
    [["a", "a", "b"], "a", "majority", ["a"], 2, 1],
    [["a", "a", "b", "c"], "a", "plurality", ["a"], 2, 1],
    // The recorded winner is kept even though neither rule is replayed.
    [["a", "a", "b", "b", "c"], "b", "tie-break", ["a", "b"], 2, 0]
  ])("classifies %j once", (picks, winner, category, leaders, winnerVotes, margin) => {
    const choices = Object.fromEntries(picks.map((choice, index) => ["abcde"[index]!, choice]));
    for (const draw of [false, true]) {
      const { result } = electionRun(1, "implementation", choices, winner, { draw });
      const election = result.stages[1]!.election!;
      expect(election).toMatchObject({ winner, category, leaders, winnerVotes, margin });
      expect(election.votes.map(({ agent }) => agent)).toEqual(Object.keys(choices));
      const summary = summarizeStage("implementation", [result]);
      expect(Object.values(summary.wins).reduce((total, wins) => total + wins, 0)).toBe(1);
      expect(summary.agents.filter((agent) => agent.totalWins === 1).map(({ agent }) => agent)).toEqual([winner]);
      if (category === "tie-break") expect(renderElectionSummary([result], []))
        .toContain(`Tied: a, b; resolved by ${draw ? "deterministic draw" : "first tied candidate in roster order"}`);
    }
  });

  it("pools self-votes, peer endorsements and eligibility across rosters without mixing stages", () => {
    const tie = electionRun(1, "implementation", { a: "a", b: "b" }, "a").result;
    const byAgent = (issues: Parameters<typeof summarizeStage>[1]) =>
      Object.fromEntries(summarizeStage("implementation", issues).agents.map((agent) => [agent.agent, agent]));
    expect(byAgent([tie])).toMatchObject({
      a: { selfVotes: 1, ballots: 1, peerEndorsements: 0, eligiblePeerBallots: 1, wins: { "tie-break": 1 } },
      b: { selfVotes: 1, ballots: 1, peerEndorsements: 0, eligiblePeerBallots: 1, totalWins: 0 }
    });
    const majority = electionRun(2, "implementation", { a: "a", b: "a", c: "b" }, "a").result;
    expect(byAgent([majority])).toMatchObject({
      a: { selfVotes: 1, peerEndorsements: 1, eligiblePeerBallots: 2 },
      b: { selfVotes: 0, peerEndorsements: 1, eligiblePeerBallots: 2 }
    });

    const pooled = summarizeStage("implementation", [majority, tie]);
    expect(pooled.elections.map(({ issue }) => issue)).toEqual([1, 2]);
    expect(pooled).toMatchObject({ ballots: 5, selfVotes: 3, meanMargin: 0.5, wins: { majority: 1, "tie-break": 1 } });
    expect(pooled.meanShare).toBeCloseTo(7 / 12);
    expect(byAgent([majority, tie])).toMatchObject({
      a: { totalWins: 2, eligible: 2 },
      b: { selfVotes: 1, ballots: 2, peerEndorsements: 1, eligiblePeerBallots: 3 },
      c: { participated: 1, eligible: 1, totalWins: 0 }
    });

    // d votes without being a candidate and never shares an election with a or b.
    const apart = electionRun(3, "implementation", { c: "c", d: "c" }, "c", { candidates: ["c"] }).result;
    const plan = electionRun(4, "plan", { a: "b", b: "b" }, "b").result;
    const text = renderElectionSummary([tie, majority, apart, plan], []);
    expect(text).toContain("- c: a=0/1 b=1/1 c=1/2");
    expect(text).toContain("- d: a=n/a b=n/a c=1/1");
    expect(text).toContain("- d: participated=1/3 ballots=1; wins=n/a");
    expect(summarizeStage("plan", [tie, majority, apart, plan])).toMatchObject({ ballots: 2, wins: { unanimous: 1 } });
    expect(summarizeStage("plan", [tie])).toMatchObject({ meanMargin: null, meanShare: null, agents: [] });
  });

  it("separates solo, outside-profile, missing and unproven stages from election rates", () => {
    const { evidence } = electionRun(1, "plan", { a: "a", b: "a" }, "a");
    const none = { planSelection: null, implementationSelection: null };
    const statuses = (change: Partial<ElectionEvidence>) =>
      evaluateElections(1, { ...evidence, ...change }, []).stages.map(({ status }) => status);
    expect(statuses({})).toEqual(["counted", "missing"]);
    expect(statuses({ profile: "reviewed" })).toEqual(["counted", "outside-profile"]);
    expect(statuses({ ...none, profile: "solo" })).toEqual(["solo", "solo"]);
    expect(statuses({ ...none, activeRoster: ["a"] })).toEqual(["solo", "solo"]);
    expect(statuses({ ...none, completed: false })).toEqual(["pending", "pending"]);
    expect(statuses({ ...none, formatVersion: 2 })).toEqual(["unavailable", "unavailable"]);
    const unproven = evaluateElections(1, { ...evidence, responses: evidence.responses.slice(1) }, []);
    expect(unproven.stages[0]).toMatchObject({ status: "unavailable", election: null });
    expect(summarizeStage("plan", [unproven])).toMatchObject({ elections: [], ballots: 0, agents: [], dropped: { missing: 1, solo: 0 } });
  });
});

const readJournalFixture = (): JournalEvent[] =>
  readFileSync(join(fixtures, "analytics-journal.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const value = JSON.parse(line) as { formatVersion?: number };
      return journalEventSchema.parse({
        ...value,
        formatVersion: value.formatVersion === 3 ? 4 : value.formatVersion
      });
    });

const transcriptRoots = (): { claude: string; codex: string } => {
  const root = mkdtempSync(join(tmpdir(), "coord-analytics-transcripts-"));
  roots.push(root);
  const claude = join(root, ".claude");
  const codex = join(root, ".codex");
  const claudePath = join(claude, "projects", "fixture", "session-claude.jsonl");
  const codexPath = join(codex, "sessions", "2026", "08", "21", "rollout-fixture-session-codex.jsonl");
  mkdirSync(dirname(claudePath), { recursive: true });
  mkdirSync(dirname(codexPath), { recursive: true });
  copyFileSync(join(fixtures, "transcript-claude.jsonl"), claudePath);
  copyFileSync(join(fixtures, "transcript-codex.jsonl"), codexPath);
  return { claude, codex };
};

const removeBrokenClaudeRecord = (roots: { claude: string }): void => {
  const path = join(roots.claude, "projects", "fixture", "session-claude.jsonl");
  const records = readFileSync(path, "utf8").trim().split("\n");
  writeFileSync(path, `${records.slice(0, -1).join("\n")}\n`);
};

const sharedCodexTranscriptRoot = (explicitTurnId = false): string => {
  const root = mkdtempSync(join(tmpdir(), "coord-codex-shared-turn-"));
  roots.push(root);
  const codex = join(root, ".codex");
  const transcript = join(codex, "sessions", "2026", "08", "21", "rollout-fixture-session-shared.jsonl");
  mkdirSync(dirname(transcript), { recursive: true });
  const fixture = join(fixtures, "transcript-codex-shared-turn.jsonl");
  if (!explicitTurnId) {
    copyFileSync(fixture, transcript);
  } else {
    const records = readFileSync(fixture, "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const record = JSON.parse(line) as { payload: Record<string, unknown> };
        return JSON.stringify({ ...record, payload: { ...record.payload, turn_id: "turn-shared" } });
      });
    writeFileSync(transcript, `${records.join("\n")}\n`);
  }
  return codex;
};

const sharedCodexJournal = (): JournalEvent[] => {
  const firstAction = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const secondAction = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const raw = [
    { at: "2026-08-21T00:00:00.000Z", type: "started", details: { issue: 89, profile: "solo" } },
    { at: "2026-08-21T00:00:01.000Z", type: "action-prepared", agent: "codex", actionId: firstAction, details: {} },
    { at: "2026-08-21T00:00:02.000Z", type: "agent-lifecycle", agent: "codex", actionId: firstAction, details: { vendor: "codex", kind: "prompt-submitted", sessionId: "session-shared", turnId: "turn-shared" } },
    { at: "2026-08-21T00:00:10.000Z", type: "gate-advanced", details: { from: "R1.join", to: "R2.plan", round: null } },
    { at: "2026-08-21T00:00:11.000Z", type: "action-prepared", agent: "codex", actionId: secondAction, details: {} },
    { at: "2026-08-21T00:00:12.000Z", type: "agent-lifecycle", agent: "codex", actionId: secondAction, details: { vendor: "codex", kind: "prompt-submitted", sessionId: "session-shared", turnId: "turn-shared" } },
    { at: "2026-08-21T00:00:22.000Z", type: "agent-lifecycle", agent: "codex", details: { vendor: "codex", kind: "stopped", sessionId: "session-shared", turnId: "turn-shared" } },
    { at: "2026-08-21T00:00:30.000Z", type: "gate-advanced", details: { from: "R2.plan", to: null, round: null } }
  ];
  return raw.map((event, sequence) => journalEventSchema.parse({ formatVersion: 4, sequence, ...event }));
};

describe("analytics aggregation", () => {
  it("reconstructs phase/time metrics and joins per-turn tokens and tools to actions", () => {
    const report = buildAnalytics({ start, journal: readJournalFixture(), transcriptRoots: transcriptRoots() });

    expect(report.phaseCount).toBe(2);
    expect(report.phases.map((phase) => [phase.name, phase.durationMs, phase.actions])).toEqual([
      ["R1.join", 60_000, 1],
      ["R2.plan", 120_000, 1]
    ]);
    expect(report.run).toMatchObject({ durationMs: 180_000, state: "complete" });
    expect(report.run.durationMs).toBe(report.phases.reduce((total, phase) => total + (phase.durationMs ?? 0), 0));
    expect(report.waits).toEqual([
      { agent: "claude", count: 1, medianMs: 2400, maxMs: 2400 },
      { agent: "codex", count: 1, medianMs: 54_000, maxMs: 54_000 }
    ]);

    const claude = report.usage?.agents.find((agent) => agent.agent === "claude");
    const codex = report.usage?.agents.find((agent) => agent.agent === "codex");
    expect(claude).toMatchObject({
      tokenCoverage: "partial",
      toolCoverage: "partial",
      phases: [
        {
          phase: "R1.join",
          tokens: { input: 3, output: 5, cacheRead: 7, cacheWrite: 11, reasoning: 2 },
          toolCalls: 1
        },
        { phase: "R2.plan", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, toolCalls: 0 }
      ],
      unassigned: { toolCalls: 1, records: 2, tokenRecords: 1, toolRecords: 1 }
    });
    expect(codex).toMatchObject({
      tokenCoverage: "complete",
      toolCoverage: "partial",
      phases: [
        { phase: "R1.join", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, toolCalls: 0 },
        {
          phase: "R2.plan",
          tokens: { input: 30, output: 28, cacheRead: 100, cacheWrite: 10, reasoning: 8 },
          toolCalls: 1
        }
      ],
      unassigned: { toolCalls: 1, records: 1, tokenRecords: 0, toolRecords: 1 }
    });
    expect(report.usage?.tokenTotal).toBeNull();
    expect(renderAnalytics(report)).toContain("Cross-roster tool total: intentionally not reported");
  });

  it("keeps historical journals useful when no session identity was recorded", () => {
    const historical = readJournalFixture().filter((event) => event.type !== "agent-lifecycle");
    const report = buildAnalytics({ start, journal: historical, transcriptRoots: transcriptRoots() });
    expect(report.phaseCount).toBe(2);
    expect(report.run.durationMs).toBe(180_000);
    expect(report.usage).toBeNull();
    expect(renderAnalytics(report)).not.toContain("Token count");
  });

  it("keeps complete token totals independent from partial tool coverage", () => {
    const roots = transcriptRoots();
    removeBrokenClaudeRecord(roots);
    const report = buildAnalytics({ start, journal: readJournalFixture(), transcriptRoots: roots });
    const codex = report.usage?.agents.find((agent) => agent.agent === "codex");

    expect(codex).toMatchObject({ tokenCoverage: "complete", toolCoverage: "partial" });
    expect(report.usage?.tokenTotal).toEqual({
      input: 33,
      output: 33,
      cacheRead: 107,
      cacheWrite: 21,
      reasoning: 10
    });
  });

  it("degrades coverage when any attempted action lacks session and turn identity", () => {
    const roots = transcriptRoots();
    removeBrokenClaudeRecord(roots);
    const missingActionId = "33333333-3333-4333-8333-333333333333";
    const journal = readJournalFixture();
    journal.splice(
      -1,
      0,
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 12,
        at: "2026-08-21T00:02:10.000Z",
        type: "action-prepared",
        agent: "claude",
        actionId: missingActionId,
        details: { requiredPath: ".plans/issue-89/review.md" }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 13,
        at: "2026-08-21T00:02:11.000Z",
        type: "nudged",
        agent: "claude",
        actionId: missingActionId,
        details: {}
      })
    );
    const report = buildAnalytics({ start, journal, activeRoster: ["claude"], transcriptRoots: roots });
    const claude = report.usage?.agents[0];

    expect(claude).toMatchObject({ tokenCoverage: "partial", toolCoverage: "partial" });
    expect(claude?.tokenReason).toContain("1 attempted action(s) have no complete session/turn identity");
    expect(report.usage?.tokenTotal).toBeNull();
  });

  it("emits the active R1 interval before the first gate", () => {
    const journal = readJournalFixture().filter((event) => event.sequence <= 5);
    const report = buildAnalytics({
      start,
      journal,
      activeRoster: ["claude"],
      now: "2026-08-21T00:00:30.000Z",
      transcriptRoots: transcriptRoots()
    });

    expect(report).toMatchObject({
      phaseCount: 1,
      run: { state: "in-progress", durationMs: 30_000 },
      phases: [{ name: "R1.join", state: "in-progress", actions: 1 }]
    });
    expect(report.usage?.agents[0]?.phases[0]).toMatchObject({
      phase: "R1.join",
      tokens: { input: 3, output: 5 }
    });
    expect(report.usage?.tokenTotal).toBeNull();
  });

  it("pairs every retry response with the immediately preceding nudge", () => {
    const actionId = "44444444-4444-4444-8444-444444444444";
    const journal = [
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 0,
        at: "2026-08-21T00:00:00.000Z",
        type: "started",
        details: { issue: 89, profile: "consensus" }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 1,
        at: "2026-08-21T00:00:00.000Z",
        type: "nudged",
        agent: "codex",
        actionId,
        details: {}
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 2,
        at: "2026-08-21T00:00:10.000Z",
        type: "intent-seen",
        agent: "codex",
        actionId,
        submissionSha: "a".repeat(40),
        details: {}
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 3,
        at: "2026-08-21T00:00:20.000Z",
        type: "nudged",
        agent: "codex",
        actionId,
        details: {}
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 4,
        at: "2026-08-21T00:00:25.000Z",
        type: "intent-seen",
        agent: "codex",
        actionId,
        submissionSha: "b".repeat(40),
        details: {}
      })
    ];
    const report = buildAnalytics({ start, journal, activeRoster: ["codex"], now: "2026-08-21T00:00:30.000Z" });
    expect(report.waits).toEqual([{ agent: "codex", count: 2, medianMs: 10_000, maxMs: 10_000 }]);
  });

  it("keeps both plan rounds, including the ongoing verification", () => {
    const steps = ["R1.join", "R3.plan-revise", "R3.plan-verify", "R3.plan-revise", "R3.plan-verify"];
    const journal = steps.slice(1).map((to, sequence) => journalEventSchema.parse({
      formatVersion: 4, type: "gate-advanced", sequence: sequence + 1, at: `2026-08-21T00:00:0${sequence + 1}.000Z`,
      details: { from: steps[sequence], to, round: sequence < 2 ? 1 : 2 }
    }));
    journal.unshift(journalEventSchema.parse({ formatVersion: 4, type: "started", sequence: 0,
      at: "2026-08-21T00:00:00.000Z", details: { issue: start.issue } }));
    const report = buildAnalytics({ start, journal, activeRoster: ["claude"], now: "2026-08-21T00:00:05.000Z" });
    expect(report.phases.map((phase) => phase.round)).toEqual([null, 1, 1, 2, 2]);

    journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: 5, at: "2026-08-21T00:00:05.000Z",
      type: "agent-dropped", details: {
        phaseFrom: { stepId: "R3.plan-verify", gateId: "gate-3-selection", round: 2 },
        phaseTo: { stepId: "R3.plan-ballot", gateId: "gate-3-selection", round: null }
      } }));
    const interrupted = buildAnalytics({ start, journal, now: "2026-08-21T00:00:05.500Z" });
    expect(interrupted.phases.at(-2)).toMatchObject({ name: "R3.plan-verify", round: 2 });
    expect(interrupted.phases.at(-1)).toMatchObject({ name: "R3.plan-ballot", round: null });
    journal.push(journalEventSchema.parse({ formatVersion: 4, sequence: 6, at: "2026-08-21T00:00:06.000Z",
      type: "gate-advanced", details: { from: "R3.plan-ballot", to: "R3.plan-revise", round: 1 } }));
    const reset = buildAnalytics({ start, journal, now: "2026-08-21T00:00:07.000Z" });
    expect(reset.phases.at(-2)).toMatchObject({ name: "R3.plan-ballot", round: null });
    expect(reset.phases.at(-1)).toMatchObject({ name: "R3.plan-revise", round: 1 });
  });

  it("retains entry rounds on repeated R6 phases and labels usage rows", () => {
    const actionId = "55555555-5555-4555-8555-555555555555";
    const raw = [
      { sequence: 0, at: "2026-08-21T00:00:00.000Z", type: "started", details: { issue: 89, profile: "consensus" } },
      { sequence: 1, at: "2026-08-21T00:00:00.500Z", type: "gate-advanced", details: { from: "R1.join", to: "R6.revise", round: 1 } },
      { sequence: 2, at: "2026-08-21T00:00:00.600Z", type: "action-prepared", agent: "claude", actionId, details: { requiredPath: ".code-reviews/issue-89/revise.md" } },
      { sequence: 3, at: "2026-08-21T00:00:00.700Z", type: "nudged", agent: "claude", actionId, details: {} },
      { sequence: 4, at: "2026-08-21T00:00:01.000Z", type: "agent-lifecycle", agent: "claude", actionId, details: { vendor: "claude", event: "UserPromptSubmit", kind: "prompt-submitted", execution: "working", health: "healthy", sessionId: "session-claude", turnId: "turn-claude-1" } },
      { sequence: 5, at: "2026-08-21T00:00:03.500Z", type: "agent-lifecycle", agent: "claude", details: { vendor: "claude", event: "Stop", kind: "stopped", execution: "idle", health: "healthy", sessionId: "session-claude", turnId: "turn-claude-1" } },
      { sequence: 6, at: "2026-08-21T00:00:04.000Z", type: "gate-advanced", details: { from: "R6.revise", to: "R6.ballot", round: 1 } },
      { sequence: 7, at: "2026-08-21T00:00:05.000Z", type: "gate-advanced", details: { from: "R6.ballot", to: "R7.finalize", round: null } },
      { sequence: 8, at: "2026-08-21T00:00:06.000Z", type: "gate-advanced", details: { from: "R7.finalize", to: "R6.revise", round: 2 } },
      { sequence: 9, at: "2026-08-21T00:00:07.000Z", type: "gate-advanced", details: { from: "R6.revise", to: "R6.ballot", round: 2 } },
      { sequence: 10, at: "2026-08-21T00:00:08.000Z", type: "gate-advanced", details: { from: "R6.ballot", to: "R7.finalize", round: null } },
      { sequence: 11, at: "2026-08-21T00:00:09.000Z", type: "gate-advanced", details: { from: "R7.finalize", to: null, round: null } }
    ];
    const journal = raw.map((event) => journalEventSchema.parse({ formatVersion: 4, ...event }));
    const report = buildAnalytics({ start, journal, activeRoster: ["claude"], transcriptRoots: transcriptRoots() });

    expect(report.phases.filter((phase) => phase.name.startsWith("R6.")).map((phase) => [phase.name, phase.round])).toEqual([
      ["R6.revise", 1],
      ["R6.ballot", 1],
      ["R6.revise", 2],
      ["R6.ballot", 2]
    ]);
    const rendered = renderAnalytics(report);
    expect(rendered.match(/R6\.revise round 1/g)).toHaveLength(3);
    expect(rendered.match(/R6\.revise round 2/g)).toHaveLength(3);
  });

  it("labels a timestamp-window attribution partial and leaves unmatched records unassigned", () => {
    const journal = readJournalFixture().map((event) =>
      event.type === "agent-lifecycle" && event.agent === "claude" && event.details.kind === "stopped"
        ? journalEventSchema.parse({ ...event, at: "2026-08-21T00:00:05.000Z" })
        : event
    );
    const report = buildAnalytics({ start, journal, transcriptRoots: transcriptRoots() });
    const claude = report.usage?.agents.find((agent) => agent.agent === "claude");
    expect(claude).toMatchObject({ tokenCoverage: "partial", toolCoverage: "partial", unassigned: { records: 0 } });
    expect(claude?.tokenReason).toContain("non-exact attribution fallback");
    expect(report.usage?.tokenTotal).toBeNull();
  });

  it("reports invalid rather than negative intervals", () => {
    const journal = readJournalFixture().map((event) =>
      event.type === "gate-advanced" && event.sequence === 6
        ? journalEventSchema.parse({ ...event, at: "2026-08-20T23:59:00.000Z" })
        : event
    );
    const report = buildAnalytics({ start, journal, transcriptRoots: transcriptRoots() });
    expect(report.phases[0]).toMatchObject({ durationMs: null, state: "invalid" });
  });

  it("uses null, not zero, for an active agent without a supported store", () => {
    const report = buildAnalytics({
      start,
      journal: readJournalFixture(),
      activeRoster: ["claude", "cursor"],
      transcriptRoots: transcriptRoots()
    });
    const cursor = report.usage?.agents.find((agent) => agent.agent === "cursor");
    expect(cursor).toMatchObject({ tokenCoverage: "unavailable", toolCoverage: "unavailable" });
    expect(cursor?.phases.every((phase) => phase.tokens === null && phase.toolCalls === null)).toBe(true);
    expect(report.usage?.tokenTotal).toBeNull();
  });

  it("aggregates Cursor hook usage from journaled agent-usage events", () => {
    const cursorStart = startStateSchema.parse({
      ...start,
      originalRoster: ["cursor"],
      agents: [{ id: "cursor", root: "/clone-cursor", launcher: "start-cursor.sh", delivery: "pull" }]
    });
    const journal = [
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 0,
        at: "2026-08-21T00:00:00.000Z",
        type: "started",
        details: { issue: 94, profile: "solo" }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 1,
        at: "2026-08-21T00:00:01.000Z",
        type: "action-prepared",
        agent: "cursor",
        actionId: "11111111-1111-4111-8111-111111111111",
        details: { requiredPath: ".plans/issue-94/plan.md" }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 2,
        at: "2026-08-21T00:00:02.000Z",
        type: "agent-lifecycle",
        agent: "cursor",
        actionId: "11111111-1111-4111-8111-111111111111",
        details: {
          vendor: "cursor",
          event: "beforeSubmitPrompt",
          kind: "prompt-submitted",
          sessionId: "conversation-1",
          turnId: "generation-1"
        }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 3,
        at: "2026-08-21T00:00:03.000Z",
        type: "agent-usage",
        agent: "cursor",
        details: {
          vendor: "cursor",
          event: "postToolUse",
          kind: "tool-used",
          sessionId: "conversation-1",
          turnId: "generation-1",
          toolCalls: 1
        }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 4,
        at: "2026-08-21T00:00:04.000Z",
        type: "agent-usage",
        agent: "cursor",
        details: {
          vendor: "cursor",
          event: "afterAgentResponse",
          kind: "turn-usage",
          sessionId: "conversation-1",
          turnId: "generation-1",
          tokens: { input_tokens: 40, output_tokens: 8, cache_read_tokens: 12, cache_write_tokens: 0 }
        }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 5,
        at: "2026-08-21T00:00:05.000Z",
        type: "agent-lifecycle",
        agent: "cursor",
        details: {
          vendor: "cursor",
          event: "stop",
          kind: "stopped",
          sessionId: "conversation-1",
          turnId: "generation-1"
        }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 6,
        at: "2026-08-21T00:01:00.000Z",
        type: "gate-advanced",
        details: { from: "R1.join", to: null, round: null }
      })
    ];
    const report = buildAnalytics({ start: cursorStart, journal });
    const cursor = report.usage?.agents.find((agent) => agent.agent === "cursor");
    expect(cursor).toMatchObject({
      vendor: "cursor",
      tokenCoverage: "complete",
      toolCoverage: "complete",
      phases: [{ phase: "R1.join", tokens: { input: 40, output: 8, cacheRead: 12, cacheWrite: 0 }, toolCalls: 1 }]
    });
    expect(renderAnalytics(report)).toContain("cursor: coverage=complete");
  });

  it("separates agent response latency from evidence-publication latency", () => {
    const actionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const batchId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const journal = [
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 0,
        at: "2026-08-21T00:00:00.000Z",
        type: "started",
        details: { issue: 89, profile: "consensus" }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 1,
        at: "2026-08-21T00:00:01.000Z",
        type: "action-prepared",
        agent: "claude",
        actionId,
        details: {}
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 2,
        at: "2026-08-21T00:00:02.000Z",
        type: "nudged",
        agent: "claude",
        actionId,
        details: {}
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 3,
        at: "2026-08-21T00:00:12.000Z",
        type: "response-accepted",
        agent: "claude",
        actionId,
        details: { responseSha256: "a".repeat(64) }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 4,
        at: "2026-08-21T00:00:13.000Z",
        type: "ballot-batch-pending",
        details: { batchId, kind: "plan-ballot-batch", commitSha: "b".repeat(40) }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 5,
        at: "2026-08-21T00:00:14.000Z",
        type: "ballot-batch-failed",
        details: { batchId, error: "transient" }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 6,
        at: "2026-08-21T00:00:23.000Z",
        type: "ballot-batch-published",
        details: { batchId, kind: "plan-ballot-batch", commitSha: "b".repeat(40) }
      }),
      journalEventSchema.parse({
        formatVersion: 4,
        sequence: 7,
        at: "2026-08-21T00:00:24.000Z",
        type: "gate-advanced",
        details: { from: "R3.plan-ballot", to: "R4.implement", round: null }
      })
    ];
    const report = buildAnalytics({ start, journal, now: "2026-08-21T00:00:24.000Z" });
    expect(report.responseLatency).toEqual([
      { agent: "claude", count: 1, medianMs: 10_000, maxMs: 10_000 },
      { agent: "codex", count: 0, medianMs: null, maxMs: null }
    ]);
    // Failure retry does not start a new interval or add an agent turn.
    expect(report.evidencePublicationLatency).toEqual({ count: 1, medianMs: 10_000, maxMs: 10_000 });
    expect(report.phases[0]?.actions).toBe(1);
    expect(renderAnalytics(report)).toContain("Agent response latency");
    expect(renderAnalytics(report)).toContain("Evidence publication latency");
    // Publication events alone are not a decision, so they give no tally.
    const { evidence } = electionRun(89, "plan", { claude: "codex", codex: "codex" }, "codex");
    const open = buildAnalytics({ start, journal, elections: { ...evidence, planSelection: null, completed: false } });
    expect(open.elections?.stages[0]).toMatchObject({ status: "pending", election: null, superseded: 0 });
    expect(renderAnalytics(open)).toContain("- pending: no published selection yet");
  });

  it("subtracts paused time, anchors retries at the first nudge, and keeps missing check duration nullable", () => {
    const actionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const at = (minutes: number): string => new Date(Date.parse("2026-08-21T00:00:00.000Z") + minutes * 60_000).toISOString();
    const raw = [
      { at: at(0), type: "started", details: { issue: 89, profile: "solo" } },
      { at: at(1), type: "nudged", agent: "codex", actionId, details: {} },
      { at: at(10), type: "paused", details: {} },
      { at: at(11), type: "paused", details: {} },
      { at: at(20), type: "resumed", details: {} },
      { at: at(21), type: "resumed", details: {} },
      { at: at(60), type: "paused", details: {} },
      { at: at(61), type: "nudged", agent: "codex", actionId, details: {} },
      { at: at(66), type: "intent-seen", agent: "codex", actionId, details: {} },
      { at: at(66), type: "response-accepted", agent: "codex", actionId, details: {} },
      { at: at(67), type: "final-check", agent: "codex", details: { tier: "checks", name: "fast", exitCode: 0, durationMs: 1200 } },
      { at: at(68), type: "final-check", agent: "codex", details: { tier: "checks", name: "legacy", exitCode: 0 } },
      { at: at(70), type: "gate-advanced", details: { from: "R1.join", to: null, round: null } }
    ];
    const journal = raw.map((event, sequence) => journalEventSchema.parse({ formatVersion: 4, sequence, ...event }));
    const report = buildAnalytics({ start, journal, activeRoster: ["codex"] });

    expect(report.run).toMatchObject({ durationMs: 70 * 60_000, pausedMs: 20 * 60_000, unpausedMs: 50 * 60_000 });
    expect(report.waits).toEqual([{ agent: "codex", count: 1, medianMs: 65 * 60_000, maxMs: 65 * 60_000 }]);
    expect(report.responseLatency).toEqual([{ agent: "codex", count: 1, medianMs: 65 * 60_000, maxMs: 65 * 60_000 }]);
    expect(report.finalChecks.map((check) => check.durationMs)).toEqual([1200, null]);
    expect(renderAnalytics(report)).toContain("elapsed=70.00 min paused=20.00 min unpaused=50.00 min");
    expect(renderAnalytics(report)).toContain("duration=unavailable");
  });

  it.each([
    ["unkeyed", false],
    ["turn-keyed", true]
  ])("splits %s records of one shared Codex turn by their timestamps", (_label, explicitTurnId) => {
    const codex = sharedCodexTranscriptRoot(explicitTurnId);
    const report = buildAnalytics({
      start,
      journal: sharedCodexJournal(),
      activeRoster: ["codex"],
      transcriptRoots: { codex }
    });
    const codexUsage = report.usage?.agents[0];

    expect(codexUsage).toMatchObject({
      tokenCoverage: "complete",
      tokenReason: null,
      phases: [
        { phase: "R1.join", tokens: { input: 10, output: 2, cacheRead: 10 } },
        { phase: "R2.plan", tokens: { input: 10, output: 4, cacheRead: 30 } }
      ],
      unassigned: { tokenRecords: 0 }
    });
    expect(report.usage?.tokenTotal).toEqual({ input: 20, output: 6, cacheRead: 40, cacheWrite: 0, reasoning: 3 });
  });

  it.each([
    ["unkeyed", false],
    ["turn-keyed", true]
  ])("keeps an earlier %s shared-turn sample exact beside tied later prompts and bounds an unstopped turn by its phase", (_label, explicitTurnId) => {
    const codex = sharedCodexTranscriptRoot(explicitTurnId);
    const tiedAction = "ffffffff-ffff-4fff-8fff-fffffffffffe";
    const journal = [
      ...sharedCodexJournal().filter((event) => Date.parse(event.at) < Date.parse("2026-08-21T00:00:22.000Z")),
      ...[
        { at: "2026-08-21T00:00:11.000Z", type: "action-prepared", agent: "codex", actionId: tiedAction, details: {} },
        { at: "2026-08-21T00:00:12.000Z", type: "agent-lifecycle", agent: "codex", actionId: tiedAction, details: { vendor: "codex", kind: "prompt-submitted", sessionId: "session-shared", turnId: "turn-shared" } }
      ].map((event, index) => journalEventSchema.parse({ formatVersion: 4, sequence: 100 + index, ...event }))
    ];
    const report = buildAnalytics({
      start,
      journal,
      activeRoster: ["codex"],
      now: "2026-08-21T00:00:25.000Z",
      transcriptRoots: { codex }
    });

    expect(report.usage?.agents[0]).toMatchObject({
      tokenCoverage: "complete",
      phases: [
        { phase: "R1.join", tokens: { input: 10, output: 2, cacheRead: 10 } },
        { phase: "R2.plan", tokens: { input: 10, output: 4, cacheRead: 30 } }
      ],
      unassigned: { tokenRecords: 0 }
    });
  });

  it("leaves an unkeyed record unassigned when a shared-turn slice and another turn's window both claim it", () => {
    const codex = sharedCodexTranscriptRoot();
    const otherAction = "ffffffff-ffff-4fff-8fff-fffffffffffd";
    const journal = [
      // Drop the shared turn's only stop (22s) so its actions are bounded by slices alone.
      ...sharedCodexJournal().filter((event) => event.at !== "2026-08-21T00:00:22.000Z"),
      ...[
        { at: "2026-08-21T00:00:03.000Z", type: "action-prepared", agent: "codex", actionId: otherAction, details: {} },
        { at: "2026-08-21T00:00:04.000Z", type: "agent-lifecycle", agent: "codex", actionId: otherAction, details: { vendor: "codex", kind: "prompt-submitted", sessionId: "session-shared", turnId: "turn-other" } },
        { at: "2026-08-21T00:00:20.000Z", type: "agent-lifecycle", agent: "codex", details: { vendor: "codex", kind: "stopped", sessionId: "session-shared", turnId: "turn-other" } }
      ].map((event, index) => journalEventSchema.parse({ formatVersion: 4, sequence: 100 + index, ...event }))
    ];
    const report = buildAnalytics({ start, journal, activeRoster: ["codex"], transcriptRoots: { codex } });

    expect(report.usage?.agents[0]).toMatchObject({
      tokenCoverage: "partial",
      phases: [
        { phase: "R1.join", tokens: { input: 0 } },
        { phase: "R2.plan", tokens: { input: 0 } }
      ],
      unassigned: { tokenRecords: 2 }
    });
    expect(report.usage?.tokenTotal).toBeNull();
  });

  it("attributes one shared Codex turn across R1/R2/R4/R7 by record timestamp", () => {
    const sessionId = "session-shared";
    const turnId = "turn-shared";
    const at = (seconds: number): string => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    const phaseNames = ["R1.join", "R2.plan", "R4.implement", "R7.finalize"];
    const raw: Record<string, unknown>[] = [{ at: at(0), type: "started", details: { issue: 89, profile: "solo" } }];
    phaseNames.forEach((name, index) => {
      const actionId = `${index + 1}`.repeat(8) + "-1111-4111-8111-" + `${index + 1}`.repeat(12);
      raw.push(
        { at: at(index * 10 + 1), type: "action-prepared", agent: "codex", actionId, details: {} },
        { at: at(index * 10 + 2), type: "agent-lifecycle", agent: "codex", actionId, details: { vendor: "codex", kind: "prompt-submitted", sessionId, turnId } }
      );
      if (index === phaseNames.length - 1) {
        raw.push({ at: at(38), type: "agent-lifecycle", agent: "codex", details: { vendor: "codex", kind: "stopped", sessionId, turnId } });
      }
      raw.push({ at: at(index * 10 + 10), type: "gate-advanced", details: { from: name, to: phaseNames[index + 1] ?? null, round: null } });
    });
    const journal = raw.map((event, sequence) => journalEventSchema.parse({ formatVersion: 4, sequence, ...event }));

    const tool = (seconds: number, id: string) => ({
      timestamp: at(seconds),
      type: "event_msg",
      payload: { type: "item_completed", thread_id: sessionId, turn_id: turnId, item: { type: "CommandExecution", id } }
    });
    const token = (seconds: number, input: number) => ({
      timestamp: at(seconds),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { last_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } }
      }
    });
    const records = [
      tool(3, "r1-a"), token(5, 10),
      tool(13, "r2-a"), tool(14, "r2-b"), token(15, 20),
      tool(23, "r4-a"), tool(24, "r4-b"), tool(25, "r4-c"), token(26, 30),
      tool(33, "r7-a"), token(35, 40)
    ];
    const root = mkdtempSync(join(tmpdir(), "coord-codex-multiphase-"));
    roots.push(root);
    const codex = join(root, ".codex");
    const transcript = join(codex, "sessions", "2026", "08", "21", `rollout-fixture-${sessionId}.jsonl`);
    mkdirSync(dirname(transcript), { recursive: true });
    const write = (rows: readonly object[]): void =>
      writeFileSync(transcript, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
    write(records);

    const report = buildAnalytics({ start, journal, activeRoster: ["codex"], transcriptRoots: { codex } });
    expect(report.usage?.agents[0]).toMatchObject({
      tokenCoverage: "complete",
      tokenReason: null,
      toolCoverage: "complete",
      toolReason: null,
      phases: [
        { phase: "R1.join", toolCalls: 1, tokens: { input: 10, output: 1 } },
        { phase: "R2.plan", toolCalls: 2, tokens: { input: 20, output: 1 } },
        { phase: "R4.implement", toolCalls: 3, tokens: { input: 30, output: 1 } },
        { phase: "R7.finalize", toolCalls: 1, tokens: { input: 40, output: 1 } }
      ],
      unassigned: { records: 0 }
    });
    expect(report.usage?.tokenTotal).toEqual({ input: 100, output: 4, cacheRead: 0, cacheWrite: 0, reasoning: 0 });

    // A record after the shared stop lies outside every action slice: it keeps the latest-action fallback.
    write([...records, tool(39, "after-stop")]);
    const residual = buildAnalytics({ start, journal, activeRoster: ["codex"], transcriptRoots: { codex } });
    const residualUsage = residual.usage?.agents[0];
    expect(residualUsage).toMatchObject({
      tokenCoverage: "complete",
      toolCoverage: "partial",
      phases: [{ toolCalls: 1 }, { toolCalls: 2 }, { toolCalls: 3 }, { toolCalls: 2 }]
    });
    expect(residualUsage?.toolReason).toContain("shared by one vendor turn across several actions");
    expect(residual.usage?.tokenTotal).not.toBeNull();
  });

  it("unlocks a Cursor/Codex total only when normalized Cursor tokens are complete", () => {
    const journal = readJournalFixture();
    const cursorAction = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const additions = [
      { at: "2026-08-21T00:00:10.000Z", type: "action-prepared", agent: "cursor", actionId: cursorAction, details: {} },
      { at: "2026-08-21T00:00:11.000Z", type: "nudged", agent: "cursor", actionId: cursorAction, details: {} },
      { at: "2026-08-21T00:00:12.000Z", type: "agent-lifecycle", agent: "cursor", actionId: cursorAction, details: { vendor: "cursor", kind: "prompt-submitted", sessionId: "conversation-total", turnId: "generation-total" } },
      { at: "2026-08-21T00:00:13.000Z", type: "agent-usage", agent: "cursor", details: { vendor: "cursor", event: "afterAgentResponse", kind: "turn-usage", sessionId: "conversation-total", turnId: "generation-total", tokens: { input: 40, output: 8, cacheRead: 12, cacheWrite: 0, reasoning: null } } },
      { at: "2026-08-21T00:00:14.000Z", type: "agent-lifecycle", agent: "cursor", details: { vendor: "cursor", kind: "stopped", sessionId: "conversation-total", turnId: "generation-total" } }
    ].map((event, index) => journalEventSchema.parse({ formatVersion: 4, sequence: 20 + index, ...event }));
    journal.push(...additions);
    const roots = transcriptRoots();
    removeBrokenClaudeRecord(roots);
    const report = buildAnalytics({ start, journal, activeRoster: ["codex", "cursor"], transcriptRoots: roots });
    expect(report.usage?.tokenTotal).toEqual({ input: 70, output: 36, cacheRead: 112, cacheWrite: 10, reasoning: 8 });
    expect(report.usage?.tokenTotalReason).toBeNull();

    const withoutCursorTokens = journal.filter((event) => event.type !== "agent-usage");
    const incomplete = buildAnalytics({ start, journal: withoutCursorTokens, activeRoster: ["codex", "cursor"], transcriptRoots: roots });
    expect(incomplete.usage?.tokenTotal).toBeNull();
    expect(incomplete.usage?.tokenTotalReason).toContain("cursor: coverage=unavailable");
  });
});
