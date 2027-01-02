import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { sha256 } from "./hash.js";
import { SANDBOX_PROBE_TIMEOUT_MS, sandboxProcessProbe, type SandboxProcessProbe } from "./processIdentity.js";
import { proposeToolchainPolicy, withInstallCheck } from "./projectChecks.js";
import { dependencyExcludes, retainedDependencyExclude } from "./dependencyInstall.js";
import {
  git,
  gitOrThrow,
  hasUncommittedChanges,
  localConfigGet,
  localConfigSet,
  localConfigUnset,
  readLocalConfig,
  trackedLookup,
  worktreeRoot,
  type LocalConfig,
  type TrackedLookup
} from "./gitExec.js";
import {
  coordCliEntry,
  GITHUB_ACCOUNT_KEY,
  GITHUB_CREDENTIAL_HELPER_KEY,
  GITHUB_CREDENTIAL_HELPER_MARKER,
  AUTHOR_KEYS,
  AUTHOR_RECEIPT_KEY,
  gitAuthorEdits,
  type GitHubProfile,
  gitCredentialArgs,
  gitCredentialHelperCommand
} from "./githubAuth.js";
import { CLI_ENTRY_KEY, INSTALL_ROOT_KEY, WORKSPACE_CONFIG_KEY } from "./hookPolicy.js";
import { assertNoSymlink, isPathInside } from "./paths.js";
import { DEFAULT_CLONE_IGNORES, IGNORE_BLOCK_MARKERS, writeManagedIgnoreFile, clearManagedIgnoreFile } from "./productIgnore.js";
import {
  atomicWriteJson,
  acquireExclusiveLock,
  readConfig,
  coordinatorConfigSchema, uiSettings, type OwnerUiKind,
  isGrokSeat,
  type AgentConfig,
  type CheckCommand,
  type CoordinatorConfig,
  type WorkspaceDeclaration
} from "./state.js";
import { repositoryPathSchema } from "./protocol.js";
import type { WorkspaceLocation } from "./workspace.js";

/** Pane command names that `tmux display-message` reports for each harness. */
export const agentHarnessProcess = (agent: string): string => {
  switch (agent) {
    case "cursor":
    case "grok":
      // The shared host; the pane reports its versioned name (see harnessLooksReady).
      return "agent-host";
    case "antigravity":
      return "agy";
    default:
      return agent;
  }
};

/**
 * Agents whose terminal readiness, draft and key handling `src/tmux.ts`
 * implements, so automatic delivery is safe. Muse and Grok have this adapter
 * without lifecycle hooks; progress comes from their ready receipts.
 */
export const hasTerminalDeliveryAdapter = (agent: string): boolean =>
  ["claude", "codex", "antigravity", "muse", "copilot"].includes(agent) || isGrokSeat(agent);

/**
 * Default per-agent owner UI for nudges and macOS Terminal windows.
 *
 * Claude needs Escape then Enter after `send-keys -l` (autocomplete / multiline).
 * Grok, Antigravity and Muse submit on Enter; Escape cancels Antigravity and
 * interrupts Grok and Muse turns, so it is never sent. Codex uses vim insert (`i`) and `Enter`.
 * Operators override via config.json, except that Grok always gets plain Enter.
 */
export const agentOwnerUiDefaults = (
  agent: string
): { nudgePrelude: string[]; nudgeSubmit: string[]; terminalProfile: string } => {
  switch (agent) {
    case "codex":
      return { nudgePrelude: ["i"], nudgeSubmit: ["Enter"], terminalProfile: "Codex 1" };
    case "claude":
      return { nudgePrelude: [], nudgeSubmit: ["Escape", "Enter"], terminalProfile: "Claude 1" };
    case "cursor":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Cursor 1" };
    case "antigravity":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Gemini 1" };
    case "grok":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Grok 1" };
    case "muse":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Muse 1" };
    case "opencode":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "OpenCode 1" };
    case "copilot":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Copilot 1" };
    default:
      return { nudgePrelude: [], nudgeSubmit: ["Escape", "Enter"], terminalProfile: "Basic" };
  }
};

/** @deprecated Prefer agentOwnerUiDefaults. */
export const agentNudgeKeyDefaults = (
  agent: string
): { nudgePrelude: string[]; nudgeSubmit: string[] } => {
  const { nudgePrelude, nudgeSubmit } = agentOwnerUiDefaults(agent);
  return { nudgePrelude, nudgeSubmit };
};

/**
 * Everything `coord install` does to an agent clone and to the owner runtime.
 *
 * The division of labour this module encodes: the product's tracked tree gets
 * nothing, the agent clones get identity and wiring in per-clone untracked
 * state, and the declared policy the hooks read lives under `coord-runtime`, where
 * no agent can write argv that another clone would execute.
 */

export type Logger = (message: string) => void;

/**
 * `changes` is what makes "a second install is a no-op" checkable: every
 * mutation records itself here whether or not `dryRun` suppressed it, so an
 * already-installed workspace produces an empty list.
 */
export type EffectOptions = {
  dryRun: boolean;
  log: Logger;
  changes: string[];
  /** The clone is deleted in this same run, so Git edits to it are reported as usual but not made. */
  discarding?: boolean;
};

export const effectOptions = (log: Logger, dryRun: boolean): EffectOptions => ({ dryRun, log, changes: [] });

const act = (options: EffectOptions, description: string, effect: () => void): void => {
  options.changes.push(description);
  if (options.dryRun) {
    options.log(`would ${description}\n`);
    return;
  }
  if (!options.discarding) effect();
  options.log(`${description}\n`);
};

/** Display labels for the agents whose launchers this package knows how to write. */
const KNOWN_AGENT_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
  copilot: "Copilot",
  gemini: "Gemini",
  opencode: "OpenCode"
};

export const agentLabel = (agent: string): string =>
  KNOWN_AGENT_LABELS[agent] ?? `${agent.charAt(0).toUpperCase()}${agent.slice(1)}`;

/** A resolved participant: Grok may keep an older id, clone and launcher name (see resolveAgentSeats). */
export type AgentSeat = { id: string; clone: string; launcher: string };

export const agentCloneDirectory = (cloneRoot: string, project: string, agent: string): string =>
  join(resolve(cloneRoot), `${project}-${agent}`);

// --------------------------------------------------------------- proposals --

export type ProjectPolicyProposal = {
  toolchain?: string;
  verify?: { precommit: CheckCommand[]; prepush: CheckCommand[] };
  checks?: CheckCommand[];
  documentation?: CoordinatorConfig["documentation"];
  workflowCriticalPrefixes: string[];
  workflowCriticalFiles: string[];
};

export const proposeProjectPolicy = (productRoot: string): ProjectPolicyProposal => {
  const proposal = proposeToolchainPolicy(productRoot);
  const tracked = git(productRoot, "ls-files", "--stage", "-z");
  if (tracked.exitCode !== 0) return proposal;
  const paths = tracked.stdout.split("\0").flatMap((entry) => {
    // Only ordinary, non-executable files: symlinks and program files are not
    // prose merely because their names end in .md.
    const match = /^100644 [a-f0-9]+ 0\t([\s\S]+)$/.exec(entry);
    const path = match?.[1];
    if (path === undefined || !repositoryPathSchema.safeParse(path).success ||
      !path.endsWith(".md") || (path.includes("/") && !path.startsWith("docs/")) ||
      ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "SKILL.md"].includes(basename(path)) ||
      proposal.workflowCriticalFiles.includes(path) ||
      proposal.workflowCriticalPrefixes.some((prefix) => path.startsWith(prefix))) return [];
    return [path];
  });
  if (paths.length === 0) return proposal;
  return { ...proposal, documentation: { paths, verify: { precommit: [], prepush: [] }, checks: [] } };
};

// ------------------------------------------------------------------ config --

export type AgentSettingChoices = {
  reviewed: AgentConfig[] | null;
  codexQuota?: AgentConfig["codexQuota"];
  museDelivery?: "pull" | "both";
  copilotModel?: string;
};

const settingGroups = {
  id: "derived", root: "derived", launcher: "derived",
  model: "owner", effort: "owner", xterm: "owner", codexQuota: "owner",
  delivery: "default", nudgePrelude: "default", nudgeSubmit: "default",
  harnessProcess: "default", terminalProfile: "default"
} as const satisfies Record<keyof AgentConfig, "derived" | "owner" | "default">;

// Never migrate manual pull automatically, even on seats that briefly generated it.
function previousAgentDefaults(id: string): Partial<Record<keyof AgentConfig, unknown[]>> {
  switch (id) {
    case "claude": return { delivery: ["nudge"], nudgeSubmit: [["Enter"], ["C-m"]], terminalProfile: ["Pro"] };
    case "codex": return { nudgeSubmit: [["C-j"], ["C-j", "C-m"]], terminalProfile: ["Grass"] };
    case "cursor": return { harnessProcess: ["cursor", "agent"], nudgeSubmit: [["C-m"], ["Escape", "Enter"]], terminalProfile: ["Ocean"] };
    case "antigravity": return { harnessProcess: ["antigravity"], nudgeSubmit: [["C-m"], ["Escape", "Enter"]], terminalProfile: ["Red Sands"] };
    case "grok":
    case "muse":
    case "opencode":
    case "copilot": return { terminalProfile: ["Basic"] };
    default: return { nudgeSubmit: [["Enter"], ["C-m"]] };
  }
}

function agentSettings(input: WorkspaceConfigInput, agent: AgentConfig, saved?: AgentConfig): AgentConfig {
  const retired = previousAgentDefaults(agent.id);
  for (const key of Object.keys(settingGroups) as (keyof AgentConfig)[]) {
    const group = settingGroups[key];
    if (group === "derived") continue;
    const old = saved?.[key];
    const safety = (agent.id === "opencode" && key === "delivery") ||
      (isGrokSeat(agent.id) && (key === "nudgePrelude" || key === "nudgeSubmit"));
    let value = agent[key];
    if (key === "codexQuota" && agent.id === "codex" && input.agentSettings?.codexQuota !== undefined) {
      value = input.agentSettings.codexQuota;
    } else if (key === "model" && agent.id === "copilot" && old === undefined && input.agentSettings?.copilotModel !== undefined) {
      value = input.agentSettings.copilotModel;
    } else if (key === "delivery" && agent.id === "muse" && old === "pull") {
      value = input.agentSettings?.museDelivery ?? "pull";
      if (!input.agentSettings?.museDelivery) input.log?.("[WARN] Muse keeps pull (possibly an old default). Set delivery to both to allow automatic typing.\n");
    } else if (old !== undefined && !safety &&
        (group === "owner" || !retired[key]?.some(item => JSON.stringify(item) === JSON.stringify(old)))) {
      value = old;
    }
    if (value !== undefined) Object.assign(agent, { [key]: value });
    if (old !== undefined && JSON.stringify(old) !== JSON.stringify(value)) {
      input.log?.(`Agent ${agent.id}: ${key} ${JSON.stringify(old)} -> ${JSON.stringify(value)} (${safety ? "safety rule" : group === "owner" ? "owner choice" : "current coord default"})\n`);
    }
  }
  return agent;
}

