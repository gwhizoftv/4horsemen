import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { initializeOperationalState } from "../src/state.js";
import { containmentPolicy, recordContainmentProbe, guardShellRequest, shellGuardResponse, staticGitCalls } from "../src/shellGuard.js";
import { effectOptions, writeGitWrapper } from "../src/setupWorkspace.js";
import { git, makeGitRepo, makeLocalProduct, makeTempDirectory, repoRoot } from "./support/workspaceFixture.js";

const fixtures: Array<{ cleanup: () => void }> = [];
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.cleanup(); });
const fixture = () => {
  const product = makeLocalProduct("plain"); fixtures.push(product);
  writeGitWrapper({ installRoot: repoRoot, clone: product.productRoot, options: effectOptions(() => undefined, false) });
  return product;
};
const worktreeFixture = () => {
  const repo = makeGitRepo(); fixtures.push(repo);
  writeGitWrapper({ installRoot: repoRoot, clone: repo.productRoot, options: effectOptions(() => undefined, false) });
  return repo;
};
const vendors = ["claude", "codex", "cursor", "antigravity", "grok"] as const;
const payload = (vendor: typeof vendors[number], command: string | string[], cwd: string) =>
  vendor === "cursor" ? { command, cwd, conversation_id: "session", cursor_version: "test" }
    : vendor === "antigravity" ? { toolCall: { args: { CommandLine: command, Cwd: cwd } }, conversationId: "session" }
      : { tool_input: { command }, cwd, session_id: "session" };

describe("native shell guard shared policy", () => {
  it("binds only untracked managed shell guards", () => {
    const { productRoot: clone } = worktreeFixture();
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

  it("reports the observed shim without creating lifecycle state or an unbound probe", () => {
    const { productRoot: clone, coordRoot, workspaceRoot } = worktreeFixture();
    const origin = "https://github.com/example/fixture.git";
    const configPath = join(coordRoot, "config.json");
    const agents = [{ id: "codex", root: clone, launcher: "start-codex.sh", delivery: "pull" as const }];
    const branch = "issue-{issue}/{agent}";
    const shared = { agents, origin, profile: "solo" as const, baseBranch: "main", maxRevisionRounds: 3 as const,
      prPolicy: "owner-only" as const, checks: [{ name: "check", argv: ["true"] }], pollIntervalMs: 100 };
    writeFileSync(configPath, JSON.stringify({ ...shared, branch, project: "fixture", digestPaths: [] }));
    git(clone, "config", "consensus.agentId", "codex");
    git(clone, "config", "coord.workspaceConfig", configPath);
    const paths = issueRuntimePaths(coordRoot, 1, join(workspaceRoot, "completes"));
    createIssueRuntime(paths, ["codex"]);
    initializeOperationalState(paths, {
      ...shared, configPath, coordRoot, branchTemplate: branch, issue: 1, originalRoster: ["codex"],
      issueSessionId: `issue-1:${"a".repeat(40)}`, baselineSha: "a".repeat(40), trustedSourceCommit: "a".repeat(40),
      automationDigest: "b".repeat(64), automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }]
    });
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
    const f = worktreeFixture(), clone = f.productRoot, other = f.workspaceRoot;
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
    const dir = makeTempDirectory("coord-shell-guard-");
    fixtures.push(dir);
    writeGitWrapper({ installRoot: repoRoot, clone: dir.root, options: effectOptions(() => undefined, false) });
    expect(readFileSync(join(dir.root, ".coord/bin/git"), "utf8")).toContain("COORD_GIT_POLICY_CHECK");
    expect(staticGitCalls("cd /missing/coord-test; git status", dir.root, {})).toEqual([]);
  });
});
