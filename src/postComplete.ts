import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { assertNoSymlink, containedPath, type IssueRuntimePaths } from "./paths.js";
import type { ProcessResult, ProcessRunner } from "./runLoop.js";
import {
  appendJournal,
  cursorsStateSchema,
  mutateCursorsState,
  POST_COMPLETE_DEFAULT_TIMEOUT_MS,
  readConfig,
  readCursorsState,
  readJournal,
  type CursorsState,
  type PostCompleteCommand,
  type PostCompleteHookState,
  type StartState
} from "./state.js";
import { releaseLock, tryAcquireLock } from "./verificationReceipts.js";

export type PostCompleteInput = {
  paths: IssueRuntimePaths;
  start: StartState;
  cursors: CursorsState;
  processRunner: ProcessRunner;
  now: () => string;
  sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  log: (message: string) => void;
  signal?: AbortSignal;
};

const safeLogSlug = (name: string): string =>
  name.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "hook";

const processGroupAlive = (pid: number): boolean => {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

const readFallbackConfig = (configPath: string): { project?: string; productRoot?: string } => {
  if (!existsSync(configPath)) return {};
  try {
    const config = readConfig(configPath);
    return {
      project: config.project,
      ...(config.coordination?.productRoot === undefined ? {} : { productRoot: config.coordination.productRoot })
    };
  } catch {
    return {};
  }
};

const resolveFinalSha = (cursors: CursorsState): string | null => {
  if (cursors.publication.finalSha !== null) return cursors.publication.finalSha;
  const accepted = [...cursors.accepted]
    .reverse()
    .find((entry) => entry.stepId === "R7.finalize" && entry.productPin !== undefined);
  return accepted?.productPin ?? null;
};

export const buildPostCompleteEnv = (input: {
  paths: IssueRuntimePaths;
  start: StartState;
  cursors: CursorsState;
  finalSha: string;
  project: string;
  productRoot: string | null;
  baseEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv => ({
  ...(input.baseEnv ?? process.env),
  COORD_ISSUE: String(input.start.issue),
  COORD_PROJECT: input.project,
  COORD_RUNTIME_ROOT: input.paths.coordRoot,
  COORD_ISSUE_DIR: input.paths.issueRoot,
  COORD_PRODUCT_ROOT: input.productRoot ?? "",
  COORD_MIRROR_PATH: input.paths.mirror,
  COORD_FINAL_SHA: input.finalSha,
  COORD_CONSENSUS_SHA: input.cursors.derived.consensus?.consensusPin ?? "",
  COORD_PR_URL: input.cursors.publication.url ?? "",
  COORD_FINAL_BRANCH: input.cursors.publication.branch ?? "",
  COORD_OUTCOME: "completed"
});

const hasActionableWork = (hooks: readonly PostCompleteCommand[], cursors: CursorsState): boolean => {
  if (hooks.length === 0) return false;
  const rows = cursors.postComplete ?? [];
  if (rows.length < hooks.length) return true;
  return hooks.some((_, index) => {
    const row = rows.find((entry) => entry.index === index);
    return row === undefined || row.status === "pending" || row.status === "running";
  });
};

const cancellableSleep = async (
  sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>,
  milliseconds: number,
  signal?: AbortSignal
): Promise<void> => {
  if (signal?.aborted) return;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      sleep(milliseconds, signal),
      new Promise<void>((resolve) => {
        onAbort = resolve;
        if (signal?.aborted) resolve();
        else signal?.addEventListener("abort", onAbort, { once: true });
      })
    ]);
  } finally {
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
  }
};

const replaceHookRow = (
  rows: readonly PostCompleteHookState[],
  index: number,
  replacement: PostCompleteHookState
): PostCompleteHookState[] => rows.map((entry) => (entry.index === index ? replacement : entry));

const computeDurationMs = (startedAt: string | null, completedAt: string): number | null => {
  if (startedAt === null) return null;
  const duration = Date.parse(completedAt) - Date.parse(startedAt);
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
};

