import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BINDING_SPACING_MS, finishBinding, readBindingRecord, readCodexQuota, reserveBinding, setUpCodexQuota } from "../src/codexQuota.js";
import { resourceBindingPaths } from "../src/paths.js";
import { assessCodexLimits, codexClearsBlockers, codexHelperVersion, parseCodexRateLimits } from "../src/resourceEvidence.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const now = "2026-09-22T12:00:00.000Z";
const epoch = (hours: number): number => Date.parse(now) / 1000 + hours * 3600;
const window = (usedPercent: number, hours: number | null, windowDurationMins = 300) =>
  ({ usedPercent, windowDurationMins, resetsAt: hours === null ? null : epoch(hours) });
const bucket = (limitId: string | null, primary: unknown, secondary: unknown = null, extra: Record<string, unknown> = {}) => ({
  limitId, limitName: null, normalModelSlug: null, primary, secondary, credits: { hasCredits: false, unlimited: false, balance: "0" },
  individualLimit: null, spendControlReached: false, planType: "plus", rateLimitReachedType: null, ...extra
});
/** Sanitized `GetAccountRateLimitsResponse` shape (codex-cli app-server generate-ts). */
const response = (buckets: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  ordinaryUsageAllowed: true, rateLimits: Object.values(buckets)[0], rateLimitsByLimitId: buckets,
  rateLimitResetCredits: null, accountId: "acct-1", rateLimitUpsell: null, ...extra
});

