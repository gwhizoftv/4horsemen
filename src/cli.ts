import { activateCheckAdditions, persistCheckAdditions } from "./checkAmendments.js";
import { prepareDependencies } from "./dependencyInstall.js";
import { chooseProjectChecks, NO_CHECKS } from "./projectChecks.js";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readAction } from "./action.js";
import { guardVendorSchema, handleAgentEvent, lifecycleVendorSchema } from "./agentEvent.js";
import type { GrokHost } from "./agentTrust.js";
import { assertGrokLaunchReady, checkGrokHost, prepareGrokProfile } from "./grokSandbox.js";
import { guardShellRequest, recordContainmentProbe, shellGuardResponse } from "./shellGuard.js";
import { buildAnalytics, finalReviewForRun, renderAnalytics, renderElections, renderFinalReviews, type FinalReviewAnalytics } from "./analytics.js";
import { electionRows, type ElectionRow } from "./electionAnalytics.js";
import { initializeAgentLifecycle, readAgentLifecycle } from "./agentLifecycle.js";
import { doctor, renderDoctorReport } from "./doctor.js";
import { fetchGitHubDefaultBranch, fetchGitHubIssue, githubRepositoryFromOrigin, renderGitHubIssueSnapshot } from "./githubIssue.js";
import {
  coordCliEntry,
  gitCredentialArgs,
  gitCredentialResponse,
  GITHUB_ACCOUNT_KEY,
  GITHUB_HOST,
  githubLoginSchema,
  readGitHubAccounts,
  resolveGitHubToken,
  verifyGitHubAccess,
  withGitHubAccount,
  withoutAmbientTokens,
  type GitHubAccess,
  type GitHubProfile
} from "./githubAuth.js";
import { agentLabel, cloneGitHubWiringProblem, postCompleteCwd, postCompleteProductRoot, runsGrokLauncher, effectOptions, settingsForOrigin } from "./setupWorkspace.js";
import { sha256 } from "./hash.js";
import { assertRequiredArtifact, renderHookScope, resolveHookBinding, resolveWorkspaceConfig, runVerifyPhase, WORKSPACE_CONFIG_KEY } from "./hookPolicy.js";
import { inspectOutgoingChanges, inspectStagedChanges } from "./changeClassification.js";
import { hookVerificationRecorder } from "./verificationLog.js";
import { DEFAULT_AGENTS, install, onboard, packageVersion, savedGitHubAccount, readPreviousConfig, readDeclaration, uninstall } from "./install.js";
import { viewerCommand, viewerControl, xtermReport } from "./xtermOwnerUi.js";
import {
  acquireCoordinatorClaim,
  CLAIM_HANDOVER_ENV,
  CONTROL_PANE_ENV,
  inspectIssueClaims,
  openCoordinatorLogFollower,
  openCoordinatorLogWriter,
  readCoordinatorLog,
  tailCoordinatorLogLines,
  type ClaimDeps,
  type ClaimHandle,
  type CoordinatorLogWriter
} from "./coordinatorRunner.js";
import { REMOTE_LINK_PREFIX, remoteUsage, runRemoteCommand, type RemoteOptions } from "./remote.js";
import { missingNodePins } from "./verificationEnvironment.js";
import { closeDarwinTerminalWindows, ownerTerminalTitlesToClose } from "./tmux.js";
import type { TerminalProfileHost } from "./terminalProfiles.js";
import { BareMirror } from "./mirror.js";
import { localConfigGet, worktreeRoot } from "./gitExec.js";
import { makeAgentClonesBaseReady, makeManualClonesBaseReady, prepareAgentIssueBranches, type CloneBaseReadyResult } from "./prepareAgentBranch.js";
import {
  agentRuntimePaths,
  assertNoSymlink,
  containedPath,
  createIssueRuntime,
  defaultCompletesRoot,
  issueRuntimePaths,
  PathSafetyError,
  removeIssueMailbox,
  resolveSafeCompletesRoot,
  resolveSafeCoordRoot,
  type IssueRuntimePaths
} from "./paths.js";
import { gitShaSchema } from "./protocol.js";
import {
  CoordinatorRunLoop,
  runArgv,
  type ProcessRunner
} from "./runLoop.js";
import {
  agentSeat,
  appendJournal,
  atomicWriteJson,
  cursorsStateSchema,
  initializeOperationalState, ownerUiKindSchema, resolveOwnerUi, type OwnerUiKind, type ViewerSettings,
  isGrokSeat,
  mutateCursorsState,
  savedAgentId,
  readAnalyticsRuntime,
  UnfinishedLegacyRun,
  readConfig,
  readCursorsState,
  readStartState,
  readStartStateHeader,
  replaceCursor,
  verifyPhaseSchema,
  type CoordinatorConfig,
  type CursorsState
} from "./state.js";
import { type WorkflowProfile } from "./steps.js";
import { applyOwnerAnswer, clearAgentLocalWork, dropOwnerAgent, invalidateUnpublishedBatches,
  queueOwnerGuidance, setOwnerPause, skipFinalReview } from "./ownerControls.js";
import { startInteractiveSession, type InteractiveSession, type TerminalInput, type TerminalOutput } from "./interactive.js";
import {
  defaultTerminalBackend,
  darwinTitlesToClose,
  resolveAgentLauncher,
  terminalWorkspace, issueTerminalWorkspace,
  type LaunchCheckItem,
  type TerminalAdapter,
  type TerminalBackend,
  type OpenOwnerAgentClientsResult
} from "./terminal.js";
import {
  listIssueNumbersInWorkspace,
  OWNER_WORKSPACE_CONFIG_KEY, flatConfigPath, resolveWorkspaceLocation,
  resolveWorkspaceFromProduct,
  resolveWorkspaceFromWorktree,
  workspaceLocationFromConfig,
  type WorkspaceLocation
} from "./workspace.js";
import { issueCommand, renderIssueReport } from "./issueReport.js";
import { shellQuote } from "./agentHookSync.js";
import { wipeIssue } from "./wipeIssue.js";

export type CliIo = {
  stdout: (message: string) => void;
  stderr: (message: string) => void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdin: () => string;
};

export type CliRunLoop = {
  initializeEffects(): Promise<void>;
  runTick(): Promise<CursorsState>;
  run(signal?: AbortSignal): Promise<void>;
  reminders?(): readonly { label: string; request(): string }[];
  reportStartup?(): Promise<void>;
  restoreTerminals?(options?: { openViews?: boolean }): Promise<void>;
};

export type CliDependencies = {
  io?: Partial<CliIo>;
  terminalBackend?: TerminalBackend;
  terminalProfileHost?: TerminalProfileHost | null;
  terminal?: { input: TerminalInput; output: TerminalOutput };
  processRunner?: ProcessRunner;
  /** Test/embedding override for coordinator claim liveness and retries. */
  claimDeps?: ClaimDeps;
  /** Test/embedding override for detach SIGTERM wait duration (default 30s). */
  detachTimeoutMs?: number;
  /** Test/embedding override for sending signals to a live coordinator pid. */
  signalProcess?: (pid: number, signal: NodeJS.Signals) => void;
  /** Test/embedding override for `coord remote`. */
  remoteOptions?: Partial<Omit<RemoteOptions, "io">>;
  /** Test/embedding override for user-global vendor settings. */
  home?: string | null;
  /** Test override for the temporary directories Grok's sandbox leaves writable. */
  grokTempRoots?: readonly string[];
  makeRunLoop?: (paths: IssueRuntimePaths, options?: { openViewsOnRestore?: boolean }) => CliRunLoop;
  startEffects?: (input: {
    paths: IssueRuntimePaths;
    issue: number;
    origin: string;
    githubAccount: string | null;
    githubProfile?: GitHubProfile;
    agents: CoordinatorConfig["agents"];
    openViews?: boolean;
    log?: (message: string) => void;
    warn?: (message: string) => void;
  }) => Promise<{ cleanup: () => Promise<void> }>;
  /** Test/embedding override for owner-driven manual launch. */
  manualUi?: (input: {
    tmuxNamespace: string | null;
    terminalGroup: string;
    root: string;
    settings: ViewerSettings;
    agents: CoordinatorConfig["agents"];
    log?: (message: string) => void;
  }) => Promise<OpenOwnerAgentClientsResult>;
  /** Test/embedding override for session liveness probes. */
  sessionExists?: (sessionName: string) => Promise<boolean>;
  /** Test/embedding override for an owner yes/no question; the default answers no without a TTY. */
  confirm?: (question: string) => Promise<boolean>;
  /** Test/embedding override for an owner menu choice; the default returns null without a TTY. */
  choose?: (question: string, choices: readonly string[]) => Promise<string | null>;
  ask?: (question: string) => Promise<string | null>;
  /** Test/embedding override for an owner-attended command sharing this terminal (gh auth login). */
  interactive?: (argv: readonly string[], cwd: string) => Promise<number>;
};

/** Upper bound for one lifecycle hook or status-line payload. */
const AGENT_EVENT_MAX_BYTES = 1024 * 1024;

const defaultIo: CliIo = {
  stdout: (message) => process.stdout.write(message),
  stderr: (message) => process.stderr.write(message),
  env: process.env,
  cwd: process.cwd(),
  stdin: () => readFileSync(0, "utf8")
};

type ParsedArgs = { positionals: string[]; flags: Map<string, string> };

const coordinatorSourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const agentExecutables = new Map([
  ["codex", { executable: "codex", update: true }],
  ["claude", { executable: "claude", update: true }],
  ["antigravity", { executable: "agy", update: true }],
  ["muse", { executable: "muse", update: false }],
  ["opencode", { executable: "opencode", update: false }]
]);
const AGENT_UPDATE_TIMEOUT_MS = 180_000;
const AGENT_VERSION_TIMEOUT_MS = 5_000;
const launcherLibrary = resolve(coordinatorSourceRoot, "scripts/lib/launcher.sh");
const maintenanceSetup = 'set -euo pipefail\n. "$1"\nlauncher_environment "$2" "$3" "$(dirname "$1")/node-runtime.sh" >/dev/null\n' +
  'if [[ -n "$coord_agent_node" ]]; then export PATH="$(dirname "$coord_agent_node"):$PATH"; fi\n';

/** Fresh-start only: share the launcher's Node/PATH setup, without starting a pane. */
const updateAgentVersions = async (
  agents: CoordinatorConfig["agents"], runner: ProcessRunner, io: CliIo
): Promise<Record<string, string | null>> => {
  const versions: Record<string, string | null> = {};
  const warn = (id: string, step: string, detail: string): void => {
    const summary = detail.trim().split(/\r?\n/).find((line) => line.trim() !== "")?.slice(0, 500) ?? "unknown error";
    io.stderr(`WARNING: ${id} ${step}: ${summary}; continuing with the installed version.\n`);
  };
  const run = async (
    agent: CoordinatorConfig["agents"][number], step: "update" | "--version"
  ) => {
    try {
      const result = await runner([
        "bash", "-c", maintenanceSetup + 'shift 3\nexec "${coord_agent_cmd[@]}" "$@"',
        "coord-agent-maintenance", launcherLibrary, agent.id, agentExecutables.get(agent.id)!.executable, step
      ], agent.root, { timeoutMs: step === "update" ? AGENT_UPDATE_TIMEOUT_MS : AGENT_VERSION_TIMEOUT_MS, env: io.env });
      if (result.exitCode === 0) return result;
      warn(agent.id, step, result.stderr || result.stdout || `exit ${result.exitCode}`);
    } catch (error) {
      warn(agent.id, step, error instanceof Error ? error.message : String(error));
    }
    return null;
  };
  // Finish every updater before collecting versions or launching any agent.
  for (const agent of agents) {
    versions[agent.id] = null;
    // One host serves every Grok session and the owner's own Cursor or Grok use.
    if (isGrokSeat(agent.id)) {
      io.stdout(`${agent.id}: skipping automatic update of the shared Grok host; recording the installed version.\n`);
      continue;
    }
    const maintenance = agentExecutables.get(agent.id);
    if (maintenance === undefined) {
      warn(agent.id, "update skipped", "no known vendor command");
      continue;
    }
    if (!maintenance.update) {
      io.stdout(`${agent.id}: skipping automatic update; recording the installed version.\n`);
      continue;
    }
    io.stdout(`Updating ${agent.id} (timeout ${AGENT_UPDATE_TIMEOUT_MS / 1_000}s)...\n`);
    await run(agent, "update");
  }
  for (const agent of agents) {
    if (isGrokSeat(agent.id)) {
      // Preparing the branch may have changed the product Node pin since preflight.
      versions[agent.id] = await checkGrokHost(agent.root, runner, io.env);
    } else if (agentExecutables.has(agent.id)) {
      const result = await run(agent, "--version");
      const version = result?.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
      if (result !== null && version === null) warn(agent.id, "--version", "empty version output");
      versions[agent.id] = version;
    }
    io.stdout(`Agent ${agent.id} version: ${versions[agent.id] ?? "unknown"}\n`);
  }
  return versions;
};

const parseArgs = (args: readonly string[], booleans: readonly string[] = [], analyticsRoots?: string[]): ParsedArgs => {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument === "-v" || argument === "--verbose") {
      if (flags.has("verbose")) throw new Error(`Invalid or duplicate option ${argument}.`);
      flags.set("verbose", "true");
      continue;
    }
    if (!argument.startsWith("--")) {
      positionals.push(argument);
      continue;
    }
    const name = argument.slice(2);
    const collectRoot = analyticsRoots && name === "coord-runtime";
    if (name === "" || (flags.has(name) && !collectRoot)) throw new Error(`Invalid or duplicate option ${argument}.`);
    if (booleans.includes(name)) {
      flags.set(name, "true");
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--") || value.startsWith("-")) {
      throw new Error(`Option ${argument} requires a value.`);
    }
    if (collectRoot) analyticsRoots.push(value);
    flags.set(name, value);
    index += 1;
  }
  return { positionals, flags };
};

/**
 * Switches that take no value. Declared per command so the existing
 * value-taking options keep rejecting a missing argument rather than silently
 * absorbing the next flag.
 */
const booleanFlags: Record<string, readonly string[]> = {
  run: ["hosted-console"],
  resume: ["reset-nudge-budget", "run"],
  install: ["write-product", "vendor", "bootstrap-coordination", "dry-run", "no-terminal-profiles"],
  onboard: ["no-terminal-profiles"],
  uninstall: ["delete-clones", "wipe-runtime", "delete-coordination", "force", "dry-run"],
  "wipe-issue": ["force", "dry-run", "delete-evidence"],
  "reset-clones": ["force", "dry-run"],
  detach: ["dry-run"],
  auth: ["with-token"]
};

const flagIsSet = (parsed: ParsedArgs, name: string): boolean => parsed.flags.get(name) === "true";

const requireFlag = (parsed: ParsedArgs, name: string): string => {
  const value = parsed.flags.get(name);
  if (value === undefined || value === "") throw new Error(`--${name} is required.`);
  return value;
};

const parseIssue = (value: string): number => {
  const issue = Number(value);
  if (!Number.isInteger(issue) || issue < 1) throw new Error("Issue must be a positive integer.");
  return issue;
};

// Header errors can quote saved data. Distinguish them from workspace lookup
// failures while retaining the original diagnostic for operational commands.
class IssueStateReadError extends Error {}

const lookupStartHeader = (paths: IssueRuntimePaths) => {
  try {
    return readStartStateHeader(paths);
  } catch (cause) {
    throw new IssueStateReadError(cause instanceof Error ? cause.message : String(cause), { cause });
  }
};

/**
 * Re-derive the paths using the mailbox root frozen in `start.json`.
 *
 * The configured root is only the default for a *new* issue. Once an issue is
 * running, its receipts must keep resolving to the tree the agents were granted
 * at launch: `coord install` may rewrite config mid-issue, and re-reading the
 * mailbox from config would leave the coordinator polling a directory no
 * harness can write.
 */
const withStoredMailbox = (paths: IssueRuntimePaths): IssueRuntimePaths => {
  if (!existsSync(paths.start)) return paths;
  const start = lookupStartHeader(paths);
  if (start.completesRoot === undefined || resolve(start.completesRoot) === paths.completesRoot) return paths;
  return issueRuntimePaths(paths.coordRoot, paths.issue, start.completesRoot);
};

const context = (parsed: ParsedArgs, io: CliIo): IssueRuntimePaths => {
  const coordRoot = requireFlag(parsed, "coord-runtime");
  const issueValue = parsed.flags.get("issue") ?? io.env.COORD_ISSUE;
  if (issueValue === undefined) throw new Error("--issue or COORD_ISSUE is required.");
  return withStoredMailbox(issueRuntimePaths(resolve(io.cwd, coordRoot), parseIssue(issueValue)));
};

const allowedFlags = (parsed: ParsedArgs, allowed: readonly string[]): void => {
  for (const flag of parsed.flags.keys()) {
    if (!allowed.includes(flag)) throw new Error(`Unknown option --${flag}.`);
  }
};

