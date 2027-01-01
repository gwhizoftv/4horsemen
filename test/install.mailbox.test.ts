import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertMailboxClaim } from "../src/paths.js";
import { ensureBuilt, git, repoRoot } from "./support/workspaceFixture.js";
import {
  addConfig, configuredWorkspace, fakeGit, generatedFiles, gitRepo, installOnce, localProduct, tempDirectory, tempProject, trackedProduct,
  uninstallOnce, useFakeGit
} from "./support/installFixture.js";

describe("completion mailbox wiring", () => {
  /**
   * The grant is resolved by the generated launcher at exec time, not baked in
   * at install: `githooks/post-merge` regenerates that file with no issue
   * number in hand, so a baked-in path would disagree with whichever writer ran
   * last. The clone key is how both writers reach the same mailbox.
   */
  it("records the mailbox root in the clone and grants only the current drop", () => {
    const fixture = trackedProduct();
    const result = installOnce(fixture);
    const config = JSON.parse(readFileSync(result.configPath, "utf8")) as {
      completesRoot?: string;
      coordination?: { completesRoot?: string };
    };
    const mailbox = config.completesRoot as string;

    expect(mailbox).toBeDefined();
    expect(isAbsolute(mailbox)).toBe(true);
    // A sibling, not a child: granting a path inside the runtime directory would grant
    // cursors.json and every peer's action.md along with it.
    expect(mailbox.startsWith(`${resolve(fixture.coordRoot)}/`)).toBe(false);
    expect(existsSync(mailbox)).toBe(true);
    expect(config.coordination?.completesRoot).toBe(mailbox);

    for (const clone of result.clones) {
      expect(git(clone, "config", "--local", "--get", "coord.completesRoot")).toBe(mailbox);
    }

    const launcher = readFileSync(join(result.clones[0] as string, "start-claude.sh"), "utf8");
    expect(launcher).toContain("--add-dir");
    expect(launcher).toContain('coord_drop="$coord_completes_root/issue-$COORD_ISSUE/claude"');
    // Never the whole mailbox (peers' receipts) and never the runtime.
    expect(launcher).not.toContain(`--add-dir "${mailbox}"`);
    expect(launcher).not.toContain(resolve(fixture.coordRoot));
  });

  it("writes and restores Codex automatic approval review without blanket filesystem access", () => {
    const clone = tempProject().productRoot;
    const path = generatedFiles(clone, "codex");
    const launcher = readFileSync(path, "utf8");
    expect(launcher).not.toContain("danger-full-access");
    expect(launcher).toContain("--approve-for-me");
    expect(launcher).not.toContain("--sandbox");
    expect(launcher).not.toContain("--ask-for-approval");
    writeFileSync(path, launcher.replace("--approve-for-me", "--ask-for-approval never --sandbox workspace-write"));
    generatedFiles(clone, "codex");
    expect(readFileSync(path, "utf8")).toBe(launcher);
  });

  /**
   * Executes the real generated launchers against stub harnesses and asserts the
   * exact argv. Asserting the rendered text alone cannot see an expansion that
   * aborts, a flag that lands in the wrong order, or a path with a space that
   * splits into two arguments — all of which reach the vendor, not the file.
   */
  it("passes each harness exactly its own current drop, and nothing in manual mode", () => {
    const fixture = configuredWorkspace({ agents: ["claude", "codex", "antigravity"] });
    // A space in the path: the grant has to survive as one argument.
    const completesRoot = join(fixture.workspaceRoot, "completion mailbox");
    const agents = ["claude", "codex", "antigravity"] as const;
    // The Antigravity launcher prepends $HOME/.local/bin, so HOME must point at
    // the fixture or the machine's real agy would shadow the stub.
    const home = join(fixture.workspaceRoot, "home");
    const bin = join(fixture.workspaceRoot, "stub-bin");
    // The clone keys the launcher resolves its grants from.
    fakeGit(bin, { "coord.completesRoot": completesRoot, "coord.workspaceConfig": fixture.configPath });
    for (const [index, agent] of agents.entries()) generatedFiles(fixture.clones[index]!, agent);
    // Keep runtime selection beside the fake vendors, never the host installs.
    symlinkSync(process.execPath, join(bin, "node"));
    for (const command of ["claude", "codex", "agy"]) {
      writeFileSync(join(bin, command), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CAPTURE"\n', { mode: 0o755 });
    }

    const expected = {
      claude: ["--permission-mode", "auto"],
      codex: ["-c", "check_for_update_on_startup=false", "-c", "tui.vim_mode_default=false", "--approve-for-me", "--no-alt-screen", "--no-daemon"],
      antigravity: ["--mode", "accept-edits", "--dangerously-skip-permissions"]
    } as const;

    for (const [index, agent] of agents.entries()) {
      const clone = fixture.clones[index]!;
      const drop = join(completesRoot, "issue-17", agent);
      mkdirSync(drop, { recursive: true });
      const responses = join(fixture.coordRoot, "issue-17", "agents", agent, "responses");
      mkdirSync(responses, { recursive: true });
      // Created before any harness starts, because the launcher resolves grants
      // once at exec and a directory appearing later can never reach it.
      const inputs = join(fixture.coordRoot, "issue-17", "inputs");
      const worktrees = join(fixture.coordRoot, "issue-17", "worktrees");
      mkdirSync(inputs, { recursive: true });
      mkdirSync(worktrees, { recursive: true });
      const capture = join(fixture.workspaceRoot, `${agent}.args`);
      const launcher = join(clone, `start-${agent}.sh`);
      const env = { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"),
        COORD_ISSUE: "17", CAPTURE: capture };
      // /bin/bash, not `bash`: macOS ships 3.2, where expanding an empty array
      // as "${a[@]}" under `set -u` aborts. A test that resolves a newer bash
      // from PATH cannot see that, and the launcher runs under whatever the
      // machine has.
      execFileSync("/bin/bash", [launcher], { cwd: clone, env, stdio: "pipe" });
      const argv = readFileSync(capture, "utf8").trimEnd().split("\n");
      expect(argv).toEqual([
        ...expected[agent],
        "--add-dir",
        drop,
        "--add-dir",
        responses,
        "--add-dir",
        inputs,
        "--add-dir",
        worktrees
      ]);
      // Never the runtime root as a grant, never the whole mailbox, never a peer's drop.
      expect(argv).not.toContain(fixture.coordRoot);
      expect(argv).not.toContain(completesRoot);
      expect(argv).not.toContain(join(completesRoot, "issue-17", agents[(index + 1) % agents.length]));
      expect(argv).not.toContain(join(fixture.coordRoot, "issue-17", "agents", agents[(index + 1) % agents.length], "responses"));
    }

    // Manual mode: no issue, so no grant — and starting model/effort translate to each vendor's flags.
    const manualSettings = {
      claude: { model: "opus", effort: "high", expected: ["--model", "opus", "--effort", "high"] },
      codex: { model: "gpt-5.4", effort: "true", expected: ["--model", "gpt-5.4", "-c", 'model_reasoning_effort="true"'] },
      antigravity: { model: "gemini-4-neon-high", effort: "xhigh", expected: ["--model", "gemini-4-neon-high", "--effort", "xhigh"] }
    } as const;
    for (const [index, agent] of agents.entries()) {
      const clone = fixture.clones[index]!;
      const manual = join(fixture.workspaceRoot, `${agent}-manual.args`);
      const settings = manualSettings[agent];
      execFileSync("/bin/bash", [join(clone, `start-${agent}.sh`), "--model", settings.model, "--effort", settings.effort], {
        cwd: clone,
        env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"), COORD_ISSUE: "", CAPTURE: manual },
        stdio: "ignore"
      });
      const args = readFileSync(manual, "utf8").trimEnd();
      expect(args.split("\n")).toEqual([...expected[agent], ...settings.expected]);
    }

    // Unexpected flags are refused before the vendor starts.
    const badCapture = join(fixture.workspaceRoot, "claude-bad.args");
    const badRun = spawnSync("/bin/bash", [join(fixture.clones[0]!, "start-claude.sh"), "--sandbox", "off"], {
      cwd: fixture.clones[0]!,
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"), COORD_ISSUE: "", CAPTURE: badCapture }
    });
    expect(badRun.status).not.toBe(0);
    expect(existsSync(badCapture)).toBe(false);
  });

  it("starts Grok only with the prepared profile, passing no added directories and no approval mode", () => {
    ensureBuilt();
    const fixture = configuredWorkspace({ agents: ["grok"] }), clone = fixture.clones[0]!;
    const home = join(fixture.workspaceRoot, "home");
    generatedFiles(clone, "grok");
    const bin = join(fixture.workspaceRoot, "stub bin"), capture = join(fixture.workspaceRoot, "grok.args");
    const registered = { "coord.workspaceConfig": fixture.configPath, "consensus.agentId": "grok" };
    fakeGit(bin, { ...registered, "coord.cliEntry": join(repoRoot, "dist/main.js") });
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "grok"), `#!/bin/sh
case "$1" in
  --version) echo 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]' ;;
  --help) printf '  --sandbox <profile>\\n  --model <id>\\n' ;;
  *) printf '%s\\n' "$@" "runtime=\${COORD_GROK_RUNTIME-unset}" > "$CAPTURE" ;;
esac
`, { mode: 0o755 });
    const launch = (env: Record<string, string>, ...args: string[]) => {
      rmSync(capture, { force: true });
      const result = spawnSync("/bin/bash", [join(clone, "start-grok.sh"), ...args], { cwd: clone, encoding: "utf8",
        env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"), COORD_ISSUE: "", CAPTURE: capture, ...env } });
      return { ...result, argv: existsSync(capture) ? readFileSync(capture, "utf8").trimEnd().split("\n") : null };
    };
    // Owner-driven work uses the installed coordinator and the owner's own Grok settings.
    expect(launch({}).argv).toEqual(["--no-alt-screen", "runtime=unset"]);
    // An issue nobody started cannot select a sandbox, so Grok never starts.
    expect(launch({ COORD_ISSUE: "17" })).toMatchObject({ status: 1, argv: null });
    const entry = join(fixture.workspaceRoot, "stub install/dist/main.js");
    mkdirSync(dirname(entry), { recursive: true });
    symlinkSync(join(repoRoot, "scripts"), join(fixture.workspaceRoot, "stub install/scripts"));
    fakeGit(bin, { ...registered, "coord.cliEntry": entry });
    writeFileSync(entry, 'console.log("profile=coord-issue-17-grok-0123456789\\nmodel=grok-build\\neffort=high");\n');
    const issue = { COORD_ISSUE: "17", COORD_GROK_RUNTIME: "/runtime" };
    const argv = ["--trust", "--sandbox", "coord-issue-17-grok-0123456789", "--no-alt-screen", "--model", "grok-build", "--reasoning-effort", "high", "runtime=unset"];
    expect(launch(issue).argv).toEqual(argv);
    expect(launch(issue, "--model", "grok-build", "--effort", "high").argv).toEqual(argv);
    expect(launch(issue, "--model", "another")).toMatchObject({ status: 1, argv: null });
    expect(launch(issue, "--effort", "low")).toMatchObject({ status: 1, argv: null });
    // Duplicate matching option pair must still fail before vendor exec.
    expect(launch(issue, "--effort", "high", "--effort", "high")).toMatchObject({ status: 1, argv: null });
    expect(launch(issue, "--sandbox", "off")).toMatchObject({ status: 1, argv: null });
    // When no effort is saved, supplying --effort fails closed.
    writeFileSync(entry, 'console.log("profile=coord-issue-17-grok-0123456789\\nmodel=grok-build");\n');
    const noEffortArgv = ["--trust", "--sandbox", "coord-issue-17-grok-0123456789", "--no-alt-screen", "--model", "grok-build", "runtime=unset"];
    expect(launch(issue, "--model", "grok-build").argv).toEqual(noEffortArgv);
    expect(launch(issue, "--model", "grok-build", "--effort", "high")).toMatchObject({ status: 1, argv: null });
    // Repeated saved setting line in preflight output fails closed.
    writeFileSync(entry, 'console.log("profile=coord-issue-17-grok-0123456789\\nmodel=grok-build\\neffort=high\\neffort=low");\n');
    expect(launch(issue)).toMatchObject({ status: 1, argv: null });
    writeFileSync(entry, "process.exit(2);\n");
    expect(launch(issue)).toMatchObject({ status: 1, argv: null });
    writeFileSync(entry, 'console.log("manual");\n');
    expect(launch(issue)).toMatchObject({ status: 1, argv: null });
  });

  it("keeps an upgraded Cursor participant's id, clone and own choices", () => {
    const fixture = localProduct("plain"), origin = fixture.productRoot;
    const clone = join(fixture.workspaceRoot, "myserver-cursor"), launcher = join(clone, "start-cursor.sh");
    git(fixture.workspaceRoot, "clone", "-q", origin, clone);
    // Generated by an earlier coord.
    writeFileSync(launcher, '#!/bin/bash\nlauncher_environment "cursor" "agent"\n', { mode: 0o700 });
    const result = installOnce(fixture, { agents: ["grok"], origin, dryRun: true });
    expect(result.changes).toContain(`write launcher ${launcher}`);
    expect(realpathSync(result.clones[0]!)).toBe(realpathSync(clone));
    expect(() => installOnce(fixture, { agents: ["cursor", "grok"] })).toThrow(/name one participant/);

    // From here only the saved workspace decides, so no Git state is involved.
    generatedFiles(clone, "cursor");
    expect(readFileSync(launcher, "utf8")).toContain("# coord-grok-launcher-v1");
    const custom = "#!/bin/sh\n# mine\n";
    writeFileSync(launcher, custom);
    generatedFiles(clone, "cursor");
    expect(readFileSync(launcher, "utf8")).toBe(custom);
    const { build, config } = configuredWorkspace({ agents: ["claude", "cursor"] });
    expect(config.agents.map(({ id, launcher: name, terminalProfile }) => [id, name, terminalProfile]))
      .toEqual([["claude", "start-claude.sh", "Claude 1"], ["cursor", "start-cursor.sh", "Cursor 1"]]);
    // An owner's profile and delivery choices survive a reinstall too.
    Object.assign(config.agents[1]!, { terminalProfile: "Basic", delivery: "pull" });
    expect(build({ saved: config }).agents[1]).toMatchObject({ id: "cursor", terminalProfile: "Basic", delivery: "pull" });
  });

  it("refuses two clones of the one participant", () => {
    const both = gitRepo();
    for (const id of ["cursor", "grok"]) {
      const clone = join(both.workspaceRoot, `myserver-${id}`);
      git(both.workspaceRoot, "init", "-q", clone);
      addConfig(clone, { 'remote "origin".url': "/product.git" });
    }
    expect(() => installOnce(both, { agents: ["grok"], origin: "/product.git" })).toThrow(/are clones of this product/);
  });

  it("uninstalls only the Grok launcher coord generated", () => {
    const { productRoot, workspaceRoot } = gitRepo();
    const fixture = configuredWorkspace({ agents: ["grok"], productRoot }), clone = fixture.clones[0]!;
    git(workspaceRoot, "init", "-q", clone);
    const launcher = generatedFiles(clone, "grok");
    const generated = readFileSync(launcher, "utf8"), custom = "#!/bin/sh\n# mine\n";
    writeFileSync(launcher, custom);
    expect(uninstallOnce(fixture, { home: null }).kept.join()).toContain(launcher);
    expect(readFileSync(launcher, "utf8")).toBe(custom);
    writeFileSync(launcher, generated);
    fixture.save(fixture.config);
    git(clone, "add", "-f", "start-grok.sh");
    expect(uninstallOnce(fixture, { home: null, dryRun: true }).kept.join()).toContain(launcher);
    git(clone, "rm", "-q", "--cached", "start-grok.sh");
    expect(uninstallOnce(fixture, { home: null }).kept.join()).not.toContain(launcher);
    expect(existsSync(launcher)).toBe(false);
  });

  /**
   * `scripts/setup_antigravity.sh` writes a user-global settings file that no
   * `coord` command reads back, so an upgrade repairs it or nothing does. Runs
   * the script's own embedded node program against a settings.json from before
   * the mailbox existed.
   */
  it("withdraws the peer-clone trust and non-workspace access an older Antigravity install kept", () => {
    const fixture = tempDirectory();
    const script = readFileSync(join(repoRoot, "scripts", "setup_antigravity.sh"), "utf8");
    const program = /^node - "\$SETTINGS_FILE" "\$CLONE_DIR" <<'EOF'\n([\s\S]*?)\nEOF$/m.exec(script)?.[1];
    expect(program).toBeDefined();
    // .cjs: the embedded program uses require(), and this package is type: module.
    const programPath = join(fixture.workspaceRoot, "antigravity-settings.cjs");
    writeFileSync(programPath, program as string);

    const clone = join(fixture.workspaceRoot, "myapp-antigravity");
    const settingsPath = join(fixture.workspaceRoot, "settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({
        // What an install from before this issue left behind.
        allowNonWorkspaceAccess: true,
        permissions: { allow: ["command(ls)"] },
        trustedWorkspaces: [
          join(fixture.workspaceRoot, "myapp-claude"),
          join(fixture.workspaceRoot, "myapp-codex"),
          clone,
          join(fixture.workspaceRoot, "owner-notes")
        ]
      })
    );

    execFileSync("node", [programPath, settingsPath, clone], { stdio: "ignore" });
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      allowNonWorkspaceAccess: boolean;
      permissions: { allow: string[] };
      trustedWorkspaces: string[];
    };

    // A user-global grant of non-workspace access hands back the coordinator
    // runtime the mailbox exists to keep out; a launcher flag cannot narrow it.
    expect(settings.allowNonWorkspaceAccess).toBe(false);
    // Old per-peer entries are still removed. Parent trust is now established
    // separately by the shared setup helper; permission settings stay separate.
    expect(settings.trustedWorkspaces).not.toContain(join(fixture.workspaceRoot, "myapp-claude"));
    expect(settings.trustedWorkspaces).not.toContain(join(fixture.workspaceRoot, "myapp-codex"));
    // Its own clone stays, and owner-authored entries are not this script's to
    // delete.
    expect(settings.trustedWorkspaces).toContain(clone);
    expect(settings.trustedWorkspaces).toContain(join(fixture.workspaceRoot, "owner-notes"));
    expect(settings.permissions.allow).toContain("command(ls)");
  });

  it("refuses a second workspace that would share one mailbox", () => {
    useFakeGit();
    const first = configuredWorkspace(), second = tempProject();
    const shared = join(first.workspaceRoot, "shared-mailbox");
    mkdirSync(shared);
    assertMailboxClaim({ completesRoot: shared, configPath: first.configPath, write: true });
    // Same receipts directory for a different workspace: issue-42/claude/complete
    // would be one file for two products, and the last writer would win.
    expect(() => installOnce({ ...second, coordRoot: join(second.workspaceRoot, "runtime") }, { completesRoot: shared, origin: "/unused.git" }))
      .toThrow(/already holds receipts for/);
    expect(existsSync(join(second.workspaceRoot, "myserver-claude"))).toBe(false);
  });
});
