import { spawnSync } from "node:child_process";
import { lstatSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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
import { sha256 } from "./hash.js";
import { assertNoSymlink, agentRuntimePaths, type IssueRuntimePaths, isPathInside } from "./paths.js";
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
    case "copilot": return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Copilot 1" };
    case "opencode":
      return { nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "OpenCode 1" };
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
  gemini: "Gemini",
  copilot: "Copilot",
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
};

const settingGroups = {
  id: "derived", root: "derived", launcher: "derived",
  model: "owner", xterm: "owner", codexQuota: "owner",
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
    case "copilot":
    case "opencode": return { terminalProfile: ["Basic"] };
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
  const library = join(input.installRoot, "scripts", "lib", "launcher.sh");
  if (!existsSync(library)) {
    throw new Error(`Launcher template ${library} is missing from the coordination install.`);
  }
  const target = join(input.clone, input.launcher ?? `start-${input.agent}.sh`);
  if (isGrokSeat(input.agent) && lstatSync(target, { throwIfNoEntry: false })) {
    const foreign = !lstatSync(target).isFile() ? "is not a regular file"
      : (input.tracked ?? trackedLookup(input.clone))(target) ? "is tracked by Git"
        : grokLauncherKind(readFileSync(target, "utf8")) === "custom" ? "is not a coord-generated launcher" : null;
    if (foreign !== null) {
      input.options.log(`kept ${target}: it ${foreign}. Move it aside and re-run to use coord's Grok launcher.\n`);
      return;
    }
  }
  // Render through the template first and compare, so re-running the installer
  // to repair something else is not reported as a launcher change.
  // Staged outside the worktree: rendering inside it made `--dry-run` write a
  // file, and a crash between render and cleanup left a dotfile the managed
  // exclude does not match, which then made the clone dirty.
  const stagingDir = mkdtempSync(join(tmpdir(), "coord-launcher-"));
  const staging = join(stagingDir, `start-${input.agent}.sh`);
  const render = spawnSync(
    "bash",
    ["-c", '. "$1"; write_launcher "$2" "$3" "$4" "$5"', "_", library, staging, input.agent, input.label, input.baseBranch],
    { encoding: "utf8" }
  );
  if ((render.status ?? 1) !== 0) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw new Error(
      `No launch command is defined for agent '${input.agent}'. Add one to launcher_command() in ${library}. ` +
        `${render.stderr ?? ""}`.trim()
    );
  }
  const rendered = readFileSync(staging, "utf8");
  rmSync(stagingDir, { recursive: true, force: true });

  if (input.agent === "copilot") {
    assertNoSymlink(input.clone, target);
    if ((input.tracked ?? trackedLookup(input.clone))(target) || (existsSync(target) &&
        (!lstatSync(target).isFile() || readFileSync(target, "utf8") !== rendered || !(lstatSync(target).mode & 0o111))))
      throw new Error(`Preserving tracked or changed ${target}. Move it aside and rerun coord install.`);
  }
  if (existsSync(target) && readFileSync(target, "utf8") === rendered) {
    input.options.log(`launcher already current at ${target}\n`);
    return;
  }
  act(input.options, `write launcher ${target}`, () => {
    writeFileSync(target, rendered, "utf8");
    chmodSync(target, 0o755);
  });
};

/** What write_launcher stamps into the Grok launcher, under either agent id. */
const GROK_LAUNCHER_MARKER = "# coord-grok-launcher-v1";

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

const renderGitWrapper = (installRoot: string, clone: string, renderer = "write_git_wrapper"): string => {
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
      ["-c", ' . "$1"; "$5" "$2" "$3" "$4"', "_", library, staging, realGit, cloneRoot, renderer],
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

const copilotProfile = ".coord/copilot-sandbox.sb";
const protectedCloneFiles = [".coord/bin", copilotProfile, ".github/copilot/settings.local.json", "start-copilot.sh", ".git/hooks"];

export function copilotWrappers(clone: string, mode: "install" | "check" | "remove",
  options: EffectOptions, installRoot = dirname(dirname(coordCliEntry()))) {
  const tracked = trackedLookup(clone);
  for (const [name, renderer] of [["git", "write_git_wrapper"], ["gh", "write_gh_wrapper"],
    ["copilot-bash", "write_copilot_bash_wrapper"]] as const) {
    const file = join(clone, ".coord/bin", name);
    const rendered = renderGitWrapper(installRoot, clone, renderer);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    try {
      assertNoSymlink(clone, file);
      if (tracked(file) || (stat && (!stat.isFile() || !(stat.mode & 0o111) || readFileSync(file, "utf8") !== rendered)))
        throw new Error(`Unmanaged or modified ${file}. Move it aside and rerun coord install.`);
    } catch (error) {
      if (mode !== "remove") throw error;
      options.log(`Kept ${file}\n`);
      continue;
    }
    if (mode === "check" && !stat) throw new Error(`Missing ${file}. Run coord install.`);
    if (mode === "remove" && stat) act(options, `remove ${file}`, () => unlinkSync(file));
    if (mode === "install" && !stat) act(options, `write ${file}`, () => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, rendered, { flag: "wx", mode: 0o755 });
    });
  }
  const profile = join(clone, copilotProfile);
  if (mode !== "install" && existsSync(profile)) {
    try {
      assertNoSymlink(clone, profile);
      if (tracked(profile) || !lstatSync(profile).isFile() ||
          sha256(readFileSync(profile)) !== localConfigGet(clone, "coord.copilotProfileHash")) throw new Error(`Unmanaged or modified ${profile}`);
      if (mode === "remove") act(options, `remove ${profile}`, () => {
        unlinkSync(profile);
        localConfigUnset(clone, "coord.copilotProfileHash");
      });
    } catch (error) {
      if (mode !== "remove") throw error;
      options.log(`Kept ${profile}\n`);
    }
  }
}