// A stand-in App Server: logs each request method, answers per mode.json in CODEX_HOME.
const FAKE_SERVER = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const home = process.env.CODEX_HOME;
const mode = JSON.parse(fs.readFileSync(path.join(home, "mode.json"), "utf8"));
fs.writeFileSync(path.join(home, "pid"), String(process.pid));
if (mode.ignoreTerm) { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); }
let queue = Promise.resolve();
const out = (message) => {
  const text = JSON.stringify(message) + "\\n";
  if (!mode.fragment) return process.stdout.write(text);
  // Split and coalesce frames across writes, in order.
  queue = queue.then(async () => {
    for (const part of [text.slice(0, 7), text.slice(7, 20), text.slice(20)]) {
      process.stdout.write(part);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
  });
};
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    const message = JSON.parse(line);
    fs.appendFileSync(path.join(home, "requests.log"), message.method + "\\n");
    if (mode.hang) continue;
    if (message.method === "initialize") {
      if (mode.exit) process.exit(3);
      if (mode.flood) process.stdout.write("x".repeat(300000));
      out({ id: message.id, result: { userAgent: "codex_cli_rs/0.156.1 (fake)", codexHome: mode.helperHome ?? home, platformFamily: "unix", platformOs: "macos" } });
      out({ method: "thread/started", params: {} });
      if (mode.serverRequest) out({ id: 99, method: "account/chatgptAuthTokens/refresh", params: {} });
    }
    if (message.method === "account/read") {
      const after = message.id === 4 && mode.accountAfter !== undefined;
      const account = after ? mode.accountAfter : mode.account === undefined ? { type: "chatgpt", email: null, planType: "plus" } : mode.account;
      out({ id: message.id, result: { account, requiresOpenaiAuth: true } });
    }
    if (message.method === "account/rateLimits/read") out({ id: message.id, result: mode.limits });
  }
});
process.stdin.on("end", () => { if (!mode.ignoreTerm) process.exit(0); });
`;

const fakeServer = (mode: Record<string, unknown>) => {
  const root = mkdtempSync(join(tmpdir(), "coord-codex-quota-"));
  roots.push(root);
  const command = join(root, "codex.cjs");
  writeFileSync(command, FAKE_SERVER);
  chmodSync(command, 0o700);
  writeFileSync(join(root, "mode.json"), JSON.stringify(mode));
  const alive = (): boolean => {
    const pid = Number(readFileSync(join(root, "pid"), "utf8"));
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const requests = (): string[] => existsSync(join(root, "requests.log"))
    ? readFileSync(join(root, "requests.log"), "utf8").trim().split("\n") : [];
  return { codexHome: root, command, alive, requests };
};

const limits = response({ codex: bucket("codex", window(40, 2), window(100, 50, 10_080), { rateLimitReachedType: "rate_limit_reached" }) });

describe("Codex App Server quota reads", () => {
  it("issues only the read-only allowlist over fragmented frames and reaps the helper", async () => {
    const server = fakeServer({ limits, fragment: true });
    const result = await readCodexQuota({ codexHome: server.codexHome, command: server.command });
    expect(result).toMatchObject({ status: "ok", reaped: true, limits: { accountId: "acct-1", ordinaryUsageAllowed: true },
      helper: { userAgent: "codex_cli_rs/0.156.1 (fake)", codexHome: server.codexHome } });
    // Identity is read on both sides of the limits snapshot.
    expect(server.requests()).toEqual(["initialize", "initialized", "account/read", "account/rateLimits/read", "account/read"]);
    expect(server.alive()).toBe(false);
  });

  it.each([
    ["a helper-initiated credential request", { limits, serverRequest: true }, /helper requested/],
    ["an early non-zero exit", { limits, exit: true }, /exited/],
    ["output past the byte cap", { limits, flood: true }, /byte cap/],
    ["malformed limits", { limits: { rateLimits: bucket("codex", { usedPercent: "high" }) } }, /malformed limits/]
  ])("fails closed on %s and still reaps", async (_label, mode, error) => {
    const server = fakeServer(mode);
    const result = await readCodexQuota({ codexHome: server.codexHome, command: server.command });
    expect(result).toMatchObject({ status: "failed", reaped: true });
    expect(result.status === "failed" && result.error).toMatch(error);
    expect(server.alive()).toBe(false);
  });

  it("kills a helper that ignores termination inside its total lifetime", async () => {
    const server = fakeServer({ limits, hang: true, ignoreTerm: true });
    const started = Date.now();
    const result = await readCodexQuota({ codexHome: server.codexHome, command: server.command, timeoutMs: 3_000 });
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(result).toMatchObject({ status: "failed", error: "helper timed out", reaped: true });
    expect(server.alive()).toBe(false);
  });

  it.each([
    ["an API-key account", { account: { type: "apiKey" } }, /no ChatGPT account/],
    ["no account", { account: null }, /no ChatGPT account/],
    ["an account change during the read", { accountAfter: { type: "chatgpt", email: null, planType: "pro" } }, /changed during/],
    ["a helper answering for another home", { helperHome: "/elsewhere/.codex" }, /different CODEX_HOME/]
  ])("reports %s as an identity failure instead of inferring one", async (_label, mode, error) => {
    const server = fakeServer({ limits, ...mode });
    const result = await readCodexQuota({ codexHome: server.codexHome, command: server.command });
    expect(result).toMatchObject({ status: "identity", reaped: true });
    expect(result.status === "identity" && result.error).toMatch(error);
  });

  it("serializes one helper per binding across callers and spaces starts", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-binding-"));
    roots.push(root);
    const paths = resourceBindingPaths(root, "/owner/.codex", "acct-1");
    const reservation = (id: string, at: number) =>
      ({ reservation: id, issue: id === "10000000-0000-4000-8000-000000000001" ? 1 : 2, agent: "codex", startedAt: new Date(at).toISOString() });
    const first = "10000000-0000-4000-8000-000000000001";
    const second = "10000000-0000-4000-8000-000000000002";
    const t0 = Date.parse(now);
    let persisted = 0;
    expect(reserveBinding(root, paths, reservation(first, t0), () => persisted++)).toEqual({ status: "reserved" });
    // Another issue sharing the binding cannot start while the first helper is unreaped.
    expect(reserveBinding(root, paths, reservation(second, t0 + BINDING_SPACING_MS * 3), () => persisted++).status).toBe("busy");
    finishBinding(root, paths, second); // not the holder: no effect
    expect(readBindingRecord(paths)?.inFlight?.reservation).toBe(first);
    finishBinding(root, paths, first);
    expect(reserveBinding(root, paths, reservation(second, t0 + 60_000), () => persisted++))
      .toEqual({ status: "busy", retryAt: new Date(t0 + BINDING_SPACING_MS).toISOString() });
    expect(reserveBinding(root, paths, reservation(second, t0 + BINDING_SPACING_MS), () => persisted++)).toEqual({ status: "reserved" });
    expect(persisted).toBe(2);
    writeFileSync(paths.record, "not json");
    expect(reserveBinding(root, paths, reservation(first, t0 + BINDING_SPACING_MS * 9), () => persisted++)).toEqual({ status: "unknown" });
  });

  it("reports a helper that cannot start as reaped", async () => {
    const result = await readCodexQuota({ codexHome: tmpdir(), command: join(tmpdir(), "coord-no-such-codex") });
    expect(result).toMatchObject({ status: "failed", reaped: true });
  });
});

describe("Codex rate-limit evidence", () => {
  it("keeps every bucket and window, deduplicates the compatibility view, and fails closed on conflicts", () => {
    const parsed = parseCodexRateLimits(response({
      codex: bucket("codex", window(40, 2), window(100, 50, 10_080)),
      "opaque-b": bucket("opaque-b", window(10, 3))
    }));
    expect(parsed.buckets.map((entry) => [entry.limitId, entry.windows.map((item) => item.window)])).toEqual([
      ["codex", ["primary", "secondary"]], ["opaque-b", ["primary"]]
    ]);
    expect(() => parseCodexRateLimits(response({ codex: bucket("codex", window(40, 2)) },
      { rateLimits: bucket("codex", window(41, 2)) }))).toThrow(/conflicts/);
    expect(() => parseCodexRateLimits({ rateLimits: null, rateLimitsByLimitId: null })).toThrow(/no rate limit buckets/);
  });

  it("assesses exhaustion only from affirmative blockers and keeps billing distinct", () => {
    // Zero credits with ordinary usage allowed is not a hold.
    expect(assessCodexLimits(parseCodexRateLimits(response({ codex: bucket("codex", window(20, 2)) })), now)).toEqual({ status: "clear" });
    const renewable = assessCodexLimits(parseCodexRateLimits(limits), now);
    expect(renewable).toMatchObject({ status: "exhausted", classification: { failureClass: "usage-window",
      resetsAt: new Date(epoch(50) * 1000).toISOString() } });
    // The five-hour window below its limit is not a blocker; the weekly one governs the recheck.
    expect(renewable.status === "exhausted" && renewable.classification.windows.map((item) => item.window)).toEqual(["secondary"]);
    expect(assessCodexLimits(parseCodexRateLimits(response({ codex: bucket("codex", window(100, null)) })), now))
      .toMatchObject({ classification: { failureClass: "usage-window", resetsAt: null } });
    expect(assessCodexLimits(parseCodexRateLimits(response({ codex: bucket("codex", window(10, 2), null,
      { rateLimitReachedType: "workspace_member_credits_depleted" }) })), now))
      .toMatchObject({ classification: { failureClass: "billing", resetsAt: null } });
    expect(assessCodexLimits(parseCodexRateLimits(response({ codex: bucket("codex", window(10, 2), null,
      { rateLimitReachedType: "some_future_type" }) })), now))
      .toMatchObject({ classification: { failureClass: "unknown", resetsAt: null } });
  });

  it("clears only with backend permission and every prior blocked window present below its limit", () => {
    const blocked = assessCodexLimits(parseCodexRateLimits(limits), now);
    const prior = blocked.status === "exhausted" ? blocked.classification.windows : [];
    const recovered = response({ codex: bucket("codex", window(5, 4), window(30, 200, 10_080)) });
    expect(codexClearsBlockers(parseCodexRateLimits(recovered), prior, now)).toBe(true);
    expect(codexClearsBlockers(parseCodexRateLimits({ ...recovered, ordinaryUsageAllowed: null }), prior, now)).toBe(false);
    // The previously blocked weekly window is missing: absence is not clearance.
    expect(codexClearsBlockers(parseCodexRateLimits(response({ codex: bucket("codex", window(5, 4)) })), prior, now)).toBe(false);
    expect(codexClearsBlockers(parseCodexRateLimits(response({ other: bucket("other", window(5, 4), window(5, 9)) })), prior, now)).toBe(false);
    expect(codexClearsBlockers(parseCodexRateLimits(recovered), [], now)).toBe(false);
    // Missing, null or malformed restriction fields and a changed window are not clearance.
    const variant = (extra: Record<string, unknown>, omit?: string) => {
      const entry: Record<string, unknown> = { ...bucket("codex", window(5, 4), window(30, 200, 10_080)), ...extra };
      if (omit !== undefined) delete entry[omit];
      return parseCodexRateLimits(response({ codex: entry }));
    };
    expect(codexClearsBlockers(variant({}, "spendControlReached"), prior, now)).toBe(false);
    expect(codexClearsBlockers(variant({ spendControlReached: null }), prior, now)).toBe(false);
    expect(codexClearsBlockers(variant({ spendControlReached: "no" }), prior, now)).toBe(false);
    expect(codexClearsBlockers(variant({}, "rateLimitReachedType"), prior, now)).toBe(false);
    expect(codexClearsBlockers(variant({ secondary: window(30, 200, 43_200) }), prior, now)).toBe(false);
    expect(codexHelperVersion("codex_cli_rs/0.156.1 (Mac OS 26.4.0; arm64)")).toBe("0.156.1");
    expect(codexHelperVersion("codex_cli_rs/0.156.1.2")).toBeNull();
    expect(codexHelperVersion(null)).toBeNull();
  });
});

describe("Codex quota onboarding setup", () => {
  it("adds codexQuota from a signed-in helper without validatedVersion and makes no change on a second run", async () => {
    const server = fakeServer({ limits });
    const logs: string[] = [];
    const read = (input: { codexHome: string }) => readCodexQuota({ codexHome: input.codexHome, command: server.command });
    const confirm = vi.fn(async () => false);
    const added = await setUpCodexQuota({ saved: undefined, home: server.codexHome, read, confirm, log: (m) => logs.push(m) });
    const canonical = realpathSync(server.codexHome);
    expect(added).toEqual({ codexHome: canonical, accountId: "acct-1" });
    expect(added?.validatedVersion).toBeUndefined();
    expect(logs.join("")).toContain(canonical);
    expect(logs.join("")).toContain("acct-1");
    expect(confirm).not.toHaveBeenCalled();

    const secondLogs: string[] = [];
    const second = await setUpCodexQuota({ saved: added, home: server.codexHome, read, confirm, log: (m) => secondLogs.push(m) });
    expect(second).toBeUndefined();
    expect(secondLogs).toEqual([]);
  });

  it("canonicalizes a symlinked Codex home and does not warn when a symlink aliases the saved home", async () => {
    const server = fakeServer({ limits });
    const parent = mkdtempSync(join(tmpdir(), "coord-codex-link-"));
    roots.push(parent);
    const alias = join(parent, "codex-alias");
    symlinkSync(server.codexHome, alias);
    const read = (input: { codexHome: string }) => readCodexQuota({ codexHome: input.codexHome, command: server.command });
    const logs: string[] = [];
    const added = await setUpCodexQuota({ saved: undefined, home: alias, read, confirm: async () => false, log: (m) => logs.push(m) });
    expect(added).toEqual({ codexHome: realpathSync(server.codexHome), accountId: "acct-1" });

    const secondLogs: string[] = [];
    const second = await setUpCodexQuota({ saved: added, home: alias, read, confirm: async () => false, log: (m) => secondLogs.push(m) });
    expect(second).toBeUndefined();
    expect(secondLogs).toEqual([]);
  });

  it.each([
    ["API key", { account: { type: "apiKey" } }, /no ChatGPT account/],
    ["signed out", { account: null }, /no ChatGPT account/],
    ["null accountId", { limits: response({ codex: bucket("codex", window(20, 2)) }, { accountId: null }) }, /no usable account ID/],
    ["whitespace-only accountId", { limits: response({ codex: bucket("codex", window(20, 2)) }, { accountId: "   " }) }, /no usable account ID/]
  ])("leaves codexQuota unset and prints why for %s", async (_label, mode, pattern) => {
    const server = fakeServer({ limits, ...mode });
    const logs: string[] = [];
    const result = await setUpCodexQuota({
      saved: undefined,
      home: server.codexHome,
      read: (input) => readCodexQuota({ codexHome: input.codexHome, command: server.command }),
      confirm: async () => true,
      log: (m) => logs.push(m)
    });
    expect(result).toBeUndefined();
    expect(logs.join("")).toMatch(pattern);
  });

  it("handles missing command, missing home, relative home, timeout and rejected reads without aborting", async () => {
    const existing = mkdtempSync(join(tmpdir(), "coord-codex-empty-"));
    roots.push(existing);
    const missingLogs: string[] = [];
    expect(await setUpCodexQuota({
      saved: undefined,
      home: existing,
      read: (input) => readCodexQuota({ codexHome: input.codexHome, command: join(existing, "no-such-codex") }),
      confirm: async () => false,
      log: (m) => missingLogs.push(m)
    })).toBeUndefined();
    expect(missingLogs.join("")).toMatch(/failed to start/);

    const readSpy = vi.fn(async () => ({ status: "failed" as const, error: "should not run", reaped: true }));
    for (const [home, expected] of [[join(existing, "absent"), /does not exist/], ["./relative-codex", /relative/]] as const) {
      const logs: string[] = [];
      expect(await setUpCodexQuota({ saved: undefined, home, read: readSpy, confirm: async () => false, log: (m) => logs.push(m) }))
        .toBeUndefined();
      expect(logs.join("")).toMatch(expected);
    }
    expect(readSpy).not.toHaveBeenCalled();

    const timeoutLogs: string[] = [];
    expect(await setUpCodexQuota({
      saved: undefined,
      home: existing,
      read: async () => ({ status: "failed", error: "helper timed out", reaped: true }),
      confirm: async () => false,
      log: (m) => timeoutLogs.push(m)
    })).toBeUndefined();
    expect(timeoutLogs.join("")).toContain("helper timed out");

    const rejectLogs: string[] = [];
    expect(await setUpCodexQuota({
      saved: undefined,
      home: existing,
      read: async () => { throw new Error("boom"); },
      confirm: async () => false,
      log: (m) => rejectLogs.push(m)
    })).toBeUndefined();
    expect(rejectLogs.join("")).toContain("boom");
  });

  it("makes no request when saved codexQuota is null", async () => {
    const read = vi.fn();
    const logs: string[] = [];
    expect(await setUpCodexQuota({ saved: null, home: "/owner/.codex", read, confirm: async () => true, log: (m) => logs.push(m) }))
      .toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(logs.join("")).toContain('"codexQuota": null');
  });

  it("keeps a saved binding whole for unusable/failed reads and declined changes, and drops validatedVersion only when confirmed", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "coord-codex-saved-")));
    roots.push(home);
    const saved = { codexHome: home, accountId: "acct-1", validatedVersion: "0.180.0" };
    const confirm = vi.fn(async () => true);

    for (const bad of [
      { status: "failed" as const, error: "helper timed out", reaped: true },
      { status: "ok" as const, reaped: true as const, helper: { userAgent: null, codexHome: home },
        limits: parseCodexRateLimits(response({ codex: bucket("codex", window(20, 2)) }, { accountId: null })) },
      { status: "ok" as const, reaped: true as const, helper: { userAgent: null, codexHome: home },
        limits: parseCodexRateLimits(response({ codex: bucket("codex", window(20, 2)) }, { accountId: "   " })) }
    ]) {
      const logs: string[] = [];
      expect(await setUpCodexQuota({ saved, home, read: async () => bad, confirm, log: (m) => logs.push(m) })).toBeUndefined();
      expect(logs.join("")).toContain("Keeping saved codexQuota");
    }
    const rejectLogs: string[] = [];
    expect(await setUpCodexQuota({
      saved, home, read: async () => { throw new Error("read crashed"); }, confirm, log: (m) => rejectLogs.push(m)
    })).toBeUndefined();
    expect(rejectLogs.join("")).toContain("read crashed");
    expect(confirm).not.toHaveBeenCalled();

    const differentAccount = {
      status: "ok" as const, reaped: true as const, helper: { userAgent: null, codexHome: home },
      limits: parseCodexRateLimits(response({ codex: bucket("codex", window(20, 2)) }, { accountId: "acct-2" }))
    };
    const declinedLogs: string[] = [];
    expect(await setUpCodexQuota({
      saved, home, read: async () => differentAccount, confirm: async () => false, log: (m) => declinedLogs.push(m)
    })).toBeUndefined();
    expect(declinedLogs.join("")).toContain("Warning:");
    expect(declinedLogs.join("")).toContain("acct-1");
    expect(declinedLogs.join("")).toContain("acct-2");

    const acceptedLogs: string[] = [];
    const replaced = await setUpCodexQuota({
      saved, home, read: async () => differentAccount, confirm: async () => true, log: (m) => acceptedLogs.push(m)
    });
    expect(replaced).toEqual({ codexHome: home, accountId: "acct-2" });
    expect(replaced?.validatedVersion).toBeUndefined();
    expect(acceptedLogs.join("")).toContain("cleared validatedVersion");
  });

  it("warns when the agent's current home differs from the saved home while probing only the saved home once", async () => {
    const savedHome = realpathSync(mkdtempSync(join(tmpdir(), "coord-codex-a-")));
    const otherHome = realpathSync(mkdtempSync(join(tmpdir(), "coord-codex-b-")));
    roots.push(savedHome, otherHome);
    const probed: string[] = [];
    const logs: string[] = [];
    const saved = { codexHome: savedHome, accountId: "acct-1", validatedVersion: "0.180.0" };
    const result = await setUpCodexQuota({
      saved,
      home: otherHome,
      read: async (input) => {
        probed.push(input.codexHome);
        return {
          status: "ok", reaped: true, helper: { userAgent: null, codexHome: savedHome },
          limits: parseCodexRateLimits(response({ codex: bucket("codex", window(20, 2)) }, { accountId: "acct-1" }))
        };
      },
      confirm: async () => true,
      log: (m) => logs.push(m)
    });
    expect(result).toBeUndefined();
    expect(probed).toEqual([savedHome]);
    expect(logs.join("")).toContain("Warning:");
    expect(logs.join("")).toContain(otherHome);
    expect(logs.join("")).toContain(savedHome);
  });
});