export type WorkspaceConfigInput = {
  agentSettings?: AgentSettingChoices;
  log?: Logger;
  ownerUi?: OwnerUiKind;
  project: string;
  origin: string;
  baseBranch: string;
  agents: readonly string[];
  profile: string;
  cloneRoot: string;
  /** Where an upgraded participant already lives; others use the clone root. */
  seats?: readonly AgentSeat[];
  workspaceDir: string;
  declared: WorkspaceDeclaration | null;
  saved?: CoordinatorConfig | null;
  replaceCheckSettings?: boolean;
  proposal: ProjectPolicyProposal;
  /**
   * Resolved absolute completion mailbox root. Written into the config so
   * `coord start` and `coord doctor` read one authority, and so a nested
   * workspace that cannot use the derived sibling still has a stated root.
   */
  completesRoot: string;
  /** Selected GitHub account name; absent or null for ambient credentials. */
  githubAccount?: string | null;
  githubProfile?: GitHubProfile;
};

/**
 * Build the config `coord start` will consume. It is a single file: the same
 * schema, the same parser, so an installed workspace cannot be one the driver
 * refuses.
 */
export const buildWorkspaceConfig = (input: WorkspaceConfigInput, stamp: CoordinatorConfig["coordination"]): CoordinatorConfig => {
  const declared = { ...input.saved, ...input.declared };
  const dependencyInstall = input.declared?.dependencyInstall !== undefined
    ? input.declared.dependencyInstall : settingsForOrigin(input.saved ?? null, input.origin)?.dependencyInstall;
  const checks = withInstallCheck(declared.checks ?? input.proposal.checks ?? [], dependencyInstall);
  const verify = declared.verify ?? (input.saved ? undefined : input.proposal.verify ?? { precommit: [], prepush: [] });
  const toolchain = declared.toolchain ?? input.proposal.toolchain;
  let documentation = declared.documentation ?? input.proposal.documentation;
  // Reset overrides before validating the new checks against candidate names and rules.
  if (input.replaceCheckSettings) {
    declared.verification = undefined;
    declared.adoptedChecks = [];
    if (documentation) documentation = { ...documentation, verify: { precommit: [], prepush: [] }, checks: [] };
  }

  const appearance = { ...uiSettings(input.saved?.ownerUi), ...uiSettings(input.declared?.ownerUi) };
  const kind = input.ownerUi ?? appearance.kind;
  return coordinatorConfigSchema.parse({
    ...(kind && { ownerUi: appearance.fontSize || appearance.fontFamily ? { ...appearance, kind } : kind }),
    project: input.project,
    origin: input.origin,
    agents: input.agents.map((agent) => {
      const saved = input.saved?.agents.find((item) => item.id === agent);
      const seat = input.seats?.find((item) => item.id === agent);
      return agentSettings(input, {
        id: agent,
        // Config-relative so a workspace can move with its clones.
        root: relativeFrom(input.workspaceDir, seat?.clone ?? agentCloneDirectory(input.cloneRoot, input.project, agent)),
        launcher: seat?.launcher ?? `start-${agent}.sh`,
        delivery: agent === "opencode" ? "pull" : "both",
        harnessProcess: agentHarnessProcess(agent),
        ...agentOwnerUiDefaults(agent)
      }, saved);
    }),
    branch: declared.branch ?? "issue-{issue}/{agent}",
    baseBranch: input.baseBranch,
    profile: input.profile,
    maxRevisionRounds: 3,
    prPolicy: declared.prPolicy ?? "coord-open-unmerged",
    ...(declared.finalReviewer === undefined ? {} : { finalReviewer: declared.finalReviewer }),
    digestPaths: declared.digestPaths ?? [],
    contextPaths: declared.contextPaths ?? [],
    remotes: input.saved?.remotes ?? [],
    checks,
    ...(dependencyInstall !== undefined && { dependencyInstall }),
    postComplete: declared.postComplete,
    ...(declared.adoptedChecks === undefined ? {} : { adoptedChecks: declared.adoptedChecks }),
    pollIntervalMs: declared.pollIntervalMs ?? 1_000,
    ...(toolchain === undefined ? {} : { toolchain }),
    ...(verify === undefined ? {} : { verify }),
    ...(documentation === undefined ? {} : { documentation }),
    ...(declared.verification === undefined ? {} : { verification: declared.verification }),
    workflowCriticalPrefixes: declared.workflowCriticalPrefixes ?? input.proposal.workflowCriticalPrefixes,
    workflowCriticalFiles: declared.workflowCriticalFiles ?? input.proposal.workflowCriticalFiles,
    completesRoot: input.completesRoot,
    ...(input.githubAccount == null ? {} : { github: { account: input.githubAccount, profile: input.githubProfile } }),
    coordination: stamp
  });
};

const relativeFrom = (from: string, to: string): string => {
  const relative = resolve(to).startsWith(resolve(from)) ? resolve(to).slice(resolve(from).length + 1) : null;
  if (relative !== null && relative !== "") return relative;
  // Clone roots are normally siblings of the product, not of the runtime, so a
  // relative path would be a long ../.. chain with no benefit. Absolute is
  // honest, and `coord start` resolves both.
  return resolve(to);
};

/** One lock for onboarding and coordinator additions, around the entire read/merge/write. */
export const withWorkspaceConfigLock = <T>(path: string, work: () => T): T => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lockPath = `${path}.lock`, handle = acquireExclusiveLock(lockPath);
  try { return work(); }
  finally { closeSync(handle); unlinkSync(lockPath); }
};

export const writeWorkspaceConfig = (
  workspace: WorkspaceLocation, config: CoordinatorConfig, options: EffectOptions,
  update?: { previous: CoordinatorConfig | null; replaceAdopted?: boolean }
): string => {
  const path = workspace.configPath;
  const save = () => {
    const latest = existsSync(path) ? readConfig(path) : null;
    const settings = (value: CoordinatorConfig | null) => value === null ? null : { ...value, adoptedChecks: undefined };
    if (update && JSON.stringify(settings(latest)) !== JSON.stringify(settings(update.previous))) {
      throw new Error(`Workspace settings changed during onboarding: ${path}. Re-run onboarding to review them.`);
    }
    const merged = update && !update.replaceAdopted ? { ...config, ...(latest?.adoptedChecks ? { adoptedChecks: latest.adoptedChecks } : {}) } : config;
    const validated = coordinatorConfigSchema.parse(merged);
    if (JSON.stringify(latest) === JSON.stringify(validated)) return;
    act(options, `write workspace config ${path}`, () => atomicWriteJson(workspace.coordRoot, path, validated));
  };
  if (options.dryRun) save();
  else withWorkspaceConfigLock(path, save);
  return path;
};

// ------------------------------------------------------------------ clones --

export type CloneOutcome = { clone: string; created: boolean; synced: boolean };

/**
 * Normalise remote URLs enough to compare a local path against its clone's.
 * An https username is not part of the repository's identity.
 */
export const sameRemote = (left: string, right: string): boolean => {
  const strip = (value: string): string =>
    value.replace(/^https:\/\/[^/@:]+@/, "https://").replace(/\.git$/, "").replace(/\/+$/, "");
  return strip(left) === strip(right) || strip(resolve(left)) === strip(resolve(right));
};

/** A workspace lookup by product name alone cannot transfer permission to run scripts. */
export const settingsForOrigin = (saved: CoordinatorConfig | null, origin: string | null): CoordinatorConfig | null =>
  !saved || (origin && sameRemote(saved.origin, origin)) ? saved :
    { ...saved, dependencyInstall: undefined, checks: withInstallCheck(saved.checks, undefined) };

/** An explicit, unstamped workspace may have no local owner checkout at all. */
export const postCompleteProductRoot = (config: CoordinatorConfig, configPath: string, cwd: string): string | undefined => {
  if (config.coordination) return resolve(config.coordination.productRoot);
  if (!config.postComplete?.length) return undefined;
  const root = worktreeRoot(cwd);
  if (!root) return undefined;
  const owner = realpathSync(root);
  if (config.agents.some(agent => {
    const clone = resolve(dirname(configPath), agent.root);
    return existsSync(clone) && realpathSync(clone) === owner;
  })) return undefined;
  const origin = localConfigGet(root, "remote.origin.url");
  return origin && sameRemote(origin, config.origin) ? owner : undefined;
};

/** A checkout-relative executable must never resolve against a different directory. */
export function postCompleteCwd(command: string, productRoot: string | undefined, configPath: string): string | undefined {
  if (productRoot && existsSync(productRoot)) return productRoot;
  if (!isAbsolute(command) && command.includes("/")) return undefined;
  return dirname(configPath);
}

/**
 * Adopt or create the agent clone.
 *
 * An existing clone is never reset. `coord install` is idempotent and gets
 * re-run to repair wiring, and an installer that discarded an agent's in-flight
 * work as a side effect of repairing a hook would be the most expensive kind of
 * surprise. But existence alone is not adoption: the directory must be a git
 * worktree whose origin is this product, or coordination would wire identity,
 * policy, hooks, and a launcher into an unrelated repository — and, when the
 * directory was not a repository at all, fabricate a `.git` on the way to
 * failing.
 *
 * Where the clone is clean and on the shared branch, it is fast-forwarded so a
 * reinstall does not leave an agent working from a stale baseline. Dirty or
 * diverged clones are reported, never rewritten.
 */
