import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { inspectAgentLifecycleHooks } from "./agentHookSync.js";
import { assertGrokPolicy, grokHome, type GrokHost } from "./agentTrust.js";
import { localConfigGet, trackedLookup, type TrackedLookup } from "./gitExec.js";
import { sha256 } from "./hash.js";
import { CLI_ENTRY_KEY } from "./hookPolicy.js";
import { agentRuntimePaths, assertNoSymlink, isPathInside, PathSafetyError, type IssueRuntimePaths } from "./paths.js";
import { coordCliEntry } from "./githubAuth.js";
import { assertGrokLauncher, GIT_WRAPPER_RELATIVE_PATH, type EffectOptions } from "./setupWorkspace.js";
import { containmentPolicy } from "./shellGuard.js";
import type { AgentConfig } from "./state.js";
import type { ProcessRunner } from "./runLoop.js";

/**
 * The write boundary for a Grok participant (#301).
 *
 * Grok's `--add-dir` grants no write access, so an automated launch selects a
 * project profile that extends `workspace` with exactly two directories: this
 * agent's completion drop and its private responses. Preflight and the launcher
 * share this module, so both apply the same path rules.
 */
const MARKER = "# coord-managed-grok-sandbox-v1 sha256=";
const profilePath = (clone: string): string => join(clone, ".grok", "sandbox.toml");

const canonical = (path: string): string => existsSync(path) ? realpathSync(path) : resolve(path);

/** Unique per workspace, issue and participant, so no other profile can be selected by accident. */
export const grokProfileName = (paths: IssueRuntimePaths, agent: string): string =>
  `coord-issue-${paths.issue}-${agent}-${sha256(`${canonical(paths.coordRoot)}\0${paths.issue}\0${agent}`).slice(0, 10)}`;

/** Everything `extends = "workspace"` lets the agent write besides the two grants. */
const implicitWriteRoots = (clone: string, host: GrokHost): string[] => {
  const home = grokHome(host);
  const temporary = host.tempRoots ?? ["/tmp", "/var/tmp", ...(process.platform === "darwin" ? ["/var/folders"] : []),
    tmpdir(), ...(host.env.TMPDIR ? [host.env.TMPDIR] : [])];
  return [clone, ...(home === null ? [] : [home]), ...temporary].flatMap((path) => [resolve(path), canonical(path)]);
};

/** Coordinator state, peer mailboxes and accepted evidence must sit outside every implicit write root. */
const assertGrokLayout = (paths: IssueRuntimePaths, clone: string, host: GrokHost): void => {
  for (const [label, root] of [["runtime", paths.coordRoot], ["completion mailbox", paths.completesRoot]] as const) {
    for (const writable of implicitWriteRoots(clone, host)) {
      for (const candidate of [resolve(root), canonical(root)]) {
        if (isPathInside(writable, candidate) || isPathInside(candidate, writable)) {
          throw new PathSafetyError(
            `The coordinator ${label} ${root} overlaps ${writable}, which Grok's workspace sandbox can write. ` +
            "Move the coordinator directories outside the clone, the Grok home and temporary directories (coord onboard --coord-runtime, --completes-root)."
          );
        }
      }
    }
  }
};

/** The two directories this participant may write, canonical and without glob syntax. */
const grokGrants = (paths: IssueRuntimePaths, agent: string): string[] => {
  const runtime = agentRuntimePaths(paths, agent);
  return ([[paths.completesRoot, runtime.completeDir], [paths.coordRoot, runtime.responsesDir]] as const).map(([root, path]) => {
    assertNoSymlink(root, path);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new PathSafetyError(`Grok's writable directory ${path} does not exist.`);
    const real = realpathSync(path);
    if (!isPathInside(realpathSync(root), real)) throw new PathSafetyError(`Grok's writable directory ${path} is redirected to ${real}.`);
    if (/[*?[\]{}\p{Cc}]/u.test(real)) {
      throw new PathSafetyError(`Grok's sandbox profile cannot name ${JSON.stringify(real)} literally; use a path without glob or control characters.`);
    }
    return real;
  });
};

const render = (name: string, grants: readonly string[]): string => {
  // JSON string escapes are valid in TOML basic strings; controls were refused above.
  const body = `[profiles.${name}]\nextends = "workspace"\nread_write = [${grants.map((path) => JSON.stringify(path)).join(", ")}]\n`;
  return `${MARKER}${sha256(body)}\n${body}`;
};

/** True only for bytes coord wrote and nobody edited since. */
const isManaged = (text: string): boolean => {
  const end = text.indexOf("\n");
  return text.startsWith(MARKER) && end > 0 && text.slice(MARKER.length, end) === sha256(text.slice(end + 1));
};

