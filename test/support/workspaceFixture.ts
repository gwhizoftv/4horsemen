import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Fixtures for the installer tests.
 *
 * The install root is this repository, because that is what an operator's
 * install root actually is: a coordination checkout with `githooks/`,
 * `templates/`, `scripts/lib/launcher.sh`, and a build. Substituting a
 * hand-built stand-in would leave the real hook bodies untested, which is where
 * the failures this issue is about have historically lived.
 *
 * That also means `--delete-coordination` against a fixture stamped from this
 * tree would delete the checkout under test if the tree is bootstrap-owned
 * (`~/.local/share/coordination`). Uninstall refuses that while `VITEST` is set.
 */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The hooks resolve declared verification through the built CLI entry point, so
 * these tests exercise `dist/`, not the sources vitest transforms. A stale build
 * makes every hook fail against the previous schema, so it is rebuilt whenever a
 * source file is newer — the same rule the `coord` wrapper applies.
 */
export const ensureBuilt = (): string => {
  const entry = join(repoRoot, "dist", "main.js");
  const builtAt = existsSync(entry) ? statSync(entry).mtimeMs : 0;
  const newest = (dir: string): number =>
    readdirSync(dir, { withFileTypes: true }).reduce((latest, item) => {
      const path = join(dir, item.name);
      return Math.max(latest, item.isDirectory() ? newest(path) : statSync(path).mtimeMs);
    }, 0);
  if (builtAt === 0 || newest(join(repoRoot, "src")) > builtAt) {
    execFileSync("pnpm", ["build"], { cwd: repoRoot, stdio: "inherit" });
  }
  return entry;
};

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com"
    }
  }).trim();

export type GitAttempt = { exitCode: number; stdout: string; stderr: string };

/** Run git without throwing, so a hook's refusal can be asserted on. */
export const tryGit = (cwd: string, ...args: string[]): GitAttempt => {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com"
    }
  });
  return { exitCode: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

export type TempDirectory = { workspaceRoot: string; cleanup: () => void };
export type LocalProduct = TempDirectory & { productRoot: string; coordRoot: string };
export type ProductFixture = LocalProduct & { originPath: string };
export type ProductKind = "go" | "plain";

export const makeTempDirectory = (prefix = "coord-test-"): TempDirectory => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  try {
    // A shared trust parent needs three path components even under /tmp.
    const workspaceRoot = join(realpathSync(root), "workspace");
    mkdirSync(workspaceRoot);
    return { workspaceRoot, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
};

// A caller cannot register cleanup until construction has succeeded.
const prepare = <T extends TempDirectory, R>(fixture: T, build: (input: T) => R): R => {
  try {
    return build(fixture);
  } catch (error) {
    fixture.cleanup();
    throw error;
  }
};

/** The commit a branch or remote branch names. Starts Git only when the ref is not a file of its own. */
export const tipOf = (repo: string, name: string): string => {
  const ref = ["heads", "remotes"].map((kind) => join(repo, ".git/refs", kind, name)).find((path) => existsSync(path));
  return ref === undefined ? git(repo, "rev-parse", name) : readFileSync(ref, "utf8").trim();
};

/** The branch checked out, or `HEAD` when detached, as `rev-parse --abbrev-ref HEAD` puts it. */
export const branchOf = (repo: string): string =>
  /^ref: refs\/heads\/(.+)$/.exec(readFileSync(join(repo, ".git/HEAD"), "utf8").trim())?.[1] ?? "HEAD";

/** The commit checked out. */
export const headOf = (repo: string): string => {
  const branch = branchOf(repo);
  return branch === "HEAD" ? readFileSync(join(repo, ".git/HEAD"), "utf8").trim() : tipOf(repo, branch);
};

/** Append keys to a repository's config without one Git process per key. */
export const addConfig = (repo: string, values: Record<string, string>): void => {
  appendFileSync(join(repo, ".git/config"), Object.entries(values).map(([key, value]) => {
    const [section, name] = key.split(".") as [string, string];
    return `[${section}]\n\t${name} = ${JSON.stringify(value)}\n`;
  }).join(""));
};

/** A fresh worktree with an unborn main and an independent runtime root. */
export const makeGitRepo = (name = "myserver"): LocalProduct =>
  prepare(makeTempDirectory("coord-product-"), (workspace) => {
    const productRoot = join(workspace.workspaceRoot, name);
    mkdirSync(productRoot);
    git(productRoot, "init", "-q", "--initial-branch=main");
    const runtime = makeTempDirectory("coord-runtime-");
    return {
      workspaceRoot: workspace.workspaceRoot, productRoot, coordRoot: runtime.workspaceRoot,
      cleanup: () => {
        try { workspace.cleanup(); } finally { runtime.cleanup(); }
      }
    };
  });

/** A committed main without a remote. Keep the non-Node Go project as the default. */
export const makeLocalProduct = (kind: ProductKind = "go", name = "myserver"): LocalProduct =>
  prepare(makeGitRepo(name), (fixture) => {
    const { productRoot } = fixture;
    addConfig(productRoot, { "user.name": "Fixture", "user.email": "fixture@example.com" });
    if (kind === "go") {
      writeFileSync(join(productRoot, "go.mod"), `module example.com/${name}\n\ngo 1.24\n`);
      mkdirSync(join(productRoot, "cmd"), { recursive: true });
      writeFileSync(join(productRoot, "cmd", "main.go"), "package main\n\nfunc main() {}\n");
    } else {
      writeFileSync(join(productRoot, "README.md"), `# ${name}\n`);
    }
    git(productRoot, "add", "-A");
    git(productRoot, "commit", "-qm", "initial");
    return fixture;
  });

/** What `git remote add origin` writes. */
const addOrigin = (repo: string, url: string): void =>
  addConfig(repo, { 'remote "origin".url': url, 'remote "origin".fetch': "+refs/heads/*:refs/remotes/origin/*" });

/** Remember the shared tip for local cloning. The default URL is private and never contacted. */
export const seedTrackingRef = (fixture: LocalProduct, origin = join(fixture.workspaceRoot, "unused.git")): LocalProduct =>
  prepare(fixture, (local) => {
    addOrigin(local.productRoot, origin);
    mkdirSync(join(local.productRoot, ".git/refs/remotes/origin"), { recursive: true });
    copyFileSync(join(local.productRoot, ".git/refs/heads/main"), join(local.productRoot, ".git/refs/remotes/origin/main"));
    return local;
  });

/** A reachable bare origin for real pushes, fetches and independent clones. */
export const makeProduct = (kind: ProductKind = "go", name = "myserver"): ProductFixture =>
  prepare(makeLocalProduct(kind, name), (fixture) => {
    const originPath = join(fixture.workspaceRoot, `${name}-origin.git`);
    execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", originPath]);
    addOrigin(fixture.productRoot, originPath);
    git(fixture.productRoot, "push", "-q", "origin", "main");
    return { ...fixture, originPath };
  });

/** A declaration file for `--declare`, so tests never depend on a real toolchain. */
export const writeDeclaration = (dir: string, value: unknown, name = "declare"): string => {
  const path = join(dir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
};

export const passingVerify = {
  precommit: [{ name: "ok", argv: ["true"] }],
  prepush: [{ name: "ok", argv: ["true"] }]
};

export const failingPrecommit = {
  precommit: [{ name: "must-fail", argv: ["false"] }],
  prepush: [] as Array<{ name: string; argv: string[] }>
};

export const declaredChecks = [{ name: "test", argv: ["true"] }];

export const silence = (): { log: (message: string) => void; lines: string[] } => {
  const lines: string[] = [];
  return { log: (message) => lines.push(message), lines };
};
