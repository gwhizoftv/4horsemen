import childProcess from "node:child_process";
import { appendFileSync, chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { git, localConfigGet, readLocalConfig, trackedLookup, worktreeRoot } from "../src/gitExec.js";
import {
  OWNER_WORKSPACE_CONFIG_KEY,
  nestedConfigPath,
  recordOwnerWorkspace,
  resolveWorkspaceFromProduct,
  resolveWorkspaceFromWorktree,
  resolveWorkspaceLocation,
  selectWorkspaceLocation,
  listIssueNumbersInWorkspace
} from "../src/workspace.js";
import { makeGitRepo, type LocalProduct } from "./support/workspaceFixture.js";

const roots: string[] = [];
const products: LocalProduct[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const product of products.splice(0)) product.cleanup();
});

const config = (project: string, productRoot?: string) => ({
  project,
  origin: `https://github.com/example/${project}.git`,
  agents: [{ id: "claude", root: `/tmp/${project}-claude`, launcher: "start-claude.sh" }],
  branch: "issue-{issue}/{agent}",
  checks: [{ name: "ok", argv: ["true"] }],
  ...(productRoot === undefined
    ? {}
    : {
        coordination: {
          installRoot: "/tmp/coordination",
          cliEntry: "/tmp/coordination/dist/main.js",
          version: "0.1.0",
          commit: "a".repeat(40),
          canonicalDigest: "b".repeat(64),
          installedAt: "2026-08-11T17:40:00.000Z",
          productRoot,
          cloneRoot: "/tmp",
          vendored: false,
          bootstrapped: false,
          ownsInstallRoot: false,
          wroteProductIgnore: false,
          wroteAgentsMd: false
        }
      })
});