const help = `Four Horsemen (coord) — owner-side workflow driver

Usage:
  coord --version | -V | version
  coord onboard <repository> [--coord-runtime <path>] [--completes-root <path>] [--agents <a,b,c>] [--profile <p>] [--declare <file>]
                [--github-account <login>] [--base-branch <branch>] [--no-terminal-profiles]
  coord <issue> [--product <path>] [--agents <a,b,c>] [--profile <solo|reviewed|consensus>] [-v|--verbose]
  coord manual [--product <path> | --config <path> --coord-runtime <path>]
  coord install --product <path> --coord-runtime <external-path> --agents <a,b,c> [--profile <p>]
                [--completes-root <path>] [--clone-root <dir>] [--declare <file>] [--github-account <login>] [--base-branch <branch>]
                [--write-product] [--vendor] [--bootstrap-coordination] [--dry-run] [--no-terminal-profiles]
  coord uninstall --coord-runtime <path> --product <path> [--delete-clones] [--force]
                  [--wipe-runtime] [--delete-coordination] [--dry-run]
  coord doctor [--coord-runtime <path>] [--product <path>]
  coord start <issue> --product <path> [--agents <a,b,c>] [--profile <solo|reviewed|consensus>] [-v|--verbose]
  coord start <issue> --config <path> --coord-runtime <external-path> [--agents <a,b,c>] [--profile <solo|reviewed|consensus>] [-v|--verbose]
  coord run --issue <issue> [--product <path> | --coord-runtime <path>] [-v|--verbose]
  coord status --issue <issue> [--product <path> | --coord-runtime <path>]
  coord analytics --issue <issue> [--product <path> | --coord-runtime <path>]
  coord analytics --issues <n,n,...> [--product <path> | --coord-runtime <path> ...]
  coord next --issue <issue> [--product <path> | --coord-runtime <path>] [--agent <agent>]
  coord answer <question-id> <retry|revise|abandon> --issue <issue> [--product <path> | --coord-runtime <path>]
  coord drop <agent> --issue <issue> [--product <path> | --coord-runtime <path>]
  coord skip-final-review --issue <issue> [--product <path> | --coord-runtime <path>]
  coord pause|resume|restart-action|abandon --issue <issue> [--product <path> | --coord-runtime <path>]
  coord resume --issue <issue> [--agent <agent> | --hold <id>] [--reset-nudge-budget] [--run]
               [--product <path> | --coord-runtime <path>]
  coord attach <issue> [--product <path> | --coord-runtime <path>]
  coord remote <ssh-host> <issue|manual> <repository>
  coord detach <issue> [--product <path> | --coord-runtime <path>] [--dry-run]
  coord detach manual [--product <path> | --config <path> --coord-runtime <path>] [--dry-run]
  coord wipe-issue <issue> [--product <path> | --config <path> --coord-runtime <path>] [--force] [--dry-run] [--delete-evidence]
  coord reset-clones <issue> [--product <path> | --config <path> --coord-runtime <path>] [--force] [--dry-run]
  coord auth status [--product <path> | --config <path> [--coord-runtime <path>]]
  coord auth login [--with-token] [--product <path> | --config <path> [--coord-runtime <path>]]

Called by the agent-clone hooks, not by operators:
  coord hook-verify --clone <path> --phase <precommit|prepush>
  coord hook-scope --clone <path>
  coord agent-event --vendor <codex|claude|cursor|antigravity> [--clone <path>] [--event <name>]
  coord git-guard --vendor <codex|claude|cursor|antigravity> --clone <path>
  coord auth git-credential --account <login> <get|store|erase>
  coord containment-probe --resolved-git <tool-shell-command-v-result> [--tool-result hook-denied|shim-refused|executed|unknown] [--vendor-version <version>] [--clone <path>] [--issue <n>]

Happy path: bootstrap once, onboard a repository once, create GitHub issue N, then run
\`coord N\` from that onboarded repository. Agents author plans on issue-N/<agent>.

Use --owner-ui terminal|xterm|none on onboard, install, start, run, numeric issues, attach or manual.
Run coord doctor --owner-ui xterm to check browser support before or after installation.
In Terminal mode, onboard and install add missing agent profiles to a running Terminal.
Use --no-terminal-profiles to skip Terminal access during setup.

From an agent clone, \`coord next --issue N\` resolves the runtime via
coord.workspaceConfig and the caller via consensus.agentId (or --agent / COORD_AGENT).
Use \`-v\` / \`--verbose\` on \`coord N\`, start, or run for tick-level nudge logs.
Phase changes (R1.join → R2.plan, …) always print.
Pauses and holds keep the coordinator waiting without advancing work; Ctrl-C stops it.
Plain \`coord resume\` clears only manual pause. \`--agent\` releases exactly one hold
for that agent; if ambiguous, use \`--hold\`. Nudge-loop release still requires
\`--reset-nudge-budget\`. Resume is state-only unless \`--run\` is supplied:
use \`coord resume --issue N --agent claude --run\` only for a stopped coordinator,
and omit \`--run\` beside a live runner.
\`coord --version\` prints the package version (pre-1.0: \`0.0.N\`, advanced by CI on merge to main).
\`coord status\` prints the chosen agent, final commit, published branch, evidence
branch/tip and publication state, and PR URL. It never exposes ballot choices,
dispositions, rationales, or pending response bytes.

In macOS Terminal mode, starting or resuming opens one Terminal.app window per agent
when those windows are not already open, each attached to that agent's tmux
window (no Ctrl-b n). \`coord attach N\` re-opens them while the coordinator is
already running. \`coord detach N\` closes those Terminal windows and kills the
issue tmux sessions without wiping runtime or branches. A completed \`coord N\` / \`coord run\` does the
same teardown automatically, then discards leftover WIP only from matching
issue-N agent branches and checks eligible clones out at origin/base. If any
clone cannot be made base-ready, the command exits non-zero and prints
per-clone remediation — do not run \`git checkout\` by hand; use
\`coord reset-clones N\` (keeps analytics runtime). \`coord uninstall\` also tears down owner
tmux/Terminals for the workspace agents. \`coord wipe-issue N\` resets agent clones,
deletes origin issue-N agent/*-final branches plus leftover tracking refs (keeping
repository-local issue branches that have owner commits or uncommitted work, and
keeping \`issue-N/coordinator-evidence\` unless \`--delete-evidence\`), removes the
issue runtime and completion mailbox, tears down UI, and leaves the GitHub issue
open. \`coord reset-clones N\` returns agent clones to base without deleting
\`coord-runtime/issue-N\`.
The analytics command can report completed runtime format 2 and 3 state read-only;
all control-plane uses of those formats must be wiped and restarted (format 4).

\`coord manual\` opens or repairs one workspace-scoped harness per configured
agent, opens the configured owner views, and returns without an issue,
coordinator state, action, run loop, or publication. The owner assigns work in
chat and agents use their own <agent>/<name> scratch branches. Manual and
automated issue sessions cannot run concurrently for the same workspace; use
\`coord detach manual\` to close manual UI before starting or resuming an issue.

A workspace may select one GitHub account (onboard asks once in a terminal, or pass
--github-account). Coord then reads that account's token from gh's own credential
storage on every use (gh auth token --user) and applies it to coordinator git and gh,
the mirror, agent clones and agent terminals, without gh auth switch. When it is
missing, expired or revoked, coord stops and says: Run: coord auth login.
\`coord auth status\` shows the account and verifies it; \`coord auth login\` signs in
again through gh (or replaces the token with --with-token on stdin) and restores gh's
previously active account. Without a selection, ambient gh and git credentials apply.

install remains the advanced explicit interface. Onboard and install leave the repository's
tracked tree untouched; a fresh human clone receives no coordination hooks or metadata.
COORD_ISSUE and COORD_AGENT may replace their corresponding owner-control options.

Foreground TTY runs accept s (status), p/Space (manual pause), a (attach),
d (drop), n (send an owner reminder to any configured agent or all agents), r (release a selected hold), /steer <text>, ?/h (help), and q (quit).
For a reminder-limit hold, r asks before allowing four more automatic sends. Owner
reminders bypass readiness, spacing and send limits, including during pauses and holds;
each attempt reports terminal delivery or its exact failure without restarting work.
/steer queues guidance for every recipient of the next assigned cohort, not an immediate broadcast.
An action is one assigned task; a turn is one agent prompt/reply; a pin is a commit.
No control force-completes work: the agent must publish valid evidence first.
Commands infer the workspace runtime from the current onboarded repository or
registered agent clone when neither --product nor --coord-runtime is supplied, and
from --config alone (its directory). Use --coord-runtime to name the runtime
directory explicitly. Onboard defaults to a coord-runtime directory beside the repository
and to --agents ${DEFAULT_AGENTS.join(",")}; an explicit --agents list is used exactly.
coord detach manual first checks every clone, then closes manual terminals and returns
the clones to the base branch; uncommitted or unpushed work refuses it and nothing is
discarded. In a terminal, coord <issue>/start/attach/run offer to close a leftover manual
session instead of only refusing.
Quit stops only the foreground runner, unlike coord detach; agent panes still
accept direct typing. Non-TTY runs do not read interactive input.
`;

const commandDescriptions: Record<string, string> = {
  start: "Start an issue from its GitHub description and launch agents; existing runtime is not overwritten. Example: coord start 161 --product /repository.",
  run: "Continue or join an existing issue. Example: coord run --issue 161.",
  remote: "Start or join an issue (or manual mode) on a remote SSH host and open its browser view over a loopback SSH tunnel. Example: coord remote coord-aws 42 ~/work/my-app.",
  status: "Read an issue's progress, warnings and recovery commands without changing work. Example: coord status --issue 161.",
  resume: "Clear manual pause, or release one named hold; this changes state only unless --run is supplied for a stopped coordinator. Example: coord resume --issue 161 --agent codex --reset-nudge-budget.",
  pause: "Pause coordinator work without stopping agent terminals or releasing holds. Example: coord pause --issue 161.",
  "restart-action": "Discard the selected pending action/response and issue a new assignment; use interactive n for a nondestructive reminder instead. Example: coord restart-action --issue 161 --agent codex.",
  answer: "Answer the exact pending owner question; only its permitted choices are accepted. Example: coord answer QUESTION retry --issue 161.",
  drop: "Remove an active agent and rederive decisions; this can invalidate pending work. Example: coord drop cursor --issue 161.",
  "skip-final-review": "Stop waiting for the independent final review and continue to finalization; unanswered objections cannot be skipped. Example: coord skip-final-review --issue 161.",
  abandon: "End an issue without accepting further work. Example: coord abandon --issue 161.",
  attach: "Reopen missing terminal windows for a running issue without starting a runner. Example: coord attach 161.",
  detach: "Close agent terminal/tmux sessions but retain issue runtime and branches; detach manual also returns clean, pushed clones to base. Example: coord detach 161 --dry-run.",
  analytics: "Read timing, usage and published selections with --issue 161. Summarize completed elections with --issues 255,285 and repeat --coord-runtime for multiple roots.",
  next: "Read the current assignment for a registered agent without accepting it. Example: coord next --issue 161 --agent codex.",
  manual: "Open workspace agent terminals without issue automation. Example: coord manual --product /repository.",
  onboard: "Install a coordination workspace for a repository. Example: coord onboard /repository.",
  install: "Install or repair agent clones, hooks and workspace configuration. Preview changes with --dry-run; see required paths below.",
  uninstall: "Remove coordination installation; deletion options are destructive. Preview with --dry-run and explicit repository/runtime paths below.",
  doctor: "Inspect installation wiring read-only, not live harness trust. Example: coord doctor --coord-runtime /runtime --product /repository.",
  "wipe-issue": "Delete issue runtime and matching remote branches; inspect --dry-run first. Example: coord wipe-issue 161 --dry-run.",
  "reset-clones": "Restore matching agent clones to the base branch without deleting issue runtime. Example: coord reset-clones 161 --dry-run.",
  version: "Print the installed coordinator package version without changing state. Example: coord --version.",
  "hook-verify": "Run the installed clone's declared Git verification phase; invoked by hooks, not an owner recovery command.",
  "hook-scope": "Read the clone's verification scope; invoked by hooks.",
  "agent-event": "Record a vendor hook callback supplied on stdin; this is not an owner command for marking work complete.",
  "git-guard": "Evaluate a native shell-tool hook request supplied on stdin, using the installed clone binding.",
  auth: "Show (status) or renew (login) this workspace's GitHub account credentials; git-credential is Git's helper. Example: coord auth status.",
  "containment-probe": "Record an actual harness-tool observation, not an invented trust result; follow the agent action's probe instructions."
};

