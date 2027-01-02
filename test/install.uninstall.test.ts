import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertInstallDeletionAllowed, install } from "../src/install.js";
import { defaultCompletesRoot, workspaceTerminalGroup } from "../src/paths.js";
import type { TerminalBackend } from "../src/terminal.js";
import { removeDependencyReceipt } from "../src/dependencyInstall.js";
import { DEFAULT_CLONE_IGNORES, writeManagedIgnoreFile } from "../src/productIgnore.js";
import {
  COPILOT_TMP_MARKER_NAME,
  COPILOT_TMP_RECORD_RELATIVE_PATH,
  prepareCopilotTempDir
} from "../src/setupWorkspace.js";
import { nestedConfigPath, OWNER_WORKSPACE_CONFIG_KEY } from "../src/workspace.js";
import { localConfigGet } from "../src/gitExec.js";
import {
  declaredChecks,
  git,
  passingVerify,
  repoRoot,
  silence,
  tryGit,
  writeDeclaration
} from "./support/workspaceFixture.js";
import {
  addConfig, configuredWorkspace, recordedEffects, tempDirectory, trackedProduct, installOnce, uninstallOnce, useFakeGit
} from "./support/installFixture.js";

describe("install deletion guard", () => {
  it("refuses to delete an install while VITEST is set", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: false,
        cwd: "/elsewhere",
        env: { VITEST: "true" }
      })
    ).toThrow(/test run \(VITEST is set\) must not delete/);
  });

  it("does not treat --force as a test-run escape hatch", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: true,
        cwd: "/elsewhere",
        env: { VITEST: "true" }
      })
    ).toThrow(/test run \(VITEST is set\) must not delete/);
  });

  it("allows a disposable install when COORD_ALLOW_DELETE_INSTALL is set", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: false,
        cwd: "/elsewhere",
        env: { VITEST: "true", COORD_ALLOW_DELETE_INSTALL: "1" }
      })
    ).not.toThrow();
  });

  it("refuses to delete the install that contains cwd unless --force", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: false,
        cwd: "/tmp/coord-install/src",
        env: {}
      })
    ).toThrow(/current working directory/);
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: true,
        cwd: "/tmp/coord-install/src",
        env: {}
      })
    ).not.toThrow();
  });
});

