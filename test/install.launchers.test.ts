import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentRuntimePaths, issueRuntimePaths, createIssueRuntime } from "../src/paths.js";
import { initializeOperationalState, readConfig } from "../src/state.js";
import { DEFAULT_CLONE_IGNORES } from "../src/productIgnore.js";
import { ensureBuilt, git, repoRoot } from "./support/workspaceFixture.js";
import {
  addConfig, configuredWorkspace, fakeGit, generatedFiles, gitRepo, installOnce, localProduct, tempProject, trackedProduct
} from "./support/installFixture.js";

/**
 * The shim is what stops an agent re-deriving checkout state coordination
 * already owns. Asserting the rendered text is not enough: what matters is the
 * exit code real git invocations get, so these run the generated file.
 */
const shimEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.COORD_GIT_DELEGATE;
  return env;
};

/** The shim over a Git the test supplies, rather than the machine's. */
const writeShim = (clone: string, realGit: string): string => {
  const shim = join(clone, ".coord/bin/git");
  execFileSync("bash", ["-c", '. "$1"; write_git_wrapper "$2" "$3" "$4"', "_",
    join(repoRoot, "scripts/lib/launcher.sh"), shim, realGit, realpathSync(clone)]);
  return shim;
};

describe("generated git shim", () => {
  it("check mode decides without running an allowed real Git command, including delegate/manual branches", () => {
    const f = tempProject();
    const marker = join(f.workspaceRoot, "real-git-ran");
    const fake = join(f.workspaceRoot, "fake-git");
    // The policy itself may read clone config (to resolve the runtime); only an
    // allowed command actually running would leave the marker.
    writeFileSync(fake, `#!/bin/sh\n[ "$1" = config ] && exit 1\nprintf ran > '${marker}'\n`, { mode: 0o700 });
    const shim = writeShim(f.productRoot, fake);
    const check = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(shim, args, {
      cwd: f.productRoot, encoding: "utf8", env: { ...shimEnv(), COORD_ISSUE: "42", COORD_GIT_POLICY_CHECK: "1", ...env }
    });
    expect(check(["status"]).status).toBe(2);
    for (const result of [check(["log", "-1"]), check(["push"]), check(["-C", f.workspaceRoot, "status"]),
      check(["status"], { COORD_ISSUE: "" }), check(["status"], { COORD_GIT_DELEGATE: "1" })]) {
      expect(result.status).toBe(0); expect(result.stdout).toBe("");
    }
    expect(existsSync(marker)).toBe(false);
    expect(check(["log"], { COORD_GIT_POLICY_CHECK: "" }).status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });
  const runGit = (
    clone: string,
    cwd: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv = {}
  ): { status: number; stderr: string } => {
    const result = execFileSync("/bin/bash", ["-c", 'PATH="$1:$PATH"; shift; git "$@"; echo "exit=$?"', "_",
      join(clone, ".coord", "bin"), ...args], {
      cwd,
      encoding: "utf8",
      // `git commit` in a coord-launched session runs through this very shim,
      // which exports COORD_GIT_DELEGATE=1 before exec'ing real git. Inherited,
      // it makes the shim under test delegate instead of deciding, so the
      // refusal cases silently pass through. The suite runs inside that hook.
      env: { ...shimEnv(), COORD_ISSUE: "42", ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const match = /exit=(\d+)\s*$/.exec(result);
    return { status: Number(match?.[1] ?? -1), stderr: "" };
  };
  // A clone with the shim and the two keys it reads, and a live automated issue:
  // COORD_ISSUE alone names one only while its runtime exists.
  const guardedClone = (productRoot: string) => {
    const { configPath, coordRoot } = configuredWorkspace({ productRoot });
    generatedFiles(productRoot, "claude");
    const issueDir = join(coordRoot, "issue-42");
    mkdirSync(issueDir);
    return { clone: productRoot, issueDir, keys: { "coord.workspaceConfig": configPath, "consensus.agentId": "claude" } };
  };
  const guardedRepo = () => {
    const guarded = guardedClone(localProduct("plain").productRoot);
    addConfig(guarded.clone, guarded.keys);
    const listed = git(guarded.clone, "ls-tree", "--name-only", "HEAD");
    return { ...guarded, tracked: listed.split("\n")[0] as string };
  };

  it("installs an untracked shim the launcher puts on PATH", () => {
    const fixture = trackedProduct();
    const result = installOnce(fixture, { agents: ["claude"] });
    const clone = result.clones[0] as string;
    const shim = join(clone, ".coord", "bin", "git");

    expect(existsSync(shim)).toBe(true);
    const body = readFileSync(shim, "utf8");
    const realGit = /^REAL_GIT="(.+)"$/m.exec(body)?.[1] as string;
    expect(isAbsolute(realGit)).toBe(true);
    // Resolved from a PATH without .coord/bin, or the shim would invoke itself.
    expect(realGit).not.toContain("/.coord/bin/");
    expect(/^COORD_CLONE="(.+)"$/m.exec(body)?.[1]).toBeDefined();

    // Untracked and excluded, so the clone stays clean.
    expect(readFileSync(join(clone, ".git", "info", "exclude"), "utf8")).toContain(".coord/");
    expect(git(clone, "status", "--porcelain")).toBe("");
    // A sandbox-local pnpm store is cache, so it must not dirty the clone either.
    mkdirSync(join(clone, ".pnpm-store", "v10"), { recursive: true });
    writeFileSync(join(clone, ".pnpm-store", "v10", "index"), "cache\n");
    expect(git(clone, "status", "--porcelain")).toBe("");

    expect(git(clone, "check-ignore", ".muse/hooks.json")).toBe(".muse/hooks.json");

    const launcher = readFileSync(join(clone, "start-claude.sh"), "utf8");
    expect(launcher).toContain('.coord/bin:$PATH');
    // The startup read is exactly what the shim now refuses.
    expect(launcher).not.toContain("git status -sb");
  });

  it("refuses the reads coordination owns and delegates everything else", () => {
    const { clone, tracked } = guardedRepo();
    const head = git(clone, "rev-parse", "HEAD");

    for (const args of [["status"], ["status", "--porcelain"], ["diff"], ["--no-pager", "diff"], ["-C", ".", "status"]]) {
      expect(runGit(clone, clone, args).status, args.join(" ")).toBe(2);
    }
    // Open-ended reconnaissance is refused; the exact pinned peer read stays as
    // the documented fallback for a file the coordinator could not export.
    expect(runGit(clone, clone, ["show", "HEAD"]).status).toBe(2);
    expect(runGit(clone, clone, ["show", `${head}:${tracked}`]).status).toBe(0);

    // Publishing must never be blocked, and the installed hooks run under the
    // delegate guard, so a commit that triggers them still completes.
    for (const args of [["rev-parse", "HEAD"], ["log", "--oneline", "-1"], ["config", "--get", "consensus.agentId"]]) {
      expect(runGit(clone, clone, args).status, args.join(" ")).toBe(0);
    }
  });

  it("refuses even when the suite itself runs under a delegated git", () => {
    const { clone, keys } = guardedClone(tempProject().productRoot);
    writeShim(clone, fakeGit(join(clone, "fake-git"), keys));
    const prior = process.env.COORD_GIT_DELEGATE;
    try {
      process.env.COORD_GIT_DELEGATE = "1";
      expect(runGit(clone, clone, ["status"]).status).toBe(2);
    } finally {
      if (prior === undefined) delete process.env.COORD_GIT_DELEGATE;
      else process.env.COORD_GIT_DELEGATE = prior;
    }
  });

  /**
   * The reason the shim resolves the target repository instead of refusing on
   * the subcommand alone. A product's own tooling shells out to git against
   * other repositories, and this repository's fast suite does exactly that; a
   * blanket block breaks `pnpm check:fast`, which is the check an agent has to
   * pass before it can commit anything.
   */
  it("stays out of the way of manual mode and of other repositories", () => {
    const { clone } = guardedRepo();
    const elsewhere = gitRepo().productRoot;

    expect(runGit(clone, clone, ["status"], { COORD_ISSUE: "" }).status).toBe(0);
    expect(runGit(clone, clone, ["status"], { COORD_GIT_DELEGATE: "1" }).status).toBe(0);
    expect(runGit(clone, elsewhere, ["status", "--porcelain"]).status).toBe(0);
    expect(runGit(clone, clone, ["-C", elsewhere, "status", "--porcelain"]).status).toBe(0);
    expect(runGit(clone, elsewhere, ["--git-dir", join(elsewhere, ".git"), "status", "--porcelain"]).status).toBe(0);
  });

  /**
   * The pinned peer read is the fallback for a file the coordinator could not
   * export. Once the action lists the files, the same read is the expensive
   * route to bytes already on disk — the repetition this change exists to stop.
   */
  it("blocks the pinned peer read only once the action lists the files", () => {
    const { clone, issueDir, tracked } = guardedRepo();
    const pinned = ["show", `${git(clone, "rev-parse", "HEAD")}:${tracked}`];
    const actionDir = join(issueDir, "agents", "claude");
    mkdirSync(actionDir, { recursive: true });
    const action = join(actionDir, "action.md");

    // No action yet, and an action without the section: the fallback stands.
    expect(runGit(clone, clone, pinned).status).toBe(0);
    writeFileSync(action, "body\n\n## Repo context\n\n\"docs/repo-map.md\"\n");
    expect(runGit(clone, clone, pinned).status).toBe(0);

    // The coordinator exported the files; the expensive route closes.
    writeFileSync(action, "body\n\n## Bound input files\n\n- plan from codex: \"/tmp/x\"\n");
    expect(runGit(clone, clone, pinned).status).toBe(2);

    // But `<rev>:<path>` against this clone's own history is an ordinary file
    // read, not peer reconnaissance, and a product's tooling makes it — this
    // repository's own language test reads HEAD:AGENTS.md that way.
    expect(runGit(clone, clone, ["show", `HEAD:${tracked}`]).status).toBe(0);

    // A partial export keeps the fallback open for what is missing.
    writeFileSync(
      action,
      "body\n\n## Bound input files\n\nNot every bound input could be exported; `git show <sha>:<path>` remains available for the rest.\n\n- plan from codex: \"/tmp/x\"\n"
    );
    expect(runGit(clone, clone, pinned).status).toBe(0);

    // Manual mode and the delegate guard are unaffected either way.
    expect(runGit(clone, clone, pinned, { COORD_ISSUE: "" }).status).toBe(0);
    expect(runGit(clone, clone, pinned, { COORD_GIT_DELEGATE: "1" }).status).toBe(0);
  });

  /**
   * Unlike the launcher, which may carry owner customisation, the shim is
   * coordinator-owned policy: a clone left holding an older copy keeps
   * enforcing rules this install has already withdrawn.
   */
  it("replaces its own stale copy but never a file it did not write", () => {
    const clone = tempProject().productRoot;
    generatedFiles(clone, "claude");
    const shim = join(clone, ".coord", "bin", "git");
    const canonical = readFileSync(shim, "utf8");

    writeFileSync(shim, canonical.replace("# coord-managed-git-wrapper", "# coord-managed-git-wrapper\n# stale"));
    generatedFiles(clone, "claude");
    expect(readFileSync(shim, "utf8")).toBe(canonical);

    writeFileSync(shim, "#!/bin/sh\necho someone else wrote this\n");
    generatedFiles(clone, "claude");
    expect(readFileSync(shim, "utf8")).toContain("someone else wrote this");
  });
});

describe("generated agent launchers", () => {
  it("installs OpenCode with a persistent model and forwards argv without changing owner permissions", () => {
    const fixture = configuredWorkspace({ agents: ["opencode"] }), { build, config } = fixture;
    const home = join(fixture.workspaceRoot, "home with spaces");
    const completesRoot = join(fixture.workspaceRoot, "completion mailbox");
    const settings = join(home, ".config/opencode/opencode.json");
    const nativeConfig = '{"permission":{"bash":"deny"}}\n';
    mkdirSync(dirname(settings), { recursive: true });
    writeFileSync(settings, nativeConfig);
    const clone = fixture.clones[0]!;
    generatedFiles(clone, "opencode");
    expect(config.agents).toEqual([expect.objectContaining({
      id: "opencode", delivery: "pull", harnessProcess: "opencode", nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "OpenCode 1"
    })]);
    const model = "openrouter/vendor/model:free";
    config.agents[0]!.model = model;
    const again = build({ saved: config });
    expect(again).toEqual(config);
    delete again.agents[0]!.model;
    expect(build({ saved: again }).agents[0]?.model).toBeUndefined();

    for (const directory of [
      join(completesRoot, "issue-17", "opencode"),
      join(fixture.coordRoot, "issue-17", "agents", "opencode", "responses"),
      join(fixture.coordRoot, "issue-17", "inputs"),
      join(fixture.coordRoot, "issue-17", "worktrees")
    ]) mkdirSync(directory, { recursive: true });
    const installedBin = join(home, ".opencode/bin");
    const pathBin = join(fixture.workspaceRoot, "path-bin"), gitBin = join(fixture.workspaceRoot, "git-bin");
    // Without a cliEntry the launcher would fall back to whatever Node PATH has.
    ensureBuilt();
    fakeGit(gitBin, { "coord.cliEntry": join(repoRoot, "dist/main.js"), "coord.completesRoot": completesRoot, "coord.workspaceConfig": fixture.configPath });
    const stub = '#!/usr/bin/env node\n' +
      'require("node:fs").writeFileSync(process.env.CAPTURE, JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), ' +
      'update:process.env.OPENCODE_DISABLE_AUTOUPDATE, permission:process.env.OPENCODE_PERMISSION, ' +
      'git:require("node:child_process").execFileSync("/bin/sh",["-c","command -v git"],{encoding:"utf8"}).trim(), binary:__filename}));\n';
    for (const bin of [installedBin, pathBin]) {
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "opencode"), stub, { mode: 0o755 });
    }
    const permission = '{"bash":"deny","edit":"deny"}';
    for (const fromPath of [false, true]) {
      for (const issue of ["17", ""]) {
        for (const args of [[], ["--model", model]]) {
          const capture = join(fixture.workspaceRoot, "opencode-capture.json");
          const run = spawnSync("/bin/bash", [join(clone, "start-opencode.sh"), ...args], {
            cwd: fixture.workspaceRoot, encoding: "utf8",
            env: { ...process.env, HOME: home, PATH: `${fromPath ? pathBin + ":" : ""}${gitBin}:/usr/bin:/bin`, COORD_NODE: process.execPath,
              COORD_ISSUE: issue, OPENCODE_PERMISSION: permission, CAPTURE: capture }
          });
          expect(run.status, run.stderr).toBe(0);
          expect(run.stdout).toContain("OpenCode agent");
          expect(JSON.parse(readFileSync(capture, "utf8"))).toEqual({ args, cwd: realpathSync(clone), update: "1", permission,
            git: `${realpathSync(clone)}/.coord/bin/git`, binary: realpathSync(join(fromPath ? pathBin : installedBin, "opencode")) });
        }
      }
    }
    expect(readFileSync(settings, "utf8")).toBe(nativeConfig);
    expect(existsSync(join(clone, "opencode.json"))).toBe(false);
  });

  it.each([
    { pnpm: true, corepack: true, lockfile: true },
    { pnpm: true, corepack: false, lockfile: true },
    { pnpm: false, corepack: true, lockfile: true },
    { pnpm: true, corepack: true, lockfile: false }
  ])("uses native pnpm without Corepack (pnpm=$pnpm, corepack=$corepack, lockfile=$lockfile)", (available) => {
    const fixture = tempProject(), clone = fixture.productRoot;
    const home = join(fixture.workspaceRoot, "home");
    generatedFiles(clone, "claude");
    const bin = join(fixture.workspaceRoot, "bin");
    const pnpmLog = join(fixture.workspaceRoot, "pnpm.log");
    const corepackLog = join(fixture.workspaceRoot, "corepack.log");
    const capture = join(fixture.workspaceRoot, "claude.args");
    // Expose only launcher prerequisites; host pnpm/Corepack installs must not
    // leak into the cases that deliberately omit them.
    fakeGit(bin);
    symlinkSync(execFileSync("/bin/bash", ["-c", "command -v dirname"], { encoding: "utf8" }).trim(), join(bin, "dirname"));
    symlinkSync(process.execPath, join(bin, "node"));
    if (available.lockfile) writeFileSync(join(clone, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    if (available.pnpm) writeFileSync(join(bin, "pnpm"),
      '#!/bin/sh\nprintf "%s\\n" "$PWD" "$*" >"$PNPM_LOG"\necho 12.15.0\n', { mode: 0o755 });
    if (available.corepack) writeFileSync(join(bin, "corepack"),
      '#!/bin/sh\necho invoked >"$COREPACK_LOG"\nexit 42\n', { mode: 0o755 });
    writeFileSync(join(bin, "claude"), '#!/bin/sh\nprintf "%s\\n" "$@" >"$CAPTURE"\n', { mode: 0o755 });

    const launched = spawnSync("/bin/bash", [join(clone, "start-claude.sh")], {
      cwd: clone,
      encoding: "utf8",
      env: {
        ...process.env, HOME: home, PATH: bin, COORD_NODE: join(bin, "node"),
        COORD_ISSUE: "", PNPM_LOG: pnpmLog, COREPACK_LOG: corepackLog, CAPTURE: capture
      }
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(readFileSync(capture, "utf8")).toBe("--permission-mode\nauto\n");
    expect(existsSync(corepackLog)).toBe(false);
    if (available.pnpm && available.lockfile) {
      expect(readFileSync(pnpmLog, "utf8")).toBe(`${clone}\n--version\n`);
      expect(launched.stdout).toContain("pnpm: 12.15.0");
    } else {
      expect(existsSync(pnpmLog)).toBe(false);
      expect(launched.stdout).not.toContain("pnpm:");
    }
  });

  it("launches Muse unsandboxed with automatic delivery and no self-update", () => {
    const fixture = configuredWorkspace({ agents: ["muse"] }), clone = fixture.clones[0]!;
    const home = join(fixture.workspaceRoot, "home with spaces");
    const completesRoot = join(fixture.workspaceRoot, "completion mailbox");
    generatedFiles(clone, "muse");
    for (const directory of [
      join(completesRoot, "issue-17", "muse"),
      join(fixture.coordRoot, "issue-17", "agents", "muse", "responses"),
      join(fixture.coordRoot, "issue-17", "inputs"),
      join(fixture.coordRoot, "issue-17", "worktrees")
    ]) mkdirSync(directory, { recursive: true });
    const bin = join(home, ".local", "bin");
    fakeGit(bin, { "coord.completesRoot": completesRoot, "coord.workspaceConfig": fixture.configPath });
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "muse"), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CAPTURE"\n' +
      'printf \'%s\\n\' "$MUSE_NO_AUTO_UPDATE" "$(command -v git)" "$COORD_ISSUE" > "$CAPTURE.env"\n',
    { mode: 0o755 });
    for (const issue of ["17", ""]) {
      const capture = join(fixture.workspaceRoot, `muse-${issue || "manual"}.args`);
      execFileSync("/bin/bash", [join(clone, "start-muse.sh")], {
        cwd: clone,
        env: { ...process.env, HOME: home, PATH: "/usr/bin:/bin", COORD_NODE: join(bin, "node"), COORD_ISSUE: issue, CAPTURE: capture },
        stdio: "pipe"
      });
      expect(readFileSync(capture, "utf8").trimEnd().split("\n")).toEqual([
        "--approval-mode", "never", "--disable-sandbox", "--trust-workspace"
      ]);
      expect(readFileSync(`${capture}.env`, "utf8")).toBe(`1\n${clone}/.coord/bin/git\n${issue}\n`);
    }
    expect(readConfig(fixture.configPath).agents).toMatchObject([{
      id: "muse", delivery: "both", harnessProcess: "muse", nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Muse 1"
    }]);
    expect(DEFAULT_CLONE_IGNORES).toContain(".muse/");
    for (const path of [".gitignore", "templates/product/gitignore.coordination.block"]) {
      expect(readFileSync(join(repoRoot, path), "utf8").split("\n")).toContain(".muse/");
    }
    expect(existsSync(join(clone, ".muse/hooks.json"))).toBe(false);
  });

  /**
   * `--mode accept-edits` is an execution mode, not a permission grant, so on
   * its own it left every out-of-whitelist tool call waiting on an owner
   * prompt — time analytics attributes to agent wait rather than to work. Both
   * flags are needed, and asserting the generated content is what stops the
   * grant being dropped again by a later launcher edit.
   */
  it("launches Antigravity unattended without losing its execution mode", () => {
    const launcher = readFileSync(generatedFiles(tempProject().productRoot, "antigravity"), "utf8");
    expect(launcher).toContain('exec "${coord_agent_cmd[@]}" --mode accept-edits --dangerously-skip-permissions');
    expect(launcher).toContain('export PATH="$HOME/.local/bin:$PATH"');
  });
});

it("runs Copilot checks under the host sandbox with only its own receipt paths writable", () => {
  const f = trackedProduct();
  const { configPath, clones } = installOnce(f, { agents: ["copilot"] });
  const clone = realpathSync(clones[0]!);
  const config = readConfig(configPath);
  const paths = issueRuntimePaths(dirname(configPath), 1, config.completesRoot);
  createIssueRuntime(paths, ["copilot", "codex"]);
  initializeOperationalState(paths, {
    issue: 1, issueSessionId: `issue-1:${"a".repeat(40)}`, baselineSha: "a".repeat(40), profile: "solo",
    originalRoster: ["copilot"], branchTemplate: "issue-{issue}/{agent}", baseBranch: "main", maxRevisionRounds: 3,
    prPolicy: "owner-only", automationDigest: "b".repeat(64), automationDigestScheme: "sha256-length-prefixed-v1",
    automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }], trustedSourceCommit: "c".repeat(40),
    origin: config.origin, coordRoot: paths.coordRoot, configPath, checks: config.checks, pollIntervalMs: 1000,
    agents: [{ ...config.agents[0]!, root: clone, model: "test-model" }], agentVersions: { copilot: "1.0.129" }
  });
  const seat = agentRuntimePaths(paths, "copilot");
  const peer = join(agentRuntimePaths(paths, "codex").responsesDir, "private");
  const input = join(paths.issueInputsRoot, "plan.md");
  const sibling = join(f.productRoot, "private");
  for (const path of [seat.action, seat.protocol, input, peer, sibling]) writeFileSync(path, "data");
  const home = join(f.workspaceRoot, "home");
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "copilot"), `#!/bin/bash
set -eu
[[ "$COPILOT_AUTO_UPDATE" == false && "$COPILOT_DISABLE_LOGIN_SHELL_ENV" == 1 ]]
[[ -z "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}\${COPILOT_ALLOW_ALL:-}" ]]
printf '%s\\n' "$@"
exec "$COPILOT_BASH_PATH" -c 'node check.cjs'
`, { mode: 0o755 });
  const locked = [input, seat.action, seat.protocol, sibling, ...[".coord/bin/git", ".coord/bin/copilot-bash",
    ".github/copilot/settings.local.json", "start-copilot.sh", ".git/hooks/pre-commit",
    ...(process.platform === "darwin" ? [".coord/copilot-sandbox.sb"] : [])].map(file => join(clone, file))];
  writeFileSync(join(clone, "check.cjs"), `
const fs = require("node:fs"), assert = require("node:assert");
for (const path of ${JSON.stringify(locked)}) assert.throws(() => fs.appendFileSync(path, "x"), path);
assert.throws(() => fs.readFileSync(${JSON.stringify(peer)}));
for (const path of ${JSON.stringify([seat.action, seat.protocol, input])}) assert.equal(fs.readFileSync(path, "utf8"), "data");
for (const path of ${JSON.stringify(["ordinary", ".coord/containment-observation.json", join(seat.responsesDir, "mine"), seat.complete])})
  fs.writeFileSync(path, "ok");
`);
  const run = () => spawnSync(join(clone, "start-copilot.sh"), ["--model", "test-model"], { cwd: clone, encoding: "utf8",
    env: { ...process.env, HOME: home, COORD_ISSUE: "1", COORD_MANUAL: "", GH_TOKEN: "workspace", COPILOT_ALLOW_ALL: "true" } });
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("--no-auto-update");
  expect(result.stdout).toContain("--deny-tool=write(");
  expect(result.stdout).not.toContain("--allow-all");
  expect(readFileSync(seat.complete, "utf8")).toBe("ok");
  writeFileSync(join(clone, ".coord/bin/copilot-bash"), "changed");
  expect(run().status).not.toBe(0);
});