export const automationDigestMaterial = (
  configPath: string,
  config: CoordinatorConfig,
  issue: number,
  issueSnapshot: string
): { digest: string; sources: Array<{ id: string; sha256: string }> } => {
  const configRoot = dirname(configPath);
  assertNoSymlink(configRoot, configPath);
  const sourceBytes: Array<{ id: string; content: string }> = [
    { id: "config", content: readFileSync(configPath, "utf8") },
    { id: "github-issue", content: issueSnapshot }
  ];
  for (const template of config.digestPaths) {
    const path = template.replaceAll("{issue}", String(issue));
    if (path.includes("{") || path.includes("}")) throw new Error(`Unsupported digest path template ${template}.`);
    const absolute = containedPath(configRoot, path);
    assertNoSymlink(configRoot, absolute);
    let content: string;
    try {
      content = readFileSync(absolute, "utf8");
    } catch (error) {
      throw new Error(
        `Digest source ${path} for issue ${issue} is missing at ${absolute}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    sourceBytes.push({ id: path, content });
  }
  const canonical = sourceBytes
    .map(({ id, content }) => `${Buffer.byteLength(id)}:${id}${Buffer.byteLength(content)}:${content}`)
    .join("");
  return {
    digest: sha256(`sha256-length-prefixed-v1${canonical}`),
    sources: sourceBytes.map(({ id, content }) => ({ id, sha256: sha256(content) }))
  };
};

type StartResolution = {
  configPath: string;
  config: CoordinatorConfig;
  runtimeRoot: string;
  workspace: WorkspaceLocation | null;
  profile: WorkflowProfile;
};

type WorkspaceUiIdentity = {
  tmuxNamespace: string | null;
  terminalGroup: string;
};

const workspaceUiIdentity = (workspaceRoot: string): WorkspaceUiIdentity => {
  const paths = issueRuntimePaths(workspaceRoot, 1);
  return { tmuxNamespace: paths.tmuxNamespace, terminalGroup: paths.terminalGroup };
};

const resolvedAgents = (resolution: StartResolution): CoordinatorConfig["agents"] =>
  resolution.config.agents.map((agent) => ({ ...agent, root: resolve(dirname(resolution.configPath), agent.root) }));

const resolveIssueAgents = (resolution: StartResolution, list: string | undefined) => {
  const agents = resolvedAgents(resolution);
  if (list === undefined) return { agents, roster: resolution.profile === "solo" ? agents.slice(0, 1) : agents };
  const seen = new Set<string>();
  const roster = list.split(",").map((entry) => {
    const id = entry.trim();
    if (!id) throw new Error("--agents contains an empty agent ID.");
    if (seen.has(agentSeat(id))) throw new Error(`--agents lists '${id}' more than once.`);
    const agent = agents.find((candidate) => agentSeat(candidate.id) === agentSeat(id));
    if (agent === undefined) {
      const available = agents.map((candidate) => candidate.id).join(", ");
      throw new Error(`Agent '${id}' is not configured in ${resolution.configPath}. Choose from ${available}.`);
    }
    seen.add(agentSeat(id));
    return agent;
  });
  return { agents, roster };
};

type ManualCleanup = { settings: ViewerSettings; agents: readonly { id: string; root: string }[]; baseBranch: string };

const manualCleanup = (config: CoordinatorConfig, configPath: string): ManualCleanup => ({
  settings: resolveOwnerUi(config.ownerUi),
  agents: config.agents.map((agent) => ({ id: agent.id, root: resolve(dirname(configPath), agent.root) })),
  baseBranch: config.baseBranch
});

const defaultConfirm = async (question: string): Promise<boolean> => {
  if (process.env.VITEST !== undefined || process.stdin.isTTY !== true || process.stdout.isTTY !== true) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim());
  } finally {
    prompt.close();
  }
};

const defaultAsk = async (question: string): Promise<string | null> => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return await prompt.question(`${question} `); }
  finally { prompt.close(); }
};

const defaultChoose = async (question: string, choices: readonly string[]): Promise<string | null> => {
  if (process.env.VITEST !== undefined || process.stdin.isTTY !== true || process.stdout.isTTY !== true) return null;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const menu = choices.map((choice, index) => `  ${index + 1}. ${choice}`).join("\n");
    const answer = Number((await prompt.question(`${question}\n\n${menu}\n\nChoose 1-${choices.length}: `)).trim());
    return Number.isInteger(answer) && answer >= 1 && answer <= choices.length ? (choices[answer - 1] as string) : null;
  } finally {
    prompt.close();
  }
};

const defaultInteractive = (argv: readonly string[], cwd: string): Promise<number> =>
  new Promise((resolvePromise, reject) => {
    const [command, ...args] = argv;
    if (command === undefined) { reject(new Error("Cannot run an empty argv.")); return; }
    const child = spawn(command, args, { cwd, stdio: "inherit", env: withoutAmbientTokens() });
    child.once("error", reject);
    child.once("close", (code) => resolvePromise(code ?? 1));
  });

const SIGN_IN_ANOTHER_ACCOUNT = "Sign in with another account";

/** The command that re-wires this workspace's clones. */
const onboardRemedy = (configPath: string): string => {
  try {
    const productRoot = readConfig(configPath).coordination?.productRoot;
    if (productRoot !== undefined) return `coord onboard ${shellQuote(productRoot)}`;
  } catch {
    // Fall through to the generic form; the config itself is reported elsewhere.
  }
  return "coord onboard <repository>";
};

const readinessSummary = (results: readonly CloneBaseReadyResult[]): string =>
  `Clone readiness: checked out ${results.filter((result) => result.action === "checked-out").length}, ` +
  `already base ${results.filter((result) => result.action === "already-base").length}, ` +
  `refused ${results.filter((result) => result.action === "refused").length}, ` +
  `skipped ${results.filter((result) => result.action === "skipped-missing").length}.\n`;

const workflowProfile = (value: string): WorkflowProfile => {
  if (value === "solo" || value === "reviewed" || value === "consensus") return value;
  throw new Error("--profile must be solo, reviewed, or consensus.");
};

const resolveStart = (parsed: ParsedArgs, io: CliIo): StartResolution => {
  const hasConfig = parsed.flags.has("config");
  const hasCoordRoot = parsed.flags.has("coord-runtime");
  if (hasCoordRoot && !hasConfig) {
    throw new Error(
      "--coord-runtime needs --config; or pass --config alone, --product, or nothing inside an onboarded repository or agent clone."
    );
  }
  if (hasConfig && parsed.flags.has("product")) {
    throw new Error("Use --product or the explicit --config/--coord-runtime pair, not both.");
  }

  let configPath: string;
  let runtimeRoot: string;
  let workspace: WorkspaceLocation | null = null;
  if (hasConfig) {
    configPath = resolve(io.cwd, requireFlag(parsed, "config"));
    if (hasCoordRoot) runtimeRoot = resolve(io.cwd, requireFlag(parsed, "coord-runtime"));
    else {
      // An installed config sits in its workspace runtime directory.
      workspace = workspaceLocationFromConfig(configPath);
      runtimeRoot = workspace.workspaceRoot;
    }
  } else {
    // The owner checkout and registered agent clones both locate their workspace.
    workspace = parsed.flags.has("product")
      ? resolveWorkspaceFromProduct(resolve(io.cwd, requireFlag(parsed, "product")))
      : resolveWorkspaceFromWorktree(io.cwd);
    configPath = workspace.configPath;
    runtimeRoot = workspace.workspaceRoot;
  }
  const config = readConfig(configPath);
  return {
    configPath,
    config,
    runtimeRoot,
    workspace,
    profile: workflowProfile(parsed.flags.get("profile") ?? config.profile)
  };
};

const matchesConfig = (paths: IssueRuntimePaths, configPath: string): boolean => {
  if (!existsSync(paths.start)) return false;
  const start = lookupStartHeader(paths);
  return resolve(start.configPath) === resolve(configPath);
};

class RuntimeConflict extends Error {}

/** Find durable state for product-resolved commands, including old nested installs. */
const existingIssueRuntime = (resolution: StartResolution, issue: number): IssueRuntimePaths | null => {
  const current = issueRuntimePaths(resolution.runtimeRoot, issue);
  const currentMatches = matchesConfig(current, resolution.configPath);
  let legacy: IssueRuntimePaths | null = null;
  let legacyMatches = false;
  if (resolution.workspace?.layout === "nested") {
    legacy = issueRuntimePaths(resolution.workspace.coordRoot, issue);
    legacyMatches = matchesConfig(legacy, resolution.configPath);
  }
  if (currentMatches && legacyMatches) {
    throw new RuntimeConflict(
      `Issue ${issue} has both workspace-scoped and legacy runtime state for ${resolution.config.project}; ` +
        "remove or archive the stale copy before continuing."
    );
  }
  if (currentMatches) return withStoredMailbox(current);
  if (legacyMatches) return legacy === null ? null : withStoredMailbox(legacy);
  if (existsSync(current.start)) {
    throw new RuntimeConflict(`Issue ${issue} runtime at ${current.issueRoot} belongs to a different workspace.`);
  }
  return null;
};

/**
 * The generated Grok launcher's internal step: check this clone's saved
 * binding, then write the sandbox profile an issue needs. Prints one record per
 * line; the launcher treats them as data. Invalid issue state always fails.
 */
const prepareGrokLaunch = (requestedClone: string, io: CliIo, host: GrokHost): string => {
  const clone = realpathSync(requestedClone);
  const configPath = localConfigGet(clone, WORKSPACE_CONFIG_KEY);
  if (configPath === null || worktreeRoot(clone) !== clone) throw new Error(`${clone} is not a registered agent clone. Run coord install.`);
  const workspace = workspaceLocationFromConfig(configPath);
  const config = readConfig(workspace.configPath);
  const id = localConfigGet(clone, "consensus.agentId");
  const owns = (agent: CoordinatorConfig["agents"][number]): boolean => {
    const root = resolve(dirname(workspace.configPath), agent.root);
    return agent.id === id && existsSync(root) && realpathSync(root) === clone;
  };
  const registered = config.agents.find(owns);
  if (registered === undefined || !isGrokSeat(registered.id)) {
    throw new Error(`${clone} is not the Grok clone registered in ${workspace.configPath}. Run coord install.`);
  }
  const model = (agent: { model?: string }): string => agent.model === undefined ? "" : `model=${agent.model}\n`;
  const supplied = ["COORD_GROK_RUNTIME", "COORD_GROK_COMPLETE", "COORD_GROK_RESPONSES"].map((name) => io.env[name] || undefined);
  if (!io.env.COORD_ISSUE) {
    if (supplied.some((value) => value !== undefined)) throw new Error("Issue locations were supplied without COORD_ISSUE.");
    return `manual\n${model(registered)}`;
  }
  const issue = parseIssue(io.env.COORD_ISSUE);
  if (supplied.some((value) => value === undefined) && supplied.some((value) => value !== undefined)) {
    throw new Error(`The saved locations for issue ${issue} were only partly supplied.`);
  }
  const [runtime, complete, responses] = supplied;
  const paths = runtime === undefined
    ? existingIssueRuntime({ configPath: workspace.configPath, config, runtimeRoot: workspace.workspaceRoot, workspace,
      profile: workflowProfile(config.profile) }, issue)
    : withStoredMailbox(issueRuntimePaths(runtime, issue));
  if (paths === null || !matchesConfig(paths, workspace.configPath)) {
    throw new Error(`No runtime state for issue ${issue} belongs to ${workspace.configPath}.`);
  }
  const start = readStartState(paths);
  const cursors = readCursorsState(paths);
  const agent = start.agents.find(owns);
  if (agent === undefined) throw new Error(`Issue ${issue} did not start with this clone.`);
  if (cursors.completed || cursors.abandoned || !cursors.activeRoster.includes(agent.id)) {
    throw new Error(`Agent ${agent.id} is no longer active in issue ${issue}.`);
  }
  const expected = agentRuntimePaths(paths, agent.id);
  if (runtime !== undefined && (resolve(complete!) !== expected.completeDir || resolve(responses!) !== expected.responsesDir)) {
    throw new Error(`The supplied locations do not match the saved state of issue ${issue}.`);
  }
  assertGrokLaunchReady({ paths, agent, host });
  return `profile=${prepareGrokProfile({ paths, agent: agent.id, clone, host })}\n${model(agent)}`;
};

/** The exported token, only inside a coord-launched Grok session of a clone bound to this account. */
const grokSessionToken = (account: string, io: CliIo): string | undefined => {
  const clone = worktreeRoot(io.cwd);
  const same = (value: string | null | undefined): boolean => value?.toLowerCase() === account.toLowerCase();
  if (clone === null || !same(io.env.COORD_GROK_GITHUB_ACCOUNT) || !same(localConfigGet(clone, GITHUB_ACCOUNT_KEY))) return undefined;
  const id = localConfigGet(clone, "consensus.agentId"), configPath = localConfigGet(clone, WORKSPACE_CONFIG_KEY);
  if (id === null || configPath === null || !isGrokSeat(id)) return undefined;
  const config = readConfig(configPath);
  const agent = config.agents.find((entry) => entry.id === id);
  const root = agent === undefined ? null : resolve(dirname(configPath), agent.root);
  return root !== null && existsSync(root) && realpathSync(root) === realpathSync(clone) && same(config.github?.account) &&
    runsGrokLauncher(clone, config, id) ? io.env.GH_TOKEN : undefined;
};

/** Resolve existing state either explicitly or through an onboarded product. */
const existingContext = (parsed: ParsedArgs, io: CliIo): IssueRuntimePaths => {
  if (parsed.flags.has("coord-runtime") && parsed.flags.has("product")) {
    throw new Error("Use --product or --coord-runtime for an issue command, not both.");
  }
  if (parsed.flags.has("coord-runtime")) return context(parsed, io);
  const issueValue = parsed.flags.get("issue") ?? io.env.COORD_ISSUE;
  if (issueValue === undefined) throw new Error("--issue or COORD_ISSUE is required.");
  const issue = parseIssue(issueValue);
  const workspace = parsed.flags.has("product") ? null : resolveWorkspaceFromWorktree(io.cwd);
  const config = workspace === null ? null : readConfig(workspace.configPath);
  const resolution = workspace !== null && config !== null ? {
    workspace, config, configPath: workspace.configPath, runtimeRoot: workspace.workspaceRoot, profile: config.profile
  } : resolveStart(
    { positionals: [], flags: new Map([["product", requireFlag(parsed, "product")]]) },
    io
  );
  const paths = existingIssueRuntime(resolution, issue);
  if (paths === null) {
    throw new Error(`No runtime state exists for issue ${issue} and this repository. Run coord ${issue}.`);
  }
  return paths;
};

const singleAnalyticsRun = (parsed: ParsedArgs, io: CliIo, issue: number) => {
  const unreadable = `Cannot read analytics for issue ${issue}.`;
  let paths;
  try {
    paths = existingContext(parsed, io);
  } catch (error) {
    if (error instanceof IssueStateReadError) throw new Error(unreadable);
    // The overlapping mailbox path can itself come from damaged start data.
    if (error instanceof PathSafetyError) {
      throw new PathSafetyError(`Unsafe runtime path for issue ${issue}. ` +
        "Check whether the completion mailbox overlaps the coordinator runtime.");
    }
    throw error;
  }
  try {
    const run = readAnalyticsRuntime(paths);
    if (run.start.issue !== issue) throw new RuntimeConflict(`Saved issue number does not match issue ${issue}.`);
    return run;
  } catch (error) {
    if (error instanceof RuntimeConflict || error instanceof UnfinishedLegacyRun) throw error;
    if (error instanceof Error && error.message === `No journal exists for issue ${issue}.`) throw error;
    throw new Error(unreadable);
  }
};

const summaryLookup = (parsed: ParsedArgs, io: CliIo, roots: string[]) => {
  const resolution = roots.length ? null : resolveStart(parsed, io);
  const locations = resolution ? [resolution.runtimeRoot,
    ...(resolution.workspace?.layout === "nested" ? [resolution.workspace.coordRoot] : [])] : roots;
  const directories = new Set<string>();
  for (const location of locations) {
    if (!location) throw new Error("--coord-runtime requires a directory.");
    const root = resolveSafeCoordRoot({ coordRoot: resolve(io.cwd, location), agentRoots: [], create: false });
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Runtime directory does not exist: ${root}`);
    }
    directories.add(realpathSync(root));
  }
  return (issue: number) => {
    const matches = Array.from(directories, (root) => {
      const paths = issueRuntimePaths(root, issue);
      for (const file of [paths.start, paths.cursors, paths.journal]) assertNoSymlink(root, file);
      return paths;
    }).filter((paths) => existsSync(paths.issueRoot));
    if (resolution) return existingIssueRuntime(resolution, issue);
    if (matches.length > 1) throw new RuntimeConflict(`Issue ${issue} exists in multiple runtime roots.`);
    return matches.length ? withStoredMailbox(matches[0]) : null;
  };
};

const analyticsSummary = (parsed: ParsedArgs, io: CliIo, roots: string[]): string => {
  if (parsed.flags.has("issue")) throw new Error("Choose --issue or --issues.");
  const issues = new Set(requireFlag(parsed, "issues").split(",").map((token) => {
    const value = token.trim();
    if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error("--issues requires comma-separated positive integers.");
    }
    return parseIssue(value);
  }));
  const lookup = summaryLookup(parsed, io, roots);
  const rows: ElectionRow[] = [];
  const reviews: FinalReviewAnalytics[] = [];
  const excluded: string[] = [];
  for (const issue of [...issues].sort((a, b) => a - b)) {
    const exclude = (reason: string) => excluded.push(`- Issue ${issue} excluded (${reason})`);
    let run;
    try {
      const paths = lookup(issue);
      if (!paths) {
        exclude("missing");
        continue;
      }
      run = readAnalyticsRuntime(paths);
    } catch (error) {
      if (error instanceof RuntimeConflict) throw error;
      if (error instanceof PathSafetyError) throw new Error(`Unsafe runtime path for issue ${issue}.`);
      if (error instanceof UnfinishedLegacyRun) exclude(error.abandoned ? "abandoned" : "unfinished");
      else exclude("unreadable");
      continue;
    }
    if (run.start.issue !== issue) exclude("mismatched issue");
    else if (run.abandoned) exclude("abandoned");
    else if (!run.completed) exclude("unfinished");
    else if (!run.journal.some((event) => event.type === "started")) exclude("unreadable");
    else {
      rows.push(...electionRows(run));
      const review = finalReviewForRun(run.start, run.journal);
      if (review !== null) reviews.push(review);
    }
  }
  return [`Runs requested=${issues.size} completed=${issues.size - excluded.length} excluded=${excluded.length}`,
    ...excluded, "", rows.length ? renderElections(rows) : "No completed runs to summarize.",
    ...(reviews.length ? ["", renderFinalReviews(reviews)] : []), ""].join("\n");
};

/**
 * Agent-facing next resolution: product, explicit coord-runtime, or the calling
 * agent clone's coord.workspaceConfig.
 */
const nextContext = (
  parsed: ParsedArgs,
  io: CliIo
): { paths: IssueRuntimePaths; agent: string } => {
  const issueValue = parsed.flags.get("issue") ?? io.env.COORD_ISSUE;
  if (issueValue === undefined) throw new Error("--issue or COORD_ISSUE is required.");
  const issue = parseIssue(issueValue);
  const flagAgent = parsed.flags.get("agent") ?? io.env.COORD_AGENT;

  if (parsed.flags.has("product") || parsed.flags.has("coord-runtime")) {
    const paths = existingContext(parsed, io);
    if (flagAgent === undefined) throw new Error("--agent or COORD_AGENT is required.");
    return { paths, agent: savedAgentId(readStartState(paths).originalRoster, flagAgent) };
  }

  const cloneRoot = worktreeRoot(io.cwd);
  if (cloneRoot === null) {
    throw new Error(
      "coord next needs --product, --coord-runtime, or to be run from an agent clone with coord.workspaceConfig set."
    );
  }
  const configPath = localConfigGet(cloneRoot, WORKSPACE_CONFIG_KEY);
  if (configPath === null) {
    throw new Error(
      `This worktree has no local ${WORKSPACE_CONFIG_KEY}. Run from an agent clone, or pass --product / --coord-runtime.`
    );
  }
  const workspace = workspaceLocationFromConfig(configPath);
  const config = readConfig(workspace.configPath);
  const resolution: StartResolution = {
    configPath: workspace.configPath,
    config,
    runtimeRoot: workspace.workspaceRoot,
    workspace,
    profile: workflowProfile(config.profile)
  };
  const paths = existingIssueRuntime(resolution, issue);
  if (paths === null) {
    throw new Error(`No runtime state exists for issue ${issue} under ${workspace.workspaceRoot}. Run coord ${issue}.`);
  }
  const configuredAgent = localConfigGet(cloneRoot, "consensus.agentId");
  const requested = flagAgent ?? configuredAgent ?? undefined;
  const agent = requested === undefined ? undefined : savedAgentId(readStartState(paths).originalRoster, requested);
  if (agent === undefined) {
    throw new Error("--agent, COORD_AGENT, or consensus.agentId in this clone is required.");
  }
  if (configuredAgent !== null && flagAgent !== undefined && agentSeat(configuredAgent) !== agentSeat(flagAgent)) {
    throw new Error(
      `Requested agent '${flagAgent}' does not match this clone's consensus.agentId '${configuredAgent}'.`
    );
  }
  return { paths, agent };
};

const reportOwnerAgentClients = (result: OpenOwnerAgentClientsResult, log: (message: string) => void): void => {
  if (result.status === "opened") {
    log(result.viewer === "xterm" ? `Connected ${result.count} browser terminal(s).\n` : `Opened ${result.count} Terminal window(s), one per agent client.\n`);
    return;
  }
  if (result.status === "already-open") return;
  log(
    result.status === "failed"
      ? `Could not open owner views (${result.error}).${result.commands.length ? " Attach manually:" : ""}\n`
      : `Owner Terminal auto-open is unavailable on this platform. Attach manually:\n`
  );
  for (const command of result.commands) log(`  ${command}\n`);
};

const reportLaunchFailures = (items: readonly LaunchCheckItem[], write: (message: string) => void): boolean => {
  let failed = false;
  for (const item of items) {
    if (item.status === "running") continue;
    failed = true;
    const summary = item.status === "exited"
      ? `exited at launch (${item.exitDescription ?? "exit details unavailable"})`
      : "was not confirmed running within 10s";
    write(`coord: agent ${item.agentId} ${summary}.\n`);
    if (item.lastOutput !== "") {
      write(`${item.lastOutput}\n`);
    }
  }
  return failed;
};

const assertNodePinsInstalled = (clones: readonly string[], env: NodeJS.ProcessEnv): void => {
  const missing = missingNodePins(clones, env);
  if (missing.length === 0) return;
  const lines = missing.map((item) => `  ${item.clone}: ${item.message} ${item.remediation}`);
  throw new Error(`Missing pinned Node version:\n${lines.join("\n")}`);
};

const defaultStartEffects = (backend: TerminalBackend, ownerUiOverride?: () => OwnerUiKind | undefined): NonNullable<CliDependencies["startEffects"]> => async (input) => {
  const mirror = new BareMirror(input.paths.mirror, input.origin, undefined,
    input.githubAccount === null ? null : { account: input.githubAccount, cliEntry: coordCliEntry() });
  await mirror.initialize(input.githubAccount === null ? null : input.githubProfile);
  const terminal = backend.create(issueTerminalWorkspace(input.paths, ownerUiOverride?.()));
  await terminal.startSession(input.issue, input.agents, (agentId) => agentRuntimePaths(input.paths, agentId).terminalLogs,
    { paths: input.paths });
  if (input.openViews !== false) {
    const opened = await terminal.openOwnerAgentClients(input.issue, input.agents);
    reportOwnerAgentClients(opened, input.log ?? ((message) => process.stdout.write(message)));
  }
  if (terminal.confirmLaunch) {
    const checked = await terminal.confirmLaunch(input.issue, input.agents);
    reportLaunchFailures(checked, input.warn ?? input.log ?? ((message) => process.stderr.write(message)));
  }
  return { cleanup: () => terminal.stopSession(input.issue) };
};

const defaultManualUi = (backend: TerminalBackend): NonNullable<CliDependencies["manualUi"]> => async (input) => {
  const terminal = backend.create({ ...terminalWorkspace(input), root: input.root, settings: input.settings });
  await terminal.preflight(input.agents);
  await terminal.ensureSession("manual", input.agents);
  return terminal.openOwnerAgentClients("manual", input.agents, { onlyMissing: true });
};

