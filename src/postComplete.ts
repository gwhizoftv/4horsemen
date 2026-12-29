import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { postCompleteCwd } from "./setupWorkspace.js";
import { assertNoSymlink, containedPath, type IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import {
  appendJournal, mutateCursorsState, postCompleteRecordSchema, readCursorsState, readJournal,
  StateConflictError, type CursorsState, type PostCompleteRecord, type StartState
} from "./state.js";
import { releaseLock, tryAcquireLock } from "./verificationReceipts.js";

const terminal = (row: PostCompleteRecord): boolean => row.status === "succeeded" || row.status === "failed";
// A crash can precede creation of the first pending row.
export function outstandingHooks(start: StartState, state: CursorsState) {
  return (state.postComplete?.length ?? 0) < (start.postComplete?.length ?? 0) ||
    !!state.postComplete?.some(row => !terminal(row));
}
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

type Effects = {
  runner: ProcessRunner;
  log: (message: string) => void;
  now: () => string;
  sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  wait: boolean;
  consensusSha: string;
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

// PIDs can be reused while the coordinator is offline. Only signal a group if
// its original leader still has the same host, process group and birth time.
function processIdentity(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "pgid=", "-o", "lstart="], {
    encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC" }, timeout: 1000
  });
  const fields = result.stdout?.trim().split(/\s+/);
  if (result.status !== 0 || !fields || fields.length < 2 || fields[0] !== String(pid)) return undefined;
  return [hostname(), ...fields].join(" ");
}

async function recoverAttempt(
  paths: IssueRuntimePaths, row: PostCompleteRecord, position: number, eventKey: string,
  pollMs: number, timeoutMs: number, effects: Effects
): Promise<PostCompleteRecord> {
  const history = readJournal(paths).filter(event => event.type === "post-complete-hook");
  const recorded = history.find(event =>
    event.details.eventId === `${eventKey}:succeeded` || event.details.eventId === `${eventKey}:failed`);
  if (recorded) return postCompleteRecordSchema.parse(recorded.details.record);

  const unknownExit = { ...row, status: "failed" as const, error: "Coordinator interrupted; exit code unknown." };
  const pid = row.pid;
  if (pid !== null && !groupAlive(pid)) return unknownExit;
  if (pid !== null) {
    effects.log(`[WAIT] Interrupted hook '${row.name}' still has a live process group ${pid}. Log: ${row.logPath}`);
    if (!effects.wait) return row;
    const claimed = history.find(event => event.details.eventId === `${eventKey}:running`);
    const deadline = row.deadlineAt ? Date.parse(row.deadlineAt) : Date.parse(claimed?.at ?? effects.now()) + timeoutMs;
    while (groupAlive(pid)) {
      if (effects.signal?.aborted) return row;
      const remaining = deadline - Date.parse(effects.now());
      if (remaining <= 0) break;
      await effects.sleep(Math.min(pollMs, remaining), effects.signal);
    }
    if (!groupAlive(pid)) return unknownExit;
    if (row.processIdentity && processIdentity(pid) === row.processIdentity) {
      try {
        process.kill(-pid, "SIGKILL");
        // Do not release cleanup until the OS has retired the entire group.
        for (let tries = 0; tries < 20 && groupAlive(pid); tries++) {
          if (effects.signal?.aborted) return row;
          await effects.sleep(50, effects.signal);
        }
        if (!groupAlive(pid)) return { ...row, status: "failed", exitCode: 124, error: `Timed out after ${timeoutMs} ms.` };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return unknownExit;
        effects.log(`[WARN] Could not stop interrupted hook '${row.name}': ${message(error)}`);
      }
      effects.log(`[WARN] Hook '${row.name}' timed out with process group ${pid} still present. Check the group and resume after it stops.`);
      return row;
    }
  }

  // A pre-registration crash, legacy record or vanished leader leaves no
  // reliable identity to signal. Keep teardown behind the owner's decision.
  const confirmed = containedPath(paths.issueRoot, `post-complete-${position}.stopped`);
  assertNoSymlink(paths.coordRoot, confirmed);
  if (existsSync(confirmed)) return unknownExit;
  const reason = pid === null ? "its PID was not saved" : `its deadline passed and process group ${pid} could not be verified as stopped`;
  effects.log(`[WARN] Interrupted hook '${row.name}': ${reason}. Confirm the command has stopped, create ${confirmed}, and run coord again. Log: ${row.logPath}`);
  return row;
}