/** Refuses anything at the profile path that coord cannot prove it owns. */
const readManagedProfile = (clone: string, tracked: TrackedLookup = trackedLookup(clone)): string | null => {
  const path = profilePath(clone);
  assertNoSymlink(clone, path);
  if (tracked(path)) throw new Error(`Git tracks ${path}. Remove it from the product so coord can prepare Grok's sandbox, then retry.`);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  const text = stat.isFile() ? readFileSync(path, "utf8") : "";
  if (!isManaged(text)) throw new Error(`${path} was not written by coord, or was edited. Move it aside, then retry.`);
  return text;
};

/** Called by the launcher only. Returns the profile name to select. */
export const prepareGrokProfile = (input: { paths: IssueRuntimePaths; agent: string; clone: string; host: GrokHost }): string => {
  const { paths, agent, clone } = input;
  assertGrokLayout(paths, clone, input.host);
  const name = grokProfileName(paths, agent);
  const text = render(name, grokGrants(paths, agent));
  const existing = readManagedProfile(clone);
  if (existing === text) return name;
  const path = profilePath(clone);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existing === null) writeFileSync(path, text, { flag: "wx", mode: 0o600 });
  else {
    // Created before the cleanup applies, so only this call's own file is ever removed.
    const staged = `${path}.${randomUUID()}.tmp`;
    writeFileSync(staged, text, { flag: "wx", mode: 0o600 });
    try {
      renameSync(staged, path);
    } finally { rmSync(staged, { force: true }); }
  }
  return name;
};

/** Returns the path when something coord does not own was left in place. */
export const removeGrokProfile = (clone: string, options: EffectOptions, tracked?: TrackedLookup): string | null => {
  const path = profilePath(clone);
  try {
    if (readManagedProfile(clone, tracked) === null) return null;
  } catch { return path; }
  options.changes.push(`remove Grok sandbox profile from ${clone}`);
  options.log(`${options.dryRun ? "would remove" : "removed"} Grok sandbox profile ${path}\n`);
  if (!options.dryRun) {
    rmSync(path);
    for (const dir of [join(dirname(path), "hooks"), dirname(path)]) {
      try { rmdirSync(dir); } catch { /* Missing, or holds the owner's files. */ }
    }
  }
  return null;
};

/** Read-only checks shared by startup, repair and the launcher. */
export const assertGrokLaunchReady = (input: { paths: IssueRuntimePaths; agent: AgentConfig; host: GrokHost }): void => {
  const clone = resolve(input.agent.root);
  const tracked = trackedLookup(clone);
  assertGrokLauncher(clone, join(clone, input.agent.launcher), tracked);
  const name = grokProfileName(input.paths, input.agent.id);
  assertGrokPolicy({ clone, profile: name, host: input.host });
  const repair = "Repair the clone with coord install, then run coord <issue>.";
  const guard = inspectAgentLifecycleHooks({ clone, agent: input.agent.id, cliEntry: localConfigGet(clone, CLI_ENTRY_KEY) ?? coordCliEntry(), tracked });
  if (guard.kind === "tracked") throw new Error(`Git tracks ${guard.path}, so coord cannot install Grok's Git guard. Remove it from the product. ${repair}`);
  if (guard.kind !== "current" || containmentPolicy(clone, input.agent.id, tracked) === null) {
    throw new Error(`Grok's Git guard is missing, disabled or changed in ${clone}. ${repair}`);
  }
  // The guard runs this file to decide; without it, every Git command would be allowed.
  const policy = join(clone, GIT_WRAPPER_RELATIVE_PATH);
  try { accessSync(policy, constants.X_OK); } catch {
    throw new Error(`Grok's Git guard cannot run ${policy}: it is not executable. ${repair}`);
  }
  assertGrokLayout(input.paths, clone, input.host);
  // The first check of a fresh start runs before the runtime exists.
  if (existsSync(input.paths.issueRoot)) grokGrants(input.paths, input.agent.id);
  readManagedProfile(clone, tracked);
};

/** Three names, two five-second probes each, found before and after the product Node pin. */
const GROK_CHECK_TIMEOUT_MS = 45_000;

/** Verify the host through the launcher's own discovery, without starting a session. */
export const checkGrokHost = async (root: string, runner: ProcessRunner, env?: NodeJS.ProcessEnv): Promise<string> => {
  const library = resolve(dirname(coordCliEntry()), "..", "scripts/lib/launcher.sh");
  const script = 'set -euo pipefail\n. "$1"\nlauncher_environment "$2" "$3" "$(dirname "$1")/node-runtime.sh" >/dev/null\nprintf "%s\\n" "$coord_grok_version"';
  let detail: string;
  try {
    const result = await runner(["bash", "-c", script, "coord-agent-maintenance", library, "grok", "grok", "preflight"], root,
      { timeoutMs: GROK_CHECK_TIMEOUT_MS, ...(env === undefined ? {} : { env }) });
    const version = result.stdout.trim();
    if (result.exitCode === 0 && version !== "" && !/[\r\n]/.test(version)) return version;
    detail = result.stderr.trim() || `probe exited ${result.exitCode} without one version line`;
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  throw new Error(`Grok compatibility check failed.\n${detail}\nInstall Grok Build 2.x, or run grok update if it is installed, then retry.`);
};
