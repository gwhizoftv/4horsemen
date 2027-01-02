import { resolveProjectChecks, NO_CHECKS, type CheckSettings } from "./projectChecks.js";
import { claimWorkspace } from "./coordinatorRunner.js";
import { prepareDependencies, removeDependencyReceipt } from "./dependencyInstall.js";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { removeAgentTrust, syncAgentTrust } from "./agentTrust.js";
import { ownsProductInstructions, writeProductAgentsProtocol } from "./agentsProtocol.js";
import { git, localConfigGet, readLocalConfig, trackedLookup, worktreeRoot } from "./gitExec.js";
import { removeGrokProfile } from "./grokSandbox.js";
import { WORKSPACE_CONFIG_KEY } from "./hookPolicy.js";
import {
  canonicalSourceDigest,
  hookLocation,
  installSourceCommit,
  removeCloneHooks,
  vendorIntoProductTree,
  writeCloneHooks,
  type HookMode
} from "./hookSync.js";
import {
  assertMailboxClaim,
  assertNoSymlink,
  defaultCompletesRoot,
  isPathInside,
  resolveSafeCompletesRoot,
  resolveSafeCoordRoot,
  workspaceTerminalGroup
} from "./paths.js";
import { clearManagedIgnoreFile, DEFAULT_CLONE_IGNORES, writeManagedIgnoreFile } from "./productIgnore.js";
import {
  agentCloneDirectory,
  agentLabel,
  assertContainment,
  type AgentSettingChoices,
  buildWorkspaceConfig,
  clearCloneExclude,
  clearCloneGitHubCredential,
  clearCloneIdentity,
  isUneditedCopilotLauncher,
  removeCopilotBashWrapper,
  removeCopilotMacSandboxProfile,
  removeCopilotTempDir,
  removeGhWrapper,
  removeGitWrapper,
  cloneIsDirty,
  configureCloneIdentity,
  configureGitAuthor,
  effectOptions,
  ensureAgentClone,
  grokLauncherKind,
  sameRemote,
  productName,
  proposeProjectPolicy,
  writeAgentLauncher,
  writeCopilotBashWrapper,
  writeGhWrapper,
  writeGitWrapper,
  writeCloneExclude,
  writeWorkspaceConfig,
  type AgentSeat,
  type EffectOptions,
  type Logger
} from "./setupWorkspace.js";
import { resolveOwnerUi, type OwnerUiKind } from "./state.js";
import { xtermReport } from "./xtermOwnerUi.js";
import { defaultTerminalProfileHost, syncTerminalProfiles, type TerminalProfileHost } from "./terminalProfiles.js";
import {
  agentSeat,
  isGrokSeat,
  readConfig,
  workspaceDeclarationSchema,
  type CoordinatorConfig,
  type InstallStamp,
  type WorkspaceDeclaration
} from "./state.js";
import { agentIdSchema } from "./protocol.js";
import { AUTHOR_RECEIPT_KEY, githubLoginSchema, requireHttpsGitHubOrigin, resolveInstallProfile, type GitHubProfile } from "./githubAuth.js";
import {
  clearOwnerWorkspace,
  flatConfigPath,
  listIssueNumbersInWorkspace,
  OWNER_WORKSPACE_CONFIG_KEY,
  recordOwnerWorkspace,
  resolveWorkspaceFromProduct,
  resolveWorkspaceLocation,
  selectWorkspaceLocation,
  type WorkspaceLocation
} from "./workspace.js";
import { doctor, DOCTOR_CODES, type DoctorFinding, type DoctorReport } from "./doctor.js";
import { defaultTerminalBackend, type TerminalBackend } from "./terminal.js";
import {
  removeAgentLifecycleHooks,
  removeAntigravityStatusLine,
  syncAgentLifecycleHooks,
  syncAntigravityStatusLine
} from "./agentHookSync.js";
import { removeClaudeStatusLine, syncClaudeStatusLine } from "./claudeStatusLine.js";

/**
 * `coord install` / `coord uninstall`.
 *
 * The governing rule, which decides every default below: coordination
 * constrains agents and the owner control plane, and does not constrain the
 * product's other developers. One person must be able to use plain VS Code on
 * the product repo — no `coord`, no Node, no new git obligations — while
 * another drives agents against the same remote. So the default install leaves
 * the product's tracked tree byte-for-byte unchanged, and every constraint
 * lands in agent clones or under `coord-runtime`.
 */

type ReviewedInstall = {
  origin: string | null;
  saved: CoordinatorConfig | null;
  declared: WorkspaceDeclaration | null;
  decision: CoordinatorConfig["dependencyInstall"];
};

export type InstallOptions = {
  installRoot: string;
  productRoot: string;
  coordRoot: string;
  agents: readonly string[];
  profile: string;
  cloneRoot?: string;
  declarePath?: string;
  checkSettings?: CheckSettings;
  reviewedInstall?: ReviewedInstall;
  agentSettings?: AgentSettingChoices;
  replaceCheckSettings?: boolean;
  origin?: string;
  baseBranch?: string;
  writeProduct: boolean;
  vendor: boolean;
  bootstrap: boolean;
  dryRun: boolean;
  log: Logger;
  now?: string;
  /**
   * Owner override for the completion mailbox root. Defaults to the sibling of
   * the runtime directory; a nested or shared runtime that does not share that parent
   * has to state one, or two products would drop receipts in the same tree.
   */
  completesRoot?: string;
  /** Test/embedding override for user-global vendor settings; null skips them. */
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  ownerUi?: OwnerUiKind;
  terminalProfiles?: boolean;
  terminalProfileHost?: TerminalProfileHost | null;
  /**
   * GitHub account for this workspace's git and gh operations. Omitted keeps
   * the account the existing workspace config already selects, if any.
   */
  githubAccount?: string;
  githubProfile?: GitHubProfile;
  /** Test-only override for Copilot's external temporary directory parent. */
  copilotTempBase?: string;
};

export type InstallResult = {
  configPath: string;
  changes: string[];
  clones: string[];
};

/** Package version from installRoot/package.json (pre-1.0: 0.0.N, advanced by CI on merge to main). */
export const packageVersion = (installRoot: string): string => {
  const parsed = JSON.parse(readFileSync(join(installRoot, "package.json"), "utf8")) as { version?: string };
  return parsed.version ?? "0.0.0";
};

const bootstrapOwnsInstallRoot = (installRoot: string): boolean => {
  const gitDirectory = git(installRoot, "rev-parse", "--absolute-git-dir");
  if (gitDirectory.exitCode !== 0) return false;
  const metadata = join(gitDirectory.stdout.trim(), "coord-bootstrap.json");
  if (!existsSync(metadata)) return false;
  try {
    const parsed = JSON.parse(readFileSync(metadata, "utf8")) as { version?: unknown; ownsInstallRoot?: unknown };
    return parsed.version === 1 && parsed.ownsInstallRoot === true;
  } catch {
    return false;
  }
};

const existingRealpath = (path: string): string => {
  const resolved = resolve(path);
  return existsSync(resolved) ? realpathSync(resolved) : resolved;
};