export const ensureAgentClone = (input: {
  productRoot: string;
  origin: string;
  clone: string;
  baseBranch: string;
  options: EffectOptions;
  /** Selected GitHub account; its helper is wired before any fetch from origin. */
  githubAccount?: string | null;
  cliEntry?: string;
}): CloneOutcome => {
  const account = input.githubAccount ?? null;
  const authArgs = account === null || input.cliEntry === undefined ? [] : gitCredentialArgs(account, input.cliEntry);
  // Without a selection there is nothing to wire; a stale helper is removed
  // with coord.githubAccount by configureCloneIdentity.
  const wireCredential = (): void => {
    if (account !== null && input.cliEntry !== undefined && existsSync(input.clone)) {
      configureCloneGitHubCredential(input.clone, account, input.cliEntry, input.options);
    }
  };
  if (existsSync(input.clone)) {
    const toplevel = worktreeRoot(input.clone);
    if (toplevel === null || resolve(toplevel) !== resolve(input.clone)) {
      throw new Error(
        `${input.clone} already exists but is not the root of a git worktree.\n` +
          "  Refusing to wire coordination into it. Move it aside, or pass --clone-root to choose another location."
      );
    }
    const remote = localConfigGet(input.clone, "remote.origin.url");
    if (remote === null || !(sameRemote(remote, input.origin) || sameRemote(remote, input.productRoot))) {
      throw new Error(
        `${input.clone} is a clone of '${remote ?? "<no origin>"}', not of ${input.origin}.\n` +
          "  Refusing to wire this product's identity, policy, and hooks into an unrelated repository."
      );
    }
    input.options.log(`clone already present at ${input.clone} (worktree left untouched)\n`);
    wireCredential();
    return { clone: input.clone, created: false, synced: syncAgentClone(input) };
  }
  act(input.options, `clone origin/${input.baseBranch} into ${input.clone}`, () => {
    mkdirSync(dirname(input.clone), { recursive: true });
    // Never seed from diverged product HEAD. Prefer the product's remembered
    // origin/<base> tip (last fetched shared history). When that tip is missing,
    // clone from a reachable origin URL instead.
    const originTip = git(
      input.productRoot,
      "rev-parse",
      "--verify",
      `refs/remotes/origin/${input.baseBranch}^{commit}`
    );
    if (originTip.exitCode === 0) {
      const tip = originTip.stdout.trim();
      gitOrThrow(dirname(input.clone), "clone", "--no-checkout", input.productRoot, input.clone);
      gitOrThrow(input.clone, "remote", "set-url", "origin", input.origin);
      gitOrThrow(input.clone, "checkout", "--quiet", "-B", input.baseBranch, tip);
      return;
    }
    const reachable = git(
      dirname(input.clone),
      ...authArgs,
      "-c",
      "gc.auto=0",
      "ls-remote",
      "--heads",
      input.origin,
      `refs/heads/${input.baseBranch}`
    );
    if (reachable.exitCode !== 0 || reachable.stdout.trim() === "") {
      throw new Error(
        `Cannot create agent clone ${input.clone}: ${input.productRoot} has no origin/${input.baseBranch} tip ` +
          `and origin '${input.origin}' is unreachable.`
      );
    }
    gitOrThrow(dirname(input.clone), ...authArgs, "clone", "--branch", input.baseBranch, input.origin, input.clone);
  });
  wireCredential();
  return { clone: input.clone, created: true, synced: false };
};

