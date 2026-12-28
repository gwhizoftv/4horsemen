import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { git, gitDir, worktreeRoot } from "./gitExec.js";
import { sha256, sha256OfFile } from "./hash.js";
import { hermeticGitEnv } from "./mirror.js";
import { assertNoSymlink, containedPath } from "./paths.js";
import { installCwdSchema, installOutputPathSchema } from "./protocol.js";
import {
  atomicWriteJson,
  type CheckCommand,
  type DependencyInstall,
  type DependencyInstallDecision
} from "./state.js";
import type { EffectOptions } from "./setupWorkspace.js";
import { NodePinError, verificationEnvironment } from "./verificationEnvironment.js";

export const INSTALL_RECEIPT_NAME = "coord-dependency-install.json";

const MANIFESTS = [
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

const KNOWN_OUTPUTS = [
  "node_modules",
  ".pnp.cjs",
  ".pnp.mjs",
  ".yarn/install-state.gz",
  ".venv",
  ".dart_tool/package_config.json"
] as const;

export type PresentPath = { path: string; type: "file" | "directory"; populated?: boolean };

type Receipt = {
  version: 1;
  digest: string;
  presentPaths: PresentPath[];
};

export type ResolvedInstall = {
  checkout: string;
  folder: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  node: string;
  pinPath: string | null;
  pinContents: string | null;
};

const exists = (path: string): boolean => {
  try { lstatSync(path); return true; }
  catch { return false; }
};

const ordinaryFile = (path: string): boolean => {
  try { return lstatSync(path).isFile(); }
  catch { return false; }
};

export const normalizeInstallDecision = (decision: DependencyInstallDecision): DependencyInstallDecision => ({
  argv: [...decision.argv],
  cwd: decision.cwd ?? ".",
  ...(decision.outputPath === undefined ? {} : { outputPath: decision.outputPath })
});

export const isGeneratedInstallCheck = (check: CheckCommand): boolean => check.installCwd !== undefined;

const recognizedInstall = (argv: readonly string[]): boolean => {
  const command = argv[0] ?? "";
  const action = argv[1] ?? "";
  if (command === "pnpm") return action === "install" || action === "i";
  if (command === "npm") return action === "ci" || action === "install" || action === "i";
  if (command === "yarn") return action === "install" || argv.length === 1;
  if (command === "uv") return action === "sync";
  if (command === "flutter") return action === "pub" && argv[2] === "get";
  return false;
};

export const ownerInstallOverride = (checks: readonly CheckCommand[], decision: DependencyInstallDecision): boolean =>
  checks.some((check) =>
    check.name.toLowerCase() === "install" ||
    JSON.stringify(check.argv) === JSON.stringify(decision.argv) ||
    recognizedInstall(check.argv)
  );

export const reconcileFinalChecks = (
  checks: readonly CheckCommand[],
  decision: DependencyInstall | undefined
): { checks: CheckCommand[]; override: boolean } => {
  const remaining = checks.filter((check) => !isGeneratedInstallCheck(check)).map((check) => ({ ...check, argv: [...check.argv] }));
  if (decision == null || remaining.length === 0) return { checks: remaining, override: false };
  if (ownerInstallOverride(remaining, decision)) return { checks: remaining, override: true };
  return {
    checks: [{ name: "install", argv: [...decision.argv], installCwd: decision.cwd ?? "." }, ...remaining],
    override: false
  };
};

const escapeIgnore = (path: string): string => path.replace(/([\\*?[\]])/g, "\\$1");

export const generatedExcludeLines = (decision: DependencyInstallDecision | null | undefined): string[] => {
  if (decision == null) return [];
  const prefix = (decision.cwd ?? ".") === "." ? "" : `${escapeIgnore(decision.cwd ?? ".")}/`;
  return [
    `/${prefix}node_modules/`,
    `/${prefix}.pnp.cjs`,
    `/${prefix}.pnp.mjs`,
    `/${prefix}.yarn/install-state.gz`,
    `/${prefix}.venv/`,
    `/${prefix}.dart_tool/`
  ];
};

const pinInfo = (folder: string, checkout: string): { pinPath: string | null; pinContents: string | null; envRoot: string } => {
  const nested = join(folder, ".nvmrc");
  if (exists(nested)) {
    if (!ordinaryFile(nested)) throw new NodePinError("node (regular .nvmrc required)", `Expected a regular file at ${nested}`);
    return { pinPath: nested, pinContents: readFileSync(nested, "utf8"), envRoot: folder };
  }
  const root = join(checkout, ".nvmrc");
  if (exists(root)) {
    if (!ordinaryFile(root)) throw new NodePinError("node (regular .nvmrc required)", `Expected a regular file at ${root}`);
    return { pinPath: root, pinContents: readFileSync(root, "utf8"), envRoot: checkout };
  }
  return { pinPath: null, pinContents: null, envRoot: folder };
};

export const resolveInstallProject = (
  checkout: string,
  decision: DependencyInstallDecision,
  inherited: NodeJS.ProcessEnv = process.env
): ResolvedInstall => {
  const root = worktreeRoot(checkout);
  if (root === null) throw new Error(`Install checkout is not a Git worktree: ${checkout}`);
  const cwd = installCwdSchema.parse(decision.cwd ?? ".");
  if (decision.outputPath !== undefined) installOutputPathSchema.parse(decision.outputPath);
  const folder = cwd === "." ? root : containedPath(root, cwd);
  if (!exists(folder) || !lstatSync(folder).isDirectory()) {
    throw new Error(`Install folder is missing or not a directory: ${folder}`);
  }
  assertNoSymlink(root, folder);
  if (decision.outputPath !== undefined) {
    const output = containedPath(folder, decision.outputPath);
    assertNoSymlink(folder, output);
  }
  const pin = pinInfo(folder, root);
  try {
    const selected = verificationEnvironment(pin.envRoot, inherited);
    return { checkout: root, folder, cwd, env: selected.env, node: selected.node, pinPath: pin.pinPath, pinContents: pin.pinContents };
  } catch (error) {
    if (error instanceof NodePinError) throw new NodePinError(error.requirement, `${error.message} (${root})`);
    throw error;
  }
};

const fileDigest = (path: string): string => ordinaryFile(path) ? sha256OfFile(path) : exists(path) ? "unreadable" : "absent";

export const installDigest = (decision: DependencyInstallDecision, resolved: ResolvedInstall): string => {
  const normalized = normalizeInstallDecision(decision);
  const files = Object.fromEntries(MANIFESTS.map((name) => [name, fileDigest(join(resolved.folder, name))]));
  return sha256(JSON.stringify({
    argv: normalized.argv,
    cwd: normalized.cwd,
    outputPath: normalized.outputPath ?? null,
    pinPath: resolved.pinPath === null ? null : relative(resolved.checkout, resolved.pinPath),
    pinContents: resolved.pinContents,
    node: resolved.node,
    files
  }));
};

const observePath = (folder: string, relativePath: string): PresentPath | null => {
  const path = join(folder, relativePath);
  if (!exists(path)) return null;
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`Install output is a symlink: ${path}`);
  if (stat.isDirectory()) return { path: relativePath, type: "directory", populated: readdirSync(path).length > 0 };
  if (stat.isFile()) return { path: relativePath, type: "file" };
  throw new Error(`Install output has an unexpected type: ${path}`);
};

