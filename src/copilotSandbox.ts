import { dirname, resolve } from "node:path";
import { inspectAgentLifecycleHooks, inspectCopilotHookConflicts } from "./agentHookSync.js";
import { coordCliEntry } from "./githubAuth.js";
import { localConfigGet, trackedLookup, type TrackedLookup } from "./gitExec.js";
import { CLI_ENTRY_KEY, INSTALL_ROOT_KEY } from "./hookPolicy.js";
import type { IssueRuntimePaths } from "./paths.js";
import {
  assertManagedCopilotBashWrapper,
  assertManagedCopilotLauncher,
  assertManagedCopilotMacSandboxProfile,
  assertManagedGhWrapper,
  assertManagedGitWrapper,
  checkCopilotSandboxHost
} from "./setupWorkspace.js";
import { containmentPolicy } from "./shellGuard.js";
import type { AgentConfig } from "./state.js";

/**
 * Fail closed when any conflicting repository Claude/Copilot hook source is
 * present. Shared by manual launch and automated launch readiness checks so
 * Copilot never loads product Claude hooks alongside coord's hooks.
 */
export const assertCopilotHookExclusivity = (clone: string, tracked: TrackedLookup = trackedLookup(clone)): void => {
  const canonicalClone = resolve(clone);
  const conflict = inspectCopilotHookConflicts(canonicalClone, tracked);
  if (conflict !== null) {
    throw new Error(
      `Copilot was not started for ${canonicalClone}: conflicting hook source ${conflict.path} (${conflict.reason}). ` +
        "Remove or disable conflicting repository hooks, then re-run coord install."
    );
  }
};

/**
 * Fail-closed readiness check shared by `coord start`, `restoreTerminals()`,
 * and `coord copilot-launch`. Verifies hook exclusivity, managed enforcement
 * files, and the host OS child-process sandbox.
 */
export const assertCopilotLaunchReady = (input: {
  paths?: IssueRuntimePaths;
  agent: Pick<AgentConfig, "id" | "root" | "launcher">;
  cliEntry?: string;
  installRoot?: string;
  baseBranch?: string;
  env?: NodeJS.ProcessEnv;
  osPlatform?: NodeJS.Platform;
}): void => {
  const clone = resolve(input.agent.root);
  const tracked = trackedLookup(clone);
  const cliEntry = input.cliEntry ?? localConfigGet(clone, CLI_ENTRY_KEY) ?? coordCliEntry();
  const installRoot = input.installRoot ?? localConfigGet(clone, INSTALL_ROOT_KEY) ?? dirname(dirname(resolve(cliEntry)));
  const baseBranch = input.baseBranch ?? localConfigGet(clone, "consensus.sharedBranch") ?? "main";
  const repair = "Repair the clone with coord install, then retry.";

  assertCopilotHookExclusivity(clone, tracked);
  const guard = inspectAgentLifecycleHooks({ clone, agent: input.agent.id, cliEntry, tracked });
  if (guard.kind === "tracked") {
    throw new Error(
      `Git tracks ${guard.path}, so coord cannot install Copilot's native guard and will not start Copilot here. ` +
        "Remove it from Git, then run coord install."
    );
  }
  if (guard.kind === "conflict") {
    throw new Error(`Copilot was not started for ${clone}: ${guard.reason} Remove the conflicting hooks, then run coord install.`);
  }
  if (guard.kind !== "current" || containmentPolicy(clone, input.agent.id, tracked) === null) {
    throw new Error(`Copilot's native hooks or Git guard are missing, disabled, or changed in ${clone}. ${repair}`);
  }
  assertManagedCopilotLauncher({ installRoot, clone, launcher: input.agent.launcher, baseBranch, tracked });
  assertManagedGitWrapper(installRoot, clone, tracked);
  assertManagedGhWrapper(installRoot, clone, tracked);
  assertManagedCopilotBashWrapper(installRoot, clone, tracked);
  assertManagedCopilotMacSandboxProfile(clone, tracked);
  checkCopilotSandboxHost(input.env, input.osPlatform);
};
