import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/** Anything a suite registers for teardown. */
export type TempFixture = { workspaceRoot: string; cleanup: () => void };

/** A worktree and separate runtime root. Nothing here promises a reachable origin. */
export type LocalProduct = TempFixture & { productRoot: string; coordRoot: string };

/** Only a full product promises a real bare repository at `originPath`. */
export type ProductFixture = LocalProduct & { originPath: string };

export type ProductKind = "go" | "plain";

const buildOrCleanup = <T extends TempFixture>(fixture: T, build: () => void): T => {
  try {
    build();
    return fixture;
  } catch (error) {
    fixture.cleanup();
    throw error;
  }
};

/**
 * The fixtures below are ordered by cost. Use the first one that exercises the
 * behavior under test.
 *
 * A bare directory, for tests that never run Git in it. The path is canonical
 * because macOS aliases /var to /private/var and the code under test resolves it.
 */
export const makeTempDirectory = (): TempFixture => {
  const created = mkdtempSync(join(tmpdir(), "coord-temp-"));
  const fixture = { workspaceRoot: created, cleanup: () => rmSync(created, { recursive: true, force: true }) };
  return buildOrCleanup(fixture, () => { fixture.workspaceRoot = realpathSync(created); });
};

/** An initialized worktree on `main` with no commit and no origin. */
export const makeGitRepo = (name = "myserver"): LocalProduct => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "coord-product-"));
  const productRoot = join(workspaceRoot, name);
  const fixture = {
    workspaceRoot,
    productRoot,
    coordRoot: "",
    cleanup: () => {
      rmSync(workspaceRoot, { recursive: true, force: true });
      if (fixture.coordRoot !== "") rmSync(fixture.coordRoot, { recursive: true, force: true });
    }
  };
  return buildOrCleanup(fixture, () => {
    fixture.coordRoot = mkdtempSync(join(tmpdir(), "coord-runtime-"));
    mkdirSync(productRoot, { recursive: true });
    git(productRoot, "init", "-q", "--initial-branch=main");
    git(productRoot, "config", "user.name", "Fixture");
    git(productRoot, "config", "user.email", "fixture@example.com");
  });
};

/**
 * A committed product in a language coordination has no opinion about, with no
 * origin. The Go variant exists to keep the non-Node path exercised: it is the
 * case where the old lockfile-sniffing hooks ran nothing at all and reported
 * success.
 */
export const makeLocalProduct = (kind: ProductKind = "go", name = "myserver"): LocalProduct => {
  const fixture = makeGitRepo(name);
  const { productRoot } = fixture;
  return buildOrCleanup(fixture, () => {
    if (kind === "go") {
      writeFileSync(join(productRoot, "go.mod"), `module example.com/${name}\n\ngo 1.24\n`);
      mkdirSync(join(productRoot, "cmd"), { recursive: true });
      writeFileSync(join(productRoot, "cmd", "main.go"), "package main\n\nfunc main() {}\n");
    } else {
      writeFileSync(join(productRoot, "README.md"), `# ${name}\n`);
    }
    git(productRoot, "add", "-A");
    git(productRoot, "commit", "-qm", "initial");
  });
};

/** Configure an origin URL without creating a repository there; a fetch from the default fails. */
export const setOriginUrl = (fixture: LocalProduct, url = `${fixture.productRoot}-origin.git`): void => {
  git(fixture.productRoot, "remote", "add", "origin", url);
};

/**
 * Leave a local product as a push to `origin/main` would, without the remote.
 * Agent clones are made from the product itself, so this covers a first install.
 * Reinstalling on a clean shared branch fetches, which needs `makeProduct`.
 */
export const seedTrackingRef = (fixture: LocalProduct, url?: string): void => {
  setOriginUrl(fixture, url);
  git(fixture.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
};

/** A committed product pushed to a real bare origin, for tests that fetch, push or clone it. */
export const makeProduct = (kind: ProductKind = "go", name = "myserver"): ProductFixture => {
  const local = makeLocalProduct(kind, name);
  const originPath = join(local.workspaceRoot, `${name}-origin.git`);
  return buildOrCleanup({ ...local, originPath }, () => {
    execFileSync("git", ["init", "-q", "--bare", originPath]);
    setOriginUrl(local, originPath);
    git(local.productRoot, "push", "-q", "origin", "main");
  });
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