const detachCompletedIssue = async (
  paths: IssueRuntimePaths,
  io: CliIo,
  backend: TerminalBackend,
  logWriter?: CoordinatorLogWriter
): Promise<number> => {
  const cursors = readCursorsState(paths);
  if (!cursors.completed) return 0;
  if (cursors.postComplete?.some(row => row.status === "running" || row.status === "pending")) {
    io.stdout("Automatic teardown deferred while post-completion hooks are outstanding.\n");
    return 0;
  }
  const start = readStartState(paths);
  const agentIds = start.agents.map((agent) => agent.id);
  const workspace = issueTerminalWorkspace(paths);
  const adapter = backend.create(workspace);

  // 1. Make any open page read-only with the final report, and stop agents while keeping control.
  if (process.env.VITEST === undefined && workspace.root) {
    const titles = ownerTerminalTitlesToClose(start.issue, agentIds, workspace.terminalGroup);
    try { viewerControl(workspace.root, "finish", titles); } catch { /* viewer optional */ }
    if (process.platform === "darwin" && workspace.settings) {
      const listing = spawnSyncSafeListing();
      const darwin = darwinTitlesToClose({ ...workspace, agentIds, log: io.stdout }, [start.issue], listing);
      if (darwin.length) {
        try { closeDarwinTerminalWindows(darwin); } catch { /* ignore */ }
      }
    }
  }
  await adapter.stopAgents?.(start.issue, start.agents);

  // 2. Clean clones and report any refusals while control and the log are still active.
  const readiness = makeAgentClonesBaseReady({
    agents: start.agents,
    issue: start.issue,
    branchTemplate: start.branchTemplate,
    baseBranch: start.baseBranch,
    log: io.stdout
  });
  const cleaned = readiness.filter((result) => result.discardedPaths.length > 0).length;
  const checkedOut = readiness.filter((result) => result.action === "checked-out").length;
  const alreadyBase = readiness.filter((result) => result.action === "already-base").length;
  const refused = readiness.filter((result) => result.action === "refused");
  const skipped = readiness.filter((result) => result.action === "skipped-missing").length;
  io.stdout(
    `Clone readiness: cleaned ${cleaned}, checked out ${checkedOut}, already base ${alreadyBase}, ` +
      `refused ${refused.length}, skipped ${skipped}.\n`
  );
  if (refused.length > 0) {
    for (const result of refused) {
      io.stderr(
        `  refused ${result.agent} (${result.clone}): ${result.reason ?? "readiness refused"}\n`
      );
    }
    io.stderr(
      `Clone readiness refused for ${refused.length} clone(s). ` +
        `Resolve the reported problems, then run coord reset-clones ${start.issue} --config ${shellQuote(start.configPath)} ` +
        `--coord-runtime ${shellQuote(start.coordRoot)}.\n`
    );
    appendJournal(
      paths,
      {
        type: "clone-readiness-refused",
        details: {
          refused: refused.map((result) => ({
            agent: result.agent,
            clone: result.clone,
            reason: result.reason ?? "readiness refused"
          }))
        }
      },
      new Date().toISOString()
    );
  }

  const exitCode = refused.length === 0 ? 0 : 1;

  // 3. Write the final completion note and exit code to the log before removing the session.
  if (logWriter) {
    io.stdout(`Issue ${start.issue} complete.\n`);
    logWriter.writeExit(exitCode);
    logWriter.close();
  }

  // 4. Ignore SIGHUP while removing our own tmux session last.
  const ignoreHup = (): void => undefined;
  process.on("SIGHUP", ignoreHup);
  try {
    const outcome = await backend.detachIssue({
      issue: start.issue,
      agentIds,
      ...workspace,
      finish: true,
      log: io.stdout
    });
    if (!logWriter) {
      io.stdout(`Issue ${start.issue} complete: killed ${outcome.killedSessions.length} session(s).\n`);
    }
  } finally {
    process.off("SIGHUP", ignoreHup);
  }
  return exitCode;
};

const spawnSyncSafeListing = (): string => {
  try {
    return spawnSync("tmux", ["list-sessions", "-F", "#{session_name}:#{session_group}:#{@coord-owner-ui}"], {
      encoding: "utf8",
      timeout: 2_000
    }).stdout ?? "";
  } catch {
    return "";
  }
};

