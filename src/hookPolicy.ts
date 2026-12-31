import { installContext } from "./dependencyInstall.js";
import { NodePinError, verificationEnvironment } from "./verificationEnvironment.js";
import { NO_CHECKS } from "./projectChecks.js";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, resolve } from "node:path";
import { git, localConfigGet } from "./gitExec.js";
import { agentRuntimePaths, assertNoSymlink, containedPath, issueRuntimePaths } from "./paths.js";
import { parseAction } from "./action.js";
import { sha256 } from "./hash.js";
import {
  readConfig,
  readCursorsState,
  readHookSeatSnapshot,
  readStartState,
  type CheckCommand,
  type CoordinatorConfig,
  type StartState,
  type VerifyConfig,
  type VerifyPhase
} from "./state.js";
import { isProductWorkStep } from "./steps.js";
import { workspaceLocationFromConfig } from "./workspace.js";
import { inspectOutgoingChanges, isCoordinationEvidencePath, selectVerification, type ChangeInput } from "./changeClassification.js";
import { verificationMeasurement, type VerificationMeasurement } from "./verificationLog.js";

/**
 * The bridge between the shell hook bodies and the workspace config.
 *
 * The hooks used to decide what to run by sniffing for `package.json`, a
 * lockfile, and a script *name*, which silently ran nothing at all on a Rust or
 * Go product — a guard that is skipped reports success. Now every hook body
 * asks this module, which reads argument vectors the project declared, and
 * which fails closed when the project declared nothing.
 *
 * Parsing JSON here rather than in bash is the point: one parser, covered by
 * `pnpm check`, shared with `coord start`, so the hooks and the driver cannot
 * disagree about what a workspace config means.
 */

export const WORKSPACE_CONFIG_KEY = "coord.workspaceConfig";
export const INSTALL_ROOT_KEY = "coord.installRoot";
export const CLI_ENTRY_KEY = "coord.cliEntry";

export class HookPolicyError extends Error {
  override readonly name = "HookPolicyError";
}

export type ResolvedWorkspace = { configPath: string; config: CoordinatorConfig };

/** Locate and parse the workspace config a clone was installed against. */
export const resolveWorkspaceConfig = (clone: string): ResolvedWorkspace => {
  const configPath = localConfigGet(clone, WORKSPACE_CONFIG_KEY);
  if (configPath === null) {
    throw new HookPolicyError(
      `This clone has no local ${WORKSPACE_CONFIG_KEY}, so the project's declared verification cannot be located.\n` +
        "  Coordination hooks are present here, so this is an agent clone and must not commit without running the project's declared checks.\n" +
        "  Fix: coord install --product <product> --coord-runtime <runtime> --agents <agents>"
    );
  }
  if (!isAbsolute(configPath)) {
    throw new HookPolicyError(`${WORKSPACE_CONFIG_KEY} must be an absolute path; got '${configPath}'.`);
  }
  if (!existsSync(configPath)) {
    throw new HookPolicyError(
      `${WORKSPACE_CONFIG_KEY} points at '${configPath}', which does not exist.\n` +
        "  The owner runtime was moved or removed. Fix: coord install … or coord uninstall … for this clone."
    );
  }
  return { configPath, config: readConfig(configPath) };
};

/**
 * Commands for one hook phase.
 *
 * An absent `verify` is an error, not a skip: a project with no local checks
 * must say so with explicit empty arrays, so that "nothing runs here" is a
 * recorded decision rather than an accident of file layout. This governs agent
 * clones only — a human clone has no coordination hooks and never reaches here.
 */
export const verifyCommands = (config: CoordinatorConfig, phase: VerifyPhase): readonly CheckCommand[] => {
  if (config.verify === undefined) {
    throw new HookPolicyError(
      "The workspace config declares no `verify`, so this clone cannot know how to check the project.\n" +
        "  Declare argument vectors, for example:\n" +
        '    "verify": { "precommit": [{ "name": "test", "argv": ["go", "test", "./..."] }], "prepush": [] }\n' +
        '  To opt out deliberately, declare both lists empty: "verify": { "precommit": [], "prepush": [] }'
    );
  }
  return config.verify[phase];
};

