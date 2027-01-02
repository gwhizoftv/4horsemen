import { activateCheckAdditions, matchesCheckActivation, persistCheckAdditions } from "./checkAmendments.js";
import { prepareDependencies } from "./dependencyInstall.js";
import { chooseProjectChecks, NO_CHECKS } from "./projectChecks.js";
import { spawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readAction } from "./action.js";
import { guardVendorSchema, handleAgentEvent, lifecycleVendorSchema } from "./agentEvent.js";
import { assertCopilotHookExclusivity, assertCopilotLaunchReady } from "./copilotSandbox.js";
import { checkCopilotReadiness, COPILOT_MODEL_PATTERN, type CopilotAccessReader } from "./copilotAccess.js";
import { readCodexQuota, setUpCodexQuota, type CodexQuotaReader } from "./codexQuota.js";
import { agentCodexHome, copilotConfiguredModel, type GrokHost } from "./agentTrust.js";
import { assertGrokLaunchReady, checkGrokHost, prepareGrokProfile } from "./grokSandbox.js";
import { guardShellRequest, recordContainmentProbe, reusableGuards, shellGuardResponse } from "./shellGuard.js";
import { buildAnalytics, finalReviewForRun, renderAnalytics, renderElections, renderFinalReviews, type FinalReviewAnalytics } from "./analytics.js";
import { electionRows, type ElectionRow } from "./electionAnalytics.js";
import { existingLifecycle, initializeAgentLifecycle, readAgentLifecycle } from "./agentLifecycle.js";
import { doctor, renderDoctorReport, type DoctorFinding } from "./doctor.js";
import { fetchGitHubDefaultBranch, fetchGitHubIssue, finishedOnGitHub, githubRepositoryFromOrigin, renderGitHubIssueSnapshot } from "./githubIssue.js";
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
import {
  type AgentSettingChoices,
  agentLabel,
  cloneGitHubWiringProblem,
  postCompleteCwd,
  postCompleteProductRoot,
  prepareCopilotTempDir,
  productName,
  runsGrokLauncher,
  effectOptions,
  settingsForOrigin,
  writeCopilotMacSandboxProfile
} from "./setupWorkspace.js";
import { sha256 } from "./hash.js";
import { redactDiagnostic } from "./resourceEvidence.js";
import { outstandingHooks } from "./postComplete.js";
import { assertRequiredArtifact, renderHookScope, resolveHookBinding, resolveWorkspaceConfig, runVerifyPhase, WORKSPACE_CONFIG_KEY } from "./hookPolicy.js";
import { inspectOutgoingChanges, inspectStagedChanges } from "./changeClassification.js";
import { hookVerificationRecorder } from "./verificationLog.js";
import { DEFAULT_AGENTS, install, onboard, packageVersion, savedGitHubAccount, SavedConfigError, readPreviousConfig, readDeclaration, uninstall } from "./install.js";
import { setImmediate as nextTurn, setTimeout as wait } from "node:timers/promises";
import { checkLaunchPins } from "./verificationEnvironment.js";
import { awaitHandover, claimRunner, claimSessionChange, claimWorkspace, currentRunner, deadRunners, liveRunners, Occupied, openRunnerLog, followRunner, ownsConsole, stopRunner, stoppedConsole, type RunnerRecord } from "./coordinatorRunner.js";
import { remote, remoteLine, remoteRequest, remoteRun, remoteUsage, type RemoteOutcome, type RemoteRun } from "./remote.js";
import { issueIdentity, startIdentity, viewerCommand, xtermReport } from "./xtermOwnerUi.js";
import type { TerminalProfileHost } from "./terminalProfiles.js";
import { BareMirror, hermeticGitEnv } from "./mirror.js";
import { localConfigGet, worktreeRoot } from "./gitExec.js";
import { issueBranchFor, makeAgentClonesBaseReady, makeManualClonesBaseReady, prepareAgentIssueBranches, snapshotCloneReadiness, type CloneBaseReadyResult } from "./prepareAgentBranch.js";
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
  pendingReviewComment,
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
  readConfigSnapshot,
  readCursorsState,
  readStartState,
  requireStateMutation,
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
  closerFor, defaultTerminalBackend, primaryState,
  resolveAgentLauncher,
  terminalWorkspace, issueTerminalWorkspace,
  type TerminalBackend,
  type OpenOwnerAgentClientsResult
} from "./terminal.js";
import {
  existingIssueRuntime, IssueStateReadError, matchesConfig, RuntimeConflict, withStoredMailbox,
  legacyRoot, listIssueNumbersInWorkspace, matchingLegacyIssues,
  OWNER_WORKSPACE_CONFIG_KEY, flatConfigPath, resolveWorkspaceLocation,
  resolveWorkspaceFromProduct,
  resolveWorkspaceFromWorktree,
  selectWorkspaceLocation,
  workspaceLocationFromConfig,
  type WorkspaceLocation
} from "./workspace.js";
import { issueCommand, renderIssueReport, runOutcome } from "./issueReport.js";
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
  reminders?(): readonly { label: string; request(guidance?: string): string }[];
  reportStartup?(): Promise<void>;
  restoreTerminals?(beforeRepair?: () => Promise<void>): Promise<OpenOwnerAgentClientsResult | null | void>;
};

/** The commands that set up or diagnose a workspace, each a long series of Git processes. */
const workspaceCommands = { install, onboard, doctor };

type StartedEffects = { cleanup: () => Promise<void>; opened?: OpenOwnerAgentClientsResult };

export type CliDependencies = {
  codexQuota?: CodexQuotaReader;
  copilotAccess?: CopilotAccessReader;
  /** Test-only override for Copilot's external temporary directory parent. */
  copilotTempBase?: string;
  remoteReply?: (url: string) => void;
  remoteRegistration?: (run: RemoteRun) => void;
  io?: Partial<CliIo>;
  terminalBackend?: TerminalBackend;
  terminalProfileHost?: TerminalProfileHost | null;
  terminal?: { input: TerminalInput; output: TerminalOutput };
  processRunner?: ProcessRunner;
  /** Test/embedding override for user-global vendor settings. */
  home?: string | null;
  /** Test override for the temporary directories Grok's sandbox leaves writable. */
  grokTempRoots?: readonly string[];
  makeRunLoop?: (paths: IssueRuntimePaths) => CliRunLoop;
  startEffects?: (input: {
    paths: IssueRuntimePaths;
    issue: number;
    origin: string;
    githubAccount: string | null;
    githubProfile?: GitHubProfile;
    agents: CoordinatorConfig["agents"];
    log?: (message: string) => void;
  }) => Promise<StartedEffects>;
  /** Test/embedding override for the commands that set up or diagnose a workspace. */
  workspaceCommands?: Partial<typeof workspaceCommands>;
  /** Test/embedding override for owner-driven manual launch. */
  manualUi?: (input: {
    tmuxNamespace: string | null;
    terminalGroup: string;
    root: string;
    settings: ViewerSettings;
    agents: CoordinatorConfig["agents"];
    log?: (message: string) => void;
  }) => Promise<OpenOwnerAgentClientsResult & { pending?: boolean }>;
  /** Test/embedding override for session liveness probes. */
  sessionExists?: (sessionName: string) => Promise<boolean>;
  /** Test/embedding override for an owner yes/no question; the default answers no without a TTY. */
  confirm?: (question: string) => Promise<boolean>;
  /** Test/embedding override for an owner menu choice; the default returns null without a TTY. */
  choose?: (question: string, choices: readonly string[]) => Promise<string | null>;
  ask?: (question: string) => Promise<string | null>;
  /** Set when one command runs another, which then must not offer to close sessions again. */
  skipOffers?: boolean;
  /** Test/embedding override for an owner-attended command sharing this terminal (gh auth login, coord update). */
  interactive?: (argv: readonly string[], cwd: string, env?: NodeJS.ProcessEnv) => Promise<number>;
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
  ["opencode", { executable: "opencode", update: false }],
  ["copilot", { executable: "copilot", update: false }]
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
      if (agent.id === "copilot" && version === null) {
        throw new Error(
          "Copilot CLI version check failed (`copilot --version` returned no version). " +
            "Verify `copilot` is installed and executable, then retry."
        );
      }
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
  start: ["pause"],
  resume: ["reset-nudge-budget", "run"],
  install: ["write-product", "vendor", "bootstrap-coordination", "dry-run", "no-terminal-profiles", "no-codex-quota"],
  onboard: ["no-terminal-profiles", "no-codex-quota"],
  uninstall: ["delete-clones", "wipe-runtime", "delete-coordination", "force", "dry-run"],
  "wipe-issue": ["force", "dry-run", "delete-evidence"],
  "reset-clones": ["force", "dry-run"],
  detach: ["dry-run"],
  auth: ["with-token"],
  next: ["protocol"]
};

const flagIsSet = (parsed: ParsedArgs, name: string): boolean => parsed.flags.get(name) === "true";

const pauseNeedsNewIssue = (issue: number, coordRoot: string): Error =>
  new Error(`--pause is only for a new issue, and issue ${issue} already exists. Use ${issueCommand("pause", issue, coordRoot)}.`);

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
  coord update
  coord onboard <repository> [--coord-runtime <path>] [--completes-root <path>] [--agents <a,b,c>] [--profile <p>] [--declare <file>]
                [--github-account <login>] [--base-branch <branch>] [--no-terminal-profiles] [--no-codex-quota]
  coord <issue> [--product <path>] [--agents <a,b,c>] [--profile <solo|reviewed|consensus>] [--pause] [-v|--verbose]
  coord remote <ssh-host> <issue|manual> <repository-on-host> [--agents <a,b,c>]
  coord remote <remote-name> <issue|manual> [--agents <a,b,c>] [--product <path>]
  coord manual [--product <path> | --config <path> --coord-runtime <path>]
  coord install --product <path> --coord-runtime <external-path> --agents <a,b,c> [--profile <p>]
                [--completes-root <path>] [--clone-root <dir>] [--declare <file>] [--github-account <login>] [--base-branch <branch>]
                [--write-product] [--vendor] [--bootstrap-coordination] [--dry-run] [--no-terminal-profiles] [--no-codex-quota]
  coord uninstall --coord-runtime <path> --product <path> [--delete-clones] [--force]
                  [--wipe-runtime] [--delete-coordination] [--dry-run]
  coord doctor [--coord-runtime <path>] [--product <path>]
  coord start <issue> --product <path> [--agents <a,b,c>] [--profile <solo|reviewed|consensus>] [--pause] [-v|--verbose]
  coord start <issue> --config <path> --coord-runtime <external-path> [--agents <a,b,c>] [--profile <solo|reviewed|consensus>] [--pause] [-v|--verbose]
  coord run --issue <issue> [--owner-ui terminal|xterm|none] [--product <path> | --coord-runtime <path>] [-v|--verbose]
  coord status --issue <issue> [--product <path> | --coord-runtime <path>]
  coord analytics --issue <issue> [--product <path> | --coord-runtime <path>]
  coord analytics --issues <n,n,...> [--product <path> | --coord-runtime <path> ...]
  coord next --issue <issue> [--product <path> | --coord-runtime <path>] [--agent <agent>] [--protocol]
  coord answer <question-id> <retry|revise|abandon> --issue <issue> [--product <path> | --coord-runtime <path>]
  coord drop <agent> --issue <issue> [--product <path> | --coord-runtime <path>]
  coord skip-final-review --issue <issue> [--product <path> | --coord-runtime <path>]
  coord pause|resume|restart-action|abandon --issue <issue> [--product <path> | --coord-runtime <path>]
  coord resume --issue <issue> [--agent <agent> | --hold <id>] [--reset-nudge-budget] [--run]
               [--product <path> | --coord-runtime <path>]
  coord attach <issue> [--product <path> | --coord-runtime <path>]
  coord detach <issue> [--product <path> | --coord-runtime <path>] [--dry-run]
  coord detach manual [--product <path> | --config <path> --coord-runtime <path>] [--dry-run]
  coord wipe-issue <issue> [--product <path> | --config <path> --coord-runtime <path>] [--force] [--dry-run] [--delete-evidence]
  coord reset-clones <issue> [--product <path> | --config <path> --coord-runtime <path>] [--force] [--dry-run]
  coord auth status [--product <path> | --config <path> [--coord-runtime <path>]]
  coord auth login [--with-token] [--product <path> | --config <path> [--coord-runtime <path>]]

Called by the agent-clone hooks, not by operators:
  coord hook-verify --clone <path> --phase <precommit|prepush>
  coord hook-scope --clone <path>
  coord agent-event --vendor <codex|claude|cursor|antigravity|copilot> [--clone <path>] [--event <name>]
  coord git-guard --vendor <codex|claude|cursor|antigravity|copilot> --clone <path>
  coord copilot-launch --clone <path>
  coord auth git-credential --account <login> <get|store|erase>
  coord containment-probe --resolved-git <tool-shell-command-v-result> [--tool-result hook-denied|shim-refused|executed|unknown] [--vendor-version <version>] [--clone <path>] [--issue <n>]