export type InstallDeletionContext = {
  force: boolean;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

/**
 * Last line of defence before `rmSync` of a coordination checkout.
 *
 * Tests use this repository as `installRoot`. A bootstrap-owned live install
 * (`.git/coord-bootstrap.json`) would otherwise make `--delete-coordination`
 * delete the tree vitest is running in. `--force` is the dirty-clone override
 * and must not be that escape hatch; `COORD_ALLOW_DELETE_INSTALL=1` is.
 */
export const assertInstallDeletionAllowed = (installRoot: string, context: InstallDeletionContext): void => {
  const root = existingRealpath(installRoot);
  const env = context.env ?? process.env;
  if (env.VITEST !== undefined && env.COORD_ALLOW_DELETE_INSTALL !== "1") {
    throw new Error(
      `Refusing --delete-coordination: a test run (VITEST is set) must not delete the coordination install at ${root}. ` +
        "Install/uninstall tests must use a disposable fixture, not the tree under test. Nothing has been changed."
    );
  }
  const cwd = existingRealpath(context.cwd ?? process.cwd());
  if (!context.force && isPathInside(root, cwd)) {
    throw new Error(
      `Refusing --delete-coordination: the current working directory ${cwd} is inside the coordination install ${root}. ` +
        "cd elsewhere, or re-run with --force if deleting this install is intentional. Nothing has been changed."
    );
  }
};

export const readDeclaration = (path: string): WorkspaceDeclaration => {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Cannot parse --declare ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = workspaceDeclarationSchema.safeParse(value);
  if (!result.success) throw new Error(`Invalid --declare ${path}: ${result.error.message}`);
  return result.data;
};

/**
 * Every agent id must pass the coordinator's own schema, be unique, and have a
 * launcher this package knows how to write — all before it participates in a
 * path or any other effect.
 */
const validateAgentIds = (agents: readonly string[], installRoot: string): string[] => {
  if (agents.length === 0) throw new Error("--agents requires at least one agent id.");
  const seen = new Set<string>();
  for (const agent of agents) {
    const parsed = agentIdSchema.safeParse(agent);
    if (!parsed.success) {
      throw new Error(
        `'${agent}' is not a valid agent id. Agent ids are lowercase letters, digits, and hyphens, starting with a letter.`
      );
    }
    if (seen.has(agentSeat(agent))) {
      throw new Error(`--agents lists '${agent}' more than once${isGrokSeat(agent) ? " (cursor and grok name one participant)" : ""}.`);
    }
    seen.add(agentSeat(agent));
  }
  const library = join(installRoot, "scripts", "lib", "launcher.sh");
  for (const agent of agents) {
    const known = spawnSync("bash", ["-c", '. "$1"; launcher_command "$2" >/dev/null', "_", library, agent], {
      encoding: "utf8"
    });
    if ((known.status ?? 1) !== 0) {
      throw new Error(
        `No launch command is defined for agent '${agent}'. Add one to launcher_command() in ${library} before installing it.`
      );
    }
  }
  return [...agents];
};

/**
 * Where each participant lives. An upgraded workspace keeps the id, clone and
 * launcher its Cursor participant already has, because branches, votes and
 * journals carry that spelling. Only new Grok participants are named `grok`.
 */
const resolveAgentSeats = (input: {
  agents: readonly string[]; project: string; cloneRoot: string; origin: string;
  previous: CoordinatorConfig | null; configPath: string; log: Logger;
}): AgentSeat[] => input.agents.map((requested) => {
  const fresh = (id: string): AgentSeat =>
    ({ id, clone: agentCloneDirectory(input.cloneRoot, input.project, id), launcher: `start-${id}.sh` });
  if (!isGrokSeat(requested)) return fresh(requested);
  const saved = input.previous?.agents.find((agent) => isGrokSeat(agent.id));
  let seat: AgentSeat;
  if (saved) seat = { id: saved.id, clone: resolve(dirname(input.configPath), saved.root), launcher: saved.launcher };
  else {
    const isProductClone = ({ clone }: AgentSeat): boolean => {
      if (!existsSync(clone) || worktreeRoot(clone) !== realpathSync(clone)) return false;
      const remote = localConfigGet(clone, "remote.origin.url");
      return remote !== null && sameRemote(remote, input.origin);
    };
    const legacy = fresh("cursor"), current = fresh("grok");
    if (isProductClone(legacy) && isProductClone(current)) {
      throw new Error(`Both ${legacy.clone} and ${current.clone} are clones of this product, but cursor and grok name one participant. ` +
        "Move aside the clone you do not want coord to use, then retry.");
    }
    seat = isProductClone(legacy) ? legacy : current;
  }
  if (existsSync(seat.clone)) {
    const identity = localConfigGet(seat.clone, "consensus.agentId");
    if (identity !== null && identity !== seat.id) {
      throw new Error(`${seat.clone} belongs to agent '${identity}', not '${seat.id}'. Move it aside or restore its identity, then retry.`);
    }
    const binding = localConfigGet(seat.clone, WORKSPACE_CONFIG_KEY);
    if (binding !== null && existsSync(binding) && realpathSync(binding) !== (existsSync(input.configPath) ? realpathSync(input.configPath) : input.configPath)) {
      throw new Error(`${seat.clone} is registered to another workspace (${binding}). Uninstall it there first, or choose another --clone-root.`);
    }
  }
  if (seat.id !== requested) input.log(`Keeping agent id '${seat.id}' for ${seat.clone}; it runs Grok Build.\n`);
  return seat;
});

export class SavedConfigError extends Error {
  override readonly name = "SavedConfigError";
  constructor(readonly configPath: string, message: string) {
    super(message);
  }
}

export const readPreviousConfig = (configPath: string): CoordinatorConfig | null => {
  if (!existsSync(configPath)) return null;
  try {
    return readConfig(configPath);
  } catch (error) {
    throw new SavedConfigError(configPath, error instanceof Error ? error.message : String(error));
  }
};

const requireWorktree = (path: string, description: string): string => {
  const root = worktreeRoot(path);
  if (root === null) throw new Error(`${description} ${path} is not a git worktree.`);
  return root;
};

const bootstrapCoordination = (installRoot: string, options: EffectOptions): void => {
  for (const argv of [
    ["pnpm", "install", "--frozen-lockfile"],
    ["pnpm", "build"]
  ]) {
    const [command, ...args] = argv;
    options.changes.push(`${argv.join(" ")} in ${installRoot}`);
    if (options.dryRun) {
      options.log(`would run ${argv.join(" ")} in ${installRoot}\n`);
      continue;
    }
    options.log(`running ${argv.join(" ")} in ${installRoot}\n`);
    const result = spawnSync(command as string, args, {
      cwd: installRoot,
      stdio: "inherit",
      env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` }
    });
    if ((result.status ?? 1) !== 0) throw new Error(`Bootstrap step '${argv.join(" ")}' failed in ${installRoot}.`);
  }
};

/** Describe the merged policy, including partial declarations, without recording a mutation. */
export const logProjectPolicy = (
  config: CoordinatorConfig,
  declared: WorkspaceDeclaration | null,
  options: EffectOptions,
  selected: boolean
): void => {
  const source = (field: keyof WorkspaceDeclaration): string => declared?.[field] === undefined ? "inferred" : "declared";
  const commands = (checks: CoordinatorConfig["checks"] | undefined): string => checks === undefined
    ? "not configured"
    : checks.length === 0 ? "none" : checks.map((check) => `${check.name} ${JSON.stringify(check.argv)}`).join("; ");
  const lines = [
    `${options.dryRun ? "Proposed" : "Effective"} verification policy:`,
    `  toolchain (${source("toolchain")}): ${config.toolchain ?? "unspecified"}`,
    `  local precommit (${source("verify")}): ${commands(config.verify?.precommit)}`,
    `  local prepush (${source("verify")}): ${commands(config.verify?.prepush)}`,
    `  finalization (${source("checks")}): ${commands(config.checks)}`,
    `  critical prefixes (${source("workflowCriticalPrefixes")}): ${JSON.stringify(config.workflowCriticalPrefixes)}`,
    `  critical files (${source("workflowCriticalFiles")}): ${JSON.stringify(config.workflowCriticalFiles)}`
  ];
  if (config.postComplete?.length) lines.push(`  Owner commands after completion: ${commands(config.postComplete)}`);
  if (config.verify === undefined) lines.push("  Local hooks block product changes until verify is declared.");
  if (config.documentation !== undefined) {
    const docs = config.documentation;
    lines.push(`  documentation-only (${source("documentation")}): ${JSON.stringify(docs.paths)}`,
      `    precommit: ${commands(docs.verify.precommit)}; prepush: ${commands(docs.verify.prepush)}; finalization: ${commands(docs.checks)}`);
  }
  if (config.verification?.mode === "coordinator") {
    lines.push("  During an active coordinated issue, coordinated hooks replace local hooks:",
      `    coordinated precommit (declared): ${commands(config.verification.coordinated?.precommit)}`,
      `    coordinated prepush (declared): ${commands(config.verification.coordinated?.prepush)}`,
      `    candidate checks (declared): ${commands(config.verification.candidate?.checks)}`);
  }
  const decision = config.dependencyInstall;
  const installSource = declared?.dependencyInstall !== undefined ? "declared" : selected ? "selected" :
    decision === undefined ? "unanswered" : "saved";
  lines.push(`  Dependencies (${installSource}): ${decision ? JSON.stringify(decision) : "product dependencies are not installed"}`);
  if (decision && config.checks.length && !config.checks.some((check) => check.installCwd)) {
    lines.push("  Keeping the existing final install command.");
  }
  lines.push("  Doctor checks executable availability. Build and test commands run at their configured gates.");
  const effectiveCommands = [...(config.verify?.precommit ?? []), ...(config.verify?.prepush ?? []), ...config.checks];
  if (effectiveCommands.some((check) => check.argv[0] === "pytest")) {
    lines.push("  pytest must be on PATH (activate your prepared environment); no tests collected is a failure.");
  }
  if (effectiveCommands.some((check) => check.argv[0] === "flutter")) {
    lines.push("  Flutter commands require the Flutter SDK and prepared product dependencies.");
    const analyze = effectiveCommands.filter((check) => check.argv[0] === "flutter" && check.argv[1] === "analyze");
    // Keep the shared explanation accurate when a declaration makes one stage stricter.
    if (analyze.length > 0 && analyze.every((check) => check.argv.includes("--no-fatal-infos"))) {
      lines.push(analyze.every((check) => check.argv.includes("--no-fatal-warnings"))
        ? "  --no-fatal-infos --no-fatal-warnings leave only analyzer errors fatal; warnings and informational diagnostics do not block."
        : "  --no-fatal-infos leaves analyzer warnings and errors fatal; informational diagnostics do not block.");
    }
  }
  lines.push("  Use --declare <file.json> to override policy fields; keep that declaration for reinstalls.");
  options.log(`${lines.join("\n")}\n`);
};

// The first issue creates the mirror. Re-onboarding also repairs worktrees
// registered before the workspace had a verified author.
const configureExistingMirrorAuthor = (workspace: WorkspaceLocation, profile: GitHubProfile | undefined, effects: EffectOptions): void => {
  const mirror = join(workspace.workspaceRoot, "mirror.git");
  if (!existsSync(mirror)) return;
  assertNoSymlink(workspace.coordRoot, join(mirror, "config"));
  if (!profile && !localConfigGet(mirror, AUTHOR_RECEIPT_KEY)) return;
  if (git(mirror, "--git-dir", mirror, "rev-parse", "--is-bare-repository").stdout.trim() !== "true") {
    throw new Error(`Expected a bare coordinator mirror at ${mirror}.`);
  }
  configureGitAuthor(mirror, profile, effects);
};

export const install = (options: InstallOptions): InstallResult => {
  const effects = effectOptions(options.log, options.dryRun);
  const installRoot = requireWorktree(resolve(options.installRoot), "The coordination install root");
  const productRoot = requireWorktree(resolve(options.productRoot), "The product");
  const project = productName(productRoot);
  const cloneRoot = resolve(options.cloneRoot ?? dirname(productRoot));

  // Identifiers become filesystem paths, so they are validated before anything
  // derives a path from them. Deferring to the config schema at step 6 meant a
  // traversal id had already produced a real clone outside the clone root, with
  // no workspace config left behind for uninstall to find it by.
  const requestedAgents = validateAgentIds(options.agents, installRoot);

  // ---- step 0: optional bootstrap of the coordination install itself -------
  if (options.bootstrap) bootstrapCoordination(installRoot, effects);

  // ---- step 1: preflight and containment ----------------------------------
  assertContainment({ productRoot, coordRoot: resolve(options.coordRoot), cloneRoot });
  const origin = options.origin ?? localConfigGet(productRoot, "remote.origin.url");
  if (origin === null || origin === "") {
    throw new Error(
      `The product ${productRoot} has no 'origin' remote. Agents publish evidence to a shared remote; add one or pass --origin.`
    );
  }
  // A malformed flat config is not permission to create a replacement nested workspace.
  readPreviousConfig(flatConfigPath(resolve(options.coordRoot)));
  const workspace = selectWorkspaceLocation(resolve(options.coordRoot), project);
  // A saved clone can live outside the default clone root, so containment
  // must check the directories this install will actually wire.
  const previous = readPreviousConfig(workspace.configPath);
  if (!options.dryRun && options.agentSettings && JSON.stringify(options.agentSettings.reviewed) !== JSON.stringify(previous?.agents ?? null)) {
    throw new Error("Agent settings changed during onboarding. Run onboarding again to review them.");
  }
  const seats = resolveAgentSeats({ agents: requestedAgents, project, cloneRoot, origin, previous,
    configPath: workspace.configPath, log: options.log });
  const agents = seats.map((seat) => seat.id);
  const coordRoot = resolveSafeCoordRoot({
    coordRoot: resolve(options.coordRoot),
    agentRoots: seats.map((seat) => seat.clone),
    create: !options.dryRun
  });
  // Resolved before any clone is wired: an unsafe mailbox must fail the install
  // rather than be discovered when the first agent cannot publish its SHA.
  const completesRoot = resolveSafeCompletesRoot({
    // Sibling of the *outer* root either way, so the mailbox never lands inside
    // the runtime tree. Flat gets the bare sibling (the documented topology);
    // nested adds its project, because several products share one outer root.
    completesRoot:
      options.completesRoot ??
      defaultCompletesRoot(coordRoot, workspace.layout === "nested" ? project : undefined),
    coordRoot,
    agentRoots: seats.map((seat) => seat.clone),
    create: !options.dryRun
  });
  // Two flat runtimes under one parent derive the same mailbox; nothing in the
  // path distinguishes them. Refuse here, where --completes-root is still an
  // option, rather than letting both products write one receipt file.
  assertMailboxClaim({
    completesRoot,
    configPath: workspace.configPath,
    write: !options.dryRun
  });

  // Before any clone is created or fetched: the clone must already authenticate
  // as the selected account, and an origin the helper cannot cover is refused.
  const githubAccount = options.githubAccount ?? previous?.github?.account ?? null;
  let githubProfile = options.githubProfile;
  if (githubAccount !== null) {
    const parsedAccount = githubLoginSchema.safeParse(githubAccount);
    if (!parsedAccount.success) throw new Error(`Invalid GitHub account '${githubAccount}': ${parsedAccount.error.issues[0]?.message ?? "invalid"}.`);
    requireHttpsGitHubOrigin(githubAccount, origin);
    if (!githubProfile && previous?.github?.account.toLowerCase() === githubAccount.toLowerCase()) {
      githubProfile = previous.github.profile;
    }
    if (!githubProfile && !options.dryRun) githubProfile = resolveInstallProfile(githubAccount, productRoot);
  } else if (githubProfile) {
    throw new Error("A GitHub author profile requires a selected GitHub account.");
  }
  const baseBranch = options.baseBranch ?? "main";
  const validBranch = git(productRoot, "check-ref-format", "--branch", baseBranch);
  if (validBranch.exitCode !== 0 || validBranch.stdout.trim() !== baseBranch) {
    throw new Error(`Invalid shared branch '${baseBranch}'; pass a literal branch name with --base-branch.`);
  }
  if (git(productRoot, "rev-parse", "--verify", `refs/heads/${baseBranch}^{commit}`).exitCode !== 0 &&
      git(productRoot, "rev-parse", "--verify", `refs/remotes/origin/${baseBranch}^{commit}`).exitCode !== 0) {
    throw new Error(
      `The product ${productRoot} has neither a local '${baseBranch}' branch nor an origin/${baseBranch} tracking commit. ` +
        `Fetch origin's ${baseBranch} branch into refs/remotes/origin/${baseBranch}, or pass --base-branch <branch>.`
    );
  }

  const cliEntry = join(installRoot, "dist", "main.js");
  if (!existsSync(cliEntry) && !options.dryRun) {
    throw new Error(
      `The coordination install at ${installRoot} is not built: ${cliEntry} is missing.\n` +
        "  The hooks resolve declared verification through this entry point, so an unbuilt install would fail every commit.\n" +
        "  Fix: run `pnpm build` in the install root, or re-run with --bootstrap-coordination."
    );
  }

  const configPath = workspace.configPath;
  const proposal = proposeProjectPolicy(productRoot);
  const explicit = options.declarePath === undefined ? null : readDeclaration(options.declarePath);
  const reviewed = options.reviewedInstall;
  if (reviewed && (reviewed.origin !== origin || JSON.stringify(reviewed.declared) !== JSON.stringify(explicit) ||
      JSON.stringify(reviewed.saved) !== JSON.stringify(previous))) {
    throw new Error("Project settings changed during onboarding. Run onboarding again to review them.");
  }
  const { verify, checks } = options.checkSettings ?? resolveProjectChecks(productRoot, explicit, previous);
  const declared = { ...explicit, verify, checks,
    ...(reviewed?.decision !== undefined && { dependencyInstall: reviewed.decision }) };
  const mode: HookMode = options.vendor ? "vendor" : "shim";
  const sourceCommit = installSourceCommit(installRoot);
  const version = packageVersion(installRoot);
  const canonicalDigest = canonicalSourceDigest(installRoot);
  const bootstrapOwned = bootstrapOwnsInstallRoot(installRoot);

  // ---- step 1b: build the config BEFORE any effect -------------------------
  // Every declaration, schema, and launcher failure is knowable now. Building
  // this after the clone loop meant an undeclarable product left a fully wired
  // agent clone behind and no workspace config to uninstall it with.
  const stamp: InstallStamp = {
    installRoot,
    cliEntry,
    version,
    commit: sourceCommit,
    canonicalDigest,
    installedAt: options.now ?? new Date().toISOString(),
    productRoot,
    cloneRoot,
    vendored: options.vendor,
    bootstrapped: options.bootstrap || bootstrapOwned,
    // Running build commands inside a checkout the operator already had is not
    // ownership of it. Only bootstrap's versioned .git metadata proves that
    // bootstrap created this checkout and may authorize later deletion.
    ownsInstallRoot: bootstrapOwned,
    wroteProductIgnore: options.writeProduct,
    wroteAgentsMd: false,
    completesRoot
  };
  // Invalid saved policies fail before replacement; reinstall preserves owner settings.
  const config = buildWorkspaceConfig(
    {
      project,
      origin,
      baseBranch,
      agents,
      seats,
      profile: options.profile,
      cloneRoot,
      workspaceDir: workspace.workspaceRoot,
      declared,
      saved: previous,
      agentSettings: options.agentSettings,
      log: effects.log,
      replaceCheckSettings: options.replaceCheckSettings,
      ownerUi: options.ownerUi,
      proposal,
      completesRoot,
      githubAccount,
      githubProfile
    },
    stamp
  );

  const ui = resolveOwnerUi(config.ownerUi, config.ownerUi === undefined && options.terminalProfileHost ? "terminal" : undefined);
  effects.log(`Owner UI: ${ui.kind}\n`);
  if (ui.kind === "xterm") effects.log(xtermReport(workspace.workspaceRoot, !options.dryRun) + "\n");
  logProjectPolicy(config, explicit, effects, reviewed?.decision !== undefined);
  effects.log(`Build and test settings (${options.checkSettings ? "selected" : explicit ? "declared" : previous ? "saved" : "detected"}): ${configPath}\n`);
  if (config.checks.length === 0 && (config.verify?.precommit.length ?? 0) === 0 && (config.verify?.prepush.length ?? 0) === 0) effects.log(`${NO_CHECKS}\n`);

  if (githubProfile || githubAccount === null) configureExistingMirrorAuthor(workspace, githubProfile, effects);

  // ---- steps 2-5: per-agent clone wiring ----------------------------------
  const clones: string[] = [];
  for (const { id: agent, clone, launcher: launcherName } of seats) {
    clones.push(clone);
    ensureAgentClone({ productRoot, origin, clone, baseBranch, options: effects, githubAccount, cliEntry });
    if (!existsSync(clone)) {
      // Dry run against a workspace that does not exist yet: the remaining
      // per-clone steps have nothing to inspect, and guessing would report
      // changes the real run might not make.
      effects.log(`would then wire launcher, exclude, identity, and hooks in ${clone}\n`);
      continue;
    }
    // Nothing below stages, commits or changes a key another step reads, so one
    // reading of the config and of the tracked files serves the whole clone.
    const local = readLocalConfig(clone);
    const tracked = trackedLookup(clone);
    writeAgentLauncher({
      installRoot,
      clone,
      agent,
      launcher: launcherName,
      label: agentLabel(agent),
      baseBranch,
      options: effects,
      tracked
    });
    if (isGrokSeat(agent)) {
      effects.log(`Selecting Grok trusts ${clone} when coord starts an issue there: Grok loads that clone's project hooks and MCP servers. ` +
        "No other folder is trusted.\n");
    }
    writeGitWrapper({ installRoot, clone, options: effects });
    if (agent === "copilot") {
      writeGhWrapper({ installRoot, clone, options: effects });
      writeCopilotBashWrapper({ installRoot, clone, options: effects });
    }
    writeCloneExclude(clone, effects, config.dependencyInstall?.cwd);
    configureCloneIdentity(
      clone,
      {
        agent,
        label: agentLabel(agent),
        baseBranch,
        remoteName: "origin",
        installRoot: options.vendor ? null : installRoot,
        cliEntry,
        workspaceConfig: configPath,
        completesRoot,
        githubAccount,
        githubProfile
      },
      effects,
      local
    );
    const lifecycle = syncAgentLifecycleHooks({ clone, agent, cliEntry, options: effects, tracked });
    syncAgentTrust({
      agent, productRoot, clone,
      home: options.home, env: options.env, options: effects
    });
    if (agent === "claude" && !lifecycle.tracked) {
      const launcher = config.agents.find((candidate) => candidate.id === agent)?.launcher;
      syncClaudeStatusLine({
        clone, cliEntry, options: effects, tracked,
        home: options.home === undefined ? homedir() : options.home,
        ...(launcher === undefined ? {} : { launcher: join(clone, launcher) })
      });
    }
    const hooks = writeCloneHooks({
      clone,
      installRoot,
      version,
      sourceCommit,
      canonicalDigest,
      mode,
      dryRun: options.dryRun,
      now: options.now,
      location: hookLocation(clone, local)
    });
    if (hooks.clearedHooksPath) {
      effects.changes.push(`clear core.hooksPath in ${clone}`);
      effects.log(
        `${options.dryRun ? "would clear" : "cleared"} core.hooksPath in ${clone}; hooks now live in ${hooks.hooksDir}\n`
      );
    }
    if (hooks.preserved.length > 0) {
      effects.log(
        `preserved pre-existing hooks ${hooks.preserved.join(", ")} in ${hooks.hooksDir}; the shim chains them\n`
      );
    }
    if (hooks.repairedMode.length > 0) {
      effects.changes.push(`restore the execute bit on ${hooks.repairedMode.join(", ")} in ${clone}`);
      effects.log(
        `${options.dryRun ? "would restore" : "restored"} the execute bit on ${hooks.repairedMode.join(", ")}; git ignores a hook without it\n`
      );
    }
    if (hooks.written.length > 0) {
      effects.changes.push(`write hooks ${hooks.written.join(", ")} in ${clone}`);
      effects.log(`${options.dryRun ? "would write" : "wrote"} ${mode} hooks ${hooks.written.join(", ")} in ${hooks.hooksDir}\n`);
    } else if (hooks.repairedMode.length === 0) {
      effects.log(`hooks already current in ${hooks.hooksDir}\n`);
    }
  }

  // When re-installing omits a previously configured Copilot seat, unwire only
  // that deselected Copilot clone if it still belongs to this workspace.
  if (previous !== null && !agents.includes("copilot")) {
    const removedCopilot = previous.agents.find((entry) => entry.id === "copilot");
    if (removedCopilot !== undefined) {
      const removedClone = resolve(dirname(configPath), removedCopilot.root);
      if (existsSync(removedClone) && worktreeRoot(removedClone) !== null) {
        const binding = localConfigGet(removedClone, WORKSPACE_CONFIG_KEY);
        const matchesWorkspace = binding !== null &&
          (resolve(binding) === resolve(configPath) ||
            (existsSync(binding) && existsSync(configPath) && realpathSync(binding) === realpathSync(configPath)));
        if (matchesWorkspace) {
          const kept: string[] = [];
          unwireAgentClone({
            agent: removedCopilot,
            clone: removedClone,
            deleteClones: false,
            dryRun: options.dryRun,
            home: options.home,
            env: options.env,
            copilotTempBase: options.copilotTempBase,
            effects,
            tracked: trackedLookup(removedClone),
            kept
          });
          for (const message of kept) options.log(`kept: ${message}\n`);
        }
      }
    }
  }

  const lifecycleHome = options.home === undefined ? homedir() : options.home;
  if (agents.includes("antigravity") && lifecycleHome !== null) {
    syncAntigravityStatusLine({ home: lifecycleHome, cliEntry, options: effects });
  }

  // ---- optional, opt-in: tracked changes in the product --------------------
  if (options.writeProduct) {
    const ignorePath = join(productRoot, ".gitignore");
    const outcome = writeManagedIgnoreFile(ignorePath, DEFAULT_CLONE_IGNORES, { dryRun: options.dryRun });
    if (outcome.changed) {
      effects.changes.push(`update ${ignorePath}`);
      effects.log(`${options.dryRun ? "would update" : "updated"} ${ignorePath}\n`);
    }
    stamp.wroteAgentsMd = writeProductAgentsProtocol(productRoot, installRoot, config, effects);
    if (options.vendor) {
      const written = vendorIntoProductTree({ productRoot, installRoot, dryRun: options.dryRun });
      if (written.length > 0) {
        effects.changes.push(`vendor hook bodies into ${productRoot}`);
        effects.log(`${options.dryRun ? "would vendor" : "vendored"} ${written.join(", ")} into the product tree\n`);
      }
    }
  }

  // ---- step 6: emit the workspace config under coord-runtime ------------------
  if (!stamp.wroteAgentsMd && previous?.coordination?.productRoot === productRoot &&
      previous.project === config.project && previous.baseBranch === config.baseBranch &&
      previous.toolchain === config.toolchain && previous.coordination.installRoot === installRoot) {
    stamp.wroteAgentsMd = ownsProductInstructions(previous);
  }
  // Retain the original timestamp only when the whole installation is unchanged.
  config.coordination = previous?.coordination !== undefined &&
    JSON.stringify({ ...previous.coordination, installedAt: "" }) === JSON.stringify({ ...stamp, installedAt: "" })
      ? previous.coordination : stamp;
  writeWorkspaceConfig(workspace, config, effects, { previous, replaceAdopted: options.replaceCheckSettings });
  prepareDependencies(config.dependencyInstall, seats.map(({ id, clone }) => ({ agent: id, clone })), effects);
  if (ui.kind === "terminal" && options.terminalProfiles !== false) {
    const { terminalProfileHost: host = defaultTerminalProfileHost() } = options;
    if (host) syncTerminalProfiles({ host, config, installRoot, options: effects });
  }

  // ---- step 7: next steps, never run for the operator ----------------------
  options.log(
    [
      "",
      `Installed ${project} for agents: ${agents.join(", ")}.`,
      `  workspace config : ${configPath}`,
      `  hook delivery    : ${mode}${options.vendor ? " (copies stamped at " + sourceCommit.slice(0, 12) + ")" : ""}`,
      `  product tree     : ${options.writeProduct ? "opt-in tracked changes written" : "untouched (git status unchanged)"}`,
      "",
      "Next steps — coord does not start anything for you:",
      `  coord doctor --coord-runtime ${coordRoot} --product ${productRoot}`,
      `  coord manual --product ${productRoot}`,
      `  coord start <issue> --config ${configPath} --coord-runtime ${workspace.workspaceRoot}`,
      `  COORD_ISSUE=<issue> coord run --coord-runtime ${workspace.workspaceRoot}`,
      ""
    ].join("\n")
  );

  return { configPath, changes: effects.changes, clones };
};

// ------------------------------------------------------------- uninstall ----

export type UninstallOptions = {
  terminalBackend?: Pick<TerminalBackend, "detachAllOwnerUiSync">;
  productRoot?: string;
  coordRoot: string;
  project?: string;
  deleteClones: boolean;
  wipeRuntime: boolean;
  deleteCoordination: boolean;
  force: boolean;
  dryRun: boolean;
  log: Logger;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  home?: string | null;
  /** Test-only override for Copilot's external temporary directory parent. */
  copilotTempBase?: string;
};

export type UninstallResult = { changes: string[]; kept: string[] };

const otherWorkspaceConfigs = (coordRoot: string, selectedConfig: string): string[] => {
  const paths: string[] = [];
  const flat = flatConfigPath(coordRoot);
  if (existsSync(flat) && resolve(flat) !== resolve(selectedConfig)) paths.push(flat);
  const workspaces = join(resolve(coordRoot), "workspaces");
  if (existsSync(workspaces)) {
    for (const entry of readdirSync(workspaces, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = join(workspaces, entry.name, "config.json");
      if (existsSync(candidate) && resolve(candidate) !== resolve(selectedConfig)) paths.push(candidate);
    }
  }
  return paths;
};

const flatRuntimeTargets = (coordRoot: string): string[] => {
  if (!existsSync(coordRoot)) return [];
  return readdirSync(coordRoot)
    .filter((entry) => entry === "coordinators" || entry === "mirror.git" || entry === "owner-ui" || /^issue-[1-9][0-9]*$/.test(entry))
    .map((entry) => join(coordRoot, entry));
};

// A crash may leave unredeemed launch files behind. Without --wipe-runtime
// leave unrelated files, symlinks and any new daemon or startup alone.
const removeStoppedViewer = (workspaceRoot: string, effects: EffectOptions) => {
  const dir = join(workspaceRoot, "owner-ui");
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return;
  const entries = readdirSync(dir, { withFileTypes: true });
  if (entries.some(entry => entry.name === "daemon.json" || entry.name === "start.lock")) return;
  const launches = entries.filter(entry => entry.isFile() && /^launch-[a-f0-9]{64}\.html$/.test(entry.name));
  if (!launches.length && entries.length) return;
  effects.changes.push(`clean up browser launches in ${dir}`);
  effects.log(`${effects.dryRun ? "would clean up" : "cleaning up"} browser launches in ${dir}\n`);
  if (effects.dryRun) return;
  for (const entry of launches) rmSync(join(dir, entry.name), { force: true });
  if (launches.length === entries.length) rmdirSync(dir);
};

/**
 * Conservative by default: clear the wiring coordination added, and nothing
 * else. Clones, runtime state, and the coordination checkout survive unless the
 * operator names them, because a workspace under uninstall is far more often
 * being repaired than being abandoned.
 */
export const uninstall = (options: UninstallOptions): UninstallResult => {
  const effects = effectOptions(options.log, options.dryRun);
  const coordRoot = resolve(options.coordRoot);
  const project = options.project ?? (options.productRoot === undefined ? undefined : productName(resolve(options.productRoot)));
  if (project === undefined) throw new Error("uninstall requires --product or --project.");

  const workspace = resolveWorkspaceLocation(coordRoot, project);
  if (workspace === null) {
    throw new Error(`No installed workspace for '${project}' under ${coordRoot}. Nothing to uninstall.`);
  }
  const wipeOuter = options.wipeRuntime && otherWorkspaceConfigs(coordRoot, workspace.configPath).length === 0;
  const guard = options.dryRun ? undefined : claimWorkspace({
    runtimeRoot: workspace.workspaceRoot, configPath: workspace.configPath, config: readConfig(workspace.configPath)
  }, null, "uninstall", { wipeOuter });
  let result;
  try { result = uninstallClaimed(options, workspace, coordRoot, effects, wipeOuter); }
  finally { guard?.release(); }

  // The claim itself occupies the workspace until release. Remove only an
  // empty nested directory, even if a new claimant arrives concurrently.
  if (guard && !options.wipeRuntime && workspace.layout === "nested") {
    try { rmdirSync(workspace.workspaceRoot); }
    catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  return result;
};

/** Remove only coord-added wiring from one agent clone, preserving owner edits and the clone itself. */
const unwireAgentClone = (input: {
  agent: CoordinatorConfig["agents"][number];
  clone: string;
  deleteClones: boolean;
  dryRun: boolean;
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  copilotTempBase?: string;
  effects: EffectOptions;
  tracked: ReturnType<typeof trackedLookup>;
  kept: string[];
}): void => {
  const { agent, clone, deleteClones, dryRun, effects, tracked, kept } = input;
  if (!deleteClones) {
    const hooks = removeAgentLifecycleHooks({ clone, agent: agent.id, options: effects, tracked });
    const tee = agent.id === "claude" && !hooks.tracked ? removeClaudeStatusLine({ clone, options: effects, tracked }) : null;
    const trackedFile = hooks.tracked ?? tee?.tracked;
    if (trackedFile) kept.push(`${clone}: Git tracks ${trackedFile}, so it was left in place`);
    else if (hooks.redirected) kept.push(`${hooks.redirected} is reached through a symbolic link and was left in place`);
    else if (tee?.kept) kept.push(`${clone}: the Claude status line was changed after installation and was left in place`);
  }
  const trust = removeAgentTrust({ agent: agent.id, clone, home: input.home, env: input.env, options: effects });
  if (trust.kept) kept.push(trust.kept);
  const removal = removeCloneHooks(clone, { dryRun });
  if (removal.removed.length > 0) {
    effects.changes.push(`remove hooks ${removal.removed.join(", ")} from ${clone}`);
    effects.log(`${dryRun ? "would remove" : "removed"} hooks ${removal.removed.join(", ")} from ${clone}\n`);
  }
  if (removal.restored.length > 0) {
    effects.changes.push(`restore pre-existing hooks ${removal.restored.join(", ")} in ${clone}`);
    effects.log(
      `${dryRun ? "would restore" : "restored"} the pre-existing hooks ${removal.restored.join(", ")} in ${clone}\n`
    );
  }
  for (const file of removal.kept) {
    kept.push(`${clone}: ${file} was edited after installation and was left in place`);
  }
  const local = readLocalConfig(clone);
  const wiring = deleteClones ? { ...effects, discarding: true } : effects;
  clearCloneIdentity(clone, wiring, local);
  clearCloneGitHubCredential(clone, wiring, local);
  clearCloneExclude(clone, effects);
  if (agent.id === "copilot") {
    const tempRemoval = removeCopilotTempDir({
      clone,
      baseDir: input.copilotTempBase,
      options: wiring,
      tracked
    });
    kept.push(...tempRemoval.kept);
  }
  if (!deleteClones) {
    const profile = isGrokSeat(agent.id) ? removeGrokProfile(clone, effects, tracked) : null;
    if (profile) kept.push(`${profile} is tracked, edited or unverifiable and was left in place`);
    const receipt = removeDependencyReceipt(clone, effects);
    if (receipt) kept.push(`${receipt} is not a verifiable coordination receipt and was left in place`);
    if (agent.id === "copilot") {
      const ghShim = removeGhWrapper(clone, effects, tracked);
      if (ghShim) kept.push(`${ghShim} is tracked, edited or unverifiable and was left in place`);
      const bashShim = removeCopilotBashWrapper(clone, effects, tracked);
      if (bashShim) kept.push(`${bashShim} is tracked, edited or unverifiable and was left in place`);
      const macProfile = removeCopilotMacSandboxProfile(clone, effects, tracked);
      if (macProfile) kept.push(`${macProfile} is tracked, edited or unverifiable and was left in place`);
      if (!dryRun) {
        for (const dir of [join(clone, ".coord", "tmp"), join(clone, ".coord")]) {
          try { rmdirSync(dir); } catch { /* leave non-empty directories alone */ }
        }
      }
    }
    const shim = removeGitWrapper(clone, effects, tracked);
    if (shim) kept.push(`${shim} is tracked, edited or unverifiable and was left in place`);
  }
  const launcher = join(clone, agent.launcher);
  if (isGrokSeat(agent.id) && existsSync(launcher) &&
      (tracked(launcher) || grokLauncherKind(readFileSync(launcher, "utf8")) === "custom")) {
    kept.push(`${launcher} is tracked or not generated by coord and was left in place`);
  } else if (agent.id === "copilot" && lstatSync(launcher, { throwIfNoEntry: false })) {
    const stat = lstatSync(launcher);
    if (tracked(launcher) || !stat.isFile() || !isUneditedCopilotLauncher(readFileSync(launcher, "utf8"))) {
      kept.push(`${launcher} is tracked, edited, or not generated by coord and was left in place`);
    } else {
      effects.changes.push(`remove ${launcher}`);
      if (!dryRun) rmSync(launcher);
      effects.log(`${dryRun ? "would remove" : "removed"} ${launcher}\n`);
    }
  } else if (existsSync(launcher)) {
    effects.changes.push(`remove ${launcher}`);
    if (!dryRun) rmSync(launcher);
    effects.log(`${dryRun ? "would remove" : "removed"} ${launcher}\n`);
  }
};

function uninstallClaimed(options: UninstallOptions, workspace: NonNullable<ReturnType<typeof resolveWorkspaceLocation>>,
  coordRoot: string, effects: ReturnType<typeof effectOptions>, wipeOuter: boolean): UninstallResult {
  const configPath = workspace.configPath;
  const config = readConfig(configPath);
  const stamp = config.coordination;
  const kept: string[] = [];
  const clonePaths = config.agents.map((agent) => ({ agent, clone: resolve(dirname(configPath), agent.root) }));

  // ---- preflight: every refusal is decided before anything is mutated ------
  // Checking dirtiness inside the deletion loop meant a refusal arrived after
  // every clone had already been unwired and an earlier one deleted, leaving a
  // half-destroyed workspace and an error suggesting --force.
  if (options.deleteClones && !options.force) {
    const dirty = clonePaths.filter(({ clone }) => cloneIsDirty(clone)).map(({ clone }) => clone);
    if (dirty.length > 0) {
      throw new Error(
        `Refusing to delete ${dirty.join(", ")}: uncommitted changes are present. ` +
          "Commit or stash them, or re-run with --force to DISCARD them. Nothing has been changed."
      );
    }
  }
  if (options.deleteCoordination && stamp?.ownsInstallRoot !== true) {
    throw new Error(
      `Refusing --delete-coordination: this workspace did not create the coordination checkout at ` +
        `${stamp?.installRoot ?? "<unknown>"}, so removing it would delete something installed independently. ` +
        "Running bootstrap commands inside an existing checkout is not ownership of it. Nothing has been changed."
    );
  }
  if (options.deleteCoordination && stamp !== undefined) {
    assertInstallDeletionAllowed(stamp.installRoot, {
      force: options.force,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env })
    });
  }
  if (options.wipeRuntime && workspace.layout === "flat" && !options.force) {
    const others = otherWorkspaceConfigs(coordRoot, configPath);
    if (others.length > 0) {
      throw new Error(
        `Refusing --wipe-runtime: ${coordRoot} also holds ${others.length} other workspace(s), whose state would be destroyed. ` +
          "Re-run with --force only if wiping the shared runtime is intentional. Nothing has been changed."
      );
    }
  }

  // Verify every retained clone before unwiring any. Whole-clone deletion
  // uses the existing dirty-work preflight and needs no per-file cleanup.
  const lookups = new Map(clonePaths.map(({ clone }) => [clone, trackedLookup(clone)]));
  if (!options.deleteClones) {
    for (const { clone } of clonePaths) if (existsSync(clone)) lookups.get(clone)!();
  }
  if (!options.wipeRuntime && config.github?.profile) configureExistingMirrorAuthor(workspace, undefined, effects);
  for (const { agent, clone } of clonePaths) {
    if (!existsSync(clone)) continue;
    unwireAgentClone({
      agent,
      clone,
      deleteClones: options.deleteClones,
      dryRun: options.dryRun,
      home: options.home,
      env: options.env,
      copilotTempBase: options.copilotTempBase,
      effects,
      tracked: lookups.get(clone)!,
      kept
    });
  }

  const lifecycleHome = options.home === undefined ? homedir() : options.home;
  if (config.agents.some((agent) => agent.id === "antigravity") && lifecycleHome !== null) {
    const statusLine = removeAntigravityStatusLine({ home: lifecycleHome, options: effects });
    if (statusLine.kept) kept.push("Antigravity status line was edited after installation and was left in place");
  }

  if (stamp?.wroteProductIgnore === true && existsSync(join(stamp.productRoot, ".gitignore"))) {
    const outcome = clearManagedIgnoreFile(join(stamp.productRoot, ".gitignore"), { dryRun: options.dryRun });
    if (outcome.changed) {
      effects.changes.push(`remove the managed block from ${outcome.path}`);
      effects.log(`${options.dryRun ? "would remove" : "removed"} the managed block from ${outcome.path}\n`);
    }
  } else if (stamp !== undefined) {
    effects.log(`product .gitignore was not written by coordination; leaving ${stamp.productRoot} alone\n`);
  }

  if (stamp !== undefined && existsSync(stamp.productRoot)) {
    if (!options.dryRun) clearOwnerWorkspace(stamp.productRoot, configPath);
    effects.changes.push(`clear owner workspace locator in ${stamp.productRoot}`);
    effects.log(`${options.dryRun ? "would clear" : "cleared"} owner workspace locator in ${stamp.productRoot}\n`);
  }

  if (stamp?.wroteAgentsMd || stamp?.wroteProductIgnore) {
    const path = join(stamp.productRoot, "AGENTS.md");
    if (ownsProductInstructions(config)) {
      effects.changes.push(`remove ${path}`);
      if (!options.dryRun) rmSync(path);
      effects.log(`${options.dryRun ? "would remove" : "removed"} ${path}\n`);
    } else if (existsSync(path)) {
      kept.push(`${path} is tracked, edited or not owned by coordination and was left in place`);
    }
  }

  if (options.deleteClones) {
    for (const { clone } of clonePaths) {
      if (!existsSync(clone)) continue;
      effects.changes.push(`delete clone ${clone}`);
      if (!options.dryRun) rmSync(clone, { recursive: true, force: true });
      effects.log(`${options.dryRun ? "would delete" : "deleted"} clone ${clone}\n`);
    }
  }

  // Tear down owner windows and sessions before deleting config (need agent ids).
  {
    const terminalGroup = workspaceTerminalGroup(workspace.workspaceRoot);
    const ui = (options.terminalBackend ?? defaultTerminalBackend).detachAllOwnerUiSync({
      agentIds: config.agents.map((agent) => agent.id),
      namespace: workspace.layout === "nested" ? terminalGroup : null,
      terminalGroup,
      root: workspace.workspaceRoot, settings: resolveOwnerUi(config.ownerUi),
      issues: listIssueNumbersInWorkspace(workspace.workspaceRoot),
      includeManual: true,
      dryRun: options.dryRun,
      log: effects.log
    });
    if (ui.killedSessions.length > 0 || ui.closedTerminalTitles.length > 0) {
      effects.changes.push(
        `detach owner UI (${ui.killedSessions.length} session(s), ${ui.closedTerminalTitles.length} Terminal title(s))`
      );
    }
  }

  // Remove the selected config, not the surrounding flat runtime. A nested
  // workspace directory is removed only when that makes it empty.
  if (!options.wipeRuntime) removeStoppedViewer(workspace.workspaceRoot, effects);
  effects.changes.push(`delete workspace config ${configPath}`);
  if (!options.dryRun) rmSync(configPath, { force: true });
  effects.log(`${options.dryRun ? "would delete" : "deleted"} workspace config ${configPath}\n`);
  if (options.wipeRuntime) {
    // A new sibling can narrow the wipe. A disappearing sibling must never
    // expand it beyond the roots claimed before teardown.
    const exclusive = wipeOuter && otherWorkspaceConfigs(coordRoot, configPath).length === 0;
    // The mailbox is a separate tree, so it needs its own target. A receipt left
    // behind after a wipe is read as completion intent by whatever reuses that
    // issue number next. Only wipe it when this product is the last claim on the
    // runtime: a shared root means a sibling workspace still owns its receipts.
    const mailbox = config.completesRoot ?? stamp?.completesRoot ?? defaultCompletesRoot(coordRoot);
    const targets =
      exclusive
        ? [coordRoot, mailbox]
        : workspace.layout === "flat"
          ? flatRuntimeTargets(coordRoot)
          : [workspace.workspaceRoot];
    for (const target of targets) {
      if (!existsSync(target)) continue;
      effects.changes.push(`wipe ${target}`);
      if (!options.dryRun) rmSync(target, { recursive: true, force: true });
      effects.log(`${options.dryRun ? "would wipe" : "wiped"} ${target}\n`);
    }
  }

  if (options.deleteCoordination && stamp !== undefined) {
    assertInstallDeletionAllowed(stamp.installRoot, {
      force: options.force,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env })
    });
    effects.changes.push(`delete coordination install ${stamp.installRoot}`);
    if (!options.dryRun) rmSync(stamp.installRoot, { recursive: true, force: true });
    effects.log(`${options.dryRun ? "would delete" : "deleted"} coordination install ${stamp.installRoot}\n`);
  }

  for (const message of kept) options.log(`kept: ${message}\n`);
  return { changes: effects.changes, kept };
}

