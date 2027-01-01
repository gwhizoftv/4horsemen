import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { onTestFinished } from "vitest";
import { runTmux, type TmuxResult, type TmuxRunner } from "../../src/tmux.js";
import {
  closeServers,
  createFixtureDir,
  DEFAULT_SOCKETS,
  observeServer,
  TOKEN_ENV,
  type FixtureRecord,
  type ProcessIdentity
} from "./reclaimTmuxServers.js";

export type TmuxServersFixture = {
  readonly dir: string;
  readonly token: string;
  path(name: string): string;
  runner(name: string, env?: NodeJS.ProcessEnv): TmuxRunner;
  env(name: string, baseEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  observe(name: string): Promise<ProcessIdentity | null>;
  defer(fn: () => void | Promise<void>): void;
  stop(): Promise<void>;
};

const activeFixtures = new Set<TmuxServersFixture>();

const withTimeout = async (fn: () => void | Promise<void>, timeoutMs: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`deferred cleanup timed out after ${timeoutMs} ms`)), timeoutMs);
        timer.unref();
      })
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export const tmuxServers = (
  options: { base?: string; ownerPid?: number; sockets?: readonly string[] } = {}
): TmuxServersFixture => {
  const { dir, record } = createFixtureDir({
    base: options.base,
    ownerPid: options.ownerPid,
    sockets: options.sockets ?? DEFAULT_SOCKETS
  });
  const declared = new Set(record.sockets);
  const inMemoryObserved: Record<string, ProcessIdentity> = {};
  const deferred: Array<() => void | Promise<void>> = [];
  const inFlight = new Set<{ promise: Promise<unknown>; controller: AbortController }>();
  const cleanupErrors: Error[] = [];
  let closing = false;
  let cleanupPromise: Promise<void> | null = null;

  const assertDeclared = (name: string): string => {
    if (!declared.has(name)) {
      throw new Error(`Undeclared tmux socket "${name}" (allowed: ${record.sockets.join(", ")})`);
    }
    return join(dir, name);
  };

  const observe = async (name: string): Promise<ProcessIdentity | null> => {
    assertDeclared(name);
    const identity = await observeServer(dir, name, record.token, record);
    if (identity) inMemoryObserved[name] = identity;
    return identity;
  };

  const runDeferredCallback = async (fn: () => void | Promise<void>): Promise<void> => {
    try {
      await withTimeout(fn, 2000);
    } catch (error) {
      cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const runCleanup = async (): Promise<void> => {
    closing = true;
    try {
      while (deferred.length > 0) {
        const fn = deferred.pop()!;
        await runDeferredCallback(fn);
      }

      if (inFlight.size > 0) {
        const pending = [...inFlight];
        await Promise.race([
          Promise.allSettled(pending.map((entry) => entry.promise)),
          delay(1000)
        ]);
        for (const entry of pending) {
          if (inFlight.has(entry)) entry.controller.abort();
        }
        if (inFlight.size > 0) {
          await Promise.race([
            Promise.allSettled([...inFlight].map((entry) => entry.promise)),
            delay(500)
          ]);
        }
      }

      try {
        await closeServers(dir, { inMemoryObserved });
      } catch (error) {
        cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      activeFixtures.delete(fixture);
    }
  };

  const ensureCleanup = (): Promise<void> => {
    if (cleanupPromise === null) cleanupPromise = runCleanup();
    return cleanupPromise;
  };

  const fixture: TmuxServersFixture = {
    dir,
    token: record.token,
    path: assertDeclared,
    env: (name: string, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
      const socketPath = assertDeclared(name);
      return {
        ...baseEnv,
        [TOKEN_ENV]: record.token,
        TMUX: `${socketPath},1,0`
      };
    },
    observe,
    defer: (fn: () => void | Promise<void>): void => {
      if (closing) {
        void runDeferredCallback(fn);
      } else {
        deferred.push(fn);
      }
    },
    runner: (name: string, baseEnv?: NodeJS.ProcessEnv): TmuxRunner => {
      const socketPath = assertDeclared(name);
      return async (args, input, callEnv, signal): Promise<TmuxResult> => {
        if (closing) {
          throw new Error(`Tmux fixture at ${dir} is closing; refusing command ${args[0] ?? ""}`);
        }
        const mergedEnv: NodeJS.ProcessEnv = { ...(callEnv ?? baseEnv ?? process.env) };
        delete mergedEnv.TMUX;
        delete mergedEnv.TMUX_PANE;
        mergedEnv[TOKEN_ENV] = record.token;

        const controller = new AbortController();
        const onAbort = (): void => controller.abort();
        if (signal) {
          if (signal.aborted) controller.abort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }

        const commandPromise = runTmux(["-S", socketPath, "-f", "/dev/null", ...args], input, mergedEnv, controller.signal);
        const entry = { promise: commandPromise, controller };
        inFlight.add(entry);
        try {
          const result = await commandPromise;
          if (!closing && (args.includes("new-session") || (!inMemoryObserved[name] && existsSync(socketPath)))) {
            try {
              await observe(name);
            } catch {
              // Server may have exited immediately; teardown verifies state independently.
            }
          }
          return result;
        } finally {
          inFlight.delete(entry);
          signal?.removeEventListener("abort", onAbort);
        }
      };
    },
    stop: async (): Promise<void> => {
      await ensureCleanup();
    }
  };

  activeFixtures.add(fixture);
  onTestFinished(async () => {
    await ensureCleanup();
    if (cleanupErrors.length > 0) {
      throw cleanupErrors.length === 1
        ? cleanupErrors[0]!
        : new AggregateError(cleanupErrors, cleanupErrors.map((e) => e.message).join("\n"));
    }
  }, 20_000);

  return fixture;
};

export const stopTmuxServers = async (): Promise<void> => {
  const active = [...activeFixtures];
  await Promise.all(active.map((fixture) => fixture.stop()));
};

export type { FixtureRecord, ProcessIdentity };