/** Fast-forward a clean clone sitting on the shared branch; never rewrite. */
const syncAgentClone = (input: {
  clone: string;
  baseBranch: string;
  options: EffectOptions;
}): boolean => {
  if (hasUncommittedChanges(input.clone)) {
    input.options.log(`clone ${input.clone} has uncommitted work; not syncing\n`);
    return false;
  }
  const branch = git(input.clone, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  if (branch !== input.baseBranch) {
    input.options.log(`clone ${input.clone} is on '${branch}', not '${input.baseBranch}'; not syncing\n`);
    return false;
  }
  if (input.options.dryRun) {
    // Report only work that is actually pending: a dry run must not fetch, and
    // claiming a fast-forward that the real run would find unnecessary breaks
    // the "second install is a no-op" guarantee it exists to check.
    const head = git(input.clone, "rev-parse", "HEAD").stdout.trim();
    const tracked = git(input.clone, "rev-parse", `origin/${input.baseBranch}`);
    if (tracked.exitCode !== 0 || tracked.stdout.trim() === head) return false;
    input.options.changes.push(`fast-forward ${input.clone} to origin/${input.baseBranch}`);
    input.options.log(`would fast-forward ${input.clone} to origin/${input.baseBranch}\n`);
    return true;
  }
  const fetched = git(input.clone, "fetch", "--quiet", "origin", input.baseBranch);
  if (fetched.exitCode !== 0) {
    input.options.log(`could not fetch origin/${input.baseBranch} for ${input.clone}; leaving it as is\n`);
    return false;
  }
  const merged = git(input.clone, "merge", "--ff-only", "--quiet", `origin/${input.baseBranch}`);
  if (merged.exitCode !== 0) {
    input.options.log(
      `clone ${input.clone} has diverged from origin/${input.baseBranch}; integrate it yourself (coordination never rewrites a clone)\n`
    );
    return false;
  }
  const moved = git(input.clone, "rev-parse", "HEAD").stdout.trim();
  input.options.log(`fast-forwarded ${input.clone} to ${moved.slice(0, 12)}\n`);
  return true;
};

/**
 * Write `start-<agent>.sh` through the shell template in the coordination
 * install, which `githooks/post-merge` also sources. One template, two callers:
 * a second copy of it drifted from the first within a day the last time this
 * project kept two.
 */
const renderAgentLauncher = (installRoot: string, agent: string, label: string, baseBranch: string): string => {
  const library = join(installRoot, "scripts", "lib", "launcher.sh");
  if (!existsSync(library)) {
    throw new Error(`Launcher template ${library} is missing from the coordination install.`);
  }
  const stagingDir = mkdtempSync(join(tmpdir(), "coord-launcher-"));
  const staging = join(stagingDir, `start-${agent}.sh`);
  try {
    const render = spawnSync(
      "bash",
      ["-c", '. "$1"; write_launcher "$2" "$3" "$4" "$5"', "_", library, staging, agent, label, baseBranch],
      { encoding: "utf8" }
    );
    if ((render.status ?? 1) !== 0) {
      throw new Error(
        `No launch command is defined for agent '${agent}'. Add one to launcher_command() in ${library}. ` +
          `${render.stderr ?? ""}`.trim()
      );
    }
    return readFileSync(staging, "utf8");
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
};

export const writeAgentLauncher = (input: {
  installRoot: string;
  clone: string;
  agent: string;
  /** Defaults to `start-<agent>.sh`. */
  launcher?: string;
  label: string;
  baseBranch: string;
  options: EffectOptions;
  tracked?: TrackedLookup;
}): void => {
  const target = join(input.clone, input.launcher ?? `start-${input.agent}.sh`);
  const rendered = renderAgentLauncher(input.installRoot, input.agent, input.label, input.baseBranch);
  if ((isGrokSeat(input.agent) || input.agent === "copilot") && lstatSync(target, { throwIfNoEntry: false })) {
    const stat = lstatSync(target);
    const foreign = !stat.isFile() ? "is not a regular file"
      : (input.tracked ?? trackedLookup(input.clone))(target) ? "is tracked by Git"
        : isGrokSeat(input.agent) && grokLauncherKind(readFileSync(target, "utf8")) === "custom" ? "is not a coord-generated launcher"
          : input.agent === "copilot" && !isUneditedCopilotLauncher(readFileSync(target, "utf8"), rendered) ? "was edited or is not a coord-generated launcher"
            : null;
    if (foreign !== null) {
      const label = input.agent === "copilot" ? "Copilot" : "Grok";
      input.options.log(`kept ${target}: it ${foreign}. Move it aside and re-run to use coord's ${label} launcher.\n`);
      return;
    }
  }

  if (existsSync(target) && readFileSync(target, "utf8") === rendered && (lstatSync(target).mode & 0o111) !== 0) {
    input.options.log(`launcher already current at ${target}\n`);
    return;
  }
  act(input.options, `write launcher ${target}`, () => {
    writeFileSync(target, rendered, "utf8");
    chmodSync(target, 0o755);
  });
};

/** Capability markers written by write_launcher in scripts/lib/launcher.sh. */
export const START_SETTINGS_MARKER = "# coord-start-settings-v1";
const GROK_LAUNCHER_MARKER = "# coord-grok-launcher-v1";
export const COPILOT_LAUNCHER_MARKER = "# coord-copilot-launcher-v1";
const COPILOT_LAUNCHER_DIGEST_PREFIX = "# coord-copilot-launcher-v1 sha256=";

/** Only Grok and Copilot already handled --model. Older OpenCode launchers lack the mini fallback. */
export const launcherSupportsStartSettings = (agent: AgentConfig, launcher: string): boolean => {
  const needsMarker = agent.effort !== undefined ||
    (agent.model !== undefined && !isGrokSeat(agent.id) && agent.id !== "copilot");
  if (!needsMarker) return true;
  try {
    return lstatSync(launcher).isFile() && readFileSync(launcher, "utf8").split(/\r?\n/).includes(START_SETTINGS_MARKER);
  } catch {
    return false;
  }
};

/** True only for an unedited coord-generated Copilot launcher (current or earlier render). */
export const isUneditedCopilotLauncher = (script: string, expectedRendered?: string): boolean => {
  if (expectedRendered !== undefined && script === expectedRendered) return true;
  const firstNl = script.indexOf("\n");
  if (firstNl < 0) return false;
  const secondNl = script.indexOf("\n", firstNl + 1);
  if (secondNl < 0) return false;
  const markerLine = script.slice(firstNl + 1, secondNl);
  if (!markerLine.startsWith(COPILOT_LAUNCHER_DIGEST_PREFIX)) return false;
  const recorded = markerLine.slice(COPILOT_LAUNCHER_DIGEST_PREFIX.length);
  if (!/^[a-f0-9]{64}$/.test(recorded)) return false;
  const body = `${script.slice(0, firstNl + 1)}${script.slice(secondNl + 1)}`;
  return sha256(body) === recorded;
};

/** `stale` launchers were generated by an earlier coord and would start the retired Cursor CLI. */
export const grokLauncherKind = (script: string): "current" | "stale" | "custom" =>
  script.includes(GROK_LAUNCHER_MARKER) ? "current"
    : /launcher_environment "(?:cursor|grok)"|coord-cursor-verified-v1|agent \| branches issue-<n>\/(?:cursor|grok) or/.test(script) ? "stale" : "custom";

/** Only coord's own launcher applies the sandbox, so Grok never starts through another. */
export const assertGrokLauncher = (clone: string, launcher: string, tracked: TrackedLookup = trackedLookup(clone)): void => {
  const kind = grokLauncherKind(readFileSync(launcher, "utf8"));
  if (kind === "stale") throw new Error(`Outdated Grok launcher ${launcher}. Run coord install or re-onboard this workspace before retrying.`);
  if (kind === "custom" || tracked(launcher)) {
    throw new Error(`${launcher} is tracked by Git or was not generated by this coord, so its sandbox cannot be verified. ` +
      "It was left unchanged. Move it aside, run coord install, then retry.");
  }
};

export const runsGrokLauncher = (clone: string, config: CoordinatorConfig, agent: string): boolean => {
  const launcher = config.agents.find((candidate) => candidate.id === agent)?.launcher;
  if (launcher === undefined) return false;
  try {
    return grokLauncherKind(readFileSync(join(clone, launcher), "utf8")) === "current";
  } catch { return false; }
};

/** Where the generated git shim lives inside a clone; untracked, coord-managed. */
export const GIT_WRAPPER_RELATIVE_PATH = ".coord/bin/git";

/** Marker line that identifies a shim this install owns. */
export const GIT_WRAPPER_MARKER = "# coord-managed-git-wrapper";

/**
 * Resolve the real `git` from a PATH with every `.coord/bin` entry removed.
 *
 * The shim shadows `git` by name, so resolving through the live PATH is how it
 * would come to invoke itself. Resolving once here, and embedding an absolute
 * path, means the shim can never re-enter no matter what PATH it inherits.
 */
let realGitCache: string | null = null;

export const resolveRealGit = (): string => {
  // Resolved once per process: the answer cannot change under us, and an
  // installer wiring four clones would otherwise spawn four identical probes.
  if (realGitCache !== null) return realGitCache;
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter((entry) => entry !== "" && !entry.endsWith("/.coord/bin") && basename(dirname(entry)) !== ".coord")
    .join(":");
  const found = spawnSync("/usr/bin/env", ["sh", "-c", "command -v git"], {
    encoding: "utf8",
    env: { ...process.env, PATH: path }
  });
  const resolved = (found.stdout ?? "").trim();
  if ((found.status ?? 1) !== 0 || resolved === "" || !resolved.startsWith("/")) {
    throw new Error("Cannot resolve an absolute path to git; the git shim would have nothing to delegate to.");
  }
  realGitCache = resolved;
  return resolved;
};

const renderGitWrapper = (installRoot: string, clone: string): string => {
  const library = join(installRoot, "scripts", "lib", "launcher.sh");
  if (!existsSync(library)) {
    throw new Error(`Launcher template ${library} is missing from the coordination install.`);
  }
  const cloneRoot = realpathSync(clone);
  const realGit = resolveRealGit();

  // Staged outside the worktree, as the launcher is: rendering inside it makes
  // `--dry-run` write a file, and a crash between render and compare leaves a
  // dotfile behind.
  const stagingDir = mkdtempSync(join(tmpdir(), "coord-gitwrapper-"));
  const staging = join(stagingDir, "git");
  try {
    const render = spawnSync(
      "bash",
      ["-c", '. "$1"; write_git_wrapper "$2" "$3" "$4"', "_", library, staging, realGit, cloneRoot],
      { encoding: "utf8" }
    );
    if ((render.status ?? 1) !== 0) {
      throw new Error(`Cannot render the git shim from ${library}. ${render.stderr ?? ""}`.trim());
    }
    return readFileSync(staging, "utf8");
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
};

/**
 * Write `.coord/bin/git` through the same shell library that renders the
 * launcher, for the same reason: `githooks/post-merge` regenerates it too, and
 * two copies of one template drifted within a day the last time this project
 * kept two.
 *
 * Unlike the launcher, this file is replaced whenever it differs from the
 * canonical render. The launcher carries per-clone customisation an owner may
 * have made; the shim is coordinator-owned policy, and a clone that kept an
 * older copy would keep enforcing withdrawn rules after an upgrade. Only a file
 * carrying the managed marker is replaced — foreign bytes are reported, never
 * silently overwritten.
 */
export const writeGitWrapper = (input: {
  installRoot: string;
  clone: string;
  options: EffectOptions;
}): void => {
  const target = join(input.clone, GIT_WRAPPER_RELATIVE_PATH);
  const rendered = renderGitWrapper(input.installRoot, input.clone);
  if (existsSync(target)) {
    const existing = readFileSync(target, "utf8");
    if (existing === rendered && (lstatSync(target).mode & 0o111) !== 0) {
      input.options.log(`git shim already current at ${target}\n`);
      return;
    }
    if (!existing.includes(GIT_WRAPPER_MARKER)) {
      input.options.log(
        `refusing to replace ${target}: it is not a coordination-generated shim; move it aside and re-run\n`
      );
      return;
    }
  }
  act(input.options, `write git shim ${target}`, () => {
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
    writeFileSync(target, rendered, "utf8");
    chmodSync(target, 0o755);
  });
};

/** Return the path if we found a shim we cannot safely remove. */
export const removeGitWrapper = (clone: string, options: EffectOptions, tracked: TrackedLookup = trackedLookup(clone)): string | null => {
  const path = join(clone, GIT_WRAPPER_RELATIVE_PATH);
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || realpathSync(path) !== join(realpathSync(clone), GIT_WRAPPER_RELATIVE_PATH) ||
        tracked(path)) return path;
    const existing = readFileSync(path);
    if (!existing.includes(GIT_WRAPPER_MARKER) ||
        !existing.equals(Buffer.from(renderGitWrapper(dirname(dirname(coordCliEntry())), clone)))) return path;
  } catch {
    return path;
  }
  act(options, `remove git shim ${path}`, () => {
    unlinkSync(path);
    // Only empty directories can be pruned. Other .coord state belongs to its owner.
    for (const dir of [dirname(path), dirname(dirname(path))]) {
      try { rmdirSync(dir); } catch { break; }
    }
  });
  return null;
};

export const GH_WRAPPER_RELATIVE_PATH = ".coord/bin/gh";
export const GH_WRAPPER_MARKER = "# coord-managed-gh-wrapper";
export const COPILOT_BASH_WRAPPER_RELATIVE_PATH = ".coord/bin/copilot-bash";
export const COPILOT_BASH_WRAPPER_MARKER = "# coord-managed-copilot-bash-wrapper";
export const COPILOT_TMP_RECORD_RELATIVE_PATH = ".coord/bin/copilot-tmp";
export const COPILOT_TMP_RECORD_HEADING = "# coord-managed-copilot-tmp-v1";
export const COPILOT_TMP_MARKER_NAME = ".coord-owner";
export const COPILOT_SANDBOX_PROFILE_RELATIVE_PATH = ".coord/copilot-sandbox.sb";
export const COPILOT_SANDBOX_PROFILE_MARKER = "; coord-managed-copilot-sandbox-v1 sha256=";

const COPILOT_TMP_TOKEN_PATTERN = /^[a-f0-9]{32}$/;

const existingOrResolved = (target: string): string =>
  existsSync(target) ? realpathSync(target) : resolve(target);

export const copilotTempDirPath = (clone: string, baseDir?: string): string => {
  const uid = process.getuid?.();
  if (uid === undefined) {
    throw new Error("Copilot temporary directories require a POSIX user id.");
  }
  const realClone = realpathSync(clone);
  const rawBase = baseDir ?? "/tmp";
  const base = realpathSync(rawBase);
  return join(base, `coord-copilot-${uid}-${sha256(realClone).slice(0, 16)}`);
};

type CopilotTempRecordStatus =
  | { kind: "missing"; recordPath: string }
  | { kind: "valid"; recordPath: string; path: string; token: string }
  | { kind: "untrusted"; recordPath: string; reason: string };

const inspectCopilotTempRecord = (
  clone: string,
  expectedPath: string,
  tracked: TrackedLookup
): CopilotTempRecordStatus => {
  const recordPath = join(clone, COPILOT_TMP_RECORD_RELATIVE_PATH);
  try {
    assertNoSymlink(clone, recordPath);
  } catch {
    return { kind: "untrusted", recordPath, reason: "is reached through or is a symbolic link" };
  }
  if (tracked(recordPath)) {
    return { kind: "untrusted", recordPath, reason: "is tracked by Git" };
  }
  const stat = lstatSync(recordPath, { throwIfNoEntry: false });
  if (!stat) return { kind: "missing", recordPath };
  if (!stat.isFile()) {
    return { kind: "untrusted", recordPath, reason: "is not a regular file" };
  }
  let raw: string;
  try {
    raw = readFileSync(recordPath, "utf8");
  } catch {
    return { kind: "untrusted", recordPath, reason: "is unreadable" };
  }
  const lines = raw.replace(/\r?\n$/, "").split("\n");
  if (
    lines.length !== 3 ||
    lines[0] !== COPILOT_TMP_RECORD_HEADING ||
    lines[1] !== expectedPath ||
    !COPILOT_TMP_TOKEN_PATTERN.test(lines[2] ?? "")
  ) {
    return {
      kind: "untrusted",
      recordPath,
      reason: "was not written by coord or does not match the expected Copilot temporary directory"
    };
  }
  return { kind: "valid", recordPath, path: lines[1]!, token: lines[2]! };
};

const readCopilotOwnerMarker = (
  dir: string
): { kind: "missing" } | { kind: "valid"; token: string } | { kind: "invalid" } => {
  const markerPath = join(dir, COPILOT_TMP_MARKER_NAME);
  const stat = lstatSync(markerPath, { throwIfNoEntry: false });
  if (!stat) return { kind: "missing" };
  if (!stat.isSymbolicLink()) return { kind: "invalid" };
  const target = readlinkSync(markerPath);
  return COPILOT_TMP_TOKEN_PATTERN.test(target) ? { kind: "valid", token: target } : { kind: "invalid" };
};

const ensureCopilotOwnerMarker = (dir: string): string => {
  const markerPath = join(dir, COPILOT_TMP_MARKER_NAME);
  const candidate = randomBytes(16).toString("hex");
  try {
    symlinkSync(candidate, markerPath);
    return candidate;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = readCopilotOwnerMarker(dir);
    if (existing.kind === "valid") return existing.token;
    throw new Error(`Copilot temporary directory ${dir} has an invalid ownership marker. Move ${dir} aside and retry.`);
  }
};

const writeCopilotTempRecord = (clone: string, recordPath: string, dirPath: string, token: string): void => {
  mkdirSync(dirname(recordPath), { recursive: true, mode: 0o755 });
  assertNoSymlink(clone, recordPath);
  const staged = `${recordPath}.${randomUUID()}.tmp`;
  const body = `${COPILOT_TMP_RECORD_HEADING}\n${dirPath}\n${token}\n`;
  writeFileSync(staged, body, { flag: "wx", mode: 0o600 });
  try {
    renameSync(staged, recordPath);
  } finally {
    rmSync(staged, { force: true });
  }
};

const isOwnedPrivateDirectory = (stat: Stats, uid: number): boolean =>
  !stat.isSymbolicLink() && stat.isDirectory() && stat.uid === uid && (stat.mode & 0o7777) === 0o700;

export const prepareCopilotTempDir = (input: {
  clone: string;
  coordRoot: string;
  completesRoot: string;
  baseDir?: string;
  tracked?: TrackedLookup;
}): string => {
  const uid = process.getuid?.();
  if (uid === undefined) {
    throw new Error("Copilot temporary directories require a POSIX user id.");
  }
  const realClone = realpathSync(input.clone);
  const expectedPath = copilotTempDirPath(realClone, input.baseDir);
  const forbiddenRoots: Array<[string, string]> = [
    ["the clone", realClone],
    ["coordRoot", existingOrResolved(input.coordRoot)],
    ["completesRoot", existingOrResolved(input.completesRoot)]
  ];
  for (const [label, root] of forbiddenRoots) {
    if (isPathInside(expectedPath, root) || isPathInside(root, expectedPath)) {
      throw new Error(
        `Copilot temporary directory ${expectedPath} overlaps ${label} (${root}). Refusing to prepare it.`
      );
    }
  }
  if (worktreeRoot(dirname(expectedPath)) !== null) {
    throw new Error(
      `Copilot temporary directory ${expectedPath} cannot live inside a Git worktree.`
    );
  }
  const tracked = input.tracked ?? trackedLookup(realClone);
  const record = inspectCopilotTempRecord(realClone, expectedPath, tracked);
  if (record.kind === "untrusted") {
    throw new Error(
      `Copilot temporary directory record ${record.recordPath} ${record.reason}. Move it aside (or remove it from Git) and retry.`
    );
  }

  let created = false;
  try {
    mkdirSync(expectedPath, { mode: 0o700 });
    chmodSync(expectedPath, 0o700);
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }

  if (created) {
    const token = ensureCopilotOwnerMarker(expectedPath);
    writeCopilotTempRecord(realClone, record.recordPath, expectedPath, token);
    return expectedPath;
  }

  const stat = lstatSync(expectedPath);
  if (!isOwnedPrivateDirectory(stat, uid)) {
    throw new Error(
      `Copilot temporary directory ${expectedPath} is not a private (0700) directory owned by this user. Move ${expectedPath} aside and retry.`
    );
  }
  if (worktreeRoot(expectedPath) !== null) {
    throw new Error(
      `Copilot temporary directory ${expectedPath} is inside a Git worktree. Move ${expectedPath} aside and retry.`
    );
  }
  const marker = readCopilotOwnerMarker(expectedPath);
  if (record.kind === "valid" && marker.kind === "valid" && marker.token === record.token) {
    return expectedPath;
  }
  const entries = readdirSync(expectedPath);
  const isEmptyOrMarkerOnly =
    entries.length === 0 ||
    (entries.length === 1 && entries[0] === COPILOT_TMP_MARKER_NAME && marker.kind === "valid");
  if (!isEmptyOrMarkerOnly) {
    throw new Error(
      `Copilot temporary directory ${expectedPath} already exists with unverified contents. Move ${expectedPath} aside and retry.`
    );
  }
  const token = marker.kind === "valid" ? marker.token : ensureCopilotOwnerMarker(expectedPath);
  writeCopilotTempRecord(realClone, record.recordPath, expectedPath, token);
  return expectedPath;
};

export const removeCopilotTempDir = (input: {
  clone: string;
  baseDir?: string;
  options: EffectOptions;
  tracked?: TrackedLookup;
}): { kept: string[] } => {
  const uid = process.getuid?.();
  if (uid === undefined) return { kept: [] };
  const realClone = realpathSync(input.clone);
  const rawBase = input.baseDir ?? "/tmp";
  const canonicalBase = existingOrResolved(rawBase);
  const expectedPath = join(canonicalBase, `coord-copilot-${uid}-${sha256(realClone).slice(0, 16)}`);
  const tracked = input.tracked ?? trackedLookup(realClone);
  const record = inspectCopilotTempRecord(realClone, expectedPath, tracked);
  const dirStat = lstatSync(expectedPath, { throwIfNoEntry: false });
  const kept: string[] = [];

  if (record.kind === "untrusted") {
    kept.push(`${record.recordPath} ${record.reason} and was left in place`);
    if (dirStat) {
      kept.push(`Copilot temporary directory ${expectedPath} could not be verified against ${record.recordPath} and was left in place`);
    }
    return { kept };
  }

  if (record.kind === "missing") {
    if (dirStat) {
      kept.push(`Copilot temporary directory ${expectedPath} has no trusted record at ${record.recordPath} and was left in place`);
    }
    return { kept };
  }

  if (!dirStat) {
    act(input.options, `remove Copilot temporary directory record ${record.recordPath}`, () => {
      unlinkSync(record.recordPath);
      for (const dir of [dirname(record.recordPath), dirname(dirname(record.recordPath))]) {
        try { rmdirSync(dir); } catch { break; }
      }
    });
    return { kept };
  }

  const marker = isOwnedPrivateDirectory(dirStat, uid) ? readCopilotOwnerMarker(expectedPath) : { kind: "invalid" as const };
  if (marker.kind !== "valid" || marker.token !== record.token) {
    kept.push(
      `Copilot temporary directory ${expectedPath} did not match ownership record ${record.recordPath} and was left in place`
    );
    return { kept };
  }

  const dirDesc = `remove Copilot temporary directory ${expectedPath}`;
  input.options.changes.push(dirDesc);
  if (input.options.dryRun) {
    input.options.log(`would ${dirDesc}\n`);
  } else {
    rmSync(expectedPath, { recursive: true, force: true });
    input.options.log(`${dirDesc}\n`);
  }

  act(input.options, `remove Copilot temporary directory record ${record.recordPath}`, () => {
    unlinkSync(record.recordPath);
    for (const dir of [dirname(record.recordPath), dirname(dirname(record.recordPath))]) {
      try { rmdirSync(dir); } catch { break; }
    }
  });
  return { kept };
};

let realBashCache: string | null = null;

export const resolveRealBash = (): string => {
  if (realBashCache !== null) return realBashCache;
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter((entry) => entry !== "" && !entry.endsWith("/.coord/bin") && basename(dirname(entry)) !== ".coord")
    .join(":");
  const found = spawnSync("/usr/bin/env", ["sh", "-c", "command -v bash"], {
    encoding: "utf8",
    env: { ...process.env, PATH: path }
  });
  const resolved = (found.stdout ?? "").trim();
  if ((found.status ?? 1) !== 0 || resolved === "" || !resolved.startsWith("/")) {
    throw new Error("Cannot resolve an absolute path to bash for Copilot's sandbox wrapper.");
  }
  realBashCache = resolved;
  return resolved;
};

const renderGhWrapper = (installRoot: string, clone: string): string => {
  const library = join(installRoot, "scripts", "lib", "launcher.sh");
  if (!existsSync(library)) {
    throw new Error(`Launcher template ${library} is missing from the coordination install.`);
  }
  const cloneRoot = realpathSync(clone);
  const realGit = resolveRealGit();
  const stagingDir = mkdtempSync(join(tmpdir(), "coord-ghwrapper-"));
  const staging = join(stagingDir, "gh");
  try {
    const render = spawnSync(
      "bash",
      ["-c", '. "$1"; write_gh_wrapper "$2" "$3" "$4"', "_", library, staging, realGit, cloneRoot],
      { encoding: "utf8" }
    );
    if ((render.status ?? 1) !== 0) {
      throw new Error(`Cannot render the gh wrapper from ${library}. ${render.stderr ?? ""}`.trim());
    }
    return readFileSync(staging, "utf8");
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
};

export const writeGhWrapper = (input: {
  installRoot: string;
  clone: string;
  options: EffectOptions;
}): void => {
  const target = join(input.clone, GH_WRAPPER_RELATIVE_PATH);
  const rendered = renderGhWrapper(input.installRoot, input.clone);
  if (existsSync(target)) {
    const existing = readFileSync(target, "utf8");
    if (existing === rendered && (lstatSync(target).mode & 0o111) !== 0) {
      input.options.log(`gh wrapper already current at ${target}\n`);
      return;
    }
    if (!existing.includes(GH_WRAPPER_MARKER)) {
      input.options.log(
        `refusing to replace ${target}: it is not a coordination-generated gh wrapper; move it aside and re-run\n`
      );
      return;
    }
  }
  act(input.options, `write gh wrapper ${target}`, () => {
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
    writeFileSync(target, rendered, "utf8");
    chmodSync(target, 0o755);
  });
};

export const removeGhWrapper = (clone: string, options: EffectOptions, tracked: TrackedLookup = trackedLookup(clone)): string | null => {
  const path = join(clone, GH_WRAPPER_RELATIVE_PATH);
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || realpathSync(path) !== join(realpathSync(clone), GH_WRAPPER_RELATIVE_PATH) ||
        tracked(path)) return path;
    const existing = readFileSync(path);
    if (!existing.includes(GH_WRAPPER_MARKER) ||
        !existing.equals(Buffer.from(renderGhWrapper(dirname(dirname(coordCliEntry())), clone)))) return path;
  } catch {
    return path;
  }
  act(options, `remove gh wrapper ${path}`, () => {
    unlinkSync(path);
    for (const dir of [dirname(path), dirname(dirname(path))]) {
      try { rmdirSync(dir); } catch { break; }
    }
  });
  return null;
};

