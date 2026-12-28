import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { git, gitDir, gitOrThrow, worktreeRoot } from "./gitExec.js";
import { sha256 } from "./hash.js";
import { hermeticGitEnv } from "./mirror.js";
import { assertNoSymlink, containedPath } from "./paths.js";
import {
  confinedInstallDirSchema,
  confinedOutputPathSchema,
  digestSchema,
  type DependencyInstall,
  type DependencyInstallCommand
} from "./protocol.js";
import { atomicWriteJson } from "./state.js";
import { NodePinError, verificationEnvironment } from "./verificationEnvironment.js";

export const CLONE_DEPENDENCY_RECEIPT_FILE = "coord-dependency-install.json";

const RECEIPT_OWNER = "coord-dependency-install";
const MAX_TAIL_LINES = 30;
const MAX_TAIL_CHARS = 4096;

/** Manifests and lockfiles hashed in the selected project folder (presence and absence both matter). */
export const DEPENDENCY_INPUT_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  ".yarnrc.yml",
  "pyproject.toml",
  "uv.lock",
  "pubspec.yaml",
  "pubspec.lock"
] as const;

/** Ecosystem outputs observed after a clean install to detect missing dependencies on later runs. */
export const STANDARD_OUTPUT_PATHS = [
  "node_modules",
  ".pnp.cjs",
  ".pnp.mjs",
  ".yarn/install-state.gz",
  ".venv",
  ".dart_tool/package_config.json"
] as const;

export const observedOutputSchema = z
  .object({
    path: confinedOutputPathSchema,
    kind: z.enum(["file", "directory"]),
    nonEmpty: z.boolean().optional()
  })
  .strict();

export type ObservedOutput = z.infer<typeof observedOutputSchema>;

export const cloneDependencyReceiptSchema = z
  .object({
    version: z.literal(1),
    owner: z.literal(RECEIPT_OWNER),
    fingerprint: digestSchema,
    argv: z.array(z.string()).min(1),
    cwd: confinedInstallDirSchema,
    outputPath: confinedOutputPathSchema.optional(),
    presentPaths: z.array(observedOutputSchema),
    installedAt: z.string().datetime({ offset: true })
  })
  .strict();

export type CloneDependencyReceipt = z.infer<typeof cloneDependencyReceiptSchema>;

export type ResolvedProjectDirectory = {
  root: string;
  workDir: string;
  normalizedCwd: string;
};

export type ResolvedProjectEnvironment = ResolvedProjectDirectory & {
  env: NodeJS.ProcessEnv;
  node: string;
  pinLocation: string | null;
  pinContent: string | null;
};

export const normalizeInstallCwd = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "./") return ".";
  let normalized = trimmed;
  if (normalized.startsWith("./")) normalized = normalized.slice(2);
  if (normalized.endsWith("/") && normalized.length > 1) normalized = normalized.slice(0, -1);
  return confinedInstallDirSchema.parse(normalized);
};

export const normalizeOutputPath = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  let normalized = trimmed;
  if (normalized.startsWith("./")) normalized = normalized.slice(2);
  if (normalized.endsWith("/") && normalized.length > 1) normalized = normalized.slice(0, -1);
  return confinedOutputPathSchema.parse(normalized);
};

export const formatDependencyInstall = (install: Pick<DependencyInstallCommand, "argv" | "cwd" | "outputPath">): string => {
  const cwd = install.cwd ?? ".";
  const base = `${JSON.stringify(install.argv)} in ${cwd}`;
  return install.outputPath ? `${base} (output: ${install.outputPath})` : base;
};