export async function runPostComplete(
  paths: IssueRuntimePaths, start: StartState, state: CursorsState, effects: Effects
): Promise<CursorsState> {
  const hooks = start.postComplete;
  const finalSha = completedPin(start, state);
  if (!hooks?.length || !finalSha || (state.postComplete?.length === hooks.length && state.postComplete.every(terminal))) return state;
  const publication = state.publication;

  const lock = containedPath(paths.issueRoot, "post-complete.lock");
  assertNoSymlink(paths.coordRoot, lock);
  let token: string | null = null;
  while (!effects.signal?.aborted && !(token = tryAcquireLock(paths.coordRoot, lock))) {
    const latest = readCursorsState(paths);
    if (!effects.wait || (latest.postComplete?.length === hooks.length && latest.postComplete.every(terminal))) return latest;
    await effects.sleep(start.pollIntervalMs, effects.signal);
  }
  if (!token) return readCursorsState(paths);

  const logs = containedPath(paths.issueRoot, "post-complete");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COORD_ISSUE: String(start.issue), COORD_PROJECT: start.project ?? "",
    COORD_RUNTIME_ROOT: paths.coordRoot, COORD_ISSUE_DIR: paths.issueRoot, COORD_MIRROR_PATH: paths.mirror,
    COORD_PRODUCT_ROOT: start.productRoot ?? "", COORD_FINAL_SHA: finalSha,
    COORD_CONSENSUS_SHA: effects.consensusSha, COORD_PR_URL: publication.url ?? "",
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
    if ((state.postComplete?.length ?? 0) < hooks.length) {
      state = mutateCursorsState(paths, current => {
        const history = readJournal(paths).reverse();
        const rows = hooks.map((hook, index): PostCompleteRecord => {
          const existing = current.postComplete?.[index];
          if (existing) return existing;
          const prior = history.find(event => event.type === "post-complete-hook" &&
            ["succeeded", "failed", "running", "pending"].some(status => event.details.eventId === `${key(index)}:${status}`));
          if (prior) return postCompleteRecordSchema.parse(prior.details.record);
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
      const timeoutMs = hook.timeoutMs ?? 600_000;
      if (row.status === "running") {
        row = await recoverAttempt(paths, row, index + 1, key(index), start.pollIntervalMs, timeoutMs, effects);
        if (row.status === "running") break;
      } else {
        const logPath = containedPath(logs, `${index + 1}-${randomUUID()}.log`);
        row = { ...row, status: "running", logPath, deadlineAt: new Date(Date.parse(effects.now()) + timeoutMs).toISOString() };
        save(index, "pending", row);
        let fd: number | undefined;
        try {
          assertNoSymlink(paths.coordRoot, logPath);
          mkdirSync(logs, { recursive: true, mode: 0o700 });
          assertNoSymlink(paths.coordRoot, logPath);
          fd = openSync(logPath, "wx", 0o600);
          const cwd = postCompleteCwd(hook.argv[0]!, start.productRoot, start.configPath);
          if (!cwd) throw new Error(`Post-completion executable '${hook.argv[0]}' needs the frozen owner checkout.`);
          const result = await effects.runner(hook.argv, cwd, {
            env, timeoutMs, outputFd: fd,
            onSpawn: pid => {
              row = { ...row, pid, processIdentity: processIdentity(pid) };
              save(index, "running", row);
            }
          });
          // Injected runners can return captured output. The native runner streams directly
          // to the descriptor and returns only its own diagnostics (e.g. timeout).
          const timeoutMessage = `Timed out after ${timeoutMs} ms.`;
          const failure = result.exitCode === 124 && result.stderr.startsWith(timeoutMessage)
            ? timeoutMessage : `Command exited with code ${result.exitCode}.`;
          row = { ...row, status: result.exitCode === 0 ? "succeeded" : "failed", exitCode: result.exitCode,
            error: result.exitCode === 0 ? null : failure };
          if (result.stdout || result.stderr) writeFileSync(fd, result.stdout + result.stderr);
        } catch (error) {
          const diagnostic = message(error);
          row = { ...row, logPath: fd === undefined ? null : logPath, status: "failed", exitCode: null, error: diagnostic };
          if (fd !== undefined) {
            try { writeFileSync(fd, `coord: ${diagnostic}\n`); }
            catch { /* The cursor and journal retain the diagnostic even when the log is unwritable. */ }
          }
        } finally {
          if (fd !== undefined) {
            try { closeSync(fd); }
            catch (error) { row = { ...row, status: "failed", exitCode: null, error: message(error) }; }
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