const renderCopilotBashWrapper = (installRoot: string): string => {
  const library = join(installRoot, "scripts", "lib", "launcher.sh");
  if (!existsSync(library)) {
    throw new Error(`Launcher template ${library} is missing from the coordination install.`);
  }
  const realBash = resolveRealBash();
  const stagingDir = mkdtempSync(join(tmpdir(), "coord-copilot-bash-"));
  const staging = join(stagingDir, "copilot-bash");
  try {
    const render = spawnSync(
      "bash",
      ["-c", '. "$1"; write_copilot_bash_wrapper "$2" "$3"', "_", library, staging, realBash],
      { encoding: "utf8" }
    );
    if ((render.status ?? 1) !== 0) {
      throw new Error(`Cannot render the Copilot bash wrapper from ${library}. ${render.stderr ?? ""}`.trim());
    }
    return readFileSync(staging, "utf8");
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
};

export const writeCopilotBashWrapper = (input: {
  installRoot: string;
  clone: string;
  options: EffectOptions;
}): void => {
  const target = join(input.clone, COPILOT_BASH_WRAPPER_RELATIVE_PATH);
  const rendered = renderCopilotBashWrapper(input.installRoot);
  if (existsSync(target)) {
    const existing = readFileSync(target, "utf8");
    if (existing === rendered && (lstatSync(target).mode & 0o111) !== 0) {
      input.options.log(`Copilot bash wrapper already current at ${target}\n`);
      return;
    }
    if (!existing.includes(COPILOT_BASH_WRAPPER_MARKER)) {
      input.options.log(
        `refusing to replace ${target}: it is not a coordination-generated Copilot bash wrapper; move it aside and re-run\n`
      );
      return;
    }
  }
  act(input.options, `write Copilot bash wrapper ${target}`, () => {
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
    writeFileSync(target, rendered, "utf8");
    chmodSync(target, 0o755);
  });
};

export const removeCopilotBashWrapper = (clone: string, options: EffectOptions, tracked: TrackedLookup = trackedLookup(clone)): string | null => {
  const path = join(clone, COPILOT_BASH_WRAPPER_RELATIVE_PATH);
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || realpathSync(path) !== join(realpathSync(clone), COPILOT_BASH_WRAPPER_RELATIVE_PATH) ||
        tracked(path)) return path;
    const existing = readFileSync(path);
    if (!existing.includes(COPILOT_BASH_WRAPPER_MARKER) ||
        !existing.equals(Buffer.from(renderCopilotBashWrapper(dirname(dirname(coordCliEntry())))))) return path;
  } catch {
    return path;
  }
  act(options, `remove Copilot bash wrapper ${path}`, () => {
    unlinkSync(path);
    for (const dir of [dirname(path), dirname(dirname(path))]) {
      try { rmdirSync(dir); } catch { break; }
    }
  });
  return null;
};

