import { cpSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { isCoordinationEvidencePath } from "../../src/changeClassification.js";
import { sha256 } from "../../src/hash.js";
import { BareMirror } from "../../src/mirror.js";
import type { CommitRangeInspection } from "../../src/pinValidation.js";
import type { RunLoopDependencies } from "../../src/runLoop.js";

/** Every file and link under a folder, with what Git would compare about it. */
const tracked = (root: string): Map<string, string> => new Map(readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => !entry.isDirectory()).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    return [relative(root, path), entry.isSymbolicLink() ? `link ${readlinkSync(path)}`
      : `${(lstatSync(path).mode & 0o111) !== 0 ? "executable" : "file"} ${readFileSync(path, "utf8")}`] as const;
  }).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * A linear history of a folder, kept as copies of it, for tests of what the
 * coordinator does with pins rather than of how Git stores them. `dependencies`
 * gives a run loop the same answers Git would; any other Git call fails.
 */
export const plainHistory = (mirrorPath: string, seed: string) => {
  const pins: string[] = [];
  const copyOf = (pin: string): string => join(`${seed}-commits`, pin);
  const worktrees = new Map<string, string>();
  const commit = (): string => {
    const pin = sha256(`${seed} ${pins.length}`).slice(0, 40);
    cpSync(seed, copyOf(pin), { recursive: true, verbatimSymlinks: true });
    pins.push(pin);
    return pin;
  };
  const mirror = new BareMirror(mirrorPath, seed, async (args) => { throw new Error(`A plain history cannot run git ${args.join(" ")}`); });
  Object.assign(mirror, {
    commitExists: async (pin: string) => pins.includes(pin),
    isAncestor: async (base: string, tip: string) => pins.includes(base) && pins.indexOf(base) <= pins.indexOf(tip),
    materializeWorktree: async (target: string, pin: string) => {
      cpSync(copyOf(pin), target, { recursive: true, verbatimSymlinks: true });
      worktrees.set(target, pin);
    },
    removeWorktree: async (target: string) => { rmSync(target, { recursive: true, force: true }); }
  } satisfies Partial<BareMirror>);
  const inspectRange = (_root: string, base: string, tip: string): CommitRangeInspection => {
    if (!pins.includes(base)) return { ok: false, reason: "missing-base", details: "" };
    if (!pins.includes(tip)) return { ok: false, reason: "missing-tip", details: "" };
    if (pins.indexOf(base) > pins.indexOf(tip)) return { ok: false, reason: "not-ancestor", details: "" };
    const before = tracked(copyOf(base)), after = tracked(copyOf(tip));
    return { ok: true, changes: [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path))
      .map((path) => ({ status: !before.has(path) ? "A" : !after.has(path) ? "D" : "M", paths: [Buffer.from(path)] })) };
  };
  const verification = {
    inputIdentity: (_mirror: string, pin: string, mode: "tree" | "tree-excluding-evidence") => `${mode}:${sha256(JSON.stringify(
      [...tracked(copyOf(pin))].filter(([path]) => mode === "tree" || !isCoordinationEvidencePath(path))))}`,
    isClean: (worktree: string) => {
      const now = tracked(worktree);
      return [...tracked(copyOf(worktrees.get(worktree)!))].every(([path, content]) => now.get(path) === content);
    }
  };
  return { commit, mirror, verification, dependencies: { mirror, inspectRange, verification } satisfies RunLoopDependencies };
};

/** The answer for commits a test only names. */
export const unknownRange = (): CommitRangeInspection => ({ ok: false, reason: "missing-base", details: "" });
