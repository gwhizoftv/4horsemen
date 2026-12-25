import { beforeEach } from "vitest";

/**
 * Vitest's worker acknowledges progress over an RPC with a fixed 60 s timeout.
 * Between tests the runner only awaits microtasks, so a file of synchronous,
 * subprocess-heavy tests can keep the worker from polling for replies for
 * over a minute. The RPC can then time out even when every test passes.
 * One macrotask turn per test drains the queued replies.
 */
beforeEach(() => new Promise<void>((resolve) => setImmediate(resolve)));
