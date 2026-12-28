import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliRunLoop } from "../src/cli.js";
import { cloneDependencyReceiptPath } from "../src/dependencyInstall.js";
import { runVerifyPhase } from "../src/hookPolicy.js";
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
  tryGit,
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
    install({ ...options, coordRoot, writeProduct: false, vendor: false, bootstrap: false, dryRun: true });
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

  it("installs approved pnpm dependencies in every clone with .nvmrc, skips current clones, and refreshes on missing output or shared lockfile change", async () => {
    ensureBuilt();
    const fixture = makeProduct("plain", "pnpmapp");
    products.push(fixture);
    // Intentionally omit .gitignore for node_modules so clone-local excludes are exercised.
    const files: Record<string, string> = {
      ".nvmrc": `${process.version}\n`,
      "package.json": `${JSON.stringify({ name: "pnpmapp", scripts: { check: "test -f node_modules/installed.txt" } }, null, 2)}\n`,
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# v1\n"
    };
    for (const [path, contents] of Object.entries(files)) {
      writeFileSync(join(fixture.productRoot, path), contents);
    }
    git(fixture.productRoot, "add", "-A");
    git(fixture.productRoot, "commit", "-qm", "initial pnpm project");
    git(fixture.productRoot, "push", "-q", "origin", "main");
    const remoteUrl = "https://github.com/acme/pnpmapp.git";
    git(fixture.productRoot, "remote", "set-url", "origin", remoteUrl);
    git(fixture.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");

    const binDir = join(fixture.workspaceRoot, "fake-bin");
    const oldNodeDir = join(fixture.workspaceRoot, "old-node");
    const logPath = join(fixture.workspaceRoot, "pnpm-calls.log");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(oldNodeDir, { recursive: true });
    writeFileSync(join(oldNodeDir, "node"), "#!/bin/sh\necho v16.18.0\n", { mode: 0o755 });
    writeFileSync(
      join(binDir, "pnpm"),
      `#!/bin/sh
set -eu
if [ "\${1:-}" = "install" ]; then
  printf "%s|%s|%s\\n" "$PWD" "$*" "$(node --version)" >> ${JSON.stringify(logPath)}
  mkdir -p node_modules
  cp pnpm-lock.yaml node_modules/installed.txt
  exit 0
fi
if [ "\${1:-}" = "run" ] && [ "\${2:-}" = "check" ]; then
  test -f node_modules/installed.txt
  exit 0
fi
exit 1
`,
      { mode: 0o755 }
    );
    const customEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${oldNodeDir}:${binDir}:${process.env.PATH ?? ""}`
    };
    const readCalls = (): string[] =>
      existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean) : [];
    const currentTip = () => git(fixture.productRoot, "rev-parse", "HEAD");
    const localRunner = async (argv: readonly string[]) => {
      if (argv.includes("ls-remote")) return { exitCode: 0, stdout: `${currentTip()}\trefs/heads/main\n`, stderr: "" };
      return runner(argv);
    };

    // 1. Noninteractive onboard without saved or declared approval installs nothing and says so.
    const unapprovedOut: string[] = [];
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "codex,claude", "--profile", "reviewed"], {
        home: null,
        processRunner: localRunner,
        io: { env: customEnv, stdout: (s) => unapprovedOut.push(s), stderr: (s) => unapprovedOut.push(s) }
      })
    ).toBe(0);
    expect(readCalls()).toEqual([]);
    expect(unapprovedOut.join("")).toContain("product dependencies are not installed");

    // 2. Dry-run install with declared approval previews without invoking pnpm or writing receipts.
    const declareDry = writeDeclaration(fixture.workspaceRoot, {
      dependencyInstall: { argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." }
    }, "dry-deps");
    const dryOut: string[] = [];
    install({
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["codex", "claude"],
      profile: "reviewed",
      declarePath: declareDry,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: true,
      home: null,
      env: customEnv,
      log: (s) => dryOut.push(s)
    });
    expect(readCalls()).toEqual([]);
    expect(dryOut.join("")).toContain("would install dependencies");

    // 3. Interactive onboard: approve proposed install once, select checks with Both timing.
    const changeAnswers = [
      "Change settings",
      "Approve pnpm install --frozen-lockfile in .",
      "Change build and test commands",
      "pnpm checks — package.json",
      "Both"
    ];
    const approvedOut: string[] = [];
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "codex,claude", "--profile", "reviewed"], {
        home: null,
        processRunner: localRunner,
        choose: async (question) => (question.includes("GitHub account") ? null : changeAnswers.shift() ?? null),
        ask: async () => null,
        io: { env: customEnv, stdout: (s) => approvedOut.push(s), stderr: (s) => approvedOut.push(s) }
      }),
      approvedOut.join("")
    ).toBe(0);
    expect(readCalls()).toHaveLength(2);
    const codexClone = agentCloneDirectory(fixture.workspaceRoot, "pnpmapp", "codex");
    const claudeClone = agentCloneDirectory(fixture.workspaceRoot, "pnpmapp", "claude");
    for (const clone of [codexClone, claudeClone]) {
      expect(readCalls()).toContain(`${realpathSync(clone)}|install --frozen-lockfile|${process.version}`);
      expect(git(clone, "status", "--porcelain")).toBe("");
      // Route clone fetches to the local bare origin for offline issue-start tests.
      git(clone, "config", "--local", `url.${fixture.originPath}.insteadOf`, remoteUrl);
    }
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");

    const configPath = join(dirname(fixture.productRoot), "coord-runtime", "config.json");
    const savedConfig = readConfig(configPath);
    expect(savedConfig.dependencyInstall).toEqual({ argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." });
    expect(savedConfig.checks[0]).toEqual({ name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "." });

    // Every agent clone passes its pre-commit check with no manual step.
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = customEnv.PATH;
      for (const clone of [codexClone, claudeClone]) {
        expect(runVerifyPhase({ clone, config: savedConfig, phase: "precommit", log: () => undefined })).toEqual({ ok: true });
      }
    } finally {
      process.env.PATH = oldPath;
    }

    // 4. Re-onboarding keeps the saved choice and skips both up-to-date clones.
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "codex,claude", "--profile", "reviewed"], {
        home: null,
        processRunner: localRunner,
        io: { env: customEnv, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readCalls()).toHaveLength(2);

    // 5. Fresh issue start succeeds with untracked node_modules (excluded locally), skips up-to-date clones,
    //    while unrelated untracked work still blocks checkout; resume never reruns install.
    writeFileSync(join(codexClone, "unrelated.txt"), "dirty\n");
    const blockedErrors: string[] = [];
    expect(
      await runCli(["1", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env: customEnv, stdout: () => undefined, stderr: (s) => blockedErrors.push(s) }
      })
    ).toBe(2);
    expect(blockedErrors.join("")).toContain("unrelated.txt");
    rmSync(join(codexClone, "unrelated.txt"));

    expect(
      await runCli(["1", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env: customEnv, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readCalls()).toHaveLength(2);
    const issue1Paths = issueRuntimePaths(dirname(configPath), 1);
    expect(readStartState(issue1Paths).checks[0]).toEqual({
      name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "."
    });
    // Resume issue 1 never reruns dependency install.
    expect(
      await runCli(["1", "--product", fixture.productRoot], {
        home: null,
        processRunner: async () => { throw new Error("resume must not refetch"); },
        makeRunLoop: fakeLoop,
        io: { env: customEnv, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readCalls()).toHaveLength(2);

    // 6. Delete node_modules in only one clone; next fresh issue refreshes only that clone.
    rmSync(join(codexClone, "node_modules"), { recursive: true, force: true });
    expect(
      await runCli(["2", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env: customEnv, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readCalls()).toHaveLength(3);
    expect(readCalls().at(-1)).toContain(realpathSync(codexClone));

    // 7. Push a lockfile change on the shared branch; next fresh issue refreshes both clones.
    writeFileSync(join(fixture.productRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n# v2\n");
    git(fixture.productRoot, "add", "pnpm-lock.yaml");
    git(fixture.productRoot, "commit", "-qm", "update lockfile");
    git(fixture.productRoot, "push", "-q", fixture.originPath, "main");
    expect(
      await runCli(["3", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env: customEnv, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readCalls()).toHaveLength(5);
    for (const clone of [codexClone, claudeClone]) {
      expect(readFileSync(join(clone, "node_modules/installed.txt"), "utf8")).toContain("# v2");
    }
  }, 45_000);

  it("supports subfolder installs with nested .nvmrc, doctor registration, failure output tails, retry after partial output, and tracked-file recovery", async () => {
    ensureBuilt();
    const fixture = makeProduct("plain", "subapp");
    products.push(fixture);
    const nvmDir = join(fixture.workspaceRoot, "nvm");
    const node95 = join(nvmDir, "versions/node/v95.1.0/bin");
    const node94 = join(nvmDir, "versions/node/v94.1.0/bin");
    for (const [dir, ver] of [[node95, "v95.1.0"], [node94, "v94.1.0"]] as const) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "node"), `#!/bin/sh\necho ${ver}\n`, { mode: 0o755 });
    }
    const modeFile = join(fixture.workspaceRoot, "mode.txt");
    const runLog = join(fixture.workspaceRoot, "sub-runs.log");
    writeFileSync(modeFile, "ok\n");
    writeFileSync(join(fixture.productRoot, ".gitignore"), "client/vendor/\n");
    mkdirSync(join(fixture.productRoot, "client"), { recursive: true });
    writeFileSync(join(fixture.productRoot, "client/.nvmrc"), "95\n");
    writeFileSync(join(fixture.productRoot, "client/tracked.txt"), "original\n");
    writeFileSync(
      join(fixture.productRoot, "client/setup.sh"),
      `#!/bin/sh
set -eu
MODE=$(cat ${JSON.stringify(modeFile)})
printf "%s|%s|%s\\n" "$PWD" "$(node --version)" "$MODE" >> ${JSON.stringify(runLog)}
if [ "$MODE" = "fail-partial" ]; then
  mkdir -p vendor
  echo partial > vendor/partial.txt
  i=1
  while [ "$i" -le 40 ]; do
    echo "verbose build line $i"
    i=$((i + 1))
  done
  echo "FINAL DIAGNOSTIC: package fetch failed" >&2
  exit 7
fi
if [ "$MODE" = "mutate-zero" ]; then
  mkdir -p vendor
  echo ok > vendor/ok.txt
  echo tampered > tracked.txt
  echo added > new-staged.txt
  git add new-staged.txt
  exit 0
fi
if [ "$MODE" = "mutate-nonzero" ]; then
  echo tampered > tracked.txt
  echo added > new-staged.txt
  git add new-staged.txt
  echo "MUTATING FAILURE" >&2
  exit 3
fi
mkdir -p vendor
echo "$(node --version)" > vendor/ok.txt
`,
      { mode: 0o755 }
    );
    git(fixture.productRoot, "add", "-A");
    git(fixture.productRoot, "commit", "-qm", "add subfolder install project");
    git(fixture.productRoot, "push", "-q", "origin", "main");
    const remoteUrl = "https://github.com/acme/subapp.git";
    git(fixture.productRoot, "remote", "set-url", "origin", remoteUrl);
    git(fixture.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");

    const declarePath = writeDeclaration(fixture.workspaceRoot, {
      verify: { precommit: [], prepush: [] },
      checks: [{ name: "check", argv: ["true"] }],
      dependencyInstall: { argv: ["./setup.sh"], cwd: "client", outputPath: "vendor" }
    }, "subapp-declare");
    const env: NodeJS.ProcessEnv = { ...process.env, NVM_DIR: nvmDir };
    const readRuns = () => existsSync(runLog) ? readFileSync(runLog, "utf8").trim().split("\n").filter(Boolean) : [];
    const currentTip = () => git(fixture.productRoot, "rev-parse", "HEAD");
    const localRunner = async (argv: readonly string[]) => {
      if (argv.includes("ls-remote")) return { exitCode: 0, stdout: `${currentTip()}\trefs/heads/main\n`, stderr: "" };
      return runner(argv);
    };

    // 1. Onboard with relative subfolder script + nested .nvmrc: doctor passes and owner locator is recorded.
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declarePath], {
        home: null,
        processRunner: localRunner,
        io: { env, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    const clone = agentCloneDirectory(fixture.workspaceRoot, "subapp", "claude");
    const configPath = join(dirname(fixture.productRoot), "coord-runtime", "config.json");
    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(realpathSync(configPath));
    expect(readFileSync(join(clone, "client/vendor/ok.txt"), "utf8").trim()).toBe("v95.1.0");
    expect(readRuns()).toHaveLength(1);
    git(clone, "config", "--local", `url.${fixture.originPath}.insteadOf`, remoteUrl);

    // 2. Repeat onboard skips; changing client/.nvmrc invalidates receipt and reinstalls with v94.1.0.
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declarePath], {
        home: null,
        processRunner: localRunner,
        io: { env, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readRuns()).toHaveLength(1);

    writeFileSync(join(fixture.productRoot, "client/.nvmrc"), "94\n");
    git(fixture.productRoot, "add", "client/.nvmrc");
    git(fixture.productRoot, "commit", "-qm", "switch nested nvmrc");
    git(fixture.productRoot, "push", "-q", fixture.originPath, "main");
    expect(
      await runCli(["1", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readRuns()).toHaveLength(2);
    expect(readFileSync(join(clone, "client/vendor/ok.txt"), "utf8").trim()).toBe("v94.1.0");

    // 3. Delete indicator, fail refresh with verbose output + partial output recreation:
    //    must fail nonzero naming clone & tail, create no runtime, and retry cleanly when fixed.
    rmSync(join(clone, "client/vendor"), { recursive: true, force: true });
    writeFileSync(modeFile, "fail-partial\n");
    const failErr: string[] = [];
    expect(
      await runCli(["2", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env, stdout: () => undefined, stderr: (s) => failErr.push(s) }
      })
    ).not.toBe(0);
    const failText = failErr.join("");
    expect(failText).toContain(clone);
    expect(failText).toContain("FINAL DIAGNOSTIC: package fetch failed");
    expect(existsSync(issueRuntimePaths(dirname(configPath), 2).issueRoot)).toBe(false);
    expect(existsSync(cloneDependencyReceiptPath(clone).receiptPath)).toBe(false);
    // Partial output exists on disk, yet retrying must still execute because prior receipt was invalidated.
    expect(existsSync(join(clone, "client/vendor/partial.txt"))).toBe(true);
    writeFileSync(modeFile, "ok\n");
    expect(
      await runCli(["2", "--product", fixture.productRoot], {
        home: null,
        processRunner: localRunner,
        makeRunLoop: fakeLoop,
        io: { env, stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    expect(readRuns()).toHaveLength(4);

    // 4. Tracked mutation on BOTH exit 0 and nonzero exit restores tracked file, unstages new file, and fails.
    for (const mode of ["mutate-zero", "mutate-nonzero"] as const) {
      rmSync(join(clone, "client/vendor"), { recursive: true, force: true });
      writeFileSync(modeFile, `${mode}\n`);
      const err: string[] = [];
      expect(
        await runCli(["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declarePath], {
          home: null,
          processRunner: localRunner,
          io: { env, stdout: () => undefined, stderr: (s) => err.push(s) }
        })
      ).not.toBe(0);
      expect(err.join("")).toContain(clone);
      expect(err.join("")).toContain("modified tracked files");
      expect(readFileSync(join(clone, "client/tracked.txt"), "utf8")).toBe("original\n");
      expect(git(clone, "status", "--porcelain", "--untracked-files=no")).toBe("");
      expect(existsSync(join(clone, "client/new-staged.txt"))).toBe(true);
      expect(existsSync(cloneDependencyReceiptPath(clone).receiptPath)).toBe(false);
      rmSync(join(clone, "client/new-staged.txt"));
    }

    // 5. Pending tracked edits refuse install without touching them.
    writeFileSync(modeFile, "ok\n");
    writeFileSync(join(clone, "client/tracked.txt"), "owner edit\n");
    const dirtyErr: string[] = [];
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declarePath], {
        home: null,
        processRunner: localRunner,
        io: { env, stdout: () => undefined, stderr: (s) => dirtyErr.push(s) }
      })
    ).not.toBe(0);
    expect(dirtyErr.join("")).toContain("pending tracked changes");
    expect(readFileSync(join(clone, "client/tracked.txt"), "utf8")).toBe("owner edit\n");
    git(clone, "checkout", "--", "client/tracked.txt");

    // 6. Symlinked subfolder is refused without executing.
    rmSync(join(clone, "client"), { recursive: true, force: true });
    symlinkSync(fixture.workspaceRoot, join(clone, "client"));
    const beforeSymlinkRuns = readRuns().length;
    const symErr: string[] = [];
    expect(
      await runCli(["onboard", fixture.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declarePath], {
        home: null,
        processRunner: localRunner,
        io: { env, stdout: () => undefined, stderr: (s) => symErr.push(s) }
      })
    ).not.toBe(0);
    expect(symErr.join("")).toMatch(/symlink/i);
    expect(readRuns().length).toBe(beforeSymlinkRuns);
    expect(tryGit(fixture.productRoot, "status", "--porcelain").stdout.trim()).toBe("");
  }, 45_000);

  it("covers Yarn PnP clone-local excludes and leaves repositories with no recognized lockfile unchanged", async () => {
    ensureBuilt();
    const pnp = makeProduct("plain", "pnpapp");
    products.push(pnp);
    writeFileSync(join(pnp.productRoot, "package.json"), JSON.stringify({ name: "pnpapp", packageManager: "yarn@4.2.0" }));
    writeFileSync(join(pnp.productRoot, "yarn.lock"), "__metadata:\n  version: 8\n");
    writeFileSync(
      join(pnp.productRoot, "fake-yarn.sh"),
      "#!/bin/sh\nmkdir -p .yarn\necho pnp > .pnp.cjs\necho state > .yarn/install-state.gz\n",
      { mode: 0o755 }
    );
    git(pnp.productRoot, "add", "-A");
    git(pnp.productRoot, "commit", "-qm", "yarn pnp fixture");
    git(pnp.productRoot, "push", "-q", "origin", "main");
    git(pnp.productRoot, "remote", "set-url", "origin", "https://github.com/acme/pnpapp.git");
    git(pnp.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
    const declare = writeDeclaration(pnp.workspaceRoot, {
      verify: { precommit: [], prepush: [] },
      checks: [],
      dependencyInstall: { argv: ["./fake-yarn.sh"], cwd: "." }
    }, "pnp-declare");
    const pnpTip = git(pnp.productRoot, "rev-parse", "HEAD");
    const pnpRunner = async (argv: readonly string[]) =>
      argv.includes("ls-remote") ? { exitCode: 0, stdout: `${pnpTip}\trefs/heads/main\n`, stderr: "" } : runner(argv);

    expect(
      await runCli(["onboard", pnp.productRoot, "--agents", "claude", "--profile", "solo", "--declare", declare], {
        home: null,
        processRunner: pnpRunner,
        io: { stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);
    const pnpClone = agentCloneDirectory(pnp.workspaceRoot, "pnpapp", "claude");
    expect(existsSync(join(pnpClone, ".pnp.cjs"))).toBe(true);
    expect(git(pnpClone, "status", "--porcelain")).toBe("");
    // Issue checkout succeeds with untracked .pnp.cjs and .yarn/install-state.gz excluded locally.
    expect(
      await runCli(["1", "--product", pnp.productRoot], {
        home: null,
        processRunner: pnpRunner,
        makeRunLoop: fakeLoop,
        io: { stdout: () => undefined, stderr: () => undefined }
      })
    ).toBe(0);

    // Repository with no recognized lockfile onboards cleanly as today.
    const plain = product("plainrepo", { "README.md": "# plain\n" });
    const out: string[] = [];
    expect(
      await runCli(["onboard", plain.productRoot, "--agents", "claude", "--profile", "solo"], {
        home: null,
        processRunner: runner,
        io: { stdout: (s) => out.push(s), stderr: (s) => out.push(s) }
      })
    ).toBe(0);
    expect(readConfig(join(dirname(plain.productRoot), "coord-runtime", "config.json")).dependencyInstall).toBeUndefined();
    expect(out.join("")).toContain("product dependencies are not installed");
  }, 30_000);
});