Happy path: bootstrap once, onboard a repository once, create GitHub issue N, then run
\`coord N\` from that onboarded repository. Agents author plans on issue-N/<agent>.

Use --owner-ui terminal|xterm|none on onboard, install, start, run, numeric issues, attach or manual.
Run coord doctor --owner-ui xterm to check browser support before or after installation.
In Terminal mode, onboard and install add missing agent profiles to a running Terminal.
Use --pause on a new issue to open the agents without sending them anything, so you can
answer startup prompts first. Press p or Space, or use coord resume, to begin.
Use --no-codex-quota to disable Codex quota setup and future issue reads.
Use --no-terminal-profiles to skip Terminal access during setup.

From an agent clone, \`coord next --issue N\` resolves the runtime via
coord.workspaceConfig and the caller via consensus.agentId (or --agent / COORD_AGENT).
Use \`-v\` / \`--verbose\` on \`coord N\`, start, or run for tick-level nudge logs.
Phase changes (R2.plan → R3.review, …) always print.
Pauses and holds keep the coordinator waiting without advancing work; Ctrl-C stops it.
Plain \`coord resume\` clears only manual pause. \`--agent\` releases exactly one hold
for that agent; if ambiguous, use \`--hold\`. Nudge-loop release still requires
\`--reset-nudge-budget\`. Resume is state-only unless \`--run\` is supplied:
use \`coord resume --issue N --agent claude --run\` only for a stopped coordinator.
\`coord --version\` prints the package version (pre-1.0: \`0.0.N\`, advanced by CI on merge to main).
\`coord update\` updates the coord installation you are running, from any directory. It
clones main from that installation's remote origin. If origin is missing or local, it uses
COORD_SOURCE when set, otherwise the public repository. Installations from a local clone of a
fork must set COORD_SOURCE. It never changes origin or the coord launcher.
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
d (drop), n (send an owner reminder to any configured agent or all agents), r (release a selected hold), /steer <text>, /steer! <text>, ?/h (help), and q (quit).
For a reminder-limit hold, r asks before allowing four more automatic sends. Owner
reminders bypass readiness, spacing and send limits, including during pauses and holds;
each attempt reports terminal delivery or its exact failure without restarting work.
An agent with no outstanding action gets a short check-in instead.
/steer queues guidance for every recipient of the next assigned cohort, not an immediate broadcast.
/steer! types guidance into the selected agents now. n and /steer! ignore the agent's screen,
so they can answer a dialog, join a draft or interrupt a turn.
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
The coordinator runs in the control window. Repeating coord N joins it.
Quit stops the coordinator and asks whether to close the agents; Enter keeps them.
Ctrl-C stops it without asking. Detach stops both. Abandon ends the run and closes both.
Starting beside another run's agents is refused if they use the same clones. In a
terminal, coord first offers to close or resume agents left by a stopped or crashed run.
Use the Coord tab to answer questions. Closing the page keeps work running.
`;

const commandDescriptions: Record<string, string> = {
  start: "Start an issue from its GitHub description and launch agents; existing runtime is not overwritten. Example: coord start 161 --product /repository.",
  remote: "Run coord remote <ssh-host> <issue|manual> <repository-on-host> [--agents <a,b,c>] or coord remote <remote-name> <issue|manual> [--agents <a,b,c>] [--product <path>] to open the server page through a private SSH tunnel. The command closes the tunnel and reports the outcome when the run ends. Ctrl-C closes only the tunnel.",
  run: "Start or join the coordinator for an existing issue. Example: coord run --issue 161.",
  status: "Read an issue's progress, warnings and recovery commands, and report crashed or already merged runs, without changing anything. Example: coord status --issue 161.",
  resume: "Clear manual pause, or release one named hold; this changes state only unless --run is supplied for a stopped coordinator. Example: coord resume --issue 161 --agent codex --reset-nudge-budget.",
  pause: "Pause coordinator work without stopping agent terminals or releasing holds. Example: coord pause --issue 161.",
  "restart-action": "Discard the selected pending action/response and issue a new assignment; use interactive n for a nondestructive reminder instead. Example: coord restart-action --issue 161 --agent codex.",
  answer: "Answer the exact pending owner question; only its permitted choices are accepted. Example: coord answer QUESTION retry --issue 161.",
  drop: "Remove an active agent and rederive decisions; this can invalidate pending work. Example: coord drop cursor --issue 161.",
  "skip-final-review": "Stop waiting for the independent final review and continue to finalization; unanswered objections cannot be skipped. Example: coord skip-final-review --issue 161.",
  abandon: "End an issue and close its agents. Saved state, branches and uncommitted work are kept. Example: coord abandon --issue 161.",
  attach: "Reopen missing terminal windows for a running issue without starting a runner. Example: coord attach 161.",
  detach: "Stop the coordinator and close agent terminals, retaining issue runtime and branches; detach manual also returns clean, pushed clones to base. Example: coord detach 161 --dry-run.",
  analytics: "Read timing, usage and published selections with --issue 161. Summarize completed elections with --issues 255,285 and repeat --coord-runtime for multiple roots.",
  next: "Read the current assignment for a registered agent without accepting it. Example: coord next --issue 161 --agent codex.",
  manual: "Open workspace agent terminals without issue automation. Example: coord manual --product /repository.",
  onboard: "Install a coordination workspace for a repository. Example: coord onboard /repository.",
  install: "Install or repair agent clones, hooks and workspace configuration. Preview changes with --dry-run; see required paths below.",
  uninstall: "Remove coordination installation; deletion options are destructive. Preview with --dry-run and explicit repository/runtime paths below.",
  doctor: "Inspect installation wiring read-only, not live harness trust. Example: coord doctor --coord-runtime /runtime --product /repository.",
  "wipe-issue": "Delete issue runtime and matching remote branches; inspect --dry-run first. Example: coord wipe-issue 161 --dry-run.",
  "reset-clones": "Restore matching agent clones to the base branch without deleting issue runtime. Example: coord reset-clones 161 --dry-run.",
  update: "Update the running coord installation from the latest main, then rebuild it. Run it between issues; running coordinators are not restarted. Example: coord update.",
  version: "Print the installed coordinator package version without changing state. Example: coord --version.",
  "hook-verify": "Run the installed clone's declared Git verification phase; invoked by hooks, not an owner recovery command.",
  "hook-scope": "Read the clone's verification scope; invoked by hooks.",
  "agent-event": "Record a vendor hook callback supplied on stdin; this is not an owner command for marking work complete.",
  "git-guard": "Evaluate a native shell-tool hook request supplied on stdin, using the installed clone binding.",
  "copilot-launch": "Internal preflight for Copilot clones. Validates hooks, enforcement wrappers, sandbox and starting settings.",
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

type ResolvedWorkspace = Pick<StartResolution, "runtimeRoot" | "configPath" | "config">;

type WorkspaceUiIdentity = {
  tmuxNamespace: string | null;
  terminalGroup: string;
};

const workspaceUiIdentity = (workspaceRoot: string): WorkspaceUiIdentity => {
  const paths = issueRuntimePaths(workspaceRoot, 1);
  return { tmuxNamespace: paths.tmuxNamespace, terminalGroup: paths.terminalGroup };
};

const resolvedAgents = (resolution: StartResolution): CoordinatorConfig["agents"] =>
  resolution.config.agents.map(agent => {
    if (agent.id === "control") throw new Error("Agent id control is reserved for the coordinator console.");
    return { ...agent, root: resolve(dirname(resolution.configPath), agent.root) };
  });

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

/** Agents of another run whose clones are in `mine`. Null when its saved roster cannot be read. */
const sharedAgents = (other: IssueRuntimePaths, mine: ReadonlySet<string>, real: (root: string) => string): string[] | null => {
  // Dropped agents count: completing that run cleans their clones too.
  try { return readStartState(other).agents.filter((agent) => mine.has(real(agent.root))).map((agent) => agent.id); }
  catch { return null; }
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

const runInteractive = (argv: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<number> =>
  new Promise((resolvePromise, reject) => {
    const [command, ...args] = argv;
    if (command === undefined) { reject(new Error("Cannot run an empty argv.")); return; }
    const child = spawn(command, args, { cwd, stdio: "inherit", env });
    child.once("error", reject);
    child.once("close", (code) => resolvePromise(code ?? 1));
  });

const defaultInteractive = (argv: readonly string[], cwd: string): Promise<number> =>
  runInteractive(argv, cwd, withoutAmbientTokens());

const PUBLIC_COORD_SOURCE = "https://github.com/gwhizoftv/4horsemen.git";
const isFileUrl = (source: string): boolean => /^file:/i.test(source);
/**
 * A URL or SCP-style address: both have a colon before any slash. Local paths
 * and file: URLs may name an old staging clone.
 */
const isRemoteSource = (source: string): boolean => !isFileUrl(source) && /^[^/:]+:(?!:)/.test(source);

/**
 * Update the running installation with the bootstrap from a fresh clone of main.
 * Sources may hold credentials, so messages name only their category.
 */
const updateCoord = async (
  io: CliIo, runner: ProcessRunner, interactive: NonNullable<CliDependencies["interactive"]>
): Promise<number> => {
  const root = coordinatorSourceRoot;
  const env = hermeticGitEnv(io.env);
  delete env.CDPATH;
  const readHead = async (): Promise<string> => {
    const result = await runner(["git", "rev-parse", "--verify", "HEAD"], root, { env });
    const sha = gitShaSchema.safeParse(result.stdout.trim());
    if (result.exitCode !== 0 || !sha.success) throw new Error(`Cannot read the installed commit in ${root}.`);
    return sha.data;
  };

  const before = await readHead();
  const configured = await runner(["git", "config", "--local", "--get", "remote.origin.url"], root, { env });
  if (configured.exitCode !== 0 && configured.exitCode !== 1) throw new Error(`Cannot read the Git origin of ${root}.`);
  let source = configured.exitCode === 0 ? configured.stdout.trim() : "";
  let category = "the installation's origin";
  if (!isRemoteSource(source)) {
    const override = io.env.COORD_SOURCE;
    source = override ?? PUBLIC_COORD_SOURCE;
    category = override === undefined ? "the public default repository" : "COORD_SOURCE";
  }
  if (source.trim() === "" || source.startsWith("-")) {
    throw new Error(`Cannot update from ${category}: the source must not be blank or begin with "-".`);
  }
  if (!isRemoteSource(source) && !isFileUrl(source)) source = resolve(io.cwd, source);

  io.stdout(`Updating coord in ${root} from ${category}.\n`);
  const directory = mkdtempSync(join(resolve(tmpdir()), "coord-update-"));
  // Ctrl-C also reaches the child. Outlive it so the clone is still removed.
  const ignoreInterrupt = () => { /* The child's exit reports the interruption. */ };
  process.on("SIGINT", ignoreInterrupt);
  try {
    const checkout = join(directory, "src");
    let cloneStatus: number;
    try {
      cloneStatus = (await runner(["git", "clone", "--branch", "main", "--", source, checkout], directory, { env })).exitCode;
    } catch {
      throw new Error(`Cannot start git clone from ${category}.`);
    }
    if (cloneStatus !== 0) {
      io.stderr(`coord: git clone from ${category} exited ${cloneStatus}. Check its access and network; the installation is unchanged.\n`);
      return cloneStatus;
    }
    const status = await interactive(
      ["sh", join(checkout, "scripts/bootstrap.sh"), "--root", root, "--update-from", checkout, "--no-path"], directory, env
    );
    if (status !== 0) {
      io.stderr(`coord: bootstrap exited ${status}. Fix the problem reported above and rerun coord update.\n`);
      return status;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
    process.off("SIGINT", ignoreInterrupt);
  }
  const after = await readHead();
  const version = packageVersion(root);
  io.stdout(before === after
    ? `coord ${version} is already up to date at ${after.slice(0, 8)}.\n`
    : `Updated coord from ${before.slice(0, 8)} to ${after.slice(0, 8)} (version ${version}).\n`);
  return 0;
};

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

const locateWorkspace = (parsed: ParsedArgs, io: CliIo, load: typeof readConfig) =>
  parsed.flags.has("product")
    ? resolveWorkspaceFromProduct(resolve(io.cwd, requireFlag(parsed, "product")), load)
    : resolveWorkspaceFromWorktree(io.cwd, load);

const resolveStart = (parsed: ParsedArgs, io: CliIo, load = readConfig): StartResolution => {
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
      workspace = workspaceLocationFromConfig(configPath, load(configPath).project);
      runtimeRoot = workspace.workspaceRoot;
    }
  } else {
    // The owner checkout and registered agent clones both locate their workspace.
    workspace = locateWorkspace(parsed, io, load);
    configPath = workspace.configPath;
    runtimeRoot = workspace.workspaceRoot;
  }
  const config = load(configPath);
  return {
    configPath,
    config,
    runtimeRoot,
    workspace,
    profile: workflowProfile(parsed.flags.get("profile") ?? config.profile)
  };
};

/** Resolve once per invocation. Claims can block, so recheck both the Git
 * bindings and the validated inputs before using the selected roster. */
const prepareIssueStart = (parsed: ParsedArgs, io: CliIo) => {
  const snapshots = new Map<string, ReturnType<typeof readConfigSnapshot>>();
  const load = (path: string) => {
    const key = resolve(path);
    let snapshot = snapshots.get(key);
    if (!snapshot) {
      snapshot = readConfigSnapshot(key);
      snapshots.set(key, snapshot);
    }
    return snapshot.config;
  };
  const resolution = resolveStart(parsed, io, load);
  const issueAgents = resolveIssueAgents(resolution, parsed.flags.get("agents"));
  const agentRoots = issueAgents.agents.map(agent => agent.root);
  resolveSafeCoordRoot({ coordRoot: resolution.runtimeRoot, agentRoots, create: false });
  const recheck = (existing: IssueRuntimePaths | null = null) => {
    if (!parsed.flags.has("config")) {
      const current = locateWorkspace(parsed, io, load);
      if (current.workspaceRoot !== resolution.runtimeRoot || current.configPath !== resolution.configPath) {
        throw new Error("Workspace changed. Retry the command.");
      }
    }
    for (const [path, snapshot] of snapshots) {
      if (readFileSync(path, "utf8") === snapshot.source) continue;
      // A waiting join uses the checks frozen by the winning start. Allow
      // its activation pins, but never reuse a roster across other edits.
      if (existing && path === resolution.configPath && snapshot.config.adoptedChecks?.length &&
          matchesCheckActivation(snapshot.config, readConfig(path), readStartState(existing).baselineSha)) continue;
      throw new Error("Workspace changed. Retry the command.");
    }
  };
  return { resolution, issueAgents, agentRoots, recheck };
};

const launchSettings = (agent: CoordinatorConfig["agents"][number]): string[] => [
  ...(agent.model === undefined ? [] : [`model=${agent.model}`]),
  ...(agent.effort === undefined ? [] : [`effort=${agent.effort}`])
];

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
  const supplied = ["COORD_GROK_RUNTIME", "COORD_GROK_COMPLETE", "COORD_GROK_RESPONSES"].map((name) => io.env[name] || undefined);
  if (!io.env.COORD_ISSUE) {
    if (supplied.some((value) => value !== undefined)) throw new Error("Issue locations were supplied without COORD_ISSUE.");
    return ["manual", ...launchSettings(registered), ""].join("\n");
  }
  const issue = parseIssue(io.env.COORD_ISSUE);
  if (supplied.some((value) => value === undefined) && supplied.some((value) => value !== undefined)) {
    throw new Error(`The saved locations for issue ${issue} were only partly supplied.`);
  }
  const [runtime, complete, responses] = supplied;
  const paths = runtime === undefined
    ? existingIssueRuntime({ configPath: workspace.configPath, config, runtimeRoot: workspace.workspaceRoot }, issue)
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
  return [`profile=${prepareGrokProfile({ paths, agent: agent.id, clone, host })}`, ...launchSettings(agent), ""].join("\n");
};

const COPILOT_DISALLOWED_SHELLS = new Set([
  "sh", "bash", "zsh", "dash", "fish", "csh", "tcsh", "ksh", "pwsh", "powershell", "cmd",
  "env", "sudo", "su", "xargs", "find", "git", "coord", "gh"
]);

const resolveConcreteCopilotModel = (
  agent: { model?: string },
  home: string | null | undefined,
  env: NodeJS.ProcessEnv
): string => {
  const configured = agent.model !== undefined
    ? { model: agent.model, source: "workspace config" }
    : copilotConfiguredModel(home, env);
  const candidate = configured?.model ?? null;
  if (!candidate || candidate.toLowerCase() === "auto" || !COPILOT_MODEL_PATTERN.test(candidate)) {
    throw new Error(
      `Copilot requires a concrete model id before starting an issue (got ${candidate ? JSON.stringify(candidate) : "none"}). ` +
        "Set agents[].model in workspace config.json, COPILOT_MODEL, or `model` in $COPILOT_HOME/settings.json " +
        "to a concrete model from Copilot's `/model` list (prefer one distinct from your other agents)."
    );
  }
  return candidate;
};

const readRawSavedCopilotModel = (configPath: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { agents?: unknown }).agents)) {
      return null;
    }
    const entry = (parsed as { agents: unknown[] }).agents.find(
      (item): item is { id?: unknown; model?: unknown } =>
        typeof item === "object" && item !== null && (item as { id?: unknown }).id === "copilot"
    );
    return typeof entry?.model === "string" ? entry.model : null;
  } catch {
    return null;
  }
};