const reconcileRunningRow = (
  paths: IssueRuntimePaths,
  finalSha: string,
  row: PostCompleteHookState,
  now: () => string,
  log: (message: string) => void
): { state: CursorsState; halt: boolean } => {
  const terminal = readJournal(paths)
    .filter(
      (event) =>
        event.type === "post-complete-hook" &&
        event.details.finalSha === finalSha &&
        event.details.index === row.index &&
        event.details.attempt === row.attempts &&
        (event.details.status === "succeeded" || event.details.status === "failed")
    )
    .at(-1);

  if (terminal !== undefined) {
    const status = terminal.details.status === "succeeded" ? "succeeded" : "failed";
    const exitCode = typeof terminal.details.exitCode === "number" ? terminal.details.exitCode : null;
    const logPath = typeof terminal.details.logPath === "string" ? terminal.details.logPath : row.logPath;
    const error = typeof terminal.details.error === "string" ? terminal.details.error : null;
    const updated = mutateCursorsState(paths, (latest) => {
      const existing = latest.postComplete?.find((entry) => entry.index === row.index);
      if (existing === undefined || existing.status !== "running" || existing.attempts !== row.attempts) {
        return latest;
      }
      return cursorsStateSchema.parse({
        ...latest,
        postComplete: replaceHookRow(latest.postComplete ?? [], row.index, {
          ...existing,
          status,
          exitCode,
          logPath,
          error,
          completedAt: terminal.at,
          pid: null
        }),
        updatedAt: terminal.at
      });
    });
    log(
      status === "succeeded"
        ? `[OK] Post-complete hook '${row.name}' recovered as succeeded from journal${logPath ? ` (log: ${logPath})` : ""}.`
        : `[WARN] Post-complete hook '${row.name}' recovered as failed from journal (${error ?? "failed"}${logPath ? `; log: ${logPath}` : ""}). Publication and completion are unchanged.`
    );
    return { state: updated.state, halt: false };
  }

  if (row.pid != null && processGroupAlive(row.pid)) {
    log(
      `[WARN] Post-complete hook '${row.name}' (pid ${row.pid}) may still be running after an earlier coordinator exit; refusing to start remaining hooks while its process group is alive${row.logPath ? ` (log: ${row.logPath})` : ""}.`
    );
    return { state: readCursorsState(paths), halt: true };
  }

  const completedAt = now();
  const error = "interrupted before completion (coordinator exited while running; inspect log before re-running)";
  const updated = mutateCursorsState(paths, (latest) => {
    const existing = latest.postComplete?.find((entry) => entry.index === row.index);
    if (existing === undefined || existing.status !== "running" || existing.attempts !== row.attempts) {
      return latest;
    }
    appendJournal(
      paths,
      {
        type: "post-complete-hook",
        details: {
          eventId: `post-complete:${finalSha}:${row.index}:${row.attempts}:failed`,
          finalSha,
          index: row.index,
          name: row.name,
          argv: [...row.argv],
          attempt: row.attempts,
          status: "failed",
          exitCode: null,
          durationMs: computeDurationMs(existing.startedAt, completedAt),
          logPath: existing.logPath,
          error
        }
      },
      completedAt
    );
    return cursorsStateSchema.parse({
      ...latest,
      postComplete: replaceHookRow(latest.postComplete ?? [], row.index, {
        ...existing,
        status: "failed",
        exitCode: null,
        error,
        completedAt,
        pid: null
      }),
      updatedAt: completedAt
    });
  });
  log(
    `[WARN] Post-complete hook '${row.name}' was interrupted before completion (unknown exit; not re-running automatically${row.logPath ? `; log: ${row.logPath}` : ""}). Publication and completion are unchanged.`
  );
  return { state: updated.state, halt: false };
};

/**
 * Execute owner-configured postComplete hooks strictly after finalization and
 * publication are complete. Failures are isolated to hook records, journal
 * entries, private logs, and owner output — never mutating publication,
 * completion, ballots, or agent cursors.
 */
