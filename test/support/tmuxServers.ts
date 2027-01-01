import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { runTmux, type TmuxRunner } from "../../src/tmux.js";
import { closeServers, identify, namespace, type Name, type RecordFile } from "./reclaimTmuxServers.js";

const active = new Set<() => Promise<void>>();
export async function stopTmuxServers() {
  await Promise.all([...active].map(stop => stop()));
}

async function bounded(task: Promise<unknown>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("tmux fixture cleanup timed out")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export function tmuxServers(owner = process.pid, base = "/tmp") {
  const dir = mkdtempSync(join(realpathSync(base), `coord-tmux-${namespace}-${owner}-`));
  const record: RecordFile = { token: randomUUID(), servers: {} };
  const save = () => {
    writeFileSync(join(dir, "record.tmp"), JSON.stringify(record));
    renameSync(join(dir, "record.tmp"), join(dir, "record.json"));
  };
  save();
  const path = (name: Name) => join(dir, name);
  const token = { COORD_TEST_TMUX_TOKEN: record.token };
  const env = (name: Name) => ({ ...token, TMUX: path(name) + ",1,0" });
  const observe = (name: Name) => {
    const identity = identify(path(name), record.token);
    if (identity) {
      record.servers[name] = identity;
      save();
    }
  };
  const abort = new AbortController();
  const pending = new Set<Promise<unknown>>();
  const callbacks: (() => unknown)[] = [];
  const errors: unknown[] = [];
  let closing: Promise<void> | undefined;
  const runner = (name: Name, environment = process.env): TmuxRunner => async (args, input, _, signal) => {
    if (closing) throw Error("tmux fixture closed");
    const task = runTmux(["-S", path(name), "-f", "/dev/null", ...args], input, { ...environment, ...token },
      signal ? AbortSignal.any([abort.signal, signal]) : abort.signal);
    pending.add(task);
    try {
      const result = await task;
      if (args.includes("new-session")) observe(name);
      return result;
    } finally { pending.delete(task); }
  };
  async function attempt(fn: () => unknown) {
    try { await bounded(Promise.resolve(fn()), 2000); }
    catch (error) { errors.push(error); }
  }
  function defer(fn: () => unknown) {
    if (closing) void attempt(fn);
    else callbacks.push(fn);
  }
  async function drain() {
    for (const fn of callbacks.reverse()) await attempt(fn);
    try { await bounded(Promise.allSettled(pending), 1000); }
    catch { abort.abort(); await Promise.allSettled(pending); }
    try { await closeServers(dir, record); }
    catch (error) { errors.push(error); }
    active.delete(stop);
  }
  const stop = () => closing ??= Promise.resolve().then(drain);
  active.add(stop);
  onTestFinished(async () => {
    await stop();
    if (errors.length) throw Error("tmux fixture cleanup failed: " + errors.map(String).join("\n"));
  }, 20_000);
  return { dir, path, env, runner, observe, defer, stop };
}
