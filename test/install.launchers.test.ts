import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig, readCursorsState, readStartState, writeCursorsState } from "../src/state.js";
import { DEFAULT_CLONE_IGNORES } from "../src/productIgnore.js";
import {
  checkCopilotSandboxHost,
  COPILOT_SANDBOX_PROFILE_MARKER,
  effectOptions,
  prepareCopilotTempDir,
  renderCopilotMacSandboxProfile,
  writeCopilotBashWrapper,
  writeCopilotMacSandboxProfile,
  writeGhWrapper
} from "../src/setupWorkspace.js";
import { ensureBuilt, git, repoRoot } from "./support/workspaceFixture.js";
import { fixture as runLoopFixture, seedPendingPublication } from "./support/runLoopFixture.js";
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
    const stub = `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv.slice(2);
const probes = process.env.CAPTURE + ".probes";
if (args.at(-1) === "--help") {
  fs.appendFileSync(probes, args.join(" ") + "\\n");
  const mode = process.env.HELP_MODE;
  if (mode === "fail" || (mode === "fail-mini" && args[0] === "mini")) process.exit(1);
  console.log("Options:");
  console.log(mode === "old" ? "  -m, --model  model" :
    args[0] === "mini" && mode !== "unsupported" ? "  --model, -m string" : "  Use mini with --model to choose a model");
  process.exit(0);
}
fs.writeFileSync(process.env.CAPTURE, JSON.stringify({args, cwd:process.cwd(), issue:process.env.COORD_ISSUE,
  update:process.env.OPENCODE_DISABLE_AUTOUPDATE, permission:process.env.OPENCODE_PERMISSION,
  git:require("node:child_process").execFileSync("/bin/sh",["-c","command -v git"],{encoding:"utf8"}).trim(), binary:__filename}));
`;
    for (const bin of [installedBin, pathBin]) {
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "opencode"), stub, { mode: 0o755 });
    }
    const permission = '{"bash":"deny","edit":"deny"}';
    const both = "--help\nmini --help\n";
    const cases = [
      { mode: "v2", args: [], probes: "" },
      { mode: "v2", args: ["--model", model], probes: both, mini: true },
      { mode: "old", args: [], probes: "" },
      { mode: "old", args: ["--model", model], probes: "--help\n" },
      { mode: "v2", args: ["--standalone", "-m", model], probes: both, mini: true },
      { mode: "v2", args: ["--prompt", "mini", "--model", model], probes: both, mini: true },
      { mode: "v2", args: ["--log-level", "info", "run", "--model", model], probes: "" },
      { mode: "v2", args: ["mini", "--model", model], probes: "" },
      { mode: "v2", args: ["--standalone", "--", "--model", model], probes: "" },
      { mode: "fail", args: ["--model", model], probes: "--help\n", warning: "opencode --help failed or timed out" },
      { mode: "fail-mini", args: ["--model", model], probes: both, warning: "opencode mini --help failed or timed out" },
      { mode: "unsupported", args: ["--model", model], probes: both, warning: "neither opencode nor opencode mini lists --model" }
    ];
    for (const [i, { mode, args, probes, mini, warning }] of cases.entries()) {
      const fromPath = mode === "old", issue = fromPath ? "" : "17";
      const capture = join(fixture.workspaceRoot, `opencode-${i}.json`);
      const run = spawnSync("/bin/bash", [join(clone, "start-opencode.sh"), ...args], {
        cwd: fixture.workspaceRoot, encoding: "utf8",
        env: { ...process.env, HOME: home, PATH: `${fromPath ? pathBin + ":" : ""}${gitBin}:/usr/bin:/bin`, COORD_NODE: process.execPath,
          COORD_ISSUE: issue, OPENCODE_PERMISSION: permission, CAPTURE: capture, HELP_MODE: mode }
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("OpenCode agent");
      if (warning) expect(run.stderr).toContain(`WARNING: ${warning}`);
      else expect(run.stderr).not.toContain("WARNING:");
      if (issue) expect(run.stdout).toContain(`Completion mailbox: ${join(completesRoot, "issue-17", "opencode")}`);
      const log = capture + ".probes";
      expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe(probes);
      expect(JSON.parse(readFileSync(capture, "utf8"))).toEqual({ args: mini ? ["mini", ...args] : args, cwd: realpathSync(clone), issue, update: "1", permission,
        git: `${realpathSync(clone)}/.coord/bin/git`, binary: realpathSync(join(fromPath ? pathBin : installedBin, "opencode")) });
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
      const settings = issue ? [] : ["--model", "muse-wonder-1.0", "--effort", "high"];
      execFileSync("/bin/bash", [join(clone, "start-muse.sh"), ...settings], {
        cwd: clone,
        env: { ...process.env, HOME: home, PATH: "/usr/bin:/bin", COORD_NODE: join(bin, "node"), COORD_ISSUE: issue, CAPTURE: capture },
        stdio: "pipe"
      });
      expect(readFileSync(capture, "utf8").trimEnd().split("\n")).toEqual([
        "--approval-mode", "never", "--disable-sandbox", "--trust-workspace",
        ...(issue ? [] : ["--model", "muse-wonder-1.0", "--reasoning-effort", "high"])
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

  it("launches Copilot with least-privilege rules, sign-in isolation, gh wrapper, and fail-closed preflight", () => {
    const fixture = configuredWorkspace({ agents: ["copilot"] });
    const clone = fixture.clones[0]!;
    const home = join(fixture.workspaceRoot, "home");
    const localBin = join(home, ".local", "bin");
    const stubBin = join(fixture.workspaceRoot, "stub-bin");
    mkdirSync(localBin, { recursive: true });
    mkdirSync(stubBin, { recursive: true });
    generatedFiles(clone, "copilot");
    const opts = effectOptions(() => undefined, false);
    writeGhWrapper({ installRoot: repoRoot, clone, options: opts });
    writeCopilotBashWrapper({ installRoot: repoRoot, clone, options: opts });

    const issueRoot = join(fixture.coordRoot, "issue-17");
    const agentDir = join(issueRoot, "agents", "copilot");
    const responses = join(agentDir, "responses");
    const inputs = join(issueRoot, "inputs");
    const worktrees = join(issueRoot, "worktrees");
    const completesRoot = join(fixture.workspaceRoot, "completes[box]");
    const drop = join(completesRoot, "issue-17", "copilot");
    const sandboxTmp = join(fixture.workspaceRoot, "copilot-sandbox-tmp");
    for (const dir of [responses, inputs, worktrees, drop, sandboxTmp]) mkdirSync(dir, { recursive: true });

    const fakeCoord = join(fixture.workspaceRoot, "fake-coord");
    mkdirSync(join(fakeCoord, "dist"), { recursive: true });
    mkdirSync(join(fakeCoord, "scripts/lib"), { recursive: true });
    writeFileSync(join(fakeCoord, "scripts/lib/node-runtime.sh"), readFileSync(join(repoRoot, "scripts/lib/node-runtime.sh")), { mode: 0o755 });
    const fakeCli = join(fakeCoord, "dist/main.js");
    writeFileSync(
      fakeCli,
      `if (process.env.FAIL_COPILOT_LAUNCH === "1") { console.error("blocked by conflict"); process.exit(1); }
if (!process.env.COORD_ISSUE || process.env.COORD_MANUAL === "1") {
  console.log("manual");
  process.exit(0);
}
const lines = [
  ...(process.env.OMIT_SETTING === "model" ? [] : ["model=gpt-5.4"]),
  ...(process.env.OMIT_SETTING === "effort" ? [] : ["effort=high"]),
  "clone=" + ${JSON.stringify(realpathSync(clone))},
  "coord_root=" + ${JSON.stringify(realpathSync(fixture.coordRoot))},
  "completes_root=" + ${JSON.stringify(realpathSync(completesRoot))},
  "workspace_config=" + ${JSON.stringify(realpathSync(fixture.configPath))},
  "issue_root=" + ${JSON.stringify(realpathSync(issueRoot))},
  "agent_dir=" + ${JSON.stringify(realpathSync(agentDir))},
  "inputs=" + ${JSON.stringify(realpathSync(inputs))},
  "worktrees=" + ${JSON.stringify(realpathSync(worktrees))},
  "responses=" + ${JSON.stringify(realpathSync(responses))},
  "drop=" + ${JSON.stringify(realpathSync(drop))},
  ...(process.env.OMIT_SETTING === "tmp" ? [] : ["tmp=" + ${JSON.stringify(realpathSync(sandboxTmp))}]),
  "launcher=" + (process.env.CUSTOM_LAUNCHER || ${JSON.stringify(join(realpathSync(clone), "start-copilot.sh"))}),
  ...(process.platform === "darwin" ? ["sandbox_profile=" + ${JSON.stringify(join(realpathSync(clone), ".coord/copilot-sandbox.sb"))}] : []),
  "allow_shell=pnpm"
];
if (process.env.EXPECT_RUNTIME && process.env.COORD_COPILOT_RUNTIME !== process.env.EXPECT_RUNTIME) {
  console.error("missing COORD_COPILOT_RUNTIME");
  process.exit(1);
}
console.log(lines.join("\\n"));
`
    );
    fakeGit(stubBin, {
      "coord.cliEntry": fakeCli,
      "coord.completesRoot": completesRoot,
      "coord.workspaceConfig": fixture.configPath,
      "coord.githubAccount": "octocat"
    });
    symlinkSync(process.execPath, join(stubBin, "node"));
    const ghLog = join(fixture.workspaceRoot, "gh.log");
    writeFileSync(
      join(stubBin, "gh"),
      `#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "token" ]; then echo "tok-workspace-secret"; exit 0; fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo "octocat"; exit 0; fi
printf '%s|%s\\n' "$*" "\${GH_TOKEN:-}" >> ${JSON.stringify(ghLog)}
`,
      { mode: 0o755 }
    );
    const capture = join(fixture.workspaceRoot, "copilot-capture.json");
    writeFileSync(
      join(localBin, "copilot"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const cp = require("node:child_process");
fs.writeFileSync(process.env.CAPTURE, JSON.stringify({
  args: process.argv.slice(2),
  autoUpdate: process.env.COPILOT_AUTO_UPDATE,
  disableLoginEnv: process.env.COPILOT_DISABLE_LOGIN_SHELL_ENV,
  allowAll: process.env.COPILOT_ALLOW_ALL ?? null,
  ghToken: process.env.GH_TOKEN ?? null,
  githubToken: process.env.GITHUB_TOKEN ?? null,
  copilotToken: process.env.COPILOT_GITHUB_TOKEN ?? null,
  bashPath: process.env.COPILOT_BASH_PATH ?? null,
  agentSessionId: process.env.COPILOT_AGENT_SESSION_ID ?? null,
  hookDepth: process.env.COPILOT_HOOK_DEPTH ?? null,
  copilotRuntime: process.env.COORD_COPILOT_RUNTIME ?? null,
  sandboxTmp: process.env.COORD_COPILOT_SANDBOX_TMP ?? null,
  sandboxLauncher: process.env.COORD_COPILOT_SANDBOX_LAUNCHER ?? null,
  gitWhich: cp.execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(),
  ghWhich: cp.execFileSync("/bin/sh", ["-c", "command -v gh"], { encoding: "utf8" }).trim()
}));
`,
      { mode: 0o755 }
    );

    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      PATH: `${stubBin}:/usr/bin:/bin`,
      COORD_NODE: join(stubBin, "node"),
      CAPTURE: capture,
      COPILOT_ALLOW_ALL: "1",
      COPILOT_AGENT_SESSION_ID: "outer-session",
      COPILOT_HOOK_DEPTH: "1",
      COPILOT_GITHUB_TOKEN: "copilot-own-token",
      GH_TOKEN: "ambient-gh-token",
      GITHUB_TOKEN: "ambient-github-token"
    };

    // Generated launcher surfaces the read-only --protocol fallback in its banner.
    expect(readFileSync(join(clone, "start-copilot.sh"), "utf8")).toContain("coord next --issue <n> --protocol");

    // Issue mode launch: scoped grants, glob-escaped paths, no --allow-all, stripped repo tokens & outer Copilot session vars.
    const launcher = join(clone, "start-copilot.sh");
    const settings = ["--model", "gpt-5.4", "--effort", "high"];
    const vendorSettings = ["--model", "gpt-5.4", "--reasoning-effort", "high"];
    const issueRun = spawnSync("/bin/bash", [launcher, ...settings], {
      cwd: clone,
      encoding: "utf8",
      env: {
        ...baseEnv,
        COORD_ISSUE: "17",
        COORD_MANUAL: "",
        COORD_COPILOT_RUNTIME: realpathSync(fixture.coordRoot),
        EXPECT_RUNTIME: realpathSync(fixture.coordRoot)
      }
    });
    expect(issueRun.status, issueRun.stderr).toBe(0);
    const data = JSON.parse(readFileSync(capture, "utf8")) as {
      args: string[];
      autoUpdate: string;
      disableLoginEnv: string;
      allowAll: string | null;
      ghToken: string | null;
      githubToken: string | null;
      copilotToken: string | null;
      bashPath: string | null;
      agentSessionId: string | null;
      hookDepth: string | null;
      copilotRuntime: string | null;
      sandboxTmp: string | null;
      sandboxLauncher: string | null;
      gitWhich: string;
      ghWhich: string;
    };
    expect(data.autoUpdate).toBe("false");
    expect(data.disableLoginEnv).toBe("1");
    expect(data.allowAll).toBeNull();
    expect(data.agentSessionId).toBeNull();
    expect(data.hookDepth).toBeNull();
    expect(data.copilotRuntime).toBeNull();
    expect(data.sandboxTmp).toBe(realpathSync(sandboxTmp));
    expect(data.sandboxLauncher).toBe(join(realpathSync(clone), "start-copilot.sh"));
    expect(data.ghToken).toBeNull();
    expect(data.githubToken).toBeNull();
    expect(data.copilotToken).toBe("copilot-own-token");
    expect(data.bashPath).toBe(join(realpathSync(clone), ".coord/bin/copilot-bash"));
    expect(data.gitWhich).toBe(join(realpathSync(clone), ".coord/bin/git"));
    expect(data.ghWhich).toBe(join(realpathSync(clone), ".coord/bin/gh"));
    expect(data.args).toContain("--no-auto-update");
    expect(data.args.slice(-4)).toEqual(vendorSettings);
    for (const forbidden of ["--allow-all", "--allow-all-tools", "--allow-all-paths", "--allow-all-urls", "--allow-tool=shell"]) {
      expect(data.args).not.toContain(forbidden);
    }
    const addDirs = data.args.flatMap((arg, i) => (arg === "--add-dir" ? [data.args[i + 1]] : []));
    expect(addDirs).toEqual([realpathSync(drop), realpathSync(responses), realpathSync(inputs), realpathSync(worktrees)]);
    expect(addDirs).not.toContain(realpathSync(sandboxTmp));
    expect(addDirs).not.toContain(realpathSync(agentDir));
    expect(addDirs).not.toContain(realpathSync(fixture.coordRoot));
    expect(data.args.some((arg) => arg.includes(realpathSync(sandboxTmp)))).toBe(false);
    expect(data.args.some((arg) => arg.includes("completes[[]box]/issue-17/copilot/**"))).toBe(true);
    expect(data.args).toContain("--allow-tool=shell(git:*)");
    expect(data.args).toContain("--allow-tool=shell(coord:*)");
    expect(data.args).toContain("--allow-tool=shell(gh:*)");
    expect(data.args).toContain("--allow-tool=shell(pnpm:*)");
    expect(data.args.some((arg) => arg.includes("--deny-tool=write(") && arg.includes(".coord/bin/**"))).toBe(true);
    expect(data.args.some((arg) => arg.includes("--deny-tool=write(") && arg.includes("start-copilot.sh"))).toBe(true);
    expect(data.args.some((arg) => arg.includes("--deny-tool=write(") && arg.includes(".github/copilot/settings.local.json"))).toBe(true);
    expect(data.args.some((arg) => arg.includes("--deny-tool=write(") && arg.includes("owner-observation.json"))).toBe(true);

    // Custom configured launcher path is denied via --deny-tool and exported to copilot-bash.
    const customLauncher = join(realpathSync(clone), "custom-copilot.sh");
    const customRun = spawnSync("/bin/bash", [launcher], {
      cwd: clone,
      encoding: "utf8",
      env: { ...baseEnv, COORD_ISSUE: "17", COORD_MANUAL: "", CUSTOM_LAUNCHER: customLauncher }
    });
    expect(customRun.status, customRun.stderr).toBe(0);
    const customData = JSON.parse(readFileSync(capture, "utf8")) as typeof data;
    expect(customData.args.slice(-4)).toEqual(vendorSettings);
    expect(customData.sandboxLauncher).toBe(customLauncher);
    expect(customData.args.some((arg) => arg.includes("--deny-tool=write(") && arg.includes("custom-copilot.sh"))).toBe(true);

    // Manual launches can use auto when no model is saved and receive no issue grants.
    const manualRun = spawnSync("/bin/bash", [launcher, "--model", "auto", "--effort", "high"], {
      cwd: clone,
      encoding: "utf8",
      env: { ...baseEnv, COORD_ISSUE: "", COORD_MANUAL: "1" }
    });
    expect(manualRun.status, manualRun.stderr).toBe(0);
    const manualData = JSON.parse(readFileSync(capture, "utf8")) as typeof data;
    expect(manualData.bashPath).toBeNull();
    expect(manualData.sandboxTmp).toBeNull();
    expect(manualData.args).toEqual(["--no-auto-update", "--model", "auto", "--reasoning-effort", "high"]);

    // A matching first pair cannot mask a malformed tail or incomplete issue settings.
    rmSync(capture);
    const refused = (args: string[], extra: NodeJS.ProcessEnv = {}) => {
      const run = spawnSync("/bin/bash", [launcher, ...args], {
        cwd: clone, encoding: "utf8", env: { ...baseEnv, COORD_ISSUE: "17", COORD_MANUAL: "", ...extra }
      });
      expect(run.status, run.stderr).toBe(1);
      expect(existsSync(capture)).toBe(false);
    };
    refused(["--model", "wrong-model"]);
    refused(settings, { FAIL_COPILOT_LAUNCH: "1" });
    refused(settings, { OMIT_SETTING: "effort" });
    refused(settings, { OMIT_SETTING: "model" });
    refused(settings, { OMIT_SETTING: "tmp" });
    refused(["--model", "gpt-5.4", "--effort"]);

    // .coord/bin/gh injects workspace token for `gh issue` and passes `gh auth` through untouched.
    const ghClone = realpathSync(clone);
    git(ghClone, "init", "-q");
    addConfig(ghClone, { "coord.githubAccount": "octocat" });
    const ghShim = join(ghClone, ".coord/bin/gh");
    const ghEnv = { ...process.env, PATH: `${join(ghClone, ".coord/bin")}:${stubBin}:/usr/bin:/bin`, GH_TOKEN: "" };
    expect(spawnSync(ghShim, ["issue", "view", "17"], { cwd: ghClone, encoding: "utf8", env: ghEnv }).status).toBe(0);
    expect(spawnSync(ghShim, ["auth", "status"], { cwd: ghClone, encoding: "utf8", env: ghEnv }).status).toBe(0);
    expect(readFileSync(ghLog, "utf8").trim().split("\n")).toEqual([
      "issue view 17|tok-workspace-secret",
      "auth status|"
    ]);

    // Ignore-list parity for /.github/copilot/settings.local.json.
    expect(DEFAULT_CLONE_IGNORES).toContain("/.github/copilot/settings.local.json");
    for (const path of [".gitignore", "templates/product/gitignore.coordination.block"]) {
      expect(readFileSync(join(repoRoot, path), "utf8").split("\n")).toContain("/.github/copilot/settings.local.json");
    }
  });

  it("enforces OS child-process isolation in .coord/bin/copilot-bash against peer responses, sibling clones, inputs, and enforcement files", () => {
    if (process.platform !== "linux" && process.platform !== "darwin") return;
    const fixture = configuredWorkspace({ agents: ["copilot"] });
    mkdirSync(fixture.clones[0]!, { recursive: true });
    const clone = realpathSync(fixture.clones[0]!);
    git(clone, "init", "-q", "-b", "main");
    const siblingClone = join(realpathSync(fixture.workspaceRoot), "sibling-codex");
    const coordRoot = realpathSync(fixture.coordRoot);
    const completesRoot = join(realpathSync(fixture.workspaceRoot), "completes");
    const tempBase = join(realpathSync(fixture.workspaceRoot), "copilot-tmp-base");
    const issueRoot = join(coordRoot, "issue-9");
    const agentDir = join(issueRoot, "agents", "copilot");
    const peerResponses = join(issueRoot, "agents", "codex", "responses");
    const ownResponses = join(agentDir, "responses");
    const inputs = join(issueRoot, "inputs");
    const worktrees = join(issueRoot, "worktrees");
    const ownDrop = join(completesRoot, "issue-9", "copilot");
    const peerDrop = join(completesRoot, "issue-9", "codex");
    for (const dir of [siblingClone, peerResponses, ownResponses, inputs, worktrees, ownDrop, peerDrop, tempBase,
      join(clone, ".github/copilot"), join(clone, ".git/hooks")]) {
      mkdirSync(dir, { recursive: true });
    }
    generatedFiles(clone, "copilot");
    const opts = effectOptions(() => undefined, false);
    writeGhWrapper({ installRoot: repoRoot, clone, options: opts });
    writeCopilotBashWrapper({ installRoot: repoRoot, clone, options: opts });
    const sandboxTmp = prepareCopilotTempDir({ clone, coordRoot, completesRoot, baseDir: tempBase });
    writeFileSync(join(clone, ".github/copilot/settings.local.json"), '{"hooks":{}}\n');
    writeFileSync(join(clone, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(siblingClone, "README.md"), "sibling\n");
    writeFileSync(join(inputs, "plan.md"), "bound-plan\n");
    writeFileSync(join(agentDir, "action.md"), "bound-action\n");
    writeFileSync(join(agentDir, "protocol.md"), "bound-protocol\n");
    writeFileSync(join(agentDir, "hook-seat.json"), '{"formatVersion":1}\n');
    writeFileSync(join(issueRoot, "cursors.json"), '{"stateRevision":1}\n');
    writeFileSync(join(peerResponses, "ballot.json"), '{"secret":"codex-ballot"}\n');

    const sandboxPaths = {
      clone,
      coordRoot,
      completesRoot,
      workspaceConfig: realpathSync(fixture.configPath),
      issueRoot,
      agentDir,
      inputs,
      worktrees,
      responses: ownResponses,
      drop: ownDrop,
      tmp: sandboxTmp,
      launcher: "custom-copilot.sh"
    };
    writeFileSync(join(clone, "custom-copilot.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const renderedMac = renderCopilotMacSandboxProfile(sandboxPaths);
    expect(renderedMac.startsWith(COPILOT_SANDBOX_PROFILE_MARKER)).toBe(true);
    expect(COPILOT_SANDBOX_PROFILE_MARKER.startsWith(";")).toBe(true);
    expect(renderedMac).toContain("custom-copilot.sh");
    expect(() => checkCopilotSandboxHost()).not.toThrow();

    const profilePath = process.platform === "darwin" ? writeCopilotMacSandboxProfile(clone, sandboxPaths, () => null) : "";
    if (process.platform === "darwin") {
      const directProfileCheck = spawnSync("/usr/bin/sandbox-exec", ["-f", profilePath, "/bin/bash", "-c", "true"], {
        encoding: "utf8"
      });
      expect(directProfileCheck.status, directProfileCheck.stderr).toBe(0);
    }
    const copilotBash = join(clone, ".coord/bin/copilot-bash");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      COPILOT_AGENT_SESSION_ID: "session-1",
      COORD_COPILOT_SANDBOX_CLONE: sandboxPaths.clone,
      COORD_COPILOT_SANDBOX_COORD_ROOT: sandboxPaths.coordRoot,
      COORD_COPILOT_SANDBOX_COMPLETES_ROOT: sandboxPaths.completesRoot,
      COORD_COPILOT_SANDBOX_WORKSPACE_CONFIG: sandboxPaths.workspaceConfig,
      COORD_COPILOT_SANDBOX_ISSUE_ROOT: sandboxPaths.issueRoot,
      COORD_COPILOT_SANDBOX_AGENT_DIR: sandboxPaths.agentDir,
      COORD_COPILOT_SANDBOX_INPUTS: sandboxPaths.inputs,
      COORD_COPILOT_SANDBOX_WORKTREES: sandboxPaths.worktrees,
      COORD_COPILOT_SANDBOX_RESPONSES: sandboxPaths.responses,
      COORD_COPILOT_SANDBOX_DROP: sandboxPaths.drop,
      COORD_COPILOT_SANDBOX_TMP: sandboxPaths.tmp,
      COORD_COPILOT_SANDBOX_LAUNCHER: join(clone, "custom-copilot.sh"),
      ...(profilePath ? { COORD_COPILOT_SANDBOX_PROFILE: profilePath } : {})
    };
    delete env.COPILOT_HOOK_DEPTH;

    const runInSandbox = (script: string, extraEnv: NodeJS.ProcessEnv = {}) =>
      spawnSync(copilotBash, ["-c", script], { cwd: clone, encoding: "utf8", env: { ...env, ...extraEnv } });

    // Denied writes: inputs, action.md, protocol.md, hook-seat.json, cursors.json, peer drop, sibling clone, enforcement files.
    const deniedWriteTargets = [
      join(inputs, "plan.md"),
      join(agentDir, "action.md"),
      join(agentDir, "protocol.md"),
      join(agentDir, "hook-seat.json"),
      join(issueRoot, "cursors.json"),
      join(peerDrop, "complete"),
      join(siblingClone, "tamper.txt"),
      join(clone, ".coord/bin/copilot-bash"),
      join(clone, ".coord/bin/git"),
      join(clone, ".github/copilot/settings.local.json"),
      join(clone, "custom-copilot.sh"),
      join(clone, ".git/hooks/pre-commit"),
      ...(profilePath ? [profilePath] : [])
    ];
    for (const target of deniedWriteTargets) {
      const res = runInSandbox(`echo hacked > ${JSON.stringify(target)}`);
      expect(res.status, `expected OS write denial for ${target}`).not.toBe(0);
    }
    // Displacing enforcement files directly or via ancestor directories is denied.
    for (const displacement of [
      `mv ${JSON.stringify(join(clone, ".coord"))} ${JSON.stringify(join(clone, ".coord.bak"))}`,
      `mv ${JSON.stringify(join(clone, ".github/copilot"))} ${JSON.stringify(join(clone, ".github/copilot.bak"))}`,
      `mv ${JSON.stringify(join(clone, ".github"))} ${JSON.stringify(join(clone, ".github.bak"))}`,
      `mv ${JSON.stringify(join(clone, ".git"))} ${JSON.stringify(join(clone, ".git.bak"))}`,
      `mv ${JSON.stringify(join(clone, "custom-copilot.sh"))} ${JSON.stringify(join(clone, "custom-copilot.sh.bak"))}`
    ]) {
      const res = runInSandbox(displacement);
      expect(res.status, `expected OS displacement denial for ${displacement}`).not.toBe(0);
    }
    expect(existsSync(join(clone, ".coord/bin/git"))).toBe(true);
    expect(existsSync(join(clone, ".github/copilot/settings.local.json"))).toBe(true);
    expect(existsSync(join(clone, "custom-copilot.sh"))).toBe(true);
    expect(existsSync(join(siblingClone, "tamper.txt"))).toBe(false);
    expect(readFileSync(join(inputs, "plan.md"), "utf8")).toBe("bound-plan\n");

    // Denied read: peer's private ballot response.
    const peerRead = runInSandbox(`cat ${JSON.stringify(join(peerResponses, "ballot.json"))}`);
    expect(peerRead.status).not.toBe(0);
    expect(peerRead.stdout).not.toContain("codex-ballot");

    // Allowed reads: action.md, protocol.md, hook-seat.json, inputs/plan.md.
    const okReads = runInSandbox(
      `cat ${JSON.stringify(join(agentDir, "action.md"))} ${JSON.stringify(join(agentDir, "protocol.md"))} ${JSON.stringify(join(agentDir, "hook-seat.json"))} ${JSON.stringify(join(inputs, "plan.md"))}`
    );
    expect(okReads.status, okReads.stderr).toBe(0);
    expect(okReads.stdout).toBe("bound-action\nbound-protocol\n{\"formatVersion\":1}\nbound-plan\n");

    // Allowed writes: ordinary clone file, containment-observation.json, own response, own complete mailbox.
    const okWrites = runInSandbox([
      `echo ok > ${JSON.stringify(join(clone, "src-file.txt"))}`,
      `echo ok > ${JSON.stringify(join(clone, ".git/index.lock"))}`,
      `echo '{}' > ${JSON.stringify(join(clone, ".coord/containment-observation.json"))}`,
      `echo '{"ok":true}' > ${JSON.stringify(join(ownResponses, "ballot.json"))}`,
      `echo deadbeef > ${JSON.stringify(join(ownDrop, "complete"))}`
    ].join(" && "));
    expect(okWrites.status, okWrites.stderr).toBe(0);
    expect(readFileSync(join(clone, "src-file.txt"), "utf8")).toBe("ok\n");
    expect(readFileSync(join(ownResponses, "ballot.json"), "utf8")).toBe('{"ok":true}\n');
    expect(readFileSync(join(ownDrop, "complete"), "utf8")).toBe("deadbeef\n");

    // Hook mode (COPILOT_HOOK_DEPTH=1, COPILOT_AGENT_SESSION_ID unset) bypasses sandbox.
    const hookEnv: NodeJS.ProcessEnv = { ...env, COPILOT_HOOK_DEPTH: "1" };
    delete hookEnv.COPILOT_AGENT_SESSION_ID;
    const hookRun = spawnSync(copilotBash, ["-c", `echo hook-ok > ${JSON.stringify(join(issueRoot, "agent-lifecycle.json"))}`], {
      cwd: clone,
      encoding: "utf8",
      env: hookEnv
    });
    expect(hookRun.status, hookRun.stderr).toBe(0);
    expect(readFileSync(join(issueRoot, "agent-lifecycle.json"), "utf8")).toBe("hook-ok\n");

    // External TMPDIR: writable, outside the clone, does not inherit clone's Git discovery (while a clone subfolder does).
    const tmpCheck = runInSandbox([
      'printf "%s\\n" "$TMPDIR"',
      'echo ok > "$TMPDIR/probe.txt"',
      'mkdir -p "$COORD_COPILOT_SANDBOX_CLONE/sub-control"',
      'control_root="$(git -C "$COORD_COPILOT_SANDBOX_CLONE/sub-control" rev-parse --show-toplevel)"',
      'printf "control=%s\\n" "$control_root"',
      'if git -C "$TMPDIR" rev-parse --show-toplevel >/dev/null 2>&1; then echo "tmp-inherited-git"; exit 1; fi'
    ].join(" && "));
    expect(tmpCheck.status, tmpCheck.stderr).toBe(0);
    expect(tmpCheck.stdout).toContain(`${sandboxTmp}\n`);
    expect(tmpCheck.stdout).toContain(`control=${clone}\n`);
    expect(existsSync(join(sandboxTmp, "probe.txt"))).toBe(true);

    // Deleting TMPDIR from outside: next sandboxed command recreates it privately and works.
    rmSync(sandboxTmp, { recursive: true, force: true });
    const afterDelete = runInSandbox('echo recovered > "$TMPDIR/recovered.txt"');
    expect(afterDelete.status, afterDelete.stderr).toBe(0);
    expect(readFileSync(join(sandboxTmp, "recovered.txt"), "utf8")).toBe("recovered\n");
    expect(statSync(sandboxTmp).mode & 0o777).toBe(0o700);

    // Emptying TMPDIR in place (marker included) and adding an owner file: refused with exit 126, file survives.
    for (const entry of readdirSync(sandboxTmp)) rmSync(join(sandboxTmp, entry), { recursive: true, force: true });
    writeFileSync(join(sandboxTmp, "owner.txt"), "keep-owner\n");
    const swapped = runInSandbox('echo should-not-run');
    expect(swapped.status).toBe(126);
    expect(readFileSync(join(sandboxTmp, "owner.txt"), "utf8")).toBe("keep-owner\n");

    // Wrong TMPDIR path and missing COORD_COPILOT_SANDBOX_TMP each exit 126.
    expect(runInSandbox("true", { COORD_COPILOT_SANDBOX_TMP: join(tempBase, "wrong-dir") }).status).toBe(126);
    expect(runInSandbox("true", { COORD_COPILOT_SANDBOX_TMP: "" }).status).toBe(126);

    // Clear owner file so sandboxTmp is empty and re-established for the in-sandbox Node check.
    rmSync(join(sandboxTmp, "owner.txt"), { force: true });
    expect(runInSandbox("true").status).toBe(0);

    // Inside the sandbox: built coordinator modules claim/observe a runner and record real postComplete processIdentity.
    const distDir = dirname(ensureBuilt());
    const prevTmpdir = process.env.TMPDIR;
    process.env.TMPDIR = sandboxTmp;
    let inSandboxPaths: ReturnType<typeof runLoopFixture>["paths"];
    let finalSha: string;
    try {
      const seeded = runLoopFixture();
      inSandboxPaths = seeded.paths;
      finalSha = seedPendingPublication(inSandboxPaths).finalSha;
    } finally {
      if (prevTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmpdir;
    }
    const start = readStartState(inSandboxPaths);
    writeFileSync(
      inSandboxPaths.start,
      JSON.stringify({
        ...start,
        postComplete: [{ name: "sandbox-hook", argv: [process.execPath, "-e", "setTimeout(() => {}, 250)"], timeoutMs: 10_000 }]
      })
    );
    const cursors = readCursorsState(inSandboxPaths);
    writeCursorsState(inSandboxPaths, {
      ...cursors,
      completed: true,
      publication: { ...cursors.publication, status: "completed", finalSha }
    });
    const nodeCheckScript = join(sandboxTmp, "sandbox-process-check.mjs");
    writeFileSync(
      nodeCheckScript,
      `import assert from "node:assert/strict";
import { claimRunner, observeRunner } from ${JSON.stringify(join(distDir, "coordinatorRunner.js"))};
import { runPostComplete } from ${JSON.stringify(join(distDir, "postComplete.js"))};
import { runArgv } from ${JSON.stringify(join(distDir, "runLoop.js"))};
import { readStartState, readCursorsState } from ${JSON.stringify(join(distDir, "state.js"))};
import { issueRuntimePaths } from ${JSON.stringify(join(distDir, "paths.js"))};

const coordRoot = ${JSON.stringify(inSandboxPaths.coordRoot)};
const completesRoot = ${JSON.stringify(inSandboxPaths.completesRoot)};
const paths = issueRuntimePaths(coordRoot, 1, completesRoot);
const owner = claimRunner(coordRoot, 1, "coordinator");
const observed = await observeRunner(coordRoot, 1);
assert.equal(observed?.token, owner.row.token);
owner.release();
const start = readStartState(paths);
const state = readCursorsState(paths);
const after = await runPostComplete(paths, start, state, {
  runner: runArgv,
  log: () => undefined,
  now: () => new Date().toISOString(),
  sleep: () => Promise.resolve(),
  wait: true,
  consensusSha: ${JSON.stringify(finalSha)}
});
assert.equal(after.postComplete?.[0]?.status, "succeeded");
assert.ok(typeof after.postComplete?.[0]?.processIdentity === "string" && after.postComplete[0].processIdentity.length > 0);
`
    );
    const inSandboxNode = runInSandbox(`${JSON.stringify(process.execPath)} ${JSON.stringify(nodeCheckScript)}`);
    expect(inSandboxNode.status, `${inSandboxNode.stdout}\n${inSandboxNode.stderr}`).toBe(0);
    const savedRow = readCursorsState(inSandboxPaths).postComplete?.[0];
    expect(savedRow?.status).toBe("succeeded");
    expect(savedRow?.processIdentity).toBeTruthy();
  });
});
