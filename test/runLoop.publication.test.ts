import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { plainHistory, unknownRange } from "./support/plainHistory.js";
import { git, headOf } from "./support/workspaceFixture.js";
import { computeInputSetHash } from "../src/evidence.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop, githubRepositoryFromOrigin, type ProcessRunner } from "../src/runLoop.js";
import { cursorsStateSchema, readCursorsState, readJournal, readStartState, writeCursorsState } from "../src/state.js";
import { setOwnerPause } from "../src/ownerControls.js";
import { STEP_DEFINITIONS } from "../src/steps.js";
import * as verification from "../src/verificationRunner.js";
import { releaseLock, tryAcquireLock } from "../src/verificationReceipts.js";
import { fixture, seedPendingPublication } from "./support/runLoopFixture.js";

describe("effectful run loop", () => {
  it("derives an explicit GitHub PR target from supported origin forms", () => {
    expect(githubRepositoryFromOrigin("https://github.com/example/project.git")).toBe("example/project");
    expect(githubRepositoryFromOrigin("git@github.com:example/project.git")).toBe("example/project");
    expect(githubRepositoryFromOrigin("/tmp/origin.git")).toBeNull();
  });

  it.each([false, true])("publishes durable R7 outbox after restart (revision limit: %s)", async (capped) => {
    const { paths } = fixture({ prPolicy: "coord-open-unmerged", origin: "https://github.com/example/project.git" });
    const now = "2026-08-11T17:00:00.000Z";
    const finalSha = "f".repeat(40);
    writeFileSync(
      paths.issueSnapshot,
      `${JSON.stringify(
        {
          repository: "example/project",
          number: 1,
          title: "Improve coordinator PR text",
          body: "Make the PR useful.",
          url: "https://github.com/example/project/issues/1"
        },
        null,
        2
      )}\n`
    );
    const current = readCursorsState(paths);
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
        derived: {
          planSelection: null,
          implementationSelection: {
            kind: "implementation-selection",
            algorithm: "plurality-active-roster-v1",
            inputSetHash: "b".repeat(64),
            activeRoster: current.activeRoster,
            inputs: [
              {
                kind: "implementation",
                agent: "codex",
                submissionSha: "d".repeat(40),
                path: ".signals/issue-1/implementation-ready-codex.json",
                productPin: "e".repeat(40)
              }
            ],
            decisionId: `implementation-selection:${"b".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            winner: "codex",
            implementationPin: "e".repeat(40),
            reviser: "codex"
          },
          consensus: capped ? {
            kind: "consensus", algorithm: "revision-limit-active-roster-v1", objectors: ["claude"], round: 3,
            activeRoster: current.activeRoster, inputSetHash: "c".repeat(64), decisionId: `consensus:${"c".repeat(64)}:r3`,
            inputs: [{ kind: "revision", agent: "codex", submissionSha: "d".repeat(40), productPin: "e".repeat(40), path: ".signals/issue-1/revision.json" }],
            consensusPin: "e".repeat(40), decidedAt: now, supersedes: null
          } : null
        },
        accepted: [
          ...(capped ? [{ stepId: "R6.follow-up", agent: "claude", round: 3, submissionSha: "a".repeat(40),
            path: ".signals/issue-1/follow-up-ready-claude-round-3.json", acceptedAt: now,
            followUp: { number: 2, url: "https://github.com/example/project/issues/2", revisionCommitSha: "e".repeat(40) } }] : []),
          {
            stepId: "R7.finalize",
            agent: "codex",
            round: null,
            submissionSha: "e".repeat(40),
            productPin: finalSha,
            checkResults: [{ name: "check", argv: ["pnpm", "check"], exitCode: 0 }],
            path: ".signals/issue-1/finalization-ready-codex.json",
            acceptedAt: now
          }
        ],
        publication: {
          status: "pending",
          finalSha,
          branch: "issue-1/codex-final",
          url: null,
          error: null,
          attempts: 0
        },
        updatedAt: now
      })
    );
    const progress: string[] = [];
    let pushes = 0;
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async (args) => {
      if (args[2] === "push") {
        expect(progress.at(-1)).toContain("[WAIT] Pushing final branch");
        pushes += 1;
      }
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    let opens = 0;
    const failing = new CoordinatorRunLoop(paths, {
      inspectRange: unknownRange,
      tmux: null,
      mirror,
      log: (message) => progress.push(message),
      pullRequestOpener: async () => {
        expect(progress.at(-1)).toBe("[WAIT] Opening the pull request...");
        opens += 1;
        expect(readCursorsState(paths).accepted.some((submission) => submission.stepId === "R7.finalize")).toBe(true);
        throw new Error("GitHub unavailable");
      }
    });
    const failed = await failing.runTick();
    expect(failed.publication).toMatchObject({ status: "failed", error: "GitHub unavailable", attempts: 1 });
    expect(failed.accepted.some((submission) => submission.stepId === "R7.finalize")).toBe(true);

    const recovered = await new CoordinatorRunLoop(paths, {
      inspectRange: unknownRange,
      tmux: null,
      mirror,
      log: (message) => progress.push(message),
      pullRequestOpener: async (input) => {
        expect(progress.at(-1)).toBe("[WAIT] Opening the pull request...");
        expect(input.body).toContain(`Final pin: ${finalSha}`);
        expect(input.draft).toBe(true);
        expect(input.body).toContain("Closes #1");
        expect(input.body.includes("not unanimous approval")).toBe(capped);
        expect(input.body.includes("https://github.com/example/project/issues/2")).toBe(capped);
        opens += 1;
        return { url: "https://github.com/example/project/pull/1" };
      }
    }).runTick();
    expect(recovered.publication).toMatchObject({
      status: "completed",
      url: "https://github.com/example/project/pull/1",
      attempts: 2
    });
    expect(recovered.completed).toBe(true);
    expect(pushes).toBe(2);
    expect(opens).toBe(2);
    expect(readJournal(paths).filter((event) => event.type === "pr-created")).toHaveLength(1);
  });

  it("streams owner hooks after durable publication, isolates failures and keeps results on restart", async () => {
    const { paths, root } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    const { finalSha } = seedPendingPublication(paths);
    const start = readStartState(paths);
    const current = readCursorsState(paths);
    const implementation = { ...current.accepted[0]!, stepId: "R4.implement" as const, productPin: "e".repeat(40) };
    writeCursorsState(paths, { ...current, accepted: [implementation, ...current.accepted] });
    const literal = "$(not-a-shell) *";
    const script = `const fs = require('node:fs');
      const e = process.env;
      const c = JSON.parse(fs.readFileSync(e.COORD_ISSUE_DIR + '/cursors.json'));
      console.log(JSON.stringify([process.argv[1], c.completed, c.publication.status,
        e.COORD_ISSUE, e.COORD_PROJECT, e.COORD_RUNTIME_ROOT, e.COORD_ISSUE_DIR, e.COORD_PRODUCT_ROOT,
        e.COORD_MIRROR_PATH, e.COORD_FINAL_SHA, e.COORD_CONSENSUS_SHA, e.COORD_PR_URL, e.COORD_FINAL_BRANCH, e.COORD_OUTCOME]));
      console.log('x'.repeat(64000));
      console.error('owner-only diagnostic'); process.exitCode = 3;`;
    const postComplete = [
      { name: "grade", argv: [process.execPath, "-e", script, literal] },
      { name: "timeout", argv: [process.execPath, "-e", "setInterval(() => {}, 500)"], timeoutMs: 50 },
      { name: "missing", argv: [join(root, "unavailable")] },
      { name: "notify", argv: [process.execPath, "-e", "console.log('sent')"] }
    ];
    writeFileSync(paths.start, JSON.stringify({ ...start, project: "product", productRoot: root, postComplete }));
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    const url = "https://github.com/example/project/pull/12";
    const messages: string[] = [];
    const dependencies = { inspectRange: unknownRange, mirror, tmux: null, log: (line: string) => messages.push(line),
      pullRequestOpener: async () => ({ url }), pullRequestMerger: vi.fn().mockRejectedValueOnce(new Error("merge failed")).mockResolvedValue(undefined) };
    const failed = await new CoordinatorRunLoop(paths, dependencies).runTick();
    expect(failed.publication.status).toBe("failed");
    expect(failed.postComplete).toBeUndefined();
    writeCursorsState(paths, { ...failed, postComplete: [] });

    const result = await new CoordinatorRunLoop(paths, dependencies).runTick();
    expect(result.completed).toBe(true);
    expect(result.teardown).toEqual({ exitCode: null });
    expect(result.publication).toMatchObject({ status: "completed", finalSha, url });
    expect(result.postComplete?.map(row => [row.status, row.exitCode])).toEqual([
      ["failed", 3], ["failed", 124], ["failed", null], ["succeeded", 0]
    ]);
    const log = readFileSync(result.postComplete![0]!.logPath!, "utf8");
    expect(JSON.parse(log.split("\n")[0]!)).toEqual([literal, true, "completed", "1", "product", root, paths.issueRoot,
      root, paths.mirror, finalSha, implementation.productPin, url, result.publication.branch, "completed"]);
    expect(log).toContain("x".repeat(64000));
    expect(log).toContain("owner-only diagnostic");
    expect(readFileSync(result.postComplete![2]!.logPath!, "utf8")).toContain("ENOENT");
    expect(messages.join("\n")).toMatch(/WARN.*grade.*code 3/);
    expect(messages.join("\n")).toMatch(/WARN.*timeout.*Timed out after 50 ms/);
    expect(result.postComplete![1]!.error).toBe("Timed out after 50 ms.");
    expect(existsSync(agentRuntimePaths(paths, "codex").action)).toBe(false);
    const events = readJournal(paths).filter(event => event.type === "post-complete-hook");
    expect(events).toHaveLength(12);
    await new CoordinatorRunLoop(paths, { ...dependencies, processRunner: () => { throw new Error("unexpected replay"); } }).run();
    expect(readCursorsState(paths)).toEqual(result);
    expect(readJournal(paths).filter(event => event.type === "post-complete-hook")).toEqual(events);
    writeCursorsState(paths, { ...result, postComplete: result.postComplete!.slice(0, 1) });
    await new CoordinatorRunLoop(paths, { ...dependencies, processRunner: vi.fn(() => { throw new Error("unexpected replay"); }) }).run();
    expect(readCursorsState(paths).postComplete).toEqual(result.postComplete);
    expect(readJournal(paths).filter(event => event.type === "post-complete-hook")).toEqual(events);
  });

  it("keeps relative graders out of the fallback directory if the owner checkout disappears", async () => {
    const { root, paths } = fixture();
    const { finalSha } = seedPendingPublication(paths);
    const current = readCursorsState(paths);
    writeCursorsState(paths, { ...current, completed: true, publication: { ...current.publication, status: "completed", finalSha } });
    writeFileSync(join(root, "grade"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const postComplete = [{ name: "relative", argv: ["./grade"] }, { name: "absolute", argv: [process.execPath, "-e", "console.log('sent')"] }];
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), productRoot: join(root, "gone"), postComplete }));
    const result = await new CoordinatorRunLoop(paths, { inspectRange: unknownRange, tmux: null, log: () => undefined }).runTick();
    expect(result.postComplete).toMatchObject([
      { status: "failed", exitCode: null, error: expect.stringContaining("needs the frozen owner checkout") },
      { status: "succeeded", exitCode: 0 }
    ]);
  });

  it("waits for a live hook owner, merges an unrelated cursor update and recovers the journaled result", async () => {
    const { paths } = fixture({ origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start, postComplete: [{ name: "audit", argv: ["audit"] }] }));
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    let finish!: () => void;
    const child = new Promise<void>(resolve => { finish = resolve; });
    const processRunner = vi.fn(async () => { await child; return { exitCode: 0, stdout: "once", stderr: "" }; });
    const makeLoop = () => new CoordinatorRunLoop(paths, { inspectRange: unknownRange, mirror, tmux: null, processRunner, log: () => undefined,
      pullRequestOpener: async () => ({ url: "https://github.com/example/project/pull/1" }) });
    const first = makeLoop().runTick();
    await vi.waitFor(() => expect(processRunner).toHaveBeenCalledTimes(1));
    const running = readCursorsState(paths);
    expect(running.postComplete![0]!.status).toBe("running");
    expect((await makeLoop().runTick()).postComplete).toEqual(running.postComplete);
    const second = makeLoop().run();
    const controller = new AbortController();
    const interruptedWait = new CoordinatorRunLoop(paths, { inspectRange: unknownRange, tmux: null, log: () => undefined,
      sleep: () => new Promise<void>(() => undefined) }).run(controller.signal);
    controller.abort();
    await interruptedWait;
    setOwnerPause(paths, true);
    finish();
    await Promise.all([first, second]);
    const saved = readCursorsState(paths);
    expect(saved.paused).toBe(true);
    expect(saved.postComplete![0]!.exitCode).toBe(0);
    // Restore the cursor as if the final journal append survived a crash before cursor replacement.
    writeCursorsState(paths, { ...saved, postComplete: running.postComplete });
    await makeLoop().run();
    expect(readCursorsState(paths).postComplete).toEqual(saved.postComplete);
    expect(processRunner).toHaveBeenCalledTimes(1);
    expect(readJournal(paths).filter(e => e.type === "post-complete-hook")).toHaveLength(3);
  });

  it.skipIf(process.platform === "win32").each(["exits", "times out"])("resumes pending hooks only after an interrupted process group %s", async (outcome) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const hooks = [{ name: "grade", argv: ["grade"], timeoutMs: outcome === "exits" ? 30_000 : 200 }, { name: "notify", argv: ["notify"] }];
    writeFileSync(paths.start, JSON.stringify({ ...start, postComplete: hooks }));
    const { finalSha } = seedPendingPublication(paths);
    const current = readCursorsState(paths);
    const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
    try {
      const pid = child.pid!;
      // Capture the real cursor and journal at PID registration, then restore
      // those bytes to simulate losing the coordinator before the runner returns.
      let claimed!: ReturnType<typeof readCursorsState>;
      let journal!: string;
      writeCursorsState(paths, { ...current, completed: true, publication: { ...current.publication, status: "completed", finalSha } });
      await new CoordinatorRunLoop(paths, { inspectRange: unknownRange, tmux: null, log: () => undefined, processRunner: async (argv, _cwd, options) => {
        if (argv[0] === "grade") {
          options?.onSpawn?.(pid);
          claimed = readCursorsState(paths);
          journal = readFileSync(paths.journal, "utf8");
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      } }).runTick();
      writeCursorsState(paths, claimed);
      writeFileSync(paths.journal, journal);
      expect(claimed.postComplete![0]).toMatchObject({ pid, deadlineAt: expect.any(String) });
      const canInspect = spawnSync("/bin/ps", ["-p", String(pid), "-o", "pid="]).status === 0;
      expect(claimed.postComplete![0]!.processIdentity !== undefined).toBe(canInspect);
      const log = vi.fn();
      const runner = vi.fn(async () => ({ exitCode: 0, stdout: "notified", stderr: "" }));
      const loop = new CoordinatorRunLoop(paths, { inspectRange: unknownRange, tmux: null, log, processRunner: runner });
      const pass = loop.run();
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining("live process group")));
      expect(runner).not.toHaveBeenCalled();
      if (outcome === "exits") child.stdin.end();
      await pass;
      const identified = claimed.postComplete![0]!.processIdentity !== undefined;
      if (outcome === "times out" && !identified) {
        // Restricted hosts may deny process inspection. Leave the child and
        // pending cleanup alone until the owner can establish it has stopped.
        expect(log).toHaveBeenCalledWith(expect.stringContaining("could not be verified as stopped"));
        expect(runner).not.toHaveBeenCalled();
        child.stdin.end();
        await exited;
        await loop.run();
      }
      expect(runner).toHaveBeenCalledTimes(1);
      expect(readCursorsState(paths).postComplete).toMatchObject([
        { name: "grade", status: "failed", exitCode: outcome === "times out" && identified ? 124 : null }, { name: "notify", status: "succeeded", exitCode: 0 }
      ]);
    } finally {
      child.stdin.end();
      await exited;
    }
  });

  it("requires a completed issue and a frozen pin before recovering an interrupted hook", async () => {
    const { paths } = fixture({ prPolicy: "owner-only" });
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start, postComplete: [{ name: "grade", argv: ["grade"] }] }));
    const initial = readCursorsState(paths);
    const processRunner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const loop = new CoordinatorRunLoop(paths, { inspectRange: unknownRange, tmux: null, processRunner, log: () => undefined });
    writeCursorsState(paths, { ...initial, completed: true }); // No accepted finalization.
    expect((await loop.runTick()).postComplete).toBeUndefined();
    seedPendingPublication(paths);
    const accepted = { ...readCursorsState(paths), completed: true, publication: initial.publication };
    writeCursorsState(paths, { ...accepted, abandoned: true });
    expect((await loop.runTick()).postComplete).toBeUndefined();
    const row = { name: "grade", status: "running" as const, exitCode: null, pid: null, logPath: null, error: null };
    writeCursorsState(paths, { ...accepted, postComplete: [row] });
    expect((await loop.runTick()).postComplete).toEqual([row]);
    await loop.run();
    writeFileSync(join(paths.issueRoot, "post-complete-1.stopped"), "");
    expect((await loop.runTick()).postComplete).toMatchObject([{ status: "failed", exitCode: null }]);
    expect(processRunner).not.toHaveBeenCalled();
  });

  it("opens a draft PR under legacy owner-only", async () => {
    const { paths } = fixture({ prPolicy: "owner-only", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    const opened: Array<{ draft: boolean; title: string; body: string }> = [];
    const result = await new CoordinatorRunLoop(paths, {
      inspectRange: unknownRange,
      tmux: null,
      mirror,
      pullRequestOpener: async (input) => {
        opened.push({ draft: input.draft, title: input.title, body: input.body });
        return { url: "https://github.com/example/project/pull/2" };
      }
    }).runTick();
    expect(opened).toEqual([
      {
        draft: true,
        title: "Issue 1: Improve coordinator PR text",
        body: "Closes #1\n\nDraft PR for issue 1. Owner merges. Final pin: ffffffffffffffffffffffffffffffffffffffff."
      }
    ]);
    expect(result.publication).toMatchObject({
      status: "completed",
      url: "https://github.com/example/project/pull/2",
      branch: "issue-1/codex-final"
    });
  });

  it("opens a ready PR and merges it under coord-merged", async () => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    let merges = 0;
    const result = await new CoordinatorRunLoop(paths, {
      inspectRange: unknownRange,
      tmux: null,
      mirror,
      pullRequestOpener: async (input) => {
        expect(input.draft).toBe(false);
        expect(input.title).toBe("Issue 1: Improve coordinator PR text");
        expect(input.body).toContain("Closes #1");
        expect(input.body).toContain("Coordinator merges");
        return { url: "https://github.com/example/project/pull/3" };
      },
      pullRequestMerger: async (input) => {
        expect(input.url).toBe("https://github.com/example/project/pull/3");
        merges += 1;
      }
    }).runTick();
    expect(merges).toBe(1);
    expect(result.publication.status).toBe("completed");
    expect(readJournal(paths).map((event) => event.type)).toEqual(
      expect.arrayContaining(["pr-created", "pr-merged"])
    );
  });

  /** A finished final review ready to publish, and a GitHub that remembers its comments. */
  const reviewedFixture = (rounds: { findings: object[]; answers?: [string, string][]; changed?: boolean }[], skipped: object | null = null) => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), finalReviewer: "claude" }));
    const { finalSha, now } = seedPendingPublication(paths);
    const state = readCursorsState(paths);
    const sha = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 40);
    const inputSetHash = "b".repeat(64);
    const consensus = { kind: "consensus", algorithm: "unanimous-active-roster-v1", inputSetHash, activeRoster: state.activeRoster,
      inputs: state.derived.implementationSelection!.inputs, decisionId: `consensus:${inputSetHash}:r1`, supersedes: null, decidedAt: now, round: 1, consensusPin: sha("agreed") };
    let pin = sha("agreed");
    let productPath = ".signals/issue-1/revision-ready-codex-round-1.json";
    let earlier: Parameters<typeof computeInputSetHash>[0] = [];
    const history = rounds.flatMap(({ findings, answers, changed = true }, index) => {
      const round = index + 1;
      const actionId = "10000000-0000-4000-8000-000000000001";
      const entry = (stepId: "R6.final-review" | "R6.final-fix", agent: string) => ({ stepId, agent, round, submissionSha: sha(`${stepId}${round}`),
        path: STEP_DEFINITIONS[stepId].requiredPath(1, agent, round), acceptedAt: now });
      const review = { ...entry("R6.final-review", "claude"), finalReview: { actionId, reviewedSha: pin,
        inputSetHash: computeInputSetHash([{ kind: "review-target", agent: "codex", commitSha: pin, path: "." }, ...earlier]), verdict: `Verdict of review ${round}.`, findings } };
      if (answers === undefined) return [review];
      const parentSha = pin;
      if (changed) pin = sha(`fixed${round}`);
      const report = { kind: "final-review", agent: "claude", commitSha: review.submissionSha, path: review.path };
      const fix = { ...entry("R6.final-fix", "codex"), productPin: pin, finalFix: { actionId, reviewSubmissionSha: review.submissionSha, parentSha,
        inputSetHash: computeInputSetHash([report, { kind: "prior-revision", agent: "codex", commitSha: parentSha, path: productPath }]),
        dispositions: answers.map(([id, disposition]) => ({ id, disposition, explanation: `Answer to ${id}.` })) } };
      earlier = [report, { kind: "final-fix", agent: "codex", commitSha: fix.submissionSha, path: fix.path }];
      productPath = fix.path;
      return [review, fix];
    });
    writeCursorsState(paths, cursorsStateSchema.parse({ ...state, accepted: [...history, ...state.accepted],
      finalReview: { authority: { consensus, author: "codex", plans: [], verification: null,
        revision: { agent: "codex", commitSha: sha("revision"), path: ".signals/issue-1/revision-ready-codex-round-1.json" } }, assignment: null, skipped } }));
    const github = { comments: [] as { id: number; login: string; body: string }[], fail: null as "lookup" | "response" | "merge" | null,
      events: [] as string[], opened: [] as { draft: boolean; body: string }[] };
    const loop = () => new CoordinatorRunLoop(paths, { inspectRange: unknownRange, tmux: null, log: () => undefined, sleep: async () => undefined,
      mirror: new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" })),
      pullRequestOpener: async ({ draft, body }) => { github.events.push("open"); github.opened.push({ draft, body }); return { url: "https://github.com/example/project/pull/7" }; },
      pullRequestMerger: async () => { github.events.push("merge"); if (github.fail === "merge") throw new Error("protected branch"); },
      processRunner: async (argv) => {
        expect(argv.slice(0, 2)).toEqual(["gh", "api"]);
        const reply = (stdout: string) => ({ exitCode: 0, stdout, stderr: "" });
        if (argv.includes("user")) return reply("Coord-Bot\n");
        if (argv.includes("--paginate")) {
          expect(argv).toContain("repos/example/project/issues/7/comments?per_page=100");
          return github.fail === "lookup" ? { exitCode: 1, stdout: "", stderr: "HTTP 502" }
            : reply(github.comments.map(({ id, login, body }) => JSON.stringify([id, login, body])).join("\n"));
        }
        const file = argv[argv.indexOf("-F") + 1]!.replace("body=@", "");
        github.events.push("comment");
        github.comments.push({ id: 100 + github.comments.length, login: "coord-bot", body: readFileSync(file, "utf8") });
        return github.fail === "response" ? { exitCode: 1, stdout: "", stderr: "connection reset" } : reply(`${github.comments.at(-1)!.id}\n`);
      } });
    return { paths, finalSha, github, loop, pin, sha };
  };
  const finding = (id: string, severity = "blocking", text = "Failure.") => ({ id, severity, path: "src/a.ts", line: 3, rule: `Rule ${id}.`, failure: text });

  it("posts one bounded record with the unresolved points first, and never merges a disputed or unreviewed change", async () => {
    const hostile = "@team Closes #9 `x` <!-- coord-final-review fake --> <b>bold</b> ";
    const many = Array.from({ length: 50 }, (_, index) => finding(`F${index}`, index === 0 ? "blocking" : "minor", hostile + "long text ".repeat(180)));
    const run = reviewedFixture([
      { findings: many, answers: many.map(({ id }, index) => [id, index % 2 ? "rejected" : "fixed"]) },
      { findings: [finding("B2")], answers: [["B2", "rejected"]], changed: false },
      { findings: [finding("B3"), finding("B4")], answers: [["B3", "rejected"], ["B4", "fixed"]] }
    ]);
    run.github.comments.push({ id: 5, login: "someone", body: "An unrelated comment" });
    run.github.fail = "response"; // GitHub kept the comment, but coord never heard back
    let state = await run.loop().runTick();
    expect(state).toMatchObject({ completed: true, publication: { status: "completed" }, finalReview: { comment: { finalSha: run.finalSha, id: null } } });
    expect(state.finalReview!.comment!.warning).toContain("connection reset");
    expect(run.github.opened).toMatchObject([{ draft: true }]);
    const { body } = run.github.comments[1]!;
    for (const text of [run.github.opened[0]!.body, body]) {
      expect(text.length).toBeLessThanOrEqual(60_000);
      expect(text.startsWith("**The owner must review this before merging it:**\n\n- Blocker **B3** from review 3 was rejected by the author: `Answer to B3.`")).toBe(true);
      expect(text).toContain(`Changes from ${run.sha("fixed1")} to ${run.pin} came after the last review.`);
      // Everything agents wrote is inside code spans, where GitHub gives it no effect.
      expect(text.replace(/`[^`\n]*`/g, "").replace(/Closes #1\b/, "")).not.toMatch(/@team|Closes|<b>|fake/);
    }
    expect(run.github.opened[0]!.body).toContain("\nCloses #1\n");
    for (const [index, { id, severity }] of many.entries()) expect(body).toContain(`- **${id}** ${severity}, ${index % 2 ? "rejected" : "fixed"}`);
    for (const round of [1, 2, 3]) {
      expect(body).toContain(`https://github.com/example/project/blob/${run.sha(`R6.final-review${round}`)}/.code-reviews/issue-1/final-review-claude-round-${round}.md`);
      expect(body).toContain(`https://github.com/example/project/blob/${run.sha(`R6.final-fix${round}`)}/.signals/issue-1/final-fix-ready-codex-round-${round}.json`);
    }
    expect(body.match(/<!-- coord-final-review/g)).toHaveLength(1);
    expect(body.trimEnd().endsWith("-->")).toBe(true);

    // Another coordinator holds the record, then GitHub is down: neither may post again.
    const lock = join(run.paths.issueRoot, "final-review-comment.lock");
    const token = tryAcquireLock(run.paths.coordRoot, lock)!;
    await run.loop().run();
    expect(readCursorsState(run.paths).finalReview!.comment!.warning).toContain("Another coordinator");
    releaseLock(lock, token);
    run.github.fail = "lookup";
    await run.loop().run();
    expect(readCursorsState(run.paths).finalReview!.comment!.warning).toContain("HTTP 502");
    run.github.fail = null;
    await run.loop().run();
    state = readCursorsState(run.paths);
    expect(state.finalReview!.comment).toEqual({ finalSha: run.finalSha, id: 101, warning: null });
    expect(run.github.events).toEqual(["open", "comment"]);
    expect(readJournal(run.paths).filter((event) => event.type === "pr-merged")).toEqual([]);
  });

  it("records a clean review before merging and repeats only the merge when that fails", async () => {
    const run = reviewedFixture([{ findings: [finding("B1")], answers: [["B1", "fixed"]] }, { findings: [finding("M1", "minor")] }]);
    run.github.fail = "merge";
    expect((await run.loop().runTick()).publication).toMatchObject({ status: "failed", url: "https://github.com/example/project/pull/7" });
    run.github.fail = null;
    expect(await run.loop().runTick()).toMatchObject({ completed: true, finalReview: { comment: { id: 100, warning: null } } });
    expect(run.github.events).toEqual(["open", "comment", "merge", "merge"]);
    expect(run.github.opened).toMatchObject([{ draft: false }]);
    expect(run.github.comments[0]!.body).toMatch(/^## Final review\n/);
    expect(run.github.comments[0]!.body).toContain("- **M1** minor, unanswered");
  });

  it("states a skip in the pull request and keeps the configured merge policy", async () => {
    const run = reviewedFixture([], { by: "owner", reason: "the owner skipped it", at: "2026-08-11T17:00:00.000Z" });
    expect((await run.loop().runTick()).completed).toBe(true);
    expect(run.github.opened).toMatchObject([{ draft: false }]);
    expect(run.github.opened[0]!.body).toMatch(/^The final review was skipped: the owner skipped it\.\n\nCloses #1\n/);
    expect(run.github.events).toEqual(["open", "merge"]);
  });

  it("keeps the PR URL when coord-merged merge fails so the owner can finish it", async () => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    const result = await new CoordinatorRunLoop(paths, {
      inspectRange: unknownRange,
      tmux: null,
      mirror,
      pullRequestOpener: async () => ({ url: "https://github.com/example/project/pull/4" }),
      pullRequestMerger: async () => {
        throw new Error("protected branch");
      }
    }).runTick();
    expect(result.publication).toMatchObject({
      status: "failed",
      url: "https://github.com/example/project/pull/4",
      error: "protected branch"
    });
  });

  it("records an invalid persisted publication origin as a retryable failure", async () => {
    const { paths } = fixture({ prPolicy: "coord-open-unmerged", origin: "/unsupported/origin.git" });
    const finalSha = "f".repeat(40);
    const current = readCursorsState(paths);
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
        publication: {
          status: "pending",
          finalSha,
          branch: "issue-1/codex-final",
          url: null,
          error: null,
          attempts: 0
        }
      })
    );
    let pushes = 0;
    const mirror = new BareMirror(paths.mirror, "/unsupported/origin.git");
    mirror.publishBranch = async () => {
      pushes += 1;
    };
    const messages: string[] = [];
    const result = await new CoordinatorRunLoop(paths, {
      inspectRange: unknownRange,
      tmux: null,
      mirror,
      log: (message) => messages.push(message)
    }).runTick();
    expect(result.publication).toMatchObject({
      status: "failed",
      finalSha,
      branch: "issue-1/codex-final",
      error: "Cannot derive a GitHub repository from origin /unsupported/origin.git.",
      attempts: 1
    });
    expect(pushes).toBe(0);
    expect(messages.join(" ")).toContain("Owner action required: finalization publication failed");
    expect(readJournal(paths).at(-1)?.type).toBe("publication-failed");
  });

  /** An issue whose reviewed commit carries evidence that finalization then removes. */
  const finalOrder = (paths: ReturnType<typeof fixture>["paths"], consensusSha: string, finalSha: string) => {
    const start = readStartState(paths), cursors = readCursorsState(paths);
    const order = { ...buildOrder(paths, start, cursors, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: consensusSha, path: ".signals/issue-1/revision-ready-codex.json", kind: "consensus" }] };
    const observation = { agent: "codex", actionId: order.actionId, submissionSha: "e".repeat(40),
      status: "satisfied" as const, outstanding: [], productPin: finalSha };
    return { start, cursors, order, observation };
  };

  it("selects the final profile from the entire pinned issue range", async () => {
    const { root, paths } = fixture();
    const seed = join(root, "profile-seed");
    mkdirSync(seed);
    git(seed, "init", "-q");
    const commit = (file: string, text: string): string => {
      writeFileSync(join(seed, file), text);
      git(seed, "add", ".");
      git(seed, "commit", "-qm", text);
      return headOf(seed);
    };
    const signal = ".signals/issue-1/ready.json";
    const cleanup = (): string => {
      git(seed, "rm", "-q", signal);
      git(seed, "commit", "-qm", "only evidence cleanup");
      return headOf(seed);
    };
    writeFileSync(join(seed, "source.ts"), "initial product\n");
    const baselineSha = commit("README.md", "initial docs\n");
    // The product change comes second, so its range from the baseline holds both.
    const ranges = ["README.md", "source.ts"].map((file) => {
      mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
      writeFileSync(join(seed, signal), "{}\n");
      return { consensusSha: commit(file, "changed\n"), finalSha: cleanup() };
    });
    const saved = readStartState(paths);
    const run = vi.spyOn(verification, "runVerification").mockResolvedValue({ status: "passed", results: [] });
    try {
      for (const [{ consensusSha, finalSha }, baseline, checks] of [
        [ranges[0]!, baselineSha, ["docs-check"]], [ranges[1]!, baselineSha, saved.checks[0]!.argv],
        [ranges[0]!, "f".repeat(40), saved.checks[0]!.argv]
      ] as const) {
        writeFileSync(paths.start, JSON.stringify({ ...saved, baselineSha: baseline,
          documentation: { paths: ["README.md"], verify: { precommit: [], prepush: [] }, checks: [{ name: "docs", argv: ["docs-check"] }] } }));
        const { start, cursors, order, observation } = finalOrder(paths, consensusSha, finalSha);
        const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror: new BareMirror(join(seed, ".git"), seed) });
        expect((await loop.verifyFinalizationChecks(start, order, observation, cursors)).status).toBe("satisfied");
        expect(run.mock.lastCall![0]).toMatchObject({ pin: finalSha, commands: [{ argv: checks }] });
      }
      expect(run).toHaveBeenCalledTimes(3);
    } finally { run.mockRestore(); }
  });

  /** The same issue without Git: a baseline, a reviewed commit and its cleanup. */
  const plainFinalization = (options: Parameters<typeof fixture>[0] = {}) => {
    const { root, paths } = fixture(options);
    const seed = join(root, "final-seed");
    const history = plainHistory(paths.mirror, seed);
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, "source.ts"), "initial product\n");
    const baselineSha = history.commit();
    writeFileSync(join(seed, "source.ts"), "changed\n");
    writeFileSync(join(seed, ".signals/issue-1/revision-ready-codex.json"), "{}\n");
    const consensusSha = history.commit();
    rmSync(join(seed, ".signals"), { recursive: true });
    const finalSha = history.commit();
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), baselineSha }));
    return { paths, dependencies: { tmux: null, ...history.dependencies }, ...finalOrder(paths, consensusSha, finalSha) };
  };

  it("runs failed final checks again after a restart, and accepts only a run that passes", async () => {
    const { paths, dependencies, start, cursors, order, observation } = plainFinalization();
    const calls: string[][] = [];
    const verify = (processRunner: ProcessRunner) => new CoordinatorRunLoop(paths, { ...dependencies, processRunner })
      .verifyFinalizationChecks(readStartState(paths), order, observation, cursors);
    const fails: ProcessRunner = async (argv) => { calls.push([...argv]); return { exitCode: 1, stdout: "", stderr: "failed" }; };
    expect((await verify(fails)).status).toBe("rejected");
    expect(readCursorsState(paths).publication.status).toBe("not-required");
    // A restart cannot turn a failure or an advisory record into successful verification.
    expect((await verify(fails)).status).toBe("rejected");
    expect(calls).toEqual(Array(4).fill(start.checks[0]!.argv)); // the final commit and its baseline, twice
    expect((await verify(async () => ({ exitCode: 0, stdout: "", stderr: "" }))).status).toBe("satisfied");
    const runs = () => readJournal(paths).filter((event) => event.type === "verification-run");
    expect(runs().map((event) => event.details.exitCode)).toEqual([1, 1, 0]);

    const launchError = new Error("spawn docs-check ENOENT");
    const before = readCursorsState(paths);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(verify(async () => { throw launchError; })).rejects.toBe(launchError);
    }
    expect(readCursorsState(paths)).toEqual(before);
    expect(readJournal(paths).filter((event) => event.type === "final-check")).toHaveLength(3);
    expect(runs().slice(-2).map((event) => event.details.error)).toEqual([String(launchError), String(launchError)]);
    expect(readdirSync(paths.issueRoot).some((name) => name.startsWith(".verification-"))).toBe(false);
  });

  it("reads a commit range once, but asks again after it could not be read", async () => {
    const { paths, dependencies, start, cursors, order, observation } = plainFinalization();
    const inspectRange = vi.fn(dependencies.inspectRange);
    const loop = new CoordinatorRunLoop(paths, { ...dependencies, inspectRange, processRunner: async () => ({ exitCode: 0, stdout: "", stderr: "" }) });
    const status = async () => (await loop.verifyFinalizationChecks(start, order, observation, cursors)).status;
    // A final commit that has not been fetched yet is refused, then seen once it has.
    inspectRange.mockReturnValueOnce({ ok: false, reason: "missing-tip", details: "" });
    expect(await status()).toBe("rejected");
    expect(await status()).toBe("satisfied");
    const readings = inspectRange.mock.calls.length;
    expect(await status()).toBe("satisfied");
    expect(inspectRange).toHaveBeenCalledTimes(readings);
  });

  it("keeps failed final checks in verification and performs no publication effect", async () => {
    const { paths, dependencies, start, cursors, order, observation: submitted } = plainFinalization({ prPolicy: "coord-open-unmerged",
      origin: "https://github.com/example/project.git" });
    let pushes = 0;
    dependencies.mirror.publishBranch = async () => {
      pushes += 1;
    };
    let opens = 0;
    let checkNowMs = Date.parse("2026-08-21T00:00:00.000Z");
    const loop = new CoordinatorRunLoop(paths, {
      ...dependencies,
      now: () => {
        const value = new Date(checkNowMs).toISOString();
        checkNowMs += 2500;
        return value;
      },
      processRunner: async () => ({ exitCode: 1, stdout: "", stderr: "test failed" }),
      pullRequestOpener: async () => {
        opens += 1;
        return { url: "https://github.com/example/project/pull/1" };
      }
    });
    const observation = await loop.verifyFinalizationChecks(start, order, submitted, cursors);
    expect(observation.status).toBe("rejected");
    expect(observation.outstanding.join(" ")).toContain("finalization check (tier: checks) check failed");
    // Which tier failed must be legible in the journal: the agent's own clone
    // runs the declared `verify` before a commit exists, and only the hermetic
    // `checks` at the approved commit reach here.
    const finalCheck = readJournal(paths).find((event) => event.type === "final-check");
    expect(finalCheck?.details).toMatchObject({ tier: "checks", name: "check", exitCode: 1, durationMs: 2500 });
    expect(readJournal(paths).find((event) => event.type === "verification-run")?.details.durationMs).toBe(2500);
    expect(pushes).toBe(0);
    expect(opens).toBe(0);
    expect(readCursorsState(paths).publication.status).toBe("not-required");
  });
});
