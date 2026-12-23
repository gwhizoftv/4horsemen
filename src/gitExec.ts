import { spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { hermeticGitEnv } from "./mirror.js";

export type GitResult = { exitCode: number; stdout: string; stderr: string };

/** Follow directory symlinks; do not confuse a bad cwd with a missing Git binary. */
const workingDirectoryProblem = (cwd: string): string | null => {
  try {
    if (!statSync(cwd).isDirectory()) return "working directory is not a directory";
    accessSync(cwd, constants.X_OK);
    return null;
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return "working directory does not exist";
    if (code === "ENOTDIR") return "working directory is not a directory";
    if (code === "EACCES" || code === "EPERM") return `working directory is inaccessible: ${message}`;
    return `cannot inspect working directory: ${message}`;
  }
};

/**
 * Synchronous git for the installer. `coord install` is an operator-driven,
 * one-shot command with a strictly ordered set of effects; the run loop's async
 * runner exists to interleave agents, which is not what this needs.
 *
 * The environment is scrubbed exactly as the mirror and run loop scrub theirs.
 * An inherited `GIT_DIR`, `GIT_WORK_TREE`, or `GIT_CONFIG_*` would redirect
 * worktree detection, remote discovery, and local-config writes away from the
 * explicit paths the installer was given, which is how containment checks come
 * to pass while the wrong repository gets wired.
 */
export const git = (cwd: string, ...args: readonly string[]): GitResult => runGit(cwd, args);

const runGit = (cwd: string, args: readonly string[], maxBuffer?: number): GitResult => {
  const context = `Cannot run git ${args.join(" ")} in ${cwd}`;
  const problem = workingDirectoryProblem(cwd);
  if (problem !== null) throw new Error(`${context}: ${problem}`);
  const result = spawnSync("git", args, {
    cwd, encoding: "utf8", env: hermeticGitEnv(), ...(maxBuffer === undefined ? {} : { maxBuffer })
  });
  if (result.error !== undefined) {
    // Best-effort recheck: cwd may have disappeared after preflight. Never retry
    // in another directory. Keep OS detail secondary to the path/PATH diagnosis.
    const reason = workingDirectoryProblem(cwd) ??
      ((result.error as NodeJS.ErrnoException).code === "ENOENT" ? "could not find or launch git; check PATH" : null);
    throw new Error(`${context}: ${reason === null ? "" : `${reason}; detail: `}${result.error.message}`);
  }
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? ""
  };
};

export const gitOrThrow = (cwd: string, ...args: readonly string[]): string => {
  const result = git(cwd, ...args);
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout.trim();
};

/**
 * Read one key from a clone's LOCAL config. `--local` is deliberate throughout
 * the installer for the same reason the hooks use it: a machine-wide setting
 * must never be able to supply an agent identity or an install root.
 */
export const localConfigGet = (clone: string, key: string): string | null => {
  const result = git(clone, "config", "--local", "--get", key);
  if (result.exitCode !== 0) return null;
  const value = result.stdout.trim();
  return value === "" ? null : value;
};

export const localConfigSet = (clone: string, key: string, value: string): void => {
  gitOrThrow(clone, "config", "--local", key, value);
};

export const localConfigUnset = (clone: string, key: string): void => {
  const result = git(clone, "config", "--local", "--unset-all", key);
  // Exit code 5 is "key did not exist", which is the state we are asking for.
  if (result.exitCode !== 0 && result.exitCode !== 5) {
    throw new Error(`git config --unset ${key} failed in ${clone}: ${result.stderr.trim()}`);
  }
};

export const isGitWorktree = (path: string): boolean =>
  git(path, "rev-parse", "--is-inside-work-tree").stdout.trim() === "true";

export const worktreeRoot = (path: string): string | null => {
  const result = git(path, "rev-parse", "--show-toplevel");
  return result.exitCode === 0 ? result.stdout.trim() : null;
};

export const gitDir = (clone: string): string => gitOrThrow(clone, "rev-parse", "--absolute-git-dir");

export const hasUncommittedChanges = (clone: string): boolean =>
  git(clone, "status", "--porcelain").stdout.trim() !== "";

/** Full path listings of a large product exceed Node's 1 MiB default. */
const INVENTORY_MAX_BYTES = 64 * 1024 * 1024;

const inventory = (repo: string, args: readonly string[]): GitResult & { paths: string[] } => {
  const result = runGit(repo, args, INVENTORY_MAX_BYTES);
  if (result.exitCode === 0 && result.stdout !== "" && !result.stdout.endsWith("\0")) {
    throw new Error(`git ${args.join(" ")} returned an incomplete listing in ${repo}.`);
  }
  return { ...result, paths: result.stdout.split("\0").slice(0, -1) };
};

/** `for-each-ref` stays silent for a missing ref but warns about a broken one. */
const isUnborn = (repo: string): boolean => {
  const branch = git(repo, "symbolic-ref", "--quiet", "HEAD");
  if (branch.exitCode !== 0) return false;
  const ref = git(repo, "for-each-ref", "--format=%(refname)", branch.stdout.trim());
  return ref.exitCode === 0 && ref.stdout.trim() === "" && ref.stderr.trim() === "";
};

/**
 * Tracked paths, in their tracked spelling, that equal or sit beneath any of
 * `targets` (repository-relative). Both the index and HEAD count, and case is
 * folded everywhere: on macOS an alias names the same file. A directory that is
 * not itself a repository root tracks nothing; its parent is never consulted.
 * Any unreadable inventory throws, so a failure cannot pass for "untracked".
 */
export const trackedPaths = (repo: string, targets: readonly string[]): string[] => {
  try {
    lstatSync(join(repo, ".git"));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
  const root = worktreeRoot(repo);
  if (root === null || realpathSync(root) !== realpathSync(repo)) {
    throw new Error(`Cannot read tracked files in ${repo}: its .git entry does not resolve to this worktree.`);
  }
  const index = inventory(repo, ["ls-files", "-z"]);
  if (index.exitCode !== 0) throw new Error(`Cannot list the Git index in ${repo}: ${index.stderr.trim()}`);
  const head = inventory(repo, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]);
  if (head.exitCode !== 0 && !isUnborn(repo)) throw new Error(`Cannot list HEAD in ${repo}: ${head.stderr.trim()}`);
  const wanted = targets.map((target) => target.toLowerCase());
  return [...new Set([...index.paths, ...(head.exitCode === 0 ? head.paths : [])])].filter((path) => {
    const folded = path.toLowerCase();
    return wanted.some((target) => folded === target || folded.startsWith(`${target}/`));
  });
};
