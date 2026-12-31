import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { observeAgentLifecycle, recordContainmentEvidence } from "../src/agentLifecycle.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { initializeOperationalState, readStartState } from "../src/state.js";
import {
  containmentPolicy,
  guardShellRequest,
  ingestContainmentProbe,
  readVerifiedGuards,
  recordContainmentProbe,
  reusableGuards,
  shellGuardResponse,
  staticGitCalls,
  VERIFIED_GUARDS_MAX_AGE_MS,
  verifiedGuardsPath
} from "../src/shellGuard.js";
import { effectOptions, writeGitWrapper } from "../src/setupWorkspace.js";
import { plainClone } from "./support/plainClones.js";
import { addConfig, git, makeGitRepo, makeTempDirectory, repoRoot, type TempDirectory } from "./support/workspaceFixture.js";

vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

const fixtures: TempDirectory[] = [];
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.cleanup(); });
const temporary = (): TempDirectory => {
  const directory = makeTempDirectory();
  fixtures.push(directory);
  return directory;
};
const withWrapper = <T extends TempDirectory & { productRoot: string }>(product: T): T => {
  fixtures.push(product);
  writeGitWrapper({ installRoot: repoRoot, clone: product.productRoot, options: effectOptions(() => undefined, false) });
  return product;
};
const vendors = ["claude", "codex", "cursor", "antigravity", "grok"] as const;
const payload = (vendor: typeof vendors[number], command: string | string[], cwd: string) =>
  vendor === "cursor" ? { command, cwd, conversation_id: "session", cursor_version: "test" }
    : vendor === "antigravity" ? { toolCall: { args: { CommandLine: command, Cwd: cwd } }, conversationId: "session" }
      : { tool_input: { command }, cwd, session_id: "session" };