/**
 * The roster `coord onboard` uses when no agents are named; an explicit list is exact.
 * The first entry is the agent `--profile solo` runs.
 */
export const DEFAULT_AGENTS = ["codex", "claude", "grok", "antigravity", "muse"] as const;

export type OnboardOptions = {
  installRoot: string;
  productRoot: string;
  ownerUi?: OwnerUiKind;
  terminalProfiles?: boolean;
  terminalProfileHost?: TerminalProfileHost | null;
  coordRoot?: string;
  /** Owner override for the completion mailbox root; see InstallOptions. */
  completesRoot?: string;
  cloneRoot?: string;
  declarePath?: string;
  checkSettings?: CheckSettings;
  reviewedInstall?: ReviewedInstall;
  agentSettings?: AgentSettingChoices;
  replaceCheckSettings?: boolean;
  agents?: readonly string[];
  profile?: string;
  log: Logger;
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  githubAccount?: string;
  githubProfile?: GitHubProfile;
  baseBranch?: string;
  /** Live Copilot readiness findings from `coord onboard`; omitted fails closed for Copilot rosters. */
  copilotFindings?: DoctorFinding[];
  /** Test-only override for Copilot's external temporary directory parent. */
  copilotTempBase?: string;
};

export type OnboardResult = { install: InstallResult; doctor: DoctorReport };