const assertManagedExecutableFile = (input: {
  clone: string;
  relativePath: string;
  label: string;
  marker: string;
  expected: string;
  tracked: TrackedLookup;
}): void => {
  const path = join(input.clone, input.relativePath);
  const repair = "Repair the clone with coord install, then retry.";
  assertNoSymlink(input.clone, path);
  if (input.tracked(path)) {
    throw new Error(`${input.label} ${path} is tracked by Git, so its enforcement cannot be trusted. Remove it from Git and run coord install.`);
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    throw new Error(`${input.label} ${path} is missing or not a regular file. ${repair}`);
  }
  if ((stat.mode & 0o111) === 0) {
    throw new Error(`${input.label} ${path} is not executable. ${repair}`);
  }
  const actual = readFileSync(path, "utf8");
  if (!actual.includes(input.marker) || actual !== input.expected) {
    throw new Error(`${input.label} ${path} was edited or does not match coord's canonical render. ${repair}`);
  }
};

export const assertManagedGitWrapper = (installRoot: string, clone: string, tracked: TrackedLookup = trackedLookup(clone)): void =>
  assertManagedExecutableFile({
    clone,
    relativePath: GIT_WRAPPER_RELATIVE_PATH,
    label: "Coordinator Git shim",
    marker: GIT_WRAPPER_MARKER,
    expected: renderGitWrapper(installRoot, clone),
    tracked
  });

export const assertManagedGhWrapper = (installRoot: string, clone: string, tracked: TrackedLookup = trackedLookup(clone)): void =>
  assertManagedExecutableFile({
    clone,
    relativePath: GH_WRAPPER_RELATIVE_PATH,
    label: "Coordinator gh wrapper",
    marker: GH_WRAPPER_MARKER,
    expected: renderGhWrapper(installRoot, clone),
    tracked
  });

export const assertManagedCopilotBashWrapper = (installRoot: string, clone: string, tracked: TrackedLookup = trackedLookup(clone)): void =>
  assertManagedExecutableFile({
    clone,
    relativePath: COPILOT_BASH_WRAPPER_RELATIVE_PATH,
    label: "Copilot sandbox bash wrapper",
    marker: COPILOT_BASH_WRAPPER_MARKER,
    expected: renderCopilotBashWrapper(installRoot),
    tracked
  });

export const assertManagedCopilotLauncher = (input: {
  installRoot: string;
  clone: string;
  launcher: string;
  baseBranch: string;
  tracked?: TrackedLookup;
}): void =>
  assertManagedExecutableFile({
    clone: input.clone,
    relativePath: input.launcher,
    label: "Copilot launcher",
    marker: COPILOT_LAUNCHER_MARKER,
    expected: renderAgentLauncher(input.installRoot, "copilot", agentLabel("copilot"), input.baseBranch),
    tracked: input.tracked ?? trackedLookup(input.clone)
  });

export type CopilotSandboxPaths = {
  clone: string;
  coordRoot: string;
  completesRoot: string;
  workspaceConfig: string;
  issueRoot: string;
  agentDir: string;
  inputs: string;
  worktrees: string;
  responses: string;
  drop: string;
  tmp: string;
  launcher?: string;
};

const seatbeltString = (value: string): string => {
  if (/[\p{Cc}]/u.test(value)) {
    throw new Error(`Copilot sandbox profile cannot encode control characters in path ${JSON.stringify(value)}.`);
  }
  return JSON.stringify(value);
};

export const renderCopilotMacSandboxProfile = (paths: CopilotSandboxPaths): string => {
  const launcherPath = resolve(paths.clone, paths.launcher ?? "start-copilot.sh");
  const protectedPaths = [
    join(paths.clone, ".coord", "bin"),
    join(paths.clone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH),
    join(paths.clone, ".github", "copilot", "settings.local.json"),
    launcherPath,
    join(paths.clone, ".git", "hooks")
  ];
  const unlinkDenied = new Set<string>([paths.tmp]);
  for (const target of protectedPaths) {
    let dir = dirname(target);
    while (dir !== paths.clone && isPathInside(paths.clone, dir)) {
      unlinkDenied.add(dir);
      const next = dirname(dir);
      if (next === dir) break;
      dir = next;
    }
  }
  const unlinkRules = [...unlinkDenied].sort().map((dir) => `  (literal ${seatbeltString(dir)})`);
  const body = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write*`,
    `  (subpath ${seatbeltString(paths.clone)})`,
    `  (subpath ${seatbeltString(paths.responses)})`,
    `  (subpath ${seatbeltString(paths.drop)})`,
    `  (subpath ${seatbeltString(paths.tmp)})`,
    `  (literal "/dev/null")`,
    `  (literal "/dev/tty")`,
    `  (regex #"^/dev/fd/"))`,
    `(deny file-write*`,
    `  (subpath ${seatbeltString(join(paths.clone, ".coord", "bin"))})`,
    `  (literal ${seatbeltString(join(paths.clone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH))})`,
    `  (literal ${seatbeltString(join(paths.clone, ".github", "copilot", "settings.local.json"))})`,
    `  (literal ${seatbeltString(launcherPath)})`,
    `  (subpath ${seatbeltString(join(paths.clone, ".git", "hooks"))}))`,
    ...(unlinkRules.length > 0
      ? [
        `(deny file-write-unlink`,
        ...unlinkRules.slice(0, -1),
        `${unlinkRules.at(-1)!})`
      ]
      : []),
    `(deny file-read-data`,
    `  (subpath ${seatbeltString(paths.coordRoot)})`,
    `  (subpath ${seatbeltString(paths.completesRoot)}))`,
    `(allow file-read-data`,
    `  (literal ${seatbeltString(paths.workspaceConfig)})`,
    `  (literal ${seatbeltString(join(paths.issueRoot, "start.json"))})`,
    `  (literal ${seatbeltString(join(paths.issueRoot, "agent-lifecycle.json"))})`,
    `  (subpath ${seatbeltString(paths.inputs)})`,
    `  (subpath ${seatbeltString(paths.worktrees)})`,
    `  (literal ${seatbeltString(join(paths.agentDir, "action.md"))})`,
    `  (literal ${seatbeltString(join(paths.agentDir, "protocol.md"))})`,
    `  (literal ${seatbeltString(join(paths.agentDir, "hook-seat.json"))})`,
    `  (subpath ${seatbeltString(paths.responses)})`,
    `  (subpath ${seatbeltString(paths.drop)}))`,
    ""
  ].join("\n");
  return `${COPILOT_SANDBOX_PROFILE_MARKER}${sha256(body)}\n${body}`;
};

export const isManagedCopilotMacSandboxProfile = (text: string): boolean => {
  const end = text.indexOf("\n");
  return text.startsWith(COPILOT_SANDBOX_PROFILE_MARKER) && end > 0 &&
    text.slice(COPILOT_SANDBOX_PROFILE_MARKER.length, end) === sha256(text.slice(end + 1));
};