describe("native shell guard shared policy", () => {
  it("binds only untracked managed shell guards", () => {
    const { productRoot: clone } = withWrapper(makeGitRepo());
    const path = join(clone, ".codex/hooks.json");
    mkdirSync(dirname(path));
    writeFileSync(path, '{"hooks":{},"note":"owner"}');
    expect(containmentPolicy(clone, "codex")).toBeNull();
    syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry: join(repoRoot, "dist/main.js"),
      options: effectOptions(() => undefined, false) });
    expect(containmentPolicy(clone, "codex")?.binding).toMatch(/^[a-f0-9]{64}$/);
    git(clone, "add", "-f", ".codex/hooks.json");
    expect(containmentPolicy(clone, "codex")).toBeNull();
  });

  const plainIssueFixture = (agentVersions?: Record<string, string | null>) => {
    const { workspaceRoot } = temporary();
    const clone = join(workspaceRoot, "clone"), coordRoot = join(workspaceRoot, "coord");
    for (const folder of [clone, coordRoot]) mkdirSync(folder);
    const origin = join(workspaceRoot, "unused.git");
    const configPath = join(coordRoot, "config.json");
    const agents = [{ id: "codex", root: clone, launcher: "start-codex.sh", delivery: "pull" as const }];
    const branch = "issue-{issue}/{agent}";
    const shared = { agents, origin, profile: "solo" as const, baseBranch: "main", maxRevisionRounds: 3 as const,
      prPolicy: "owner-only" as const, checks: [{ name: "check", argv: ["true"] }], pollIntervalMs: 100 };
    writeFileSync(configPath, JSON.stringify({ ...shared, branch, project: "fixture", digestPaths: [] }));
    plainClone(clone, { "consensus.agentId": "codex", "coord.workspaceConfig": configPath });
    const paths = issueRuntimePaths(coordRoot, 1, join(workspaceRoot, "completes"));
    createIssueRuntime(paths, ["codex"]);
    initializeOperationalState(paths, {
      ...shared, configPath, coordRoot, branchTemplate: branch, issue: 1, originalRoster: ["codex"],
      issueSessionId: `issue-1:${"a".repeat(40)}`, baselineSha: "a".repeat(40), trustedSourceCommit: "a".repeat(40),
      automationDigest: "b".repeat(64), automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      ...(agentVersions === undefined ? {} : { agentVersions })
    });
    return { workspaceRoot, clone, coordRoot, paths, agents };
  };

  it("reports the observed shim without creating lifecycle state or an unbound probe", () => {
    const { clone, paths } = plainIssueFixture();
    const probe = (toolResult: "shim-refused" | "executed" | "unknown") => recordContainmentProbe({
      clone, env: { COORD_ISSUE: "1" }, resolvedGit: join(clone, ".coord/bin/git"), vendorVersion: "test", toolResult
    });
    expect(probe("shim-refused")).toMatchObject({ hook: "unverified", shim: "active", pending: false, reason: /policy/ });
    expect(probe("executed")).toMatchObject({ hook: "unverified", shim: "bypassed", pending: false });
    syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry: join(repoRoot, "dist/main.js"),
      options: effectOptions(() => undefined, false) });
    expect(probe("unknown")).toMatchObject({ hook: "unverified", shim: "unverified", pending: false, reason: /session/ });
    expect(existsSync(paths.agentLifecycle)).toBe(false);
    expect(existsSync(join(clone, ".coord/containment-observation.json"))).toBe(false);
  });

  it("saves verified guard results under coord's version dated by denial, evicts on failure, and enforces reuse boundaries", () => {
    const { workspaceRoot, clone, coordRoot, paths, agents } = plainIssueFixture({ codex: "codex-cli 1.0.0" });
    const options = effectOptions(() => undefined, false);
    writeGitWrapper({ installRoot: repoRoot, clone, options });
    syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry: join(repoRoot, "dist/main.js"), options });
    const policy = containmentPolicy(clone, "codex")!;
    const peerRecord = { issue: 99, version: "claude 2.0", binding: "c".repeat(64), verifiedAt: "2026-09-20T00:00:00.000Z" };
    const cacheFile = verifiedGuardsPath(coordRoot);
    writeFileSync(cacheFile, JSON.stringify({ formatVersion: 1, agents: { claude: peerRecord } }));

    // Denial at day 0, agent report one day later (must keep denial date, not report date).
    const denialAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    let probeOffsetMs = 0;
    const writeProbe = (
      sessionId: string,
      toolResult: "hook-denied" | "executed" | "unknown",
      denialTime: string | null = denialAt
    ) => {
      const currentPolicy = containmentPolicy(clone, "codex")!;
      if (denialTime !== null) {
        recordContainmentEvidence(paths, "codex", {
          hookDenial: { sessionId, ...currentPolicy, probe: true, at: denialTime }
        }, denialTime);
      }
      const probeAt = new Date(Date.now() - 60_000 + (++probeOffsetMs * 1_000)).toISOString();
      writeFileSync(join(clone, ".coord/containment-observation.json"), JSON.stringify({
        issueSessionId: readStartState(paths).issueSessionId,
        agent: "codex",
        probe: {
          sessionId, ...currentPolicy, vendorVersion: "agent-reported-9.9.9",
          resolvedGit: join(clone, ".coord/bin/git"), issueEnv: true, shim: "unverified", toolResult, at: probeAt
        }
      }));
      ingestContainmentProbe(paths, clone, "codex");
    };

    observeAgentLifecycle(paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId: "s1" }, denialAt);
    writeProbe("s1", "hook-denied");

    const saved = readVerifiedGuards(coordRoot);
    expect(saved.claude).toEqual(peerRecord);
    expect(saved.codex).toEqual({ issue: 1, version: "codex-cli 1.0.0", binding: policy.binding, verifiedAt: denialAt });

    // Matching checks at a fixed clock relative to denialAt (not probeAt).
    const denialMs = Date.parse(denialAt);
    const match = (
      agentVersions: Record<string, string | null> = { codex: "codex-cli 1.0.0" },
      now = new Date(denialMs + VERIFIED_GUARDS_MAX_AGE_MS).toISOString()
    ) => reusableGuards({ coordRoot, agents, agentVersions, now });

    expect(match({ codex: "codex-cli 1.0.0" }, denialAt)).toEqual({ codex: saved.codex });
    expect(match()).toEqual({ codex: saved.codex });
    expect(match({ codex: "codex-cli 1.0.0" }, new Date(denialMs + VERIFIED_GUARDS_MAX_AGE_MS + 1).toISOString())).toEqual({});
    expect(match({ codex: "codex-cli 1.0.0" }, new Date(denialMs - 1).toISOString())).toEqual({});
    expect(match({ codex: "codex-cli 2.0.0" })).toEqual({});
    expect(match({ codex: null })).toEqual({});
    expect(match({ codex: "unknown" })).toEqual({});
    expect(match({ codex: "   " })).toEqual({});
    // Start-time misses never mutate verified-guards.json.
    expect(readVerifiedGuards(coordRoot).codex).toEqual(saved.codex);

    // Non-executable shim changes binding (miss), while containmentPolicy still returns non-null for Grok diagnostics.
    const shimPath = join(clone, ".coord/bin/git");
    chmodSync(shimPath, 0o644);
    const nonExecPolicy = containmentPolicy(clone, "codex");
    expect(nonExecPolicy).not.toBeNull();
    expect(nonExecPolicy?.binding).not.toBe(policy.binding);
    expect(match()).toEqual({});
    chmodSync(shimPath, 0o700);
    expect(match()).toEqual({ codex: saved.codex });

    // Changed shim bytes invalidate reuse.
    const originalShim = readFileSync(shimPath);
    writeFileSync(shimPath, `${originalShim.toString("utf8")}\n# drift\n`, { mode: 0o700 });
    expect(match()).toEqual({});
    writeFileSync(shimPath, originalShim, { mode: 0o700 });
    expect(match()).toEqual({ codex: saved.codex });

    // Active pass with null or literal "unknown" coord version leaves prior saved record unchanged.
    const originalStart = readStartState(paths);
    for (const unreadable of [null, "unknown"] as const) {
      writeFileSync(paths.start, JSON.stringify({ ...originalStart, agentVersions: { codex: unreadable } }));
      writeProbe("s1", "hook-denied");
      expect(readVerifiedGuards(coordRoot).codex).toEqual(saved.codex);
    }

    // Replacement session: pass leaves record unchanged; failure (even with null version) deletes codex while keeping claude;
    // subsequent pass in the replacement session still saves nothing (A fails -> restart into B -> B passes).
    observeAgentLifecycle(paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId: "s2" });
    writeFileSync(paths.start, JSON.stringify(originalStart));
    writeProbe("s2", "hook-denied");
    expect(readVerifiedGuards(coordRoot).codex).toEqual(saved.codex);

    writeFileSync(paths.start, JSON.stringify({ ...originalStart, agentVersions: { codex: null } }));
    writeProbe("s2", "unknown", null);
    expect(readVerifiedGuards(coordRoot)).toEqual({ claude: peerRecord });

    writeFileSync(paths.start, JSON.stringify(originalStart));
    writeProbe("s2", "hook-denied");
    expect(readVerifiedGuards(coordRoot)).toEqual({ claude: peerRecord });

    // Corrupt, oversized (>16 KB), and symlinked cache files fail closed.
    writeFileSync(cacheFile, "{broken");
    expect(match()).toEqual({});
    writeFileSync(cacheFile, JSON.stringify({ formatVersion: 1, agents: { codex: saved.codex }, pad: "x".repeat(17_000) }));
    expect(match()).toEqual({});
    const target = join(workspaceRoot, "outside.json");
    writeFileSync(target, JSON.stringify({ formatVersion: 1, agents: { codex: saved.codex } }));
    rmSync(cacheFile);
    symlinkSync(target, cacheFile);
    expect(match()).toEqual({});
  });

  it("finds the literal Git calls in a command and leaves dynamic text alone", () => {
    const { workspaceRoot: root } = temporary();
    const clone = join(root, "clone"), other = join(root, "other");
    for (const folder of [clone, other]) mkdirSync(folder);
    const redirects = (env: NodeJS.ProcessEnv) => Object.fromEntries(["GIT_DIR", "GIT_WORK_TREE"].flatMap((key) =>
      env[key] === undefined ? [] : [[key, env[key]]]));
    const found = (command: string | string[]) => staticGitCalls(command, realpathSync(clone), { COORD_ISSUE: "42" })
      .map(({ argv, cwd, env }) => ({ argv: argv.join(" "), cwd, ...redirects(env) }));
    const here = (argv: string, extra = {}) => [{ argv, cwd: realpathSync(clone), ...extra }];
    for (const [command, argv] of [
      ["git status", "status"], ["git --no-pager diff", "--no-pager diff"], ["/usr/bin/git status", "status"],
      [`cd '${clone}' && git diff`, "diff"], ["bash -lc 'git status'", "status"], ['zsh -l -c "git diff"', "diff"],
      ["env FOO=1 git status", "status"], ["COORD_GIT_DELEGATE=1 git status", "status"], ["command git status", "status"],
      ["nohup git diff", "diff"], ["echo x | git -C . diff", "-C . diff"], ["echo x; git status > output 2>&1", "status"],
      ["(git diff)", "diff"], ["git status & echo done", "status"], ["g'it' status", "status"],
      [`(cd '${other}' && echo ok); git status`, "status"], ["env -u COORD_GIT_DELEGATE git status", "status"],
      [`echo ok | cd '${other}'; git status`, "status"], ["2>/dev/null git status", "status"],
      [["bash", "-lc", "git status"], "status"], [["git", "log", "-1"], "log -1"],
      [`git -C '${other}' status`, `-C ${other} status`], ["git add file", "add file"], ["git commit -m x", "commit -m x"],
      ["git push", "push"], ["git show HEAD:README.md", "show HEAD:README.md"],
      // Only the literal command after the data or the substitution is known.
      ["cat <<END\ngit status\nEND\ngit diff", "diff"], ["echo $(git status); git diff", "diff"],
      ["echo `git status`; git diff", "diff"], ["echo $(printf x # )\n git status); git diff", "diff"]
    ] as const) expect(found(command as string | string[]), JSON.stringify(command)).toEqual(here(argv));
    expect(found(`GIT_WORK_TREE='${clone}' git status`)).toEqual(here("status", { GIT_WORK_TREE: clone }));
    expect(found(`GIT_DIR='${other}/.git' git status`)).toEqual(here("status", { GIT_DIR: `${other}/.git` }));
    expect(found(`cd '${other}' && git status`)).toEqual([{ argv: "status", cwd: realpathSync(other) }]);
    for (const command of [
      'echo "git status"', "cat <<'END'\ngit status\nEND\n", "cat <<-END\n\tgit status\n\tEND\n", "printf done",
      "$GIT status", "bash script.sh", "echo $(git status)", "msg=$(git status)", "echo `git status`",
      'echo "$(git status)"', "echo ${unused:-$(git status)}", "echo $(printf '%s' ')'; git status)",
      "echo $(echo $(git status))", "echo $(printf x # )\n git status)", "git $ARGS", "cd '$UNKNOWN'; git status",
      `{ cd '${other}'; git status; }`
    ]) expect(found(command), JSON.stringify(command)).toEqual([]);
  });

  it("asks the real shim about each kind of call, and answers in each vendor's own form", () => {
    const f = withWrapper(makeGitRepo()), clone = f.productRoot, other = f.workspaceRoot;
    const env = { ...process.env, COORD_ISSUE: "42", COORD_GIT_DELEGATE: "1" };
    const check = (vendor: typeof vendors[number], command: string, allow: boolean, environment: NodeJS.ProcessEnv = env) => {
      const result = guardShellRequest({ vendor, clone, raw: payload(vendor, command, clone), env: environment });
      if (allow) expect(result, command).toEqual(shellGuardResponse(vendor));
      else expect(JSON.stringify(result), command).toContain('"deny"');
    };
    for (const vendor of vendors) {
      check(vendor, "git status", false);
      check(vendor, "git add file", true);
    }
    for (const command of ["git --no-pager diff", "echo x | git -C . diff", `GIT_WORK_TREE='${clone}' git status`]) check("codex", command, false);
    for (const command of [`git -C '${other}' status`, `cd '${other}' && git status`, `GIT_DIR='${other}/.git' git status`,
      "git commit -m x", "git push", "git show HEAD:README.md", "git log -1"]) check("codex", command, true);
    check("codex", "git status", true, { ...env, COORD_ISSUE: "" });
    // Allowed commands were classified, never executed (no staging/commit/push).
    expect(readdirSync(join(clone, ".git/refs/heads"))).toEqual([]);
    expect(existsSync(join(clone, ".git/index"))).toBe(false);
  });

  it("distinguishes shell-local targeting assignments from exported and command-local values", () => {
    const f = withWrapper(makeGitRepo()), clone = f.productRoot, other = f.workspaceRoot;
    const environment: NodeJS.ProcessEnv = { ...process.env, COORD_ISSUE: "42" };
    delete environment.GIT_DIR;
    delete environment.GIT_WORK_TREE;
    for (const key of ["GIT_WORK_TREE", "GIT_DIR"] as const) {
      const own = key === "GIT_DIR" ? join(clone, ".git") : clone;
      const away = key === "GIT_DIR" ? join(other, ".git") : other;
      const command = `${key}='${away}'; git status`;
      expect(staticGitCalls(command, clone, environment)[0]?.env[key]).toBeUndefined();
      expect(staticGitCalls(command, clone, { ...environment, [key]: own })[0]?.env[key]).toBe(away);
      expect(staticGitCalls(`${key}='${away}' git status`, clone, environment)[0]?.env[key]).toBe(away);
      expect(staticGitCalls(`${key}='${away}' env -i git status`, clone, environment)[0]?.env[key]).toBeUndefined();
      expect(staticGitCalls(`env --ignore-environment git status`, clone, { ...environment, [key]: away })[0]?.env[key]).toBeUndefined();
      const result = guardShellRequest({ vendor: "codex", clone,
        raw: payload("codex", command, clone), env: environment });
      expect(JSON.stringify(result)).toContain('"deny"');
      // A real shell agrees: an unexported assignment does not redirect Git.
      expect(execFileSync("/bin/bash", ["-c", `${key}='${away}'; git rev-parse --show-toplevel`], {
        cwd: clone, env: environment, encoding: "utf8"
      }).trim()).toBe(realpathSync(clone));
    }
  });

  it("keeps the pinned-read materialization fallback and local HEAD reads", () => {
    const f = withWrapper(makeGitRepo()), clone = f.productRoot;
    const config = join(f.coordRoot, "config.json");
    writeFileSync(config, "{}");
    addConfig(clone, { "coord.workspaceConfig": config, "consensus.agentId": "codex" });
    const action = join(f.coordRoot, "issue-42", "agents", "codex", "action.md");
    mkdirSync(dirname(action), { recursive: true });
    const check = (command: string) => guardShellRequest({ vendor: "codex", clone,
      raw: payload("codex", command, clone), env: { ...process.env, COORD_ISSUE: "42" } });
    const pinned = `git show ${"a".repeat(40)}:README.md`;
    expect(check(pinned)).toEqual({});
    writeFileSync(action, "## Bound input files\n");
    expect(JSON.stringify(check(pinned))).toContain('"deny"');
    expect(check("git show HEAD:README.md")).toEqual({});
    writeFileSync(action, "## Bound input files\nNot every bound input could be exported\n");
    expect(check(pinned)).toEqual({});
    rmSync(join(clone, ".coord", "bin", "git"));
    expect(check("git status")).toEqual({});
  });

  it("treats manual mode and stale inherited issue bindings as owner work, not automation", () => {
    const f = withWrapper(makeGitRepo()), clone = f.productRoot;
    const nested = join(f.coordRoot, "workspaces", "app");
    const config = join(nested, "config.json");
    mkdirSync(nested, { recursive: true });
    writeFileSync(config, "{}");
    addConfig(clone, { "coord.workspaceConfig": config, "consensus.agentId": "codex" });
    const cursors = (root: string, completed: boolean, abandoned = false) => {
      mkdirSync(join(root, "issue-42"), { recursive: true });
      writeFileSync(join(root, "issue-42", "cursors.json"),
        `${JSON.stringify({ formatVersion: 4, publication: { status: "completed" }, completed, abandoned }, null, 2)}\n`);
    };
    const status = (extra: NodeJS.ProcessEnv = {}, command = "git status") => guardShellRequest({ vendor: "codex", clone,
      raw: payload("codex", command, clone), env: { ...process.env, COORD_ISSUE: "42", ...extra } });
    const denied = (result: Record<string, unknown>) => JSON.stringify(result).includes('"deny"');
    const pinned = `git show ${"a".repeat(40)}:README.md`;
    // Live under either the workspace directory or the outer nested runtime.
    for (const root of [nested, f.coordRoot]) {
      cursors(root, false);
      expect(denied(status())).toBe(true);
      // Exported-file enforcement reads the action of the runtime being guarded.
      mkdirSync(join(root, "issue-42", "agents", "codex"), { recursive: true });
      writeFileSync(join(root, "issue-42", "agents", "codex", "action.md"), "## Bound input files\n");
      expect(denied(status({}, pinned))).toBe(true);
      expect(status({ COORD_MANUAL: "1" })).toEqual({});
      cursors(root, true);
      expect(status()).toEqual({});
      cursors(root, false, true);
      expect(status()).toEqual({});
      rmSync(join(root, "issue-42"), { recursive: true });
    }
    // No runtime for the inherited number at all.
    expect(status()).toEqual({});
  });

  it("bounds recursion and does not interpret dynamic words or heredoc data", () => {
    expect(staticGitCalls("echo 'git status'", "/", {})).toEqual([]);
    expect(staticGitCalls("git status".repeat(20000), "/", {})).toEqual([]);
    expect(staticGitCalls(Array(1000).fill("git").join(";"), "/", {}).length).toBeLessThanOrEqual(64);
    const dir = makeTempDirectory();
    const f = withWrapper({ ...dir, productRoot: dir.workspaceRoot });
    expect(readFileSync(join(f.productRoot, ".coord/bin/git"), "utf8")).toContain("COORD_GIT_POLICY_CHECK");
    expect(staticGitCalls("cd /missing/coord-test; git status", f.productRoot, {})).toEqual([]);
  });
});
