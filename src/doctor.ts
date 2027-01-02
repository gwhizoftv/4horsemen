import { missingNodePins } from "./verificationEnvironment.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { git, readLocalConfig, trackedLookup, worktreeRoot } from "./gitExec.js";
import { canonicalSourceDigest, hookLocation, inspectCloneHooks, readHookManifest } from "./hookSync.js";
import { CLI_ENTRY_KEY, INSTALL_ROOT_KEY, resolveHookBinding, resolvesExecutable, unresolvableCommands, WORKSPACE_CONFIG_KEY } from "./hookPolicy.js";
import { inspectCopilotAuth } from "./agentTrust.js";
import type { SandboxProcessProbe } from "./processIdentity.js";
import { githubRepositoryFromOrigin } from "./githubIssue.js";
import {
  assertManagedCopilotBashWrapper,
  assertManagedCopilotLauncher,
  assertManagedCopilotMacSandboxProfile,
  assertManagedGhWrapper,
  assertManagedGitWrapper,
  checkCopilotSandboxHost,
  COPILOT_BASH_WRAPPER_RELATIVE_PATH,
  COPILOT_SANDBOX_PROFILE_RELATIVE_PATH,
  GH_WRAPPER_RELATIVE_PATH,
  GIT_WRAPPER_RELATIVE_PATH,
  grokLauncherKind,
  hasTerminalDeliveryAdapter,
  launcherSupportsStartSettings,
  postCompleteCwd,
  postCompleteProductRoot,
  productName
} from "./setupWorkspace.js";
import { isGrokSeat, readConfig, type CoordinatorConfig, type StartState } from "./state.js";
import { resolveWorkspaceLocation } from "./workspace.js";
import { inspectAgentLifecycleHooks, trackedHookWarning } from "./agentHookSync.js";
import { inspectClaudeStatusLine } from "./claudeStatusLine.js";
import { resolveOwnerUi } from "./state.js";
import { xtermReport } from "./xtermOwnerUi.js";
import { defaultTerminalProfileHost, missingTerminalProfiles, type TerminalProfileHost } from "./terminalProfiles.js";

/**
 * `coord doctor` — say exactly which part of an install is wrong.
 *
 * Each class of drift gets its own exit code, so an operator (or a CI job) can
 * act on the answer without parsing prose. The process exits with the lowest
 * code among the findings and prints all of them: a missing install root
 * usually explains the hook findings underneath it, so it should be the code
 * that surfaces.
 */

export const DOCTOR_CODES = {
  installRoot: 10,
  hooks: 11,
  vendorStamp: 12,
  launcher: 13,
  identity: 14,
  startCompatibility: 15,
  toolchain: 16,
  installDrift: 17,
  verifyUndeclared: 18,
  cloneMissing: 19,
  lifecycleHooks: 20,
  resourceTelemetry: 22,
  gitShim: 23
} as const;

export type DoctorClass = keyof typeof DOCTOR_CODES;

export type DoctorFinding = {
  class: DoctorClass;
  code: number;
  subject: string;
  message: string;
  remediation: string;
};

export type DoctorReport = {
  viewer?: string;
  configPath: string;
  findings: DoctorFinding[];
  warnings: string[];
  exitCode: number;
};

const finding = (
  klass: DoctorClass,
  subject: string,
  message: string,
  remediation: string
): DoctorFinding => ({ class: klass, code: DOCTOR_CODES[klass], subject, message, remediation });