/** Resolve and validate a confined directory inside a checkout without following symlinks. */
export const resolveProjectDirectory = (checkoutRoot: string, cwd: string | undefined): ResolvedProjectDirectory => {
  const normalizedCwd = confinedInstallDirSchema.parse(cwd ?? ".");
  const resolvedRoot = resolve(checkoutRoot);
  if (!existsSync(resolvedRoot)) throw new Error(`Checkout directory does not exist: ${resolvedRoot}`);
  if (!statSync(resolvedRoot).isDirectory()) throw new Error(`Checkout root is not a directory: ${resolvedRoot}`);
  const root = realpathSync(resolvedRoot);
  const workDir = normalizedCwd === "." ? root : containedPath(root, normalizedCwd);
  assertNoSymlink(root, workDir);
  let stat;
  try {
    stat = lstatSync(workDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Install directory '${normalizedCwd}' does not exist in ${root}.`);
    }
    throw error;
  }
  if (!stat.isDirectory()) {
    throw new Error(`Install directory '${normalizedCwd}' in ${root} is not a directory.`);
  }
  return { root, workDir, normalizedCwd };
};

/**
 * Resolve the project's Node environment for a selected install directory.
 * Prefers `<workDir>/.nvmrc`, falls back to `<checkoutRoot>/.nvmrc`, and
 * never silently falls through on an unreadable, symlinked, or missing pin.
 */
export const resolveProjectEnvironment = (
  checkoutRoot: string,
  cwd: string | undefined,
  inherited: NodeJS.ProcessEnv = process.env
): ResolvedProjectEnvironment => {
  const directory = resolveProjectDirectory(checkoutRoot, cwd);
  const subPin = join(directory.workDir, ".nvmrc");
  const rootPin = join(directory.root, ".nvmrc");

  if (lstatSync(subPin, { throwIfNoEntry: false }) !== undefined) {
    const resolved = verificationEnvironment(directory.workDir, inherited);
    const pinContent = readFileSync(subPin, "utf8");
    const pinLocation = directory.normalizedCwd === "." ? ".nvmrc" : `${directory.normalizedCwd}/.nvmrc`;
    return { ...directory, ...resolved, pinLocation, pinContent };
  }

  if (directory.normalizedCwd !== "." && lstatSync(rootPin, { throwIfNoEntry: false }) !== undefined) {
    const resolved = verificationEnvironment(directory.root, inherited);
    const pinContent = readFileSync(rootPin, "utf8");
    return { ...directory, ...resolved, pinLocation: ".nvmrc", pinContent };
  }

  const resolved = verificationEnvironment(directory.workDir, inherited);
  return { ...directory, ...resolved, pinLocation: null, pinContent: null };
};

const escapeGitignorePath = (value: string): string =>
  value
    .split("/")
    .map((segment) => {
      const escaped = segment.replace(/[\\*?[\]]/g, "\\$&");
      return escaped.startsWith("#") || escaped.startsWith("!") ? `\\${escaped}` : escaped;
    })
    .join("/");

const isOrdinaryFile = (dir: string, name: string): boolean => {
  try {
    const target = containedPath(dir, name);
    assertNoSymlink(dir, target);
    return lstatSync(target).isFile();
  } catch {
    return false;
  }
};

/**
 * Narrowly anchored clone-local exclude patterns for known generated dependency
 * outputs in the approved install folder so untracked outputs do not block the
 * next issue checkout. Never excludes `.yarn/`, custom output paths, manifests,
 * or lockfiles.
 */
export const dependencyCloneExcludes = (
  install: DependencyInstall | null | undefined,
  cloneRoot?: string
): string[] => {
  if (install == null) return [];
  const cwd = install.cwd ?? ".";
  const prefix = cwd === "." ? "/" : `/${escapeGitignorePath(cwd)}/`;
  const bin = (install.argv[0] ?? "").toLowerCase();
  const baseBin = bin.includes("/") ? bin.slice(bin.lastIndexOf("/") + 1) : bin;

  let workDir: string | null = null;
  if (cloneRoot !== undefined) {
    try {
      workDir = resolveProjectDirectory(cloneRoot, cwd).workDir;
    } catch {
      workDir = null;
    }
  }
  const hasFile = (name: string): boolean => workDir !== null && isOrdinaryFile(workDir, name);

  const excludes = new Set<string>();
  const isYarn = baseBin === "yarn" || hasFile("yarn.lock") || hasFile(".yarnrc.yml");
  const isNode =
    baseBin === "pnpm" ||
    baseBin === "npm" ||
    isYarn ||
    hasFile("package.json") ||
    hasFile("pnpm-lock.yaml") ||
    hasFile("package-lock.json");
  const isUv = baseBin === "uv" || hasFile("uv.lock");
  const isFlutter = baseBin === "flutter" || hasFile("pubspec.yaml");

  if (isNode) excludes.add(`${prefix}node_modules/`);
  if (isYarn) {
    excludes.add(`${prefix}.pnp.cjs`);
    excludes.add(`${prefix}.pnp.mjs`);
    excludes.add(`${prefix}.yarn/install-state.gz`);
  }
  if (isUv) excludes.add(`${prefix}.venv/`);
  if (isFlutter) excludes.add(`${prefix}.dart_tool/`);

  return [...excludes];
};

const sha256OfRegularFile = (workDir: string, relativePath: string): string | null => {
  const target = containedPath(workDir, relativePath);
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  assertNoSymlink(workDir, target);
  if (!stat.isFile()) {
    throw new Error(`Expected regular file for dependency input '${relativePath}' in ${workDir}.`);
  }
  return sha256(readFileSync(target));
};

export const computeDependencyFingerprint = (
  install: DependencyInstallCommand,
  resolved: ResolvedProjectEnvironment
): string => {
  const inputs: Record<string, string | null> = {};
  for (const name of DEPENDENCY_INPUT_FILES) {
    inputs[name] = sha256OfRegularFile(resolved.workDir, name);
  }
  return sha256(
    JSON.stringify({
      argv: install.argv,
      cwd: resolved.normalizedCwd,
      outputPath: install.outputPath ?? null,
      pinLocation: resolved.pinLocation,
      pinContent: resolved.pinContent,
      node: resolved.node,
      inputs
    })
  );
};

const allowedOutputSet = (outputPath?: string): ReadonlySet<string> =>
  new Set<string>([...STANDARD_OUTPUT_PATHS, ...(outputPath ? [outputPath] : [])]);

/** Observe relevant dependency outputs currently present inside `workDir`. */
export const observeInstallOutputs = (workDir: string, outputPath?: string): ObservedOutput[] => {
  const observed: ObservedOutput[] = [];
  for (const candidate of allowedOutputSet(outputPath)) {
    const target = containedPath(workDir, candidate);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    assertNoSymlink(workDir, target);
    if (stat.isFile()) {
      observed.push({ path: candidate, kind: "file" });
    } else if (stat.isDirectory()) {
      observed.push({ path: candidate, kind: "directory", nonEmpty: readdirSync(target).length > 0 });
    } else {
      throw new Error(`Unexpected file type for dependency output '${candidate}' in ${workDir}.`);
    }
  }
  if (outputPath !== undefined && !observed.some((entry) => entry.path === outputPath)) {
    throw new Error(`Configured dependency output '${outputPath}' was not found in ${workDir} after install.`);
  }
  return observed;
};

/**
 * Verify that every output recorded in a receipt is permitted by the current
 * configuration and remains intact on disk (right type, non-symlink, and still
 * non-empty when recorded as populated).
 */
export const receiptOutputsIntact = (
  workDir: string,
  presentPaths: readonly ObservedOutput[],
  outputPath?: string
): { intact: true } | { intact: false; reason: string } => {
  const allowed = allowedOutputSet(outputPath);
  if (outputPath !== undefined && !presentPaths.some((entry) => entry.path === outputPath)) {
    return { intact: false, reason: `configured output '${outputPath}' missing from receipt` };
  }
  for (const entry of presentPaths) {
    if (!allowed.has(entry.path)) {
      return { intact: false, reason: `receipt output '${entry.path}' is outside the allowed set` };
    }
    let target: string;
    try {
      target = containedPath(workDir, entry.path);
      assertNoSymlink(workDir, target);
    } catch {
      return { intact: false, reason: `dependency output '${entry.path}' is unsafe or redirected` };
    }
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat === undefined) {
      return { intact: false, reason: `dependency output '${entry.path}' is missing` };
    }
    if (entry.kind === "file") {
      if (!stat.isFile()) return { intact: false, reason: `dependency output '${entry.path}' is no longer a file` };
    } else {
      if (!stat.isDirectory()) return { intact: false, reason: `dependency output '${entry.path}' is no longer a directory` };
      if (entry.nonEmpty === true && readdirSync(target).length === 0) {
        return { intact: false, reason: `dependency directory '${entry.path}' is now empty` };
      }
    }
  }
  return { intact: true };
};

export const cloneDependencyReceiptPath = (clone: string): { gitDirectory: string; receiptPath: string } => {
  const gitDirectory = realpathSync(resolve(gitDir(clone)));
  return { gitDirectory, receiptPath: containedPath(gitDirectory, CLONE_DEPENDENCY_RECEIPT_FILE) };
};

const readCloneReceipt = (gitDirectory: string, receiptPath: string): CloneDependencyReceipt | null => {
  const stat = lstatSync(receiptPath, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  try {
    assertNoSymlink(gitDirectory, receiptPath);
    if (!stat.isFile()) return null;
    const parsed = cloneDependencyReceiptSchema.safeParse(JSON.parse(readFileSync(receiptPath, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export type CloneFreshness =
  | { status: "current"; receipt: CloneDependencyReceipt; resolved: ResolvedProjectEnvironment }
  | {
      status: "stale";
      reason: string;
      fingerprint: string;
      resolved: ResolvedProjectEnvironment;
      gitDirectory: string;
      receiptPath: string;
    };

export const inspectCloneDependencyFreshness = (
  clone: string,
  install: DependencyInstallCommand,
  inherited: NodeJS.ProcessEnv = process.env
): CloneFreshness => {
  const resolved = resolveProjectEnvironment(clone, install.cwd, inherited);
  const fingerprint = computeDependencyFingerprint(install, resolved);
  const { gitDirectory, receiptPath } = cloneDependencyReceiptPath(clone);
  const receipt = readCloneReceipt(gitDirectory, receiptPath);
  if (receipt === null) {
    return { status: "stale", reason: "no valid install receipt", fingerprint, resolved, gitDirectory, receiptPath };
  }
  if (receipt.fingerprint !== fingerprint) {
    return { status: "stale", reason: "command, lockfile, or Node pin changed", fingerprint, resolved, gitDirectory, receiptPath };
  }
  const intact = receiptOutputsIntact(resolved.workDir, receipt.presentPaths, install.outputPath);
  if (!intact.intact) {
    return { status: "stale", reason: intact.reason, fingerprint, resolved, gitDirectory, receiptPath };
  }
  return { status: "current", receipt, resolved };
};

/** Parse `git status --porcelain=v1 -z --untracked-files=no` into exact affected repository paths. */
const parseTrackedPorcelainZ = (stdout: string): string[] => {
  if (stdout === "") return [];
  const entries = stdout.split("\0");
  const paths = new Set<string>();
  for (let index = 0; index < entries.length; index += 1) {
    const record = entries[index];
    if (record === undefined || record === "") continue;
    const status = record.slice(0, 2);
    const primary = record.slice(3);
    if (primary !== "") paths.add(primary);
    // Rename/copy entries emit a second NUL-terminated path for the source.
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") {
      const secondary = entries[index + 1];
      if (secondary !== undefined && secondary !== "") paths.add(secondary);
      index += 1;
    }
  }
  return [...paths].sort();
};

const trackedDirtyPaths = (clone: string): string[] => {
  const status = git(clone, "status", "--porcelain=v1", "-z", "--untracked-files=no");
  if (status.exitCode !== 0) {
    throw new Error(`Cannot inspect tracked state in ${clone}: ${status.stderr.trim() || status.stdout.trim()}`);
  }
  return parseTrackedPorcelainZ(status.stdout);
};

const readOutputTail = (logFile: string): string => {
  try {
    const size = statSync(logFile).size;
    if (size === 0) return "";
    // Read at most the last 64 KiB so huge install logs never bloat memory.
    const bytesToRead = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(bytesToRead);
    const fd = openSync(logFile, "r");
    try {
      let offset = 0;
      const start = size - bytesToRead;
      while (offset < bytesToRead) {
        const read = readSync(fd, buffer, offset, bytesToRead - offset, start + offset);
        if (read <= 0) break;
        offset += read;
      }
      const text = stripVTControlCharacters(buffer.subarray(0, offset).toString("utf8"));
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter((line) => line.trim() !== "");
      const tail = lines.slice(-MAX_TAIL_LINES).join("\n");
      return tail.length > MAX_TAIL_CHARS ? tail.slice(tail.length - MAX_TAIL_CHARS) : tail;
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
};

const recoverTrackedMutations = (
  clone: string,
  headBefore: string,
  mutatedPaths: readonly string[]
): { repaired: boolean; detail: string } => {
  const headAfter = git(clone, "rev-parse", "--verify", "HEAD^{commit}");
  if (headAfter.exitCode !== 0 || headAfter.stdout.trim() !== headBefore) {
    return {
      repaired: false,
      detail:
        `HEAD changed during install (expected ${headBefore.slice(0, 12)}, ` +
        `found ${headAfter.exitCode === 0 ? headAfter.stdout.trim().slice(0, 12) : "unreadable"}); ` +
        "automatic restoration refused — inspect the clone manually."
    };
  }
  if (mutatedPaths.length === 0) return { repaired: true, detail: "" };

  const tree = git(clone, "--literal-pathspecs", "ls-tree", "--name-only", "-z", headBefore, "--", ...mutatedPaths);
  if (tree.exitCode !== 0) {
    return {
      repaired: false,
      detail: `Could not inspect committed paths at ${headBefore.slice(0, 12)}: ${tree.stderr.trim()}`
    };
  }
  const committedSet = new Set(tree.stdout.split("\0").filter((entry) => entry !== ""));
  const originallyTracked = mutatedPaths.filter((path) => committedSet.has(path));
  const newlyStaged = mutatedPaths.filter((path) => !committedSet.has(path));

  const failures: string[] = [];
  if (newlyStaged.length > 0) {
    const unstaged = git(clone, "--literal-pathspecs", "rm", "--cached", "--quiet", "--", ...newlyStaged);
    if (unstaged.exitCode !== 0) {
      failures.push(`could not unstage ${newlyStaged.join(", ")}: ${unstaged.stderr.trim()}`);
    }
  }
  if (originallyTracked.length > 0) {
    const restored = git(clone, "--literal-pathspecs", "checkout", headBefore, "--", ...originallyTracked);
    if (restored.exitCode !== 0) {
      failures.push(`could not restore ${originallyTracked.join(", ")}: ${restored.stderr.trim()}`);
    }
  }

  let remaining: string[] = [];
  let verifyError = "";
  try {
    remaining = trackedDirtyPaths(clone);
  } catch (error) {
    verifyError = error instanceof Error ? error.message : String(error);
  }
  const headFinal = git(clone, "rev-parse", "--verify", "HEAD^{commit}");
  if (failures.length > 0 || verifyError !== "" || remaining.length > 0 || headFinal.stdout.trim() !== headBefore) {
    const reasons = [
      ...failures,
      ...(verifyError ? [verifyError] : []),
      ...(remaining.length > 0 ? [`still modified: ${remaining.join(", ")}`] : []),
      ...(headFinal.stdout.trim() !== headBefore ? ["HEAD no longer matches original commit"] : [])
    ];
    return {
      repaired: false,
      detail: `Attempted recovery of ${mutatedPaths.join(", ")} was incomplete (${reasons.join("; ")}).`
    };
  }
  return {
    repaired: true,
    detail: `Restored tracked files (${mutatedPaths.join(", ")}) to ${headBefore.slice(0, 12)}.`
  };
};

export type CloneInstallTarget = { agent: string; clone: string };

export type EnsureClonesDependenciesResult = {
  installed: string[];
  skipped: string[];
};

/**
 * Prepare or refresh dependencies sequentially across the given clones.
 * Skips clones whose private receipt matches the current command, folder,
 * lockfiles, Node pin, and observed outputs; invalidates the old receipt before
 * spawning; captures combined output through a temporary file; restores any
 * tracked mutations on failure; and throws naming the failing clone with a
 * bounded output tail.
 */
export const ensureClonesDependencies = (input: {
  clones: readonly CloneInstallTarget[];
  install: DependencyInstallCommand;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  log: (message: string) => void;
  changes?: string[];
  now?: () => string;
}): EnsureClonesDependenciesResult => {
  const dryRun = input.dryRun === true;
  const inheritedEnv = input.env ?? process.env;
  const now = input.now ?? (() => new Date().toISOString());
  const installed: string[] = [];
  const skipped: string[] = [];
  const total = input.clones.length;

  for (let index = 0; index < input.clones.length; index += 1) {
    const { agent, clone } = input.clones[index]!;
    if (!existsSync(clone)) {
      if (dryRun) {
        const desc = `install dependencies in ${clone}`;
        input.changes?.push(desc);
        input.log(`would ${desc} (${agent}): ${formatDependencyInstall(input.install)}\n`);
      } else {
        input.log(`skip missing clone for ${agent}: ${clone}\n`);
        skipped.push(clone);
      }
      continue;
    }

    const toplevel = worktreeRoot(clone);
    if (toplevel === null || realpathSync(toplevel) !== realpathSync(clone)) {
      throw new Error(`Dependency install refused for ${agent} (${clone}): path is not a Git worktree root.`);
    }

    let freshness: CloneFreshness;
    try {
      freshness = inspectCloneDependencyFreshness(clone, input.install, inheritedEnv);
    } catch (error) {
      const detail = error instanceof NodePinError ? error.message : error instanceof Error ? error.message : String(error);
      throw new Error(`Dependency install failed in clone ${clone} (${agent}): ${detail}`);
    }

    if (freshness.status === "current") {
      input.log(`[${index + 1}/${total}] ${agent} (${clone}): dependencies up to date; skipping.\n`);
      skipped.push(clone);
      continue;
    }

    if (dryRun) {
      const desc = `install dependencies in ${clone}`;
      input.changes?.push(desc);
      input.log(
        `would ${desc} (${agent}, ${freshness.reason}): ${formatDependencyInstall(input.install)}\n`
      );
      continue;
    }

    const dirtyBefore = trackedDirtyPaths(clone);
    if (dirtyBefore.length > 0) {
      throw new Error(
        `Dependency install refused in clone ${clone} (${agent}): pending tracked changes (${dirtyBefore.join(", ")}) ` +
          "must be committed, stashed, or cleaned before running the install command. Existing edits were left untouched."
      );
    }

    const headBefore = gitOrThrow(clone, "rev-parse", "--verify", "HEAD^{commit}");

    // Invalidate any prior receipt BEFORE spawning so a failed partial refresh
    // can never be treated as a valid installation on retry.
    const existingReceiptStat = lstatSync(freshness.receiptPath, { throwIfNoEntry: false });
    if (existingReceiptStat !== undefined) {
      assertNoSymlink(freshness.gitDirectory, freshness.receiptPath);
      if (!existingReceiptStat.isFile()) {
        throw new Error(
          `Dependency install refused in clone ${clone} (${agent}): receipt path ${freshness.receiptPath} is not a regular file.`
        );
      }
      unlinkSync(freshness.receiptPath);
    }

    input.changes?.push(`install dependencies in ${clone}`);
    input.log(
      `[${index + 1}/${total}] ${agent} (${clone}): installing dependencies (${freshness.reason}) — ${formatDependencyInstall(input.install)}...\n`
    );

    const tempDir = mkdtempSync(join(tmpdir(), "coord-dep-install-"));
    const logFile = join(tempDir, "output.log");
    let exitCode: number | null = null;
    let signal: NodeJS.Signals | null = null;
    let launchError: string | null = null;
    let tail = "";
    try {
      const fd = openSync(logFile, "w+", 0o600);
      try {
        const [command, ...args] = input.install.argv;
        const result = spawnSync(command!, args, {
          cwd: freshness.resolved.workDir,
          env: hermeticGitEnv(freshness.resolved.env),
          stdio: ["ignore", fd, fd]
        });
        exitCode = result.status;
        signal = result.signal;
        if (result.error !== undefined) launchError = result.error.message;
      } finally {
        closeSync(fd);
      }
      tail = readOutputTail(logFile);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }

    // Check tracked state and HEAD on EVERY exit (zero and nonzero alike).
    let mutatedPaths: string[] = [];
    let inspectError: string | null = null;
    try {
      mutatedPaths = trackedDirtyPaths(clone);
    } catch (error) {
      inspectError = error instanceof Error ? error.message : String(error);
    }
    const headCheck = git(clone, "rev-parse", "--verify", "HEAD^{commit}");
    const headMutated = headCheck.exitCode !== 0 || headCheck.stdout.trim() !== headBefore;
    let mutationDetail: string | null = null;
    if (inspectError !== null) {
      mutationDetail = inspectError;
    } else if (headMutated || mutatedPaths.length > 0) {
      const recovery = recoverTrackedMutations(clone, headBefore, mutatedPaths);
      mutationDetail =
        `install modified tracked files${mutatedPaths.length > 0 ? ` (${mutatedPaths.join(", ")})` : ""}; ${recovery.detail}`;
    }

    const commandFailed = launchError !== null || signal !== null || exitCode !== 0;
    if (commandFailed || mutationDetail !== null) {
      const statusText =
        launchError !== null
          ? `could not start (${launchError})`
          : signal !== null
            ? `terminated by signal ${signal}`
            : exitCode !== 0
              ? `exited ${exitCode}`
              : "exited 0 but left tracked changes";
      const parts = [
        `Dependency install failed in clone ${clone} (${agent}) running ${formatDependencyInstall(input.install)}: ${statusText}.`
      ];
      if (mutationDetail !== null) parts.push(`Tracked state: ${mutationDetail}`);
      if (tail !== "") parts.push(`Output tail:\n${tail}`);
      throw new Error(parts.join("\n"));
    }

    let presentPaths: ObservedOutput[];
    try {
      presentPaths = observeInstallOutputs(freshness.resolved.workDir, input.install.outputPath);
    } catch (error) {
      throw new Error(
        `Dependency install failed in clone ${clone} (${agent}): ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const receipt: CloneDependencyReceipt = cloneDependencyReceiptSchema.parse({
      version: 1,
      owner: RECEIPT_OWNER,
      fingerprint: freshness.fingerprint,
      argv: [...input.install.argv],
      cwd: freshness.resolved.normalizedCwd,
      ...(input.install.outputPath === undefined ? {} : { outputPath: input.install.outputPath }),
      presentPaths,
      installedAt: now()
    });
    atomicWriteJson(freshness.gitDirectory, freshness.receiptPath, receipt);
    installed.push(clone);
    input.log(`[${index + 1}/${total}] ${agent} (${clone}): installed dependencies (ok).\n`);
    if (input.install.outputPath === undefined && presentPaths.length === 0) {
      input.log(
        `  Note: no standard dependency directory was observed in ${freshness.resolved.workDir}; ` +
          "recorded as a clean zero-dependency or custom install (set outputPath to detect deletion of custom outputs).\n"
      );
    }
  }

  return { installed, skipped };
};

/**
 * Remove only the coordinator-owned dependency receipt from a retained clone's
 * Git directory. Returns a message describing an unverifiable file left in place,
 * or null when absent or removed cleanly.
 */
export const removeCloneDependencyReceipt = (
  clone: string,
  options: { dryRun: boolean; log: (message: string) => void; changes: string[] }
): string | null => {
  let gitDirectory: string;
  let receiptPath: string;
  try {
    ({ gitDirectory, receiptPath } = cloneDependencyReceiptPath(clone));
  } catch {
    return null;
  }
  const stat = lstatSync(receiptPath, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  try {
    assertNoSymlink(gitDirectory, receiptPath);
    if (!stat.isFile()) {
      return `${receiptPath} is not a regular file and was left in place`;
    }
    const parsed = cloneDependencyReceiptSchema.safeParse(JSON.parse(readFileSync(receiptPath, "utf8")));
    if (!parsed.success) {
      return `${receiptPath} is not a coord-owned dependency receipt and was left in place`;
    }
  } catch {
    return `${receiptPath} is reached through a symlink or unreadable and was left in place`;
  }
  options.changes.push(`remove dependency install receipt ${receiptPath}`);
  if (!options.dryRun) unlinkSync(receiptPath);
  options.log(`${options.dryRun ? "would remove" : "removed"} dependency install receipt ${receiptPath}\n`);
  return null;
};
