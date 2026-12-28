import { spawnSync } from "node:child_process";
import {
  closeSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, unlinkSync
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { git, gitDir, gitOrThrow, worktreeRoot } from "./gitExec.js";
import { sha256, sha256OfFile } from "./hash.js";
import { hermeticGitEnv } from "./mirror.js";
import { assertNoSymlink, containedPath } from "./paths.js";
import { installDirectorySchema } from "./protocol.js";
import type { EffectOptions } from "./setupWorkspace.js";
import { atomicWriteJson, type DependencyInstall } from "./state.js";
import { verificationEnvironment } from "./verificationEnvironment.js";

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

export const installFolder = (root: string, directory: string): string => {
  const cwd = containedPath(root, directory);
  assertNoSymlink(root, cwd);
  if (!stat(cwd)?.isDirectory()) throw new Error(`Missing install folder ${cwd}`);
  return cwd;
};

/** Resolve independently for each clone, doctor probe and materialized worktree. */
export const installContext = (root: string, directory: string, inherited = process.env) => {
  const cwd = installFolder(root, directory);
  const pinRoot = stat(join(cwd, ".nvmrc")) || !stat(join(root, ".nvmrc")) ? cwd : root;
  const pin = join(pinRoot, ".nvmrc");
  assertNoSymlink(root, pin);
  const { env, node } = verificationEnvironment(pinRoot, hermeticGitEnv(inherited));
  return { cwd, env, node, pin: stat(pin) ? [pinRoot === root ? "." : directory, sha256OfFile(pin)] : null };
};

const inputs = ["package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", ".yarnrc.yml",
  "pyproject.toml", "uv.lock", "pubspec.yaml", "pubspec.lock"];
const outputs = ["node_modules", ".pnp.cjs", ".pnp.mjs", ".yarn/install-state.gz", ".venv", ".dart_tool/package_config.json"];

export const dependencyExcludes = (directory: string): string[] => {
  const prefix = directory === "." ? "/" : `/${directory.replace(/[\\*?[\]]/g, "\\$&")}/`;
  return outputs.map((path) => prefix + (path === "node_modules" || path === ".venv" ? path + "/" : path))
    .concat(prefix + ".dart_tool/package_graph.json", prefix + ".flutter-plugins-dependencies");
};

// Re-onboarding can revoke approval or move it to another folder. Retain only
// exact rules we could have generated for outputs still present in this clone.
const outputSuffixes = dependencyExcludes(".");
export const retainedDependencyExclude = (clone: string, rule: string): boolean => {
  const suffix = outputSuffixes.find((name) => rule.endsWith(name));
  if (!suffix || !rule.startsWith("/")) return false;
  const directory = rule === suffix ? "." : rule.slice(1, -suffix.length).replace(/\\([*?[\]])/g, "$1");
  if (!installDirectorySchema.safeParse(directory).success || !dependencyExcludes(directory).includes(rule)) return false;
  const path = containedPath(clone, directory, suffix.slice(1));
  try {
    assertNoSymlink(clone, path);
    const entry = stat(path);
    return !!entry && (suffix.endsWith("/") ? entry.isDirectory() : entry.isFile());
  } catch { return false; }
};

const receiptName = "coord-dependency-install.json";
const receiptSchema = z.object({
  kind: z.literal("coord-dependency-install-v1"),
  digest: z.string(),
  presentPaths: z.array(z.object({ path: z.string(), type: z.enum(["file", "empty", "directory"]) }))
});

const receiptPath = (clone: string) => {
  const root = worktreeRoot(clone);
  if (!root || realpathSync(root) !== realpathSync(clone)) throw new Error(`Expected a clone at ${clone}`);
  const dir = gitDir(clone);
  const path = join(dir, receiptName);
  assertNoSymlink(dir, path);
  const entry = stat(path);
  if (entry && !entry.isFile()) throw new Error(`Expected a regular receipt at ${path}`);
  return { dir, path };
};

const readReceipt = (path: string) => {
  if (!stat(path)) return undefined;
  const text = readFileSync(path, "utf8");
  try { return receiptSchema.safeParse(JSON.parse(text)).data; }
  catch { return undefined; }
};

export const removeDependencyReceipt = (clone: string, effects: EffectOptions): string | null => {
  let path = join(clone, ".git", receiptName);
  try {
    path = receiptPath(clone).path;
    if (!stat(path)) return null;
    if (!readReceipt(path)) return path;
  } catch { return path; }
  effects.changes.push(`remove ${path}`);
  effects.log(`${effects.dryRun ? "would remove" : "removing"} ${path}\n`);
  if (!effects.dryRun) unlinkSync(path);
  return null;
};

/** Observe only the configured project, never paths supplied by an old receipt. */
export const dependencyOutputs = (cwd: string, outputPath?: string) => {
  const paths = new Set(outputs);
  if (outputPath) paths.add(outputPath);
  const present: z.infer<typeof receiptSchema>["presentPaths"] = [];
  for (const path of paths) {
    const absolute = containedPath(cwd, path);
    assertNoSymlink(cwd, absolute);
    const entry = stat(absolute);
    if (entry?.isDirectory()) present.push({ path, type: readdirSync(absolute).length ? "directory" : "empty" });
    else if (entry?.isFile()) present.push({ path, type: "file" });
  }
  return present;
};

type Outputs = ReturnType<typeof dependencyOutputs>;
export const outputsIntact = (previous: Outputs, current: Outputs) => previous.every(({ path, type }) =>
  current.some((entry) => entry.path === path && (entry.type === type || (type === "empty" && entry.type === "directory"))));

const trackedChanges = (clone: string) => {
  const result = git(clone, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no");
  if (result.exitCode !== 0) throw new Error(`Cannot inspect tracked files: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
};

// Only called after a clean preflight. Leave newly staged files on disk.
const checkTracked = (clone: string, head: string): void => {
  if (gitOrThrow(clone, "rev-parse", "HEAD") !== head) throw new Error("Installer moved HEAD. Inspect the clone before retrying.");
  const changes = trackedChanges(clone);
  if (!changes.length) return;
  for (const entry of changes) {
    const args = ["--literal-pathspecs", "restore", `--source=${head}`, "--staged"];
    // A staged addition is "A ", while intent-to-add is " A".
    if (entry[0] !== "A" && entry[1] !== "A") args.push("--worktree");
    gitOrThrow(clone, ...args, "--", entry.slice(3));
  }
  if (trackedChanges(clone).length) throw new Error("Installer changed tracked files and recovery was incomplete.");
  throw new Error("Installer modified tracked files. Restored the original files and index.");
};

const runInstall = (clone: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv, head: string): void => {
  const log = join(tmpdir(), `coord-install-${randomUUID()}.log`);
  const fd = openSync(log, "wx+", 0o600);
  try {
    const errors: string[] = [];
    try {
      const result = spawnSync(argv[0]!, argv.slice(1), { cwd, env, stdio: ["ignore", fd, fd] });
      if (result.error) errors.push(result.error.message);
      else if (result.signal) errors.push(`signal ${result.signal}`);
      else if (result.status !== 0) errors.push(`exit ${result.status}`);
    } catch (error) { errors.push(String(error)); }
    try { checkTracked(clone, head); }
    catch (error) { errors.push(String(error)); }
    if (errors.length) {
      const size = fstatSync(fd).size;
      const tail = Buffer.alloc(Math.min(size, 4096));
      readSync(fd, tail, 0, tail.length, size - tail.length);
      const output = stripVTControlCharacters(tail.toString()).split("\n").slice(-21)
        .map((line) => line.replace(/\p{Cc}/gu, "")).join("\n");
      throw new Error([errors.join(". "), output.trim()].filter(Boolean).join("\n"));
    }
  } finally {
    closeSync(fd);
    unlinkSync(log);
  }
};

const prepareClone = (clone: string, decision: DependencyInstall, effects: EffectOptions, label: string) => {
  const { dir, path } = receiptPath(clone);
  const { cwd, env, node, pin } = installContext(clone, decision.cwd);
  const fingerprint = () => sha256(JSON.stringify({
    decision, node, pin, inputs: inputs.map((file) => {
      const input = join(cwd, file);
      assertNoSymlink(cwd, input);
      return [file, stat(input) ? sha256OfFile(input) : null];
    })
  }));
  const digest = fingerprint();
  const previous = readReceipt(path);
  const current = dependencyOutputs(cwd, decision.outputPath);
  const reason = !previous ? "no valid receipt" : previous.digest !== digest ? "inputs changed" :
    !outputsIntact(previous.presentPaths, current) ? "missing dependencies" : null;
  if (!reason) {
    effects.log(`${label} skipped (up to date)\n`);
    return;
  }
  if (trackedChanges(clone).length) throw new Error("Commit or save tracked edits before installing dependencies.");
  const head = gitOrThrow(clone, "rev-parse", "HEAD");
  effects.log(`${label} installing in ${cwd} (${reason}, Node ${node})\n`);
  effects.changes.push(`install dependencies in ${cwd}`);
  // A failed refresh may recreate only part of a missing dependency tree.
  if (stat(path)) unlinkSync(path);
  runInstall(clone, decision.argv, cwd, env, head);
  const presentPaths = dependencyOutputs(cwd, decision.outputPath);
  if (decision.outputPath && !presentPaths.some((entry) => entry.path === decision.outputPath)) {
    throw new Error(`Install did not produce ${decision.outputPath}`);
  }
  atomicWriteJson(dir, path, { kind: "coord-dependency-install-v1", digest: fingerprint(), presentPaths });
  effects.log(`${label} installed\n`);
};

export const prepareDependencies = (
  decision: DependencyInstall | null | undefined,
  seats: readonly { agent: string; clone: string }[],
  effects: EffectOptions
): void => {
  if (!decision) return;
  const failures: string[] = [];
  for (const { agent, clone } of seats) {
    const label = `Dependencies for ${agent} (${clone})`;
    if (effects.dryRun) {
      effects.changes.push(`install dependencies in ${join(clone, decision.cwd)} if missing or stale`);
      effects.log(`${label} would install if missing or stale\n`);
      continue;
    }
    try { prepareClone(clone, decision, effects, label); }
    catch (error) {
      effects.log(`${label} failed\n`);
      failures.push(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
};
