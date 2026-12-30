import { execFileSync } from "node:child_process";
import { runVerifyPhase } from "../src/hookPolicy.js";
import { chmodSync, rmSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliRunLoop } from "../src/cli.js";
import { hermeticGitEnv } from "../src/mirror.js";
import { prepareDependencies } from "../src/dependencyInstall.js";
import { localConfigGet, readLocalConfig } from "../src/gitExec.js";
import { DEFAULT_AGENTS, logProjectPolicy, onboard, savedGitHubAccount, uninstall } from "../src/install.js";
import { issueRuntimePaths } from "../src/paths.js";
import { proposeToolchainPolicy, resolveProjectChecks } from "../src/projectChecks.js";
import { agentCloneDirectory, clearCloneIdentity, configureCloneIdentity, resolveRealGit } from "../src/setupWorkspace.js";
import { readConfig, readCursorsState, readStartState, workspaceDeclarationSchema } from "../src/state.js";
import { nestedConfigPath, OWNER_WORKSPACE_CONFIG_KEY, recordOwnerWorkspace } from "../src/workspace.js";
import { addConfig, configuredWorkspace, recordedEffects } from "./support/installFixture.js";
import {
  ensureBuilt,
  git,
  makeProduct,
  makeGitRepo,
  makeTempDirectory,
  makeLocalProduct,
  seedTrackingRef,
  repoRoot,
  silence,
  writeDeclaration,
  type LocalProduct,
  type TempDirectory
} from "./support/workspaceFixture.js";

const products: TempDirectory[] = [];
afterEach(() => {
  for (const product of products.splice(0)) product.cleanup();
});

const addChecks = (fixture: LocalProduct, files: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "fixture", scripts: { "check:fast": "true", check: "true" } }, null, 2)}\n`,
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n"
}): void => {
  products.push(fixture);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(fixture.productRoot, path)), { recursive: true });
    writeFileSync(join(fixture.productRoot, path), contents);
  }
  git(fixture.productRoot, "add", "-f", "--", ...Object.keys(files));
  git(fixture.productRoot, "commit", "-qm", "add checks");
};

const product = (name = "myserver", files?: Record<string, string>) => {
  ensureBuilt();
  const fixture = makeLocalProduct("plain", name);
  addChecks(fixture, files);
  return seedTrackingRef(fixture, `https://github.com/acme/${name}.git`);
};

const fakeLoop = (paths: ReturnType<typeof issueRuntimePaths>): CliRunLoop => ({
  initializeEffects: async () => undefined,
  runTick: async () => readCursorsState(paths),
  run: async () => undefined
});

const runner = async (argv: readonly string[]) => {
  if (argv[3] === "coord-agent-maintenance" && argv[5] === "grok") {
    return { exitCode: 0, stdout: "grok 2.0.25 (public 1.0.116) [unified]\n", stderr: "" };
  }
  if (argv[0] === "gh" && argv[1] === "api") {
    return { exitCode: 0, stdout: JSON.stringify({ default_branch: "main" }), stderr: "" };
  }
  if (argv[0] === "gh") {
    const issue = Number(argv[3]);
    const repository = argv[5] ?? "acme/myserver";
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        number: issue,
        title: `Issue ${issue}`,
        body: "Fixture body",
        url: `https://github.com/${repository}/issues/${issue}`
      }),
      stderr: ""
    };
  }
  if (argv.includes("ls-remote")) return { exitCode: 0, stdout: `${"a".repeat(40)}\trefs/heads/main\n`, stderr: "" };
  if (argv.includes("rev-parse")) return { exitCode: 0, stdout: `${"b".repeat(40)}\n`, stderr: "" };
  return { exitCode: 1, stdout: "", stderr: `unexpected command ${argv.join(" ")}` };
};

