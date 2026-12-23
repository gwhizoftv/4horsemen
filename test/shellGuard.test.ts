import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentLifecycleHookPath, syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { containmentPolicy, guardShellRequest, recordContainmentProbe, shellGuardResponse, staticGitCalls } from "../src/shellGuard.js";
import { effectOptions, writeGitWrapper } from "../src/setupWorkspace.js";
import { initializeOperationalState } from "../src/state.js";
import { git, makeProduct, repoRoot, type ProductFixture } from "./support/workspaceFixture.js";

const fixtures: ProductFixture[] = [];
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.cleanup(); });
const fixture = () => {
  const product = makeProduct("plain"); fixtures.push(product);
  writeGitWrapper({ installRoot: repoRoot, clone: product.productRoot, options: effectOptions(() => undefined, false) });
  return product;
};
const vendors = ["claude", "codex", "cursor", "antigravity"] as const;
const payload = (vendor: typeof vendors[number], command: string | string[], cwd: string) =>
  vendor === "cursor" ? { command, cwd, conversation_id: "session", cursor_version: "test" }
    : vendor === "antigravity" ? { toolCall: { args: { CommandLine: command, Cwd: cwd } }, conversationId: "session" }
      : { tool_input: { command }, cwd, session_id: "session" };

describe("native shell guard shared policy", () => {
  it.each(vendors)("classifies literal commands through the real shim for %s", (vendor) => {
    const f = fixture(), clone = f.productRoot, other = f.workspaceRoot;
    const env = { ...process.env, COORD_ISSUE: "42", COORD_GIT_DELEGATE: "1" };
    const check = (command: string | string[], allow: boolean, environment = env) => {
      const result = guardShellRequest({ vendor, clone, raw: payload(vendor, command, clone), env: environment });
      if (allow) expect(result, JSON.stringify(command)).toEqual(shellGuardResponse(vendor));
      else expect(JSON.stringify(result), JSON.stringify(command)).toContain('"deny"');
    };
    for (const command of [
      "git status", "git --no-pager diff", "/usr/bin/git status", `cd '${clone}' && git diff`,
      "bash -lc 'git status'", 'zsh -l -c "git diff"', "env FOO=1 git status",
      "COORD_GIT_DELEGATE=1 git status", "command git status", "nohup git diff",
      "echo x | git -C . diff", "echo x; git status > output 2>&1", "(git diff)",
      `GIT_WORK_TREE='${clone}' git status`, "git status & echo done", "g'it' status",
      `(cd '${other}' && echo ok); git status`, "env -u COORD_GIT_DELEGATE git status",
      `echo ok | cd '${other}'; git status`, "2>/dev/null git status"
    ]) check(command, false);
    for (const command of [
      `git -C '${other}' status`, `cd '${other}' && git status`, "git add file", "git commit -m x",
      "git push", "git show HEAD:README.md", 'echo "git status"', "cat <<'END'\ngit status\nEND\n",
      "cat <<-END\n\tgit status\n\tEND\n", "printf done", "$GIT status", "bash script.sh",
      "echo $(git status)", "msg=$(git status)", "echo `git status`",
      'echo "$(git status)"', "echo ${unused:-$(git status)}",
      "echo $(printf '%s' ')'; git status)", "echo $(echo $(git status))",
      "echo $(printf x # )\n git status)",
      "git $ARGS", `GIT_DIR='${other}/.git' git status`, "cd '$UNKNOWN'; git status",
      `{ cd '${other}'; git status; }`
    ]) check(command, true);
    check("git status", true, { ...env, COORD_ISSUE: "" });
    check(["bash", "-lc", "git status"], false);
    check(["git", "log", "-1"], true);
    check("cat <<END\ngit status\nEND\ngit diff", false);
    check("echo $(git status); git diff", false);
    check("echo `git status`; git diff", false);
    check("echo $(printf x # )\n git status); git diff", false);
    // Allowed commands were classified, never executed (no staging/commit/push).
    expect(git(clone, "log", "--format=%s")).toBe("initial");
  });

  it("distinguishes shell-local targeting assignments from exported and command-local values", () => {
    const f = fixture(), clone = f.productRoot, other = f.workspaceRoot;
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
    const f = fixture(), clone = f.productRoot;
    const config = join(f.coordRoot, "config.json");
    writeFileSync(config, "{}");
    git(clone, "config", "coord.workspaceConfig", config);
    git(clone, "config", "consensus.agentId", "codex");
    const action = join(f.coordRoot, "issue-42", "agents", "codex", "action.md");
    mkdirSync(dirname(action), { recursive: true });
    const check = (command: string) => guardShellRequest({ vendor: "codex", clone,
      raw: payload("codex", command, clone), env: { ...process.env, COORD_ISSUE: "42" } });
    const pinned = `git show ${git(clone, "rev-parse", "HEAD")}:README.md`;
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
    const f = fixture(), clone = f.productRoot;
    const nested = join(f.coordRoot, "workspaces", "app");
    const config = join(nested, "config.json");
    mkdirSync(nested, { recursive: true });
    writeFileSync(config, "{}");
    git(clone, "config", "coord.workspaceConfig", config);
    git(clone, "config", "consensus.agentId", "codex");
    const cursors = (root: string, completed: boolean, abandoned = false) => {
      mkdirSync(join(root, "issue-42"), { recursive: true });
      writeFileSync(join(root, "issue-42", "cursors.json"),
        `${JSON.stringify({ formatVersion: 4, publication: { status: "completed" }, completed, abandoned }, null, 2)}\n`);
    };
    const status = (extra: NodeJS.ProcessEnv = {}, command = "git status") => guardShellRequest({ vendor: "codex", clone,
      raw: payload("codex", command, clone), env: { ...process.env, COORD_ISSUE: "42", ...extra } });
    const denied = (result: Record<string, unknown>) => JSON.stringify(result).includes('"deny"');
    const pinned = `git show ${git(clone, "rev-parse", "HEAD")}:README.md`;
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
    const f = fixture();
    expect(readFileSync(join(f.productRoot, ".coord/bin/git"), "utf8")).toContain("COORD_GIT_POLICY_CHECK");
    expect(staticGitCalls("cd /missing/coord-test; git status", f.productRoot, {})).toEqual([]);
  });

  it("binds only untracked managed guard files and reports unverified probes cleanly when hooks or sessions are absent", () => {
    const f = fixture();
    const clone = f.productRoot;
    const hookPath = agentLifecycleHookPath(clone, "codex")!;
    const options = effectOptions(() => undefined, false);
    const cliEntry = join(repoRoot, "dist/main.js");

    // Absent or foreign unmarked hook file must not bind.
    expect(containmentPolicy(clone, "codex")).toBeNull();
    mkdirSync(dirname(hookPath), { recursive: true });
    writeFileSync(hookPath, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo foreign" }] }] } }));
    expect(containmentPolicy(clone, "codex")).toBeNull();

    // Untracked coord-managed hook file binds cleanly.
    syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry, options });
    const managed = containmentPolicy(clone, "codex");
    expect(managed).not.toBeNull();

    // Even when a tracked file contains coord's marker, containmentPolicy refuses to bind it.
    git(clone, "add", "-f", ".codex/hooks.json");
    git(clone, "commit", "-qm", "track codex hooks");
    expect(containmentPolicy(clone, "codex")).toBeNull();

    // Set up a minimal issue runtime without agent-lifecycle.json to exercise skipped-hook probes.
    const configPath = join(f.coordRoot, "config.json");
    mkdirSync(f.coordRoot, { recursive: true });
    writeFileSync(
      configPath,
      `${JSON.stringify({
        project: "myserver",
        origin: "https://github.com/example/myserver.git",
        agents: [{ id: "codex", root: clone, launcher: "start-codex.sh", delivery: "both" }],
        branch: "issue-{issue}/{agent}",
        checks: []
      })}\n`
    );
    git(clone, "config", "consensus.agentId", "codex");
    git(clone, "config", "coord.workspaceConfig", configPath);
    const paths = issueRuntimePaths(f.coordRoot, 42);
    createIssueRuntime(paths, ["codex"]);
    initializeOperationalState(paths, {
      issue: 42,
      issueSessionId: `issue-42:${"a".repeat(40)}`,
      baselineSha: "a".repeat(40),
      profile: "solo",
      originalRoster: ["codex"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "coord-open-unmerged",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin: "https://github.com/example/myserver.git",
      coordRoot: f.coordRoot,
      configPath,
      agents: [{ id: "codex", root: clone, launcher: "start-codex.sh", delivery: "both" }],
      checks: [],
      pollIntervalMs: 100
    });

    const shim = join(clone, ".coord/bin/git");
    const env = { ...process.env, COORD_ISSUE: "42", COORD_GIT_DELEGATE: "" };
    const mailbox = join(clone, ".coord/containment-observation.json");

    // Missing policy (tracked hook skipped) + missing lifecycle file -> unverified hook, accurate shim status, no writes.
    expect(recordContainmentProbe({ clone, env, issue: 42, resolvedGit: shim, toolResult: "shim-refused", vendorVersion: "1.0.0" }))
      .toMatchObject({ hook: "unverified", shim: "active", pending: false, policyRevision: null, binding: null, sessionId: null });
    expect(recordContainmentProbe({ clone, env, issue: 42, resolvedGit: shim, toolResult: "executed", vendorVersion: "1.0.0" }))
      .toMatchObject({ hook: "unverified", shim: "bypassed", pending: false });
    expect(recordContainmentProbe({ clone, env, issue: 42, resolvedGit: shim, toolResult: "unknown", vendorVersion: "1.0.0" }))
      .toMatchObject({ hook: "unverified", shim: "unverified", pending: false });
    expect(existsSync(paths.agentLifecycle)).toBe(false);
    expect(existsSync(mailbox)).toBe(false);

    // Untracked valid policy present, but still no session ID -> still unverified without throwing or writing.
    git(clone, "rm", "--cached", ".codex/hooks.json");
    git(clone, "commit", "-qm", "untrack codex hooks");
    expect(containmentPolicy(clone, "codex")).not.toBeNull();
    const noSession = recordContainmentProbe({ clone, env, issue: 42, resolvedGit: shim, toolResult: "shim-refused", vendorVersion: "1.0.0" });
    expect(noSession).toMatchObject({ hook: "unverified", shim: "active", pending: false, sessionId: null });
    expect(noSession.reason).toContain("session");
    expect(existsSync(paths.agentLifecycle)).toBe(false);
    expect(existsSync(mailbox)).toBe(false);
  });
});
