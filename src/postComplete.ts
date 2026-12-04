import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { assertNoSymlink, containedPath, type IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import {
  appendJournal, mutateCursorsState, postCompleteRecordSchema, readCursorsState, readJournal,
  StateConflictError, type CursorsState, type PostCompleteRecord, type StartState
} from "./state.js";
import { releaseLock, tryAcquireLock } from "./verificationReceipts.js";

const terminal = (row: PostCompleteRecord): boolean => row.status === "succeeded" || row.status === "failed";
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

type Effects = {
  runner: ProcessRunner;
  log: (message: string) => void;
  now: () => string;
  sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
};

const groupAlive = (pid: number): boolean => {
  try { process.kill(process.platform === "win32" ? pid : -pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
};

function completedPin(start: StartState, state: CursorsState): string | null {
  if (!state.completed || state.abandoned) return null;
  if (state.publication.status === "completed") return state.publication.finalSha;
  if (state.publication.status === "not-required" && start.prPolicy === "owner-only") {
    return state.accepted.find(entry => entry.stepId === "R7.finalize")?.productPin ?? null;
  }
  return null;
}

async function recoverAttempt(
  paths: IssueRuntimePaths, row: PostCompleteRecord, position: number, eventKey: string, pollMs: number, effects: Effects
): Promise<PostCompleteRecord> {
  const recorded = readJournal(paths).find(event => event.type === "post-complete-hook" &&
    (event.details.eventId === `${eventKey}:succeeded` || event.details.eventId === `${eventKey}:failed`));
  if (recorded) return postCompleteRecordSchema.parse(recorded.details.record);

  // A detached group can survive the coordinator that owned the lock. In the short
  // interval between spawn and PID registration, only the owner can resolve that ambiguity.
  if (row.pid === null) {
    const confirmed = containedPath(paths.issueRoot, `post-complete-${position}.stopped`);
    assertNoSymlink(paths.coordRoot, confirmed);
    if (!existsSync(confirmed)) throw new Error(
      `Post-completion hook '${row.name}' was interrupted before its PID was saved. ` +
      `Confirm the command has stopped, create ${confirmed}, and run coord again. Log: ${row.logPath}`);
  } else if (groupAlive(row.pid)) {
    effects.log(`[WAIT] Interrupted hook '${row.name}' still has a live process group ${row.pid}. Log: ${row.logPath}`);
    while (!effects.signal?.aborted && groupAlive(row.pid)) await effects.sleep(pollMs, effects.signal);
    if (effects.signal?.aborted) return row;
  }
  return { ...row, status: "failed", error: "Coordinator interrupted; exit code unknown." };
}

export async function runPostComplete(
  paths: IssueRuntimePaths, start: StartState, state: CursorsState, effects: Effects
): Promise<CursorsState> {
  const hooks = start.postComplete;
  const finalSha = completedPin(start, state);
  if (!hooks?.length || !finalSha || state.postComplete?.every(terminal)) return state;
  const publication = state.publication;

  const lock = containedPath(paths.issueRoot, "post-complete.lock");
  assertNoSymlink(paths.coordRoot, lock);
  let token: string | null = null;
  while (!effects.signal?.aborted && !(token = tryAcquireLock(paths.coordRoot, lock))) {
    await effects.sleep(start.pollIntervalMs, effects.signal);
  }
  if (!token) return readCursorsState(paths);

  const logs = containedPath(paths.issueRoot, "post-complete");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COORD_ISSUE: String(start.issue), COORD_PROJECT: start.project ?? "",
    COORD_RUNTIME_ROOT: paths.coordRoot, COORD_ISSUE_DIR: paths.issueRoot, COORD_MIRROR_PATH: paths.mirror,
    COORD_PRODUCT_ROOT: start.productRoot ?? "", COORD_FINAL_SHA: finalSha,
    COORD_CONSENSUS_SHA: state.derived.consensus?.consensusPin ?? "", COORD_PR_URL: publication.url ?? "",
    COORD_FINAL_BRANCH: publication.branch ?? "", COORD_OUTCOME: "completed"
  };
  const key = (index: number) => `post-complete:${start.issueSessionId}:${finalSha}:${index}`;
  const journal = (index: number, row: PostCompleteRecord) => appendJournal(paths, {
    type: "post-complete-hook", details: {
      eventId: `${key(index)}:${row.status}`, finalSha, index, record: row
    }
  }, effects.now());
  // Merge against the latest cursor. A pause or another owner update during the command
  // must not discard an observed exit code. The journal is durable before cursor replacement.
  const save = (index: number, prior: PostCompleteRecord["status"], row: PostCompleteRecord) =>
    mutateCursorsState(paths, current => {
      const rows = [...(current.postComplete ?? [])];
      if (completedPin(start, current) !== finalSha || rows[index]?.name !== row.name || rows[index]?.status !== prior) {
        throw new StateConflictError("Post-completion hook claim changed.");
      }
      if (row.status !== prior) journal(index, row);
      rows[index] = row;
      return { ...current, postComplete: rows };
    }).state;

  try {
    state = readCursorsState(paths);
    if (completedPin(start, state) !== finalSha) return state;
    if (!state.postComplete) {
      state = mutateCursorsState(paths, current => {
        if (current.postComplete) return current;
        const rows = hooks.map((hook, index): PostCompleteRecord => {
          const row = { name: hook.name, status: "pending" as const, exitCode: null, error: null, logPath: null, pid: null };
          journal(index, row);
          return row;
        });
        return { ...current, postComplete: rows };
      }).state;
    }

    for (const [index, hook] of hooks.entries()) {
      if (effects.signal?.aborted) break;
      let row = state.postComplete![index]!;
      if (terminal(row)) continue;
      const logPath = containedPath(logs, `${index + 1}.log`);
      if (row.status === "running") {
        row = await recoverAttempt(paths, row, index + 1, key(index), start.pollIntervalMs, effects);
        if (row.status === "running") break;
      } else {
        row = { ...row, status: "running", logPath };
        save(index, "pending", row);
        let fd: number | undefined;
        try {
          assertNoSymlink(paths.coordRoot, logPath);
          mkdirSync(logs, { recursive: true, mode: 0o700 });
          fd = openSync(logPath, "wx", 0o600);
          const result = await effects.runner(hook.argv, start.productRoot ?? dirname(start.configPath), {
            env, timeoutMs: hook.timeoutMs ?? 600_000, outputFd: fd,
            onSpawn: pid => {
              row = { ...row, pid };
              save(index, "running", row);
            }
          });
          // Injected runners can return captured output. The native runner streams directly
          // to the descriptor and returns only its own diagnostics (e.g. timeout).
          row = { ...row, status: result.exitCode === 0 ? "succeeded" : "failed", exitCode: result.exitCode,
            error: result.exitCode === 0 ? null : `Command exited with code ${result.exitCode}.` };
          if (result.stdout || result.stderr) writeFileSync(fd, result.stdout + result.stderr);
        } catch (error) {
          const diagnostic = message(error);
          row = { ...row, logPath: fd === undefined ? null : logPath, status: "failed", error: diagnostic };
          if (fd !== undefined) {
            try { writeFileSync(fd, `coord: ${diagnostic}\n`); }
            catch { /* The cursor and journal retain the diagnostic even when the log is unwritable. */ }
          }
        } finally {
          if (fd !== undefined) {
            try { closeSync(fd); }
            catch (error) { row = { ...row, status: "failed", error: message(error) }; }
          }
        }
      }

      state = save(index, "running", row);
      effects.log(`[${row.status === "succeeded" ? "OK" : "WARN"}] Post-completion hook '${hook.name}' ${row.status}.` +
        (row.error ? ` ${row.error}` : "") + (row.logPath ? ` Log: ${row.logPath}` : ""));
    }
    return state;
  } finally {
    releaseLock(lock, token);
  }
}
