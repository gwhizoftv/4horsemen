import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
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
export const git = (cwd: string, ...args: readonly string[]): GitResult => {
  const context = `Cannot run git ${args.join(" ")} in ${cwd}`;
  const problem = workingDirectoryProblem(cwd);
  if (problem !== null) throw new Error(`${context}: ${problem}`);
  const inventory = ["ls-files", "ls-tree", "status", "config"].includes(args[0] ?? "") && args.includes("-z");
  const result = spawnSync("git", args, {
    cwd, encoding: "utf8", env: hermeticGitEnv(), ...(inventory ? { maxBuffer: 64 * 1024 * 1024 } : {})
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

/** One reading of a repository's config file, for callers that need several keys. */
export type LocalConfig = {
  /** Why Git could not read the file. A missing file is not an error: it is readable and empty, as it is for `--get`. */
  error: string | null;
  /** Every value of a key in file order, exactly as stored. */
  values: (key: string) => readonly string[];
  /** The same answer `localConfigGet` gives. */
  get: (key: string) => string | null;
};

/** Git lists section and variable names in lowercase; a subsection keeps its case. */
const listedKey = (key: string): string => {
  const first = key.indexOf("."), last = key.lastIndexOf(".");
  return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
};

/** Read the whole file with one process, where `localConfigGet` needs one per key. */
export const readLocalConfig = (repo: string, scope: "--local" | "--worktree" = "--local"): LocalConfig => {
  const listing = git(repo, "config", scope, "--list", "-z");
  // `--list` also fails on a file that does not exist yet, where `--get` only
  // reports the key as unset (exit 1). Ask that way before calling it an error.
  const probe = listing.exitCode === 0 ? null : git(repo, "config", scope, "--get", "coord.unset");
  const error = probe === null || probe.exitCode === 1 ? null : probe.stderr.trim();
  const found = new Map<string, string[]>();
  for (const entry of listing.exitCode === 0 ? listing.stdout.split("\0") : []) {
    if (entry === "") continue;
    const end = entry.indexOf("\n");
    const key = end === -1 ? entry : entry.slice(0, end);
    found.set(key, [...(found.get(key) ?? []), end === -1 ? "" : entry.slice(end + 1)]);
  }
  const values = (key: string): readonly string[] => found.get(listedKey(key)) ?? [];
  return { error, values, get: (key) => values(key).at(-1)?.trim() || null };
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

export const isGitWorktree = (path: string): boolean => {
  const dotGit = lstatSync(join(path, ".git"), { throwIfNoEntry: false });
  if (!dotGit || dotGit.isSymbolicLink() || (!dotGit.isDirectory() && !dotGit.isFile())) return false;
  const root = worktreeRoot(path);
  if (root === null) return false;
  try {
    if (realpathSync(root) !== realpathSync(path)) return false;
  } catch {
    return false;
  }
  return git(path, "rev-parse", "--is-inside-work-tree").stdout.trim() === "true";
};

export const worktreeRoot = (path: string): string | null => {
  const result = git(path, "rev-parse", "--show-toplevel");
  return result.exitCode === 0 ? result.stdout.trim() : null;
};

export const gitDir = (clone: string): string => gitOrThrow(clone, "rev-parse", "--absolute-git-dir");

export const hasUncommittedChanges = (clone: string): boolean =>
  git(clone, "status", "--porcelain").stdout.trim() !== "";

/** Return the spelling Git knows, even on a case-sensitive machine. Include
 * descendants because a managed status-line lock can be a whole directory. */
export const trackedPath = (repo: string, ...paths: string[]): string | null => trackedLookup(repo)(...paths);

export type TrackedLookup = (...paths: string[]) => string | null;

/** `trackedPath` for several questions about one unchanged index: Git is read
 * at the first question only. Make a new lookup after anything stages or commits. */
export const trackedLookup = (repo: string): TrackedLookup => {
  let inventory: ReturnType<typeof readTracked> | undefined;
  return (...paths) => {
    inventory ??= readTracked(repo);
    if (inventory === null) return null;
    const targets = paths.map(path => relative(repo, path).toLowerCase());
    if (targets.length === 0) return null; // Uninstall preflight only needs to verify both listings.
    const match = (names: readonly string[]) => names.find(name => {
      const folded = name.toLowerCase();
      return targets.some(target => folded === target || folded.startsWith(target + "/"));
    });
    return match(inventory.index) ?? match(inventory.committed) ?? null;
  };
};

const readTracked = (repo: string): { index: string[]; committed: string[] } | null => {
  // No discovery in an enclosing repository. Linked worktrees have a gitfile.
  if (!lstatSync(join(repo, ".git"), { throwIfNoEntry: false })) return null;
  const root = worktreeRoot(repo);
  if (!root) throw new Error(`Cannot determine Git worktree root in ${repo}`);
  if (realpathSync(root) !== realpathSync(repo)) return null;
  const names = (listing: GitResult): string[] => {
    if (listing.exitCode !== 0 || (listing.stdout !== "" && !listing.stdout.endsWith("\0"))) {
      throw new Error(`Cannot read tracked paths in ${repo}: ${listing.stderr.trim() || "incomplete Git output"}`);
    }
    return listing.stdout.split("\0");
  };
  const index = names(git(repo, "ls-files", "-z"));
  const tree = git(repo, "ls-tree", "-r", "-z", "--name-only", "HEAD");
  if (tree.exitCode !== 0) {
    // Only an unborn branch can safely omit the committed inventory.
    const head = git(repo, "symbolic-ref", "-q", "HEAD");
    if (head.exitCode === 0 && head.stdout.startsWith("refs/heads/")) {
      const ref = git(repo, "show-ref", "--verify", "--quiet", head.stdout.trim());
      if (ref.exitCode === 1 && !ref.stderr) return { index, committed: [] };
    }
  }
  return { index, committed: names(tree) };
};