export const assertManagedCopilotMacSandboxProfile = (clone: string, tracked: TrackedLookup = trackedLookup(clone)): string | null => {
  const path = join(clone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH);
  assertNoSymlink(clone, path);
  if (tracked(path)) {
    throw new Error(`Git tracks ${path}. Remove it from Git so coord can manage Copilot's macOS sandbox profile.`);
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  const text = stat.isFile() ? readFileSync(path, "utf8") : "";
  if (!isManagedCopilotMacSandboxProfile(text)) {
    throw new Error(`${path} was not written by coord or was edited. Move it aside and retry.`);
  }
  return text;
};

export const writeCopilotMacSandboxProfile = (
  clone: string,
  paths: CopilotSandboxPaths,
  tracked: TrackedLookup = trackedLookup(clone)
): string => {
  const existing = assertManagedCopilotMacSandboxProfile(clone, tracked);
  const text = renderCopilotMacSandboxProfile(paths);
  const path = join(clone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH);
  if (existing === text) return path;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existing === null) {
    writeFileSync(path, text, { flag: "wx", mode: 0o600 });
  } else {
    const staged = `${path}.${randomUUID()}.tmp`;
    writeFileSync(staged, text, { flag: "wx", mode: 0o600 });
    try {
      renameSync(staged, path);
    } finally {
      rmSync(staged, { force: true });
    }
  }
  return path;
};

export const removeCopilotMacSandboxProfile = (
  clone: string,
  options: EffectOptions,
  tracked: TrackedLookup = trackedLookup(clone)
): string | null => {
  const path = join(clone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH);
  try {
    if (assertManagedCopilotMacSandboxProfile(clone, tracked) === null) return null;
  } catch {
    return path;
  }
  act(options, `remove Copilot sandbox profile ${path}`, () => {
    unlinkSync(path);
    for (const dir of [join(clone, ".coord", "tmp"), dirname(path)]) {
      try { rmdirSync(dir); } catch { /* leave non-empty directories alone */ }
    }
  });
  return null;
};

export type CopilotSandboxHostOptions = {
  processProbe?: SandboxProcessProbe;
};

const verifySandboxProcessIdentity = (input: {
  osPlatform: "linux" | "darwin";
  probe: SandboxProcessProbe;
  outsideEnv: NodeJS.ProcessEnv;
  runInside: () => SpawnSyncReturns<Buffer>;
}): void => {
  function fail(detail: string): never {
    const checkHint = input.osPlatform === "darwin"
      ? "Check that /usr/bin/perl can query sysctl both outside and inside /usr/bin/sandbox-exec."
      : "Check that /proc is readable both outside and inside bubblewrap (bwrap --proc /proc).";
    throw new Error(
      `Process identification is unavailable inside Copilot's sandbox (${detail}); coordinator claims and tests would fail there. ${checkHint}`
    );
  }
  const outside = spawnSync(input.probe.command, input.probe.args, {
    env: input.outsideEnv,
    timeout: SANDBOX_PROBE_TIMEOUT_MS
  });
  if (outside.error || outside.status !== 0 || !Buffer.isBuffer(outside.stdout)) {
    const reason = outside.error?.message || (Buffer.isBuffer(outside.stderr) ? outside.stderr.toString("utf8").trim() : "") || `exit ${outside.status ?? 1}`;
    fail(`outside probe failed: ${reason}`);
  }
  const outsideObs = input.probe.parse(outside.stdout);
  if (
    outsideObs.kind !== "found" ||
    outsideObs.command.trim() === "" ||
    !Number.isSafeInteger(outsideObs.pgid) ||
    outsideObs.pgid <= 0 ||
    outsideObs.start.trim() === ""
  ) {
    fail("outside probe did not return a command, process group, and start time");
  }

  const inside = input.runInside();
  if (inside.error || inside.status !== 0 || !Buffer.isBuffer(inside.stdout)) {
    const reason = inside.error?.message || (Buffer.isBuffer(inside.stderr) ? inside.stderr.toString("utf8").trim() : "") || `exit ${inside.status ?? 1}`;
    fail(`inside-sandbox probe failed: ${reason}`);
  }
  const insideObs = input.probe.parse(inside.stdout);
  if (
    insideObs.kind !== "found" ||
    insideObs.command.trim() === "" ||
    !Number.isSafeInteger(insideObs.pgid) ||
    insideObs.pgid <= 0 ||
    insideObs.start.trim() === ""
  ) {
    fail("inside-sandbox probe did not return a command, process group, and start time");
  }
  if (
    outsideObs.command !== insideObs.command ||
    outsideObs.pgid !== insideObs.pgid ||
    outsideObs.start !== insideObs.start
  ) {
    fail("inside-sandbox process identity did not match outside-sandbox process identity");
  }
};

export const checkCopilotSandboxHost = (
  env: NodeJS.ProcessEnv = process.env,
  osPlatform: NodeJS.Platform = process.platform,
  options: CopilotSandboxHostOptions = {}
): void => {
  if (osPlatform === "linux") {
    const probe = spawnSync(
      "bwrap",
      ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/true"],
      { encoding: "utf8", env, timeout: SANDBOX_PROBE_TIMEOUT_MS }
    );
    if ((probe.status ?? 1) !== 0) {
      const detail = (probe.stderr || probe.error?.message || `exit ${probe.status ?? 1}`).trim();
      throw new Error(
        `Copilot child-process sandbox requires working bubblewrap (bwrap) on Linux (${detail}). ` +
          "Install bubblewrap (e.g. sudo apt install bubblewrap) and ensure it can mount a read-only root."
      );
    }
    const idProbe = options.processProbe ?? sandboxProcessProbe(process.pid, "linux");
    if (idProbe === null) {
      throw new Error("Process identification is unavailable inside Copilot's sandbox on Linux; coordinator claims and tests would fail there.");
    }
    verifySandboxProcessIdentity({
      osPlatform: "linux",
      probe: idProbe,
      outsideEnv: env,
      runInside: () =>
        spawnSync(
          "bwrap",
          ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", idProbe.command, ...idProbe.args],
          { env, timeout: SANDBOX_PROBE_TIMEOUT_MS }
        )
    });
    return;
  }
  if (osPlatform === "darwin") {
    const probeDir = mkdtempSync(join(tmpdir(), "coord-copilot-sandbox-probe-"));
    try {
      const realProbeDir = realpathSync(probeDir);
      const probeProfile = join(realProbeDir, "probe.sb");
      writeFileSync(
        probeProfile,
        renderCopilotMacSandboxProfile({
          clone: join(realProbeDir, "clone"),
          coordRoot: join(realProbeDir, "coord"),
          completesRoot: join(realProbeDir, "completes"),
          workspaceConfig: join(realProbeDir, "coord", "config.json"),
          issueRoot: join(realProbeDir, "coord", "issue-1"),
          agentDir: join(realProbeDir, "coord", "issue-1", "agents", "copilot"),
          inputs: join(realProbeDir, "coord", "issue-1", "inputs"),
          worktrees: join(realProbeDir, "coord", "issue-1", "worktrees"),
          responses: join(realProbeDir, "coord", "issue-1", "agents", "copilot", "responses"),
          drop: join(realProbeDir, "completes", "issue-1", "copilot"),
          tmp: join(realProbeDir, "tmp"),
          launcher: "start-copilot.sh"
        }),
        { mode: 0o600 }
      );
      const probe = spawnSync(
        "/usr/bin/sandbox-exec",
        ["-f", probeProfile, "/usr/bin/true"],
        { encoding: "utf8", env, timeout: SANDBOX_PROBE_TIMEOUT_MS }
      );
      if ((probe.status ?? 1) !== 0) {
        const detail = (probe.stderr || probe.error?.message || `exit ${probe.status ?? 1}`).trim();
        throw new Error(
          `Copilot child-process sandbox requires working /usr/bin/sandbox-exec on macOS (${detail}).`
        );
      }
      const idProbe = options.processProbe ?? sandboxProcessProbe(process.pid, "darwin");
      if (idProbe === null) {
        throw new Error("Process identification is unavailable inside Copilot's sandbox on macOS; coordinator claims and tests would fail there.");
      }
      const cleanProbeEnv: NodeJS.ProcessEnv = { LC_ALL: "C", PATH: "/usr/bin:/bin" };
      verifySandboxProcessIdentity({
        osPlatform: "darwin",
        probe: idProbe,
        outsideEnv: cleanProbeEnv,
        runInside: () =>
          spawnSync(
            "/usr/bin/sandbox-exec",
            ["-f", probeProfile, idProbe.command, ...idProbe.args],
            { env: cleanProbeEnv, timeout: SANDBOX_PROBE_TIMEOUT_MS }
          )
      });
      return;
    } finally {
      rmSync(probeDir, { recursive: true, force: true });
    }
  }
  throw new Error(`Copilot child-process sandbox is only supported on Linux (bwrap) and macOS (sandbox-exec); unsupported platform '${osPlatform}'.`);
};

export const writeCloneExclude = (clone: string, options: EffectOptions, installCwd?: string): void => {
  const excludePath = join(clone, ".git", "info", "exclude");
  const ignores = [...DEFAULT_CLONE_IGNORES, ...(installCwd ? dependencyExcludes(installCwd) : [])];
  if (existsSync(excludePath)) {
    const { begin, end } = IGNORE_BLOCK_MARKERS;
    const block = readFileSync(excludePath, "utf8").split(begin)[1]?.split(end)[0];
    for (const rule of block?.split(/\r?\n/) ?? []) {
      if (!ignores.includes(rule) && retainedDependencyExclude(clone, rule)) ignores.push(rule);
    }
  }
  const outcome = writeManagedIgnoreFile(excludePath, ignores, { dryRun: options.dryRun });
  if (!outcome.changed) {
    options.log(`clone exclude already current at ${excludePath}\n`);
    return;
  }
  options.changes.push(`update ${excludePath}`);
  options.log(`${options.dryRun ? "would update" : "updated"} ${excludePath}\n`);
};

export const clearCloneExclude = (clone: string, options: EffectOptions): void => {
  const excludePath = join(clone, ".git", "info", "exclude");
  const outcome = clearManagedIgnoreFile(excludePath, { dryRun: options.dryRun });
  if (!outcome.changed) return;
  options.changes.push(`remove the managed block from ${excludePath}`);
  options.log(`${options.dryRun ? "would remove" : "removed"} the managed block from ${excludePath}\n`);
};

