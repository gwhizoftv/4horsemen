import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { assertNoSymlink, containedPath, type IssueRuntimePaths } from "./paths.js";
import type { ProcessResult, ProcessRunner } from "./runLoop.js";
import {
  appendJournal,
  mutateCursorsState,
  POST_COMPLETE_DEFAULT_TIMEOUT_MS,
  readCursorsState,
  readJournal,
  type CursorsState,
  type PostCompleteHookState,
  type StartState
} from "./state.js";
import { releaseLock, tryAcquireLock } from "./verificationReceipts.js";

/**
 * Owner hooks after an issue completes (#279).
 *
 * They run only once the final pin is published and the completed cursor is on
 * disk, in declared order, from the frozen product checkout. Their results are
 * owner history: they never change publication, completion, ballots or agent
 * cursors, and nothing they print reaches an agent.
 *
 * Recovery never replays an effect. A row is claimed `running` before its child
 * is spawned, under an issue-local lock held by a live coordinator. A running
 * row found with the lock free belonged to a coordinator that died: its
 * journaled outcome is adopted if one was written, and otherwise it is recorded
 * as failed with an unknown exit for the owner to reconcile.
 */

export type PostCompleteInput = {
  paths: IssueRuntimePaths;
  start: StartState;
  runner: ProcessRunner;
  now: () => string;
  log: (message: string) => void;
  /** Present: wait while another live coordinator runs the hooks. Absent: leave them to it. */
  wait?: { sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>; pollMs: number; signal?: AbortSignal };
  env?: NodeJS.ProcessEnv;
};

const eligible = (start: StartState, cursors: CursorsState): boolean =>
  (start.postComplete?.length ?? 0) > 0 && cursors.completed && !cursors.abandoned &&
  cursors.publication.status === "completed" && cursors.publication.finalSha !== null;

const current = (cursors: CursorsState, finalSha: string, count: number): PostCompleteHookState[] | null =>
  cursors.postComplete?.finalSha === finalSha && cursors.postComplete.hooks.length === count ? cursors.postComplete.hooks : null;

