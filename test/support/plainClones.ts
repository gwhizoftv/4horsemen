import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type * as GitExec from "../../src/gitExec.js";

/** What `git config --local` would answer in a declared folder. A key may hold several values, in file order. */
export type PlainConfig = Record<string, string | readonly string[]>;

const declared = new Map<string, PlainConfig>();

/**
 * Give an ordinary folder the local config of an agent clone or product, for a
 * case about what coord does with those settings rather than with a repository.
 * Declare it again to change its config.
 */
export const plainClone = (path: string, config: PlainConfig = {}): string => {
  declared.set(realpathSync(path), config);
  return path;
};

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
  const plain = (path: string): { root: string; config: PlainConfig } | "outside" | null => {
    if (!existsSync(path)) return null;
    const found = upwards(realpathSync(path), (folder) => {
      if (existsSync(join(folder, ".git"))) return null;
      const config = declared.get(folder);
      return config === undefined ? undefined : { root: folder, config };
    });
    return found === undefined ? "outside" : found;
  };
  const values = (config: PlainConfig, key: string): readonly string[] => {
    const value = config[key];
    return value === undefined ? [] : typeof value === "string" ? [value] : value;
  };
  const last = (config: PlainConfig, key: string): string | null => values(config, key).at(-1)?.trim() || null;
  return {
    ...actual,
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
