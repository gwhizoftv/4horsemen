import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { observeAgentLifecycle, recordContainmentEvidence } from "../src/agentLifecycle.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { initializeOperationalState } from "../src/state.js";
import {
  containmentPolicy, ingestContainmentProbe, reusableGuards, recordContainmentProbe, guardShellRequest,
  shellGuardResponse, staticGitCalls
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

  const guardIssue = () => {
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
    const { start } = initializeOperationalState(paths, {
      ...shared, configPath, coordRoot, branchTemplate: branch, issue: 1, originalRoster: ["codex"],
      issueSessionId: `issue-1:${"a".repeat(40)}`, baselineSha: "a".repeat(40), trustedSourceCommit: "a".repeat(40),
      automationDigest: "b".repeat(64), automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }]
    });
    const options = effectOptions(() => undefined, false);
    writeGitWrapper({ installRoot: repoRoot, clone, options });
    const installHooks = () => syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry: join(repoRoot, "dist/main.js"), options });
    return { clone, paths, start, installHooks };
  };

  it("reports the observed shim without creating lifecycle state or an unbound probe", () => {
    const { clone, paths, installHooks } = guardIssue();
    const probe = (toolResult: "shim-refused" | "executed" | "unknown") => recordContainmentProbe({
      clone, env: { COORD_ISSUE: "1" }, resolvedGit: join(clone, ".coord/bin/git"), vendorVersion: "test", toolResult
    });
    expect(probe("shim-refused")).toMatchObject({ hook: "unverified", shim: "active", pending: false, reason: /policy/ });
    expect(probe("executed")).toMatchObject({ hook: "unverified", shim: "bypassed", pending: false });
    installHooks();
    expect(probe("unknown")).toMatchObject({ hook: "unverified", shim: "unverified", pending: false, reason: /session/ });
    expect(existsSync(paths.agentLifecycle)).toBe(false);
    expect(existsSync(join(clone, ".coord/containment-observation.json"))).toBe(false);
  });

  it("keeps only corroborated first-session results and expires them from the denial", () => {
    const { clone, paths, start, installHooks } = guardIssue();
    installHooks();
    const policy = containmentPolicy(clone, "codex")!;
    const file = join(paths.coordRoot, "verified-guards.json");
    const saved = () => JSON.parse(readFileSync(file, "utf8"));
    const day = 86_400_000, denied = Date.UTC(2025, 0, 1);
    const at = (ms: number) => new Date(ms).toISOString();
    const record = { issue: 1, version: "v1", binding: policy.binding, verifiedAt: at(denied) };
    const peer = { ...record, issue: 313 };
    writeFileSync(file, JSON.stringify({ claude: peer }));
    const session = (sessionId: string, time: number) => {
      observeAgentLifecycle(paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId }, at(time));
      recordContainmentEvidence(paths, "codex", { hookDenial: { ...policy, sessionId, probe: true, at: at(time) } }, at(time));
    };
    let time = denied + day;
    const ingest = (sessionId: string, version: string | null, toolResult = "hook-denied") => {
      writeFileSync(paths.start, JSON.stringify({ ...start, agentVersions: { codex: version } }));
      const probe = { ...policy, sessionId, at: at(time++), toolResult, vendorVersion: "agent-version",
        resolvedGit: "/usr/bin/git", issueEnv: true, shim: "bypassed" };
      writeFileSync(join(clone, ".coord/containment-observation.json"),
        JSON.stringify({ issueSessionId: start.issueSessionId, agent: "codex", probe }));
      ingestContainmentProbe(paths, clone, "codex");
    };
    session("first", denied);
    ingest("first", "v1");
    expect(saved()).toEqual({ codex: record, claude: peer });
    const match = (version: string | null = "v1", now = denied + 7 * day) =>
      reusableGuards(paths.coordRoot, start.agents, { codex: version }, now).codex;
    expect(match()).toEqual(record);
    expect(match("v1", denied + 7 * day + 1)).toBeUndefined();
    expect(match("v1", denied - 1)).toBeUndefined();
    expect(match("v2")).toBeUndefined();
    for (const version of [null, "unknown"]) {
      expect(match(version)).toBeUndefined();
      ingest("first", version);
      expect(saved().codex).toEqual(record);
    }
    session("replacement", time);
    ingest("replacement", "v1");
    expect(saved().codex).toEqual(record);
    ingest("replacement", null, "unknown");
    ingest("replacement", "v1");
    expect(saved()).toEqual({ claude: peer });
    expect(match()).toBeUndefined();

    // After a clock rollback a failed probe must retire even a future-dated pass.
    const failedAt = time;
    const future = { ...record, verifiedAt: at(failedAt + 30_000) };
    writeFileSync(file, JSON.stringify({ codex: future, claude: peer }));
    expect(match("v1", failedAt)).toBeUndefined();
    expect(match("v1", failedAt + 31_000)).toEqual(future);
    ingest("replacement", "v1", "executed");
    expect(saved()).toEqual({ claude: peer });
    expect(match("v1", failedAt + 31_000)).toBeUndefined();

    const valid = JSON.stringify({ codex: record });
    writeFileSync(file, "{");
    expect(match()).toBeUndefined();
    writeFileSync(file, valid.padEnd(16 * 1024 + 1));
    expect(match()).toBeUndefined();
    const target = join(paths.coordRoot, "target");
    writeFileSync(target, valid);
    rmSync(file);
    symlinkSync(target, file);
    expect(match()).toBeUndefined();
    rmSync(file);
    writeFileSync(file, valid);
    const shim = join(clone, ".coord/bin/git");
    chmodSync(shim, 0o644);
    expect(match()).toBeUndefined();
    chmodSync(shim, 0o755);
    writeFileSync(shim, "other policy");
    expect(match()).toBeUndefined();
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

  it("enforces Copilot preToolUse payloads (string and object toolArgs), fails closed on malformed args, blocks protected writes, and corroborates probe", () => {
    const dir = temporary();
    const clone = join(dir.workspaceRoot, "app-copilot");
    const coordRoot = join(dir.workspaceRoot, "coord-runtime");
    const completesRoot = join(dir.workspaceRoot, "completes");
    mkdirSync(clone, { recursive: true });
    mkdirSync(coordRoot, { recursive: true });
    mkdirSync(completesRoot, { recursive: true });
    const configPath = join(coordRoot, "config.json");
    writeFileSync(configPath, JSON.stringify({
      project: "app",
      origin: "https://github.com/example/app.git",
      agents: [{ id: "copilot", root: clone, launcher: "start-copilot.sh" }],
      branch: "issue-{issue}/{agent}",
      checks: [],
      completesRoot
    }));
    git(clone, "init", "-q");
    addConfig(clone, {
      "consensus.agentId": "copilot",
      "coord.workspaceConfig": configPath,
      "coord.completesRoot": completesRoot
    });
    writeGitWrapper({ installRoot: repoRoot, clone, options: effectOptions(() => undefined, false) });
    syncAgentLifecycleHooks({
      clone,
      agent: "copilot",
      cliEntry: join(repoRoot, "dist/main.js"),
      options: effectOptions(() => undefined, false)
    });
    const policy = containmentPolicy(clone, "copilot");
    expect(policy?.binding).toMatch(/^[a-f0-9]{64}$/);

    const paths = issueRuntimePaths(coordRoot, 42, completesRoot);
    createIssueRuntime(paths, ["copilot"]);
    initializeOperationalState(paths, {
      issue: 42,
      issueSessionId: `issue-42:${"a".repeat(40)}`,
      baselineSha: "a".repeat(40),
      profile: "solo",
      originalRoster: ["copilot"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin: "https://github.com/example/app.git",
      coordRoot,
      configPath,
      agents: [{ id: "copilot", root: clone, launcher: "start-copilot.sh", delivery: "both", model: "gpt-5.4" }],
      checks: [],
      workflowCriticalPrefixes: [],
      workflowCriticalFiles: [],
      pollIntervalMs: 1000
    });
    mkdirSync(join(paths.issueRoot, "agents/copilot/responses"), { recursive: true });
    mkdirSync(join(paths.issueRoot, "inputs"), { recursive: true });
    writeFileSync(join(paths.issueRoot, "agents/copilot/action.md"), "## Bound input files\n");
    const env: NodeJS.ProcessEnv = { ...process.env, COORD_ISSUE: "42" };
    delete env.COORD_GIT_DELEGATE;

    // JSON-string toolArgs: blocked git status returns top-level permissionDecision: deny.
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: JSON.stringify({ command: "git status --porcelain" }) }
    })).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("git status") });

    // Object toolArgs: blocked git diff and pinned git show return deny; allowed command returns {}.
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "git diff" } }
    })).toMatchObject({ permissionDecision: "deny" });
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: `git show ${"a".repeat(40)}:plan.md` } }
    })).toMatchObject({ permissionDecision: "deny" });
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "git log -1" } }
    })).toEqual({});

    // Malformed / unparseable toolArgs fails closed.
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: "{broken json" }
    })).toMatchObject({ permissionDecision: "deny" });

    // Defense-in-depth shell write denial on protected coordinator & enforcement paths, while allowing reads & own writes.
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: `echo bad > ${join(paths.issueRoot, "inputs/plan.md")}` } }
    })).toMatchObject({ permissionDecision: "deny" });
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "echo bad > start-copilot.sh" } }
    })).toMatchObject({ permissionDecision: "deny" });
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "cd .coord/bin && rm git" } }
    })).toMatchObject({ permissionDecision: "deny" });
    // Moving, renaming, or removing enforcement paths directly or through ancestor directories is denied.
    for (const cmd of [
      "mv .coord .coord.bak",
      "mv .coord/bin/git /tmp/git.bak",
      "mv start-copilot.sh start-copilot.sh.bak",
      "mv .github/copilot/settings.local.json .github/copilot/settings.local.json.bak",
      "mv .github/copilot .github/copilot.bak",
      "mv .git/hooks .git/hooks.bak",
      "mv .git .git.bak",
      "rm -rf .coord",
      "rm -rf .github",
      "rm -rf .github/copilot",
      "cp /tmp/start-copilot.sh ."
    ]) {
      expect(guardShellRequest({
        vendor: "copilot",
        clone,
        env,
        raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: cmd } }
      }), cmd).toMatchObject({ permissionDecision: "deny" });
    }
    // Legitimate edits inside non-protected subdirectories of .github or ordinary clone paths stay allowed.
    for (const cmd of [
      "echo ok > .github/workflows/ci.yml",
      "mv src/a.ts src/b.ts",
      "rm -rf dist"
    ]) {
      expect(guardShellRequest({
        vendor: "copilot",
        clone,
        env,
        raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: cmd } }
      }), cmd).toEqual({});
    }
    // Custom configured launcher filename is protected as well.
    const customStart = JSON.parse(readFileSync(paths.start, "utf8")) as { agents: Array<{ id: string; launcher: string }> };
    const savedStartRaw = readFileSync(paths.start, "utf8");
    customStart.agents[0]!.launcher = "custom-copilot.sh";
    writeFileSync(paths.start, JSON.stringify(customStart, null, 2));
    try {
      expect(guardShellRequest({
        vendor: "copilot",
        clone,
        env,
        raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "mv custom-copilot.sh custom-copilot.sh.bak" } }
      })).toMatchObject({ permissionDecision: "deny" });
      expect(guardShellRequest({
        vendor: "copilot",
        clone,
        env,
        raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "echo bad > custom-copilot.sh" } }
      })).toMatchObject({ permissionDecision: "deny" });
    } finally {
      writeFileSync(paths.start, savedStartRaw);
    }
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: `cp ${join(paths.issueRoot, "inputs/plan.md")} ./notes.md` } }
    })).toEqual({});
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: `cat ${join(paths.issueRoot, "agents/copilot/action.md")}` } }
    })).toEqual({});
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: `echo ok > ${join(paths.issueRoot, "agents/copilot/responses/r.json")}` } }
    })).toEqual({});
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: { command: "echo ok > src-file.txt" } }
    })).toEqual({});

    // Probe corroboration works when sessionId matches hookDenial.
    const lifecyclePath = paths.agentLifecycle;
    writeFileSync(lifecyclePath, JSON.stringify({
      formatVersion: 1,
      stateRevision: 1,
      updatedAt: "2026-09-22T12:00:00.000Z",
      agents: {
        copilot: {
          action: null,
          sessionId: "cop-1",
          retiredSessionIds: [],
          freshSession: true,
          ready: null,
          idleEvidence: { readyAt: null, turnEndedAt: null },
          toolActivity: { sequence: 0, pending: 0, at: null },
          health: "healthy",
          degradedCause: null,
          lastEvent: "sessionStart",
          lastEventAt: "2026-09-22T12:00:00.000Z",
          hookReceipt: null,
          lastFailure: null,
          claudeRateLimits: null,
          containment: null,
          updatedAt: "2026-09-22T12:00:00.000Z"
        }
      }
    }));
    // Trigger probe denial with active lifecycle session so hookDenial is recorded.
    expect(guardShellRequest({
      vendor: "copilot",
      clone,
      env,
      raw: { sessionId: "cop-1", cwd: clone, toolName: "bash", toolArgs: JSON.stringify({ command: "git status --porcelain" }) }
    })).toMatchObject({ permissionDecision: "deny" });
    const probed = recordContainmentProbe({
      clone,
      env,
      issue: 42,
      resolvedGit: join(clone, ".coord/bin/git"),
      toolResult: "hook-denied",
      vendorVersion: "1.0.129"
    });
    expect(probed).toMatchObject({ hook: "active", shim: "unverified", pending: true });
  });
});