export const runPostCompleteHooks = async (input: PostCompleteInput): Promise<CursorsState> => {
  const { paths, start, processRunner, now, sleep, log, signal } = input;
  const hooks = start.postComplete ?? [];
  if (hooks.length === 0) return input.cursors;
  if (!input.cursors.completed || input.cursors.abandoned) return input.cursors;
  if (input.cursors.publication.status !== "completed" && input.cursors.publication.status !== "not-required") {
    return input.cursors;
  }

  const finalSha = resolveFinalSha(input.cursors);
  if (finalSha === null) {
    log(`[WARN] Post-complete hooks skipped for issue ${start.issue}: final commit SHA is missing.`);
    return input.cursors;
  }

  if (!hasActionableWork(hooks, input.cursors)) return input.cursors;

  const lockPath = containedPath(paths.issueRoot, "post-complete.lock");
  let token: string | null = null;
  let announcedWait = false;
  while (token === null) {
    if (signal?.aborted) return readCursorsState(paths);
    token = tryAcquireLock(paths.coordRoot, lockPath);
    if (token !== null) break;
    const latest = readCursorsState(paths);
    if (!hasActionableWork(hooks, latest)) return latest;
    if (!announcedWait) {
      log(`[WAIT] Another coordinator is running post-complete hooks for issue ${start.issue}; waiting for it to finish...`);
      announcedWait = true;
    }
    await cancellableSleep(sleep, Math.min(start.pollIntervalMs, 250), signal);
  }

  try {
    let current = readCursorsState(paths);
    if (!current.completed || current.abandoned) return current;
    if (current.publication.status !== "completed" && current.publication.status !== "not-required") {
      return current;
    }

    // Initialize missing rows as pending so all declared hooks are visible durably.
    const missingInit = hooks.some((_, index) => !current.postComplete?.some((entry) => entry.index === index));
    if (missingInit) {
      current = mutateCursorsState(paths, (latest) => {
        if (!latest.completed || latest.abandoned) return latest;
        const existing = new Map((latest.postComplete ?? []).map((entry) => [entry.index, entry]));
        const rows: PostCompleteHookState[] = hooks.map((hook, index) =>
          existing.get(index) ?? {
            index,
            name: hook.name,
            argv: [...hook.argv],
            ...(hook.timeoutMs === undefined ? {} : { timeoutMs: hook.timeoutMs }),
            status: "pending",
            attempts: 0,
            exitCode: null,
            logPath: null,
            error: null,
            startedAt: null,
            completedAt: null,
            pid: null
          }
        );
        return cursorsStateSchema.parse({ ...latest, postComplete: rows, updatedAt: now() });
      }).state;
    }

    // Reconcile any running rows left behind by an earlier dead lock owner.
    for (const row of current.postComplete ?? []) {
      if (row.status !== "running") continue;
      const reconciled = reconcileRunningRow(paths, finalSha, row, now, log);
      current = reconciled.state;
      if (reconciled.halt) return current;
    }

    const fallback = start.project === undefined || start.productRoot === undefined
      ? readFallbackConfig(start.configPath)
      : {};
    const project = start.project ?? fallback.project ?? "";
    const productRoot = start.productRoot ?? fallback.productRoot ?? null;
    const env = buildPostCompleteEnv({ paths, start, cursors: current, finalSha, project, productRoot });
    const cwd =
      productRoot !== null && existsSync(productRoot)
        ? productRoot
        : existsSync(dirname(start.configPath))
          ? dirname(start.configPath)
          : paths.issueRoot;

    for (const [index, hook] of hooks.entries()) {
      if (signal?.aborted) break;
      const row = current.postComplete?.find((entry) => entry.index === index);
      if (row === undefined || row.status !== "pending") continue;

      const attempt = row.attempts + 1;
      const timeoutMs = hook.timeoutMs ?? POST_COMPLETE_DEFAULT_TIMEOUT_MS;
      const startedAt = now();

      let logPath: string;
      let logFd: number;
      try {
        const logsDir = containedPath(paths.issueRoot, "post-complete-logs");
        mkdirSync(logsDir, { recursive: true, mode: 0o700 });
        assertNoSymlink(paths.issueRoot, logsDir);
        const filename = `${String(index + 1).padStart(2, "0")}-${safeLogSlug(hook.name)}-attempt-${attempt}-${randomUUID().slice(0, 8)}.log`;
        logPath = containedPath(logsDir, filename);
        assertNoSymlink(paths.issueRoot, logPath);
        logFd = openSync(logPath, "wx", 0o600);
        writeFileSync(logFd, `$ ${hook.argv.join(" ")}\n`, "utf8");
      } catch (setupError) {
        const message = setupError instanceof Error ? setupError.message : String(setupError);
        const completedAt = now();
        current = mutateCursorsState(paths, (latest) => {
          const target = latest.postComplete?.find((entry) => entry.index === index);
          if (target === undefined || target.status !== "pending") return latest;
          appendJournal(
            paths,
            {
              type: "post-complete-hook",
              details: {
                eventId: `post-complete:${finalSha}:${index}:${attempt}:failed`,
                finalSha,
                index,
                name: hook.name,
                argv: [...hook.argv],
                attempt,
                status: "failed",
                exitCode: null,
                durationMs: 0,
                logPath: null,
                error: `log setup failed: ${message}`
              }
            },
            completedAt
          );
          return cursorsStateSchema.parse({
            ...latest,
            postComplete: replaceHookRow(latest.postComplete ?? [], index, {
              ...target,
              status: "failed",
              attempts: attempt,
              exitCode: null,
              logPath: null,
              error: `log setup failed: ${message}`,
              startedAt,
              completedAt,
              pid: null
            }),
            updatedAt: completedAt
          });
        }).state;
        log(`[WARN] Post-complete hook '${hook.name}' failed: log setup failed: ${message}. Publication and completion are unchanged.`);
        continue;
      }

      let claimed = false;
      current = mutateCursorsState(paths, (latest) => {
        const target = latest.postComplete?.find((entry) => entry.index === index);
        if (!latest.completed || latest.abandoned || target === undefined || target.status !== "pending") {
          return latest;
        }
        claimed = true;
        appendJournal(
          paths,
          {
            type: "post-complete-hook",
            details: {
              eventId: `post-complete:${finalSha}:${index}:${attempt}:running`,
              finalSha,
              index,
              name: hook.name,
              argv: [...hook.argv],
              attempt,
              timeoutMs,
              status: "running",
              logPath
            }
          },
          startedAt
        );
        return cursorsStateSchema.parse({
          ...latest,
          postComplete: replaceHookRow(latest.postComplete ?? [], index, {
            ...target,
            status: "running",
            attempts: attempt,
            exitCode: null,
            logPath,
            error: null,
            startedAt,
            completedAt: null,
            pid: null
          }),
          updatedAt: startedAt
        });
      }).state;

      if (!claimed) {
        try {
          closeSync(logFd);
        } catch {
          // Best-effort cleanup if claim was skipped.
        }
        continue;
      }

      log(`[WAIT] Running post-complete hook '${hook.name}'...`);

      let result: ProcessResult | null = null;
      let spawnError: string | null = null;
      try {
        result = await processRunner(hook.argv, cwd, {
          env,
          timeoutMs,
          outputFd: logFd,
          onSpawn: (pid) => {
            mutateCursorsState(paths, (latest) => {
              const target = latest.postComplete?.find((entry) => entry.index === index);
              if (target === undefined || target.status !== "running" || target.attempts !== attempt) {
                return latest;
              }
              return cursorsStateSchema.parse({
                ...latest,
                postComplete: replaceHookRow(latest.postComplete ?? [], index, { ...target, pid }),
                updatedAt: now()
              });
            });
          }
        });
      } catch (error) {
        spawnError = error instanceof Error ? error.message : String(error);
      } finally {
        try {
          if (result !== null) {
            if (result.stdout !== "") writeFileSync(logFd, result.stdout, "utf8");
            if (result.stderr !== "") writeFileSync(logFd, result.stderr, "utf8");
            writeFileSync(logFd, `\nexit ${result.exitCode}\n`, "utf8");
          } else if (spawnError !== null) {
            writeFileSync(logFd, `--- error ---\n${spawnError}\n`, "utf8");
          }
          fsyncSync(logFd);
        } catch {
          // Never allow log finalization errors to throw out of hook execution.
        } finally {
          try {
            closeSync(logFd);
          } catch {
            // Descriptor already closed.
          }
        }
      }

      const completedAt = now();
      const succeeded = spawnError === null && result !== null && result.exitCode === 0;
      const exitCode = spawnError !== null ? null : (result?.exitCode ?? 1);
      const error = succeeded
        ? null
        : spawnError !== null
          ? spawnError
          : result !== null && result.exitCode === 124 && result.stderr.startsWith(`Timed out after ${timeoutMs} ms.`)
            ? `timed out after ${timeoutMs} ms`
            : `exited with code ${exitCode}`;
      const status = succeeded ? "succeeded" : "failed";
      const durationMs = computeDurationMs(startedAt, completedAt);

      current = mutateCursorsState(paths, (latest) => {
        const target = latest.postComplete?.find((entry) => entry.index === index);
        if (
          target === undefined ||
          target.status !== "running" ||
          target.attempts !== attempt ||
          target.logPath !== logPath
        ) {
          return latest;
        }
        appendJournal(
          paths,
          {
            type: "post-complete-hook",
            details: {
              eventId: `post-complete:${finalSha}:${index}:${attempt}:${status}`,
              finalSha,
              index,
              name: hook.name,
              argv: [...hook.argv],
              attempt,
              status,
              exitCode,
              durationMs,
              logPath,
              error
            }
          },
          completedAt
        );
        return cursorsStateSchema.parse({
          ...latest,
          postComplete: replaceHookRow(latest.postComplete ?? [], index, {
            ...target,
            status,
            exitCode,
            logPath,
            error,
            completedAt,
            pid: null
          }),
          updatedAt: completedAt
        });
      }).state;

      if (succeeded) {
        log(`[OK] Post-complete hook '${hook.name}' succeeded (exit 0, log: ${logPath}).`);
      } else {
        log(
          `[WARN] Post-complete hook '${hook.name}' failed (${error}; log: ${logPath}). Publication and completion are unchanged.`
        );
      }
    }

    return current;
  } finally {
    releaseLock(lockPath, token);
  }
};