export type CloneIdentity = {
  agent: string;
  label: string;
  baseBranch: string;
  remoteName: string;
  /**
   * Null for a vendored clone, whose hook bodies are copies rather than shims.
   * Leaving the key set there would give `githooks/post-merge` two candidate
   * launcher templates and no rule for choosing between them — exactly the
   * "which copy is authoritative" ambiguity this design exists to remove.
   */
  installRoot: string | null;
  cliEntry: string;
  workspaceConfig: string;
  /** Absolute mailbox root; the launcher adds the issue and agent segments. */
  completesRoot: string;
  /** Selected GitHub account the launcher exports GH_TOKEN for; null for ambient credentials. */
  githubAccount: string | null;
  githubProfile?: GitHubProfile;
};

/**
 * Where this clone's harness finds the completion mailbox.
 *
 * Recorded per clone rather than passed into the launcher so the generated
 * `start-<agent>.sh` stays path-independent: `githooks/post-merge` regenerates
 * it with no issue number and no config in hand, and a launcher carrying a
 * baked-in issue path would disagree with whichever writer ran last.
 */
export const COMPLETES_ROOT_KEY = "coord.completesRoot";

const IDENTITY_KEYS: readonly string[] = [
  "consensus.agentId",
  "consensus.agentLabel",
  "consensus.sharedBranch",
  "consensus.remoteName",
  INSTALL_ROOT_KEY,
  CLI_ENTRY_KEY,
  WORKSPACE_CONFIG_KEY,
  COMPLETES_ROOT_KEY,
  GITHUB_ACCOUNT_KEY
];

export const configureGitAuthor = (
  repo: string, profile: GitHubProfile | undefined, options: EffectOptions, scope: "--local" | "--worktree" = "--local",
  config: LocalConfig = readLocalConfig(repo, scope)
): void => {
  if (config.error !== null) throw new Error(`Cannot read ${AUTHOR_RECEIPT_KEY} in ${repo}: ${config.error}`);
  const get = (key: string): string | null => config.values(key).at(-1) ?? null;
  const saved = get(AUTHOR_RECEIPT_KEY);
  if (!profile && !saved) return;
  const current = new Map<string, string | null>([[AUTHOR_RECEIPT_KEY, saved]]);
  for (const key of AUTHOR_KEYS) current.set(key, get(key));
  const changes = gitAuthorEdits(profile, current);
  if (changes.length) act(options, `update Git author in ${repo}`, () => {
    for (const [key, value] of changes) {
      if (value === null) gitOrThrow(repo, "config", scope, "--unset-all", key);
      else gitOrThrow(repo, "config", scope, key, value);
    }
  });
};

const configureCloneAuthor = (clone: string, profile: GitHubProfile | undefined, options: EffectOptions, local: LocalConfig): void => {
  const unreadable = (detail: string) => new Error(`Cannot read worktree configuration in ${clone}: ${detail}`);
  if (local.error !== null) throw unreadable(local.error);
  let perWorktree = false;
  if (local.values("extensions.worktreeConfig").length > 0) {
    // Git decides which spellings are true, and refuses the ones that are neither.
    const enabled = git(clone, "config", "--local", "--bool", "--get", "extensions.worktreeConfig");
    if (enabled.exitCode !== 0) throw unreadable(enabled.stderr.trim());
    perWorktree = enabled.stdout.trim() === "true";
  }
  if (perWorktree) {
    configureGitAuthor(clone, profile, options, "--worktree");
    // The owner may have enabled per-worktree configuration after the original install.
    configureGitAuthor(clone, undefined, options, "--local", local);
  } else {
    configureGitAuthor(clone, profile, options, "--local", local);
  }
};

export const configureCloneIdentity = (
  clone: string, identity: CloneIdentity, options: EffectOptions, local: LocalConfig = readLocalConfig(clone)
): void => {
  if (identity.githubProfile || identity.githubAccount === null) configureCloneAuthor(clone, identity.githubProfile, options, local);
  const desired: Array<[string, string | null]> = [
    ["consensus.agentId", identity.agent],
    ["consensus.agentLabel", identity.label],
    ["consensus.sharedBranch", identity.baseBranch],
    ["consensus.remoteName", identity.remoteName],
    [INSTALL_ROOT_KEY, identity.installRoot],
    [CLI_ENTRY_KEY, identity.cliEntry],
    [WORKSPACE_CONFIG_KEY, identity.workspaceConfig],
    [COMPLETES_ROOT_KEY, identity.completesRoot],
    [GITHUB_ACCOUNT_KEY, identity.githubAccount]
  ];
  const stale = desired.filter(([key, value]) => local.get(key) !== value);
  if (stale.length === 0) {
    options.log(`clone identity already current in ${clone}\n`);
    return;
  }
  act(options, `record ${stale.map(([key]) => key).join(", ")} in ${clone}`, () => {
    for (const [key, value] of stale) {
      if (value === null) localConfigUnset(clone, key);
      else localConfigSet(clone, key, value);
    }
  });
  // The helper is only ever written with the account, so it goes with it.
  if (stale.some(([key, value]) => key === GITHUB_ACCOUNT_KEY && value === null)) clearCloneGitHubCredential(clone, options, local);
};

export const clearCloneIdentity = (clone: string, options: EffectOptions, local: LocalConfig = readLocalConfig(clone)): void => {
  configureCloneAuthor(clone, undefined, options, local);
  const present = IDENTITY_KEYS.filter((key) => local.get(key) !== null);
  if (present.length === 0) return;
  act(options, `clear ${present.join(", ")} in ${clone}`, () => {
    for (const key of present) localConfigUnset(clone, key);
  });
};

const cloneCredentialHelpers = (local: LocalConfig): string[] => [...local.values(GITHUB_CREDENTIAL_HELPER_KEY)];

const isCoordHelper = (value: string): boolean => value.includes(GITHUB_CREDENTIAL_HELPER_MARKER);

/**
 * The helper values coord did not write, in order. Coord owns each of its
 * helpers and the empty reset written immediately before it; everything else
 * (an owner's `cache` or `store` helper, say) is preserved across configure,
 * repair and uninstall.
 */
const unmanagedCredentialHelpers = (values: readonly string[]): string[] => {
  const kept: string[] = [];
  for (const value of values) {
    if (!isCoordHelper(value)) kept.push(value);
    else if (kept.at(-1) === "") kept.pop();
  }
  return kept;
};

const rewriteCredentialHelpers = (clone: string, values: readonly string[]): void => {
  localConfigUnset(clone, GITHUB_CREDENTIAL_HELPER_KEY);
  for (const value of values) gitOrThrow(clone, "config", "--local", "--add", GITHUB_CREDENTIAL_HELPER_KEY, value);
};

/**
 * Wire the clone's github.com credential helper to the selected account: an
 * empty value resets every helper before it (inherited or the owner's own,
 * which are kept in place), then coord's helper answers with the account's
 * token from gh's storage. No token is written.
 */
export const configureCloneGitHubCredential = (
  clone: string,
  account: string,
  cliEntry: string,
  options: EffectOptions
): void => {
  const current = cloneCredentialHelpers(readLocalConfig(clone));
  const desired = [...unmanagedCredentialHelpers(current), "", gitCredentialHelperCommand(account, cliEntry)];
  if (JSON.stringify(current) === JSON.stringify(desired)) {
    options.log(`GitHub credential helper for ${account} already current in ${clone}\n`);
    return;
  }
  act(options, `record the GitHub credential helper for ${account} in ${clone}`, () => rewriteCredentialHelpers(clone, desired));
};

/** Remove only coord's reset/helper pairs; the owner's helpers stay. */
export const clearCloneGitHubCredential = (clone: string, options: EffectOptions, local: LocalConfig = readLocalConfig(clone)): void => {
  const current = cloneCredentialHelpers(local);
  if (!current.some(isCoordHelper)) return;
  act(options, `clear the GitHub credential helper in ${clone}`, () =>
    rewriteCredentialHelpers(clone, unmanagedCredentialHelpers(current)));
};

/** Why a clone cannot use the selected account, or null when its wiring is current. */
export const cloneGitHubWiringProblem = (clone: string, account: string): string | null => {
  const local = readLocalConfig(clone);
  const recorded = local.get(GITHUB_ACCOUNT_KEY);
  if (recorded !== account) {
    return `Agent clone ${clone} is not wired for GitHub account ${account} (${GITHUB_ACCOUNT_KEY} is ${recorded ?? "unset"}).`;
  }
  // Effective means: the account's helper directly follows a reset, and no
  // later reset or other coord helper can take its place.
  const helpers = cloneCredentialHelpers(local);
  const index = helpers.map((value) => value.endsWith(`${GITHUB_CREDENTIAL_HELPER_MARKER}${account}`)).lastIndexOf(true);
  const later = helpers.slice(index + 1);
  if (index < 1 || helpers[index - 1] !== "" || later.includes("") || later.some(isCoordHelper)) {
    return `Agent clone ${clone} has no effective GitHub credential helper for ${account}.`;
  }
  return null;
};

export type CloneDeletion = { clone: string; deleted: boolean; reason?: string };

export const cloneIsDirty = (clone: string): boolean => existsSync(clone) && hasUncommittedChanges(clone);

export const productTrackedTreeIsClean = (productRoot: string): boolean =>
  git(productRoot, "status", "--porcelain").stdout.trim() === "";

/** Reject layouts `coord start` would later refuse, before anything is written. */
export const assertContainment = (input: {
  productRoot: string;
  coordRoot: string;
  cloneRoot: string;
}): void => {
  const product = resolve(input.productRoot);
  const coord = resolve(input.coordRoot);
  const clones = resolve(input.cloneRoot);
  if (isPathInside(coord, product) || isPathInside(product, coord)) {
    throw new Error(
      `The owner runtime ${coord} and the product ${product} must not contain each other. Choose an external --coord-runtime.`
    );
  }
  // The clone root is only a parent directory to put clones in, and the normal
  // layout puts the runtime beside the clones under one workspace directory.
  // What must not overlap is the runtime and an individual agent clone, which
  // `resolveSafeCoordRoot` checks against the resolved clone paths themselves.
  if (isPathInside(clones, coord) && isPathInside(coord, clones)) {
    throw new Error(`--clone-root ${clones} and the owner runtime ${coord} must not be the same directory.`);
  }
  if (isPathInside(product, clones)) {
    throw new Error(`--clone-root ${clones} must not live inside the product ${product}.`);
  }
};

export const productName = (productRoot: string): string => basename(resolve(productRoot));
