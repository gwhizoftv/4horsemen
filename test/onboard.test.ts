import { execFileSync } from "node:child_process";
import { runVerifyPhase } from "../src/hookPolicy.js";
import { chmodSync, rmSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliRunLoop } from "../src/cli.js";
import { hermeticGitEnv } from "../src/mirror.js";
import { localConfigGet } from "../src/gitExec.js";
import { install, onboard, uninstall } from "../src/install.js";
import { issueRuntimePaths } from "../src/paths.js";
import { agentCloneDirectory, resolveRealGit } from "../src/setupWorkspace.js";
import { readConfig, readCursorsState, readStartState } from "../src/state.js";
import { nestedConfigPath, OWNER_WORKSPACE_CONFIG_KEY } from "../src/workspace.js";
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

  it("reviews the root project from a subdirectory or alias and resets replaced verification before validation", async () => {
    const f = product("canonical", { "client/pnpm-lock.yaml": "nested" });
    const alias = join(f.workspaceRoot, "alias");
    symlinkSync(f.productRoot, alias);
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
    expect(await runCli(args(alias), options)).toBe(0);
    const saved = readConfig(join(f.workspaceRoot, "coord-runtime/config.json"));
    expect(saved.verification).toBeUndefined();
    expect(saved.checks).toEqual([{ name: "install", argv: ["true", "setup"], installCwd: "client" },
      { name: "check-1", argv: ["true"] }]);
  });

  it("prepares both clones on approval and refreshes only stale checkouts before a fresh start", async () => {
    const f = product("myserver", { "pnpm-lock.yaml": "first", "package.json": "{}", ".nvmrc": "18.1.0" });
    const clones = ["claude", "codex"].map((id) => agentCloneDirectory(f.workspaceRoot, "myserver", id));
    const bin = join(f.workspaceRoot, "bin"), old = join(f.workspaceRoot, "old"), nvm = join(f.workspaceRoot, "nvm");
    mkdirSync(bin);
    mkdirSync(old);
    mkdirSync(nvm);
    writeFileSync(join(old, "node"), "#!/bin/sh\necho v14.0.0\n", { mode: 0o755 });
    writeFileSync(join(bin, "node"), "#!/bin/sh\necho v18.1.0\n", { mode: 0o755 });
    writeFileSync(join(nvm, "nvm.sh"), `nvm() { export PATH="${bin}:$PATH"; return 0; }\n`);
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh
set -e
echo "$PWD $* $(node --version)" >> "$PWD/../calls"
mkdir -p node_modules
touch node_modules/ready .pnp.cjs
`, { mode: 0o755 });
    const calls = () => readFileSync(join(f.workspaceRoot, "calls"), "utf8").trim().split("\n");
    const check = { name: "test", argv: ["test", "-f", "node_modules/ready"] };
    const declaration = writeDeclaration(f.workspaceRoot, { checks: [check], verify: { precommit: [check], prepush: [] } });
    const args = ["onboard", f.productRoot, "--agents", "claude,codex", "--profile", "reviewed", "--declare", declaration];
    const { log } = silence();
    const io = { stdout: log, stderr: log, cwd: f.productRoot, env: { ...process.env, PATH: [old, bin, process.env.PATH].join(":"), NVM_DIR: nvm } };
    const options = { home: null, processRunner: localRunner(f), io, makeRunLoop: fakeLoop };
    const configPath = join(f.workspaceRoot, "coord-runtime/config.json");
    let approvals = 0;
    vi.stubEnv("PATH", [old, bin, process.env.PATH].join(":"));
    vi.stubEnv("NVM_DIR", nvm);
    try {
      expect(await runCli(args, { ...options, ask: async () => null, choose: async () => null })).not.toBe(0);
      expect(existsSync(configPath)).toBe(false);
      expect(clones.some((clone) => existsSync(clone))).toBe(false);
      expect(await runCli(args, { ...options, ask: async () => null, choose: async (question, choices) => {
        if (question.includes("GitHub")) return null;
        expect(choices[0]).toContain('["pnpm","install","--frozen-lockfile"]');
        approvals++;
        return choices[0]!;
      } })).toBe(0);
      expect(approvals).toBe(1);
      expect(calls()).toEqual(clones.map((clone) => clone + " install --frozen-lockfile v18.1.0"));
      expect(existsSync(join(f.productRoot, "node_modules"))).toBe(false);
      for (const clone of clones) {
        git(clone, "remote", "set-url", "origin", f.productRoot);
        expect(git(clone, "status", "--porcelain")).toBe("");
        expect(runVerifyPhase({ clone, config: readConfig(configPath), phase: "precommit", log }).ok).toBe(true);
      }
      expect(await runCli(args, options)).toBe(0);
      expect(calls()).toHaveLength(2);
      const note = join(clones[0]!, "owner.txt");
      writeFileSync(note, "pending");
      expect(await runCli(["21"], options)).not.toBe(0);
      expect(readFileSync(note, "utf8")).toBe("pending");
      rmSync(note);
      rmSync(join(clones[0]!, "node_modules"), { recursive: true });
      expect(await runCli(["21"], options)).toBe(0);
      expect(calls()).toHaveLength(3);
      expect(calls()[2]).toBe(calls()[0]);
      const frozen = readStartState(issueRuntimePaths(dirname(configPath), 21));
      expect(frozen.dependencyInstall).toEqual({ argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." });
      expect(frozen.checks).toEqual([{ name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "." }, check]);
      rmSync(join(clones[1]!, ".pnp.cjs"));
      expect(await runCli(["21"], options)).toBe(0);
      expect(calls()).toHaveLength(3);
      writeFileSync(join(clones[1]!, ".pnp.cjs"), "");
      writeFileSync(join(f.productRoot, "pnpm-lock.yaml"), "second");
      git(f.productRoot, "commit", "-qam", "update shared lock");
      expect(await runCli(["start", "22", "--product", f.productRoot], options)).toBe(0);
      expect(calls().slice(3)).toEqual(calls().slice(0, 2));
      writeDeclaration(f.workspaceRoot, { dependencyInstall: null });
      expect(await runCli(args, options)).toBe(0);
      expect(readConfig(configPath)).toMatchObject({ dependencyInstall: null, checks: [check] });
      writeFileSync(note, "unrelated");
      expect(await runCli(["25"], options)).not.toBe(0);
      expect(readFileSync(note, "utf8")).toBe("unrelated");
      rmSync(note);
      expect(await runCli(["25"], options)).toBe(0);
      expect(readStartState(issueRuntimePaths(dirname(configPath), 25)).checks).toEqual([check]);
      expect(calls()).toHaveLength(5);
      for (const clone of clones) expect(existsSync(join(clone, "node_modules/ready"))).toBe(true);
      expect(git(f.productRoot, "status", "--porcelain")).toBe("");
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);

  it("registers a nested install, retries partial failures and protects tracked work", async () => {
    const f = product("nested", {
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
    chmodSync(join(f.productRoot, "client/setup"), 0o755);
    git(f.productRoot, "add", "client/setup");
    git(f.productRoot, "commit", "-qm", "make setup executable");
    git(f.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
    const clone = agentCloneDirectory(f.workspaceRoot, "nested", "claude");
    const configPath = join(f.workspaceRoot, "coord-runtime/config.json");
    const declarePath = writeDeclaration(f.workspaceRoot, {
      checks: [{ name: "test", argv: ["true"] }], verify: { precommit: [], prepush: [] },
      dependencyInstall: { argv: ["./setup"], cwd: "client", outputPath: "vendor" }
    });
    const log: string[] = [];
    const output = (text: string) => { log.push(text); };
    const options = { home: null, processRunner: localRunner(f), makeRunLoop: fakeLoop,
      io: { cwd: f.productRoot, stdout: output, stderr: output } };
    const onboardArgs = ["onboard", f.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declarePath];
    const calls = () => readFileSync(join(f.workspaceRoot, "calls"), "utf8").trim().split("\n");
    const vendor = join(clone, "client/vendor");
    const ambient = join(f.workspaceRoot, "ambient");
    mkdirSync(ambient);
    writeFileSync(join(ambient, "node"), "#!/bin/sh\necho v14.0.0\n", { mode: 0o755 });
    vi.stubEnv("PATH", ambient + ":" + process.env.PATH);
    try {
      expect(await runCli(onboardArgs, options), log.join("")).toBe(0);
      expect(localConfigGet(f.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(configPath);
      git(clone, "remote", "set-url", "origin", f.productRoot);
      expect(await runCli(onboardArgs, options)).toBe(0);
      expect(calls()).toEqual([process.version]);
      writeFileSync(join(f.productRoot, "client/.nvmrc"), process.version + "\n");
      git(f.productRoot, "commit", "-qam", "adjust pin file");
      expect(await runCli(onboardArgs, options)).toBe(0);
      expect(calls()).toHaveLength(2);
      rmSync(vendor, { recursive: true });
      vi.stubEnv("INSTALL_TEST", "fail");
      const paths = issueRuntimePaths(dirname(configPath), 23);
      log.length = 0;
      expect(await runCli(["23"], options)).not.toBe(0);
      expect(log.join("")).toContain(clone);
      expect(log.join("")).toContain("last-diagnostic");
      expect(log.join("")).not.toMatch(/\[(31|0)m/);
      expect(log.join("").length).toBeLessThan(16000);
      expect(existsSync(paths.issueRoot)).toBe(false);
      expect(existsSync(join(vendor, "partial"))).toBe(true);
      vi.stubEnv("INSTALL_TEST", "");
      expect(await runCli(["23"], options), log.join("")).toBe(0);
      expect(calls()).toHaveLength(4);
      const readme = join(clone, "README.md");
      const original = readFileSync(readme);
      rmSync(vendor, { recursive: true });
      for (const mode of ["mutate0", "mutate1"]) {
        vi.stubEnv("INSTALL_TEST", mode);
        expect(await runCli(["24"], options)).not.toBe(0);
        expect(readFileSync(readme)).toEqual(original);
        expect(readFileSync(join(clone, "client/.nvmrc"), "utf8")).toBe(process.version + "\n");
        expect(git(clone, "status", "--porcelain")).toBe("?? client/generated.txt\n?? client/intent.txt");
        expect(readFileSync(join(clone, "client/generated.txt"), "utf8")).toBe("new\n");
        expect(readFileSync(join(clone, "client/intent.txt"), "utf8")).toBe("intent\n");
        rmSync(join(clone, "client/generated.txt"));
        rmSync(join(clone, "client/intent.txt"));
        expect(git(clone, "status", "--porcelain")).toBe("");
      }
      writeFileSync(readme, "work");
      expect(await runCli(["24"], options)).not.toBe(0);
      expect(readFileSync(readme, "utf8")).toBe("work");
      writeFileSync(readme, original);
      renameSync(join(clone, "client"), join(clone, "elsewhere"));
      symlinkSync("elsewhere", join(clone, "client"));
      log.length = 0;
      expect(await runCli(["24"], options)).not.toBe(0);
      expect(log.join("")).toMatch(/symlink/);
      expect(calls()).toHaveLength(6);
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);

  it("reports the actual tracked alias at install and doctor while both commands succeed", async () => {
    const alias = ".Claude/Settings.Local.JSON";
    const f = product("myserver", { [alias]: "owner content\n" });
    const output: string[] = [];
    const options = { home: null, processRunner: runner, io: { stdout: (s: string) => output.push(s) } };
    const runtime = ["--coord-runtime", f.coordRoot];
    const declare = writeDeclaration(f.workspaceRoot, { checks: [], verify: { precommit: [], prepush: [] } });
    expect(await runCli(["onboard", f.productRoot, "--agents", "claude", "--profile", "solo",
      "--base-branch", "main", "--declare", declare, ...runtime], options)).toBe(0);
    expect(output.join("")).toContain(`Warning: claude: Git tracks ${alias}`);
    output.length = 0;
    expect(await runCli(["doctor", "--product", f.productRoot, ...runtime], options)).toBe(0);
    expect(output.join("")).toContain(alias);
    expect(output.join("")).toContain("Git hooks, action.md and coord next remain active");
  });

  it("authors agent commits as the verified GitHub user and repairs the saved selection", async () => {
    const fixture = product();
    const profile = { login: "gwhizofss", id: 155764113 };
    const email = "155764113+gwhizofss@users.noreply.github.com";
    const declare = writeDeclaration(fixture.workspaceRoot, { checks: [], verify: { precommit: [], prepush: [] } });
    const argv = ["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo",
      "--base-branch", "main", "--coord-runtime", fixture.coordRoot, "--declare", declare];
    const options = { home: null, io: { stdout: () => undefined }, processRunner: async (cmd: readonly string[]) => {
      if (cmd[1] === "auth") return { exitCode: 0, stdout: "test-token", stderr: "" };
      if (cmd[2] === "user") return { exitCode: 0, stdout: JSON.stringify(profile), stderr: "" };
      expect(cmd[2]).toBe("repos/acme/myserver");
      return { exitCode: 0, stdout: "acme/myserver", stderr: "" };
    } };
    expect(await runCli([...argv, "--github-account", "Gwhizofss"], options)).toBe(0);
    const clone = agentCloneDirectory(fixture.workspaceRoot, "myserver", "claude");
    expect(localConfigGet(clone, "user.name")).toBe(profile.login);
    expect(localConfigGet(clone, "user.email")).toBe(email);
    git(clone, "checkout", "-qb", "claude/attribution");
    const checkCommit = () => {
      execFileSync("git", ["commit", "--allow-empty", "-qm", "Claude: check attribution"], { cwd: clone, env: hermeticGitEnv() });
      expect(git(clone, "log", "-1", "--format=%an|%ae|%cn|%ce")).toBe([profile.login, email, profile.login, email].join("|"));
    };
    checkCommit();
    git(clone, "config", "--local", "user.email", "stale@example.com");
    expect(await runCli(argv, options)).toBe(0);
    expect(localConfigGet(clone, "user.email")).toBe(email);
    git(clone, "config", "extensions.worktreeConfig", "true");
    git(clone, "config", "--worktree", "user.name", "Worktree Owner");
    git(clone, "config", "--worktree", "user.email", "owner@example.com");
    expect(await runCli(argv, options)).toBe(0);
    checkCommit();
    expect(localConfigGet(clone, "user.email")).toBeNull();
    uninstall({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, deleteClones: false, wipeRuntime: false,
      deleteCoordination: false, force: false, dryRun: false, log: () => undefined });
    expect(git(clone, "config", "--worktree", "user.name")).toBe("Worktree Owner");
    expect(git(clone, "config", "--worktree", "user.email")).toBe("owner@example.com");
    expect(localConfigGet(fixture.productRoot, "user.name")).toBe("Fixture");
    expect(localConfigGet(fixture.productRoot, "user.email")).toBe("fixture@example.com");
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
    expect(await runCli(argv, dependencies)).toBe(0);
    const clone = agentCloneDirectory(fixture.workspaceRoot, "myserver", "claude");
    const configPath = join(fixture.workspaceRoot, "coord-runtime", "config.json");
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
    expect(localConfigGet(clone, "consensus.sharedBranch")).toBe("release/beta");
    expect(readFileSync(join(clone, "start-claude.sh"), "utf8")).toContain("shared: release/beta");
    expect(git(clone, "branch", "--show-current")).toBe("claude/work");
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
    expect(readFileSync(join(clone, "README.md"), "utf8")).toBe("unfinished work\n");
    expect(git(fixture.productRoot, "branch", "--show-current")).toBe("feature/work");
    expect(git(fixture.productRoot, "rev-parse", "HEAD")).toBe(tip);
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
  });

  it.each(["python", "flutter"])("onboards %s without declarations and reports the effective policy", async (language) => {
    const files: Record<string, string> = language === "python"
      ? { "pyproject.toml": "[tool.pytest.ini_options]\n" }
      : { "pubspec.yaml": 'dependencies: {flutter: {sdk: "flutter"}}\n', "test/widget_test.dart": "// test context\n" };
    const fixture = product(language, files);
    const coordRoot = join(fixture.workspaceRoot, "coord-runtime");
    const configPath = join(coordRoot, "config.json");
    const clone = agentCloneDirectory(fixture.workspaceRoot, language, "claude");
    const output: string[] = [];
    const log = (message: string) => output.push(message);
    const options = { installRoot: repoRoot, productRoot: fixture.productRoot, agents: ["claude"], profile: "solo", home: null, log };
    const preview = writeDeclaration(fixture.workspaceRoot, { dependencyInstall: { argv: ["missing-installer"] } }, "preview");
    install({ ...options, declarePath: preview, coordRoot, writeProduct: false, vendor: false, bootstrap: false, dryRun: true });
    expect(output.join("")).toContain("would install if missing or stale");
    expect(output.join("")).toContain("Proposed verification policy:");
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(clone)).toBe(false);

    const bin = join(fixture.workspaceRoot, "bin");
    mkdirSync(bin);
    // Resolve the process-wide Git cache before introducing disposable PATH entries.
    symlinkSync(resolveRealGit(), join(bin, "git"));
    for (const command of ["cat", "chmod", "sh", "dirname", "mkdir"]) {
      symlinkSync(execFileSync("which", [command], { encoding: "utf8" }).trim(), join(bin, command));
    }
    symlinkSync(process.execPath, join(bin, "node"));
    symlinkSync("/bin/bash", join(bin, "bash"));
    const executable = language === "python" ? "pytest" : "flutter";
    const tool = join(bin, executable);
    // Initially non-executable: the fixture PATH contains no real product tools.
    writeFileSync(tool, '#!/bin/sh\n: > "$0.called"\nexit 0\n', { mode: 0o644 });
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      const unavailable = onboard(options);
      expect(unavailable.doctor.findings).toContainEqual(expect.objectContaining({ class: "toolchain", subject: executable }));
      expect(unavailable.doctor.exitCode).not.toBe(0);
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
      // Keep re-onboarding local: a working agent branch is never fetched or reset.
      git(clone, "checkout", "-qb", "claude/manual");
      chmodSync(tool, 0o755);
      output.length = 0;
      const argv = ["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo"];
      expect(await runCli(argv, { home: null, processRunner: runner, io: { stdout: log, stderr: log } })).toBe(0);
      const configured = readConfig(configPath);
      const checks = language === "python" ? [{ name: "test", argv: ["pytest", "-q"] }] : [
        { name: "analyze", argv: ["flutter", "analyze", "--no-fatal-infos", "--no-fatal-warnings"] }, { name: "test", argv: ["flutter", "test"] }
      ];
      expect(configured.toolchain).toBe(language);
      expect(configured.checks).toEqual(checks);
      expect(configured.verify?.precommit).toEqual([]);
      expect(configured.verify?.prepush).toEqual([]);
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(realpathSync(configPath));
      const summary = output.join("");
      expect(summary).toContain(`toolchain (inferred): ${language}`);
      for (const check of checks) expect(summary).toContain(`${check.name} ${JSON.stringify(check.argv)}`);
      expect(summary).toContain("documentation-only (inferred)");
      expect(summary).toContain("product dependencies are not installed");
      expect(summary).toContain(language === "python" ? "no tests collected is a failure" : "warnings and informational diagnostics do not block");
      expect(existsSync(`${tool}.called`)).toBe(false);
      expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");

      const declaration = writeDeclaration(fixture.workspaceRoot, {
        verify: { precommit: [], prepush: [] }, workflowCriticalPrefixes: ["custom/"], workflowCriticalFiles: []
      });
      output.length = 0;
      expect(await runCli([...argv, "--declare", declaration], { home: null, processRunner: runner, io: { stdout: log, stderr: log } })).toBe(0);
      expect(readConfig(configPath).verify).toEqual({ precommit: [], prepush: [] });
      expect(readConfig(configPath).checks).toEqual(checks);
      expect(output.join("")).toContain("local precommit (declared): none");
      expect(output.join("")).toContain('critical prefixes (declared): ["custom/"]');
      expect(output.join("")).not.toContain("local precommit (inferred)");

      if (language === "flutter") {
        const strict = { name: "analyze", argv: ["flutter", "analyze", "--no-fatal-infos"] };
        writeDeclaration(fixture.workspaceRoot, { checks: [strict] });
        output.length = 0;
        expect(await runCli([...argv, "--declare", declaration], { home: null, processRunner: runner, io: { stdout: log, stderr: log } })).toBe(0);
        expect(readConfig(configPath).checks).toEqual([strict]);
        expect(readConfig(configPath).verify?.precommit).toEqual([]);
        expect(output.join("")).toContain("leaves analyzer warnings and errors fatal");
        expect(output.join("")).not.toContain("leave only analyzer errors fatal");

        // A plain strict finalization command must not inherit the relaxed precommit explanation.
        writeDeclaration(fixture.workspaceRoot, { checks: [{ name: "analyze", argv: ["flutter", "analyze"] }] });
        output.length = 0;
        expect(await runCli([...argv, "--declare", declaration], { home: null, processRunner: runner, io: { stdout: log, stderr: log } })).toBe(0);
        expect(readConfig(configPath).verify?.precommit).toEqual([]);
        expect(output.join("")).toContain('finalization (declared): analyze ["flutter","analyze"]');
        expect(output.join("")).not.toContain("informational diagnostics do not block");
        expect(output.join("")).not.toContain("leave only analyzer errors fatal");
        expect(existsSync(`${tool}.called`)).toBe(false);
      }

      if (language === "python") {
        // Coordinator-mode labels must keep local, coordinated, candidate and final commands distinct.
        const local = { name: "local", argv: ["node", "--version"] };
        const final = { name: "final", argv: ["node", "--help"] };
        writeDeclaration(fixture.workspaceRoot, { toolchain: "custom", verify: { precommit: [local], prepush: [] }, checks: [final],
          verification: { mode: "coordinator", coordinated: { precommit: [], prepush: [local] },
            candidate: { checks: [final], covers: { prefixes: ["src/"] }, rules: [] } } });
        output.length = 0;
        expect(await runCli([...argv, "--declare", declaration], { home: null, processRunner: runner, io: { stdout: log, stderr: log } })).toBe(0);
        expect(readConfig(configPath).checks).toEqual([final]);
        expect(output.join("")).toContain('local precommit (declared): local ["node","--version"]');
        expect(output.join("")).toContain("coordinated precommit (declared): none");
        expect(output.join("")).toContain('coordinated prepush (declared): local ["node","--version"]');
        expect(output.join("")).toContain('candidate checks (declared): final ["node","--help"]');
        expect(output.join("")).toContain('finalization (declared): final ["node","--help"]');
        expect(output.join("")).not.toContain("pytest must be on PATH");
      }
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
    }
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
    expect(
      await runCli(["onboard", productAlias], {
        home,
        processRunner: runner,
        io: { stdout: (message) => output.push(message), stderr: (message) => output.push(message) }
      })
    ).toBe(0);

    const coordRoot = join(dirname(fixture.productRoot), "coord-runtime");
    const configPath = join(coordRoot, "config.json");
    expect(existsSync(configPath)).toBe(true);
    expect(existsSync(join(aliasParent, "coord-runtime"))).toBe(false);
    expect(
      await runCli(["onboard", fixture.productRoot], {
        home,
        processRunner: runner,
        io: { stdout: (message) => output.push(message), stderr: (message) => output.push(message) }
      })
    ).toBe(0);
    expect(existsSync(join(coordRoot, "workspaces"))).toBe(false);
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      profile: string;
      digestPaths: string[];
      agents: Array<{ id: string; delivery: string; nudgeSubmit: string[] }>;
    };
    expect(config.agents.find((agent) => agent.id === "codex")?.nudgeSubmit).toEqual(["Enter"]);
    expect(config.profile).toBe("consensus");
    expect(config.digestPaths).toEqual([]);
    expect(config.agents.map((agent) => agent.id)).toEqual(["codex", "claude", "grok", "antigravity", "muse"]);
    expect(config.agents.find((agent) => agent.id === "muse")).toMatchObject({ delivery: "both", nudgeSubmit: ["Enter"] });
    const declaration = join(fixture.workspaceRoot, "policy.json");
    const verification = {
      mode: "coordinator",
      coordinated: { precommit: [], prepush: [] },
      candidate: { checks: [{ name: "check", argv: ["pnpm", "run", "check"] }], covers: { files: [], prefixes: ["src/"] }, rules: [] }
    };
    writeFileSync(declaration, JSON.stringify({ verification }));
    expect(await runCli(["onboard", fixture.productRoot, "--declare", "policy.json"], {
      home,
      processRunner: runner,
      io: { cwd: fixture.workspaceRoot, stdout: (message) => output.push(message), stderr: (message) => output.push(message) }
    })).toBe(0);
    expect(JSON.parse(readFileSync(configPath, "utf8")).verification).toMatchObject(verification);
    const trust = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(trust.projects[dirname(realpathSync(fixture.productRoot))].hasTrustDialogAccepted).toBe(true);
    expect(readFileSync(join(home, ".codex/config.toml"), "utf8"))
      .toContain(`[projects.${JSON.stringify(dirname(realpathSync(fixture.productRoot)))}]\ntrust_level = "trusted"`);
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(realpathSync(configPath));
    for (const key of ["coord.installRoot", "coord.cliEntry", "coord.workspaceConfig"]) {
      expect(localConfigGet(fixture.productRoot, key)).toBeNull();
    }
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
  }, 45_000); // two default onboardings each wire all five agent clones

  it("adds Muse on default re-onboarding while a started issue keeps its frozen roster", async () => {
    const fixture = product();
    const fourAgents = ["codex", "claude", "grok", "antigravity"];
    const options = { installRoot: repoRoot, productRoot: fixture.productRoot, home: null, log: () => undefined };
    const initial = onboard({ ...options, agents: fourAgents });
    expect(initial.doctor.exitCode).toBe(0);
    // The fixture is itself under a temporary directory.
    const deps = { home: null, grokTempRoots: [], processRunner: runner, makeRunLoop: fakeLoop,
      io: { cwd: fixture.productRoot, stdout: () => undefined } };
    expect(await runCli(["9"], deps)).toBe(0);
    const coordRoot = dirname(initial.install.configPath);
    const started = issueRuntimePaths(coordRoot, 9);
    const snapshot = readFileSync(started.start, "utf8");

    const updated = onboard(options);
    expect(updated.doctor.exitCode).toBe(0);
    expect(readConfig(updated.install.configPath).agents.map((agent) => agent.id)).toEqual([...fourAgents, "muse"]);
    expect(existsSync(join(agentCloneDirectory(fixture.workspaceRoot, "myserver", "muse"), "start-muse.sh"))).toBe(true);
    expect(await runCli(["9"], deps)).toBe(0);
    expect(readFileSync(started.start, "utf8")).toBe(snapshot);
    expect(await runCli(["10"], deps)).toBe(0);
    expect(readStartState(issueRuntimePaths(coordRoot, 10)).originalRoster).toEqual([...fourAgents, "muse"]);
  }, 60_000); // two onboardings wire four, then five agent clones

  it("persists a selected profile and numeric dispatch resumes without refetching", async () => {
    const fixture = product();
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "claude", "--profile", "reviewed"], {
        home: null,
        processRunner: runner,
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    const coordRoot = join(dirname(fixture.productRoot), "coord-runtime");
    expect(
      await runCli(["9"], {
        processRunner: runner,
        makeRunLoop: fakeLoop,
        io: { cwd: fixture.productRoot, stdout: () => undefined }
      })
    ).toBe(0);
    const paths = issueRuntimePaths(coordRoot, 9);
    expect(readStartState(paths).profile).toBe("reviewed");

    let resumed = false;
    expect(
      await runCli(["9"], {
        processRunner: async () => {
          throw new Error("resume must not refetch or rebind the issue");
        },
        makeRunLoop: () => ({
          initializeEffects: async () => undefined,
          runTick: async () => readCursorsState(paths),
          run: async () => {
            resumed = true;
          }
        }),
        io: { cwd: fixture.productRoot, stdout: () => undefined }
      })
    ).toBe(0);
    expect(resumed).toBe(true);

    expect(
      await runCli(["start", "10", "--product", fixture.productRoot], {
        processRunner: runner,
        makeRunLoop: fakeLoop,
        io: { stdout: () => undefined }
      })
    ).toBe(0);
    expect(readStartState(issueRuntimePaths(coordRoot, 10)).profile).toBe("reviewed");
  });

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

  it("re-onboarding without --coord-runtime keeps the registered custom runtime", async () => {
    const fixture = product();
    const parent = dirname(fixture.productRoot);
    const customRoot = join(parent, "myserver-runtime");
    const solo = ["--agents", "claude", "--profile", "solo"];
    const quiet = { home: null, processRunner: runner, io: { stdout: () => undefined } };
    expect(await runCli(["onboard", fixture.productRoot, "--coord-runtime", customRoot, ...solo], quiet)).toBe(0);
    const customConfig = join(customRoot, "config.json");
    const clone = agentCloneDirectory(parent, "myserver", "claude");
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(customConfig);
    const cloneLocator = localConfigGet(clone, "coord.workspaceConfig");
    expect(cloneLocator).not.toBeNull();
    mkdirSync(join(customRoot, "issue-7"));

    expect(await runCli(["onboard", fixture.productRoot, ...solo], quiet)).toBe(0);
    expect(existsSync(join(parent, "coord-runtime"))).toBe(false);
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(customConfig);
    expect(localConfigGet(clone, "coord.workspaceConfig")).toBe(cloneLocator);
    expect(existsSync(customConfig)).toBe(true);
    expect(existsSync(join(customRoot, "issue-7"))).toBe(true);

    const otherRoot = join(parent, "other-runtime");
    expect(await runCli(["onboard", fixture.productRoot, "--coord-runtime", otherRoot, ...solo], quiet)).toBe(0);
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(join(otherRoot, "config.json"));
  });

  it("re-onboarding a registered nested workspace keeps the shared runtime", async () => {
    const first = product("alpha");
    const second = product("beta");
    const sharedRoot = first.coordRoot;
    const solo = ["--agents", "claude", "--profile", "solo"];
    const quiet = { home: null, processRunner: runner, io: { stdout: () => undefined } };
    for (const fixture of [first, second]) {
      expect(await runCli(["onboard", fixture.productRoot, "--coord-runtime", sharedRoot, ...solo], quiet)).toBe(0);
    }
    const firstConfigBytes = readFileSync(join(sharedRoot, "config.json"), "utf8");
    const nested = nestedConfigPath(sharedRoot, "beta");
    expect(localConfigGet(second.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(nested);

    expect(await runCli(["onboard", second.productRoot, ...solo], quiet)).toBe(0);
    expect(localConfigGet(second.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(nested);
    expect(existsSync(join(dirname(second.productRoot), "coord-runtime"))).toBe(false);
    expect(readFileSync(join(sharedRoot, "config.json"), "utf8")).toBe(firstConfigBytes);
  });

  it("does not publish the owner locator when doctor fails", () => {
    const fixture = product();
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = "/usr/bin:/bin";
      const result = onboard({
        home: null,
        installRoot: repoRoot,
        productRoot: fixture.productRoot,
        agents: ["claude"],
        profile: "solo",
        log: silence().log
      });
      expect(result.doctor.exitCode).not.toBe(0);
      expect(result.doctor.findings.map((finding) => finding.class)).toContain("toolchain");
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("keeps a valid locator when a later re-onboard doctor check fails", () => {
    const fixture = product();
    const first = onboard({
      home: null,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      agents: ["claude"],
      profile: "solo",
      log: silence().log
    });
    expect(first.doctor.exitCode).toBe(0);
    const locator = localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY);
    expect(locator).not.toBeNull();

    const originalPath = process.env.PATH;
    try {
      process.env.PATH = "/usr/bin:/bin";
      const second = onboard({
        home: null,
        installRoot: repoRoot,
        productRoot: fixture.productRoot,
        agents: ["claude"],
        profile: "solo",
        log: silence().log
      });
      expect(second.doctor.exitCode).not.toBe(0);
      expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(locator);
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("prints the nvm install command when onboarding fails while installing dependencies for a missing .nvmrc pin", async () => {
    const f = product("missing-pin", { "pnpm-lock.yaml": "first", "package.json": "{}", ".nvmrc": "99.77.55" });
    const emptyNvm = join(f.workspaceRoot, "empty-nvm");
    mkdirSync(emptyNvm);
    const declaration = writeDeclaration(f.workspaceRoot, {
      checks: [{ name: "test", argv: ["true"] }],
      verify: { precommit: [], prepush: [] },
      dependencyInstall: { argv: ["true"], cwd: "." }
    });
    const errors: string[] = [];
    vi.stubEnv("NVM_DIR", emptyNvm);
    try {
      const code = await runCli(
        ["onboard", f.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declaration],
        {
          home: null,
          processRunner: localRunner(f),
          io: {
            cwd: f.productRoot,
            env: { ...process.env, NVM_DIR: emptyNvm },
            stdout: () => undefined,
            stderr: (line) => errors.push(line)
          }
        }
      );
      expect(code).not.toBe(0);
      expect(errors.join("")).toContain("nvm install 99.77.55");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