const isExecutableFile = (path: string): boolean => {
  try {
    const stats = statSync(path);
    return stats.isFile() && (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

/**
 * Resolve a declared command exactly as the hook will spawn it: with the clone
 * as the working directory, and requiring an executable file.
 *
 * Checking mere existence against the caller's own directory reported a
 * relative `./scripts/check.sh` as missing when run from the runtime, and
 * accepted a directory or a non-executable file that the first hook then failed
 * to spawn.
 */
export const resolvesExecutable = (command: string, cwd: string, env: NodeJS.ProcessEnv): boolean => {
  if (command.includes("/")) return isExecutableFile(resolve(cwd, command));
  const entries = (env.PATH ?? "").split(delimiter).filter((entry) => entry !== "");
  return entries.some((entry) => isExecutableFile(resolve(cwd, entry, command)));
};

/**
 * Which declared `argv[0]` values cannot be resolved right now, checked against
 * the clone the hooks will run in.
 */
export const unresolvableCommands = (config: CoordinatorConfig, cwd: string): string[] => {
  const commands: CoordinatorConfig["checks"] = [
    ...(config.verify?.precommit ?? []),
    ...(config.verify?.prepush ?? []),
    ...(config.documentation?.verify.precommit ?? []),
    ...(config.documentation?.verify.prepush ?? []),
    ...(config.documentation?.checks ?? []),
    ...(config.verification?.coordinated?.precommit ?? []),
    ...(config.verification?.coordinated?.prepush ?? []),
    ...(config.verification?.candidate?.checks ?? []),
    ...config.checks
  ];
  const install = config.dependencyInstall;
  if (install && !config.checks.some(check => check.installCwd === install.cwd &&
      JSON.stringify(check.argv) === JSON.stringify(install.argv))) {
    commands.push({ name: "install", argv: install.argv, installCwd: install.cwd });
  }
  const missing = new Set<string>();
  if (!commands.length) return [];
  let env = process.env;
  try { if (commands.some(command => !command.installCwd)) env = verificationEnvironment(cwd).env; }
  catch (error) {
    missing.add(error instanceof NodePinError ? error.requirement : "node (unreadable project toolchain)");
  }
  for (const command of commands) {
    const executable = command.argv[0] as string;
    try {
      const context = command.installCwd ? installContext(cwd, command.installCwd) : { cwd, env };
      if (!resolvesExecutable(executable, context.cwd, context.env)) missing.add(executable);
    } catch (error) {
      missing.add(error instanceof NodePinError ? error.requirement : `${executable} (${String(error)})`);
    }
  }
  return [...missing].sort();
};

export type HookBinding = { bound: true; issue: number; ownerHooks?: Pick<StartState, "postComplete" | "productRoot" | "configPath">; commands: VerifyConfig; kind?: "frozen" | "coordinated"; policy?: Pick<CoordinatorConfig, "checks" | "verification" | "documentation" | "workflowCriticalFiles" | "workflowCriticalPrefixes"> } | { bound: false; reason: string };

/**
 * Coordinated hook lists apply only to a provably active coordinator run for
 * this exact clone: the committed or single pushed branch is this agent's
 * issue branch, that issue's frozen policy is coordinator mode, the run is
 * neither completed nor abandoned, and the agent is still on the roster. Any
 * other answer, including unreadable runtime state, keeps the local lists.
 */
type SeatGateState = {
  active: boolean;
  cursor: {
    stepId: ReturnType<typeof readHookSeatSnapshot>["stepId"];
    actionId: string | null;
    actionDigest: string | null;
    submissionMode: "git" | "response" | null;
  } | null;
};

/**
 * Resolve active membership and current action metadata for Git hooks.
 * Non-sandboxed callers read cursors.json directly; sandboxed Copilot hooks
 * (where cursors.json is hidden) read the coordinator-owned per-seat snapshot
 * and fail closed if that seat evidence is missing or stale.
 */
const errorCodeOf = (error: unknown): string | undefined => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === "object"; depth += 1) {
    if ("code" in current && typeof (current as { code?: unknown }).code === "string") {
      return (current as { code: string }).code;
    }
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return undefined;
};

const resolveSeatGateState = (
  paths: ReturnType<typeof issueRuntimePaths>,
  start: StartState,
  agent: string,
  clone: string
): SeatGateState => {
  try {
    const cursors = readCursorsState(paths);
    const cursor = cursors.agents[agent];
    return {
      active: !cursors.completed && !cursors.abandoned && cursors.activeRoster.includes(agent),
      cursor: cursor === undefined ? null : {
        stepId: cursor.stepId,
        actionId: cursor.actionId,
        actionDigest: cursor.actionDigest,
        submissionMode: cursor.submissionMode
      }
    };
  } catch (error) {
    const code = errorCodeOf(error);
    if (agent !== "copilot" || (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM")) throw error;
    const expectedClone = start.agents.find((entry) => entry.id === agent && resolve(dirname(start.configPath), entry.root) === resolve(clone));
    if (expectedClone === undefined) throw error;
    let seat: ReturnType<typeof readHookSeatSnapshot>;
    try {
      seat = readHookSeatSnapshot(paths, agent);
    } catch (seatError) {
      throw new HookPolicyError(
        `HOOK BLOCKED: Copilot seat state is unavailable (${seatError instanceof Error ? seatError.message : String(seatError)}); ` +
          "cannot verify frozen issue policy or required artifact."
      );
    }
    if (
      seat.issue !== start.issue ||
      seat.issueSessionId !== start.issueSessionId ||
      seat.agent !== agent ||
      resolve(seat.clone) !== resolve(clone)
    ) {
      throw new HookPolicyError(
        `HOOK BLOCKED: Copilot seat state does not match issue ${start.issue} (${start.issueSessionId}) for ${clone}.`
      );
    }
    return {
      active: seat.active,
      cursor: {
        stepId: seat.stepId,
        actionId: seat.actionId,
        actionDigest: seat.actionDigest,
        submissionMode: seat.submissionMode
      }
    };
  }
};

export const resolveHookBinding = (input: {
  clone: string;
  configPath: string;
  phase: VerifyPhase;
  /** Pre-push ref lines exactly as Git supplied them on stdin. */
  refs?: string;
}): HookBinding => {
  try {
    let branch: string;
    if (input.phase === "precommit") {
      const head = git(input.clone, "symbolic-ref", "--quiet", "--short", "HEAD");
      if (head.exitCode !== 0) return { bound: false, reason: "detached HEAD" };
      branch = head.stdout.trim();
    } else {
      const lines = (input.refs ?? "").split("\n").filter((line) => line.trim() !== "");
      if (lines.length !== 1) return { bound: false, reason: lines.length === 0 ? "no outgoing ref" : "multi-ref push" };
      const remoteRef = lines[0]!.trim().split(/\s+/)[2] ?? "";
      if (!remoteRef.startsWith("refs/heads/")) return { bound: false, reason: "outgoing ref is not a branch" };
      branch = remoteRef.slice("refs/heads/".length);
    }
    const agent = localConfigGet(input.clone, "consensus.agentId");
    const match = /^issue-([1-9][0-9]*)\/([a-z0-9-]+)$/.exec(branch);
    if (match === null || agent === null || match[2] !== agent) return { bound: false, reason: `branch ${branch} is not this agent's issue branch` };
    const issue = Number(match[1]);
    const paths = issueRuntimePaths(workspaceLocationFromConfig(input.configPath).workspaceRoot, issue);
    const start = readStartState(paths);
    if (!start.agents.some((entry) => entry.id === agent && resolve(dirname(start.configPath), entry.root) === resolve(input.clone))) {
      return { bound: false, reason: `issue ${issue} does not run this clone` };
    }
    const seat = resolveSeatGateState(paths, start, agent, input.clone);
    const coordinated = start.verification?.mode === "coordinator" ? start.verification.coordinated : start.verify;
    if (coordinated === undefined) return { bound: false, reason: `issue ${issue} is not in coordinator verification mode` };
    if (!seat.active) return { bound: false, reason: `issue ${issue} is no longer active for ${agent}` };
    return { bound: true, issue, ownerHooks: { postComplete: start.postComplete, productRoot: start.productRoot, configPath: start.configPath },
      commands: coordinated, kind: start.verification?.mode === "coordinator" ? "coordinated" : "frozen",
      policy: { checks: start.checks, verification: start.verification, documentation: start.documentation,
        workflowCriticalFiles: start.workflowCriticalFiles ?? [], workflowCriticalPrefixes: start.workflowCriticalPrefixes ?? [] } };
  } catch (error) {
    if (error instanceof HookPolicyError) throw error;
    return { bound: false, reason: `runtime state unavailable (${error instanceof Error ? error.message.split("\n")[0] : String(error)})` };
  }
};

export type VerifyRunResult = { ok: true } | { ok: false; failed: CheckCommand; exitCode: number };

/** Check publication, not product commits: a readiness signal names an already
 * committed product pin. This guard is independent of verification ownership. */
export const assertRequiredArtifact = (input: { clone: string; configPath: string; refs: string }): void => {
  const agent = localConfigGet(input.clone, "consensus.agentId");
  if (agent === null) return; // The existing identity gate handles uninstalled clones.
  for (const line of input.refs.split("\n").filter((line) => line.trim() !== "")) {
    const fields = line.trim().split(/\s+/);
    const [, tip, remoteRef] = fields;
    const branch = /^refs\/heads\/issue-([1-9][0-9]*)\/([a-z0-9-]+)$/.exec(remoteRef ?? "");
    if (branch === null || branch[2] !== agent || tip === "0".repeat(40)) continue;
    const paths = issueRuntimePaths(workspaceLocationFromConfig(input.configPath).workspaceRoot, Number(branch[1]));
    let start: ReturnType<typeof readStartState>;
    let seat: SeatGateState;
    try {
      start = readStartState(paths);
      if (!start.agents.some((entry) => entry.id === agent && resolve(dirname(start.configPath), entry.root) === resolve(input.clone))) continue;
      seat = resolveSeatGateState(paths, start, agent, input.clone);
    } catch (error) {
      if (error instanceof HookPolicyError) throw error;
      // Without a readable run, retain the hook's existing local verification.
      // Once an action is established below, inspection failures still refuse.
      continue;
    }
    if (!seat.active) continue;
    const cursor = seat.cursor;
    if (cursor?.actionId == null || cursor.submissionMode === "response") continue;
    const fail: (message: string) => never = (message) => {
      throw new HookPolicyError(`HOOK BLOCKED: action ${cursor.actionId}: ${message}. ` +
        "Commit the required artifact, push successfully, then write complete with that pushed SHA.");
    };
    try {
      if (fields.length !== 4 || !/^[0-9a-f]{40}$/.test(tip ?? "")) fail("invalid outgoing commit");
      const raw = readFileSync(agentRuntimePaths(paths, agent).action, "utf8");
      const action = parseAction(raw);
      if (action.agent !== agent || action.actionId !== cursor.actionId ||
        (cursor.actionDigest !== null && sha256(raw) !== cursor.actionDigest)) fail("current action identity/digest mismatch");
      if (action.submissionMode !== "git") fail("current Git action has response-mode instructions");
      const required = action.requiredPath;
      const inspect = (...args: string[]): string => {
        const result = git(input.clone, "--literal-pathspecs", ...args);
        if (result.exitCode !== 0) fail(`cannot inspect required artifact ${required}: ${result.stderr.trim()}`);
        return result.stdout;
      };
      const path = containedPath(input.clone, required);
      assertNoSymlink(input.clone, path);
      let file;
      try { file = lstatSync(path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const tree = inspect("ls-tree", "-z", tip!, "--", required);
      const index = inspect("ls-files", "--stage", "-z", "--", required);
      if (tree === "" && index === "" && file === undefined &&
        cursor.stepId !== null && isProductWorkStep(cursor.stepId)) {
        const changes = inspectOutgoingChanges(input.clone, line,
          localConfigGet(input.clone, "consensus.remoteName") ?? "origin",
          localConfigGet(input.clone, "consensus.sharedBranch") ?? "main");
        if (changes.changes?.some((change) => change.paths.some((path) => !isCoordinationEvidencePath(path.toString("utf8"))))) continue;
      }
      const committed = /^(100644|100755) blob ([0-9a-f]{40})\t[^\0]+\0$/.exec(tree);
      const staged = /^(100644|100755) ([0-9a-f]{40}) 0\t[^\0]+\0$/.exec(index);
      if (committed === null) fail(`required artifact ${required} is missing or not a regular blob in pushed commit ${tip}`);
      if (staged === null || staged[1] !== committed[1] || staged[2] !== committed[2] ||
        inspect("ls-tree", "-z", "HEAD", "--", required) !== tree) {
        fail(`required artifact ${required} is untracked, unmerged, staged but uncommitted, or differs from pushed commit ${tip}`);
      }
      if (!file?.isFile()) fail(`required artifact ${required} is missing from the working tree or not a regular file`);
      const hash = inspect("hash-object", `--path=${required}`, "--", required).trim();
      if (hash !== committed[2] || (localConfigGet(input.clone, "core.filemode") !== "false" &&
        ((file.mode & 0o111) !== 0) !== (committed[1] === "100755"))) {
        fail(`required artifact ${required} has uncommitted working-tree changes`);
      }
    } catch (error) {
      if (error instanceof HookPolicyError) throw error;
      fail(`cannot validate the current required artifact: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
};

export type VerifyRunner = (command: CheckCommand, cwd: string, env?: NodeJS.ProcessEnv) => number;

const inheritRunner: VerifyRunner = (command, cwd, env) => {
  const [executable, ...args] = command.argv;
  const result = spawnSync(executable as string, args, { cwd, stdio: "inherit", env });
  if (result.error !== undefined) {
    throw new HookPolicyError(
      `Declared verify command '${command.name}' could not run: ${result.error.message}.\n` +
        `  argv: ${command.argv.join(" ")}\n` +
        "  Fix the declaration in the workspace config, or install the tool it names."
    );
  }
  return result.status ?? 1;
};

/** Run one phase's declared commands in order, stopping at the first failure. */
export const runVerifyPhase = (input: {
  clone: string;
  config: CoordinatorConfig;
  phase: VerifyPhase;
  log: (message: string) => void;
  runner?: VerifyRunner;
  changes?: ChangeInput;
  record?: (measurement: VerificationMeasurement) => void;
  /** Coordinated lists from a bound, active coordinator run (see resolveHookBinding). */
  bound?: VerifyConfig;
}): VerifyRunResult => {
  const runner = input.runner ?? inheritRunner;
  const selected = selectVerification(input.changes ?? { changes: null, identity: "unknown" }, input.config, input.phase,
    // The evidence exemption does not require a product verification declaration.
    input.bound?.[input.phase] ?? input.config.verify?.[input.phase] ?? []);
  if (selected.kind === "product" && input.bound === undefined) verifyCommands(input.config, input.phase);
  const { commands } = selected;
  const record = (command: CheckCommand | null, startedAt: string, exitCode: number, error?: string) => {
    input.record?.(verificationMeasurement({ trigger: "hook", phase: input.phase,
      inputIdentity: selected.inputIdentity, classification: selected.kind, reason: selected.reason,
      command, startedAt, completedAt: new Date().toISOString(), exitCode,
      skipReason: command === null ? selected.kind === "coordination" ? "coordination evidence only" : "explicit empty profile" : null,
      ...(error === undefined ? {} : { error }) }));
  };
  if (commands.length === 0) {
    if (selected.kind === "product") input.log(`${NO_CHECKS}\n`);
    input.log(`coord ${input.phase}: skipping declared checks — ${selected.reason} (no commands).\n`);
    record(null, new Date().toISOString(), 0);
    return { ok: true };
  }
  let env: NodeJS.ProcessEnv;
  try { env = verificationEnvironment(input.clone).env; }
  catch (error) { throw new HookPolicyError(error instanceof Error ? error.message : String(error)); }
  for (const command of commands) {
    input.log(`coord ${input.phase}: ${command.name} — ${command.argv.join(" ")}\n`);
    const startedAt = new Date().toISOString();
    let exitCode: number;
    try { exitCode = runner(command, input.clone, env); }
    catch (error) {
      record(command, startedAt, 1, String(error));
      throw error;
    }
    record(command, startedAt, exitCode);
    if (exitCode !== 0) return { ok: false, failed: command, exitCode };
  }
  return { ok: true };
};

/**
 * Legacy hook-scope wire format, retained for already-installed hook bodies.
 * Current hooks use selectVerification; do not reintroduce this older filter.
 */
export const renderHookScope = (config: CoordinatorConfig): string => {
  const lines = [
    ...config.workflowCriticalPrefixes.map((prefix) => `prefix\t${prefix}`),
    ...config.workflowCriticalFiles.map((file) => `file\t${file}`)
  ];
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
};