describe("coord uninstall", () => {
  it("checks all retained indexes before unwiring and allows whole-clone deletion after an index failure", () => {
    const fixture = trackedProduct();
    const { clones } = installOnce(fixture, { agents: ["codex", "claude"] });
    const hooks = join(clones[0]!, ".codex/hooks.json");
    const before = readFileSync(hooks);
    writeFileSync(join(clones[1]!, ".git/index"), "broken");
    expect(() => uninstallOnce(fixture)).toThrow(/tracked paths/);
    expect(readFileSync(hooks)).toEqual(before);
    expect(existsSync(join(clones[0]!, ".git/hooks/pre-commit"))).toBe(true);
    uninstallOnce(fixture, { deleteClones: true });
    for (const clone of clones) expect(existsSync(clone)).toBe(false);
  });

  it("clears the wiring and the workspace entry, and keeps the clone", () => {
    const fixture = trackedProduct();
    const declarePath = writeDeclaration(fixture.workspaceRoot, {
      checks: declaredChecks, verify: passingVerify, dependencyInstall: { argv: ["mkdir", "node_modules"] }
    }, "dependencies");
    const options = { declarePath, profile: "reviewed" as const };
    const preview = installOnce(fixture, { ...options, dryRun: true });
    expect(preview.changes).toContain(`install dependencies in ${preview.clones[0]} if missing or stale`);
    expect(existsSync(preview.clones[0]!)).toBe(false);
    const result = installOnce(fixture, options);
    const clone = result.clones[0] as string;
    const receipt = join(clone, ".git/coord-dependency-install.json");
    const ours = readFileSync(receipt), foreign = '{"version":1,"unrelated":true}';
    const unrelated = join(clone, ".git/owner-note");
    writeFileSync(unrelated, "keep");
    expect(() => uninstallOnce(fixture, { deleteCoordination: true })).toThrow(/VITEST is set|not create the coordination checkout/);
    // Only a receipt coord can verify is its own to remove.
    writeFileSync(receipt, foreign);
    expect(uninstallOnce(fixture, { dryRun: true }).kept).toContainEqual(expect.stringContaining(receipt));
    expect(removeDependencyReceipt(clone, recordedEffects())).toBe(receipt);
    expect(readFileSync(receipt, "utf8")).toBe(foreign);
    writeFileSync(receipt, ours);
    addConfig(fixture.productRoot, { [OWNER_WORKSPACE_CONFIG_KEY]: result.configPath }); // As onboard registers it.

    expect(uninstallOnce(fixture).kept).toEqual([]);

    expect(localConfigGet(fixture.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
    expect(existsSync(receipt)).toBe(false);
    expect(readFileSync(unrelated, "utf8")).toBe("keep");
    expect(existsSync(join(clone, "node_modules"))).toBe(true);
    expect(existsSync(clone)).toBe(true);
    expect(existsSync(join(clone, ".coord"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "coord-hooks.json"))).toBe(false);
    expect(existsSync(join(clone, "start-claude.sh"))).toBe(false);
    // Including the mailbox key: a stale grant must not survive.
    for (const key of ["consensus.agentId", "coord.completesRoot"]) {
      expect(tryGit(clone, "config", "--local", "--get", key).exitCode, key).not.toBe(0);
    }
    expect(readFileSync(join(clone, ".git", "info", "exclude"), "utf8")).not.toContain("coordination managed block");
    expect(existsSync(result.configPath)).toBe(false);
  });

  it("installs the Claude status-line tee in the ignored clone layer and removes it on uninstall", () => {
    const fixture = trackedProduct();
    const home = join(fixture.workspaceRoot, "owner-home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "echo owner" } }));
    const clone = installOnce(fixture, { home }).clones[0] as string;
    const local = join(clone, ".claude", "settings.local.json");
    const settings = JSON.parse(readFileSync(local, "utf8")) as { statusLine?: { command?: string }; hooks?: unknown };
    expect(settings.statusLine?.command).toBe(join(clone, ".claude", "coord-statusline.sh"));
    expect(readFileSync(join(clone, ".claude", "coord-statusline.sh"), "utf8")).toContain("'echo owner'");
    expect(git(clone, "status", "--porcelain")).toBe("");
    const other = join(clone, ".coord", "owner");
    writeFileSync(other, "preserve");
    uninstallOnce(fixture, { home });
    expect(readFileSync(other, "utf8")).toBe("preserve");
    expect(existsSync(join(clone, ".coord/bin"))).toBe(false);
    expect(existsSync(join(clone, ".claude", "coord-statusline.sh"))).toBe(false);
    expect(existsSync(local) && "statusLine" in (JSON.parse(readFileSync(local, "utf8")) as object)).toBe(false);
  });

  it("removes the managed product ignore block only when the install wrote it", () => {
    useFakeGit();
    const own = "# product's own\nbuild/\n";
    const written = configuredWorkspace({ stamp: { wroteProductIgnore: true } });
    const ignore = join(written.productRoot, ".gitignore");
    writeFileSync(ignore, own);
    writeManagedIgnoreFile(ignore, DEFAULT_CLONE_IGNORES, { dryRun: false });
    const managed = readFileSync(ignore, "utf8");
    expect(managed).toContain("coordination managed block");
    uninstallOnce(written);
    const remaining = readFileSync(ignore, "utf8");
    expect(remaining).toContain("build/");
    expect(remaining).not.toContain("coordination managed block");

    const untouched = configuredWorkspace();
    writeFileSync(join(untouched.productRoot, ".gitignore"), managed);
    uninstallOnce(untouched);
    expect(readFileSync(join(untouched.productRoot, ".gitignore"), "utf8")).toBe(managed);
  });

  it("refuses to delete a dirty clone without --force", () => {
    const fixture = trackedProduct();
    const result = installOnce(fixture);
    const clone = result.clones[0] as string;
    writeFileSync(join(clone, "cmd", "extra.go"), "package main\n");
    git(clone, "add", "-A");

    expect(() => uninstallOnce(fixture, { deleteClones: true })).toThrow(/uncommitted changes/);
    expect(existsSync(clone)).toBe(true);

    uninstallOnce(fixture, { deleteClones: true, force: true });
    expect(existsSync(clone)).toBe(false);
  });

  it.each([
    [false, /not create the coordination checkout/], [true, /test run \(VITEST is set\) must not delete/]
  ])("refuses --delete-coordination here (install created the checkout: %s)", (ownsInstallRoot, refusal) => {
    // A disposable install root, never the checkout under test.
    const installRoot = tempDirectory().workspaceRoot;
    const fixture = configuredWorkspace({ stamp: { ownsInstallRoot, installRoot } });
    expect(() => uninstallOnce(fixture, { deleteCoordination: true })).toThrow(refusal);
    expect(existsSync(installRoot)).toBe(true);
    expect(existsSync(fixture.configPath)).toBe(true);
  });
});

describe("coord uninstall — scope", () => {
  it("keeps owner-authored material in the workspace directory", () => {
    useFakeGit();
    const fixture = configuredWorkspace();
    const plans = join(dirname(fixture.configPath), ".plans", "issue-7");
    mkdirSync(plans, { recursive: true });
    writeFileSync(join(plans, "plan.md"), "# owner-authored plan\n");
    const viewer = join(dirname(fixture.configPath), "owner-ui");
    mkdirSync(viewer, { mode: 0o700 });
    writeFileSync(join(viewer, "notes.html"), "keep");

    uninstallOnce(fixture);
    expect(existsSync(fixture.configPath)).toBe(false);
    expect(readFileSync(join(plans, "plan.md"), "utf8")).toContain("owner-authored");
    expect(readFileSync(join(viewer, "notes.html"), "utf8")).toBe("keep");
  });

  it("removes leftover browser launches and an otherwise empty nested workspace without wiping runtime", () => {
    useFakeGit();
    const coordRoot = tempDirectory().workspaceRoot;
    mkdirSync(join(coordRoot, "issue-8"));
    const flat = join(coordRoot, "owner-ui");
    mkdirSync(flat, { mode: 0o700 });
    const fixture = configuredWorkspace({ coordRoot, configPath: nestedConfigPath(coordRoot, "myserver"), config: { ownerUi: "none" } });
    const nested = dirname(fixture.configPath);
    const viewer = join(nested, "owner-ui");
    mkdirSync(viewer, { mode: 0o700 });
    const launch = join(viewer, "launch-" + "a".repeat(64) + ".html");
    writeFileSync(launch, "expired", { mode: 0o600 });
    uninstallOnce(fixture, { dryRun: true });
    expect(existsSync(launch)).toBe(true);
    uninstallOnce(fixture);
    expect(existsSync(nested)).toBe(false);
    expect(existsSync(flat)).toBe(true);
  });

  it("decides the dirty-clone refusal before unwiring anything", () => {
    const fixture = trackedProduct();
    const result = install({
      home: null,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["claude", "codex"],
      profile: "consensus",
      declarePath: writeDeclaration(fixture.workspaceRoot, { checks: declaredChecks, verify: passingVerify }, "two"),
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const [claude, codex] = result.clones as [string, string];
    writeFileSync(join(codex, "dirty.txt"), "uncommitted\n");

    expect(() => uninstallOnce(fixture, { deleteClones: true })).toThrow(/Nothing has been changed/);
    expect(existsSync(claude)).toBe(true);
    expect(existsSync(join(claude, ".git", "hooks", "pre-commit"))).toBe(true);
    expect(git(claude, "config", "--local", "--get", "consensus.agentId")).toBe("claude");
  });

  it("flat --wipe-runtime deletes the outer root when it is the sole workspace", () => {
    useFakeGit();
    const fixture = configuredWorkspace({ config: { ownerUi: "none" } });
    mkdirSync(join(fixture.coordRoot, "issue-1"));
    mkdirSync(join(fixture.coordRoot, "mirror.git"));
    const detachAllOwnerUiSync = vi.fn<TerminalBackend["detachAllOwnerUiSync"]>(() => {
      expect(existsSync(fixture.configPath)).toBe(true);
      return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
    });
    uninstallOnce(fixture, { wipeRuntime: true, terminalBackend: { detachAllOwnerUiSync } });
    expect(detachAllOwnerUiSync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      namespace: null, terminalGroup: workspaceTerminalGroup(fixture.coordRoot),
      root: fixture.coordRoot, settings: expect.objectContaining({ kind: "none" }),
      issues: [1], includeManual: true, agentIds: ["claude"], dryRun: false
    }));
    expect(existsSync(fixture.coordRoot)).toBe(false);
  });

  it("flat --wipe-runtime never deletes nested siblings when forced on a shared root", () => {
    useFakeGit();
    const first = configuredWorkspace();
    configuredWorkspace({ agents: ["codex"], coordRoot: first.coordRoot, configPath: nestedConfigPath(first.coordRoot, "otherserver") });
    // Two products share one runtime; both workspaces live under it.
    const otherWorkspace = dirname(nestedConfigPath(first.coordRoot, "otherserver"));
    expect(existsSync(otherWorkspace)).toBe(true);
    mkdirSync(join(first.coordRoot, "issue-1"));
    mkdirSync(join(first.coordRoot, "mirror.git"));
    mkdirSync(join(first.coordRoot, "owner-ui"), { mode: 0o700 });
    mkdirSync(join(otherWorkspace, "owner-ui"), { mode: 0o700 });

    expect(() => uninstallOnce(first, { wipeRuntime: true })).toThrow(/other workspace/);
    expect(existsSync(otherWorkspace)).toBe(true);
    expect(existsSync(join(first.coordRoot, "owner-ui"))).toBe(true);
    uninstallOnce(first, { wipeRuntime: true, force: true });
    expect(existsSync(first.coordRoot)).toBe(true);
    expect(existsSync(nestedConfigPath(first.coordRoot, "otherserver"))).toBe(true);
    expect(existsSync(join(first.coordRoot, "issue-1"))).toBe(false);
    expect(existsSync(join(first.coordRoot, "mirror.git"))).toBe(false);
    expect(existsSync(join(first.coordRoot, "owner-ui"))).toBe(false);
    expect(existsSync(join(otherWorkspace, "owner-ui"))).toBe(true);
  });

  it("unwires only coord-added Copilot state on uninstall and on Copilot deselection, honoring trust provenance", () => {
    const fixture = trackedProduct();
    const home = join(fixture.workspaceRoot, "home");
    const copilotHome = join(home, "copilot-home");
    mkdirSync(copilotHome, { recursive: true });
    const header = "// User settings belong in settings.json.\n";
    const ownerTrust = "/owner/kept/repo";
    writeFileSync(join(copilotHome, "config.json"), `${header}${JSON.stringify({ trustedFolders: [ownerTrust] }, null, 2)}\n`);
    const declarePath = writeDeclaration(fixture.workspaceRoot, { checks: declaredChecks, verify: passingVerify }, "copilot-uninstall");
    const env = { ...process.env, COPILOT_HOME: copilotHome };
    const copilotTempBase = join(fixture.workspaceRoot, "copilot-tmp-base");
    mkdirSync(copilotTempBase, { recursive: true });
    const completesRoot = defaultCompletesRoot(fixture.coordRoot);

    const installed = install({
      home,
      env,
      copilotTempBase,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["claude", "codex", "copilot"],
      profile: "consensus",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const [claudeClone, codexClone, copilotClone] = installed.clones as [string, string, string];
    const copilotSettingsPath = join(copilotClone, ".github/copilot/settings.local.json");
    const copilotSettings = JSON.parse(readFileSync(copilotSettingsPath, "utf8")) as Record<string, unknown>;
    copilotSettings.banner = "never";
    writeFileSync(copilotSettingsPath, `${JSON.stringify(copilotSettings, null, 2)}\n`);
    writeFileSync(join(copilotClone, "owner-note.txt"), "keep me\n");

    const recordPath = join(copilotClone, COPILOT_TMP_RECORD_RELATIVE_PATH);
    const preparedTmp = prepareCopilotTempDir({
      clone: copilotClone,
      coordRoot: fixture.coordRoot,
      completesRoot,
      baseDir: copilotTempBase
    });
    writeFileSync(join(preparedTmp, "scratch.txt"), "ephemeral\n");
    expect(existsSync(recordPath)).toBe(true);
    expect(existsSync(join(preparedTmp, "scratch.txt"))).toBe(true);

    expect(existsSync(join(copilotClone, ".coord/bin/gh"))).toBe(true);
    expect(existsSync(join(copilotClone, ".coord/bin/copilot-bash"))).toBe(true);
    expect(existsSync(join(copilotClone, "start-copilot.sh"))).toBe(true);

    // Re-install omitting both codex and copilot: only copilot is unwired (including its external temp dir); codex stays wired.
    install({
      home,
      env,
      copilotTempBase,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["claude"],
      profile: "solo",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });

    expect(existsSync(copilotClone)).toBe(true);
    expect(readFileSync(join(copilotClone, "owner-note.txt"), "utf8")).toBe("keep me\n");
    expect(existsSync(preparedTmp)).toBe(false);
    expect(existsSync(recordPath)).toBe(false);
    expect(existsSync(join(copilotClone, "start-copilot.sh"))).toBe(false);
    expect(existsSync(join(copilotClone, ".coord/bin/gh"))).toBe(false);
    expect(existsSync(join(copilotClone, ".coord/bin/copilot-bash"))).toBe(false);
    expect(existsSync(join(copilotClone, ".coord/bin/git"))).toBe(false);
    expect(existsSync(join(copilotClone, ".git/hooks/pre-commit"))).toBe(false);
    // Owner setting in settings.local.json survives while coord hooks and coord editorMode are removed.
    expect(JSON.parse(readFileSync(copilotSettingsPath, "utf8"))).toEqual({ banner: "never" });
    // Coord-added clone trust is removed while owner trust and JSONC header stay.
    const afterTrustRaw = readFileSync(join(copilotHome, "config.json"), "utf8");
    expect(afterTrustRaw.startsWith(header)).toBe(true);
    expect(JSON.parse(afterTrustRaw.slice(header.length)).trustedFolders).toEqual([ownerTrust]);
    // Non-Copilot omitted seat (codex) keeps its wiring unchanged.
    expect(existsSync(join(codexClone, "start-codex.sh"))).toBe(true);
    expect(existsSync(join(claudeClone, "start-claude.sh"))).toBe(true);

    // Re-install with copilot, then verify owner edits to start-copilot.sh survive reinstall, deselection, and uninstall.
    install({
      home,
      env,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["copilot"],
      profile: "solo",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const copilotLauncher = join(copilotClone, "start-copilot.sh");
    const editedLauncher = `${readFileSync(copilotLauncher, "utf8")}# owner custom edit\n`;
    writeFileSync(copilotLauncher, editedLauncher, { mode: 0o755 });

    // Reinstall with Copilot preserves the owner-edited launcher rather than overwriting it.
    const reinstallLogs: string[] = [];
    install({
      home,
      env,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["copilot"],
      profile: "solo",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: (msg) => reinstallLogs.push(msg)
    });
    expect(readFileSync(copilotLauncher, "utf8")).toBe(editedLauncher);
    expect(reinstallLogs.join("")).toContain(`kept ${copilotLauncher}`);

    // Deselecting Copilot preserves the owner-edited launcher and reports it as kept.
    const deselectLogs: string[] = [];
    install({
      home,
      env,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["claude"],
      profile: "solo",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: (msg) => deselectLogs.push(msg)
    });
    expect(existsSync(copilotLauncher)).toBe(true);
    expect(readFileSync(copilotLauncher, "utf8")).toBe(editedLauncher);
    expect(deselectLogs.join("")).toContain("kept:");
    expect(deselectLogs.join("")).toContain("start-copilot.sh");

    // Re-install with copilot, then uninstall with a DIFFERENT COPILOT_HOME, an edited wrapper, and the edited launcher.
    install({
      home,
      env,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["copilot"],
      profile: "solo",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const otherCopilotHome = join(home, "other-copilot-home");
    mkdirSync(otherCopilotHome, { recursive: true });
    writeFileSync(join(otherCopilotHome, "config.json"), `${JSON.stringify({ trustedFolders: [copilotClone] }, null, 2)}\n`);
    writeFileSync(join(copilotClone, ".coord/bin/gh"), "#!/bin/sh\necho owner-custom\n", { mode: 0o755 });

    const uninstalled = uninstallOnce(fixture, { home, copilotTempBase, env: { ...process.env, COPILOT_HOME: otherCopilotHome } });
    expect(uninstalled.kept.join("\n")).toContain("differs from active");
    expect(uninstalled.kept.join("\n")).toContain(".coord/bin/gh");
    expect(uninstalled.kept.join("\n")).toContain("start-copilot.sh");
    // New COPILOT_HOME was never modified, and edited .coord/bin/gh + edited start-copilot.sh were preserved.
    expect(JSON.parse(readFileSync(join(otherCopilotHome, "config.json"), "utf8")).trustedFolders).toEqual([copilotClone]);
    expect(readFileSync(join(copilotClone, ".coord/bin/gh"), "utf8")).toContain("owner-custom");
    expect(readFileSync(copilotLauncher, "utf8")).toBe(editedLauncher);

    // Ownership checks for Copilot's external temporary directory and record.
    rmSync(join(copilotClone, ".coord/bin/gh"), { force: true });
    rmSync(copilotLauncher, { force: true });
    const installedForTmp = install({
      home,
      env,
      copilotTempBase,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["copilot"],
      profile: "solo",
      declarePath,
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const savedConfig = readFileSync(installedForTmp.configPath, "utf8");
    const restoreConfig = () => writeFileSync(installedForTmp.configPath, savedConfig);
    const emptyInPlace = (dir: string) => {
      for (const entry of readdirSync(dir)) rmSync(join(dir, entry), { recursive: true, force: true });
    };

    // (a) Empty in place (preserving inode & birthtime) + owner file, record intact: refused at launch, kept & reported on uninstall.
    const tmpDir = prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase });
    emptyInPlace(tmpDir);
    const ownerFile = join(tmpDir, "owner-secret.txt");
    writeFileSync(ownerFile, "owner-data\n");
    expect(() => prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase })).toThrow(tmpDir);
    const keptInPlace = uninstallOnce(fixture, { home, copilotTempBase, env });
    expect(keptInPlace.kept.join("\n")).toContain(tmpDir);
    expect(readFileSync(ownerFile, "utf8")).toBe("owner-data\n");

    // (b) Mismatched marker + owner file: refused at launch, kept & reported on uninstall.
    restoreConfig();
    symlinkSync("0".repeat(32), join(tmpDir, COPILOT_TMP_MARKER_NAME));
    writeFileSync(ownerFile, "owner-data-2\n");
    expect(() => prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase })).toThrow(tmpDir);
    const keptMismatch = uninstallOnce(fixture, { home, copilotTempBase, env });
    expect(keptMismatch.kept.join("\n")).toContain(tmpDir);
    expect(readFileSync(ownerFile, "utf8")).toBe("owner-data-2\n");

    // (c) No record + owner file: refused at launch, kept & reported on uninstall; an empty dir is accepted.
    restoreConfig();
    rmSync(recordPath, { force: true });
    expect(() => prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase })).toThrow(tmpDir);
    const keptNoRecord = uninstallOnce(fixture, { home, copilotTempBase, env });
    expect(keptNoRecord.kept.join("\n")).toContain(tmpDir);
    expect(readFileSync(ownerFile, "utf8")).toBe("owner-data-2\n");
    emptyInPlace(tmpDir);
    expect(prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase })).toBe(tmpDir);
    expect(existsSync(recordPath)).toBe(true);

    // (d) Record replaced with a symlink to an owner file: refused at launch, kept & reported on uninstall, target untouched.
    restoreConfig();
    const symlinkTarget = join(fixture.workspaceRoot, "owner-target.txt");
    writeFileSync(symlinkTarget, "untouched-target\n");
    rmSync(recordPath, { force: true });
    symlinkSync(symlinkTarget, recordPath);
    expect(() => prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase })).toThrow(recordPath);
    const keptSymlink = uninstallOnce(fixture, { home, copilotTempBase, env });
    expect(keptSymlink.kept.join("\n")).toContain(recordPath);
    expect(keptSymlink.kept.join("\n")).toContain(tmpDir);
    expect(lstatSync(recordPath).isSymbolicLink()).toBe(true);
    expect(readFileSync(symlinkTarget, "utf8")).toBe("untouched-target\n");
    expect(existsSync(tmpDir)).toBe(true);

    // (e) Record tracked by Git: refused at launch, kept & reported on uninstall.
    restoreConfig();
    rmSync(recordPath, { force: true });
    emptyInPlace(tmpDir);
    prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase });
    git(copilotClone, "add", "-f", COPILOT_TMP_RECORD_RELATIVE_PATH);
    git(copilotClone, "commit", "--no-verify", "-qm", "track copilot-tmp record");
    expect(() => prepareCopilotTempDir({ clone: copilotClone, coordRoot: fixture.coordRoot, completesRoot, baseDir: copilotTempBase })).toThrow(recordPath);
    const keptTracked = uninstallOnce(fixture, { home, copilotTempBase, env });
    expect(keptTracked.kept.join("\n")).toContain(recordPath);
    expect(keptTracked.kept.join("\n")).toContain(tmpDir);
    expect(existsSync(recordPath)).toBe(true);
    expect(existsSync(tmpDir)).toBe(true);
  });
});