const isExecutable = (path: string): boolean => {
  try {
    return (statSync(path).mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

const cloneOf = (configPath: string, root: string): string => resolve(dirname(configPath), root);

const checkInstallRoot = (config: CoordinatorConfig): DoctorFinding[] => {
  const stamp = config.coordination;
  if (stamp === undefined) {
    return [
      finding(
        "installRoot",
        config.project,
        "The workspace config carries no install stamp, so what it runs against is unknown.",
        "Re-run coord install for this product."
      )
    ];
  }
  const findings: DoctorFinding[] = [];
  if (!existsSync(stamp.installRoot)) {
    findings.push(
      finding(
        "installRoot",
        stamp.installRoot,
        "The recorded coordination install root does not exist.",
        "Restore the checkout, or re-run coord install with the current --coord-runtime and product."
      )
    );
    return findings;
  }
  if (!existsSync(join(stamp.installRoot, "githooks"))) {
    findings.push(
      finding(
        "installRoot",
        stamp.installRoot,
        "The install root has no githooks/ directory, so every shim in every agent clone will block.",
        "Point the install at a complete coordination checkout and re-run coord install."
      )
    );
  }
  if (!existsSync(stamp.cliEntry)) {
    findings.push(
      finding(
        "installRoot",
        stamp.cliEntry,
        "The recorded CLI entry point is missing, so hooks cannot resolve declared verification.",
        "Run pnpm build in the install root."
      )
    );
  }
  const head = git(stamp.installRoot, "rev-parse", "--verify", "HEAD^{commit}");
  if (head.exitCode === 0 && head.stdout.trim() !== stamp.commit) {
    findings.push(
      finding(
        "installDrift",
        stamp.installRoot,
        `The install root is at ${head.stdout.trim().slice(0, 12)} but this workspace was installed against ${stamp.commit.slice(0, 12)}.`,
        "Re-run coord install to adopt the upgrade deliberately, or check out the recorded commit."
      )
    );
  }
  return findings;
};

const checkClone = (input: {
  config: CoordinatorConfig;
  configPath: string;
  agent: CoordinatorConfig["agents"][number];
  installDigest: string | null;
  home: string | null;
  warnings: string[];
}): DoctorFinding[] => {
  const findings: DoctorFinding[] = [];
  const clone = cloneOf(input.configPath, input.agent.root);
  const stamp = input.config.coordination;

  if (!existsSync(clone)) {
    findings.push(
      finding("cloneMissing", clone, `Agent clone for '${input.agent.id}' is missing.`, "Re-run coord install to recreate it.")
    );
    return findings;
  }

  // Everything below runs git against the clone. A directory that lost its
  // .git is precisely the broken install doctor exists to name, so it is
  // classified here rather than escaping as a raw git error and exit 2.
  if (worktreeRoot(clone) === null) {
    findings.push(
      finding(
        "cloneMissing",
        clone,
        "The agent clone path exists but is not a git worktree, so nothing about its wiring can be verified.",
        "Restore or remove the directory, then re-run coord install."
      )
    );
    return findings;
  }

  const local = readLocalConfig(clone);
  const identity = local.get("consensus.agentId");
  if (identity === null) {
    findings.push(
      finding(
        "identity",
        clone,
        `consensus.agentId is unset, but this clone is configured as agent '${input.agent.id}'.`,
        "Re-run coord install; hooks fail closed until identity is recorded."
      )
    );
  } else if (identity !== input.agent.id) {
    findings.push(
      finding(
        "identity",
        clone,
        `consensus.agentId is '${identity}' but the config assigns this root to '${input.agent.id}'.`,
        "Two clones are crossed. Fix the config or re-run coord install with the intended layout."
      )
    );
  }
  if (local.get("consensus.agentLabel") === null) {
    findings.push(
      finding("identity", clone, "consensus.agentLabel is unset, so the commit-message prefix is unresolved.", "Re-run coord install.")
    );
  }
  // A vendored clone deliberately has no install root: its hook bodies are
  // copies, and a set key would give post-merge two candidate templates.
  const location = hookLocation(clone, local);
  const manifest = readHookManifest(clone, location.hooksDir);
  const vendored = manifest.kind === "ok" && manifest.manifest.mode === "vendor";
  const requiredKeys = vendored ? [CLI_ENTRY_KEY, WORKSPACE_CONFIG_KEY] : [INSTALL_ROOT_KEY, CLI_ENTRY_KEY, WORKSPACE_CONFIG_KEY];
  for (const key of requiredKeys) {
    if (local.get(key) === null) {
      findings.push(finding("installRoot", clone, `${key} is unset in this agent clone.`, "Re-run coord install."));
    }
  }
  // Presence is not agreement. A clone whose installRoot was redirected at an
  // older checkout passed every other check while executing different hook
  // bodies than the workspace believes it runs.
  if (stamp !== undefined && !vendored) {
    for (const [key, expected] of [
      [INSTALL_ROOT_KEY, stamp.installRoot],
      [CLI_ENTRY_KEY, stamp.cliEntry]
    ] as const) {
      const actual = local.get(key);
      if (actual !== null && actual !== expected) {
        findings.push(
          finding(
            "installDrift",
            clone,
            `${key} is '${actual}' but this workspace was installed against '${expected}'.`,
            "Re-run coord install so every clone resolves the same hook bodies."
          )
        );
      }
    }
  }
  if (local.get(WORKSPACE_CONFIG_KEY) !== input.configPath) {
    findings.push(
      finding(
        "startCompatibility",
        clone,
        `${WORKSPACE_CONFIG_KEY} does not point at ${input.configPath}, so hooks and coord start would read different policy.`,
        "Re-run coord install with this --coord-runtime."
      )
    );
  }

  let tee: ReturnType<typeof inspectClaudeStatusLine> | undefined;
  if (stamp !== undefined) {
    const drift = inspectCloneHooks({
      clone,
      installRoot: stamp.installRoot,
      installCommit: stamp.commit,
      location,
      ...(input.installDigest === null ? {} : { canonicalDigest: input.installDigest })
    });
    if (drift.kind === "absent") {
      findings.push(
        finding("hooks", clone, "This agent clone has no coordination hooks, so its commits are ungated.", "Re-run coord install.")
      );
    } else if (drift.kind === "unmanaged") {
      findings.push(
        finding(
          "hooks",
          clone,
          "Hook files exist but no coordination manifest does, so what runs here is unknown.",
          "Inspect .git/hooks by hand, then re-run coord install."
        )
      );
    } else if (drift.kind === "missing") {
      findings.push(
        finding("hooks", clone, `Installed hooks are missing: ${drift.files.join(", ")}.`, "Re-run coord install.")
      );
    } else if (drift.kind === "modified") {
      findings.push(
        finding(
          "hooks",
          clone,
          `Installed hooks were edited after installation: ${drift.files.join(", ")}.`,
          "Edit the bodies in the coordination install instead, then re-run coord install."
        )
      );
    } else if (drift.kind === "shadowed") {
      findings.push(
        finding(
          "hooks",
          clone,
          `core.hooksPath is set to '${drift.hooksPath}', which shadows the installed hooks in .git/hooks.`,
          "Unset it: git -C <clone> config --local --unset core.hooksPath, or re-run coord install."
        )
      );
    } else if (drift.kind === "not-executable") {
      findings.push(
        finding(
          "hooks",
          clone,
          `Installed hooks are not executable: ${drift.files.join(", ")}. Git skips a hook without its execute bit and reports nothing.`,
          "Re-run coord install to restore the mode."
        )
      );
    } else if (drift.kind === "invalid-manifest") {
      findings.push(
        finding(
          "hooks",
          clone,
          `The coordination hook manifest is unreadable or names paths it may not (${drift.reason}).`,
          "Re-run coord install to rewrite it; uninstall will not act on a manifest it cannot validate."
        )
      );
    } else if (drift.kind === "install-modified") {
      findings.push(
        finding(
          "installDrift",
          stamp.installRoot,
          "The canonical hook sources in the install root differ from the bytes this workspace was installed against, with no new commit.",
          "Commit or revert the change in the install root, then re-run coord install."
        )
      );
    } else if (drift.kind === "stale-vendor") {
      findings.push(
        finding(
          "vendorStamp",
          clone,
          `Vendored hook bodies were copied at ${drift.recordedCommit.slice(0, 12)} but the install is at ${drift.installCommit.slice(0, 12)}.`,
          "Re-run coord install --vendor to refresh the copies."
        )
      );
    }

    const shim = join(clone, GIT_WRAPPER_RELATIVE_PATH);
    if (!isExecutable(shim)) findings.push(finding("gitShim", shim,
      "Coordinator Git shim is missing or not executable; the native guard also needs it for policy checks.",
      "Re-run coord install. Runtime coverage must be measured in the actual agent tool; see coord status."));
    let lifecycle: ReturnType<typeof inspectAgentLifecycleHooks>;
    const tracked = trackedLookup(clone);
    try {
      lifecycle = inspectAgentLifecycleHooks({ clone, agent: input.agent.id, cliEntry: stamp.cliEntry, tracked });
      if (input.agent.id === "claude" && lifecycle.kind !== "tracked") {
        tee = inspectClaudeStatusLine({
          clone, home: input.home, cliEntry: stamp.cliEntry, launcher: join(clone, input.agent.launcher), tracked
        });
      }
    } catch (error) {
      findings.push(finding("cloneMissing", clone,
        `Cannot inspect tracked files for '${input.agent.id}': ${error instanceof Error ? error.message : String(error)}`,
        "Repair the clone's Git metadata and rerun coord doctor."));
      return findings;
    }
    if (lifecycle.kind === "tracked" && isGrokSeat(input.agent.id)) {
      findings.push(finding("lifecycleHooks", clone, `Git tracks ${lifecycle.path}, so coord cannot install Grok's Git guard and will not start Grok here.`,
        "Remove that file from the product, then re-run coord install."));
    } else if (lifecycle.kind === "tracked" && input.agent.id === "copilot") {
      findings.push(finding("lifecycleHooks", lifecycle.path, `Git tracks ${lifecycle.path}, so coord cannot install Copilot's native guard and will not start Copilot here.`,
        "Remove that file from the product, then re-run coord install."));
    } else if (lifecycle.kind === "conflict") {
      findings.push(finding("lifecycleHooks", lifecycle.path,
        `Conflicting repository hook source prevents Copilot's guard from running exclusively: ${lifecycle.reason}`,
        "Remove or disable the conflicting Claude/Copilot repository hooks, then re-run coord install."));
    } else if (lifecycle.kind === "tracked") {
      input.warnings.push(trackedHookWarning(input.agent.id, lifecycle.path));
    } else if (
      lifecycle.kind === "unsupported" &&
      (input.agent.delivery === "nudge" || input.agent.delivery === "both") &&
      !hasTerminalDeliveryAdapter(input.agent.id)
    ) {
      findings.push(
        finding(
          "lifecycleHooks",
          clone,
          `Agent '${input.agent.id}' has nudge delivery enabled but no supported lifecycle-hook vendor mapping or terminal delivery adapter.`,
          "Use a supported agent id (claude, codex, grok, antigravity, muse, or copilot), or set delivery to pull so automatic nudging is not promised."
        )
      );
    } else if (lifecycle.kind === "missing") {
      findings.push(
        finding(
          "lifecycleHooks",
          lifecycle.path ?? clone,
          "Coordinator CLI lifecycle hooks and shell guard are missing; runtime coverage is unverified (see coord status).",
          "Re-run coord install, then restart this agent CLI so it reloads hooks."
        )
      );
    } else if (lifecycle.kind === "modified") {
      findings.push(
        finding(
          "lifecycleHooks",
          lifecycle.path ?? clone,
          "Coordinator CLI lifecycle hooks or shell guard differ from installed definitions; runtime coverage requires a new actual-tool probe (see coord status).",
          "Preserve any third-party entries, then re-run coord install to repair only coordinator-managed entries."
        )
      );
    }
    if (input.agent.id === "copilot") {
      try {
        assertManagedGitWrapper(stamp.installRoot, clone, tracked);
      } catch (error) {
        if (isExecutable(shim)) {
          findings.push(finding("gitShim", shim, error instanceof Error ? error.message : String(error), "Re-run coord install."));
        }
      }
      try {
        assertManagedGhWrapper(stamp.installRoot, clone, tracked);
      } catch (error) {
        findings.push(finding("gitShim", join(clone, GH_WRAPPER_RELATIVE_PATH),
          error instanceof Error ? error.message : String(error), "Re-run coord install."));
      }
      try {
        assertManagedCopilotBashWrapper(stamp.installRoot, clone, tracked);
      } catch (error) {
        findings.push(finding("gitShim", join(clone, COPILOT_BASH_WRAPPER_RELATIVE_PATH),
          error instanceof Error ? error.message : String(error), "Re-run coord install."));
      }
      try {
        assertManagedCopilotMacSandboxProfile(clone, tracked);
      } catch (error) {
        findings.push(finding("gitShim", join(clone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH),
          error instanceof Error ? error.message : String(error), "Move the edited profile aside and re-run coord install."));
      }
    }
  }
  // Resource telemetry is read-only here: no probe, no mutation, no owner command or account id printed.
  if (tee) {
    if (tee.kind === "tracked") {
      input.warnings.push(trackedHookWarning(input.agent.id, tee.path, true));
    } else if (tee.kind === "missing") {
      findings.push(finding("resourceTelemetry", tee.path, "The Claude status-line tee is not installed, so quota windows are never observed.", "Re-run coord install."));
    } else if (tee.kind === "modified" || tee.kind === "disabled") {
      findings.push(finding("resourceTelemetry", tee.path, `Claude quota telemetry is ${tee.kind}: ${tee.reason}.`,
        tee.kind === "modified" ? "Re-run coord install to follow the owner's current status line." :
          "Holds keep an unknown reset and owner release; resolve the reported ambiguity to enable telemetry."));
    }
  }
  if (input.agent.codexQuota != null && !existsSync(input.agent.codexQuota.codexHome)) {
    findings.push(finding("resourceTelemetry", clone, "The configured codexQuota home does not exist, so quota reads cannot confirm the bound account.",
      "Point codexQuota.codexHome at the agent's CODEX_HOME, or remove the binding."));
  }

  const launcher = join(clone, input.agent.launcher);
  if (!existsSync(launcher)) {
    findings.push(finding("launcher", launcher, "The agent launcher is missing.", "Re-run coord install."));
  } else if (!isExecutable(launcher)) {
    findings.push(finding("launcher", launcher, "The agent launcher is not executable.", `chmod +x ${launcher}`));
  } else if (isGrokSeat(input.agent.id) && grokLauncherKind(readFileSync(launcher, "utf8")) !== "current") {
    const stale = grokLauncherKind(readFileSync(launcher, "utf8")) === "stale";
    findings.push(stale
      ? finding("launcher", launcher, "The launcher was generated for the retired Cursor CLI and does not start Grok Build.",
        "Re-run coord install, or coord onboard for this repository.")
      : finding("launcher", launcher, "The launcher was not generated by coord, so coord will not start Grok through it.",
        "Move it aside, then re-run coord install."));
  } else if (input.agent.id === "copilot" && stamp !== undefined) {
    try {
      assertManagedCopilotLauncher({
        installRoot: stamp.installRoot,
        clone,
        launcher: input.agent.launcher,
        baseBranch: input.config.baseBranch,
        tracked: trackedLookup(clone)
      });
    } catch (error) {
      findings.push(finding("launcher", launcher, error instanceof Error ? error.message : String(error),
        "Move aside any custom launcher and re-run coord install."));
    }
  } else if (!launcherSupportsStartSettings(input.agent, launcher)) {
    findings.push(finding("launcher", launcher, "The launcher cannot apply the configured starting settings.", "Re-run coord install."));
  }

  return findings;
};

const checkStartCompatibility = (config: CoordinatorConfig, configPath: string): DoctorFinding[] => {
  const findings: DoctorFinding[] = [];
  if (githubRepositoryFromOrigin(config.origin) === null) {
    findings.push(
      finding(
        "startCompatibility",
        configPath,
        `Starting an issue requires a supported github.com origin; ${config.origin} is incompatible.`,
        "Point origin at the GitHub repository whose issues define coordination work."
      )
    );
  }
  return findings;
};

export const inspectStartupAgent = (start: StartState, agent: StartState["agents"][number]): string[] => {
  try {
    const saved = readConfig(start.configPath);
    const config = { ...saved, dependencyInstall: undefined, checks: start.checks ?? saved.checks,
      verify: start.verification?.mode === "coordinator" ? start.verification.coordinated : start.verify ?? saved.verify,
      verification: start.verification, documentation: start.documentation };
    const warnings: string[] = [];
    const findings = [...checkClone({ config, configPath: start.configPath, agent, installDigest: null, home: null, warnings }),
      ...checkDeclarations(config, start.configPath, cloneOf(start.configPath, agent.root))]
      .filter((entry) => entry.class !== "resourceTelemetry")
      .map((entry) => `${entry.message} ${entry.remediation}`);
    if (config.coordination === undefined) findings.push("Installation stamp unavailable; installed hook definitions cannot be verified. Repair the workspace installation.");
    const branch = git(agent.root, "symbolic-ref", "--quiet", "--short", "HEAD");
    const expected = start.branchTemplate.replaceAll("{issue}", String(start.issue)).replaceAll("{agent}", agent.id);
    if (branch.exitCode !== 0 || branch.stdout.trim() !== expected) findings.push(`Expected issue branch ${expected}; let coord prepare this clone rather than switching it manually.`);
    return [...warnings, ...findings];
  } catch (error) {
    return [`Hook installation/wiring could not be inspected: ${error instanceof Error ? error.message : String(error)}. Repair the workspace installation.`];
  }
};

const checkDeclarations = (config: CoordinatorConfig, configPath: string, cwd: string): DoctorFinding[] => {
  const findings: DoctorFinding[] = [];
  if (config.verify === undefined) {
    findings.push(
      finding(
        "verifyUndeclared",
        configPath,
        "No `verify` is declared, so every agent commit in every clone will block.",
        'Declare argument vectors, or opt out explicitly with "verify": { "precommit": [], "prepush": [] }.'
      )
    );
  }
  for (const executable of unresolvableCommands(config, cwd)) {
    findings.push(
      finding(
        "toolchain",
        executable,
        `Declared command '${executable}' is not on PATH, so it would fail at an agent's first commit rather than now.`,
        `Install ${executable}, or change the declaration in ${configPath}.`
      )
    );
  }
  return findings;
};

export type DoctorOptions = {
  env?: NodeJS.ProcessEnv;
  coordRoot: string;
  ownerUi?: "xterm";
  terminalProfileHost?: TerminalProfileHost | null;
  /** Owner home for Claude's user settings layer; tests pass their own. */
  home?: string | null;
  productRoot?: string;
  project?: string;
  /** Pre-computed live Copilot onboarding findings; replaces the offline sign-in check when provided. */
  copilotFindings?: DoctorFinding[];
  /** Test-only override for the sandbox process-identification probe. */
  copilotSandboxProbe?: SandboxProcessProbe;
};

export const doctor = (options: DoctorOptions): DoctorReport => {
  const coordRoot = resolve(options.coordRoot);
  const project = options.project ?? (options.productRoot === undefined ? undefined : productName(resolve(options.productRoot)));
  if (project === undefined) throw new Error("doctor requires --product or --project.");
  const workspace = resolveWorkspaceLocation(coordRoot, project, { acceptUnreadableFlat: true });
  if (workspace === null) {
    throw new Error(`No installed workspace for '${project}' under ${coordRoot}. Run coord onboard or coord install first.`);
  }
  const configPath = workspace.configPath;
  let config: CoordinatorConfig;
  try {
    config = readConfig(configPath);
  } catch (error) {
    // A config `coord start` would refuse is exactly the startCompatibility
    // class. Letting readConfig throw produced a generic exit 2 and no finding.
    const report: DoctorReport = {
      configPath,
      ...(options.ownerUi === "xterm" && { viewer: xtermReport(workspace.workspaceRoot) }),
      warnings: [],
      findings: [
        finding(
          "startCompatibility",
          configPath,
          `The workspace config is not one coord start can read: ${error instanceof Error ? error.message : String(error)}`,
          "Repair the file, or re-run coord install to regenerate it."
        )
      ],
      exitCode: DOCTOR_CODES.startCompatibility
    };
    return report;
  }

  // Recomputed from the install root rather than read from the stamp: the point
  // is to notice when those bytes changed without the stamp changing.
  let installDigest: string | null = null;
  if (config.coordination !== undefined && existsSync(join(config.coordination.installRoot, "githooks"))) {
    try {
      installDigest = canonicalSourceDigest(config.coordination.installRoot);
    } catch {
      installDigest = null;
    }
  }

  const bindings = config.agents.map((agent) => {
    const clone = cloneOf(configPath, agent.root);
    return { clone, binding: resolveHookBinding({ clone, configPath, phase: "precommit" }) };
  });
  const env = { ...(options.env ?? process.env) };
  if (options.home) {
    env.HOME = options.home;
    if (env.NVM_DIR === process.env.NVM_DIR) env.NVM_DIR = join(options.home, ".nvm");
  }
  const checkedPins = new Map<string, boolean>();
  const missingPins = missingNodePins(bindings.map(row => row.clone), env, checkedPins);
  // The declaration probe uses the process environment. The launcher check above
  // has the caller's home and nvm, including pins it successfully selected.
  const probed = new Set(Array.from(checkedPins.keys(), pin => `node (${pin} required by .nvmrc)`));
  if (missingPins.some(pin => !pin.pin)) {
    probed.add("node (regular .nvmrc required)");
    probed.add("node (unreadable project toolchain)");
  }
  const declarations = bindings.some(({ binding }) => binding.bound)
    ? bindings.flatMap(({ clone, binding }) => binding.bound
      ? checkDeclarations({ ...config, ...binding.policy, dependencyInstall: undefined, verify: binding.commands }, configPath, clone)
        .map((entry) => ({ ...entry, message: `Active issue ${binding.issue}: ${entry.message}` }))
      : [])
    : checkDeclarations(config, configPath, bindings.find(({ clone }) => existsSync(clone))?.clone ?? dirname(configPath));

  // Check workspace hooks once per active issue, using the same cwd and PATH as the owner runner.
  const boundPolicies = new Map(bindings.flatMap(({ binding }) =>
    binding.bound && binding.ownerHooks ? [[binding.issue, binding.ownerHooks] as const] : []));
  const hookPolicies = boundPolicies.size ? [...boundPolicies.values()] : [{
    postComplete: config.postComplete, configPath, productRoot: postCompleteProductRoot(config, configPath, options.productRoot ?? process.cwd())
  }];
  const postCompleteFindings = hookPolicies.flatMap(policy => {
    const executables = new Set(policy.postComplete?.map(hook => hook.argv[0]!));
    return [...executables].flatMap(command => {
      const cwd = postCompleteCwd(command, policy.productRoot, policy.configPath);
      if (cwd && resolvesExecutable(command, cwd, process.env)) return [];
      return [finding("toolchain", command, cwd ? `Post-completion executable '${command}' is unavailable from ${cwd}.` :
        `Post-completion executable '${command}' requires the owner checkout.`,
        `Install the executable or correct the owner declaration in ${configPath}.`)];
    });
  });

  const warnings: string[] = [];
  const effectiveHome = options.home === undefined ? homedir() : options.home;
  const copilotSeat = config.agents.find((agent) => agent.id === "copilot");
  const copilotFindings: DoctorFinding[] = [];
  if (copilotSeat !== undefined) {
    if (options.copilotFindings !== undefined) {
      copilotFindings.push(...options.copilotFindings);
    } else {
      const copilotClone = cloneOf(configPath, copilotSeat.root);
      const localBin = effectiveHome === null ? "" : join(resolve(effectiveHome), ".local", "bin");
      const copilotEnv: NodeJS.ProcessEnv = {
        ...env,
        PATH: localBin ? `${localBin}:${env.PATH ?? ""}` : (env.PATH ?? "")
      };
      const hasCopilotCli = resolvesExecutable("copilot", existsSync(copilotClone) ? copilotClone : dirname(configPath), copilotEnv);
      if (!hasCopilotCli) {
        copilotFindings.push(
          finding(
            "toolchain",
            "copilot",
            "GitHub Copilot CLI (`copilot`) was not found on PATH (including ~/.local/bin).",
            "Install GitHub Copilot CLI (https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli), then run `copilot login`."
          )
        );
      } else if (effectiveHome !== null) {
        const auth = inspectCopilotAuth(effectiveHome, env);
        if (auth.status === "missing" || auth.status === "stale") {
          copilotFindings.push(
            finding(
              "toolchain",
              "copilot",
              auth.reason,
              "Run `copilot login` (or set COPILOT_GITHUB_TOKEN) to authenticate GitHub Copilot CLI independently of repo GH_TOKEN."
            )
          );
        } else if (auth.status === "saved-unverified") {
          warnings.push(
            `Copilot CLI login metadata for '${auth.login}' is present in ${auth.configPath}, but OS credential-store token validity is not verified offline.`
          );
        }
      }
    }
    try {
      checkCopilotSandboxHost(env, process.platform, {
        ...(options.copilotSandboxProbe === undefined ? {} : { processProbe: options.copilotSandboxProbe })
      });
    } catch (error) {
      copilotFindings.push(
        finding(
          "toolchain",
          "copilot",
          error instanceof Error ? error.message : String(error),
          process.platform === "darwin"
            ? "Ensure /usr/bin/sandbox-exec and /usr/bin/perl process identification are available and permitted on this macOS host."
            : "Install bubblewrap (bwrap) and verify `bwrap --ro-bind / / --dev /dev --proc /proc -- /bin/true` and /proc process identification succeed."
        )
      );
    }
  }
  const ui = resolveOwnerUi(config.ownerUi, options.ownerUi ??
    (config.ownerUi === undefined && options.terminalProfileHost ? "terminal" : undefined));
  const viewer = ui.kind === "xterm" ? xtermReport(workspace.workspaceRoot) : undefined;
  if (viewer?.startsWith("WARN")) warnings.push(viewer);
  const host = ui.kind === "terminal" ? (options.terminalProfileHost === undefined ? defaultTerminalProfileHost() : options.terminalProfileHost) : null;
  const missing = host && missingTerminalProfiles(host, config);
  if (missing?.length) {
    warnings.push(`Missing Terminal profiles: ${missing.map((name) => JSON.stringify(name)).join(", ")}. ` +
      "Open Terminal and rerun coord onboard or coord install. Recently imported profiles may take a moment to appear.");
  }
  const findings = [
    ...checkInstallRoot(config),
    ...config.agents.flatMap((agent) => checkClone({
      config, configPath, agent, installDigest, warnings, home: effectiveHome
    })),
    ...copilotFindings,
    ...checkStartCompatibility(config, configPath),
    ...missingPins.map(pin => finding("toolchain", pin.path, pin.message, pin.fix)),
    ...declarations.filter(row => !probed.has(row.subject)),
    ...postCompleteFindings
  ];

  const exitCode = findings.length === 0 ? 0 : Math.min(...findings.map((item) => item.code));
  return { configPath, findings, warnings, exitCode, ...(viewer?.startsWith("OK") && { viewer }) };
};

export const renderDoctorReport = (report: DoctorReport): string => {
  if (!report.viewer && !report.warnings.length && report.findings.length === 0) return `coord doctor: ${report.configPath} — no findings.\n`;
  const lines = [`coord doctor: ${report.findings.length} finding(s) for ${report.configPath}`];
  if (report.viewer) lines.push("  " + report.viewer);
  for (const warning of report.warnings) lines.push(`  Warning: ${warning}`);
  for (const item of report.findings) {
    lines.push(`  [${item.code}] ${item.class}: ${item.subject}`);
    lines.push(`        ${item.message}`);
    lines.push(`        fix: ${item.remediation}`);
  }
  lines.push(`exit ${report.exitCode}`);
  return `${lines.join("\n")}\n`;
};