/** The runtime this product is already registered to, or null on first onboarding. */
const registeredCoordRoot = (productRoot: string): string | null => {
  if (localConfigGet(productRoot, OWNER_WORKSPACE_CONFIG_KEY) === null) return null;
  try {
    return resolveWorkspaceFromProduct(productRoot).coordRoot;
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} ` +
        "Pass --coord-runtime to choose the runtime for this onboarding explicitly."
    );
  }
};

/**
 * The runtime onboard (no coordRoot) or install (coordRoot) would use for this
 * product, and the GitHub account its existing workspace config selects.
 * Install carries that account forward, so callers verify it before any
 * effect; onboard callers pass the root back to avoid resolving it twice.
 */
export const savedGitHubAccount = (productRoot: string, coordRoot?: string) => {
  const product = requireWorktree(resolve(productRoot), "The product");
  const root = resolve(coordRoot ?? registeredCoordRoot(product) ?? join(dirname(product), "coord-runtime"));
  const config = readPreviousConfig(selectWorkspaceLocation(root, productName(product)).configPath);
  return {
    productRoot: product,
    coordRoot: root,
    config,
    account: config?.github?.account ?? null
  };
};

export const onboard = (options: OnboardOptions): OnboardResult => {
  const productRoot = requireWorktree(resolve(options.productRoot), "The product");
  const parent = dirname(productRoot);
  // An explicit runtime wins; otherwise re-onboarding refreshes the registered
  // one instead of silently re-pointing the owner and clones at a new default.
  const coordRoot = resolve(options.coordRoot ?? registeredCoordRoot(productRoot) ?? join(parent, "coord-runtime"));
  const effectiveAgents = options.agents ?? DEFAULT_AGENTS;
  const installed = install({
    installRoot: options.installRoot,
    productRoot,
    ...(options.baseBranch === undefined ? {} : { baseBranch: options.baseBranch }),
    coordRoot,
    ...(options.completesRoot === undefined ? {} : { completesRoot: resolve(options.completesRoot) }),
    cloneRoot: resolve(options.cloneRoot ?? parent),
    ...(options.declarePath === undefined ? {} : { declarePath: resolve(options.declarePath) }),
    checkSettings: options.checkSettings,
    reviewedInstall: options.reviewedInstall,
    agentSettings: options.agentSettings,
    replaceCheckSettings: options.replaceCheckSettings,
    agents: effectiveAgents,
    profile: options.profile ?? "consensus",
    writeProduct: false,
    vendor: false,
    bootstrap: false,
    dryRun: false,
    log: options.log,
    ownerUi: options.ownerUi,
    terminalProfiles: options.terminalProfiles,
    terminalProfileHost: options.terminalProfileHost,
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.env === undefined ? {} : { env: options.env }),
    githubProfile: options.githubProfile,
    ...(options.githubAccount === undefined ? {} : { githubAccount: options.githubAccount }),
    ...(options.copilotTempBase === undefined ? {} : { copilotTempBase: options.copilotTempBase })
  });
  const copilotFindings: DoctorFinding[] | undefined = !effectiveAgents.includes("copilot")
    ? options.copilotFindings
    : options.copilotFindings ?? [
        {
          class: "toolchain",
          code: DOCTOR_CODES.toolchain,
          subject: "copilot",
          message: "Copilot access was not checked during onboarding.",
          remediation: "Run `coord onboard` so Copilot sign-in and model access are verified before registration."
        }
      ];
  const report = doctor({
    coordRoot, productRoot, home: options.home,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(copilotFindings === undefined ? {} : { copilotFindings }),
    terminalProfileHost: options.terminalProfiles === false ? null : options.terminalProfileHost
  });
  if (report.exitCode === 0) {
    recordOwnerWorkspace(productRoot, installed.configPath);
    options.log(
      [
        "",
        `Onboarded ${productRoot}.`,
        "Start owner-driven manual work or create a GitHub issue from this product:",
        `  cd ${productRoot}`,
        "  coord manual",
        '  gh issue create --title "…" --body "…"',
        "  coord <issue>",
        ""
      ].join("\n")
    );
  }
  return { install: installed, doctor: report };
};