describe("coord onboard", () => {
  const localRunner = (fixture: LocalProduct) => async (argv: readonly string[]) => {
    if (argv[1] === "auth") return { exitCode: 1, stdout: "", stderr: "no account" };
    if (argv.includes("ls-remote")) return { exitCode: 0, stdout: git(fixture.productRoot, "rev-parse", "HEAD"), stderr: "" };
    return runner(argv);
  };

  it("reviews the root project from a subdirectory and resets replaced verification before validation", async () => {
    const f = product("canonical", { "client/pnpm-lock.yaml": "nested" });
    const verify = { precommit: [], prepush: [] };
    const declaration = writeDeclaration(f.workspaceRoot, {
      checks: [], verify,
      verification: { mode: "coordinator", coordinated: verify,
        candidate: { checks: [{ name: "install", argv: ["true"] }], covers: {} } }
    });
    const args = (path: string) => ["onboard", path, "--agents", "claude", "--profile", "solo"];
    const { log } = silence();
    const options = { home: null, processRunner: localRunner(f), io: { cwd: f.productRoot, stdout: log, stderr: log } };
    expect(await runCli([...args(f.productRoot), "--declare", declaration], options)).toBe(0);
    const answers = ["true", "", "true setup", "client", ""];
    expect(await runCli(args("client"), { ...options, ask: async () => answers.shift() ?? null,
      choose: async (question, choices) => {
        if (question.includes("GitHub")) return null;
        if (question.includes("prepare dependencies")) expect(choices).not.toContainEqual(expect.stringContaining("pnpm"));
        return choices.find(choice => ["Change settings", "Enter another build or test command", "Before opening a pull request",
          "Enter a command and folder", "Approve"].includes(choice)) ?? null;
      } })).toBe(0);
    expect(answers).toEqual([]);
    expect(existsSync(join(f.workspaceRoot, "coord-runtime/workspaces"))).toBe(false);
    const saved = readConfig(join(f.workspaceRoot, "coord-runtime/config.json"));
    expect(saved.verification).toBeUndefined();
    expect(saved.checks).toEqual([{ name: "install", argv: ["true", "setup"], installCwd: "client" },
      { name: "check-1", argv: ["true"] }]);
  });

  it("suggests the pinned nvm install when dependency setup cannot select Node", async () => {
    const f = product("unavailable", { "pnpm-lock.yaml": "first", "package.json": "{}", ".nvmrc": "99.99.99" });
    const output: string[] = [];
    vi.stubEnv("NVM_DIR", f.workspaceRoot);
    try {
      const declaration = writeDeclaration(f.workspaceRoot, { checks: [{ name: "test", argv: ["true"] }], verify: { precommit: [], prepush: [] } });
      const code = await runCli(["onboard", f.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declaration], {
        home: null, processRunner: localRunner(f), ask: async () => null,
        choose: async (question, choices) => question.includes("GitHub") ? null : choices[0],
        io: { cwd: f.productRoot, stdout: s => output.push(s), stderr: s => output.push(s) }
      });
      expect(code).not.toBe(0);
      expect(output.join("")).toContain("nvm install 99.99.99");
    } finally { vi.unstubAllEnvs(); }
  });

  it("prepares dependencies on approval and before a fresh start, but never for a started issue", async () => {
    const f = product("myserver", { "pnpm-lock.yaml": "first", "package.json": "{}", ".nvmrc": "18.1.0" });
    const clone = agentCloneDirectory(f.workspaceRoot, "myserver", "claude");
    const bin = join(f.workspaceRoot, "bin"), old = join(f.workspaceRoot, "old");
    mkdirSync(bin);
    mkdirSync(old);
    writeFileSync(join(old, "node"), "#!/bin/sh\necho v14.0.0\n", { mode: 0o755 });
    writeFileSync(join(bin, "node"), "#!/bin/sh\necho v18.1.0\n", { mode: 0o755 });
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh
set -e
echo "$PWD $* $(node --version)" >> "$PWD/../calls"
test -z "$INSTALL_FAILS"
mkdir -p node_modules
touch node_modules/ready .pnp.cjs
`, { mode: 0o755 });
    const calls = () => readFileSync(join(f.workspaceRoot, "calls"), "utf8").trim().split("\n");
    const check = { name: "test", argv: ["test", "-f", "node_modules/ready"] };
    const declaration = writeDeclaration(f.workspaceRoot, { checks: [check], verify: { precommit: [check], prepush: [] } });
    const args = ["onboard", f.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declaration];
    const { log } = silence();
    const options = { home: null, processRunner: localRunner(f), io: { stdout: log, stderr: log, cwd: f.productRoot }, makeRunLoop: fakeLoop };
    const configPath = join(f.workspaceRoot, "coord-runtime/config.json");
    let approvals = 0;
    vi.stubEnv("NVM_DIR", bin);
    writeFileSync(join(bin, "nvm.sh"), 'nvm() { test "$1" = use; }\n');
    vi.stubEnv("PATH", [old, bin, process.env.PATH].join(":"));
    try {
      expect(await runCli(args, { ...options, ask: async () => null, choose: async () => null })).not.toBe(0);
      expect([configPath, clone].map((path) => existsSync(path))).toEqual([false, false]);
      expect(await runCli(args, { ...options, ask: async () => null, choose: async (question, choices) => {
        if (question.includes("GitHub")) return null;
        expect(choices[0]).toContain('["pnpm","install","--frozen-lockfile"]');
        approvals++;
        return choices[0]!;
      } })).toBe(0);
      expect(approvals).toBe(1);
      expect(calls()).toEqual([clone + " install --frozen-lockfile v18.1.0"]);
      expect(existsSync(join(f.productRoot, "node_modules"))).toBe(false);
      git(clone, "remote", "set-url", "origin", f.productRoot);
      expect(git(clone, "status", "--porcelain")).toBe("");
      expect(runVerifyPhase({ clone, config: readConfig(configPath), phase: "precommit", log }).ok).toBe(true);

      // Unfinished work stops the start before anything is installed.
      const note = join(clone, "owner.txt");
      writeFileSync(note, "pending");
      expect(await runCli(["21"], options)).not.toBe(0);
      expect(readFileSync(note, "utf8")).toBe("pending");
      rmSync(note);
      rmSync(join(clone, "node_modules"), { recursive: true });
      const paths = issueRuntimePaths(dirname(configPath), 21);
      vi.stubEnv("INSTALL_FAILS", "1");
      expect(await runCli(["21"], options)).not.toBe(0);
      expect(existsSync(paths.issueRoot)).toBe(false);
      vi.stubEnv("INSTALL_FAILS", "");
      expect(await runCli(["21"], options)).toBe(0);
      expect(calls()).toEqual(Array(3).fill(calls()[0]));
      const frozen = readStartState(paths);
      expect(frozen.dependencyInstall).toEqual({ argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." });
      expect(frozen.checks).toEqual([{ name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "." }, check]);
      rmSync(join(clone, ".pnp.cjs"));
      expect(await runCli(["21"], options)).toBe(0);
      expect(calls()).toHaveLength(3);

      // Withdrawing the approval keeps what is installed and stops installing.
      writeDeclaration(f.workspaceRoot, { dependencyInstall: null });
      expect(await runCli(args, options)).toBe(0);
      expect(readConfig(configPath)).toMatchObject({ dependencyInstall: null, checks: [check] });
      expect(await runCli(["25"], options)).toBe(0);
      expect(readStartState(issueRuntimePaths(dirname(configPath), 25)).checks).toEqual([check]);
      expect(calls()).toHaveLength(3);
      expect(existsSync(join(clone, "node_modules/ready"))).toBe(true);
      expect(git(f.productRoot, "status", "--porcelain")).toBe("");
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);

  it("installs in a nested folder only when stale, retries partial failures and protects tracked work", () => {
    const f = makeLocalProduct("plain", "nested"), clone = f.productRoot;
    addChecks(f, {
      ".gitignore": "client/vendor/\n", "client/.nvmrc": process.version,
      "client/setup": `#!/bin/sh
set -e
node --version >> ../../calls
mkdir -p vendor
touch vendor/partial
case "$INSTALL_TEST" in
  fail) node -e 'console.log("x".repeat(1100000))'; printf '\\033[31mlast-diagnostic\\033[0m\\n' >&2; exit 9 ;;
  mutate*) echo changed > ../README.md; echo new > generated.txt; git add ../README.md generated.txt
    echo intent > intent.txt; git add -N intent.txt
    echo dirty >> .nvmrc; exit "\${INSTALL_TEST#mutate}" ;;
esac
`
    });
    chmodSync(join(clone, "client/setup"), 0o755);
    git(clone, "commit", "-qam", "make setup executable");
    const effects = recordedEffects();
    const prepare = () => prepareDependencies({ argv: ["./setup"], cwd: "client", outputPath: "vendor" }, [{ agent: "claude", clone }], effects);
    const calls = () => readFileSync(join(f.workspaceRoot, "calls"), "utf8").trim().split("\n");
    const vendor = join(clone, "client/vendor"), readme = join(clone, "README.md"), pin = join(clone, "client/.nvmrc");
    const ambient = join(f.workspaceRoot, "ambient");
    mkdirSync(ambient);
    writeFileSync(join(ambient, "node"), "#!/bin/sh\necho v14.0.0\n", { mode: 0o755 });
    vi.stubEnv("PATH", ambient + ":" + process.env.PATH);
    try {
      prepare();
      prepare();
      expect(calls()).toEqual([process.version]);
      expect(effects.lines.join("")).toContain("skipped (up to date)");
      writeFileSync(pin, process.version + "\n");
      git(clone, "commit", "-qam", "adjust pin file");
      prepare();
      expect(calls()).toHaveLength(2);

      rmSync(vendor, { recursive: true });
      vi.stubEnv("INSTALL_TEST", "fail");
      let failure = "";
      try { prepare(); } catch (error) { failure = String(error); }
      expect(failure).toContain(clone);
      expect(failure).toContain("last-diagnostic");
      expect(failure).not.toMatch(/\[(31|0)m/);
      expect(failure.length).toBeLessThan(16000);
      expect(existsSync(join(vendor, "partial"))).toBe(true);
      vi.stubEnv("INSTALL_TEST", "");
      prepare();
      expect(calls()).toHaveLength(4);

      const original = readFileSync(readme);
      rmSync(vendor, { recursive: true });
      for (const mode of ["mutate0", "mutate1"]) {
        vi.stubEnv("INSTALL_TEST", mode);
        expect(prepare).toThrow(/modified tracked files/);
        expect(readFileSync(readme)).toEqual(original);
        expect(readFileSync(pin, "utf8")).toBe(process.version + "\n");
        expect(git(clone, "status", "--porcelain")).toBe("?? client/generated.txt\n?? client/intent.txt");
        expect(readFileSync(join(clone, "client/generated.txt"), "utf8")).toBe("new\n");
        expect(readFileSync(join(clone, "client/intent.txt"), "utf8")).toBe("intent\n");
        rmSync(join(clone, "client/generated.txt"));
        rmSync(join(clone, "client/intent.txt"));
      }
      writeFileSync(readme, "work");
      expect(prepare).toThrow(/Commit or save tracked edits/);
      expect(readFileSync(readme, "utf8")).toBe("work");
      writeFileSync(readme, original);
      renameSync(join(clone, "client"), join(clone, "elsewhere"));
      symlinkSync("elsewhere", join(clone, "client"));
      expect(prepare).toThrow(/symlink/);
      expect(calls()).toHaveLength(6);
    } finally { vi.unstubAllEnvs(); }
  });

  it("reports the actual tracked alias at install and doctor while both commands succeed", async () => {
    const alias = ".Claude/Settings.Local.JSON";
    const f = product("myserver", { [alias]: "owner content\n" });
    const output: string[] = [];
    // Terminal refusing access is only a warning too, in onboard and in its own doctor.
    const terminalProfileHost = { installed: () => new Set<string>(), importProfile: () => ({ status: "skipped" as const, reason: "Automation denied" }) };
    const options = { home: null, processRunner: runner, terminalProfileHost, io: { stdout: (s: string) => output.push(s) } };
    const runtime = ["--coord-runtime", f.coordRoot];
    const declare = writeDeclaration(f.workspaceRoot, { checks: [], verify: { precommit: [], prepush: [] } });
    expect(await runCli(["onboard", f.productRoot, "--agents", "claude", "--profile", "solo",
      "--base-branch", "main", "--declare", declare, ...runtime], options)).toBe(0);
    expect(output.join("")).toContain(`Warning: claude: Git tracks ${alias}`);
    expect(output.join("")).toMatch(/Warning: .*Automation denied/);
    expect(localConfigGet(f.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(join(f.coordRoot, "config.json"));
    output.length = 0;
    expect(await runCli(["doctor", "--product", f.productRoot, ...runtime], options)).toBe(0);
    expect(output.join("")).toContain(alias);
    expect(output.join("")).toContain("Git hooks, action.md and coord next remain active");
  });

  it("authors agent commits as the verified GitHub user and leaves the owner's own identity alone", async () => {
    const fixture = product();
    const profile = { login: "gwhizofss", id: 155764113 };
    const email = "155764113+gwhizofss@users.noreply.github.com";
    const declare = writeDeclaration(fixture.workspaceRoot, { checks: [], verify: { precommit: [], prepush: [] } });
    const argv = ["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo",
      "--base-branch", "main", "--coord-runtime", fixture.coordRoot, "--declare", declare];
    const terminalProfileHost = { installed: vi.fn(() => new Set<string>()), importProfile: vi.fn(() => ({ status: "installed" as const })) };
    const options = { home: null, terminalProfileHost, io: { stdout: () => undefined }, processRunner: async (cmd: readonly string[]) => {
      if (cmd[1] === "auth") return { exitCode: 0, stdout: "test-token", stderr: "" };
      if (cmd[2] === "user") return { exitCode: 0, stdout: JSON.stringify(profile), stderr: "" };
      expect(cmd[2]).toBe("repos/acme/myserver");
      return { exitCode: 0, stdout: "acme/myserver", stderr: "" };
    } };
    expect(await runCli([...argv, "--github-account", "Gwhizofss", "--no-terminal-profiles"], options)).toBe(0);
    // Opting out covers onboard's own doctor too, so Terminal is never asked.
    expect(terminalProfileHost.installed).not.toHaveBeenCalled();
    const clone = agentCloneDirectory(fixture.workspaceRoot, "myserver", "claude");
    expect(localConfigGet(clone, "user.name")).toBe(profile.login);
    expect(localConfigGet(clone, "user.email")).toBe(email);
    git(clone, "checkout", "-qb", "claude/attribution");
    const checkCommit = () => {
      execFileSync("git", ["commit", "--allow-empty", "-qm", "Claude: check attribution"], { cwd: clone, env: hermeticGitEnv() });
      expect(git(clone, "log", "-1", "--format=%an|%ae|%cn|%ce")).toBe([profile.login, email, profile.login, email].join("|"));
    };
    checkCommit();
    expect(savedGitHubAccount(fixture.productRoot, fixture.coordRoot).account).toBe("Gwhizofss");
    expect(readLocalConfig(fixture.productRoot).get("user.name")).toBe("Fixture");
    expect(readLocalConfig(fixture.productRoot).get("user.email")).toBe("fixture@example.com");

    // The same clone, repaired as a later onboarding would.
    const effects = recordedEffects();
    const repair = () => configureCloneIdentity(clone, { agent: "claude", label: "Claude", baseBranch: "main", remoteName: "origin",
      installRoot: repoRoot, cliEntry: join(repoRoot, "dist/main.js"), workspaceConfig: join(fixture.coordRoot, "config.json"),
      completesRoot: join(fixture.coordRoot, "../completes"), githubAccount: "Gwhizofss", githubProfile: profile }, effects);
    git(clone, "config", "--local", "user.email", "stale@example.com");
    repair();
    expect(localConfigGet(clone, "user.email")).toBe(email);
    addConfig(clone, { "extensions.worktreeConfig": "true" });
    writeFileSync(join(clone, ".git/config.worktree"), "[user]\n\tname = Worktree Owner\n\temail = owner@example.com\n");
    repair();
    checkCommit();
    expect(localConfigGet(clone, "user.email")).toBeNull();
    clearCloneIdentity(clone, effects);
    const owner = readLocalConfig(clone, "--worktree");
    expect([owner.get("user.name"), owner.get("user.email")]).toEqual(["Worktree Owner", "owner@example.com"]);
  }, 30_000);

  it("discovers and refreshes a remote-tracking default without moving working branches", async () => {
    const fixture = product();
    const tip = git(fixture.productRoot, "rev-parse", "HEAD");
    git(fixture.productRoot, "checkout", "-qb", "feature/work");
    git(fixture.productRoot, "branch", "-d", "main");
    git(fixture.productRoot, "update-ref", "refs/remotes/origin/release/alpha", tip);
    git(fixture.productRoot, "update-ref", "refs/remotes/origin/release/beta", tip);
    let branch = "release/alpha";
    const argv = ["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo"];
    const dependencies = { home: null, io: { stdout: () => undefined }, processRunner: async (command: readonly string[]) => {
      expect(command).toEqual(["gh", "api", "repos/acme/myserver"]);
      return { exitCode: 0, stdout: JSON.stringify({ default_branch: branch }), stderr: "" };
    } };
    // Only the first run names the runtime; the second must keep the registered one.
    const runtime = join(fixture.workspaceRoot, "myserver-runtime");
    expect(await runCli([...argv, "--coord-runtime", runtime], dependencies)).toBe(0);
    const clone = agentCloneDirectory(fixture.workspaceRoot, "myserver", "claude");
    const configPath = join(runtime, "config.json");
    mkdirSync(join(runtime, "issue-7"));
    expect(readConfig(configPath).baseBranch).toBe("release/alpha");
    expect(localConfigGet(clone, "consensus.sharedBranch")).toBe("release/alpha");
    expect(git(clone, "branch", "--show-current")).toBe("release/alpha");
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
    expect(readFileSync(join(clone, "start-claude.sh"), "utf8")).toContain("shared: release/alpha");

    git(clone, "checkout", "-qb", "claude/work");
    writeFileSync(join(clone, "README.md"), "unfinished work\n");
    branch = "release/beta";
    expect(await runCli(argv, dependencies)).toBe(0);
    expect(readConfig(configPath).baseBranch).toBe("release/beta");
    expect(existsSync(join(fixture.workspaceRoot, "coord-runtime"))).toBe(false);
    expect(existsSync(join(runtime, "issue-7"))).toBe(true);
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(configPath);
    expect(localConfigGet(clone, "coord.workspaceConfig")).toBe(configPath);
    expect(localConfigGet(clone, "consensus.sharedBranch")).toBe("release/beta");
    expect(readFileSync(join(clone, "start-claude.sh"), "utf8")).toContain("shared: release/beta");
    expect(git(clone, "branch", "--show-current")).toBe("claude/work");
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
    expect(readFileSync(join(clone, "README.md"), "utf8")).toBe("unfinished work\n");
    expect(git(fixture.productRoot, "branch", "--show-current")).toBe("feature/work");
    expect(git(fixture.productRoot, "rev-parse", "HEAD")).toBe(tip);
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
  });

  it("onboards a Python project without declarations once its tools are available", async () => {
    const fixture = product("python", { "pyproject.toml": "[tool.pytest.ini_options]\n" });
    const configPath = join(fixture.workspaceRoot, "coord-runtime/config.json");
    const clone = agentCloneDirectory(fixture.workspaceRoot, "python", "claude");
    const output: string[] = [];
    const log = (message: string) => output.push(message);
    const options = { installRoot: repoRoot, productRoot: fixture.productRoot, agents: ["claude"], profile: "solo", home: null, log };

    const bin = join(fixture.workspaceRoot, "bin");
    mkdirSync(bin);
    // Resolve the process-wide Git cache before introducing disposable PATH entries.
    symlinkSync(resolveRealGit(), join(bin, "git"));
    for (const command of ["cat", "chmod", "sh", "dirname", "mkdir"]) {
      symlinkSync(execFileSync("which", [command], { encoding: "utf8" }).trim(), join(bin, command));
    }
    symlinkSync(process.execPath, join(bin, "node"));
    symlinkSync("/bin/bash", join(bin, "bash"));
    const tool = join(bin, "pytest");
    // Initially non-executable: the fixture PATH contains no real product tools.
    writeFileSync(tool, '#!/bin/sh\n: > "$0.called"\nexit 0\n', { mode: 0o644 });
    vi.stubEnv("PATH", bin);
    try {
      const unavailable = onboard(options);
      expect(unavailable.doctor.findings).toContainEqual(expect.objectContaining({ class: "toolchain", subject: "pytest" }));
      expect(unavailable.doctor.exitCode).not.toBe(0);
      // The owner checkout is registered only once doctor passes.
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
      // Keep re-onboarding local: a working agent branch is never fetched or reset.
      git(clone, "checkout", "-qb", "claude/manual");
      chmodSync(tool, 0o755);
      output.length = 0;
      const argv = ["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo"];
      expect(await runCli(argv, { home: null, processRunner: runner, io: { stdout: log, stderr: log } })).toBe(0);
      expect(readConfig(configPath)).toMatchObject({ toolchain: "python", checks: [{ name: "test", argv: ["pytest", "-q"] }],
        verify: { precommit: [], prepush: [] } });
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(realpathSync(configPath));
      expect(output.join("")).toContain("Effective verification policy:\n  toolchain (inferred): python");
      expect(output.join("")).toContain("documentation-only (inferred)");
      expect(existsSync(`${tool}.called`)).toBe(false);
      expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
    } finally { vi.unstubAllEnvs(); }
  });

  /** The report for a project's own files and an optional declaration, merged as install merges them. */
  const policyReport = (files: Record<string, string>, declared: Record<string, unknown> | null = null, dryRun = false) => {
    const { productRoot, build } = configuredWorkspace();
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(productRoot, path)), { recursive: true });
      writeFileSync(join(productRoot, path), contents);
    }
    const explicit = declared && workspaceDeclarationSchema.parse(declared);
    const config = build({ declared: { ...explicit, ...resolveProjectChecks(productRoot, explicit, null) }, proposal: proposeToolchainPolicy(productRoot) });
    const effects = recordedEffects(dryRun);
    logProjectPolicy(config, explicit, effects, false);
    expect(effects.changes).toEqual([]);
    return { config, text: effects.lines.join("") };
  };
  const python = { "pyproject.toml": "[tool.pytest.ini_options]\n" };
  const flutter = { "pubspec.yaml": 'dependencies: {flutter: {sdk: "flutter"}}\n', "test/widget_test.dart": "// test context\n" };

  it.each([
    ["python", python, [{ name: "test", argv: ["pytest", "-q"] }], "no tests collected is a failure"],
    ["flutter", flutter, [{ name: "analyze", argv: ["flutter", "analyze", "--no-fatal-infos", "--no-fatal-warnings"] },
      { name: "test", argv: ["flutter", "test"] }], "warnings and informational diagnostics do not block"]
  ])("infers and reports the policy of a %s project, separately from what the owner declared", (language, files, checks, advice) => {
    const inferred = policyReport(files);
    expect(inferred.config).toMatchObject({ toolchain: language, checks, verify: { precommit: [], prepush: [] } });
    expect(inferred.text).toContain("Effective verification policy:");
    expect(inferred.text).toContain(`toolchain (inferred): ${language}`);
    for (const check of checks) expect(inferred.text).toContain(`${check.name} ${JSON.stringify(check.argv)}`);
    expect(inferred.text).toContain("product dependencies are not installed");
    expect(inferred.text).toContain(advice);
    expect(policyReport(files, null, true).text).toContain("Proposed verification policy:");

    const declared = policyReport(files, { verify: { precommit: [], prepush: [] }, workflowCriticalPrefixes: ["custom/"], workflowCriticalFiles: [] });
    expect(declared.config).toMatchObject({ checks, verify: { precommit: [], prepush: [] } });
    expect(declared.text).toContain("local precommit (declared): none");
    expect(declared.text).toContain('critical prefixes (declared): ["custom/"]');
    expect(declared.text).not.toContain("local precommit (inferred)");
  });

  it("explains only the leniency that the effective Flutter commands really have", () => {
    const strict = { name: "analyze", argv: ["flutter", "analyze", "--no-fatal-infos"] };
    const infosOnly = policyReport(flutter, { checks: [strict] });
    expect(infosOnly.config).toMatchObject({ checks: [strict], verify: { precommit: [] } });
    expect(infosOnly.text).toContain("leaves analyzer warnings and errors fatal");
    expect(infosOnly.text).not.toContain("leave only analyzer errors fatal");

    // A plain strict finalization command must not inherit the relaxed explanation.
    const plain = policyReport(flutter, { checks: [{ name: "analyze", argv: ["flutter", "analyze"] }] });
    expect(plain.text).toContain('finalization (declared): analyze ["flutter","analyze"]');
    expect(plain.text).not.toContain("informational diagnostics do not block");
    expect(plain.text).not.toContain("leave only analyzer errors fatal");
  });

  it("keeps local, coordinated, candidate and final commands distinct", () => {
    const local = { name: "local", argv: ["node", "--version"] }, final = { name: "final", argv: ["node", "--help"] };
    const { config, text } = policyReport(python, { toolchain: "custom", verify: { precommit: [local], prepush: [] }, checks: [final],
      verification: { mode: "coordinator", coordinated: { precommit: [], prepush: [local] },
        candidate: { checks: [final], covers: { prefixes: ["src/"] }, rules: [] } } });
    expect(config.checks).toEqual([final]);
    for (const line of ['local precommit (declared): local ["node","--version"]', "coordinated precommit (declared): none",
      'coordinated prepush (declared): local ["node","--version"]', 'candidate checks (declared): final ["node","--help"]',
      'finalization (declared): final ["node","--help"]']) expect(text).toContain(line);
    expect(text).not.toContain("pytest must be on PATH");
  });

  it("applies the happy-path defaults without changing the tracked product tree", async () => {
    ensureBuilt();
    const fixture = makeProduct("plain");
    addChecks(fixture);
    git(fixture.productRoot, "push", "-q", "origin", "main");
    git(fixture.productRoot, "remote", "set-url", "origin", "https://github.com/acme/myserver.git");
    const output: string[] = [];
    const aliasParent = join(fixture.workspaceRoot, "aliases");
    const productAlias = join(aliasParent, "myserver");
    // Outside the product parent: a home inside it is never trusted as one.
    const outside = makeTempDirectory();
    products.push(outside);
    const home = join(outside.workspaceRoot, "home");
    mkdirSync(aliasParent);
    symlinkSync(fixture.productRoot, productAlias, "dir");
    const verification = {
      mode: "coordinator",
      coordinated: { precommit: [], prepush: [] },
      candidate: { checks: [{ name: "check", argv: ["pnpm", "run", "check"] }], covers: { files: [], prefixes: ["src/"] }, rules: [] }
    };
    writeFileSync(join(fixture.workspaceRoot, "policy.json"), JSON.stringify({ verification }));
    expect(
      await runCli(["onboard", productAlias, "--declare", "policy.json"], {
        home,
        processRunner: runner,
        io: { cwd: fixture.workspaceRoot, stdout: (message) => output.push(message), stderr: (message) => output.push(message) }
      })
    ).toBe(0);

    const coordRoot = join(dirname(fixture.productRoot), "coord-runtime");
    const configPath = join(coordRoot, "config.json");
    expect(existsSync(configPath)).toBe(true);
    expect(existsSync(join(aliasParent, "coord-runtime"))).toBe(false);
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      profile: string;
      digestPaths: string[];
      verification: unknown;
      agents: Array<{ id: string; delivery: string; nudgeSubmit: string[] }>;
    };
    expect(config.agents.find((agent) => agent.id === "codex")?.nudgeSubmit).toEqual(["Enter"]);
    expect(config.profile).toBe("consensus");
    expect(config.digestPaths).toEqual([]);
    expect(config.agents.map((agent) => agent.id)).toEqual(["codex", "claude", "grok", "antigravity", "muse"]);
    expect(config.agents.find((agent) => agent.id === "muse")).toMatchObject({ delivery: "both", nudgeSubmit: ["Enter"] });
    expect(config.verification).toMatchObject(verification);
    const trust = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(trust.projects[dirname(realpathSync(fixture.productRoot))].hasTrustDialogAccepted).toBe(true);
    expect(readFileSync(join(home, ".codex/config.toml"), "utf8"))
      .toContain(`[projects.${JSON.stringify(dirname(realpathSync(fixture.productRoot)))}]\ntrust_level = "trusted"`);
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(realpathSync(configPath));
    const owner = readLocalConfig(fixture.productRoot);
    for (const key of ["coord.installRoot", "coord.cliEntry", "coord.workspaceConfig"]) expect(owner.get(key)).toBeNull();
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
    expect(output.join("")).toContain("no findings");
    expect(output.join("")).toContain("coord manual");

    const manualAgents: string[][] = [];
    expect(
      await runCli(["manual"], {
        processRunner: runner,
        io: { cwd: fixture.productRoot, stdout: () => undefined },
        sessionExists: async () => false,
        manualUi: async (input) => {
          manualAgents.push(input.agents.map((agent) => agent.id));
          return { status: "already-open", count: input.agents.length };
        }
      })
    ).toBe(0);
    expect(manualAgents).toEqual([["codex", "claude", "grok", "antigravity", "muse"]]);

    const human = join(fixture.workspaceRoot, "human");
    execFileSync("git", ["clone", "-q", fixture.originPath, human]);
    expect(localConfigGet(human, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
    expect(existsSync(join(human, ".git", "hooks", "coord-hooks.json"))).toBe(false);

    const unrelated = makeGitRepo("unrelated");
    products.push(unrelated);
    const errors: string[] = [];
    expect(
      await runCli(["10"], {
        io: { cwd: unrelated.productRoot, stderr: (message) => errors.push(message) },
        processRunner: async () => {
          throw new Error("workspace resolution must fail before issue lookup");
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toContain("is not onboarded in this worktree");
    expect(existsSync(issueRuntimePaths(coordRoot, 10).issueRoot)).toBe(false);
  }, 45_000); // the default onboarding wires all five agent clones

  it("keeps the selected profile and a started issue's frozen roster when an agent is added", async () => {
    const fixture = product();
    const quiet = { home: null, processRunner: runner, makeRunLoop: fakeLoop, io: { cwd: fixture.productRoot, stdout: () => undefined } };
    const args = (agents: string) => ["onboard", fixture.productRoot, "--agents", agents, "--profile", "reviewed"];
    expect(await runCli(args("claude"), quiet)).toBe(0);
    expect(await runCli(["9"], quiet)).toBe(0);
    const coordRoot = join(dirname(fixture.productRoot), "coord-runtime");
    const started = issueRuntimePaths(coordRoot, 9);
    expect(readStartState(started)).toMatchObject({ profile: "reviewed", originalRoster: ["claude"] });
    const snapshot = readFileSync(started.start, "utf8");

    expect(await runCli(args("claude,muse"), quiet)).toBe(0);
    expect(readConfig(join(coordRoot, "config.json")).agents.map((agent) => agent.id)).toEqual(["claude", "muse"]);
    expect(existsSync(join(agentCloneDirectory(fixture.workspaceRoot, "myserver", "muse"), "start-muse.sh"))).toBe(true);
    let resumed = false;
    expect(await runCli(["9"], {
      ...quiet,
      processRunner: async () => { throw new Error("resume must not refetch or rebind the issue"); },
      makeRunLoop: (paths) => ({ ...fakeLoop(paths), run: async () => { resumed = true; } })
    })).toBe(0);
    expect(resumed).toBe(true);
    expect(readFileSync(started.start, "utf8")).toBe(snapshot);
    expect(await runCli(["start", "10", "--product", fixture.productRoot], quiet)).toBe(0);
    expect(readStartState(issueRuntimePaths(coordRoot, 10))).toMatchObject({ profile: "reviewed", originalRoster: ["claude", "muse"] });
  }, 30_000);

  it("sets up codexQuota on onboarding, keeps it on a second run, and remembers the opt-out (#328)", async () => {
    const fixture = product();
    const outside = makeTempDirectory(); products.push(outside);
    const home = join(outside.workspaceRoot, "home");
    mkdirSync(join(home, ".codex"), { recursive: true });
    let calls = 0;
    const output: string[] = [];
    const deps = { home, processRunner: runner, makeRunLoop: fakeLoop,
      codexQuota: async () => { calls++; return { status: "ok" as const, reaped: true as const,
        helper: { userAgent: "codex_cli_rs/0.180.0", codexHome: join(home, ".codex") }, limits: { accountId: "acct-9" } as never }; },
      io: { cwd: fixture.productRoot, stdout: (m: string) => output.push(m), stderr: (m: string) => output.push(m) } };
    const coordRoot = join(dirname(fixture.productRoot), "coord-runtime");
    const configPath = join(coordRoot, "config.json");
    const args = ["onboard", fixture.productRoot, "--agents", "codex", "--profile", "solo"];
    expect(await runCli(args, deps)).toBe(0);
    expect(readConfig(configPath).agents.find((a) => a.id === "codex")?.codexQuota)
      .toEqual({ codexHome: join(home, ".codex"), accountId: "acct-9" });
    expect(output.join("")).toContain("acct-9");
    const savedBytes = readFileSync(configPath, "utf8");
    expect(await runCli(args, deps)).toBe(0);
    expect(readConfig(configPath).agents.find((a) => a.id === "codex")?.codexQuota)
      .toEqual({ codexHome: join(home, ".codex"), accountId: "acct-9" });
    expect(readFileSync(configPath, "utf8")).toBe(savedBytes);
    expect(await runCli([...args, "--no-codex-quota"], deps)).toBe(0);
    expect(readConfig(configPath).agents.find((a) => a.id === "codex")?.codexQuota).toBeNull();
    const callsAfterOff = calls;
    expect(await runCli(args, deps)).toBe(0);
    expect(readConfig(configPath).agents.find((a) => a.id === "codex")?.codexQuota).toBeNull();
    expect(calls).toBe(callsAfterOff);
  }, 60_000);

  it("isolates the same issue number for two products sharing an outer runtime", async () => {
    const first = product("alpha");
    const second = product("beta");
    const sharedRoot = first.coordRoot;
    expect(
      await runCli(
        ["onboard", first.productRoot, "--coord-runtime", sharedRoot, "--agents", "claude", "--profile", "solo"],
        { home: null, processRunner: runner, io: { stdout: () => undefined } }
      )
    ).toBe(0);
    const firstConfigBytes = readFileSync(join(sharedRoot, "config.json"), "utf8");
    expect(
      await runCli(
        ["onboard", second.productRoot, "--coord-runtime", sharedRoot, "--agents", "claude", "--profile", "solo"],
        { home: null, processRunner: runner, io: { stdout: () => undefined } }
      )
    ).toBe(0);
    expect(readFileSync(join(sharedRoot, "config.json"), "utf8")).toBe(firstConfigBytes);

    for (const fixture of [first, second]) {
      expect(
        await runCli(["42", "--product", fixture.productRoot], {
          processRunner: runner,
          makeRunLoop: fakeLoop,
          io: { stdout: () => undefined }
        })
      ).toBe(0);
    }

    const flat = issueRuntimePaths(sharedRoot, 42);
    const nested = issueRuntimePaths(dirname(nestedConfigPath(sharedRoot, "beta")), 42);
    expect(readStartState(flat).configPath).toBe(join(sharedRoot, "config.json"));
    expect(readStartState(nested).configPath).toBe(nestedConfigPath(sharedRoot, "beta"));
    expect(flat.issueRoot).not.toBe(nested.issueRoot);
    expect(flat.mirror).not.toBe(nested.mirror);
    expect(flat.tmuxNamespace).toBeNull();
    expect(flat.terminalGroup).toMatch(/^[a-f0-9]{10}$/);
    expect(nested.tmuxNamespace).not.toBeNull();
    expect(nested.terminalGroup).toBe(nested.tmuxNamespace);
    expect(
      await runCli(["pause", "--issue", "42", "--product", second.productRoot], {
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    expect(readCursorsState(nested).paused).toBe(true);
    expect(
      await runCli(["resume", "--issue", "42", "--product", second.productRoot], {
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    expect(readCursorsState(nested).paused).toBe(false);

    expect(
      await runCli(["43", "--product", second.productRoot], {
        processRunner: runner,
        makeRunLoop: fakeLoop,
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    const nestedLegacySource = issueRuntimePaths(dirname(nestedConfigPath(sharedRoot, "beta")), 43);
    const legacy = issueRuntimePaths(sharedRoot, 43);
    renameSync(nestedLegacySource.issueRoot, legacy.issueRoot);
    let resumedRoot = "";
    expect(
      await runCli(["43", "--product", second.productRoot], {
        processRunner: async () => {
          throw new Error("legacy resume must not refetch the issue");
        },
        makeRunLoop: (paths) => ({
          initializeEffects: async () => undefined,
          runTick: async () => readCursorsState(paths),
          run: async () => {
            resumedRoot = paths.issueRoot;
          }
        }),
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    expect(resumedRoot).toBe(legacy.issueRoot);
    expect(
      await runCli(["pause", "--issue", "43", "--product", second.productRoot], {
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    expect(readCursorsState(legacy).paused).toBe(true);

    uninstall({
      coordRoot: sharedRoot,
      productRoot: second.productRoot,
      deleteClones: false,
      wipeRuntime: true,
      deleteCoordination: false,
      force: false,
      dryRun: false,
      log: () => undefined
    });
    expect(existsSync(nestedConfigPath(sharedRoot, "beta"))).toBe(false);
    expect(readFileSync(join(sharedRoot, "config.json"), "utf8")).toBe(firstConfigBytes);
    expect(localConfigGet(second.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
  });

  it("finds the registered flat or nested runtime unless the owner names another", () => {
    const { productRoot, workspaceRoot } = makeGitRepo("beta");
    products.push({ workspaceRoot, cleanup: () => rmSync(workspaceRoot, { recursive: true, force: true }) });
    const github = { githubAccount: "acct", githubProfile: { login: "acct", id: 42 } };
    const register = (configPath: string) => recordOwnerWorkspace(productRoot, configPath);
    expect(savedGitHubAccount(productRoot)).toMatchObject({ coordRoot: join(workspaceRoot, "coord-runtime"), config: null, account: null });

    const custom = configuredWorkspace({ productRoot, config: github });
    register(custom.configPath);
    expect(savedGitHubAccount(productRoot)).toMatchObject({ coordRoot: custom.coordRoot, account: "acct" });

    const shared = configuredWorkspace();
    const nested = configuredWorkspace({ productRoot, coordRoot: shared.coordRoot, configPath: nestedConfigPath(shared.coordRoot, "beta") });
    register(nested.configPath);
    expect(savedGitHubAccount(productRoot)).toMatchObject({ coordRoot: shared.coordRoot, config: { project: "beta" }, account: null });
    expect(savedGitHubAccount(productRoot, custom.coordRoot)).toMatchObject({ coordRoot: custom.coordRoot, account: "acct" });

    rmSync(nested.configPath);
    expect(() => savedGitHubAccount(productRoot)).toThrow(/Pass --coord-runtime/);
  });

  it("falls back to the default agents when none are named", () => {
    const { productRoot, workspaceRoot, coordRoot } = product();
    // Something else holds the first default agent's folder, so the install stops there.
    const taken = join(workspaceRoot, `myserver-${DEFAULT_AGENTS[0]}`);
    mkdirSync(taken);
    writeFileSync(join(taken, "notes.txt"), "not a clone\n");
    expect(() => onboard({ home: null, installRoot: repoRoot, productRoot, coordRoot, log: silence().log })).toThrow(taken);
  });

  it("keeps the registered runtime and locator when a later re-onboard doctor check fails", () => {
    const fixture = product();
    const options = { home: null, installRoot: repoRoot, productRoot: fixture.productRoot, agents: ["claude"], profile: "solo", log: silence().log };
    const first = onboard({ ...options, coordRoot: fixture.coordRoot });
    expect(first.doctor.exitCode).toBe(0);
    const locator = localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY);
    expect(locator).toBe(join(fixture.coordRoot, "config.json"));

    vi.stubEnv("PATH", "/usr/bin:/bin");
    try {
      const second = onboard(options);
      expect(second.doctor.exitCode).not.toBe(0);
      expect(second.doctor.findings.map((finding) => finding.class)).toContain("toolchain");
      expect(second.install.configPath).toBe(locator);
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(locator);
    } finally { vi.unstubAllEnvs(); }
  });
});
