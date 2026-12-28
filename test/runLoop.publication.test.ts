import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ensureReviewComment } from "../src/githubIssue.js";
import { git } from "./support/workspaceFixture.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop, githubRepositoryFromOrigin } from "../src/runLoop.js";
import { cursorsStateSchema, readCursorsState, readJournal, readStartState, writeCursorsState } from "../src/state.js";
import { setOwnerPause } from "../src/ownerControls.js";
import { fixture, seedPendingPublication } from "./support/runLoopFixture.js";

describe("effectful run loop", () => {
  it("reconciles a lost review comment response on later pages, ignoring another account's marker", async () => {
    const marker = "<!-- coord-final-review-test -->";
    const body = "Review\n" + marker;
    let posts = 0;
    let lookup = false;
    const post = () => ensureReviewComment({ marker, body, account: "owner", check: () => undefined,
      repository: "example/project", cwd: "/", url: "https://github.com/example/project/pull/5",
      runner: async argv => {
        if (argv.includes("POST")) {
          posts++;
          expect(argv.at(-1)).toBe("body=" + body);
          throw new Error("lost response");
        }
        expect(argv).toContain("--paginate");
        const pages = [[{ id: 1, body, user: { login: "other" } }], posts ? [{ id: 22, body, user: { login: "Owner" } }] : []];
        return { exitCode: lookup ? 0 : 1, stdout: JSON.stringify(pages), stderr: "offline" };
      } });
    await expect(post()).rejects.toThrow("offline");
    expect(posts).toBe(0);
    lookup = true;
    await expect(post()).rejects.toThrow("lost response");
    await expect(post()).resolves.toBe(22);
    expect(posts).toBe(1);
  });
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
    const dependencies = { mirror, tmux: null, log: (line: string) => messages.push(line),
      pullRequestOpener: async () => ({ url }), pullRequestMerger: vi.fn().mockRejectedValueOnce(new Error("merge failed")).mockResolvedValue(undefined) };
    const failed = await new CoordinatorRunLoop(paths, dependencies).runTick();
    expect(failed.publication.status).toBe("failed");
    expect(failed.postComplete).toBeUndefined();
    writeCursorsState(paths, { ...failed, postComplete: [] });

    const result = await new CoordinatorRunLoop(paths, dependencies).runTick();
    expect(result.completed).toBe(true);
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
    const result = await new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined }).runTick();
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
    const makeLoop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, processRunner, log: () => undefined,
      pullRequestOpener: async () => ({ url: "https://github.com/example/project/pull/1" }) });
    const first = makeLoop().runTick();
    await vi.waitFor(() => expect(processRunner).toHaveBeenCalledTimes(1));
    const running = readCursorsState(paths);
    expect(running.postComplete![0]!.status).toBe("running");
    expect((await makeLoop().runTick()).postComplete).toEqual(running.postComplete);
    const second = makeLoop().run();
    const controller = new AbortController();
    const interruptedWait = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined,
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
      await new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined, processRunner: async (argv, _cwd, options) => {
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
      const loop = new CoordinatorRunLoop(paths, { tmux: null, log, processRunner: runner });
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
    const loop = new CoordinatorRunLoop(paths, { tmux: null, processRunner, log: () => undefined });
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

  it.each(["rejected", "fixed", "skipped"])("retries only the review comment after publication (%s)", async mode => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const start = { ...readStartState(paths), finalReviewer: "claude" };
    writeFileSync(paths.start, JSON.stringify(start));
    const state = readCursorsState(paths);
    const pin = "1".repeat(40);
    const revision = { stepId: "R6.revise" as const, agent: "codex", round: 1, submissionSha: "2".repeat(40),
      path: "revision.json", productPin: pin, acceptedAt: start.createdAt };
    const consensus = { kind: "consensus" as const, algorithm: "unanimous-active-roster-v1" as const,
      activeRoster: state.activeRoster, round: 1, consensusPin: pin, inputSetHash: "3".repeat(64),
      decisionId: `consensus:${"3".repeat(64)}:r1`, decidedAt: start.createdAt, supersedes: null,
      inputs: [{ kind: "revision" as const, agent: "codex", path: revision.path, submissionSha: revision.submissionSha, productPin: pin }] };
    state.accepted.unshift(revision);
    state.derived.consensus = consensus;
    state.finalReview = { consensus, author: "codex", plans: [], skipped: mode === "skipped" ? "owner request" : undefined };
    const actionId = "20000000-0000-4000-8000-000000000001";
    for (let round = 1; mode !== "skipped" && round <= 3; round++) {
      const reviewSha = String(round + 2).repeat(40);
      const fixed = mode === "fixed" && round === 3;
      const productPin = fixed ? "9".repeat(40) : pin;
      const findings = Array.from({ length: 50 }, (_, i) => ({ id: "F" + round + "_" + i, severity: "blocking" as const,
        file: "src/a.ts", line: 1, rule: "@user <!-- marker --> " + "x".repeat(1800), failure: "data lost" }));
      state.accepted.push({ stepId: "R6.final-review", agent: "claude", round, submissionSha: reviewSha,
        path: "review.md", acceptedAt: start.createdAt,
        report: { actionId, pin, inputSetHash: consensus.inputSetHash, findings, verdict: "blocking" } });
      state.accepted.push({ stepId: "R6.final-fix", agent: "codex", round, submissionSha: String(round + 5).repeat(40),
        path: "fix.json", acceptedAt: start.createdAt, productPin, fix: { actionId, artifact: "final-fix-ready", protocolVersion: 1,
          issue: 1, issueSessionId: start.issueSessionId, inputSetHash: consensus.inputSetHash, scopeHash: consensus.inputSetHash,
          reviewSha, basedOn: [pin], revisedBranchHead: productPin, round, agent: "codex",
          responses: findings.map(f => ({ id: f.id, disposition: fixed ? "fixed" : "rejected", reason: "retained rows" })) } });
    }
    writeCursorsState(paths, state);
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    const merged = vi.fn();
    const opened = vi.fn(async () => ({ url: "https://github.com/example/project/pull/9" }));
    const posted: string[] = [];
    let offline = true;
    const tick = () => new CoordinatorRunLoop(paths, { tmux: null, mirror, pullRequestMerger: merged,
      pullRequestOpener: opened, processRunner: async args => {
        if (args.includes("POST")) posted.push(args.at(-1)!.slice(5));
        return { exitCode: offline ? 1 : 0, stderr: "offline", stdout: args.includes("user") ? '{"login":"owner"}'
          : args.includes("POST") ? '{"id":12}' : '[[]]' };
      } }).runTick();
    expect((await tick()).publication).toMatchObject({ status: "completed", reviewComment: { error: "offline" } });
    offline = false;
    expect((await tick()).publication.reviewComment).toEqual({ id: 12 });
    await tick();
    expect(opened).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ draft: mode !== "skipped" }));
    expect(merged).toHaveBeenCalledTimes(mode === "skipped" ? 1 : 0);
    expect(posted).toHaveLength(1);
    const body = posted[0]!;
    expect(body.length).toBeLessThanOrEqual(60000);
    expect(body).toContain("<!-- coord-final-review-");
    expect(body).not.toContain("@user");
    if (mode === "skipped") expect(body).toContain("skipped");
    else {
      expect(body.startsWith(mode === "fixed" ? "**Last fix unreviewed" : "**Unresolved blocking")).toBe(true);
      expect(body.match(/· blocking · (?:fixed|rejected)/g)).toHaveLength(150);
      expect(body).toContain("F3_49");
      expect(body.match(/github.com\/example\/project\/blob\//g)).toHaveLength(6);
    }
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

  it("keeps the PR URL when coord-merged merge fails so the owner can finish it", async () => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    const result = await new CoordinatorRunLoop(paths, {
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

  it.each(["README.md", "source.ts", "missing-history"])("selects the final profile from the entire pinned issue range: %s", async (change) => {
    const { root, paths } = fixture();
    const seed = join(root, "profile-seed");
    mkdirSync(seed);
    git(seed, "init", "-q");
    writeFileSync(join(seed, "README.md"), "initial docs\n");
    writeFileSync(join(seed, "source.ts"), "initial product\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "baseline");
    const baselineSha = git(seed, "rev-parse", "HEAD");
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, ".signals/issue-1/ready.json"), "{}\n");
    writeFileSync(join(seed, change === "missing-history" ? "README.md" : change), "changed\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "implementation and evidence");
    const consensusSha = git(seed, "rev-parse", "HEAD");
    rmSync(join(seed, ".signals"), { recursive: true });
    git(seed, "add", "-u");
    git(seed, "commit", "-qm", "only evidence cleanup");
    const finalSha = git(seed, "rev-parse", "HEAD");
    git(root, "clone", "--bare", "-q", seed, paths.mirror);
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths),
      baselineSha: change === "missing-history" ? "f".repeat(40) : baselineSha,
      documentation: { paths: ["README.md"], verify: { precommit: [], prepush: [] },
        checks: [{ name: "docs", argv: ["docs-check"] }] }
    }));
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const order = { ...buildOrder(paths, start, cursors, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: consensusSha, path: ".signals/issue-1/ready.json", kind: "consensus" }] };
    const observation = { agent: "codex", actionId: order.actionId, submissionSha: finalSha,
      status: "satisfied" as const, outstanding: [], productPin: finalSha };
    const calls: string[][] = [];
    const dependencies = { tmux: null, mirror: new BareMirror(paths.mirror, seed),
      processRunner: async (argv: readonly string[]) => { calls.push([...argv]); return { exitCode: 1, stdout: "", stderr: "failed" }; } };
    const failed = await new CoordinatorRunLoop(paths, dependencies).verifyFinalizationChecks(start, order, observation, cursors);
    expect(failed.status).toBe("rejected");
    expect(readCursorsState(paths).publication.status).toBe("not-required");
    // A restart cannot turn a failure or an advisory record into successful verification.
    const retried = await new CoordinatorRunLoop(paths, dependencies).verifyFinalizationChecks(readStartState(paths), order, observation, cursors);
    expect(retried.status).toBe("rejected");
    expect(calls).toHaveLength(change === "missing-history" ? 2 : 4);
    expect(calls[0]).toEqual(change === "README.md" ? ["docs-check"] : start.checks[0]!.argv);
    const passed = await new CoordinatorRunLoop(paths, { ...dependencies,
      processRunner: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }).verifyFinalizationChecks(start, order, observation, cursors);
    expect(passed.status).toBe("satisfied");
    expect(readJournal(paths).filter((event) => event.type === "verification-run").map((event) => event.details.exitCode)).toEqual([1, 1, 0]);
    if (change === "README.md") {
      const launchError = new Error("spawn docs-check ENOENT");
      const before = readCursorsState(paths);
      for (let attempt = 0; attempt < 2; attempt++) {
        const restarted = new CoordinatorRunLoop(paths, { ...dependencies,
          processRunner: async () => { throw launchError; } });
        await expect(restarted.verifyFinalizationChecks(start, order, observation, cursors)).rejects.toBe(launchError);
      }
      expect(readCursorsState(paths)).toEqual(before);
      expect(readJournal(paths).filter((event) => event.type === "final-check")).toHaveLength(3);
      expect(readJournal(paths).filter((event) => event.type === "verification-run").slice(-2))
        .toEqual([expect.objectContaining({ details: expect.objectContaining({ error: String(launchError) }) }),
          expect.objectContaining({ details: expect.objectContaining({ error: String(launchError) }) })]);
      expect(readdirSync(paths.issueRoot).some((name) => name.startsWith(".verification-"))).toBe(false);
    }
  });

  it("keeps failed final checks in verification and performs no publication effect", async () => {
    const { root, paths } = fixture({ prPolicy: "coord-open-unmerged", origin: "https://github.com/example/project.git" });
    const seed = join(root, "final-seed");
    execFileSync("git", ["init", "-q", seed]);
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, ".signals/issue-1/revision-ready-codex.json"), "{}\n");
    execFileSync("git", ["-C", seed, "add", "."]);
    execFileSync("git", ["-C", seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "revision"]);
    const revisionSha = execFileSync("git", ["-C", seed, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    rmSync(join(seed, ".signals/issue-1"), { recursive: true });
    execFileSync("git", ["-C", seed, "add", "-A"]);
    execFileSync("git", ["-C", seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "cleanup"]);
    const finalSha = execFileSync("git", ["-C", seed, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync("git", ["clone", "--bare", "-q", seed, paths.mirror]);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git");
    let pushes = 0;
    mirror.publishBranch = async () => {
      pushes += 1;
    };
    let opens = 0;
    let checkNowMs = Date.parse("2026-08-21T00:00:00.000Z");
    const loop = new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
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
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const baseOrder = buildOrder(paths, start, cursors, "codex", "R7.finalize", null);
    const order = {
      ...baseOrder,
      inputs: [
        {
          agent: "codex",
          commitSha: revisionSha,
          path: ".signals/issue-1/revision-ready-codex.json",
          kind: "consensus"
        }
      ]
    };
    const observation = await loop.verifyFinalizationChecks(
      start,
      order,
      {
        agent: "codex",
        actionId: order.actionId,
        submissionSha: "e".repeat(40),
        status: "satisfied",
        outstanding: [],
        productPin: finalSha
      },
      cursors
    );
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