const declaredCopilotShellExecutables = (start: ReturnType<typeof readStartState>): string[] => {
  const commands: string[] = [];
  const collect = (list: readonly { argv: readonly string[] }[] | undefined) => {
    for (const item of list ?? []) {
      const exe = item.argv[0];
      if (exe) commands.push(exe);
    }
  };
  collect(start.checks);
  collect(start.verify?.precommit);
  collect(start.verify?.prepush);
  collect(start.verification?.coordinated?.precommit);
  collect(start.verification?.coordinated?.prepush);
  collect(start.verification?.candidate?.checks);
  if (start.dependencyInstall?.argv[0]) commands.push(start.dependencyInstall.argv[0]);
  const allowed = new Set<string>();
  for (const raw of commands) {
    const name = basename(raw);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) continue;
    if (COPILOT_DISALLOWED_SHELLS.has(name.toLowerCase())) continue;
    allowed.add(name);
  }
  return [...allowed].sort();
};

/**
 * The generated Copilot launcher's internal step: validate hook exclusivity,
 * managed wrappers/launcher, host OS sandbox and frozen model. Emit starting
 * settings, canonical issue sandbox paths and sanitized verification executables.
 */
const prepareCopilotLaunch = (requestedClone: string, io: CliIo, copilotTempBase?: string): string => {
  const clone = realpathSync(requestedClone);
  const configPath = localConfigGet(clone, WORKSPACE_CONFIG_KEY);
  if (configPath === null || worktreeRoot(clone) !== clone) {
    throw new Error(`${clone} is not a registered agent clone. Run coord install.`);
  }
  const workspace = workspaceLocationFromConfig(configPath);
  const config = readConfig(workspace.configPath);
  const id = localConfigGet(clone, "consensus.agentId");
  const owns = (agent: CoordinatorConfig["agents"][number]): boolean => {
    const root = resolve(dirname(workspace.configPath), agent.root);
    return agent.id === id && existsSync(root) && realpathSync(root) === clone;
  };
  const registered = config.agents.find(owns);
  if (registered === undefined || registered.id !== "copilot") {
    throw new Error(`${clone} is not the Copilot clone registered in ${workspace.configPath}. Run coord install.`);
  }
  // Hook exclusivity applies in manual mode too: Copilot must never load product
  // Claude hooks alongside coord's hooks, while issue-only permissions stay separate.
  assertCopilotHookExclusivity(clone);
  const supplied = ["COORD_COPILOT_RUNTIME", "COORD_COPILOT_COMPLETE", "COORD_COPILOT_RESPONSES"].map((name) => io.env[name] || undefined);
  if (!io.env.COORD_ISSUE || io.env.COORD_MANUAL === "1") {
    if (!io.env.COORD_ISSUE && io.env.COORD_MANUAL !== "1" && supplied.some((value) => value !== undefined)) {
      throw new Error("Issue locations were supplied without COORD_ISSUE.");
    }
    return ["manual", ...launchSettings(registered), ""].join("\n");
  }
  const issue = parseIssue(io.env.COORD_ISSUE);
  if (supplied.some((value) => value === undefined) && supplied.some((value) => value !== undefined)) {
    throw new Error(`The saved locations for issue ${issue} were only partly supplied.`);
  }
  const [runtimeRoot, complete, responses] = supplied;
  const paths = runtimeRoot === undefined
    ? existingIssueRuntime({ configPath: workspace.configPath, config, runtimeRoot: workspace.workspaceRoot }, issue)
    : (() => {
        const candidate = issueRuntimePaths(runtimeRoot, issue);
        return existsSync(candidate.start) ? withStoredMailbox(candidate) : null;
      })();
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
  if (runtimeRoot !== undefined && (resolve(complete!) !== expected.completeDir || resolve(responses!) !== expected.responsesDir)) {
    throw new Error(`The supplied locations do not match the saved state of issue ${issue}.`);
  }
  if (!agent.model || agent.model.toLowerCase() === "auto" || !COPILOT_MODEL_PATTERN.test(agent.model)) {
    throw new Error(`Issue ${issue} does not have a valid frozen concrete model for Copilot.`);
  }
  assertCopilotLaunchReady({ paths, agent, baseBranch: start.baseBranch, env: io.env });
  const canonical = (target: string): string => existsSync(target) ? realpathSync(target) : resolve(target);
  const full = withStoredMailbox(paths);
  const runtime = agentRuntimePaths(full, agent.id);
  const launcherPath = canonical(resolve(clone, agent.launcher));
  const tmp = prepareCopilotTempDir({
    clone,
    coordRoot: canonical(full.coordRoot),
    completesRoot: canonical(full.completesRoot),
    baseDir: copilotTempBase
  });
  const sandboxPaths = {
    clone,
    coordRoot: canonical(full.coordRoot),
    completesRoot: canonical(full.completesRoot),
    workspaceConfig: canonical(workspace.configPath),
    issueRoot: canonical(full.issueRoot),
    agentDir: canonical(runtime.root),
    inputs: canonical(join(full.issueRoot, "inputs")),
    worktrees: canonical(join(full.issueRoot, "worktrees")),
    responses: canonical(runtime.responsesDir),
    drop: canonical(runtime.completeDir),
    tmp,
    launcher: agent.launcher
  };
  const sandboxProfile = process.platform === "darwin"
    ? canonical(writeCopilotMacSandboxProfile(clone, sandboxPaths))
    : "";
  const lines = [
    ...launchSettings(agent),
    `clone=${sandboxPaths.clone}`,
    `coord_root=${sandboxPaths.coordRoot}`,
    `completes_root=${sandboxPaths.completesRoot}`,
    `workspace_config=${sandboxPaths.workspaceConfig}`,
    `issue_root=${sandboxPaths.issueRoot}`,
    `agent_dir=${sandboxPaths.agentDir}`,
    `inputs=${sandboxPaths.inputs}`,
    `worktrees=${sandboxPaths.worktrees}`,
    `responses=${sandboxPaths.responses}`,
    `drop=${sandboxPaths.drop}`,
    `tmp=${sandboxPaths.tmp}`,
    `launcher=${launcherPath}`,
    ...(sandboxProfile ? [`sandbox_profile=${sandboxProfile}`] : []),
    ...declaredCopilotShellExecutables(start).map((cmd) => `allow_shell=${cmd}`)
  ];
  return `${lines.join("\n")}\n`;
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

const defaultStartEffects = (backend: TerminalBackend, headless: boolean): NonNullable<CliDependencies["startEffects"]> => async (input) => {
  const mirror = new BareMirror(input.paths.mirror, input.origin, undefined,
    input.githubAccount === null ? null : { account: input.githubAccount, cliEntry: coordCliEntry() });
  await mirror.initialize(input.githubAccount === null ? null : input.githubProfile);
  const terminal = backend.create(issueTerminalWorkspace(input.paths));
  await terminal.startSession(input.issue, input.agents, (agentId) => agentRuntimePaths(input.paths, agentId).terminalLogs,
    { paths: input.paths });
  let opened: OpenOwnerAgentClientsResult | undefined;
  try {
    const log = input.log ?? defaultIo.stdout;
    if (!headless) {
      opened = await terminal.openOwnerAgentClients(input.issue, input.agents);
      reportOwnerAgentClients(opened, log);
    }
    const report = (message: string) => log(message + "\n");
    for (const problem of await terminal.confirmLaunch?.(input.issue, report) ?? []) report(problem);
  } catch (error) {
    await terminal.stopSession(input.issue);
    throw error;
  }
  return { cleanup: () => terminal.stopSession(input.issue), opened };
};

class LaunchFailure extends Error {}

const defaultManualUi = (backend: TerminalBackend, reply?: (url: string) => void,
  register?: CliDependencies["remoteRegistration"]): NonNullable<CliDependencies["manualUi"]> => async (input) => {
  const terminal = backend.create({ ...terminalWorkspace(input), root: input.root, settings: input.settings });
  await terminal.preflight(input.agents);
  terminal.beginManualCapture?.();
  try {
    await terminal.ensureSession("manual", input.agents);
    const opened = reply ? null : await terminal.openOwnerAgentClients("manual", input.agents, { onlyMissing: true });
    let pending = false;
    const problems = await terminal.confirmLaunch?.("manual", message => {
      pending = true;
      input.log?.(message + "\n");
    }) ?? [];
    if (problems.length) throw new LaunchFailure(problems.join("\n"));
    if (opened) return { ...opened, pending };
    if (!terminal.remoteLink || !reply) throw new LaunchFailure("Remote viewer unavailable");
    reply(await terminal.remoteLink("manual", input.agents, false, primary => register?.({ start: null, primary })));
    return { status: "opened", count: 0 };
  } finally { await terminal.closeCapture?.(); }
};

/** An owner command that works from any directory. */
const ownerCommand = (command: string, { configPath, coordRoot }: { configPath: string; coordRoot: string }): string =>
  `coord ${command} --config ${shellQuote(configPath)} --coord-runtime ${shellQuote(coordRoot)}`;

const issueTeardown = (paths: IssueRuntimePaths, io: CliIo, fallback?: CoordinatorConfig["ownerUi"]) => ({
  issue: paths.issue,
  agentIds: readStartState(paths).agents.map((agent) => agent.id),
  ...issueTerminalWorkspace(paths, undefined, fallback),
  log: io.stdout
});

/** Close the agents first: ending the host session also ends this process. Returns a viewer warning. */
const closeHostedSession = async (backend: TerminalBackend, options: ReturnType<typeof issueTeardown> & { finish?: boolean },
  beforeEnd: (warning: string | void) => void): Promise<void> => {
  const terminal = backend.create(options);
  if (!terminal.stopAgents) throw new Error("Cannot stop agent panes");
  beforeEnd(await terminal.stopAgents(options.issue, options.agentIds, closerFor(options, [options.issue])));
  await backend.detachIssue({ ...options, agentIds: [], terminalCloser: null });
};

/** Read-only: name the clones an ended run left off base or dirty. Their work is never discarded here. */
const reportClones = (paths: IssueRuntimePaths, io: CliIo): void => {
  const start = readStartState(paths);
  let reset = false;
  for (const clone of snapshotCloneReadiness({ agents: start.agents, issue: start.issue, branchTemplate: start.branchTemplate })) {
    if (!clone.available || (clone.head === start.baseBranch && clone.dirtyLines.length === 0)) continue;
    const where = clone.head === "HEAD" ? "has a detached HEAD" : `is on ${clone.head}`;
    const dirty = clone.dirtyLines.length ? ` with ${clone.dirtyLines.length} uncommitted file(s)` : "";
    io.stdout(`${clone.agent}'s clone ${clone.clone} ${where}${dirty}. Its work was kept.\n`);
    reset ||= clone.head === clone.branch;
  }
  if (reset) {
    io.stdout(`To return clones on this issue's branches to ${start.baseBranch}, DISCARDING their uncommitted files: ` +
      `${ownerCommand(`reset-clones ${start.issue}`, start)}\n`);
  }
};

/** A finished run's own cleanup. An abandoned run closes the same way, but its clones are only reported. */
const detachCompletedIssue = async (paths: IssueRuntimePaths, io: CliIo, backend: TerminalBackend,
  mode: "hosted" | "foreground" | "recovery"): Promise<number> => {
  const cursors = readCursorsState(paths);
  if (cursors.abandoned) {
    const options = issueTeardown(paths, io);
    if (mode === "hosted") await closeHostedSession(backend, options, () => reportClones(paths, io));
    else { await backend.detachIssue(options); reportClones(paths, io); }
    return 0;
  }
  if (!cursors.completed) return 0;
  const start = readStartState(paths);
  if (outstandingHooks(start, cursors)) {
    io.stdout("Automatic teardown deferred while post-completion hooks are outstanding.\n");
    return 0;
  }
  const options = { ...issueTeardown(paths, io), finish: true };
  const teardown: NonNullable<CursorsState["teardown"]> = { exitCode: null };
  const hosted = mode === "hosted";
  // A failed final detach can follow successful clone cleanup. Do not
  // discard work added to the clones since then on a retry.
  if (mode === "recovery") teardown.refused = cursors.teardown?.refused;
  try {
    const viewWarning = "Cannot close all owner views. The report is saved.";
    // runCli writes the only exit trailer after the hosting session closes.
    if (hosted) {
      await closeHostedSession(backend, options, warning => {
        if (warning) {
          teardown.warning = viewWarning;
          io.stderr(viewWarning + "\n");
        }
        teardown.refused ??= readyClones(paths, start, io);
      });
    } else {
      const outcome = await backend.detachIssue(options);
      if (outcome.terminalClose === "failed") teardown.warning = viewWarning;
      teardown.refused ??= readyClones(paths, start, io, outcome.killedSessions.length);
    }
    teardown.exitCode = teardown.refused?.length ? 1 : 0;
    return teardown.exitCode;
  } catch (error) {
    teardown.exitCode = 2;
    teardown.error = redactDiagnostic(error instanceof Error ? error.message : String(error)) ?? "Teardown failed";
    throw error;
  } finally {
    // The viewer may already be showing the published PR. Advance its
    // report revision even when the final session has disappeared.
    mutateCursorsState(paths, current => ({ ...current, teardown }));
  }
};

function readyClones(paths: IssueRuntimePaths, start: ReturnType<typeof readStartState>, io: CliIo, killed?: number) {
  const readiness = makeAgentClonesBaseReady({
    agents: start.agents,
    issue: start.issue,
    branchTemplate: start.branchTemplate,
    baseBranch: start.baseBranch,
    log: io.stdout
  });
  // A later checkout can fail after reset/clean succeeded. Count the completed
  // discard from the structured result even when final readiness was refused.
  const cleaned = readiness.filter((result) => result.discardedPaths.length > 0).length;
  const checkedOut = readiness.filter((result) => result.action === "checked-out").length;
  const alreadyBase = readiness.filter((result) => result.action === "already-base").length;
  const refused = readiness.filter((result) => result.action === "refused");
  const skipped = readiness.filter((result) => result.action === "skipped-missing").length;
  io.stdout(killed === undefined ? `Issue ${start.issue} complete.\n` : `Issue ${start.issue} complete: killed ${killed} session(s).\n`);
  io.stdout(
    `Clone readiness: cleaned ${cleaned}, checked out ${checkedOut}, already base ${alreadyBase}, ` +
      `refused ${refused.length}, skipped ${skipped}.\n`
  );
  if (refused.length === 0) return [];

  for (const result of refused) {
    io.stderr(
      `  refused ${result.agent} (${result.clone}): ${result.reason ?? "readiness refused"}\n`
    );
  }
  io.stderr(
    `Clone readiness refused for ${refused.length} clone(s). ` +
      `Resolve the reported problems, then run ${ownerCommand(`reset-clones ${start.issue}`, start)}.\n`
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
  return refused.map(({ agent, reason }) => ({ agent, reason: redactDiagnostic(reason) ?? "readiness refused" }));
}

/** Observe the original registration without launching a coordinator or taking a claim. */
async function remoteOutcome(workspace: StartResolution, key: string, run: RemoteRun, runner: ProcessRunner,
  cwd: string): Promise<RemoteOutcome | undefined> {
  const probe = () => run.primary ? primaryState(run.primary, runner, cwd) : undefined;
  const check = async (): Promise<RemoteOutcome | undefined> => {
    if (key === "manual") {
      // Issue numbers are positive, so zero selects only workspace-wide claims.
      const owner = currentRunner(workspace.runtimeRoot, 0);
      const session = await probe();
      if (session === "reopened" || (session === "gone" && !owner)) {
        const reopened = session === "reopened" ? " A new session is open." : "";
        return { code: 0, text: `Manual mode detached.${reopened} Check the output of coord detach manual for any refused clone resets.` };
      }
      return;
    }
    const issue = parseIssue(key);
    const paths = existingIssueRuntime(workspace, issue);
    if (!paths) {
      // A wipe through an explicit legacy root can remove start.json and
      // the issue directory before releasing its only claim in that root.
      const outer = legacyRoot(workspace.runtimeRoot, workspace.configPath, workspace.config.project);
      const pending = (root: string) => {
        const candidate = issueRuntimePaths(root, issue);
        // A known issue from another product in the flat root is unrelated.
        if (root === outer && statSync(candidate.start, { throwIfNoEntry: false })) {
          return matchesConfig(candidate, workspace.configPath);
        }
        return currentRunner(root, issue)?.issue === issue || !!statSync(candidate.issueRoot, { throwIfNoEntry: false });
      };
      if (pending(workspace.runtimeRoot) || (outer && pending(outer))) return;
      const session = await probe();
      if (!run.primary || session === "gone" || session === "reopened")
        return { code: 4, text: `Issue ${issue}: The original run was removed.` };
      return;
    }
    // Read ownership before the result. Recovery can retry a saved failure
    // without clearing it and publishes the new result before releasing.
    const busy = currentRunner(paths.coordRoot, issue)?.issue === issue;
    const start = readStartState(paths);
    if (issueIdentity(issue, start) !== run.start)
      return { code: 4, text: `Issue ${issue}: The original run was replaced.` };
    const state = readCursorsState(paths);
    if (state.completed || state.abandoned) return busy ? undefined : runOutcome(start, state);
    const session = await probe();
    // A new coordinator can already own a reopened session of the same run.
    if (session === "reopened" || (session === "gone" && !busy)) return runOutcome(start, state, session === "reopened");
  };
  try {
    const first = await check();
    if (!first) return;
    // A detach may have started while the session listing was in flight.
    const second = await check();
    if (second?.code === first.code && second.text === first.text) return second;
  } catch { /* Unreadable or conflicting state and failed probes are not evidence of an end. */ }
}

export const runCli = async (argv: readonly string[], dependencies: CliDependencies = {}): Promise<number> => {
  const io: CliIo = { ...defaultIo, ...dependencies.io };
  const reply = dependencies.remoteReply;
  const handover = argv[0] === "run" ? io.env.COORD_CLAIM_HANDOVER : undefined;
  delete io.env.COORD_CLAIM_HANDOVER;
  let claim: ReturnType<typeof claimRunner> | undefined;
  let joined: RunnerRecord | undefined;
  let log: ReturnType<typeof openRunnerLog> | undefined;
  const finishStep = () => { /* detach waits for the hosted process to finish cleanup */ };
  let exit = 1;
  const runner = dependencies.processRunner ?? runArgv;
  let ownerUi: OwnerUiKind | undefined;
  const terminalBackend = dependencies.terminalBackend ?? defaultTerminalBackend;
  const verboseState = { enabled: false };
  const defaultMakeRunLoop = (paths: IssueRuntimePaths, explicit = false): CliRunLoop =>
    new CoordinatorRunLoop(paths, {
      skipOwnerViews: !explicit && !!(handover || reply),
      launchEnv: io.env,
      terminal: terminalBackend.create(issueTerminalWorkspace(paths, ownerUi)),
      log: (message) => io.stdout(`${message}\n`),
      verbose: (message) => {
        if (verboseState.enabled) io.stdout(`${message}\n`);
      }
    });
  const makeRunLoop = dependencies.makeRunLoop ?? defaultMakeRunLoop;
  const startEffects =
    dependencies.startEffects ??
    (dependencies.makeRunLoop === undefined
      ? defaultStartEffects(terminalBackend, !!reply)
      : async () => ({ cleanup: async () => undefined }));
  const manualUi = dependencies.manualUi ?? defaultManualUi(terminalBackend, reply, dependencies.remoteRegistration);
  const setup = { ...workspaceCommands, ...dependencies.workspaceCommands };
  const sessionExists =
    dependencies.sessionExists ??
    ((name: string) => terminalBackend.sessionExists(name, runner, io.cwd));

  const grokHost: GrokHost = { env: io.env, ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
    ...(dependencies.grokTempRoots === undefined ? {} : { tempRoots: dependencies.grokTempRoots }) };
  const confirm = dependencies.confirm ?? defaultConfirm;
  const choose = dependencies.choose ?? defaultChoose;
  const reviewAgentSettings = async (parsed: ParsedArgs, agents: string[], saved: CoordinatorConfig | null) => {
    const settings: AgentSettingChoices = { reviewed: saved?.agents ?? null };
    if (flagIsSet(parsed, "dry-run")) {
      if (agents.includes("codex")) {
        if (flagIsSet(parsed, "no-codex-quota")) settings.codexQuota = null;
        io.stdout(settings.codexQuota === null ? "Dry run: would disable Codex quota checks.\n" : "Dry run: skipping Codex quota check.\n");
      }
      return settings;
    }
    if (agents.includes("muse") && saved?.agents.some(a => a.id === "muse" && a.delivery === "pull")) {
      const answer = await choose("Muse uses pull. Allow coord to type into its terminal?", ["Keep pull", "Use both"]);
      if (answer) settings.museDelivery = answer === "Use both" ? "both" : "pull";
    }
    if (agents.includes("codex")) {
      if (flagIsSet(parsed, "no-codex-quota")) settings.codexQuota = null;
      else if (dependencies.home !== null) {
        const env = dependencies.home === undefined ? io.env : dependencies.io?.env ?? {};
        settings.codexQuota = await setUpCodexQuota({
          saved: saved?.agents.find(a => a.id === "codex")?.codexQuota,
          home: agentCodexHome(resolve(dependencies.home ?? homedir()), env),
          read: dependencies.codexQuota ?? readCodexQuota, confirm, log: io.stdout
        });
      }
    }
    return settings;
  };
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
  const detachManualClaimed = async (workspaceRoot: string, cleanup: ManualCleanup, dryRun: boolean): Promise<number> => {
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

  // The same guard covers explicit detach and the prompt to close manual
  // mode during startup. A single-issue start alone cannot protect clones.
  const detachManual = async (workspace: ResolvedWorkspace, dryRun: boolean): Promise<number> => {
    const cleanup = manualCleanup(workspace.config, workspace.configPath);
    const { runtimeRoot } = workspace;
    if (dryRun || claim?.row.issue === null) return detachManualClaimed(runtimeRoot, cleanup, dryRun);
    resolveSafeCoordRoot({ coordRoot: runtimeRoot, agentRoots: cleanup.agents.map(a => a.root), create: false });
    const guard = claimWorkspace(workspace, null, "detach", { held: claim?.tokens });
    try { return await detachManualClaimed(runtimeRoot, cleanup, false); }
    finally { guard.release(); }
  };

  /** A leftover manual session blocks automation; offer to close it rather than only refusing. */
  const assertNoManualSession = async (workspace: ResolvedWorkspace, offer = true): Promise<void> => {
    const identity = workspaceUiIdentity(workspace.runtimeRoot);
    const manual = sessionName("manual", identity);
    if (!(await sessionExists(manual))) return;
    if (offer && await confirm(
      `Manual mode is still open for this workspace (session ${manual}). ` +
        `Close its agents and return their clones to ${workspace.config.baseBranch}?`
    )) {
      if (await detachManual(workspace, false) === 0) return;
      throw new Error("Manual mode is not fully closed; resolve the clone refusals above, then retry.");
    }
    throw new Error(
      `Manual mode is active for this workspace (session ${manual}). Run \`coord detach manual\` first.`
    );
  };

  const issueWorkspace = (paths: IssueRuntimePaths) => {
    const configPath = readStartState(paths).configPath;
    const config = readConfig(configPath);
    const workspace = workspaceLocationFromConfig(configPath, config.project);
    const runtimeRoot =
      workspace.layout === "nested" && resolve(paths.coordRoot) === resolve(workspace.coordRoot)
        ? workspace.workspaceRoot
        : paths.coordRoot;
    return { runtimeRoot, configPath, config };
  };

  const assertIssueCanRun = (paths: IssueRuntimePaths) => assertNoManualSession(issueWorkspace(paths));

  const attachIssue = async (paths: IssueRuntimePaths, mode: "attach" | "resume" | "join" = "attach") => {
    await assertIssueCanRun(paths);
    // A new coordinator needs GitHub even if all panes survived. Reopening
    // existing views only needs access when we actually launch an agent.
    if (mode === "resume") await preflightIssueGitHub(paths);
    const loop = dependencies.makeRunLoop?.(paths) ?? defaultMakeRunLoop(paths, mode === "attach");
    if (loop.restoreTerminals === undefined) throw new Error("This runner does not support terminal recovery.");
    if (mode === "resume") return await loop.restoreTerminals();
    let guard: ReturnType<typeof claimSessionChange> | undefined;
    try {
      return await loop.restoreTerminals(async () => {
        // Runs only before agents are launched, so an open view can always be reattached.
        // Hold the claim until they are up, or another start could take the clones first.
        guard = claimSessionChange(paths.coordRoot, paths.issue, "attach");
        const workspace = issueWorkspace(paths);
        await assertNoManualSession(workspace, false);
        await assertClonesFree(workspace, paths.issue, readStartState(paths).agents);
        await preflightIssueGitHub(paths);
      });
    } finally { guard?.release(); }
  };

  /** A loop handed over by startIssue was already validated against the account. */
  const runForeground = async (paths: IssueRuntimePaths, started?: CliRunLoop): Promise<number> => {
    if (started === undefined) await preflightIssueGitHub(paths);
    const loop = started ?? makeRunLoop(paths);
    const controller = new AbortController();
    let stopCode = 0;
    let stopReason: Parameters<Parameters<typeof startInteractiveSession>[0]["stop"]>[0] | undefined;
    let session: InteractiveSession | null = null;
    const stdout = io.stdout, stderr = io.stderr;
    // Like sessionExists, test defaults must not operate on the host UI.
    // An explicitly injected terminal still exercises the interactive path.
    const terminal = dependencies.terminal ?? (!handover && process.env.VITEST !== undefined ? null : {
      input: process.stdin, output: process.stdout
    });
    try {
      session = terminal === null ? null : startInteractiveSession({
        ...terminal,
        log: log?.write,
        signal: controller.signal,
        stop: (reason) => {
          stopReason = reason;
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
          attach: async () => { await attachIssue(paths); },
          agents: () => readCursorsState(paths).activeRoster,
          drop: (agent) => { dropOwnerAgent(paths, agent); },
          holds: () => readCursorsState(paths).holds,
          releaseHold: (hold, resetBudget) => { setOwnerPause(paths, false, { hold, resetBudget }); },
          reminders: () => loop.reminders?.() ?? [],
          steer: (text) => { queueOwnerGuidance(paths, text); },
          answer: (id, choice) => { applyOwnerAnswer(paths, id, choice); }
        }
      });
      if (session !== null) io.stdout = io.stderr = session.print;
      await loop.run(controller.signal);
    } finally {
      // Keep detach and the closing tmux session from interrupting clone
      // cleanup once the interactive session removes its signal handlers.
      if (log) {
        process.on("SIGTERM", finishStep);
        process.on("SIGHUP", finishStep);
      }
      session?.close();
      io.stdout = stdout; io.stderr = stderr;
      await session?.settled();
    }
    const mode = log ? "hosted" : "foreground";
    if (!controller.signal.aborted) return detachCompletedIssue(paths, io, terminalBackend, mode);
    const command = (name: string) => ownerCommand(`${name}${paths.issue}`, readStartState(paths));
    if (stopReason === "close") {
      // The last step may have finished the run, which then owes its full cleanup.
      const last = readCursorsState(paths);
      if (last.completed || last.abandoned) return detachCompletedIssue(paths, io, terminalBackend, mode);
      const options = issueTeardown(paths, io);
      const report = () => io.stdout(`Agents closed. Issue ${paths.issue} stays open. Resume with ${command("")}\n`);
      if (log) await closeHostedSession(terminalBackend, options, report);
      else { await terminalBackend.detachIssue(options); report(); }
    } else if (stopReason !== "terminate" && stopReason !== "error") {
      // Stopping alone never tears down agent sessions, even if the last tick
      // completed the run.
      io.stdout(`The agents are still running. Close them with ${command("detach ")}\n`);
    }
    return stopCode;
  };

  /** Explicitly close one issue: stop its coordinator, then its sessions. Null if nothing was closed. */
  const closeIssue = async (root: string, options: Parameters<TerminalBackend["detachIssue"]>[0] & { issue: number },
    retry: string, beforeStop?: () => void) => {
    if (options.dryRun) return terminalBackend.detachIssue(options);
    let guard;
    try { guard = claimSessionChange(root, options.issue, "detach"); }
    catch (error) {
      if (!(error instanceof Occupied)) throw error;
      io.stderr(`${error.message} Nothing closed. Retry ${retry}.\n`);
      return null;
    }
    try {
      // Publish abandonment under the same claim that covers shutdown.
      // A remote watcher can then see when cleanup ends even if it fails.
      beforeStop?.();
      const owner = currentRunner(root, options.issue);
      if (owner?.purpose === "coordinator" && !await stopRunner(owner, 30000)) {
        io.stderr(`Coordinator pid ${owner.pid} will stop after its current step. Nothing closed. Retry ${retry}.\n`);
        return null;
      }
      return await terminalBackend.detachIssue(options);
    } finally { guard.release(); }
  };

  /** Abandon a run if it still needs it, then close its agents. Repeating this is safe. */
  const endRun = async (paths: IssueRuntimePaths, details: { reason?: string; questionId?: string } = {}): Promise<number> => {
    const command = details.questionId === undefined ? "abandon" : `answer ${shellQuote(details.questionId)} abandon`;
    const retry = issueCommand(command, paths.issue, paths.coordRoot);
    const closed = await closeIssue(paths.coordRoot, issueTeardown(paths, io), retry, () => {
      if (details.questionId !== undefined) {
        const { alreadyApplied } = applyOwnerAnswer(paths, details.questionId, "abandon");
        io.stdout(alreadyApplied ? "Owner answer was already applied.\n" : "Owner answer abandon applied.\n");
      } else {
        const now = new Date().toISOString();
        mutateCursorsState(paths, (current) => {
          if (current.abandoned) return current;
          if (current.completed) {
            throw new Error(`Issue ${paths.issue} is already complete, so it was not abandoned. ` +
              `Close any agents still open with ${ownerCommand(`detach ${paths.issue}`, readStartState(paths))}`);
          }
          appendJournal(paths, { type: "abandoned", details }, now);
          return cursorsStateSchema.parse({ ...current, abandoned: true, ownerQuestion: null, updatedAt: now });
        });
      }
      io.stdout("Workflow abandoned; runtime state was retained.\n");
    });
    if (closed === null) {
      io.stderr(`The agents may still be running. Close them with ${retry}\n`);
      return 1;
    }
    io.stdout(`Closed ${closed.killedSessions.length} session(s) for issue ${paths.issue}.\n`);
    reportClones(paths, io);
    return 0;
  };

  /** What a prompt is about: this run and this exact tmux session. Null when either cannot be identified. */
  const observeLeftover = async (paths: IssueRuntimePaths) => {
    try {
      const run = startIdentity(paths.coordRoot, paths.issue);
      const primary = await terminalBackend.create(issueTerminalWorkspace(paths)).primaryIdentity?.(paths.issue);
      return primary === undefined ? null : { run, primary };
    } catch { return null; }
  };

  /** Close only the stopped session the owner was asked about. It never stops a coordinator. False if nothing was closed. */
  const closeLeftover = async (paths: IssueRuntimePaths, observed: NonNullable<Awaited<ReturnType<typeof observeLeftover>>>): Promise<boolean> => {
    let guard;
    try { guard = claimRunner(paths.coordRoot, paths.issue, "detach"); }
    catch (error) {
      if (!(error instanceof Occupied)) throw error;
      io.stderr(`Issue ${paths.issue} is in use again, so nothing was closed. ${error.message}\n`);
      return false;
    }
    try {
      if (!isDeepStrictEqual(await observeLeftover(paths), observed)) {
        io.stderr(`Issue ${paths.issue}'s session changed while you were answering, so nothing was closed.\n`);
        return false;
      }
      const outcome = await terminalBackend.detachIssue(issueTeardown(paths, io));
      io.stdout(`Closed ${outcome.killedSessions.length} session(s) for issue ${paths.issue}. Its work and saved state were kept.\n`);
      return true;
    } finally { guard.release(); }
  };

  const mergedByHand = async (paths: IssueRuntimePaths, state: CursorsState): Promise<string | null> => {
    // Like sessionExists, test defaults must not reach the real GitHub.
    if (dependencies.processRunner === undefined && process.env.VITEST !== undefined) return null;
    const start = readStartState(paths);
    const branches = start.originalRoster.map((agent) => issueBranchFor(start.branchTemplate, start.issue, agent));
    const commits = new Set([...state.accepted.map((entry) => entry.productPin), state.publication.finalSha]);
    return finishedOnGitHub({
      origin: start.origin, issue: start.issue, pullRequest: state.publication.url,
      branches: branches.flatMap((branch) => [branch, `${branch}-final`]),
      commits: [...commits].filter((sha): sha is string => typeof sha === "string" && sha !== start.baselineSha),
      baseBranch: start.baseBranch, since: start.createdAt, cwd: io.cwd, runner: withGitHubAccount(runner, start.githubAccount)
    });
  };

  const waiting = (state: CursorsState): boolean => !state.completed && !state.abandoned &&
    (state.paused || state.manualPaused || state.holds.length > 0 || state.ownerQuestion !== null);

  /**
   * Report runs that ended without closing, and offer to close them. Nothing is
   * ever closed without a yes. Returns an exit code when the owner's answer
   * replaces this command. Call it before claiming anything: a claim sweeps the
   * dead ones that reveal a crash.
   */
  const reviewRuns = async (workspace: ResolvedWorkspace, named: number | null, mode: "host" | "view" | "status"): Promise<number | null> => {
    // Agent panes set these variables. They may start coord but must not be offered each other's sessions.
    if (dependencies.skipOffers || handover || reply || io.env.COORD_ISSUE || io.env.COORD_MANUAL) return null;
    const dead = new Map<string, number[]>();
    for (const paths of workspaceIssues(workspace)) {
      const { issue, coordRoot } = paths;
      let start, state: CursorsState | undefined;
      try { start = readStartState(paths); state = readCursorsState(paths); }
      catch { /* incomplete or older state: only its session can be reported */ }
      const command = (name: string) => ownerCommand(name, { configPath: workspace.configPath, coordRoot });
      const session = sessionName(issue, paths);
      const open = await sessionExists("=" + session);

      if (start && state && waiting(state) && (open || issue === named)) {
        const identity = issueIdentity(issue, start);
        const reason = await mergedByHand(paths, state);
        if (reason !== null) {
          const abandon = issueCommand("abandon", issue, coordRoot);
          io.stderr(`Issue ${issue} is paused, but ${reason}. If coord was merging it, resuming lets coord finish.\n`);
          if (mode === "status" || !await confirm(`End issue ${issue} and close its agents? No work is discarded.`)) {
            io.stderr(`To end it: ${abandon}\n`);
          } else if (startIdentity(coordRoot, issue) !== identity || !waiting(readCursorsState(paths))) {
            io.stderr(`Issue ${issue} changed while you were answering, so it was not ended.\n`);
          } else {
            const code = await endRun(paths, { reason });
            if (issue === named) return code;
            continue;
          }
        }
      }

      if (!open || currentRunner(coordRoot, issue)) continue;
      if (!dead.has(coordRoot)) dead.set(coordRoot, deadRunners(coordRoot));
      const { stopped, exitCode } = stoppedConsole(paths);
      const crashed = dead.get(coordRoot)!.includes(issue) || (stopped && ![0, 130, 143].includes(exitCode ?? -1));
      if (!crashed && mode !== "host") continue;
      const finished = !state || state.completed || state.abandoned;
      const how = crashed ? "its coordinator did not exit cleanly" : "its coordinator was stopped";
      if (issue === named && mode === "host") {
        if (crashed && !finished) io.stderr(`Issue ${issue}: ${how}. Resuming it.\n`);
        continue;
      }
      io.stderr(`Issue ${issue} still has agents open in session ${session}: ${how}.\n`);
      const close = "Close its agents", resume = `Resume issue ${issue} instead`;
      const observed = mode === "status" ? null : await observeLeftover(paths);
      const answer = observed && await choose(`What should happen to issue ${issue}?`,
        [close, ...(finished ? [] : [resume]), "Leave it as it is"]);
      if (observed && answer === close) {
        if (await closeLeftover(paths, observed) && issue === named) return 0;
      } else if (answer === resume) {
        io.stdout(`Resuming issue ${issue} instead of running this command.\n`);
        return runCli([String(issue), "--config", workspace.configPath, "--coord-runtime", coordRoot], { ...dependencies, skipOffers: true });
      } else {
        io.stderr(`  Close: ${command(`detach ${issue}`)}\n${finished ? "" : `  Resume: ${command(String(issue))}\n`}`);
      }
    }
    return null;
  };

  /**
   * The one place that refuses to share clones. Call it holding this issue's
   * claim and before touching a clone, so two overlapping starts cannot both pass.
   */
  const assertClonesFree = async (workspace: ResolvedWorkspace, issue: number, agents: readonly { id: string; root: string }[]): Promise<void> => {
    const real = (root: string) => existsSync(root) ? realpathSync(root) : resolve(root);
    const mine = new Set(agents.map((agent) => real(agent.root)));
    const refuse = (other: number, coordRoot: string, shared: string[] | null, why: string, fix: string,
      configPath = workspace.configPath): never => {
      throw new Error(`Issue ${other} ${why} and ${shared ? `uses the same clones (${shared.join(", ")})` : "may use the same clones"}. ` +
        `${fix} ${ownerCommand(`detach ${other}`, { configPath, coordRoot })}`);
    };
    const own = new Set(workspaceIssues(workspace).map((run) => run.issueRoot));
    const outer = legacyRoot(workspace.runtimeRoot, workspace.configPath, workspace.config.project);
    const roots = [workspace.runtimeRoot, ...(outer ? [outer] : [])];
    // Another config can share a flat or outer runtime root. Only its known clones can conflict.
    for (const root of roots) {
      for (const row of liveRunners(root)) {
        if (row.issue === null || row.issue === issue || !["start", "coordinator", "attach"].includes(row.purpose)) continue;
        const other = issueRuntimePaths(root, row.issue);
        const shared = sharedAgents(other, mine, real);
        if (shared === null && (existsSync(other.start) ? !own.has(other.issueRoot) : root === outer)) continue;
        if (shared === null || shared.length) refuse(row.issue, root, shared, `is running (${row.purpose}, pid ${row.pid})`,
          "Wait for it, or stop it with", shared ? readStartState(other).configPath : undefined);
      }
    }
    for (const other of roots.flatMap((root) => listIssueNumbersInWorkspace(root).map((number) => issueRuntimePaths(root, number)))) {
      if (other.issue === issue) continue;
      const shared = sharedAgents(other, mine, real);
      if (shared === null ? !own.has(other.issueRoot) : !shared.length) continue;
      if (await sessionExists("=" + sessionName(other.issue, other))) {
        refuse(other.issue, other.coordRoot, shared, `still has agents open (session ${sessionName(other.issue, other)})`, "Close them with",
          shared ? readStartState(other).configPath : undefined);
      }
    }
  };

  const acquire = async (target: string | StartResolution, issue: number, join: boolean) => {
    for (;;) {
      try {
        if (typeof target === "string") {
          claim = claimRunner(target, issue, "start");
          return null;
        }
        const guard = claimWorkspace(target, issue, "start");
        claim = guard;
        return guard.existing;
      } catch (error) {
        if (!(error instanceof Occupied)) throw error;
        if (!join) {
          if (argv[0] === "resume" && error.record.purpose === "coordinator")
            throw new Error("Coordinator already running. Repeat resume without --run.");
          throw error;
        }
        let owner: RunnerRecord | undefined = error.record;
        if (owner.purpose === "start" || owner.purpose === "attach") {
          while ((owner = currentRunner(error.root, issue))?.token === error.record.token) await wait(150);
          // A one-shot start can release without handing over. Retry the
          // workspace lookup under a fresh claim in that case.
          if (owner?.purpose !== "coordinator") continue;
        }
        if (owner.purpose !== "coordinator") throw error;
        joined = owner;
        if (typeof target === "string") return null;
        const existing = existingIssueRuntime(target, issue);
        if (!existing || existing.coordRoot !== error.root) throw new Error("Coordinator changed. Retry the command.");
        return existing;
      }
    }
  };

  const runIssue = async (paths: IssueRuntimePaths, resolution?: StartResolution, started?: CliRunLoop,
    opened?: OpenOwnerAgentClientsResult | null | void): Promise<number> => {
    const { issue, coordRoot } = paths;
    const state = readCursorsState(paths);
    if (reply && state.abandoned) throw new Error("This issue was abandoned. There is no active page.");
    if (!state.completed && resolution && !started) {
      await assertNoManualSession(resolution);
    }
    if (!state.completed && !state.abandoned && !started && !joined && !handover) {
      await assertClonesFree(resolution ?? issueWorkspace(paths), issue, readStartState(paths).agents);
    }
    if (handover || state.abandoned ||
        (!state.completed && process.env.VITEST !== undefined && !dependencies.terminalBackend && !reply)) {
      exit = await runForeground(paths, started);
      return exit;
    }
    const view = issueTerminalWorkspace(paths, ownerUi);
    const terminal = terminalBackend.create(view);
    const start = readStartState(paths);
    const currentState = () => {
      const latest = readCursorsState(paths);
      if (latest.abandoned || startIdentity(coordRoot, issue) !== issueIdentity(issue, start)) {
        throw new Error("The issue was abandoned or replaced. There is no active page for this run.");
      }
      return latest;
    };
    const recoverCompletion = async (latest: CursorsState): Promise<number> => {
      // A live coordinator is already doing this work and its page will update.
      if (!claim || joined) return 0;
      const hooks = outstandingHooks(start, latest);
      const retry = pendingReviewComment(latest);
      // Older issues have no teardown record. Preserve evidence that cleanup
      // is owed even if the hooks finish while another issue owns the clones.
      if (!latest.teardown && (hooks || await sessionExists("=" + terminal.sessionName(issue)))) {
        latest = requireStateMutation(paths, latest.stateRevision, current => ({ ...current, teardown: { exitCode: null } }));
      }
      if (retry) await preflightIssueGitHub(paths);
      if (hooks || retry) {
        if (!currentState().completed) throw new Error("Issue completion changed.");
        await (started ?? makeRunLoop(paths)).run();
        latest = currentState();
      } else if (!reply) {
        io.stdout(renderIssueReport(start, latest, existingLifecycle(paths) ?? undefined));
      }
      if (!latest.completed) throw new Error("Issue completion changed.");
      if (!latest.teardown || latest.teardown.exitCode === 0 || latest.teardown.exitCode === 1) {
        return latest.teardown?.exitCode ?? 0;
      }
      if (outstandingHooks(start, latest)) {
        io.stdout("Automatic teardown deferred while post-completion hooks are outstanding.\n");
        return 0;
      }

      // Only clone/session teardown needs exclusivity across the workspace.
      const workspace = resolution ?? issueWorkspace(paths);
      const issueClaim = claim;
      try { claim = claimWorkspace(workspace, null, "start", { held: issueClaim.tokens }); }
      catch (error) {
        if (!(error instanceof Occupied)) throw error;
        io.stderr(`Completion deferred. ${error.message}\n`);
        return 1;
      }
      try {
        await assertNoManualSession(workspace);
        if (!currentState().completed) throw new Error("Issue completion changed.");
        return await detachCompletedIssue(paths, io, terminalBackend, "recovery");
      } finally {
        // Report registration can wait for a viewer, so relinquish the
        // clones first and keep only the original issue claim.
        const guard = claim;
        claim = issueClaim;
        guard.release();
      }
    };
    const completedLink = async (latest: CursorsState) => {
      if (!reply || !terminal.remoteLink) throw new Error("Remote viewer unavailable");
      await recoverCompletion(latest);
      if (!currentState().completed) throw new Error("Issue completion changed.");
      const url = await terminal.remoteLink(issue, start.agents, true);
      dependencies.remoteRegistration?.({ start: issueIdentity(issue, start), primary: null });
      reply(url);
      return 0;
    };
    // The live primary may disappear during recovery or link registration.
    // Only retry for saved completion of this run, without requiring tmux.
    const linkAfterCompletion = async (error: unknown) => {
      if (!reply || !terminal.remoteLink) throw error;
      let latest;
      try { latest = currentState(); }
      catch { throw error; }
      if (!latest.completed) throw error;
      return completedLink(latest);
    };
    const link = async () => {
      if (!reply || !terminal.remoteLink) throw new Error("Remote viewer unavailable");
      const latest = currentState();
      if (latest.completed) return completedLink(latest);
      const agents = start.agents.filter(agent => latest.activeRoster.includes(agent.id));
      let url;
      try {
        url = await terminal.remoteLink(issue, agents, false, primary =>
          dependencies.remoteRegistration?.({ start: issueIdentity(issue, start), primary }));
      }
      catch (error) { return linkAfterCompletion(error); }
      reply(url);
      return 0;
    };
    if (state.completed && reply) return link();
    if (state.completed && !joined) return recoverCompletion(state);
    if (!terminal.hostConsole && !reply && !joined) return runForeground(paths, started);
    // When joining locally, open the selected run's log before asynchronous
    // restoration. That run can finish and be replaced while the views open.
    let restore = !started && !state.completed ? async () => {
      opened = await attachIssue(paths, joined ? "join" : "resume");
    } : undefined;
    if (restore && (!joined || reply)) {
      try { await restore(); }
      catch (error) { return linkAfterCompletion(error); }
      restore = undefined;
      if (reply && !joined && currentState().completed) return link();
    }
    const paneExit = async () => await terminal.consoleExit?.(issue) ?? { code: 1, output: "Coordinator exited unexpectedly." };
    if (!joined) {
      if (!claim || !terminal.hostConsole) throw new Error("Cannot host the coordinator");
      const args = [process.execPath, coordCliEntry(), "run", "--issue", String(issue), "--coord-runtime", coordRoot,
        ...(verboseState.enabled ? ["--verbose"] : []), ...(ownerUi ? ["--owner-ui", ownerUi] : [])];
      const pane = await terminal.hostConsole(issue, args, { ...io.env, COORD_CLAIM_HANDOVER: claim.row.token }, io.cwd);
      const deadline = Date.now() + 30000;
      for (;;) {
        const owner = currentRunner(coordRoot, issue);
        if (owner?.purpose === "coordinator" && owner.pane === pane) { joined = owner; break; }
        const failure = await terminal.consoleExit?.(issue);
        if (failure) {
          io.stderr(`Coordinator exited (${failure.code}).\n${failure.output}\n`);
          return failure.code;
        }
        if (Date.now() >= deadline) throw new Error("Coordinator did not start. Check the control pane and retry.");
        await wait(75);
      }
      claim.release();
      claim = undefined;
    }
    if (reply) return link();
    const record = joined;
    const { input, output } = dependencies.terminal ?? { input: process.stdin, output: process.stdout };
    const tty = input.isTTY && output.isTTY;
    const browser = tty && view.settings?.kind === "xterm";
    return followRunner(paths, record, io.stdout, tty && !(browser && state.completed) && terminal.followConsole && record.pane
      ? () => terminal.followConsole!(issue, record.pane!, () => currentRunner(coordRoot, issue)?.token === record.token)
      : undefined, paneExit, restore, browser && !state.completed ? {
        message: () => opened?.status === "opened" && opened.viewer === "xterm"
          ? `Coordinator running in the browser Coord tab. Stop it with coord detach ${issue}. Reopen the page with coord attach ${issue}.\n`
          : undefined,
        owned: () => ownsConsole(coordRoot, issue, record),
        completed: () => currentState().completed
      } : undefined);
  };

  /** This workspace's runs, including matching legacy ones and any whose state cannot be read. */
  const workspaceIssues = ({ runtimeRoot, configPath, config }: ResolvedWorkspace): IssueRuntimePaths[] => {
    const own = listIssueNumbersInWorkspace(runtimeRoot).map((issue) => issueRuntimePaths(runtimeRoot, issue)).filter((paths) => {
      // A flat root can be supplied explicitly with a config stored elsewhere.
      // Keep incomplete issue dirs conservative, but do not let durable state
      // that identifies another config create a cross-product false conflict.
      try { return !existsSync(paths.start) || matchesConfig(paths, configPath); }
      catch (error) {
        if (error instanceof IssueStateReadError) return true;
        throw error;
      }
    });
    const outer = legacyRoot(runtimeRoot, configPath, config.project);
    return outer ? [...own, ...matchingLegacyIssues(outer, configPath).map((issue) => issueRuntimePaths(outer, issue))] : own;
  };

  /** A readable saved run, or null. Claiming the issue reports one that cannot be read. */
  const savedRun = (resolution: StartResolution, issue: number): IssueRuntimePaths | null => {
    try {
      const paths = existingIssueRuntime(resolution, issue);
      if (paths) readStartState(paths);
      return paths;
    } catch { return null; }
  };

  const assertNoAutomatedSession = async (resolution: StartResolution): Promise<void> => {
    for (const paths of workspaceIssues(resolution)) {
      const { issue } = paths;
      const candidate = sessionName(issue, paths);
      if (await sessionExists(candidate)) {
        throw new Error(
          `Issue ${issue} is running for this workspace (session ${candidate}). ` +
            `Run \`coord detach ${issue}\` before \`coord manual\`.`
        );
      }
    }
  };

  const startIssue = async (
    issue: number, resolution: StartResolution, { agents, roster }: ReturnType<typeof resolveIssueAgents>, paused: boolean
  ): Promise<{ paths: IssueRuntimePaths; loop: CliRunLoop; opened?: OpenOwnerAgentClientsResult }> => {
    const { configPath, config, profile } = resolution;
    if (profile === "solo" && roster.length > 1) {
      throw new Error("The solo profile requires one agent. Pass a single ID to --agents or choose --profile reviewed or --profile consensus.");
    }
    if (roster.length === 0) throw new Error(`Profile ${profile} requires at least one configured agent.`);
    await assertNoManualSession(resolution);
    await assertClonesFree(resolution, issue, roster);
    for (const agent of roster) resolveAgentLauncher(agent);
    const grok = roster.find((agent) => isGrokSeat(agent.id));
    if (grok) await checkGrokHost(grok.root, runner, io.env);
    const copilot = roster.find((agent) => agent.id === "copilot");
    if (copilot) {
      copilot.model = resolveConcreteCopilotModel(copilot, dependencies.home, io.env);
    }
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
    if (copilot) assertCopilotLaunchReady({ paths, agent: copilot, baseBranch: config.baseBranch, env: io.env });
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

    checkLaunchPins(roster.map(agent => agent.root), io.env);
    prepareDependencies(config.dependencyInstall, prepared.filter((entry) => entry.action !== "skipped-missing"), effectOptions(io.stdout, false));
    const effective = activateCheckAdditions(roster[0]!.root, parsedBaseline.data, config);
    persistCheckAdditions(configPath, effective.active);
    if (effective.active.length) digest = automationDigestMaterial(configPath, config, issue, snapshotBytes);
    for (const reason of effective.pending) io.stdout(`Pending check: ${reason}\n`);
    if (effective.checks.length === 0) io.stdout(`${NO_CHECKS}\n`);

    // Do this before resumable state exists: attach/recovery must not launch a
    // pane while a fresh-start updater is still replacing its executable.
    const agentVersions = await updateAgentVersions(roster, runner, io);
    const guardReuse = reusableGuards(coordRoot, roster, agentVersions);
    let effects: StartedEffects | null = null;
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
        // Likewise for the full checks that must pass before consensus.
        ...(profile === "consensus" ? { finalReviewer: config.finalReviewer ?? "antigravity", reviewVerification: true as const } : {}),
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
        guardReuse,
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
      if (paused) setOwnerPause(paths, true);
      // The issue branch may carry other files, and the granted directories exist only now.
      if (grok) assertGrokLaunchReady({ paths, agent: grok, host: grokHost });
      if (copilot) assertCopilotLaunchReady({ paths, agent: copilot, baseBranch: config.baseBranch, env: io.env });
      // Start the CLIs only after their owner runtime exists. SessionStart
      // hooks can then establish a durable handshake instead of racing start.
      effects = await startEffects({ paths, issue, origin: config.origin, githubAccount, githubProfile: access?.profile, agents: roster, log: io.stdout });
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
      if (!paused) await initialLoop.runTick();
    } catch (error) {
      throw new Error(
        `Issue ${issue} was started durably at ${paths.issueRoot}, but its initial tick failed; ` +
          `resume with ${issueCommand("run", issue, paths.coordRoot)}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    io.stdout(`Started issue ${issue} (${profile}) at ${paths.issueRoot}.\n`);
    if (paused) {
      io.stdout("Paused before the first action. Type in any agent window to answer its startup prompts, then " +
        (argv[0] === "start" ? `begin with ${issueCommand("resume", issue, paths.coordRoot)} --run\n` : "press p or Space in the coord console to begin.\n"));
    }
    return { paths, loop: initialLoop, opened: effects.opened };
  };
  const [command, ...rest] = argv;
  if (command === "owner-ui") return viewerCommand(rest[0], rest[1]);
  const helpTarget = command === "help" ? rest[0] : rest.includes("--help") || rest.includes("-h") ? command : undefined;
  if (helpTarget !== undefined) {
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
    if (command === "update") {
      if (rest.length !== 0) throw new Error("coord update takes no arguments.");
      return await updateCoord(io, runner, dependencies.interactive ?? runInteractive);
    }
    if (command === "remote") {
      if (rest.length === 3 && !rest[0]!.startsWith("-") && !rest[1]!.startsWith("-") &&
          rest[2] !== "--agents" && rest[2] !== "--product") {
        return await remote(rest, io);
      }
      const parsed = parseArgs(rest);
      allowedFlags(parsed, parsed.positionals.length === 2 ? ["agents", "product"] : ["agents"]);
      const agents = parsed.flags.get("agents");
      if (parsed.positionals.length === 3) return await remote(parsed.positionals, io, { agents });
      if (parsed.positionals.length !== 2) throw new Error(remoteUsage);
      const [name, key] = parsed.positionals as [string, string];
      let remotes: CoordinatorConfig["remotes"];
      try {
        remotes = readConfig(locateWorkspace(parsed, io, readConfig).configPath).remotes;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`${detail}\n${remoteUsage}`, { cause: error });
      }
      if (remotes.length === 0) {
        throw new Error(`No remotes are configured, so "${name}" needs an SSH host and a repository.\n${remoteUsage}`);
      }
      const entry = remotes.find((candidate) => candidate.name === name);
      if (entry === undefined) throw new Error(`remote "${name}" is not configured.`);
      return await remote([entry.host, key, entry.repository], io, { agents, saved: true });
    }
    if (command === "remote-watch" || command === "remote-host") {
      const watch = command === "remote-watch";
      if (watch && rest.length !== 2) throw new Error("Invalid remote watch request");
      const { key, product, agents } = remoteRequest(watch ? [rest[0]] : rest);
      const cwd = resolve(io.env.HOME ?? homedir(), product);
      const workspace = () => resolveStart({ flags: new Map([["product", cwd]]), positionals: [] }, io);
      if (watch) {
        const run = remoteRun(rest[1], key);
        const target = workspace();
        const closed = new AbortController();
        const stop = () => closed.abort();
        process.stdout.on("error", stop);
        try {
          while (!closed.signal.aborted) {
            const outcome = await remoteOutcome(target, key, run, runner, cwd);
            if (closed.signal.aborted) break;
            // Heartbeats also detect a desktop that closed the SSH channel.
            io.stdout(outcome ? remoteLine("outcome", outcome) : "\n");
            if (outcome) break;
            await wait(Math.min(3000, target.config.pollIntervalMs), undefined, { signal: closed.signal });
          }
        } catch (error) {
          if (!closed.signal.aborted && (error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
        } finally {
          // Node can emit EPIPE after the final stdout write returns.
          await nextTurn();
          process.stdout.off("error", stop);
        }
        return 0;
      }
      const ignore = () => { /* SSH may disappear during startup. */ };
      const send = (write: CliIo["stdout"], message: string) => {
        try { write(message); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error; }
      };
      process.on("SIGHUP", ignore);
      process.stdout.on("error", ignore);
      process.stderr.on("error", ignore);
      try {
        if (!existsSync(cwd)) throw new Error(`No repository at ${cwd}. Check the server path and run coord onboard ${shellQuote(cwd)}.`);
        const target = workspace();
        let registration: RemoteRun | undefined;
        const code = await runCli(
          [key, "--product", cwd, "--owner-ui", "xterm", ...(agents === undefined ? [] : ["--agents", agents])],
          {
            ...dependencies,
            io: { ...io, cwd, stdout: message => send(io.stderr, message), stderr: message => send(io.stderr, message) },
            remoteRegistration: run => { registration = run; },
            remoteReply: url => send(io.stdout, "coord-link: " + url + "\n")
          }
        );
        if (code === 0 && registration) {
          send(io.stdout, remoteLine("run", registration));
          const outcome = await remoteOutcome(target, key, registration, runner, cwd);
          if (outcome) send(io.stdout, remoteLine("outcome", outcome));
        }
        return code;
      } finally {
        await nextTurn();
        process.off("SIGHUP", ignore);
        process.stdout.off("error", ignore);
        process.stderr.off("error", ignore);
      }
    }
    const analyticsRoots: string[] = [];
    const parsed = parseArgs(rest, booleanFlags[/^[0-9]+$/.test(command) ? "start" : command] ?? [], command === "analytics" ? analyticsRoots : undefined);

    if (parsed.flags.has("owner-ui")) {
      const selected = ownerUiKindSchema.safeParse(parsed.flags.get("owner-ui"));
      if (!selected.success) throw new Error("--owner-ui must be terminal, xterm or none.");
      ownerUi = selected.data;
    }
    if (/^[0-9]+$/.test(command)) {
      allowedFlags(parsed, ["product", "profile", "agents", "config", "coord-runtime", "verbose", "owner-ui", "pause"]);
      if (parsed.positionals.length !== 0) throw new Error("coord <issue> takes no additional positional arguments.");
      verboseState.enabled = flagIsSet(parsed, "verbose");
      const issue = parseIssue(command);
      const { resolution, issueAgents, agentRoots, recheck } = prepareIssueStart(parsed, io);
      const assertMatches = (existing: IssueRuntimePaths) => {
        if (flagIsSet(parsed, "pause")) throw pauseNeedsNewIssue(issue, existing.coordRoot);
        if (!parsed.flags.has("agents")) return;
        const selected = issueAgents.roster;
        const saved = readStartState(existing).originalRoster;
        if (selected.length !== saved.length || selected.some((agent, index) => agentSeat(agent.id) !== agentSeat(saved[index]!))) {
          throw new Error(`Issue ${issue} started with agents ${saved.join(", ")}. Use coord ${issue} to resume with its saved roster.`);
        }
      };
      // Refuse a mismatched command before it can offer to close anything.
      const known = savedRun(resolution, issue);
      if (known) assertMatches(known);
      const replaced = await reviewRuns(resolution, issue, "host");
      if (replaced !== null) return replaced;
      const existing = await acquire(resolution, issue, true);
      recheck(existing);
      if (existing !== null) {
        resolveSafeCoordRoot({ coordRoot: existing.coordRoot, agentRoots, create: false });
        assertMatches(existing);
        return await runIssue(existing, resolution);
      }
      const started = await startIssue(issue, resolution, issueAgents, flagIsSet(parsed, "pause"));
      return await runIssue(started.paths, resolution, started.loop, started.opened);
    }

    if (command === "manual") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", "owner-ui"]);
      if (parsed.positionals.length !== 0) throw new Error("manual takes no positional arguments.");
      const resolution = resolveStart(parsed, io);
      const agents = resolvedAgents(resolution);
      if (agents.length === 0) throw new Error("Manual mode requires at least one configured agent.");
      const workspaceRoot = resolveSafeCoordRoot({
        coordRoot: resolution.runtimeRoot,
        agentRoots: agents.map((agent) => agent.root),
        create: false
      });
      const replaced = await reviewRuns(resolution, null, "host");
      if (replaced !== null) return replaced;
      claim = claimWorkspace(resolution, null, "manual");
      checkLaunchPins(agents.map(agent => agent.root), io.env);
      for (const agent of agents) resolveAgentLauncher(agent);
      const grok = agents.find((agent) => isGrokSeat(agent.id));
      const copilot = agents.find((agent) => agent.id === "copilot");
      const identity = workspaceUiIdentity(workspaceRoot);
      await assertNoAutomatedSession({ ...resolution, runtimeRoot: workspaceRoot });
      if (grok) await checkGrokHost(grok.root, runner, io.env);
      if (copilot) assertCopilotHookExclusivity(copilot.root);
      const opened = await manualUi({ ...identity, root: workspaceRoot, settings: resolveOwnerUi(resolution.config.ownerUi, ownerUi), agents, log: io.stdout });
      if (reply) return 0;
      reportOwnerAgentClients(opened, io.stdout);
      io.stdout(
        `Manual mode ${opened.pending ? "starting" : "ready"} in ${sessionName("manual", identity)} with ${agents.length} configured agent window(s).\n`
      );
      for (const { id } of agents) {
        const label = agentLabel(id);
        io.stdout(`First message for ${label}\nYou are ${label}. Use ${id}/<name> for my manual chat task unless I give you an issue branch. ` +
          `Prefix commits with "${label}: ". Follow hooks and create no coordinator evidence.\n`);
      }
      return 0;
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
      let saved: ReturnType<typeof savedGitHubAccount>;
      try {
        saved = savedGitHubAccount(resolve(io.cwd, parsed.positionals[0] as string),
          parsed.flags.has("coord-runtime") ? resolve(io.cwd, requireFlag(parsed, "coord-runtime")) : undefined);
        readPreviousConfig(resolve(saved.coordRoot, "config.json"));
      } catch (error) {
        if (error instanceof SavedConfigError && agents.includes("copilot")) {
          const readiness = await checkCopilotReadiness({
            ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
            env: io.env,
            installRoot: coordinatorSourceRoot,
            savedModel: readRawSavedCopilotModel(error.configPath),
            configPath: error.configPath,
            signInOnly: true,
            read: dependencies.copilotAccess
          });
          const extra = readiness.findings
            .map((item) => `\n  [${item.code}] ${item.class}: ${item.subject}\n        ${item.message}\n        fix: ${item.remediation}`)
            .join("");
          throw new Error(`${error.message}${extra}`);
        }
        throw error;
      }
      const { productRoot, config: savedChecks } = saved;
      const githubAccount = parsed.flags.get("github-account") ?? saved.account ?? await chooseOnboardAccount();
      const githubProfile = githubAccount === undefined ? undefined : await verifyInstallAccount(githubAccount, productRoot, undefined);
      const baseBranch = await resolveInstallBaseBranch(productRoot, undefined, githubAccount, parsed.flags.get("base-branch"));
      const checkDeclaration = parsed.flags.has("declare") ? readDeclaration(resolve(io.cwd, requireFlag(parsed, "declare"))) : null;
      const canSelectChecks = dependencies.ask !== undefined ||
        (process.env.VITEST === undefined && process.stdin.isTTY === true && process.stdout.isTTY === true);
      const origin = localConfigGet(productRoot, "remote.origin.url");
      const selection = await chooseProjectChecks(productRoot, checkDeclaration, settingsForOrigin(savedChecks, origin),
        canSelectChecks ? { choose, ask: dependencies.ask ?? defaultAsk, print: io.stdout } : undefined, agents);
      const agentSettings = await reviewAgentSettings(parsed, agents, savedChecks);
      let copilotFindings: DoctorFinding[] | undefined;
      if (agents.includes("copilot")) {
        const targetConfigPath = selectWorkspaceLocation(saved.coordRoot, productName(productRoot)).configPath;
        const savedCopilotModel = savedChecks?.agents.find((entry) => entry.id === "copilot")?.model;
        const readiness = await checkCopilotReadiness({
          ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
          env: io.env,
          installRoot: coordinatorSourceRoot,
          savedModel: savedCopilotModel ?? null,
          configPath: targetConfigPath,
          read: dependencies.copilotAccess
        });
        io.stdout(`${readiness.modelSummary}\n`);
        copilotFindings = readiness.findings;
        if (readiness.defaultModel !== undefined) {
          agentSettings.copilotModel = readiness.defaultModel;
        }
      }
      const result = setup.onboard({
        agentSettings,
        ...(copilotFindings === undefined ? {} : { copilotFindings }),
        ...(dependencies.copilotTempBase === undefined ? {} : { copilotTempBase: dependencies.copilotTempBase }),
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
        env: io.env,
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
      const saved = savedGitHubAccount(installProduct, installRuntime);
      const effectiveAccount = installAccount ?? saved.account;
      const githubProfile = effectiveAccount === null || flagIsSet(parsed, "dry-run") ? undefined :
        await verifyInstallAccount(effectiveAccount, installProduct, parsed.flags.get("origin"));
      const baseBranch = await resolveInstallBaseBranch(
        installProduct, parsed.flags.get("origin"), effectiveAccount, parsed.flags.get("base-branch")
      );
      setup.install({
        agentSettings: await reviewAgentSettings(parsed, agents, saved.config),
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
        ...(dependencies.copilotTempBase === undefined ? {} : { copilotTempBase: dependencies.copilotTempBase }),
        env: io.env,
        log: io.stdout
      });
      return 0;
    }

    if (command === "uninstall") {
      allowedFlags(parsed, ["product", "project", "coord-runtime", ...(booleanFlags.uninstall ?? [])]);
      if (parsed.positionals.length !== 0) throw new Error("uninstall takes no positional arguments.");
      uninstall({
        terminalBackend,
        coordRoot: resolve(io.cwd, requireFlag(parsed, "coord-runtime")),
        ...(parsed.flags.has("product") ? { productRoot: resolve(io.cwd, requireFlag(parsed, "product")) } : {}),
        ...(parsed.flags.has("project") ? { project: requireFlag(parsed, "project") } : {}),
        deleteClones: flagIsSet(parsed, "delete-clones"),
        wipeRuntime: flagIsSet(parsed, "wipe-runtime"),
        deleteCoordination: flagIsSet(parsed, "delete-coordination"),
        force: flagIsSet(parsed, "force"),
        dryRun: flagIsSet(parsed, "dry-run"),
        ...(dependencies.home === undefined ? {} : { home: dependencies.home }),
        ...(dependencies.copilotTempBase === undefined ? {} : { copilotTempBase: dependencies.copilotTempBase }),
        env: io.env,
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
      const report = setup.doctor({
        env: io.env,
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

    if (command === "copilot-launch") {
      // Called by the generated Copilot launcher, never by owners.
      allowedFlags(parsed, ["clone"]);
      if (parsed.positionals.length !== 0) throw new Error("copilot-launch takes no positional arguments.");
      io.stdout(prepareCopilotLaunch(resolve(io.cwd, requireFlag(parsed, "clone")), io, dependencies.copilotTempBase));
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
      allowedFlags(parsed, ["profile", "agents", "config", "coord-runtime", "product", "verbose", "owner-ui", "pause"]);
      if (parsed.positionals.length !== 1) throw new Error("start requires exactly one issue number.");
      verboseState.enabled = flagIsSet(parsed, "verbose");
      const issue = parseIssue(parsed.positionals[0] as string);
      const { resolution, issueAgents, recheck } = prepareIssueStart(parsed, io);
      // An existing run is refused below, so offer nothing first.
      const replaced = savedRun(resolution, issue) ? null : await reviewRuns(resolution, issue, "host");
      if (replaced !== null) return replaced;
      const guard = claimWorkspace(resolution, issue, "start");
      claim = guard;
      if (guard.existing) {
        if (flagIsSet(parsed, "pause")) throw pauseNeedsNewIssue(issue, guard.existing.coordRoot);
        throw new Error(`Runtime state already exists for issue ${issue}. Use coord ${issue} to resume or abandon it explicitly.`);
      }
      recheck();
      await startIssue(issue, resolution, issueAgents, flagIsSet(parsed, "pause"));
      return 0;
    }

    if (command === "attach") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", "owner-ui"]);
      if (parsed.positionals.length !== 1) throw new Error("attach requires exactly one issue number.");
      const issue = parseIssue(parsed.positionals[0] as string);
      const resolution = resolveStart(parsed, io);
      await assertNoManualSession(resolution);
      const paths = existingIssueRuntime(resolution, issue);
      if (paths === null) {
        throw new Error(`No runtime state exists for issue ${issue}. Start it with coord ${issue} first.`);
      }
      const replaced = await reviewRuns(resolution, issue, "view");
      if (replaced !== null) return replaced;
      await attachIssue(paths);
      return 0;
    }

    if (command === "detach") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", ...(booleanFlags.detach ?? [])]);
      if (parsed.positionals.length !== 1) throw new Error("detach requires exactly one issue number or 'manual'.");
      const resolution = resolveStart(parsed, io);
      if (parsed.positionals[0] === "manual") {
        return await detachManual(resolution, flagIsSet(parsed, "dry-run"));
      }
      const issue = parseIssue(parsed.positionals[0] as string);
      const paths = existingIssueRuntime(resolution, issue);
      // Without a runtime, scope to the workspace an issue would start in here,
      // never to every workspace's coord-N-* sessions.
      const teardown = paths ? issueTeardown(paths, io, resolution.config.ownerUi) : {
        issue,
        agentIds: resolution.config.agents.map((agent) => agent.id),
        ...terminalWorkspace(workspaceUiIdentity(resolution.runtimeRoot)),
        root: resolution.runtimeRoot, settings: resolveOwnerUi(resolution.config.ownerUi), log: io.stdout
      };
      const outcome = await closeIssue(paths?.coordRoot ?? resolution.runtimeRoot,
        { ...teardown, dryRun: flagIsSet(parsed, "dry-run") }, `coord detach ${issue}`);
      if (outcome === null) return 1;
      io.stdout(`Detached issue ${issue}: killed ${outcome.killedSessions.length} session(s). Runtime left intact. Resume with coord ${issue}.\n`);
      return 0;
    }

    if (command === "wipe-issue") {
      allowedFlags(parsed, ["product", "config", "coord-runtime", ...(booleanFlags["wipe-issue"] ?? [])]);
      if (parsed.positionals.length !== 1) throw new Error("wipe-issue requires exactly one issue number.");
      const issue = parseIssue(parsed.positionals[0] as string);
      const resolution = resolveStart(parsed, io);
      const outcome = await wipeIssue({
        terminalBackend,
        issue,
        config: resolution.config,
        configPath: resolution.configPath,
        coordRoot: resolution.runtimeRoot,
        completesRoot: resolution.config.completesRoot,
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
      if (!dryRun) {
        // Reset can switch every configured clone, even one on another issue's branch.
        resolveSafeCoordRoot({ coordRoot: resolution.runtimeRoot, agentRoots: agents.map(a => a.root), create: false });
        claim = claimWorkspace(resolution, null, "reset-clones");
      }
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
      const runtime = dryRun ? null : existingIssueRuntime(resolution, issue);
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
      allowedFlags(parsed, ["issue", "coord-runtime", "product", "verbose", "owner-ui"]);
      if (parsed.positionals.length !== 0) throw new Error("run takes no positional arguments.");
      verboseState.enabled = flagIsSet(parsed, "verbose");
      const paths = existingContext(parsed, io);
      if (handover) {
        if (!/^%\d+$/.test(process.env.TMUX_PANE ?? "")) throw new Error("Missing control pane");
        claim = claimRunner(paths.coordRoot, paths.issue, "coordinator", handover, token => { log = openRunnerLog(paths, token); });
        const { stdout, stderr } = io;
        io.stdout = message => { log?.write(message); stdout(message); };
        io.stderr = message => { log?.write(message); stderr(message); };
        await awaitHandover(paths.coordRoot, paths.issue, handover);
      } else {
        const replaced = await reviewRuns(issueWorkspace(paths), paths.issue, "host");
        if (replaced !== null) return replaced;
        await acquire(paths.coordRoot, paths.issue, true);
      }
      if (!readCursorsState(paths).completed) await assertIssueCanRun(paths);
      return await runIssue(paths);
    }

    if (command === "status") {
      allowedFlags(parsed, ["issue", "coord-runtime", "product"]);
      if (parsed.positionals.length !== 0) throw new Error("status takes no positional arguments.");
      const paths = existingContext(parsed, io);
      io.stdout(renderIssueReport(readStartState(paths), readCursorsState(paths), existingLifecycle(paths) ?? undefined));
      // The report stands on its own if the other runs cannot be checked.
      try { await reviewRuns(issueWorkspace(paths), paths.issue, "status"); }
      catch (error) { io.stderr(`Cannot check for leftover agents: ${error instanceof Error ? error.message : String(error)}\n`); }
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
      allowedFlags(parsed, ["issue", "coord-runtime", "product", "agent", "protocol"]);
      if (parsed.positionals.length !== 0) throw new Error("next takes no positional arguments.");
      const { paths, agent } = nextContext(parsed, io);
      const start = readStartState(paths);
      if (!start.originalRoster.includes(agent)) throw new Error(`Unknown agent ${agent}.`);
      const runtime = agentRuntimePaths(paths, agent);
      if (flagIsSet(parsed, "protocol")) {
        if (!existsSync(runtime.protocol)) {
          io.stdout("none yet\n");
          return 0;
        }
        io.stdout(readFileSync(runtime.protocol, "utf8"));
        return 0;
      }
      const actionPath = runtime.action;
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
      if (answer === "abandon") return await endRun(paths, { questionId });
      const result = applyOwnerAnswer(paths, questionId, answer);
      if (!result.alreadyApplied && !result.state.abandoned) await makeRunLoop(paths).runTick();
      io.stdout(result.alreadyApplied ? "Owner answer was already applied.\n" : `Owner answer ${answer} applied.\n`);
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
      if (!paused) {
        const replaced = await reviewRuns(issueWorkspace(paths), paths.issue, run ? "host" : "view");
        if (replaced !== null) return replaced;
      }
      if (run) {
        await acquire(paths.coordRoot, paths.issue, false);
        if (!readCursorsState(paths).completed) {
          await assertIssueCanRun(paths);
          // Refuse before the pause is cleared below; runIssue checks again.
          await assertClonesFree(issueWorkspace(paths), paths.issue, readStartState(paths).agents);
        }
      }
      const result = { state: setOwnerPause(paths, paused, {
        ...(requestedHold === null ? {} : { hold: requestedHold }),
        ...(requestedAgent === null ? {} : { agent: requestedAgent }), resetBudget
      }) };
      io.stdout(`${result.state.paused ? "Paused" : "Resumed"} issue ${readStartState(paths).issue}.` +
        (result.state.holds.length > 0 ? ` ${result.state.holds.length} active hold(s); use coord status for scoped recovery.` : "") + "\n");
      if (run) return await runIssue(paths);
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
      return await endRun(paths);
    }

    throw new Error(`Unknown command ${command}.`);
  } catch (error) {
    io.stderr(`coord: ${error instanceof Error ? error.message : String(error)}\n`);
    exit = error instanceof LaunchFailure ? 1 : 2;
    return exit;
  } finally {
    try { log?.finish(exit); }
    finally {
      if (log) {
        process.off("SIGTERM", finishStep);
        process.off("SIGHUP", finishStep);
      }
      claim?.release();
    }
  }
};