/** The documented `COORD_*` values overwrite any stale inherited ones, even when empty. */
export const postCompleteEnvironment = (
  paths: IssueRuntimePaths, start: StartState, cursors: CursorsState, inherited: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv => ({
  ...inherited,
  COORD_ISSUE: String(start.issue),
  COORD_PROJECT: start.project ?? "",
  COORD_RUNTIME_ROOT: paths.coordRoot,
  COORD_ISSUE_DIR: paths.issueRoot,
  COORD_PRODUCT_ROOT: start.productRoot ?? "",
  COORD_MIRROR_PATH: paths.mirror,
  COORD_FINAL_SHA: cursors.publication.finalSha ?? "",
  COORD_CONSENSUS_SHA: cursors.derived.consensus?.consensusPin ?? "",
  COORD_PR_URL: cursors.publication.url ?? "",
  COORD_FINAL_BRANCH: cursors.publication.branch ?? "",
  COORD_OUTCOME: "completed"
});

const eventId = (finalSha: string, index: number, phase: "running" | "result"): string =>
  `post-complete:${finalSha}:${index}:${phase}`;

const lastLine = (result: ProcessResult): string => {
  const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  return (lines.at(-1) ?? "").slice(0, 300);
};

/** Classify a finished child: nonzero exits, timeouts and launch errors all fail. */
const outcome = (result: ProcessResult | null, launchError: string | null, timeoutMs: number):
  Pick<PostCompleteHookState, "status" | "exitCode" | "error"> => {
  if (result === null) return { status: "failed", exitCode: null, error: `could not launch: ${launchError ?? "unknown error"}` };
  if (result.exitCode === 0) return { status: "succeeded", exitCode: 0, error: null };
  if (result.exitCode === 124 && result.stderr.startsWith("Timed out after")) {
    return { status: "failed", exitCode: 124, error: `timed out after ${timeoutMs} ms` };
  }
  const detail = lastLine(result);
  return { status: "failed", exitCode: result.exitCode, error: `exited with code ${result.exitCode}${detail === "" ? "" : `: ${detail}`}` };
};

export const runPostCompleteHooks = async (input: PostCompleteInput): Promise<CursorsState> => {
  const { paths, start, now, log } = input;
  const initial = readCursorsState(paths);
  if (!eligible(start, initial)) return initial;
  const hooks = start.postComplete ?? [];
  const finalSha = initial.publication.finalSha as string;
  const outstanding = (cursors: CursorsState): boolean => {
    const rows = current(cursors, finalSha, hooks.length);
    return rows === null || rows.some((row) => row.status === "pending" || row.status === "running");
  };
  if (!outstanding(initial)) return initial;

  const lockPath = containedPath(paths.issueRoot, "post-complete", "hooks.lock");
  let token = tryAcquireLock(paths.coordRoot, lockPath);
  if (token === null) {
    if (input.wait === undefined) {
      log(`[WAIT] Issue ${start.issue}: another coordinator is running the post-completion hooks; leaving them to it.`);
      return initial;
    }
    log(`[WAIT] Issue ${start.issue}: waiting for another coordinator to finish the post-completion hooks...`);
    while (token === null) {
      if (input.wait.signal?.aborted) return readCursorsState(paths);
      await input.wait.sleep(input.wait.pollMs, input.wait.signal);
      token = tryAcquireLock(paths.coordRoot, lockPath);
    }
  }

  // Short transitions against the latest state: an unrelated owner write while
  // a hook runs must not discard a known outcome.
  const update = (index: number | null, patch: Partial<PostCompleteHookState>): CursorsState =>
    mutateCursorsState(paths, (state) => {
      const rows = current(state, finalSha, hooks.length) ??
        hooks.map((hook): PostCompleteHookState => ({
          name: hook.name, status: "pending", exitCode: null, logPath: null, error: null, startedAt: null, finishedAt: null
        }));
      return {
        ...state,
        postComplete: { finalSha, hooks: rows.map((row, position) => position === index ? { ...row, ...patch } : row) },
        updatedAt: now()
      };
    }).state;
  const journal = (index: number, phase: "running" | "result", row: PostCompleteHookState): void => {
    appendJournal(paths, { type: "post-complete-hook", details: {
      eventId: eventId(finalSha, index, phase), finalSha, index, name: row.name, status: row.status,
      exitCode: row.exitCode, logPath: row.logPath, error: row.error
    } }, now());
  };
  const report = (index: number, row: PostCompleteHookState): void => {
    const where = row.logPath === null ? "" : `; log: ${row.logPath}`;
    log(row.status === "succeeded"
      ? `[OK] Issue ${start.issue}: post-completion hook ${row.name} (${index + 1}/${hooks.length}) succeeded${where}.`
      : `[WARN] Issue ${start.issue}: post-completion hook ${row.name} (${index + 1}/${hooks.length}) failed: ${row.error ?? "unknown error"}${where}. ` +
        "The issue stays complete and no agent is told.");
  };

  try {
    if (current(readCursorsState(paths), finalSha, hooks.length) === null) update(null, {});
    for (const [index, hook] of hooks.entries()) {
      const latest = readCursorsState(paths);
      if (!eligible(start, latest) || latest.publication.finalSha !== finalSha) break;
      const row = current(latest, finalSha, hooks.length)?.[index];
      if (row === undefined || row.status === "succeeded" || row.status === "failed") continue;

      if (row.status === "running") {
        // The lock is ours, so the coordinator that claimed this row is gone.
        const recorded = readJournal(paths).find((event) =>
          event.type === "post-complete-hook" && event.details.eventId === eventId(finalSha, index, "result"));
        const resolved: PostCompleteHookState = recorded !== undefined
          ? { ...row, status: recorded.details.status === "succeeded" ? "succeeded" : "failed",
            exitCode: typeof recorded.details.exitCode === "number" ? recorded.details.exitCode : null,
            error: typeof recorded.details.error === "string" ? recorded.details.error : null, finishedAt: recorded.at }
          : { ...row, status: "failed", exitCode: null, finishedAt: now(),
            error: "interrupted: the coordinator stopped before recording this hook's outcome, so it was not run again; " +
              "inspect its log and reconcile any external effects before running it manually" };
        if (recorded === undefined) journal(index, "result", resolved);
        update(index, resolved);
        report(index, resolved);
        continue;
      }

      const startedAt = now();
      let logPath: string | null = null;
      let fd: number | null = null;
      try {
        const directory = containedPath(paths.issueRoot, "post-complete");
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        logPath = containedPath(directory, `${index + 1}.log`);
        assertNoSymlink(paths.coordRoot, logPath);
        fd = openSync(logPath, "w", 0o600);
        writeSync(fd, `# post-completion hook ${hook.name} (${index + 1}/${hooks.length})\n# argv: ${JSON.stringify(hook.argv)}\n` +
          `# cwd: ${start.productRoot ?? paths.issueRoot}\n# started: ${startedAt}\n\n`);
      } catch (error) {
        if (fd !== null) closeSync(fd);
        const failed: PostCompleteHookState = { ...row, status: "failed", exitCode: null, logPath: null, startedAt, finishedAt: now(),
          error: `log setup failed: ${error instanceof Error ? error.message : String(error)}` };
        journal(index, "result", failed);
        update(index, failed);
        report(index, failed);
        continue;
      }

      const claimed: PostCompleteHookState = { ...row, status: "running", logPath, startedAt };
      update(index, claimed);
      journal(index, "running", claimed);
      log(`[WAIT] Issue ${start.issue}: running post-completion hook ${hook.name} (${index + 1}/${hooks.length})...`);
      const timeoutMs = hook.timeoutMs ?? POST_COMPLETE_DEFAULT_TIMEOUT_MS;
      let result: ProcessResult | null = null;
      let launchError: string | null = null;
      try {
        result = await input.runner(hook.argv, start.productRoot ?? paths.issueRoot,
          { timeoutMs, env: postCompleteEnvironment(paths, start, latest, input.env), logFd: fd });
      } catch (error) {
        launchError = error instanceof Error ? error.message : String(error);
      }
      const finished: PostCompleteHookState = { ...claimed, ...outcome(result, launchError, timeoutMs), finishedAt: now() };
      try {
        writeSync(fd, `\n# finished: ${finished.finishedAt} — ${finished.status}${finished.error === null ? "" : ` (${finished.error})`}\n`);
      } catch { /* The outcome is durable in the journal and cursors either way. */ }
      closeSync(fd);
      // Journal first: a crash before the cursor write is reconciled from it.
      journal(index, "result", finished);
      update(index, finished);
      report(index, finished);
    }
  } finally {
    releaseLock(lockPath, token);
  }
  return readCursorsState(paths);
};
