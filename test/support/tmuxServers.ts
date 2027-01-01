import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { onTestFinished } from "vitest";
import { runTmux, type TmuxRunner } from "../../src/tmux.js";
import { closeServers, createDirectory, observeServer, TOKEN, type ServerName } from "./reclaimTmuxServers.js";

/** Covers every step limit in cleanup. Use it for the hooks that wait for cleanup. */
export const CLEANUP_TIMEOUT = 20_000;

const active = new Set<() => Promise<void>>();
/** Call first in a file's afterEach, so no server is still using the directories it removes. */
export const stopTmuxServers = async (): Promise<void> => { await Promise.all([...active].map((stop) => stop())); };

const settles = async (work: Promise<unknown>, ms: number): Promise<boolean> => {
  const timer = new AbortController();
  try {
    return await Promise.race([work.then(() => true), wait(ms, false, { signal: timer.signal })]);
  } finally { timer.abort(); }
};

/**
 * Private tmux servers for the current test. Cleanup is registered before any
 * server can start, so it also runs after a failed setup, a skip or a timeout.
 */
export const tmuxServers = (owner = process.pid, base = "/tmp") => {
  const { dir, record } = createDirectory(owner, base);
  const errors: string[] = [];
  const deferred: Array<() => unknown> = [];
  const pending = new Set<Promise<unknown>>();
  const abort = new AbortController();
  let closing: Promise<void> | undefined;
  let closed = false;
  const runDeferred = async (callback: () => unknown): Promise<void> => {
    try {
      if (!await settles(Promise.resolve(callback()), 2000)) errors.push("A cleanup callback did not finish");
    } catch (error) { errors.push(String(error)); }
  };
  /** Newest first, including any added while this runs. */
  const drain = async (): Promise<void> => {
    while (deferred.length > 0) await runDeferred(deferred.pop()!);
  };
  const cleanUp = async (): Promise<void> => {
    await drain();
    if (!await settles(Promise.allSettled(pending), 1000)) {
      abort.abort();
      await settles(Promise.allSettled(pending), 1000);
    }
    await drain();
    try { errors.push(...await closeServers(dir, record)); }
    catch (error) { errors.push(String(error)); }
    while (deferred.length > 0) await drain();
    closed = true;
    active.delete(stop);
    if (errors.length > 0) throw new Error(`tmux fixture cleanup failed:\n${errors.join("\n")}`);
  };
  const close = (): Promise<void> => closing ??= cleanUp();
  /** Does not throw: the onTestFinished hook reports the failure beside the test's own error. */
  const stop = (): Promise<void> => close().catch(() => undefined);
  active.add(stop);
  onTestFinished(close, CLEANUP_TIMEOUT);

  const path = (name: ServerName): string => join(dir, name);
  const runner = (name: ServerName, env: NodeJS.ProcessEnv = process.env): TmuxRunner => (args, input, _env, signal) => {
    if (closing !== undefined) return Promise.reject(new Error("This test's tmux servers are already stopped"));
    const work = (async () => {
      const result = await runTmux(["-S", path(name), "-f", "/dev/null", ...args], input, { ...env, TMUX: undefined, TMUX_PANE: undefined, [TOKEN]: record.token },
        signal === undefined ? abort.signal : AbortSignal.any([signal, abort.signal]));
      if (args.includes("new-session")) await observeServer(dir, record, name);
      return result;
    })();
    pending.add(work);
    void work.catch(() => undefined).finally(() => pending.delete(work));
    return work;
  };
  return {
    dir, record, path, runner, stop,
    /** Points a CLI child's tmux commands at this server. */
    env: (name: ServerName): NodeJS.ProcessEnv => ({ TMUX: `${path(name)},1,0`, [TOKEN]: record.token }),
    observe: async (name: ServerName): Promise<number> => {
      const pid = await observeServer(dir, record, name);
      if (pid === undefined) throw new Error(`No tmux server of this test at ${path(name)}`);
      return pid;
    },
    /** Run before tmux stops, newest first. Cleanup also waits for one added while it runs; after that it runs at once. */
    defer: (callback: () => unknown): void => {
      if (!closed) deferred.push(callback);
      else void runDeferred(callback);
    }
  };
};
