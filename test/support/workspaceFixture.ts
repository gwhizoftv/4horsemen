import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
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

export type TempDirectoryFixture = {
  root: string;
  cleanup: () => void;
};

/**
 * Empty temporary directory with no Git initialization, build, or install.
 * Canonicalized so macOS `/var` -> `/private/var` aliases match `realpathSync`
 * even for child paths that do not exist on disk yet.
 */
export const makeTempDirectory = (prefix = "coord-temp-"): TempDirectoryFixture => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  return {
    root,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    }
  };
};

export type GitRepoFixture = {
  workspaceRoot: string;
  productRoot: string;
  coordRoot: string;
  cleanup: () => void;
};

export type ProductFixture = GitRepoFixture & {
  originPath: string;
};

export type ProductKind = "go" | "plain";

/**
 * Initialized local Git worktree on `main` with Fixture identity, separate
 * runtime directory, no commits, and no `origin` remote.
 */
export const makeGitRepo = (name = "myserver"): GitRepoFixture => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "coord-product-"));
  const coordRoot = mkdtempSync(join(tmpdir(), "coord-runtime-"));
  const cleanup = () => {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(coordRoot, { recursive: true, force: true });
  };
  try {
    const productRoot = join(workspaceRoot, name);
    mkdirSync(productRoot, { recursive: true });
    git(productRoot, "init", "-q", "--initial-branch=main");
    git(productRoot, "config", "user.name", "Fixture");
    git(productRoot, "config", "user.email", "fixture@example.com");
    return { workspaceRoot, productRoot, coordRoot, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
};

/**
 * Committed local product repository without a bare remote or `origin` config.
 */
export const makeLocalProduct = (kind: ProductKind = "go", name = "myserver"): GitRepoFixture => {
  const repo = makeGitRepo(name);
  try {
    if (kind === "go") {
      writeFileSync(join(repo.productRoot, "go.mod"), `module example.com/${name}\n\ngo 1.24\n`);
      mkdirSync(join(repo.productRoot, "cmd"), { recursive: true });
      writeFileSync(join(repo.productRoot, "cmd", "main.go"), "package main\n\nfunc main() {}\n");
    } else {
      writeFileSync(join(repo.productRoot, "README.md"), `# ${name}\n`);
    }
    git(repo.productRoot, "add", "-A");
    git(repo.productRoot, "commit", "-qm", "initial");
    return repo;
  } catch (error) {
    repo.cleanup();
    throw error;
  }
};

/**
 * Configure a local `origin` URL (defaulting to a private unused path beside
 * the product worktree) without creating a bare repository.
 */
export const configureLocalOrigin = (productRoot: string, originUrl?: string): string => {
  const url = originUrl ?? join(dirname(productRoot), `${basename(productRoot)}-origin.git`);
  if (tryGit(productRoot, "remote", "get-url", "origin").exitCode === 0) {
    git(productRoot, "remote", "set-url", "origin", url);
  } else {
    git(productRoot, "remote", "add", "origin", url);
  }
  return url;
};

/**
 * Seed `refs/remotes/origin/<branch>` from a local commit and ensure `origin`
 * has a URL (preserving an existing explicit override unless `originUrl` is
 * supplied) so single-install tests exercise local cloning without a bare repo.
 */
export const seedTrackingRef = (
  productRoot: string,
  options: { originUrl?: string; branch?: string; target?: string } = {}
): string => {
  const existing = tryGit(productRoot, "remote", "get-url", "origin");
  const url =
    options.originUrl !== undefined
      ? configureLocalOrigin(productRoot, options.originUrl)
      : existing.exitCode === 0 && existing.stdout.trim() !== ""
        ? existing.stdout.trim()
        : configureLocalOrigin(productRoot);
  const branch = options.branch ?? "main";
  const target = options.target ?? "HEAD";
  git(productRoot, "update-ref", `refs/remotes/origin/${branch}`, target);
  return url;
};

/**
 * A product repository in a language coordination has no opinion about, with a
 * bare origin beside it. The Go variant exists to keep the non-Node path
 * exercised: it is the case where the old lockfile-sniffing hooks ran nothing
 * at all and reported success.
 */
export const makeProduct = (kind: ProductKind = "go", name = "myserver"): ProductFixture => {
  const local = makeLocalProduct(kind, name);
  const originPath = join(local.workspaceRoot, `${name}-origin.git`);
  try {
    execFileSync("git", ["init", "-q", "--bare", originPath]);
    git(local.productRoot, "remote", "add", "origin", originPath);
    git(local.productRoot, "push", "-q", "origin", "main");
    return { ...local, originPath };
  } catch (error) {
    local.cleanup();
    throw error;
  }
};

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