const writeConfig = (path: string, project: string, productRoot?: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config(project, productRoot), null, 2)}\n`);
};

describe("workspace layout", () => {
  it("resolves registered clone subdirectories but rejects crossed or invalid locators", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-agent-locator-")); roots.push(root);
    const clone = join(root, "clone"), configPath = join(root, "runtime/config.json");
    mkdirSync(join(clone, "sub"), { recursive: true });
    git(clone, "init", "-q");
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ ...config("app", clone), agents: [{ id: "claude", root: clone, launcher: "start-claude.sh" }] }));
    git(clone, "config", "coord.workspaceConfig", configPath);
    git(clone, "config", "consensus.agentId", "claude");
    expect(resolveWorkspaceFromWorktree(join(clone, "sub")).configPath).toBe(configPath);
    git(clone, "config", "consensus.agentId", "codex");
    expect(() => resolveWorkspaceFromWorktree(clone)).toThrow("different agent/repository");
    git(clone, "config", "consensus.agentId", "claude");
    git(clone, "config", "coord.workspaceConfig", "relative/config.json");
    expect(() => resolveWorkspaceFromWorktree(clone)).toThrow("missing or invalid");
    git(clone, "config", "coord.workspaceConfig", configPath);
    git(clone, "config", "coord.ownerWorkspaceConfig", join(root, "missing.json"));
    expect(() => resolveWorkspaceFromWorktree(clone)).toThrow(); // invalid owner binding cannot fall through to agent binding
    const ownerConfig = join(root, "owner/config.json");
    writeConfig(ownerConfig, "owner", clone);
    git(clone, "config", "coord.ownerWorkspaceConfig", ownerConfig);
    expect(resolveWorkspaceFromProduct(clone).configPath).toBe(ownerConfig); // explicit owner selection remains available
    expect(() => resolveWorkspaceFromWorktree(clone)).toThrow("different workspaces");
    git(clone, "config", "coord.workspaceConfig", join(root, "missing-agent.json"));
    expect(() => resolveWorkspaceFromWorktree(clone)).toThrow(); // a valid owner cannot hide a stale agent locator
    git(clone, "config", "coord.workspaceConfig", configPath);
    const alias = join(dirname(configPath), "config-alias.json");
    symlinkSync(configPath, alias);
    git(clone, "config", "coord.ownerWorkspaceConfig", alias);
    expect(resolveWorkspaceFromWorktree(clone).configPath).toBe(alias); // canonical aliases are not conflicting locators
    git(clone, "config", "consensus.agentId", "codex");
    expect(() => resolveWorkspaceFromWorktree(clone)).toThrow("different agent/repository");
    expect(() => resolveWorkspaceFromWorktree(root)).toThrow("not a Git worktree");
  });
  it("diagnoses missing and non-directory working paths without a spawn error", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-path-"));
    roots.push(root);
    const missing = join(root, "missing");
    const deleted = join(root, "deleted");
    mkdirSync(deleted);
    rmSync(deleted, { recursive: true });
    const file = join(root, "file");
    writeFileSync(file, "not a directory\n");
    const dangling = join(root, "dangling");
    symlinkSync(missing, dangling, "dir");

    for (const [path, reason] of [
      [missing, "working directory does not exist"],
      [deleted, "working directory does not exist"],
      [dangling, "working directory does not exist"],
      [file, "working directory is not a directory"],
      [join(file, "child"), "working directory is not a directory"]
    ] as const) {
      expect(() => resolveWorkspaceFromProduct(path)).toThrow(`${path}: ${reason}`);
      expect(() => resolveWorkspaceFromProduct(path)).not.toThrow(/spawnSync/);
    }
    // An existing directory remains an ordinary Git discovery failure.
    expect(worktreeRoot(root)).toBeNull();
    expect(() => resolveWorkspaceFromProduct(root)).toThrow("not a Git worktree");
  });

  it("distinguishes a missing Git executable from a missing working directory", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-path-"));
    roots.push(root);
    const previousPath = process.env.PATH;
    try {
      process.env.PATH = root;
      expect(() => worktreeRoot(root)).toThrow(
        `Cannot run git rev-parse --show-toplevel in ${root}: could not find or launch git; check PATH; detail: spawnSync git ENOENT`
      );
      expect(() => worktreeRoot(root)).not.toThrow("working directory does not exist");
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "identifies inaccessible working directories without calling them missing",
    () => {
      const root = mkdtempSync(join(tmpdir(), "coord-path-"));
      roots.push(root);
      const child = join(root, "child");
      mkdirSync(child);
      try {
        chmodSync(root, 0o000);
        expect(() => worktreeRoot(child)).toThrow("working directory is inaccessible");
        expect(() => worktreeRoot(child)).toThrow("EACCES");
      } finally {
        chmodSync(root, 0o700);
      }
    }
  );

  it("rechecks a disappeared working directory and preserves other launch errors", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-path-"));
    roots.push(root);
    const spawn = vi.spyOn(childProcess, "spawnSync");
    syncBuiltinESMExports();
    const failed = (code: string) => ({
      pid: 0, output: [], stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), status: null, signal: null,
      error: Object.assign(new Error(`spawnSync git ${code}`), { code })
    });
    try {
      spawn.mockImplementationOnce(() => {
        rmSync(root, { recursive: true });
        return failed("ENOENT");
      });
      expect(() => git(root, "rev-parse", "--show-toplevel")).toThrow(
        `Cannot run git rev-parse --show-toplevel in ${root}: working directory does not exist; detail: spawnSync git ENOENT`
      );
      expect(spawn).toHaveBeenCalledTimes(1);
      mkdirSync(root);
      spawn.mockImplementationOnce(() => failed("EACCES"));
      expect(() => git(root, "rev-parse", "--show-toplevel")).toThrow(
        `Cannot run git rev-parse --show-toplevel in ${root}: spawnSync git EACCES`
      );
    } finally {
      spawn.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("uses flat for a fresh product and preserves it when a second product is added", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-layout-"));
    roots.push(root);
    const first = selectWorkspaceLocation(root, "alpha");
    expect(first).toMatchObject({ layout: "flat", configPath: join(root, "config.json") });
    writeConfig(first.configPath, "alpha");

    const second = selectWorkspaceLocation(root, "beta");
    expect(second).toMatchObject({ layout: "nested", configPath: nestedConfigPath(root, "beta") });
    expect(resolveWorkspaceLocation(root, "alpha")?.configPath).toBe(first.configPath);
  });

  it("resolves flat before nested for the same project and reuses old nested installs", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-layout-"));
    roots.push(root);
    const nested = nestedConfigPath(root, "alpha");
    writeConfig(nested, "alpha");
    expect(resolveWorkspaceLocation(root, "alpha")?.configPath).toBe(nested);
    expect(selectWorkspaceLocation(root, "alpha").configPath).toBe(nested);

    const flat = join(root, "config.json");
    writeConfig(flat, "alpha");
    expect(resolveWorkspaceLocation(root, "alpha")?.configPath).toBe(flat);
  });

  it("treats a malformed flat config as occupied rather than overwriting it", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-layout-"));
    roots.push(root);
    writeFileSync(join(root, "config.json"), "{broken");
    expect(selectWorkspaceLocation(root, "beta")).toMatchObject({
      layout: "nested",
      configPath: nestedConfigPath(root, "beta")
    });
    expect(resolveWorkspaceLocation(root, "beta")).toBeNull();
    expect(resolveWorkspaceLocation(root, "beta", { acceptUnreadableFlat: true })?.configPath).toBe(
      join(root, "config.json")
    );
  });

  it("nests when flat runtime state remains after its config is removed", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-layout-"));
    roots.push(root);
    mkdirSync(join(root, "issue-1"));
    mkdirSync(join(root, "mirror.git"));
    expect(selectWorkspaceLocation(root, "beta")).toMatchObject({
      layout: "nested",
      configPath: nestedConfigPath(root, "beta")
    });
    expect(listIssueNumbersInWorkspace(root)).toEqual([1]);
  });

  it("uses a safe owner-only locator rather than an agent-wiring key", () => {
    const product = makeGitRepo();
    products.push(product);
    const configPath = join(product.coordRoot, "config.json");
    writeConfig(configPath, "myserver", product.productRoot);
    recordOwnerWorkspace(product.productRoot, configPath);

    expect(localConfigGet(product.productRoot, "remote.origin.url")).toBeNull();
    expect(localConfigGet(product.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(configPath);
    for (const key of ["coord.installRoot", "coord.cliEntry", "coord.workspaceConfig"]) {
      expect(localConfigGet(product.productRoot, key)).toBeNull();
    }
    expect(resolveWorkspaceFromProduct(product.productRoot)).toMatchObject({ configPath, layout: "flat" });
    const subdirectory = join(product.productRoot, "subdirectory");
    const alias = join(product.workspaceRoot, "product-alias");
    mkdirSync(subdirectory);
    symlinkSync(product.productRoot, alias, "dir");
    for (const path of [subdirectory, alias]) {
      expect(resolveWorkspaceFromProduct(path)).toMatchObject({ configPath, layout: "flat" });
    }
  });

  it("keeps same-named products registered in their own canonical worktrees", () => {
    const first = makeGitRepo("api");
    products.push(first);
    const second = makeGitRepo("api");
    products.push(second);
    const firstConfig = join(first.coordRoot, "config.json");
    const secondConfig = join(second.coordRoot, "config.json");
    writeConfig(firstConfig, "api", first.productRoot);
    writeConfig(secondConfig, "api", second.productRoot);
    recordOwnerWorkspace(first.productRoot, firstConfig);
    recordOwnerWorkspace(second.productRoot, secondConfig);

    expect(resolveWorkspaceFromProduct(first.productRoot).configPath).toBe(firstConfig);
    expect(resolveWorkspaceFromProduct(second.productRoot).configPath).toBe(secondConfig);
  });
});

describe("one reading for several Git questions", () => {
  const repo = () => { const product = makeGitRepo(); products.push(product); return product.productRoot; };

  it("answers every key as a single-key read does, including odd, repeated, missing and unreadable values", () => {
    const root = repo(), file = join(root, ".git/config");
    appendFileSync(file, '[coord]\n\tcliEntry = "  /a b  "\n\tvalueless\n\tempty =\n\tagain = one\n\tagain = two\n' +
      '[credential "https://GitHub.com"]\n\thelper =\n\thelper = "!x \\"y\\""\n[include]\n\tpath = other\n');
    writeFileSync(join(root, ".git/other"), "[coord]\n\tincluded = yes\n");
    const keys = ["coord.cliEntry", "COORD.CLIENTRY", "coord.valueless", "coord.empty", "coord.again", "coord.included", "coord.absent",
      "credential.https://GitHub.com.Helper", "credential.https://github.com.helper"];
    const same = () => {
      const local = readLocalConfig(root);
      expect(keys.map((key) => [key, local.get(key)])).toEqual(keys.map((key) => [key, localConfigGet(root, key)]));
      return local;
    };
    const local = same();
    expect(local.error).toBeNull();
    expect(local.get("coord.cliEntry")).toBe("/a b");
    expect(local.values("coord.cliEntry")).toEqual(["  /a b  "]);
    expect(local.values("credential.https://GitHub.com.helper")).toEqual(["", '!x "y"']);
    // Git lists a missing file as an error, but `--get` calls each key unset.
    rmSync(file);
    expect(same().error).toBeNull();
    writeFileSync(file, "[broken\n");
    expect(same().error).toContain("bad config line 1");
  });

  it("reads tracked files once per lookup and sees later changes only through a new one", () => {
    const root = repo();
    writeFileSync(join(root, "Kept.txt"), "x");
    mkdirSync(join(root, "Folder"));
    writeFileSync(join(root, "Folder/file"), "x");
    git(root, "add", "Kept.txt");
    const tracked = trackedLookup(root);
    expect(tracked(join(root, "kept.TXT"))).toBe("Kept.txt");
    git(root, "add", "Folder/file");
    expect(tracked(join(root, "folder"))).toBeNull();
    expect(trackedLookup(root)(join(root, "absent"), join(root, "folder"))).toBe("Folder/file");
  });
});