export function assertCopilotLauncher(clone: string, launcher: string, baseBranch: string) {
  const options = effectOptions(() => {}, true);
  writeAgentLauncher({ agent: "copilot", clone, launcher, baseBranch, label: agentLabel("copilot"), options,
    installRoot: dirname(dirname(coordCliEntry())) });
  if (options.changes.length) throw new Error(`Missing Copilot launcher in ${clone}. Run coord install.`);
}

export function checkCopilotSandboxHost() {
  const mac = process.platform === "darwin";
  const binary = mac ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
  const args = mac ? ["-p", "(version 1)(allow default)", "/usr/bin/true"]
    : ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/true"];
  if (spawnSync(binary, args, { timeout: 5000 }).status !== 0)
    throw new Error(`Copilot requires working ${binary}. Check installation and OS sandbox permissions.`);
}

export function copilotLaunchSettings(paths: IssueRuntimePaths, clone: string, config: string, commands: string[]) {
  const seat = agentRuntimePaths(paths, "copilot");
  const dirs = { RUNTIME: paths.coordRoot, MAILBOX: paths.completesRoot, CLONE: clone, CONFIG: config,
    RESPONSES: seat.responsesDir, DROP: seat.completeDir, ISSUE: paths.issueRoot };
  const lines = Object.entries(dirs).map(([key, path]) => `${key}=${path}`);
  const added = [seat.completeDir, seat.responsesDir, paths.issueInputsRoot, paths.issueWorktreesRoot];
  const protectedFiles = protectedCloneFiles.map(rel => join(clone, rel));
  const escaped = (path: string) => path.replace(/[*?[]/g, char => `[${char}]`);
  for (const path of added) if (existsSync(path)) lines.push(`arg=--add-dir=${path}`);
  for (const path of [clone, ...added]) lines.push(`arg=--allow-tool=read(${escaped(path)}/**)`);
  for (const path of [clone, seat.completeDir, seat.responsesDir]) lines.push(`arg=--allow-tool=write(${escaped(path)}/**)`);
  for (const path of [seat.action, seat.protocol]) lines.push(`arg=--allow-tool=read(${escaped(path)})`);
  for (const path of [seat.action, seat.protocol, join(seat.root, "owner-observation.json"), ...protectedFiles,
    paths.issueInputsRoot, paths.issueWorktreesRoot]) {
    lines.push(`arg=--deny-tool=write(${escaped(path)})`, `arg=--deny-tool=write(${escaped(path)}/**)`);
  }
  for (const name of new Set(["git", "gh", "coord", ...commands])) {
    if (/^[a-zA-Z0-9_-]+$/.test(name) && !/^(?:sh|bash|zsh|dash|fish|ksh|env|sudo|pwsh)$/i.test(name))
      lines.push(`arg=--allow-tool=shell(${name}:*)`);
  }
  if (lines.some(line => /[\r\n]/.test(line))) throw new Error("Invalid Copilot path");
  if (process.platform === "darwin") {
    const profile = join(clone, copilotProfile);
    assertNoSymlink(clone, profile);
    const rule = (access: string, files: string[]) => `(${access} ${files.map(f => `(subpath ${JSON.stringify(f)})`).join(" ")})`;
    const body = ["(version 1)", "(allow default)", "(deny file-write*)",
      rule("allow file-write*", [clone, seat.completeDir, seat.responsesDir]), rule("deny file-write*", protectedFiles),
      rule("deny file-read-data", [paths.coordRoot, paths.completesRoot]),
      rule("allow file-read-data", [config, paths.start, paths.agentLifecycle, seat.action, seat.protocol,
        join(seat.root, "hook-binding.json"), ...added])].join("\n");
    mkdirSync(join(clone, ".coord/tmp"), { recursive: true });
    writeFileSync(profile, body, { mode: 0o600 });
    localConfigSet(clone, "coord.copilotProfileHash", sha256(body));
  }
  return lines;
}

