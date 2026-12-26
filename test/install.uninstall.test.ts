import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertInstallDeletionAllowed, install } from "../src/install.js";
import { workspaceTerminalGroup } from "../src/paths.js";
import type { TerminalBackend } from "../src/terminal.js";
import { readConfig } from "../src/state.js";
import { nestedConfigPath } from "../src/workspace.js";
import { closeXtermViews, openXtermTitles, readDaemonRecord, shutdownXtermDaemon } from "../src/xtermOwnerUi.js";
import {
  declaredChecks,
  git,
  makeProduct,
  passingVerify,
  repoRoot,
  silence,
  tryGit,
  writeDeclaration,
  type ProductFixture
} from "./support/workspaceFixture.js";
import { fixtures, product, installOnce, uninstallOnce } from "./support/installFixture.js";

type Daemon = { root: string; child: ChildProcess; exited: Promise<unknown> };

const expectCoordinationDeletionRefused = (
  fixture: ProductFixture,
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
    const fixture = product();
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
    const fixture = product();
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

  it("stops this workspace's browser daemon and no other one", async () => {
    const fixture = product();
    const { configPath } = installOnce(fixture, { ownerUi: "xterm", xtermHost: () => ({ daemon: "stopped", warnings: [] }) });
    const other = join(fixture.workspaceRoot, "other-runtime");
    const daemons = [dirname(configPath), other].map((root) => {
      mkdirSync(join(root, "owner-ui"), { mode: 0o700, recursive: true });
      const child = spawn(process.execPath, [join(repoRoot, "dist", "main.js"), "xterm-daemon", "--coord-runtime", root], { stdio: "ignore", cwd: "/" });
      return { root, child, exited: new Promise((resolvePromise) => child.once("exit", resolvePromise)) };
    }) as [Daemon, Daemon];
    const [mine, theirs] = daemons;
    try {
      for (const { root } of daemons) await expect.poll(() => readDaemonRecord(root), { timeout: 10_000 }).not.toBeNull();
      const live = readDaemonRecord(theirs.root);
      expect(live!.pid).toBe(theirs.child.pid);
      // The synchronous calls that teardown uses reach a real daemon.
      expect(openXtermTitles(mine.root, ["coord-1/claude"])).toEqual([]);
      closeXtermViews(mine.root, ["coord-1/claude"]);
      uninstallOnce(fixture, { dryRun: true });
      expect(readDaemonRecord(mine.root)).not.toBeNull();
      const { changes } = uninstallOnce(fixture);
      await mine.exited;
      expect(existsSync(join(mine.root, "owner-ui"))).toBe(false);
      expect(changes.join("\n")).not.toContain("Terminal");
      expect(readDaemonRecord(theirs.root)).toEqual(live);
      expect(theirs.child.exitCode).toBeNull();
      // A record left by a process that is gone is only a file.
      writeFileSync(join(theirs.root, "owner-ui", "daemon.json"), JSON.stringify({ ...live, pid: 2 ** 22 + 1 }), { mode: 0o600 });
      shutdownXtermDaemon(theirs.root);
      expect(existsSync(join(theirs.root, "owner-ui"))).toBe(false);
    } finally {
      for (const { child } of daemons) child.kill();
    }
  });

  it("installs the Claude status-line tee in the ignored clone layer and removes it on uninstall", () => {
    const fixture = product();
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
    const written = product();
    writeFileSync(join(written.productRoot, ".gitignore"), "# product's own\nbuild/\n");
    installOnce(written, { writeProduct: true });
    uninstallOnce(written);
    const remaining = readFileSync(join(written.productRoot, ".gitignore"), "utf8");
    expect(remaining).toContain("build/");
    expect(remaining).not.toContain("coordination managed block");

    const untouched = product();
    writeFileSync(join(untouched.productRoot, ".gitignore"), "# product's own\nbuild/\n");
    git(untouched.productRoot, "add", "-A");
    git(untouched.productRoot, "commit", "-qm", "add ignore");
    installOnce(untouched);
    uninstallOnce(untouched);
    expect(readFileSync(join(untouched.productRoot, ".gitignore"), "utf8")).toBe("# product's own\nbuild/\n");
  });

  it("refuses to delete a dirty clone without --force", () => {
    const fixture = product();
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
    const fixture = product();
    const installed = installOnce(fixture);
    expectCoordinationDeletionRefused(fixture, installed);
  });
});

describe("coord uninstall — scope", () => {
  it("keeps owner-authored material in the workspace directory", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const plans = join(dirname(result.configPath), ".plans", "issue-7");
    mkdirSync(plans, { recursive: true });
    writeFileSync(join(plans, "plan.md"), "# owner-authored plan\n");

    uninstallOnce(fixture);
    expect(existsSync(result.configPath)).toBe(false);
    expect(readFileSync(join(plans, "plan.md"), "utf8")).toContain("owner-authored");
  });

  it("decides the dirty-clone refusal before unwiring anything", () => {
    const fixture = product();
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
    const fixture = product();
    const installed = installOnce(fixture);
    mkdirSync(join(fixture.coordRoot, "issue-1"));
    mkdirSync(join(fixture.coordRoot, "mirror.git"));
    const detachAllOwnerUiSync = vi.fn<TerminalBackend["detachAllOwnerUiSync"]>(() => {
      expect(existsSync(installed.configPath)).toBe(true);
      return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
    });
    uninstallOnce(fixture, { wipeRuntime: true, terminalBackend: { detachAllOwnerUiSync } });
    expect(detachAllOwnerUiSync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      namespace: null, terminalGroup: workspaceTerminalGroup(fixture.coordRoot),
      issues: [1], includeManual: true, agentIds: ["claude"], dryRun: false
    }));
    expect(existsSync(fixture.coordRoot)).toBe(false);
  });

  it("flat --wipe-runtime never deletes nested siblings when forced on a shared root", () => {
    const first = product();
    installOnce(first);
    const second = makeProduct("go", "otherserver");
    fixtures.push(second);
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

    expect(() => uninstallOnce(first, { wipeRuntime: true })).toThrow(/other workspace/);
    expect(existsSync(otherWorkspace)).toBe(true);
    uninstallOnce(first, { wipeRuntime: true, force: true });
    expect(existsSync(first.coordRoot)).toBe(true);
    expect(existsSync(nestedConfigPath(first.coordRoot, "otherserver"))).toBe(true);
    expect(existsSync(join(first.coordRoot, "issue-1"))).toBe(false);
    expect(existsSync(join(first.coordRoot, "mirror.git"))).toBe(false);
  });

  it("refuses --delete-coordination because no install owns the checkout", () => {
    const fixture = product();
    const installed = installOnce(fixture, { bootstrap: false });
    expectCoordinationDeletionRefused(fixture, installed);
  });
});