export const observeInstallOutputs = (folder: string, decision: DependencyInstallDecision): PresentPath[] => {
  const found: PresentPath[] = [];
  for (const name of KNOWN_OUTPUTS) {
    const observed = observePath(folder, name);
    if (observed) found.push(observed);
  }
  if (decision.outputPath !== undefined) {
    const observed = observePath(folder, decision.outputPath);
    if (!observed) throw new Error(`Declared install output is missing: ${join(folder, decision.outputPath)}`);
    if (!found.some((entry) => entry.path === decision.outputPath)) found.push(observed);
  }
  return found;
};

const allowedOutput = (path: string, decision: DependencyInstallDecision): boolean =>
  (KNOWN_OUTPUTS as readonly string[]).includes(path) || path === decision.outputPath;

const outputsIntact = (folder: string, recorded: readonly PresentPath[], decision: DependencyInstallDecision): boolean => {
  for (const entry of recorded) {
    if (!allowedOutput(entry.path, decision)) return false;
    const current = observePath(folder, entry.path);
    if (current === null || current.type !== entry.type) return false;
    if (entry.type === "directory" && entry.populated === true && current.populated !== true) return false;
  }
  return true;
};

export const receiptPathFor = (clone: string): string => join(gitDir(clone), INSTALL_RECEIPT_NAME);

