import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertInstallDeletionAllowed, install } from "../src/install.js";
import { cloneDependencyReceiptPath } from "../src/dependencyInstall.js";
import { workspaceTerminalGroup } from "../src/paths.js";
import type { TerminalBackend } from "../src/terminal.js";
import { readConfig } from "../src/state.js";
import { nestedConfigPath } from "../src/workspace.js";
import {
  declaredChecks,
  git,
  passingVerify,
  repoRoot,
  silence,
  tryGit,
  writeDeclaration,
  type LocalProduct
} from "./support/workspaceFixture.js";
import { trackedProduct, installOnce, uninstallOnce } from "./support/installFixture.js";

const expectCoordinationDeletionRefused = (
  fixture: LocalProduct,
  installed: ReturnType<typeof install>
): void => {
  const owned = readConfig(installed.configPath).coordination?.ownsInstallRoot === true;
  expect(() => uninstallOnce(fixture, { deleteCoordination: true })).toThrow(
    owned ? /test run \(VITEST is set\) must not delete/ : /not create the coordination checkout/
  );
  expect(existsSync(join(repoRoot, "package.json"))).toBe(true);
};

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
    const result = installOnce(fixture);
    const clone = result.clones[0] as string;

    uninstallOnce(fixture);

    expect(existsSync(clone)).toBe(true);
    expect(existsSync(join(clone, ".coord"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "coord-hooks.json"))).toBe(false);
    expect(existsSync(join(clone, "start-claude.sh"))).toBe(false);
    expect(tryGit(clone, "config", "--local", "--get", "consensus.agentId").exitCode).not.toBe(0);
    expect(readFileSync(join(clone, ".git", "info", "exclude"), "utf8")).not.toContain("coordination managed block");
    expect(existsSync(result.configPath)).toBe(false);
  });

  it("removes coordinator-owned per-clone dependency receipts on uninstall while preserving dependencies and dry-run state", () => {
    const fixture = trackedProduct("plain");
    writeFileSync(join(fixture.productRoot, "package.json"), JSON.stringify({ name: "app" }));
    writeFileSync(join(fixture.productRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    writeFileSync(
      join(fixture.productRoot, "install-deps.sh"),
      "#!/bin/sh\nmkdir -p node_modules\necho ok > node_modules/pkg.txt\n",
      { mode: 0o755 }
    );
    git(fixture.productRoot, "add", "package.json", "pnpm-lock.yaml", "install-deps.sh");
    git(fixture.productRoot, "commit", "-qm", "add dependency install fixture");
    git(fixture.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
    const declarePath = writeDeclaration(fixture.workspaceRoot, {
      verify: passingVerify,
      checks: declaredChecks,
      dependencyInstall: { argv: ["./install-deps.sh"], cwd: "." }
    }, "deps");

    const installed = installOnce(fixture, { declarePath });
    const clone = installed.clones[0]!;
    const { gitDirectory, receiptPath } = cloneDependencyReceiptPath(clone);
    const unrelatedGitMeta = join(gitDirectory, "owner-note.txt");
    writeFileSync(unrelatedGitMeta, "keep me\n");

    expect(existsSync(receiptPath)).toBe(true);
    expect(readFileSync(join(clone, "node_modules/pkg.txt"), "utf8")).toBe("ok\n");
    expect(readFileSync(join(clone, ".git/info/exclude"), "utf8")).toContain("/node_modules/");

    // Dry-run leaves receipt and excludes intact.
    uninstallOnce(fixture, { dryRun: true });
    expect(existsSync(receiptPath)).toBe(true);
    expect(readFileSync(join(clone, ".git/info/exclude"), "utf8")).toContain("/node_modules/");

    // Real uninstall removes receipt and managed excludes, keeping clone, node_modules, and unrelated Git metadata.
    uninstallOnce(fixture);
    expect(existsSync(clone)).toBe(true);
    expect(existsSync(receiptPath)).toBe(false);
    expect(readFileSync(join(clone, "node_modules/pkg.txt"), "utf8")).toBe("ok\n");
    expect(readFileSync(unrelatedGitMeta, "utf8")).toBe("keep me\n");
    expect(readFileSync(join(clone, ".git/info/exclude"), "utf8")).not.toContain("coordination managed block");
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
    const written = trackedProduct();
    writeFileSync(join(written.productRoot, ".gitignore"), "# product's own\nbuild/\n");
    installOnce(written, { writeProduct: true });
    uninstallOnce(written);
    const remaining = readFileSync(join(written.productRoot, ".gitignore"), "utf8");
    expect(remaining).toContain("build/");
    expect(remaining).not.toContain("coordination managed block");

    const untouched = trackedProduct();
    writeFileSync(join(untouched.productRoot, ".gitignore"), "# product's own\nbuild/\n");
    git(untouched.productRoot, "add", "-A");
    git(untouched.productRoot, "commit", "-qm", "add ignore");
    installOnce(untouched);
    uninstallOnce(untouched);
    expect(readFileSync(join(untouched.productRoot, ".gitignore"), "utf8")).toBe("# product's own\nbuild/\n");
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

  it("refuses --delete-coordination for a checkout it did not create", () => {
    const fixture = trackedProduct();
    const installed = installOnce(fixture);
    expectCoordinationDeletionRefused(fixture, installed);
  });
});

describe("coord uninstall — scope", () => {
  it("keeps owner-authored material in the workspace directory", () => {
    const fixture = trackedProduct();
    const result = installOnce(fixture);
    const plans = join(dirname(result.configPath), ".plans", "issue-7");
    mkdirSync(plans, { recursive: true });
    writeFileSync(join(plans, "plan.md"), "# owner-authored plan\n");
    const viewer = join(dirname(result.configPath), "owner-ui");
    mkdirSync(viewer, { mode: 0o700 });
    writeFileSync(join(viewer, "notes.html"), "keep");

    uninstallOnce(fixture);
    expect(existsSync(result.configPath)).toBe(false);
    expect(readFileSync(join(plans, "plan.md"), "utf8")).toContain("owner-authored");
    expect(readFileSync(join(viewer, "notes.html"), "utf8")).toBe("keep");
  });

  it("removes leftover browser launches and an otherwise empty nested workspace without wiping runtime", () => {
    const fixture = trackedProduct();
    mkdirSync(join(fixture.coordRoot, "issue-8"));
    const flat = join(fixture.coordRoot, "owner-ui");
    mkdirSync(flat, { mode: 0o700 });
    const nested = dirname(installOnce(fixture, { ownerUi: "none" }).configPath);
    expect(nested).toBe(dirname(nestedConfigPath(fixture.coordRoot, "myserver")));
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
    const fixture = trackedProduct();
    const installed = installOnce(fixture, { ownerUi: "none" });
    mkdirSync(join(fixture.coordRoot, "issue-1"));
    mkdirSync(join(fixture.coordRoot, "mirror.git"));
    const detachAllOwnerUiSync = vi.fn<TerminalBackend["detachAllOwnerUiSync"]>(() => {
      expect(existsSync(installed.configPath)).toBe(true);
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
    const first = trackedProduct();
    installOnce(first);
    const second = trackedProduct("go", "otherserver");
    install({
      home: null,
      installRoot: repoRoot,
      productRoot: second.productRoot,
      coordRoot: first.coordRoot,
      agents: ["codex"],
      profile: "solo",
      declarePath: writeDeclaration(second.workspaceRoot, { checks: declaredChecks, verify: passingVerify }),
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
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

  it("refuses --delete-coordination because no install owns the checkout", () => {
    const fixture = trackedProduct();
    const installed = installOnce(fixture, { bootstrap: false });
    expectCoordinationDeletionRefused(fixture, installed);
  });
});