export const runCli = async (argv: readonly string[], dependencies: CliDependencies = {}): Promise<number> => {
  const io: CliIo = { ...defaultIo, ...dependencies.io };
  const runner = dependencies.processRunner ?? runArgv;
  let ownerUi: OwnerUiKind | undefined;
  const terminalBackend = dependencies.terminalBackend ?? defaultTerminalBackend;
  const claimDeps = dependencies.claimDeps;
  const claimSleep = claimDeps?.sleep ?? ((ms: number) => wait(ms));
  const detachTimeoutMs = dependencies.detachTimeoutMs ?? 30_000;
  const signalProcess = dependencies.signalProcess ?? ((pid: number, sig: NodeJS.Signals) => {
    try {
      process.kill(pid, sig);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  });
  const verboseState = { enabled: false };
  const defaultMakeRunLoop = (paths: IssueRuntimePaths, loopOptions?: { openViewsOnRestore?: boolean }): CliRunLoop =>
    new CoordinatorRunLoop(paths, {
      terminal: terminalBackend.create(issueTerminalWorkspace(paths, ownerUi)),
      openViewsOnRestore: loopOptions?.openViewsOnRestore,
      log: (message) => io.stdout(`${message}\n`),
      verbose: (message) => {
        if (verboseState.enabled) io.stdout(`${message}\n`);
      }
    });
  const makeRunLoop = dependencies.makeRunLoop ?? defaultMakeRunLoop;
  const startEffects =
    dependencies.startEffects ??
    (dependencies.makeRunLoop === undefined
      ? defaultStartEffects(terminalBackend, () => ownerUi)
      : async () => ({ cleanup: async () => undefined }));
  const manualUi = dependencies.manualUi ?? defaultManualUi(terminalBackend);
  const sessionExists =
    dependencies.sessionExists ??
    ((name: string) => terminalBackend.sessionExists(name, runner, io.cwd));

  const grokHost: GrokHost = { env: io.env, ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
    ...(dependencies.grokTempRoots === undefined ? {} : { tempRoots: dependencies.grokTempRoots }) };
  const confirm = dependencies.confirm ?? defaultConfirm;
  const choose = dependencies.choose ?? defaultChoose;
  const interactive = dependencies.interactive ?? defaultInteractive;

  /**
   * Before any GitHub effect of a workspace that selects an account: the saved
   * credential signs in as that account, reaches the repository, and every
   * agent clone is wired to it. Never falls back to another account.
   */
  const preflightGitHubAccount = async (input: {
    account: string;
    origin: string;
    agents: readonly { root: string }[];
    configPath: string;
  }): Promise<GitHubAccess> => {
    const access = await verifyGitHubAccess({ account: input.account, origin: input.origin, runner, cwd: io.cwd });
    for (const agent of input.agents) {
      const problem = cloneGitHubWiringProblem(agent.root, input.account);
      if (problem !== null) throw new Error(`${problem}\nRun: ${onboardRemedy(input.configPath)}`);
    }
    return access;
  };

  /** Resume, run and attach validate the account frozen into start.json. */
  const preflightIssueGitHub = async (paths: IssueRuntimePaths): Promise<void> => {
    let start;
    try {
      start = readStartState(paths);
    } catch {
      return; // Legacy or unreadable state is refused by the run loop with its own message.
    }
    if (start.githubAccount === undefined) return;
    // A dropped agent's clone is no longer a participant and must not block the rest.
    const active = readCursorsState(paths).activeRoster;
    await preflightGitHubAccount({ account: start.githubAccount, origin: start.origin,
      agents: start.agents.filter((agent) => active.includes(agent.id)), configPath: start.configPath });
  };

  /**
   * Owner-attended `gh auth login`. gh makes the new login active, so the
   * previously active account is restored afterwards: other workspaces with a
   * selection never read the active account, and unselected ones get theirs back.
   */
  const signInGitHub = async (expected: string | null, withToken: boolean): Promise<string> => {
    const before = await readGitHubAccounts(runner, io.cwd);
    if (!withToken) {
      io.stdout(
        `Sign in to GitHub${expected === null ? "" : ` as ${expected}`}. If gh asks to authenticate Git with your ` +
          "GitHub credentials, answer No: coord wires Git for each workspace itself.\n"
      );
    }
    const exitCode = await interactive(
      ["gh", "auth", "login", "--hostname", GITHUB_HOST, "--git-protocol", "https", ...(withToken ? ["--with-token"] : ["--web"])],
      io.cwd
    );
    const after = await readGitHubAccounts(runner, io.cwd);
    if (before.active !== null && after.active !== null && after.active !== before.active) {
      const restored = await runner(["gh", "auth", "switch", "--hostname", GITHUB_HOST, "--user", before.active], io.cwd,
        { env: withoutAmbientTokens() });
      if (restored.exitCode === 0) io.stdout(`Restored gh's active account to ${before.active}.\n`);
      else io.stderr(`WARNING: could not restore gh's active account to ${before.active}: ${restored.stderr.trim()}\n`);
    }
    if (exitCode !== 0) throw new Error(`gh auth login exited ${exitCode}; the saved credentials were not changed by coord.`);
    const signedIn = after.active;
    if (signedIn === null) throw new Error("gh reports no signed-in GitHub account after login.");
    if (expected !== null && signedIn.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(`Signed in as ${signedIn}, but this workspace uses ${expected}. Run coord auth login again and sign in as ${expected}.`);
    }
    return signedIn;
  };

  /** Onboarding asks once, only when neither --github-account nor a saved selection names one. */
  const chooseOnboardAccount = async (): Promise<string | undefined> => {
    const canChoose = dependencies.choose !== undefined ||
      (process.env.VITEST === undefined && process.stdin.isTTY === true && process.stdout.isTTY === true);
    if (!canChoose) return undefined;
    const accounts = await readGitHubAccounts(runner, io.cwd);
    const choice = await choose("Which GitHub account should this workspace use?", [...accounts.logins, SIGN_IN_ANOTHER_ACCOUNT]);
    if (choice === null) return undefined;
    return choice === SIGN_IN_ANOTHER_ACCOUNT ? signInGitHub(null, false) : choice;
  };

  const verifyInstallAccount = async (account: string, productRoot: string, origin: string | undefined): Promise<GitHubProfile> => {
    const parsedAccount = githubLoginSchema.safeParse(account);
    if (!parsedAccount.success) throw new Error(`Invalid GitHub account '${account}'.`);
    const remote = origin ?? localConfigGet(productRoot, "remote.origin.url");
    if (remote === null) throw new Error(`The product ${productRoot} has no 'origin' remote.`);
    const access = await verifyGitHubAccess({ account, origin: remote, runner, cwd: io.cwd });
    io.stdout(`GitHub account ${access.login} can access ${access.repository}.\n`);
    return access.profile;
  };

  const resolveInstallBaseBranch = async (
    productRoot: string, origin: string | undefined, account: string | null | undefined, explicit: string | undefined
  ): Promise<string> => {
    if (explicit !== undefined) {
      io.stdout(`Shared branch: ${explicit} (--base-branch).\n`);
      return explicit;
    }
    const remote = origin ?? localConfigGet(productRoot, "remote.origin.url");
    if (remote === null || remote === "") {
      throw new Error(
        `The product ${productRoot} has no 'origin' remote. Agents publish evidence to a shared remote; add one or pass --origin.`
      );
    }
    const gh = withGitHubAccount(runner, account);
    const discovered = await fetchGitHubDefaultBranch({
      origin: remote,
      cwd: productRoot,
      runner: (argv, cwd) => gh(argv, cwd, { timeoutMs: 30_000 })
    });
    const branch = discovered ?? "main";
    io.stdout(`Shared branch: ${branch} (${discovered === null ? "non-GitHub default" : "GitHub default"}).\n`);
    return branch;
  };

  const sessionName = (key: number | "manual", identity: WorkspaceUiIdentity): string =>
    terminalBackend.create(terminalWorkspace(identity)).sessionName(key);

  /**
   * Close manual mode: every clone is checked first, so a refusal leaves the
   * owner's agents running to finish and push their work; only then are the
   * terminals closed and the clones returned to base.
   */
  const detachManual = async (workspaceRoot: string, cleanup: ManualCleanup, dryRun: boolean): Promise<number> => {
    const identity = workspaceUiIdentity(workspaceRoot);
    const reportRefusals = (results: readonly CloneBaseReadyResult[]): number => {
      const refused = results.filter((result) => result.action === "refused");
      if (refused.length === 0) return 0;
      for (const result of refused) io.stderr(`  refused ${result.agent} (${result.clone}): ${result.reason ?? "readiness refused"}\n`);
      io.stderr(`Manual mode clones were not returned to ${cleanup.baseBranch}; nothing was discarded. ` +
        "Commit and push (or stash) the work above, then run coord detach manual again.\n");
      return 1;
    };
    const preflight = makeManualClonesBaseReady({ ...cleanup, phase: dryRun ? "dry-run" : "preflight",
      ...(dryRun ? { log: io.stdout } : {}) });
    if (reportRefusals(preflight) !== 0) {
      io.stdout(readinessSummary(preflight));
      return 1;
    }
    const outcome = await terminalBackend.detachIssue({
      issue: "manual",
      agentIds: cleanup.agents.map((agent) => agent.id),
      ...terminalWorkspace(identity), root: workspaceRoot, settings: cleanup.settings,
      dryRun,
      log: io.stdout
    });
    io.stdout(`Detached manual mode: killed ${outcome.killedSessions.length} session(s).\n`);
    // Re-checked from scratch: an agent may have changed its clone while closing.
    const readiness = dryRun ? preflight : makeManualClonesBaseReady({ ...cleanup, phase: "apply", log: io.stdout });
    io.stdout(readinessSummary(readiness));
    return reportRefusals(readiness);
  };

  /** A leftover manual session blocks automation; offer to close it rather than only refusing. */
  const assertNoManualSession = async (workspaceRoot: string, cleanup: ManualCleanup): Promise<void> => {
    const identity = workspaceUiIdentity(workspaceRoot);
    const manual = sessionName("manual", identity);
    if (!(await sessionExists(manual))) return;
    if (await confirm(
      `Manual mode is still open for this workspace (session ${manual}). ` +
        `Close its agents and return their clones to ${cleanup.baseBranch}?`
    )) {
      if (await detachManual(workspaceRoot, cleanup, false) === 0) return;
      throw new Error("Manual mode is not fully closed; resolve the clone refusals above, then retry.");
    }
    throw new Error(
      `Manual mode is active for this workspace (session ${manual}). Run \`coord detach manual\` first.`
    );
  };

  const assertIssueCanRun = async (paths: IssueRuntimePaths): Promise<void> => {
    const configPath = readStartState(paths).configPath;
    const workspace = workspaceLocationFromConfig(configPath);
    const manualWorkspaceRoot =
      workspace.layout === "nested" && resolve(paths.coordRoot) === resolve(workspace.coordRoot)
        ? workspace.workspaceRoot
        : paths.coordRoot;
    await assertNoManualSession(manualWorkspaceRoot, manualCleanup(readConfig(configPath), configPath));
  };

  const attachIssue = async (paths: IssueRuntimePaths, options: { openViews?: boolean } = {}): Promise<void> => {
    await assertIssueCanRun(paths);
    await preflightIssueGitHub(paths);
    const openViews = options.openViews ?? true;
    const loop = makeRunLoop(paths, { openViewsOnRestore: openViews });
    if (loop.restoreTerminals === undefined) throw new Error("This runner does not support terminal recovery.");
    await loop.restoreTerminals({ openViews });
  };

  /** A loop handed over by startIssue was already validated against the account. */
  const runIssue = async (
    paths: IssueRuntimePaths,
    started?: CliRunLoop,
    options: { logWriter?: CoordinatorLogWriter; openViewsOnRestore?: boolean } = {}
  ): Promise<number> => {
    const logWriter = options.logWriter;
    if (started === undefined) await preflightIssueGitHub(paths);
    const loop = started ?? makeRunLoop(paths, { openViewsOnRestore: options.openViewsOnRestore });
    const controller = new AbortController();
    let stopCode = 0;
    let session: InteractiveSession | null = null;
    const rawStdout = io.stdout;
    const rawStderr = io.stderr;
    // Like sessionExists, test defaults must not operate on the host UI.
    // An explicitly injected terminal still exercises the interactive path.
    const terminal = dependencies.terminal ?? (process.env.VITEST !== undefined ? null : {
      input: process.stdin, output: process.stdout
    });
    const onFallbackSigint = () => {
      stopCode = 130;
      controller.abort();
    };
    const onFallbackSigterm = () => {
      stopCode = 143;
      controller.abort();
    };
    try {
      session = terminal === null ? null : startInteractiveSession({
        ...terminal,
        signal: controller.signal,
        stop: (reason) => {
          stopCode = reason === "interrupt" ? 130 : reason === "terminate" ? 143 : reason === "error" ? 1 : 0;
          controller.abort();
        },
        readQuestion: () => readCursorsState(paths).ownerQuestion,
        commands: {
          status: () => {
            const state = readCursorsState(paths);
            return renderIssueReport(readStartState(paths), state, readAgentLifecycle(paths));
          },
          togglePause: () => {
            const state = setOwnerPause(paths, "toggle");
            return `Manual pause ${state.manualPaused ? "enabled" : "cleared"}; ${state.holds.length} active hold(s).`;
          },
          attach: () => attachIssue(paths, { openViews: true }),
          agents: () => readCursorsState(paths).activeRoster,
          drop: (agent) => { dropOwnerAgent(paths, agent); },
          holds: () => readCursorsState(paths).holds,
          releaseHold: (hold, resetBudget) => { setOwnerPause(paths, false, { hold, resetBudget }); },
          reminders: () => loop.reminders?.() ?? [],
          steer: (text) => { queueOwnerGuidance(paths, text); },
          answer: (id, choice) => { applyOwnerAnswer(paths, id, choice); }
        }
      });
      if (session === null) {
        process.on("SIGINT", onFallbackSigint);
        process.on("SIGTERM", onFallbackSigterm);
      }
      io.stdout = (message: string) => {
        logWriter?.write(message);
        if (session !== null) session.print(message);
        else rawStdout(message);
      };
      io.stderr = (message: string) => {
        logWriter?.write(message);
        if (session !== null) session.print(message);
        else rawStderr(message);
      };
      await loop.run(controller.signal);
    } catch (error) {
      session?.close();
      const formatted = `coord: ${error instanceof Error ? error.message : String(error)}\n`;
      logWriter?.write(formatted);
      rawStderr(formatted);
      logWriter?.writeExit(2);
      logWriter?.close();
      return 2;
    } finally {
      process.off("SIGINT", onFallbackSigint);
      process.off("SIGTERM", onFallbackSigterm);
      session?.close();
      io.stdout = rawStdout;
      io.stderr = rawStderr;
      await session?.settled();
    }
    // Wrap stdout/stderr for post-loop teardown messages if a logWriter is still open.
    if (logWriter) {
      io.stdout = (message: string) => {
        logWriter.write(message);
        rawStdout(message);
      };
      io.stderr = (message: string) => {
        logWriter.write(message);
        rawStderr(message);
      };
    }
    try {
      if (controller.signal.aborted) {
        logWriter?.writeExit(stopCode);
        logWriter?.close();
        return stopCode;
      }
      const cursors = readCursorsState(paths);
      if (!cursors.completed) {
        logWriter?.writeExit(0);
        logWriter?.close();
        return 0;
      }
      return await detachCompletedIssue(paths, io, terminalBackend, logWriter);
    } finally {
      io.stdout = rawStdout;
      io.stderr = rawStderr;
      logWriter?.close();
    }
  };

  const canHostInControl = (adapter: TerminalAdapter): boolean =>
    adapter.hostConsole !== undefined &&
    (dependencies.terminalBackend !== undefined || process.env.VITEST === undefined);

  const callerHasTty = (): boolean => {
    if (dependencies.terminal !== undefined) {
      return dependencies.terminal.input.isTTY === true && dependencies.terminal.output.isTTY === true;
    }
    return process.env.VITEST === undefined && process.stdin.isTTY === true && process.stdout.isTTY === true;
  };

  const waitForCoordinatorProcessEnd = async (workspaceRoot: string, issue: number, maxWaitMs = 5_000): Promise<void> => {
    const startWait = Date.now();
    while (Date.now() - startWait < maxWaitMs) {
      if (inspectIssueClaims(workspaceRoot, issue, claimDeps).coordinator === null) return;
      await claimSleep(25);
    }
  };

  const followHostedCoordinator = async (paths: IssueRuntimePaths, adapter: TerminalAdapter): Promise<number> => {
    const follower = openCoordinatorLogFollower(paths);
    try {
      if (callerHasTty() && adapter.followConsole !== undefined) {
        await adapter.followConsole({ issue: paths.issue, env: io.env });
        const snap = follower.snapshot();
        if (snap.exitCode !== null) {
          const tail = tailCoordinatorLogLines(snap.lines);
          if (tail !== "") io.stdout(tail);
          await waitForCoordinatorProcessEnd(paths.coordRoot, paths.issue);
          return snap.exitCode;
        }
        const live = inspectIssueClaims(paths.coordRoot, paths.issue, claimDeps).coordinator;
        if (live !== null) {
          io.stdout(
            `Coordinator for issue ${paths.issue} is still running in the background. ` +
              `Run \`coord ${paths.issue}\` (or \`${issueCommand("run", paths.issue, paths.coordRoot)}\`) to return to the console.\n`
          );
          return 0;
        }
        const tail = tailCoordinatorLogLines(snap.lines);
        if (tail !== "") {
          io.stdout(tail);
        } else if (!follower.opened) {
          const paneOut = await adapter.capturePane(`${adapter.sessionName(paths.issue)}:control.0`).catch(() => "");
          if (paneOut.trim() !== "") io.stdout(paneOut.endsWith("\n") ? paneOut : `${paneOut}\n`);
        }
        return (await adapter.controlPaneExitCode?.(paths.issue)) ?? 1;
      }

      // Redirected caller: stream log to stdout and forward SIGINT / SIGTERM.
      const forwardSignal = (sig: NodeJS.Signals) => {
        const live = inspectIssueClaims(paths.coordRoot, paths.issue, claimDeps).coordinator;
        if (live) signalProcess(live.pid, sig);
      };
      const onSigint = () => forwardSignal("SIGINT");
      const onSigterm = () => forwardSignal("SIGTERM");
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);
      try {
        for (;;) {
          const { exitCode } = follower.poll((chunk) => io.stdout(chunk));
          const live = inspectIssueClaims(paths.coordRoot, paths.issue, claimDeps).coordinator;
          if (exitCode !== null && live === null) {
            follower.poll((chunk) => io.stdout(chunk));
            return exitCode;
          }
          if (live === null) {
            const finalPoll = follower.poll((chunk) => io.stdout(chunk));
            if (finalPoll.exitCode !== null) return finalPoll.exitCode;
            return (await adapter.controlPaneExitCode?.(paths.issue)) ?? 1;
          }
          await claimSleep(40);
        }
      } finally {
        process.off("SIGINT", onSigint);
        process.off("SIGTERM", onSigterm);
      }
    } finally {
      follower.close();
    }
  };

  const hostCoordinatorAndWaitHandover = async (
    paths: IssueRuntimePaths,
    adapter: TerminalAdapter,
    launcherClaim: ClaimHandle
  ): Promise<{ ok: true } | { ok: false; exitCode: number }> => {
    const hostedArgv = [
      process.execPath,
      coordCliEntry(),
      "run",
      "--hosted-console",
      "--issue",
      String(paths.issue),
      "--coord-runtime",
      paths.coordRoot,
      ...(ownerUi ? ["--owner-ui", ownerUi] : []),
      ...(verboseState.enabled ? ["--verbose"] : [])
    ];
    try {
      await adapter.hostConsole!({
        issue: paths.issue,
        argv: hostedArgv,
        cwd: io.cwd,
        env: { ...io.env, [CLAIM_HANDOVER_ENV]: launcherClaim.record.token }
      });
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const claims = inspectIssueClaims(paths.coordRoot, paths.issue, claimDeps);
        if (claims.coordinator && claims.coordinator.token !== launcherClaim.record.token) {
          return { ok: true };
        }
        const deadExit = await adapter.controlPaneExitCode?.(paths.issue);
        if (deadExit !== null && deadExit !== undefined) {
          break;
        }
        const log = readCoordinatorLog(paths);
        if (log?.exitCode !== null && log?.exitCode !== undefined) {
          break;
        }
        await claimSleep(40);
      }
      const log = readCoordinatorLog(paths);
      const paneExit = await adapter.controlPaneExitCode?.(paths.issue);
      if (log && log.lines.length > 0) {
        io.stderr(tailCoordinatorLogLines(log.lines));
      } else {
        const captured = await adapter.capturePane(`${adapter.sessionName(paths.issue)}:control.0`).catch(() => "");
        if (captured.trim() !== "") io.stderr(captured.endsWith("\n") ? captured : `${captured}\n`);
      }
      const code = log?.exitCode ?? paneExit ?? 1;
      return { ok: false, exitCode: code === 0 ? 1 : code };
    } finally {
      launcherClaim.release();
    }
  };

  /**
   * Claim the issue or wait behind an active startup. Returns `{ kind: "join", paths }`
   * when a coordinator is already live, or `{ kind: "claimed", claim }` when this
   * caller holds the exclusive start claim.
   */
  const acquireStartOrJoin = async (
    workspaceRoot: string,
    issue: number,
    resolveExisting: () => IssueRuntimePaths | null
  ): Promise<{ kind: "join"; paths: IssueRuntimePaths } | { kind: "claimed"; claim: ClaimHandle }> => {
    for (;;) {
      const attempt = await acquireCoordinatorClaim({
        workspaceRoot,
        scope: { kind: "issue", issue },
        purpose: "start",
        deps: claimDeps
      });
      if (attempt.status === "claimed") {
        return { kind: "claimed", claim: attempt.handle };
      }
      if (attempt.status === "occupied") {
        const active = attempt.owner;
        if (active.purpose === "coordinator" && active.issue === issue) {
          const paths = resolveExisting();
          if (paths !== null) return { kind: "join", paths };
        }
        if (active.purpose === "start" && active.issue === issue) {
          for (;;) {
            const current = inspectIssueClaims(workspaceRoot, issue, claimDeps);
            if (current.coordinator !== null || current.starting?.token !== active.token) break;
            await claimSleep(50);
          }
          continue;
        }
        const subject = active.issue !== null ? `issue ${active.issue}` : "this workspace";
        throw new Error(
          `Cannot start or run issue ${issue}: ${subject} is busy (${active.purpose}, pid ${active.pid}).`
        );
      }
      throw new Error(`Timed out waiting to claim issue ${issue}; another operation is starting.`);
    }
  };

  const assertNoAutomatedSession = async (resolution: StartResolution): Promise<void> => {
    const sessions = new Map<string, number>();
    const currentIdentity = workspaceUiIdentity(resolution.runtimeRoot);
    for (const issue of listIssueNumbersInWorkspace(resolution.runtimeRoot)) {
      const paths = issueRuntimePaths(resolution.runtimeRoot, issue);
      // A flat root can be supplied explicitly with a config stored elsewhere.
      // Keep incomplete issue dirs conservative, but do not let durable state
      // that identifies another config create a cross-product false conflict.
      if (existsSync(paths.start) && !matchesConfig(paths, resolution.configPath)) continue;
      sessions.set(sessionName(issue, currentIdentity), issue);
    }

    const installed = workspaceLocationFromConfig(resolution.configPath);
    if (installed.layout === "nested" && resolve(installed.workspaceRoot) === resolve(resolution.runtimeRoot)) {
      const legacyIdentity = workspaceUiIdentity(installed.coordRoot);
      for (const issue of listIssueNumbersInWorkspace(installed.coordRoot)) {
        if (matchesConfig(issueRuntimePaths(installed.coordRoot, issue), resolution.configPath)) {
          sessions.set(sessionName(issue, legacyIdentity), issue);
        }
      }
    }

    for (const [candidate, issue] of sessions) {
      if (await sessionExists(candidate)) {
        throw new Error(
          `Issue ${issue} is running for this workspace (session ${candidate}). ` +
            `Run \`coord detach ${issue}\` before \`coord manual\`.`
        );
      }
    }
  };

  const startIssue = async (
    issue: number,
    resolution: StartResolution,
    { agents, roster }: ReturnType<typeof resolveIssueAgents>,
    startOptions: { openViews?: boolean } = {}
  ): Promise<{ paths: IssueRuntimePaths; loop: CliRunLoop }> => {
    const { configPath, config, profile } = resolution;
    if (profile === "solo" && roster.length > 1) {
      throw new Error("The solo profile requires one agent. Pass a single ID to --agents or choose --profile reviewed or --profile consensus.");
    }
    if (roster.length === 0) throw new Error(`Profile ${profile} requires at least one configured agent.`);
    await assertNoManualSession(resolution.runtimeRoot, manualCleanup(config, configPath));
    for (const agent of roster) resolveAgentLauncher(agent);
    assertNodePinsInstalled(roster.map((agent) => agent.root), io.env);
    const grok = roster.find((agent) => isGrokSeat(agent.id));
    if (grok) await checkGrokHost(grok.root, runner, io.env);
    const postComplete = config.postComplete ?? [];
    const productRoot = postComplete.length ? postCompleteProductRoot(config, configPath, io.cwd) : undefined;
    for (const hook of postComplete) {
      if (!postCompleteCwd(hook.argv[0]!, productRoot, configPath)) {
        throw new Error(`Post-completion hook '${hook.name}' needs the owner checkout for '${hook.argv[0]}'. Start from the owner checkout or declare an absolute executable.`);
      }
    }
    const coordRoot = resolveSafeCoordRoot({
      coordRoot: resolution.runtimeRoot,
      agentRoots: agents.map((agent) => agent.root),
      create: false
    });
    // Resolved once here and then frozen into start.json: every later command
    // for this issue reads it from there, not from a config that may move.
    const completesRoot = resolveSafeCompletesRoot({
      completesRoot: config.completesRoot ?? defaultCompletesRoot(coordRoot),
      coordRoot,
      agentRoots: agents.map((agent) => agent.root),
      create: true
    });
    const paths = issueRuntimePaths(coordRoot, issue, completesRoot);
    if (existsSync(paths.issueRoot)) {
      throw new Error(`Runtime state already exists for issue ${issue}. Use coord ${issue} to resume or abandon it explicitly.`);
    }
    if (existsSync(paths.completesIssueRoot)) {
      throw new Error(
        `A completion mailbox already exists for issue ${issue} at ${paths.completesIssueRoot}. ` +
          "Wipe it with coord wipe-issue before starting; a stale receipt there would be read as completion intent."
      );
    }
    if (grok) assertGrokLaunchReady({ paths, agent: grok, host: grokHost });
    // A session left by a wiped or failed start would only be found after the
    // clones were switched and runtime created; catch it before any effect.
    const leftover = sessionName(issue, paths);
    if (await sessionExists(leftover)) {
      if (!(await confirm(`Session ${leftover} for issue ${issue} is still open with no runtime state. Close it and start fresh?`))) {
        throw new Error(`Session ${leftover} is left over from an earlier run of issue ${issue}. Run \`coord detach ${issue}\` first.`);
      }
      await terminalBackend.detachIssue({ issue, agentIds: agents.map((agent) => agent.id), ...issueTerminalWorkspace(paths, ownerUi, config.ownerUi), log: io.stdout });
    }

    const githubAccount = config.github?.account ?? null;
    const access = githubAccount === null ? null :
      await preflightGitHubAccount({ account: githubAccount, origin: config.origin, agents: roster, configPath });
    const githubRunner = withGitHubAccount(runner, githubAccount);
    const snapshot = await fetchGitHubIssue({ origin: config.origin, issue, cwd: io.cwd, runner: githubRunner });
    const snapshotBytes = renderGitHubIssueSnapshot(snapshot);
    let digest = automationDigestMaterial(configPath, config, issue, snapshotBytes);
    const baselineResult = await githubRunner(
      ["git", "ls-remote", "--exit-code", config.origin, `refs/heads/${config.baseBranch}`],
      io.cwd
    );
    if (baselineResult.exitCode !== 0) throw new Error(`Cannot resolve origin baseline: ${baselineResult.stderr.trim()}`);
    const baselineSha = baselineResult.stdout.trim().split(/\s+/)[0];
    const parsedBaseline = gitShaSchema.safeParse(baselineSha);
    if (!parsedBaseline.success) throw new Error("Origin returned an invalid baseline SHA.");
    const trustedSourceResult = await runner(["git", "rev-parse", "--verify", "HEAD^{commit}"], coordinatorSourceRoot);
    if (trustedSourceResult.exitCode !== 0) {
      throw new Error(`Cannot resolve trusted coordinator source commit: ${trustedSourceResult.stderr.trim()}`);
    }
    const trustedSourceCommit = gitShaSchema.safeParse(trustedSourceResult.stdout.trim());
    if (!trustedSourceCommit.success) throw new Error("Coordinator source checkout returned an invalid trusted commit SHA.");

    const prepared = prepareAgentIssueBranches({
      agents: roster,
      issue,
      branchTemplate: config.branch,
      baselineSha: parsedBaseline.data,
      baseBranch: config.baseBranch,
      log: io.stdout
    });
    assertNodePinsInstalled(roster.map((agent) => agent.root), io.env);

    prepareDependencies(config.dependencyInstall, prepared.filter((entry) => entry.action !== "skipped-missing"), effectOptions(io.stdout, false));
    const effective = activateCheckAdditions(roster[0]!.root, parsedBaseline.data, config);
    persistCheckAdditions(configPath, effective.active);
    if (effective.active.length) digest = automationDigestMaterial(configPath, config, issue, snapshotBytes);
    for (const reason of effective.pending) io.stdout(`Pending check: ${reason}\n`);
    if (effective.checks.length === 0) io.stdout(`${NO_CHECKS}\n`);

    // Do this before resumable state exists: attach/recovery must not launch a
    // pane while a fresh-start updater is still replacing its executable.
    const agentVersions = await updateAgentVersions(roster, runner, io);
    let effects: { cleanup: () => Promise<void> } | null = null;
    createIssueRuntime(paths, roster.map((agent) => agent.id));
    try {
      atomicWriteJson(paths.coordRoot, paths.issueSnapshot, snapshot);
      initializeOperationalState(paths, {
        ownerUi: resolveOwnerUi(config.ownerUi, ownerUi),
        issue,
        issueSessionId: `issue-${issue}:${parsedBaseline.data}`,
        baselineSha: parsedBaseline.data,
        profile,
        originalRoster: roster.map((agent) => agent.id),
        branchTemplate: config.branch,
        baseBranch: config.baseBranch,
        maxRevisionRounds: config.maxRevisionRounds,
        // Only runs started with a frozen preference have a final review.
        ...(profile === "consensus" ? { finalReviewer: config.finalReviewer ?? "antigravity" } : {}),
        prPolicy: config.prPolicy,
        automationDigest: digest.digest,
        automationDigestScheme: "sha256-length-prefixed-v1",
        automationDigestSources: digest.sources,
        trustedSourceCommit: trustedSourceCommit.data,
        origin: config.origin,
        ...(access === null ? {} : { githubAccount: access.account, githubProfile: access.profile }),
        coordRoot,
        configPath,
        agents: roster,
        agentVersions,
        checks: effective.checks,
        ...(config.dependencyInstall && { dependencyInstall: config.dependencyInstall }),
        ...(postComplete.length ? { postComplete, project: config.project, productRoot } : {}),
        verify: config.verify,
        pendingChecks: effective.pending,
        documentation: config.documentation,
        ...(config.verification === undefined ? {} : {
          verification: config.verification,
          verificationDigest: sha256(JSON.stringify({ verification: config.verification, checks: effective.checks,
            documentation: config.documentation ?? null }))
        }),
        workflowCriticalPrefixes: config.workflowCriticalPrefixes,
        workflowCriticalFiles: config.workflowCriticalFiles,
        pollIntervalMs: config.pollIntervalMs,
        contextPaths: config.contextPaths
      });
      initializeAgentLifecycle(paths, roster.map((agent) => agent.id));
      // The issue branch may carry other files, and the granted directories exist only now.
      if (grok) assertGrokLaunchReady({ paths, agent: grok, host: grokHost });
      // Start the CLIs only after their owner runtime exists. SessionStart
      // hooks can then establish a durable handshake instead of racing start.
      effects = await startEffects({
        paths,
        issue,
        origin: config.origin,
        githubAccount,
        githubProfile: access?.profile,
        agents: roster,
        openViews: startOptions.openViews,
        log: io.stdout,
        warn: io.stderr
      });
    } catch (error) {
      rmSync(paths.issueRoot, { recursive: true, force: true });
      // The mailbox is a separate tree, so the rollback has to name it too.
      // startIssue refuses to run when either tree already exists, so an orphan
      // drop directory from a failed start would block the retry it invites.
      removeIssueMailbox(paths);
      if (effects !== null) {
        try {
          await effects.cleanup();
        } catch (cleanupError) {
          io.stderr(
            `coord: startup cleanup also failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}\n`
          );
        }
      }
      throw error;
    }
    let initialLoop: CliRunLoop;
    try {
      initialLoop = makeRunLoop(paths);
      await initialLoop.reportStartup?.();
      await initialLoop.runTick();
    } catch (error) {
      throw new Error(
        `Issue ${issue} was started durably at ${paths.issueRoot}, but its initial tick failed; ` +
          `resume with ${issueCommand("run", issue, paths.coordRoot)}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    io.stdout(`Started issue ${issue} (${profile}) at ${paths.issueRoot}.\n`);
    return { paths, loop: initialLoop };
  };
  const [command, ...rest] = argv;
  if (command === "owner-ui") return viewerCommand(rest[0], rest[1]);
  if (command === "remote") {
    return runRemoteCommand(rest, {
      io: { stdout: io.stdout, stderr: io.stderr, env: io.env },
      ...dependencies.remoteOptions
    });
  }
  const helpTarget = command === "help" ? rest[0] : rest.includes("--help") || rest.includes("-h") ? command : undefined;
  if (helpTarget !== undefined) {
    if (helpTarget === "remote") {
      io.stdout(`${commandDescriptions.remote}\n\n${remoteUsage}`);
      return 0;
    }
    const description = commandDescriptions[helpTarget];
    if (description === undefined) { io.stderr(`Unknown command ${JSON.stringify(helpTarget)}. Use coord --help.\n`); return 2; }
    io.stdout(`${description}\n\n${help}`);
    return 0;
  }
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    io.stdout(help);
    return 0;
  }
  if (command === "--version" || command === "-V" || command === "version") {
    io.stdout(`${packageVersion(coordinatorSourceRoot)}\n`);
    return 0;
  }

  try {
    const analyticsRoots: string[] = [];
    const parsed = parseArgs(rest, booleanFlags[command] ?? [], command === "analytics" ? analyticsRoots : undefined);

    if (parsed.flags.has("owner-ui")) {
      const selected = ownerUiKindSchema.safeParse(parsed.flags.get("owner-ui"));
      if (!selected.success) throw new Error("--owner-ui must be terminal, xterm or none.");
      ownerUi = selected.data;
    }
    if (/^[0-9]+$/.test(command)) {
      allowedFlags(parsed, ["product", "profile", "agents", "config", "coord-runtime", "verbose", "owner-ui"]);
      if (parsed.positionals.length !== 0) throw new Error("coord <issue> takes no additional positional arguments.");
      verboseState.enabled = flagIsSet(parsed, "verbose");
      const issue = parseIssue(command);
      const initialResolution = resolveStart(parsed, io);
      const agentList = parsed.flags.get("agents");
      // Validate flag values before taking the claim.
      resolveIssueAgents(initialResolution, agentList);

      const acquired = await acquireStartOrJoin(
        initialResolution.runtimeRoot,
        issue,
        () => existingIssueRuntime(resolveStart(parsed, io), issue)
      );
      if (acquired.kind === "join") {
        if (agentList !== undefined) {
          const selected = resolveIssueAgents(resolveStart(parsed, io), agentList).roster;
          const saved = readStartState(acquired.paths).originalRoster;
          if (selected.length !== saved.length || selected.some((agent, index) => agentSeat(agent.id) !== agentSeat(saved[index]!))) {
            throw new Error(`Issue ${issue} started with agents ${saved.join(", ")}. Use coord ${issue} to resume with its saved roster.`);
          }
        }
        await attachIssue(acquired.paths, { openViews: true });
        const adapter = terminalBackend.create(issueTerminalWorkspace(acquired.paths, ownerUi));
        return await followHostedCoordinator(acquired.paths, adapter);
      }

      const claim = acquired.claim;
      let releaseInFinally = true;
      try {
        // Re-read config and issue state after claiming.
        const resolution = resolveStart(parsed, io);
        const issueAgents = resolveIssueAgents(resolution, agentList);
        const existing = existingIssueRuntime(resolution, issue);
        if (existing !== null) {
          if (agentList !== undefined) {
            const selected = issueAgents.roster;
            const saved = readStartState(existing).originalRoster;
            if (selected.length !== saved.length || selected.some((agent, index) => agentSeat(agent.id) !== agentSeat(saved[index]!))) {
              throw new Error(`Issue ${issue} started with agents ${saved.join(", ")}. Use coord ${issue} to resume with its saved roster.`);
            }
          }
          await assertNoManualSession(resolution.runtimeRoot, manualCleanup(resolution.config, resolution.configPath));
          const cursors = readCursorsState(existing);
          if (cursors.completed || cursors.abandoned) {
            claim.release();
            releaseInFinally = false;
            return await runIssue(existing);
          }
          const adapter = terminalBackend.create(issueTerminalWorkspace(existing, ownerUi));
          if (!canHostInControl(adapter)) {
            return await runIssue(existing);
          }
          await attachIssue(existing, { openViews: true });
          releaseInFinally = false;
          const handed = await hostCoordinatorAndWaitHandover(existing, adapter, claim);
          if (!handed.ok) return handed.exitCode;
          return await followHostedCoordinator(existing, adapter);
        }

        const started = await startIssue(issue, resolution, issueAgents);
        const adapter = terminalBackend.create(issueTerminalWorkspace(started.paths, ownerUi));
        if (!canHostInControl(adapter)) {
          return await runIssue(started.paths, started.loop);
        }
        releaseInFinally = false;
        const handed = await hostCoordinatorAndWaitHandover(started.paths, adapter, claim);
        if (!handed.ok) return handed.exitCode;
        return await followHostedCoordinator(started.paths, adapter);
      } finally {
        if (releaseInFinally) claim.release();
      }
    }

    if (command === "manual") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", "owner-ui"]);
      if (parsed.positionals.length !== 0) throw new Error("manual takes no positional arguments.");
      const resolution = resolveStart(parsed, io);
      const agents = resolvedAgents(resolution);
      if (agents.length === 0) throw new Error("Manual mode requires at least one configured agent.");
      for (const agent of agents) resolveAgentLauncher(agent);
      assertNodePinsInstalled(agents.map((agent) => agent.root), io.env);
      const grok = agents.find((agent) => isGrokSeat(agent.id));
      const workspaceRoot = resolveSafeCoordRoot({
        coordRoot: resolution.runtimeRoot,
        agentRoots: agents.map((agent) => agent.root),
        create: false
      });
      const identity = workspaceUiIdentity(workspaceRoot);
      await assertNoAutomatedSession({ ...resolution, runtimeRoot: workspaceRoot });
      if (grok) await checkGrokHost(grok.root, runner, io.env);
      const settings = resolveOwnerUi(resolution.config.ownerUi, ownerUi);
      const opened = await manualUi({ ...identity, root: workspaceRoot, settings, agents, log: io.stdout });
      reportOwnerAgentClients(opened, io.stdout);
      if (dependencies.manualUi === undefined) {
        const adapter = terminalBackend.create({ ...terminalWorkspace(identity), root: workspaceRoot, settings });
        if (adapter.confirmLaunch) {
          const checked = await adapter.confirmLaunch("manual", agents);
          if (reportLaunchFailures(checked, io.stderr)) {
            return 1;
          }
        }
      }
      io.stdout(
        `Manual mode ready in ${sessionName("manual", identity)} with ${agents.length} configured agent window(s).\n`
      );
      for (const { id } of agents) {
        const label = agentLabel(id);
        io.stdout(`First message for ${label}\nYou are ${label}. Use ${id}/<name> for my manual chat task unless I give you an issue branch. ` +
          `Prefix commits with "${label}: ". Follow hooks and create no coordinator evidence.\n`);
      }
      return 0;
    }

    if (command === "remote-host") {
      allowedFlags(parsed, []);
      if (parsed.positionals.length !== 1) throw new Error("remote-host requires one encoded payload.");
      let decoded: { key?: unknown; repository?: unknown };
      try {
        decoded = JSON.parse(Buffer.from(parsed.positionals[0]!, "base64url").toString("utf8")) as {
          key?: unknown;
          repository?: unknown;
        };
      } catch {
        throw new Error("Invalid remote-host payload.");
      }
      if (typeof decoded.key !== "string" || typeof decoded.repository !== "string" || decoded.repository === "") {
        throw new Error("Invalid remote-host request.");
      }
      const rawStdout = io.stdout;
      const rawStderr = io.stderr;
      const safeErr = (message: string) => {
        try { rawStderr(message); } catch { /* ignore closed SSH output during handover */ }
      };
      const ignoreHup = () => undefined;
      const ignoreStreamError = () => undefined;
      process.on("SIGHUP", ignoreHup);
      process.stdout?.on?.("error", ignoreStreamError);
      process.stderr?.on?.("error", ignoreStreamError);

      io.stdout = safeErr;
      io.stderr = safeErr;
      ownerUi = "xterm";

      try {
        const baseDir = io.env.HOME || homedir();
        const productPath = resolve(baseDir, decoded.repository);
        const remoteFlags = new Map<string, string>([["product", productPath]]);
        const initialResolution = resolveStart({ positionals: [], flags: remoteFlags }, io);

        if (decoded.key === "manual") {
          const agents = resolvedAgents(initialResolution);
          if (agents.length === 0) throw new Error("Manual mode requires at least one configured agent.");
          for (const agent of agents) resolveAgentLauncher(agent);
          assertNodePinsInstalled(agents.map((agent) => agent.root), io.env);
          const grok = agents.find((agent) => isGrokSeat(agent.id));
          const workspaceRoot = resolveSafeCoordRoot({
            coordRoot: initialResolution.runtimeRoot,
            agentRoots: agents.map((agent) => agent.root),
            create: false
          });
          const identity = workspaceUiIdentity(workspaceRoot);
          await assertNoAutomatedSession({ ...initialResolution, runtimeRoot: workspaceRoot });
          if (grok) await checkGrokHost(grok.root, runner, io.env);
          const settings = resolveOwnerUi(initialResolution.config.ownerUi, "xterm");
          const adapter = terminalBackend.create({ ...terminalWorkspace(identity), root: workspaceRoot, settings });
          await adapter.preflight(agents);
          await adapter.ensureSession("manual", agents);
          if (adapter.confirmLaunch) {
            const checked = await adapter.confirmLaunch("manual", agents);
            if (reportLaunchFailures(checked, safeErr)) {
              return 1;
            }
          }
          if (!adapter.remoteLink) throw new Error("Browser viewer remote link is unavailable.");
          const url = await adapter.remoteLink("manual", agents);
          try { rawStdout(`${REMOTE_LINK_PREFIX} ${url}\n`); } catch { /* caller closed */ }
          return 0;
        }

        const issue = parseIssue(decoded.key);
        const acquired = await acquireStartOrJoin(
          initialResolution.runtimeRoot,
          issue,
          () => existingIssueRuntime(resolveStart({ positionals: [], flags: remoteFlags }, io), issue)
        );
        let paths: IssueRuntimePaths;
        let completed = false;

        if (acquired.kind === "join") {
          paths = acquired.paths;
          await attachIssue(paths, { openViews: false });
        } else {
          const claim = acquired.claim;
          let releaseInFinally = true;
          try {
            const resolution = resolveStart({ positionals: [], flags: remoteFlags }, io);
            const issueAgents = resolveIssueAgents(resolution, undefined);
            const existing = existingIssueRuntime(resolution, issue);
            if (existing !== null) {
              const cursors = readCursorsState(existing);
              if (cursors.abandoned) {
                throw new Error(`Issue ${issue} was abandoned; wipe or start a new issue.`);
              }
              if (cursors.completed) {
                paths = existing;
                completed = true;
                claim.release();
                releaseInFinally = false;
              } else {
                paths = existing;
                await attachIssue(paths, { openViews: false });
                const adapter = terminalBackend.create(issueTerminalWorkspace(paths, "xterm"));
                if (!canHostInControl(adapter)) {
                  throw new Error("Terminal backend cannot host a remote coordinator.");
                }
                releaseInFinally = false;
                const handed = await hostCoordinatorAndWaitHandover(paths, adapter, claim);
                if (!handed.ok) return handed.exitCode;
              }
            } else {
              const started = await startIssue(issue, resolution, issueAgents, { openViews: false });
              paths = started.paths;
              const adapter = terminalBackend.create(issueTerminalWorkspace(paths, "xterm"));
              if (!canHostInControl(adapter)) {
                throw new Error("Terminal backend cannot host a remote coordinator.");
              }
              releaseInFinally = false;
              const handed = await hostCoordinatorAndWaitHandover(paths, adapter, claim);
              if (!handed.ok) return handed.exitCode;
            }
          } finally {
            if (releaseInFinally) claim.release();
          }
        }

        const start = readStartState(paths);
        const cursors = readCursorsState(paths);
        const activeAgents = start.agents.filter((agent) => cursors.activeRoster.includes(agent.id));
        const xtermAdapter = terminalBackend.create(issueTerminalWorkspace(paths, "xterm"));
        if (!xtermAdapter.remoteLink) throw new Error("Browser viewer remote link is unavailable.");
        const url = await xtermAdapter.remoteLink(issue, activeAgents, { completed: completed || cursors.completed });
        try { rawStdout(`${REMOTE_LINK_PREFIX} ${url}\n`); } catch { /* caller closed */ }
        return 0;
      } finally {
        io.stdout = rawStdout;
        io.stderr = rawStderr;
        process.off("SIGHUP", ignoreHup);
        process.stdout?.off?.("error", ignoreStreamError);
        process.stderr?.off?.("error", ignoreStreamError);
      }
    }

    if (command === "auth") {
      const subcommand = parsed.positionals[0];
      if (subcommand === "git-credential") {
        // Git's credential helper protocol; invoked by Git, never by owners.
        allowedFlags(parsed, ["account"]);
        const account = githubLoginSchema.parse(requireFlag(parsed, "account"));
        const response = await gitCredentialResponse({
          operation: parsed.positionals[1] ?? "", request: io.stdin(), account, runner, cwd: io.cwd,
          grokToken: grokSessionToken(account, io)
        });
        io.stdout(response.stdout);
        io.stderr(response.stderr);
        return 0;
      }
      if (subcommand !== "status" && subcommand !== "login") throw new Error("auth requires status, login, or git-credential.");
      if (parsed.positionals.length !== 1) throw new Error(`auth ${subcommand} takes no further positional arguments.`);
      allowedFlags(parsed, ["product", "config", "coord-runtime", ...(subcommand === "login" ? ["with-token"] : [])]);
      const resolution = resolveStart(parsed, io);
      const account = resolution.config.github?.account;
      io.stdout(`Workspace: ${resolution.configPath}\n`);
      if (account === undefined) {
        const message = "GitHub account: none selected; gh and git use ambient credentials.\n" +
          "Select one with: coord onboard <repository> --github-account <login>\n";
        if (subcommand === "status") { io.stdout(message); return 0; }
        throw new Error(message.trim());
      }
      io.stdout(`GitHub account: ${account}\nRepository: ${githubRepositoryFromOrigin(resolution.config.origin) ?? resolution.config.origin}\n`);
      try {
        if (subcommand === "login") await signInGitHub(account, flagIsSet(parsed, "with-token"));
        const access = await preflightGitHubAccount({ account, origin: resolution.config.origin,
          agents: resolvedAgents(resolution), configPath: resolution.configPath });
        io.stdout(`Status: authenticated as ${access.login}; repository access verified; agent clones wired.\n`);
        return 0;
      } catch (error) {
        io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
    }

    if (command === "onboard") {
      allowedFlags(parsed, ["coord-runtime", "completes-root", "clone-root", "agents", "profile", "declare", "github-account", "base-branch",
        "owner-ui", ...(booleanFlags.onboard ?? [])]);
      if (parsed.positionals.length !== 1) throw new Error("onboard requires exactly one repository path.");
      const agents = (parsed.flags.get("agents") ?? DEFAULT_AGENTS.join(","))
        .split(",")
        .map((agent) => agent.trim())
        .filter((agent) => agent !== "");
      if (agents.length === 0) throw new Error("--agents requires at least one agent id.");
      const profile = workflowProfile(parsed.flags.get("profile") ?? "consensus");
      // Explicit, then saved (install carries it forward), then asked: verified before any effect.
      const saved = savedGitHubAccount(resolve(io.cwd, parsed.positionals[0] as string),
        parsed.flags.has("coord-runtime") ? resolve(io.cwd, requireFlag(parsed, "coord-runtime")) : undefined);
      const { productRoot, config: savedChecks } = saved;
      const githubAccount = parsed.flags.get("github-account") ?? saved.account ?? await chooseOnboardAccount();
      const githubProfile = githubAccount === undefined ? undefined : await verifyInstallAccount(githubAccount, productRoot, undefined);
      const baseBranch = await resolveInstallBaseBranch(productRoot, undefined, githubAccount, parsed.flags.get("base-branch"));
      readPreviousConfig(resolve(saved.coordRoot, "config.json"));
      const checkDeclaration = parsed.flags.has("declare") ? readDeclaration(resolve(io.cwd, requireFlag(parsed, "declare"))) : null;
      const canSelectChecks = dependencies.ask !== undefined ||
        (process.env.VITEST === undefined && process.stdin.isTTY === true && process.stdout.isTTY === true);
      const origin = localConfigGet(productRoot, "remote.origin.url");
      const selection = await chooseProjectChecks(productRoot, checkDeclaration, settingsForOrigin(savedChecks, origin),
        canSelectChecks ? { choose, ask: dependencies.ask ?? defaultAsk, print: io.stdout } : undefined, agents);
      const result = onboard({
        ownerUi,
        terminalProfiles: !flagIsSet(parsed, "no-terminal-profiles"),
        terminalProfileHost: dependencies.terminalProfileHost,
        githubProfile,
        checkSettings: selection,
        reviewedInstall: { origin, saved: savedChecks, declared: checkDeclaration, decision: selection.decision },
        replaceCheckSettings: selection.changed,
        baseBranch,
        ...(githubAccount === undefined ? {} : { githubAccount }),
        coordRoot: saved.coordRoot,
        installRoot: coordinatorSourceRoot,
        productRoot,
        agents,
        profile,
        ...(parsed.flags.has("declare") ? { declarePath: resolve(io.cwd, requireFlag(parsed, "declare")) } : {}),
        ...(parsed.flags.has("completes-root")
          ? { completesRoot: resolve(io.cwd, requireFlag(parsed, "completes-root")) }
          : {}),
        ...(parsed.flags.has("clone-root") ? { cloneRoot: resolve(io.cwd, requireFlag(parsed, "clone-root")) } : {}),
        ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
        log: io.stdout
      });
      (result.doctor.exitCode === 0 ? io.stdout : io.stderr)(renderDoctorReport(result.doctor));
      if (githubAccount === undefined) {
        io.stdout("No GitHub account selected; gh and git use ambient credentials. Select one with --github-account <login>.\n");
      }
      return result.doctor.exitCode;
    }

    if (command === "install") {
      allowedFlags(parsed, [
        "product",
        "coord-runtime",
        "completes-root",
        "agents",
        "profile",
        "clone-root",
        "declare",
        "origin",
        "base-branch",
        "github-account",
        "owner-ui", ...(booleanFlags.install ?? [])
      ]);
      if (parsed.positionals.length !== 0) throw new Error("install takes no positional arguments.");
      const agents = requireFlag(parsed, "agents")
        .split(",")
        .map((agent) => agent.trim())
        .filter((agent) => agent !== "");
      if (agents.length === 0) throw new Error("--agents requires at least one agent id.");
      const profile = parsed.flags.get("profile") ?? "consensus";
      if (!(profile === "solo" || profile === "reviewed" || profile === "consensus")) {
        throw new Error("--profile must be solo, reviewed, or consensus.");
      }
      const installProduct = resolve(io.cwd, requireFlag(parsed, "product"));
      const installRuntime = resolve(io.cwd, requireFlag(parsed, "coord-runtime"));
      const installAccount = parsed.flags.get("github-account");
      // A repair keeps the saved account, so it is verified before any effect too.
      const effectiveAccount = installAccount ?? savedGitHubAccount(installProduct, installRuntime).account;
      const githubProfile = effectiveAccount === null || flagIsSet(parsed, "dry-run") ? undefined :
        await verifyInstallAccount(effectiveAccount, installProduct, parsed.flags.get("origin"));
      const baseBranch = await resolveInstallBaseBranch(
        installProduct, parsed.flags.get("origin"), effectiveAccount, parsed.flags.get("base-branch")
      );
      install({
        ownerUi,
        terminalProfiles: !flagIsSet(parsed, "no-terminal-profiles"),
        terminalProfileHost: dependencies.terminalProfileHost,
        installRoot: coordinatorSourceRoot,
        productRoot: installProduct,
        githubProfile,
        ...(installAccount === undefined ? {} : { githubAccount: installAccount }),
        coordRoot: installRuntime,
        agents,
        profile,
        ...(parsed.flags.has("completes-root")
          ? { completesRoot: resolve(io.cwd, requireFlag(parsed, "completes-root")) }
          : {}),
        ...(parsed.flags.has("clone-root") ? { cloneRoot: resolve(io.cwd, requireFlag(parsed, "clone-root")) } : {}),
        ...(parsed.flags.has("declare") ? { declarePath: resolve(io.cwd, requireFlag(parsed, "declare")) } : {}),
        ...(parsed.flags.has("origin") ? { origin: requireFlag(parsed, "origin") } : {}),
        baseBranch,
        writeProduct: flagIsSet(parsed, "write-product"),
        vendor: flagIsSet(parsed, "vendor"),
        bootstrap: flagIsSet(parsed, "bootstrap-coordination"),
        dryRun: flagIsSet(parsed, "dry-run"),
        ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
        log: io.stdout
      });
      return 0;
    }

    if (command === "uninstall") {
      allowedFlags(parsed, ["product", "project", "coord-runtime", ...(booleanFlags.uninstall ?? [])]);
      if (parsed.positionals.length !== 0) throw new Error("uninstall takes no positional arguments.");
      uninstall({
        terminalBackend,
        ...(claimDeps === undefined ? {} : { claimDeps }),
        coordRoot: resolve(io.cwd, requireFlag(parsed, "coord-runtime")),
        ...(parsed.flags.has("product") ? { productRoot: resolve(io.cwd, requireFlag(parsed, "product")) } : {}),
        ...(parsed.flags.has("project") ? { project: requireFlag(parsed, "project") } : {}),
        deleteClones: flagIsSet(parsed, "delete-clones"),
        wipeRuntime: flagIsSet(parsed, "wipe-runtime"),
        deleteCoordination: flagIsSet(parsed, "delete-coordination"),
        force: flagIsSet(parsed, "force"),
        dryRun: flagIsSet(parsed, "dry-run"),
        ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
        log: io.stdout
      });
      return 0;
    }

    if (command === "doctor") {
      allowedFlags(parsed, ["product", "project", "coord-runtime", "owner-ui"]);
      if (parsed.positionals.length !== 0) throw new Error("doctor takes no positional arguments.");
      if (ownerUi !== undefined && ownerUi !== "xterm") throw new Error("The standalone doctor probe requires --owner-ui xterm.");
      const productRoot = parsed.flags.has("product") ? resolve(io.cwd, requireFlag(parsed, "product")) : undefined;
      const runtime = parsed.flags.has("coord-runtime") ? resolve(io.cwd, requireFlag(parsed, "coord-runtime")) : undefined;
      let project = parsed.flags.has("project") ? requireFlag(parsed, "project") : undefined;
      if (ownerUi === "xterm") {
        // Only an absent installation permits a standalone probe. A broken locator still needs diagnosis.
        const repo = runtime ? null : worktreeRoot(productRoot ?? io.cwd);
        if (runtime && !project && !productRoot && existsSync(flatConfigPath(runtime))) {
          project = readConfig(flatConfigPath(runtime)).project;
        }
        const target = project ?? (productRoot && basename(productRoot));
        const installed = runtime
          ? target && resolveWorkspaceLocation(runtime, target, { acceptUnreadableFlat: true })
          : repo && (localConfigGet(repo, OWNER_WORKSPACE_CONFIG_KEY) ?? localConfigGet(repo, WORKSPACE_CONFIG_KEY));
        if (!installed) {
          io.stdout(xtermReport(runtime) + "\n");
          return 0;
        }
      }
      const located = runtime ? null : productRoot ? resolveWorkspaceFromProduct(productRoot) : resolveWorkspaceFromWorktree(io.cwd);
      const report = doctor({
        terminalProfileHost: dependencies.terminalProfileHost, ownerUi,
        coordRoot: located?.coordRoot ?? runtime!,
        productRoot,
        project: project ?? (located && !productRoot ? readConfig(located.configPath).project : undefined),
        ...(dependencies.home === undefined ? {} : { home: dependencies.home })
      });
      (report.exitCode === 0 ? io.stdout : io.stderr)(renderDoctorReport(report));
      return report.exitCode;
    }

    if (command === "grok-launch") {
      // Called by the generated Grok launcher, never by owners.
      allowedFlags(parsed, ["clone"]);
      if (parsed.positionals.length !== 0) throw new Error("grok-launch takes no positional arguments.");
      io.stdout(prepareGrokLaunch(resolve(io.cwd, requireFlag(parsed, "clone")), io, grokHost));
      return 0;
    }

    if (command === "git-guard") {
      const vendor = guardVendorSchema.safeParse(parsed.flags.get("vendor"));
      let response = shellGuardResponse(vendor.success ? vendor.data : "codex");
      try {
        allowedFlags(parsed, ["vendor", "clone"]);
        if (!vendor.success || parsed.positionals.length !== 0) throw new Error("invalid git-guard arguments");
        const payload = io.stdin();
        if (Buffer.byteLength(payload, "utf8") > AGENT_EVENT_MAX_BYTES) throw new Error("payload exceeds the git-guard bound");
        response = guardShellRequest({ vendor: vendor.data, clone: resolve(io.cwd, requireFlag(parsed, "clone")),
          raw: JSON.parse(payload) as unknown, env: io.env, warn: (message) => io.stderr(`coord git-guard: ${message}\n`) });
      } catch (error) {
        io.stderr(`coord git-guard: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      // Claude/Codex no-objection is empty stdout; the other vendors require
      // an explicit allow object. Deny responses are JSON for every vendor.
      if (Object.keys(response).length > 0) io.stdout(`${JSON.stringify(response)}\n`);
      return 0;
    }

    if (command === "containment-probe") {
      allowedFlags(parsed, ["clone", "issue", "resolved-git", "tool-result", "vendor-version"]);
      if (parsed.positionals.length !== 0) throw new Error("containment-probe takes no positional arguments");
      const toolResult = parsed.flags.get("tool-result") ?? "unknown";
      if (toolResult !== "hook-denied" && toolResult !== "shim-refused" && toolResult !== "executed" && toolResult !== "unknown") throw new Error("invalid --tool-result");
      const result = recordContainmentProbe({ clone: resolve(io.cwd, parsed.flags.get("clone") ?? "."), env: io.env,
        ...(parsed.flags.has("issue") ? { issue: parseIssue(requireFlag(parsed, "issue")) } : {}),
        resolvedGit: requireFlag(parsed, "resolved-git"), toolResult,
        vendorVersion: parsed.flags.get("vendor-version") ?? "unknown" });
      io.stdout(`${JSON.stringify(result)}\n`);
      return 0;
    }

    if (command === "agent-event") {
      allowedFlags(parsed, ["vendor", "clone", "agent", "issue", "event"]);
      if (parsed.positionals.length !== 0) throw new Error("agent-event takes no positional arguments.");
      // Lifecycle hooks are observational. A broken/missing runtime must never
      // block the vendor prompt or turn-stop path.
      let response = "{}";
      let displayOnly = false;
      try {
        const vendor = lifecycleVendorSchema.parse(requireFlag(parsed, "vendor"));
        const explicitEvent = parsed.flags.has("event") ? requireFlag(parsed, "event") : undefined;
        // Establish the fail-open Stop response before parsing or validating
        // the observation. Coordinator state errors must never trap the CLI.
        if (vendor === "antigravity" && explicitEvent?.toLowerCase() === "stop") {
          response = JSON.stringify({ decision: "allow" });
        }
        const input = io.stdin();
        // Hook and status-line payloads are small; an oversized one is dropped, never parsed.
        if (Buffer.byteLength(input, "utf8") > AGENT_EVENT_MAX_BYTES) throw new Error("payload exceeds the agent-event bound");
        const raw = JSON.parse(input) as unknown;
        const payload = raw as { hook_event_name?: string; hookEventName?: string } | null;
        displayOnly = /^(permissionrequest|interrupt)$/i.test(explicitEvent ?? payload?.hook_event_name ?? payload?.hookEventName ?? "");
        if (!displayOnly || io.env.COORD_MANUAL !== "1") handleAgentEvent({
          vendor,
          raw,
          ...(parsed.flags.has("clone") ? { clone: resolve(io.cwd, requireFlag(parsed, "clone")) } : {}),
          ...(parsed.flags.has("agent") ? { agent: requireFlag(parsed, "agent") } : {}),
          ...(parsed.flags.has("issue") ? { issue: parseIssue(requireFlag(parsed, "issue")) } : {}),
          ...(explicitEvent === undefined ? {} : { explicitEvent }),
          environmentIssue: io.env.COORD_ISSUE,
          reviewLaunch: io.env.COORD_REVIEW_LAUNCH
        });
      } catch (error) {
        if (!displayOnly) io.stderr(`coord agent-event: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      io.stdout(`${response}\n`);
      return 0;
    }

    if (command === "hook-verify") {
      allowedFlags(parsed, ["clone", "phase"]);
      if (parsed.positionals.length !== 0) throw new Error("hook-verify takes no positional arguments.");
      const clone = resolve(io.cwd, requireFlag(parsed, "clone"));
      const phase = verifyPhaseSchema.parse(requireFlag(parsed, "phase"));
      const { config, configPath } = resolveWorkspaceConfig(clone);
      // Git's ref lines can be read once; binding and classification share them.
      const refs = phase === "prepush" ? io.stdin() : "";
      if (phase === "prepush") assertRequiredArtifact({ clone, configPath, refs });
      const changes = phase === "precommit" ? inspectStagedChanges(clone)
        : inspectOutgoingChanges(clone, refs, localConfigGet(clone, "consensus.remoteName") ?? "origin",
          localConfigGet(clone, "consensus.sharedBranch") ?? "main");
      const binding = resolveHookBinding({ clone, configPath, phase, refs });
      io.stdout(binding.bound ? `coord ${phase}: coordinator-bound issue ${binding.issue} — ${binding.kind === "frozen" ? "checks saved at issue start" : "coordinated checks"}\n`
        : `coord ${phase}: local verification — ${binding.reason}\n`);
      const result = runVerifyPhase({ clone, config: binding.bound && binding.policy ? { ...config, ...binding.policy } : config, phase, changes, log: io.stdout,
        record: hookVerificationRecorder(clone, configPath, io.stderr),
        ...(binding.bound ? { bound: binding.commands } : {}) });
      if (result.ok) return 0;
      io.stderr(
        `HOOK BLOCKED: declared ${phase} check '${result.failed.name}' failed with exit ${result.exitCode}.\n` +
          `  argv: ${result.failed.argv.join(" ")}\n`
      );
      return 1;
    }

    if (command === "hook-scope") {
      allowedFlags(parsed, ["clone"]);
      if (parsed.positionals.length !== 0) throw new Error("hook-scope takes no positional arguments.");
      const clone = resolve(io.cwd, requireFlag(parsed, "clone"));
      io.stdout(renderHookScope(resolveWorkspaceConfig(clone).config));
      return 0;
    }

    if (command === "start") {
      allowedFlags(parsed, ["profile", "agents", "config", "coord-runtime", "product", "verbose", "owner-ui"]);
      if (parsed.positionals.length !== 1) throw new Error("start requires exactly one issue number.");
      verboseState.enabled = flagIsSet(parsed, "verbose");
      const issue = parseIssue(parsed.positionals[0] as string);
      const initialResolution = resolveStart(parsed, io);
      resolveIssueAgents(initialResolution, parsed.flags.get("agents"));
      const claimed = await acquireCoordinatorClaim({
        workspaceRoot: initialResolution.runtimeRoot,
        scope: { kind: "issue", issue },
        purpose: "start",
        deps: claimDeps
      });
      if (claimed.status !== "claimed") {
        const active = claimed.status === "occupied" ? claimed.owner : claimed.live[0];
        const detail = active ? ` (${active.purpose}, pid ${active.pid})` : "";
        throw new Error(`Issue ${issue} is already active${detail}.`);
      }
      try {
        const resolution = resolveStart(parsed, io);
        await startIssue(issue, resolution, resolveIssueAgents(resolution, parsed.flags.get("agents")));
        return 0;
      } finally {
        claimed.handle.release();
      }
    }

    if (command === "attach") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", "owner-ui"]);
      if (parsed.positionals.length !== 1) throw new Error("attach requires exactly one issue number.");
      const issue = parseIssue(parsed.positionals[0] as string);
      const resolution = resolveStart(parsed, io);
      await assertNoManualSession(resolution.runtimeRoot, manualCleanup(resolution.config, resolution.configPath));
      const paths = existingIssueRuntime(resolution, issue);
      if (paths === null) {
        throw new Error(`No runtime state exists for issue ${issue}. Start it with coord ${issue} first.`);
      }
      await attachIssue(paths);
      return 0;
    }

    if (command === "detach") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", ...(booleanFlags.detach ?? [])]);
      if (parsed.positionals.length !== 1) throw new Error("detach requires exactly one issue number or 'manual'.");
      const resolution = resolveStart(parsed, io);
      const dryRun = flagIsSet(parsed, "dry-run");
      if (parsed.positionals[0] === "manual") {
        return await detachManual(resolution.runtimeRoot, manualCleanup(resolution.config, resolution.configPath), dryRun);
      }
      const issue = parseIssue(parsed.positionals[0] as string);
      const paths = existingIssueRuntime(resolution, issue);
      const workspaceRoot = paths?.coordRoot ?? resolution.runtimeRoot;

      if (!dryRun) {
        const active = inspectIssueClaims(workspaceRoot, issue, claimDeps);
        if (active.starting && !active.coordinator) {
          io.stderr(
            `coord: issue ${issue} is still starting (pid ${active.starting.pid}). ` +
              `Wait for startup to finish, then run \`coord detach ${issue}\` again. Nothing was closed.\n`
          );
          return 1;
        }
        if (active.owner && active.owner.purpose !== "coordinator") {
          io.stderr(
            `coord: issue ${issue} is busy (${active.owner.purpose}, pid ${active.owner.pid}); nothing was closed.\n`
          );
          return 1;
        }
        if (active.coordinator) {
          const coordPid = active.coordinator.pid;
          signalProcess(coordPid, "SIGTERM");
          const deadline = Date.now() + detachTimeoutMs;
          while (Date.now() < deadline) {
            if (inspectIssueClaims(workspaceRoot, issue, claimDeps).coordinator === null) break;
            await claimSleep(50);
          }
          if (inspectIssueClaims(workspaceRoot, issue, claimDeps).coordinator !== null) {
            io.stderr(
              `coord: coordinator for issue ${issue} (pid ${coordPid}) will stop after its current step. ` +
                `Run \`coord detach ${issue}\` again once it stops. Nothing was closed.\n`
            );
            return 1;
          }
        }
      }

      let detachClaim: ClaimHandle | null = null;
      if (!dryRun) {
        const claimed = await acquireCoordinatorClaim({
          workspaceRoot,
          scope: { kind: "issue", issue },
          purpose: "detach",
          deps: claimDeps
        });
        if (claimed.status !== "claimed") {
          const active = claimed.status === "occupied" ? claimed.owner : claimed.live[0];
          io.stderr(
            `coord: issue ${issue} is still active${active ? ` (${active.purpose}, pid ${active.pid})` : ""}; ` +
              `run \`coord detach ${issue}\` again. Nothing was closed.\n`
          );
          return 1;
        }
        detachClaim = claimed.handle;
      }

      try {
        const refreshedPaths = existingIssueRuntime(resolution, issue);
        const agentIds =
          refreshedPaths === null
            ? resolution.config.agents.map((agent) => agent.id)
            : readStartState(refreshedPaths).agents.map((agent) => agent.id);
        const identity = refreshedPaths ?? workspaceUiIdentity(resolution.runtimeRoot);
        const outcome = await terminalBackend.detachIssue({
          issue,
          agentIds,
          ...(refreshedPaths
            ? issueTerminalWorkspace(refreshedPaths, undefined, resolution.config.ownerUi)
            : { ...terminalWorkspace(identity), root: resolution.runtimeRoot, settings: resolveOwnerUi(resolution.config.ownerUi) }),
          dryRun,
          log: io.stdout
        });
        io.stdout(
          `Detached issue ${issue}: killed ${outcome.killedSessions.length} session(s). ` +
            `Runtime state was kept; resume with \`coord ${issue}\`.\n`
        );
        return 0;
      } finally {
        detachClaim?.release();
      }
    }

    if (command === "wipe-issue") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", ...(booleanFlags["wipe-issue"] ?? [])]);
      if (parsed.positionals.length !== 1) throw new Error("wipe-issue requires exactly one issue number.");
      const issue = parseIssue(parsed.positionals[0] as string);
      const resolution = resolveStart(parsed, io);
      const outcome = await wipeIssue({
        terminalBackend,
        ...(claimDeps === undefined ? {} : { claimDeps }),
        issue,
        config: resolution.config,
        configPath: resolution.configPath,
        coordRoot: resolution.runtimeRoot,
        completesRoot: withStoredMailbox(issueRuntimePaths(resolution.runtimeRoot, issue, resolution.config.completesRoot))
          .completesRoot,
        force: flagIsSet(parsed, "force"),
        dryRun: flagIsSet(parsed, "dry-run"),
        deleteEvidence: flagIsSet(parsed, "delete-evidence"),
        log: io.stdout,
        ...(resolution.config.github === undefined ? {} : { github: {
          gitArgs: gitCredentialArgs(resolution.config.github.account, coordCliEntry()),
          ghEnv: { ...withoutAmbientTokens(),
            GH_TOKEN: await resolveGitHubToken(resolution.config.github.account, runner, io.cwd), GH_PROMPT_DISABLED: "1" }
        } })
      });
      if (!flagIsSet(parsed, "delete-evidence")) {
        io.stdout(
          "Kept issue coordinator-evidence branch (ballot audit trail); re-run with --delete-evidence to remove it.\n"
        );
      }      io.stdout(
        `Wiped issue ${issue}: reset ${outcome.resetClones.length} clone(s), ` +
          `deleted ${outcome.deletedRemoteBranches.length} remote branch(es), ` +
          `GitHub issue left open.\n`
      );
      return 0;
    }

    if (command === "reset-clones") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", ...(booleanFlags["reset-clones"] ?? [])]);
      if (parsed.positionals.length !== 1) throw new Error("reset-clones requires exactly one issue number.");
      const issue = parseIssue(parsed.positionals[0] as string);
      const resolution = resolveStart(parsed, io);
      const force = flagIsSet(parsed, "force");
      const dryRun = flagIsSet(parsed, "dry-run");
      const agents = resolution.config.agents.map((agent) => ({
        id: agent.id,
        root: resolve(dirname(resolution.configPath), agent.root)
      }));
      const readiness = makeAgentClonesBaseReady({
        agents,
        issue,
        branchTemplate: resolution.config.branch,
        baseBranch: resolution.config.baseBranch,
        discardPolicy: force ? "force-wipe" : "finished-issue-only",
        dryRun,
        log: io.stdout
      });
      const cleaned = readiness.filter((result) => result.discardedPaths.length > 0).length;
      const checkedOut = readiness.filter((result) => result.action === "checked-out").length;
      const alreadyBase = readiness.filter((result) => result.action === "already-base").length;
      const refused = readiness.filter((result) => result.action === "refused");
      const skipped = readiness.filter((result) => result.action === "skipped-missing").length;
      io.stdout(
        `Reset clones for issue ${issue}: cleaned ${cleaned}, checked out ${checkedOut}, ` +
          `already base ${alreadyBase}, refused ${refused.length}, skipped ${skipped}. ` +
          "Runtime left intact.\n"
      );
      if (refused.length === 0) return 0;
      for (const result of refused) {
        io.stderr(
          `  refused ${result.agent} (${result.clone}): ${result.reason ?? "readiness refused"}\n`
        );
      }
      io.stderr(
        `Clone readiness refused for ${refused.length} clone(s). ` +
          "Re-run with --force to discard unrelated dirt, " +
          "or commit/stash that work first.\n"
      );
      const runtime = existingIssueRuntime(resolution, issue);
      if (runtime !== null) {
        appendJournal(
          runtime,
          {
            type: "clone-readiness-refused",
            details: {
              command: "reset-clones",
              refused: refused.map((result) => ({
                agent: result.agent,
                clone: result.clone,
                reason: result.reason ?? "readiness refused"
              }))
            }
          },
          new Date().toISOString()
        );
      }
      return 1;
    }

    if (command === "run") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product", "verbose", "owner-ui", "hosted-console"]);
      if (parsed.positionals.length !== 0) throw new Error("run takes no positional arguments.");
      verboseState.enabled = flagIsSet(parsed, "verbose");
      const hosted = flagIsSet(parsed, "hosted-console");
      const paths = existingContext(parsed, io);

      if (hosted) {
        const handoverToken = io.env[CLAIM_HANDOVER_ENV] || null;
        const controlPane = io.env[CONTROL_PANE_ENV] || io.env.TMUX_PANE || null;
        delete io.env[CLAIM_HANDOVER_ENV];
        delete io.env[CONTROL_PANE_ENV];
        if (io.env === process.env) {
          delete process.env[CLAIM_HANDOVER_ENV];
          delete process.env[CONTROL_PANE_ENV];
        }
        const logWriter = openCoordinatorLogWriter(paths);
        const claimed = await acquireCoordinatorClaim({
          workspaceRoot: paths.coordRoot,
          scope: { kind: "issue", issue: paths.issue },
          purpose: "coordinator",
          pane: controlPane,
          handoverToken,
          deps: claimDeps
        });
        if (claimed.status !== "claimed") {
          const msg = `coord: coordinator for issue ${paths.issue} is already running.\n`;
          logWriter.write(msg);
          logWriter.writeExit(1);
          logWriter.close();
          io.stderr(msg);
          return 1;
        }
        // The hosted coordinator holds its claim until its OS process ends.
        void claimed.handle;
        return await runIssue(paths, undefined, { logWriter, openViewsOnRestore: false });
      }

      const acquired = await acquireStartOrJoin(paths.coordRoot, paths.issue, () => paths);
      if (acquired.kind === "join") {
        await attachIssue(acquired.paths, { openViews: true });
        const adapter = terminalBackend.create(issueTerminalWorkspace(acquired.paths, ownerUi));
        return await followHostedCoordinator(acquired.paths, adapter);
      }
      const claim = acquired.claim;
      let releaseInFinally = true;
      try {
        await assertIssueCanRun(paths);
        const cursors = readCursorsState(paths);
        if (cursors.completed || cursors.abandoned) {
          claim.release();
          releaseInFinally = false;
          return await runIssue(paths);
        }
        const adapter = terminalBackend.create(issueTerminalWorkspace(paths, ownerUi));
        if (!canHostInControl(adapter)) {
          return await runIssue(paths);
        }
        await attachIssue(paths, { openViews: true });
        releaseInFinally = false;
        const handed = await hostCoordinatorAndWaitHandover(paths, adapter, claim);
        if (!handed.ok) return handed.exitCode;
        return await followHostedCoordinator(paths, adapter);
      } finally {
        if (releaseInFinally) claim.release();
      }
    }

    if (command === "status") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 0) throw new Error("status takes no positional arguments.");
      const paths = existingContext(parsed, io);
      io.stdout(renderIssueReport(readStartState(paths), readCursorsState(paths), readAgentLifecycle(paths)));
      return 0;
    }

    if (command === "analytics") {
      allowedFlags(parsed, ["issue", "issues", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 0) throw new Error("analytics takes no positional arguments.");
      if (analyticsRoots.length && parsed.flags.has("product")) throw new Error("Choose --product or --coord-runtime.");
      if (parsed.flags.has("issues")) {
        io.stdout(analyticsSummary(parsed, io, analyticsRoots));
        return 0;
      }
      if (analyticsRoots.length > 1) throw new Error("Multiple runtime roots require --issues.");
      const value = parsed.flags.get("issue") ?? io.env.COORD_ISSUE;
      if (value === undefined) throw new Error("--issue or COORD_ISSUE is required.");
      const issue = parseIssue(value);
      const runtime = singleAnalyticsRun(parsed, io, issue);
      const home = dependencies.home === undefined ? homedir() : dependencies.home;
      io.stdout(
        renderAnalytics(
          buildAnalytics({
            start: runtime.start,
            journal: runtime.journal,
            activeRoster: runtime.activeRoster,
            elections: electionRows(runtime),
            source: runtime.source,
            transcriptRoots: {
              claude: home === null ? null : resolve(home, ".claude"),
              codex: home === null ? null : resolve(home, ".codex")
            }
          })
        )
      );
      return 0;
    }

    if (command === "next") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product", "agent"]);
      if (parsed.positionals.length !== 0) throw new Error("next takes no positional arguments.");
      const { paths, agent } = nextContext(parsed, io);
      const start = readStartState(paths);
      if (!start.originalRoster.includes(agent)) throw new Error(`Unknown agent ${agent}.`);
      const actionPath = agentRuntimePaths(paths, agent).action;
      if (!existsSync(actionPath)) {
        io.stdout("none yet\n");
        return 0;
      }
      const action = readAction(actionPath);
      if (action.agent !== agent) throw new Error("Action identity does not match the caller.");
      io.stdout(readFileSync(actionPath, "utf8"));
      return 0;
    }

    if (command === "answer") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 2) {
        throw new Error("answer requires <question-id> and one of retry, revise, or abandon.");
      }
      const paths = existingContext(parsed, io);
      const questionId = parsed.positionals[0] as string;
      const answer = parsed.positionals[1] as string;
      if (!(answer === "retry" || answer === "revise" || answer === "abandon")) {
        throw new Error("answer must be retry, revise, or abandon.");
      }
      const result = applyOwnerAnswer(paths, questionId, answer);
      if (result.alreadyApplied) {
        io.stdout("Owner answer was already applied.\n");
        return 0;
      }
      if (!result.state.abandoned) await makeRunLoop(paths).runTick();
      io.stdout(`Owner answer ${answer} applied.\n`);
      return 0;
    }

    if (command === "drop") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 1) throw new Error("drop requires exactly one agent id.");
      const paths = existingContext(parsed, io);
      const agent = savedAgentId(readStartState(paths).originalRoster, parsed.positionals[0] as string);
      dropOwnerAgent(paths, agent);
      await makeRunLoop(paths).runTick();
      io.stdout(`Dropped ${agent}; remaining inputs have been rederived.\n`);
      return 0;
    }

    if (command === "skip-final-review") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 0) throw new Error("skip-final-review takes no positional arguments.");
      const paths = existingContext(parsed, io);
      skipFinalReview(paths);
      await makeRunLoop(paths).runTick();
      io.stdout("Final review skipped; the latest agreed or fixed commit goes to finalization.\n");
      return 0;
    }

    if (command === "pause" || command === "resume") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product", ...(command === "resume" ? ["agent", "hold", "reset-nudge-budget", "run"] : [])]);
      if (parsed.positionals.length !== 0) throw new Error(`${command} takes no positional arguments.`);
      const paths = existingContext(parsed, io);
      const paused = command === "pause";
      const requestedHold = parsed.flags.has("hold") ? requireFlag(parsed, "hold") : null;
      const requestedAgent = parsed.flags.has("agent") ? savedAgentId(readStartState(paths).originalRoster, requireFlag(parsed, "agent")) : null;
      if (requestedHold !== null && requestedAgent !== null) throw new Error("--agent and --hold are mutually exclusive.");
      const resetBudget = flagIsSet(parsed, "reset-nudge-budget");
      if (resetBudget && requestedHold === null && requestedAgent === null) {
        throw new Error("--reset-nudge-budget requires --hold or --agent.");
      }
      const run = flagIsSet(parsed, "run");
      if (run) {
        const current = readCursorsState(paths);
        if (current.completed || current.abandoned) {
          await assertIssueCanRun(paths);
          const result = { state: setOwnerPause(paths, paused, {
            ...(requestedHold === null ? {} : { hold: requestedHold }),
            ...(requestedAgent === null ? {} : { agent: requestedAgent }), resetBudget
          }) };
          io.stdout(`${result.state.paused ? "Paused" : "Resumed"} issue ${readStartState(paths).issue}.` +
            (result.state.holds.length > 0 ? ` ${result.state.holds.length} active hold(s); use coord status for scoped recovery.` : "") + "\n");
          return await runIssue(paths);
        }
        const claimed = await acquireCoordinatorClaim({
          workspaceRoot: paths.coordRoot,
          scope: { kind: "issue", issue: paths.issue },
          purpose: "start",
          deps: claimDeps
        });
        if (claimed.status !== "claimed") {
          throw new Error(
            `Coordinator for issue ${paths.issue} is already running. ` +
              "Repeat `coord resume` without `--run` to release the pause or hold."
          );
        }
        const claim = claimed.handle;
        let releaseInFinally = true;
        try {
          await assertIssueCanRun(paths);
          const result = { state: setOwnerPause(paths, paused, {
            ...(requestedHold === null ? {} : { hold: requestedHold }),
            ...(requestedAgent === null ? {} : { agent: requestedAgent }), resetBudget
          }) };
          io.stdout(`${result.state.paused ? "Paused" : "Resumed"} issue ${readStartState(paths).issue}.` +
            (result.state.holds.length > 0 ? ` ${result.state.holds.length} active hold(s); use coord status for scoped recovery.` : "") + "\n");
          const adapter = terminalBackend.create(issueTerminalWorkspace(paths, ownerUi));
          if (!canHostInControl(adapter)) {
            return await runIssue(paths);
          }
          await attachIssue(paths, { openViews: true });
          releaseInFinally = false;
          const handed = await hostCoordinatorAndWaitHandover(paths, adapter, claim);
          if (!handed.ok) return handed.exitCode;
          return await followHostedCoordinator(paths, adapter);
        } finally {
          if (releaseInFinally) claim.release();
        }
      }
      const result = { state: setOwnerPause(paths, paused, {
        ...(requestedHold === null ? {} : { hold: requestedHold }),
        ...(requestedAgent === null ? {} : { agent: requestedAgent }), resetBudget
      }) };
      io.stdout(`${result.state.paused ? "Paused" : "Resumed"} issue ${readStartState(paths).issue}.` +
        (result.state.holds.length > 0 ? ` ${result.state.holds.length} active hold(s); use coord status for scoped recovery.` : "") + "\n");
      if (!paused) io.stdout("A running coordinator continues after all pauses are released; add --run only if it was stopped.\n");
      return 0;
    }

    if (command === "restart-action") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product", "agent"]);
      if (parsed.positionals.length !== 0) throw new Error("restart-action takes no positional arguments.");
      const paths = existingContext(parsed, io);
      const requestedAgent = parsed.flags.has("agent") ? savedAgentId(readStartState(paths).originalRoster, requireFlag(parsed, "agent")) : null;
      const now = new Date().toISOString();
      mutateCursorsState(paths, (current) => {
        if (current.holds.length > 0) throw new Error("Release active holds explicitly before restarting work.");
        const agents = requestedAgent === null ? current.activeRoster : [requestedAgent];
        if (agents.some((agent) => !current.activeRoster.includes(agent))) throw new Error("restart-action agent must be active.");
        appendJournal(paths, { type: "action-restarted", details: { agents } }, now);
        let next: CursorsState = cursorsStateSchema.parse({
          ...current,
          // Preserve still-valid accepted responses; retain published batch history;
          // invalidate only unpublished stale roster batches.
          ballotBatches: invalidateUnpublishedBatches(
            current.ballotBatches,
            now,
            "invalidated by restart-action"
          ),
          // A restarted final review is a new assignment: its reviewer's CLI restarts again.
          ...(current.finalReview?.assignment != null && agents.includes(current.finalReview.assignment.agent)
            ? { finalReview: { ...current.finalReview, assignment: null } } : {}),
          updatedAt: now
        });
        for (const agent of agents) {
          const priorActionId = next.agents[agent]?.actionId ?? null;
          clearAgentLocalWork(paths, agent, priorActionId);
          next = replaceCursor(next, agent, { actionId: null, status: "idle", submissionSha: null, outstanding: [] }, now);
        }
        return next;
      });
      await makeRunLoop(paths).runTick();
      io.stdout("Action restarted.\n");
      return 0;
    }

    if (command === "abandon") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 0) throw new Error("abandon takes no positional arguments.");
      const paths = existingContext(parsed, io);
      const now = new Date().toISOString();
      mutateCursorsState(paths, (current) => {
        appendJournal(paths, { type: "abandoned", details: {} }, now);
        return cursorsStateSchema.parse({ ...current, abandoned: true, ownerQuestion: null, updatedAt: now });
      });
      io.stdout("Workflow abandoned; runtime state was retained.\n");
      return 0;
    }

    throw new Error(`Unknown command ${command}.`);
  } catch (error) {
    io.stderr(`coord: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
};