const readReceipt = (clone: string): Receipt | null => {
  const path = receiptPathFor(clone);
  if (!exists(path)) return null;
  try {
    if (!ordinaryFile(path) || lstatSync(path).isSymbolicLink()) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Receipt;
    if (parsed.version !== 1 || typeof parsed.digest !== "string" || !Array.isArray(parsed.presentPaths)) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const invalidateInstallReceipt = (clone: string): void => {
  const path = receiptPathFor(clone);
  if (!exists(path)) return;
  if (lstatSync(path).isSymbolicLink() || !ordinaryFile(path)) {
    throw new Error(`Refusing to replace an unverifiable install receipt at ${path}`);
  }
  unlinkSync(path);
};

export const removeInstallReceipt = (clone: string, options: EffectOptions): void => {
  let path: string;
  try { path = receiptPathFor(clone); }
  catch { return; }
  if (!exists(path)) return;
  try {
    if (lstatSync(path).isSymbolicLink() || !ordinaryFile(path)) {
      options.log(`install receipt at ${path} is unverifiable and was left in place\n`);
      return;
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown };
    if (parsed.version !== 1) {
      options.log(`install receipt at ${path} is unverifiable and was left in place\n`);
      return;
    }
  } catch {
    options.log(`install receipt at ${path} is unverifiable and was left in place\n`);
    return;
  }
  options.changes.push(`remove ${path}`);
  if (!options.dryRun) unlinkSync(path);
  options.log(`${options.dryRun ? "would remove" : "removed"} ${path}\n`);
};

const trackedSnapshot = (clone: string): { head: string; dirty: string } => ({
  head: git(clone, "rev-parse", "HEAD").stdout.trim(),
  dirty: git(clone, "status", "--porcelain=v1", "--untracked-files=no").stdout
});

const restoreTracked = (clone: string, head: string): void => {
  const status = git(clone, "status", "--porcelain=v1", "-z", "--untracked-files=no").stdout.split("\0").filter(Boolean);
  const restore: string[] = [];
  const unstage: string[] = [];
  for (const line of status) {
    const path = line.slice(3);
    const original = git(clone, "ls-tree", "-z", head, "--", path);
    if (original.stdout !== "") restore.push(path);
    else unstage.push(path);
  }
  if (restore.length) git(clone, "checkout", head, "--", ...restore);
  if (unstage.length) git(clone, "restore", "--staged", "--", ...unstage);
};

const runInstall = (resolved: ResolvedInstall, argv: readonly string[]): { exitCode: number; signal: string | null; output: string; error?: string } => {
  const directory = mkdtempSync(join(tmpdir(), "coord-install-"));
  const outputPath = join(directory, "output");
  const fd = openSync(outputPath, "w");
  try {
    const result = spawnSync(argv[0] as string, argv.slice(1), {
      cwd: resolved.folder,
      env: hermeticGitEnv(resolved.env),
      stdio: ["ignore", fd, fd]
    });
    const output = existsSync(outputPath) ? readFileSync(outputPath, "utf8") : "";
    if (result.error) return { exitCode: result.status ?? 1, signal: result.signal, output, error: result.error.message };
    return { exitCode: result.status ?? 1, signal: result.signal, output };
  } finally {
    closeSync(fd);
    rmSync(directory, { recursive: true, force: true });
  }
};

const tail = (output: string): string => [...output].filter((char) => {
  const code = char.charCodeAt(0);
  return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
}).join("").split("\n").slice(-20).join("\n");

export const cloneInstallCurrent = (clone: string, decision: DependencyInstallDecision): boolean => {
  const resolved = resolveInstallProject(clone, decision);
  const receipt = readReceipt(clone);
  if (receipt === null || receipt.digest !== installDigest(decision, resolved)) return false;
  return outputsIntact(resolved.folder, receipt.presentPaths, decision);
};

export const prepareCloneInstall = (
  agent: string,
  clone: string,
  decision: DependencyInstallDecision,
  options: EffectOptions
): void => {
  const resolved = resolveInstallProject(clone, decision);
  if (cloneInstallCurrent(clone, decision)) {
    options.log(`${agent} ${clone}: skip install; receipt and outputs are current\n`);
    return;
  }
  if (options.dryRun) {
    options.log(`${agent} ${clone}: would run ${JSON.stringify(decision.argv)} in ${resolved.folder}\n`);
    return;
  }
  const before = trackedSnapshot(clone);
  if (before.dirty.trim() !== "") {
    throw new Error(`Refusing to install in ${clone}: tracked files are already modified. Nothing was changed.`);
  }
  options.log(`${agent} ${clone}: run ${JSON.stringify(decision.argv)} in ${resolved.folder}\n`);
  invalidateInstallReceipt(clone);
  const result = runInstall(resolved, decision.argv);
  const afterHead = git(clone, "rev-parse", "HEAD").stdout.trim();
  const dirty = git(clone, "status", "--porcelain=v1", "--untracked-files=no").stdout;
  if (afterHead !== before.head || dirty.trim() !== "") {
    if (afterHead === before.head) restoreTracked(clone, before.head);
    const repaired = git(clone, "status", "--porcelain=v1", "--untracked-files=no").stdout.trim() === "" &&
      git(clone, "rev-parse", "HEAD").stdout.trim() === before.head;
    throw new Error(
      `Install in ${clone} mutated tracked files` +
        (repaired ? " and they were restored." : `; repair ${clone} before retrying.`)
    );
  }
  if (result.exitCode !== 0 || result.signal) {
    throw new Error(
      `Install failed in ${clone} (${result.error ?? (result.signal ? `signal ${result.signal}` : `exit ${result.exitCode}`)}).\n${tail(result.output)}`
    );
  }
  const presentPaths = observeInstallOutputs(resolved.folder, decision);
  atomicWriteJson(gitDir(clone), receiptPathFor(clone), {
    version: 1,
    digest: installDigest(decision, resolveInstallProject(clone, decision)),
    presentPaths
  } satisfies Receipt);
  options.log(`${agent} ${clone}: install succeeded\n`);
};

export const prepareCloneInstalls = (
  seats: readonly { id: string; root: string }[],
  decision: DependencyInstall | undefined,
  options: EffectOptions
): void => {
  if (decision == null) {
    options.log(decision === null
      ? "Product dependencies were declined; clones were not installed.\n"
      : "Product dependencies are not installed.\n");
    return;
  }
  for (const seat of seats) {
    if (!existsSync(seat.root)) continue;
    prepareCloneInstall(seat.id, seat.root, decision, options);
  }
};
