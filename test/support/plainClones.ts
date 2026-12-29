import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type * as GitExec from "../../src/gitExec.js";

/** What `git config --local` would answer in a declared folder. A key may hold several values, in file order. */
export type PlainConfig = Record<string, string | readonly string[]>;

type Head = {
  /** The branch checked out; without one, HEAD is detached. */
  branch?: string;
  commit?: string;
};
type Declared = Head & { root: string; config: PlainConfig };

const declared = new Map<string, Declared>();

/**
 * Give an ordinary folder the local config of an agent clone or product, for a
 * case about what coord does with those settings rather than with a repository.
 * Declare it again to change its config.
 */
export const plainClone = (path: string, config: PlainConfig = {}, head: Head = {}): string => {
  const root = realpathSync(path);
  declared.set(root, { root, config, ...head });
  return path;
};

/** Change part of a declaration, as `git config` or a checkout would. An undefined value unsets its key. */
export const changePlainClone = (path: string, config: Record<string, string | undefined>, head: Head = {}): void => {
  const before = declared.get(realpathSync(path));
  if (before === undefined) throw new Error(`${path} is not a declared plain clone`);
  const merged = Object.entries({ ...before.config, ...config });
  declared.set(before.root, { ...before, ...head, config: Object.fromEntries(merged.flatMap(([key, value]) =>
    value === undefined ? [] : [[key, value]])) });
};

/** Forget a declaration, as if the folder's `.git` had been removed. */
export const forgetPlainClone = (path: string): void => { declared.delete(realpathSync(path)); };

/** Stands in for a declared folder's `.git`, whose presence would make it a repository. */
export const plainGitDir = (path: string): string => join(realpathSync(path), "plain-git-dir");

const upwards = <T>(path: string, find: (folder: string) => T | undefined): T | undefined => {
  for (let folder = resolve(path); ; folder = dirname(folder)) {
    const found = find(folder);
    if (found !== undefined || dirname(folder) === folder) return found;
  }
};

/**
 * `src/gitExec.ts` with the questions Git need not be started for: anything
 * asked about a folder that is in no repository. A declared folder answers from
 * its config, and every other gets the answer Git gives outside a repository.
 * A folder inside a real repository always reaches Git, as does any question
 * not listed here.
 *
 *   vi.mock("../src/gitExec.js", async (importOriginal) =>
 *     (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));
 */
export const withPlainClones = (actual: typeof GitExec): typeof GitExec => {
  /** Null sends the question to Git: a real repository, or a folder Git cannot enter. */
  const plain = (path: string): Declared | "outside" | null => {
    if (!existsSync(path)) return null;
    const found = upwards(realpathSync(path), (folder) => {
      return existsSync(join(folder, ".git")) ? null : declared.get(folder);
    });
    return found === undefined ? "outside" : found;
  };
  const values = (config: PlainConfig, key: string): readonly string[] => {
    const value = config[key];
    return value === undefined ? [] : typeof value === "string" ? [value] : value;
  };
  const last = (config: PlainConfig, key: string): string | null => values(config, key).at(-1)?.trim() || null;
  const ok = (stdout: string) => ({ exitCode: 0, stdout: `${stdout}\n`, stderr: "" });
  return {
    ...actual,
    git: (path, ...args) => {
      const folder = plain(path);
      if (folder === null) return actual.git(path, ...args);
      const question = args.join(" ");
      const asked = question === "symbolic-ref --quiet --short HEAD" ? "branch"
        : question === "rev-parse --verify HEAD^{commit}" ? "commit" : null;
      if (folder === "outside") {
        return asked === null ? actual.git(path, ...args) : { exitCode: 128, stdout: "", stderr: "fatal: not a git repository\n" };
      }
      // Loudly, so that no case comes to rely on an answer only Git can give.
      if (asked === null) throw new Error(`A plain clone cannot answer git ${question} in ${path}`);
      const answer = folder[asked];
      return answer === undefined ? { exitCode: asked === "branch" ? 1 : 128, stdout: "", stderr: "" } : ok(answer);
    },
    gitDir: (path) => {
      const folder = plain(path);
      return folder === null || folder === "outside" ? actual.gitDir(path) : plainGitDir(folder.root);
    },
    worktreeRoot: (path) => {
      const folder = plain(path);
      return folder === null ? actual.worktreeRoot(path) : folder === "outside" ? null : folder.root;
    },
    // Even for a declared folder: it has no branch to check out, so branch
    // preparation passes over it as it does any folder that is not a clone.
    isGitWorktree: (path) => plain(path) === null && actual.isGitWorktree(path),
    localConfigGet: (path, key) => {
      const folder = plain(path);
      return folder === null ? actual.localConfigGet(path, key) : folder === "outside" ? null : last(folder.config, key);
    },
    readLocalConfig: (path, scope) => {
      const folder = plain(path);
      if (folder === null || folder === "outside") return actual.readLocalConfig(path, scope);
      return { error: null, values: (key) => values(folder.config, key), get: (key) => last(folder.config, key) };
    }
  };
};
