import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { localConfigGet, trackedLookup, type TrackedLookup } from "./gitExec.js";
import { CLI_ENTRY_KEY, INSTALL_ROOT_KEY } from "./hookPolicy.js";
import { assertNoSymlink, type IssueRuntimePaths } from "./paths.js";
import { atomicWriteJson, isGrokSeat, type AgentConfig } from "./state.js";
import { coordCliEntry, coordNodeCommand } from "./githubAuth.js";
import {
  assertManagedCopilotBashWrapper,
  assertManagedCopilotLauncher,
  assertManagedCopilotMacSandboxProfile,
  assertManagedGhWrapper,
  assertManagedGitWrapper,
  checkCopilotSandboxHost,
  type EffectOptions
} from "./setupWorkspace.js";
import { containmentPolicy } from "./shellGuard.js";
import type { GuardVendor, LifecycleVendor } from "./agentEvent.js";

export const AGENT_LIFECYCLE_HOOK_MARKER = "coord-managed-agent-lifecycle-v1";
const ANTIGRAVITY_HOOK_NAME = "coord-agent-lifecycle";
// Store ownership on the managed hook, using a valid shell assignment rather
// than an extra vendor settings key. Uninstall must preserve an owner's normal.
const CLAUDE_EDITOR_MODE_MARKER = "COORD_CLAUDE_EDITOR_MODE=normal";
const COPILOT_EDITOR_MODE_MARKER = "COORD_COPILOT_EDITOR_MODE=normal";

/** Either id of the Grok seat uses Grok's guard; `cursor` hooks are only ever removed. */
const vendorForAgent = (agent: string): Exclude<GuardVendor, "cursor"> | null =>
  agent === "codex" || agent === "claude" || agent === "antigravity" || agent === "copilot"
    ? agent
    : isGrokSeat(agent)
      ? "grok"
      : null;

const legacyCursorHookPath = (clone: string): string => join(clone, ".cursor", "hooks.json");

export const agentLifecycleHookPath = (clone: string, agent: string): string | null => {
  switch (vendorForAgent(agent)) {
    case "codex":
      return join(clone, ".codex", "hooks.json");
    case "claude":
      return join(clone, ".claude", "settings.local.json");
    case "grok":
      return join(clone, ".grok", "hooks", "coord.json");
    case "antigravity":
      return join(clone, ".agents", "hooks.json");
    case "copilot":
      return join(clone, ".github", "copilot", "settings.local.json");
    default:
      return null;
  }
};

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'"'"'`)}'`;

export const renderAgentLifecycleHookCommand = (
  cliEntry: string,
  clone: string,
  vendor: LifecycleVendor,
  event: string
): string =>
  `COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} ${coordNodeCommand(cliEntry)} ${shellQuote(
    resolve(cliEntry)
  )} agent-event --vendor ${vendor} --clone ${shellQuote(resolve(clone))} --event ${shellQuote(event)}`;

export type JsonObject = Record<string, unknown>;

/** No Node startup for plainly unrelated shell requests. Escaped JSON goes to
 * the decoder too (e.g. g\\u0069t), never to the substring fast path. */
export const renderShellGuardHookCommand = (cliEntry: string, clone: string, vendor: GuardVendor): string => {
  if (vendor === "copilot") {
    return `COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} ${coordNodeCommand(cliEntry)} ${shellQuote(
      resolve(cliEntry)
    )} git-guard --vendor copilot --clone ${shellQuote(resolve(clone))}`;
  }
  const allow = vendor === "cursor" ? '{"permission":"allow"}' : vendor === "antigravity" ? '{"decision":"allow"}' : '';
  const script = `payload=$(cat); case "$payload" in *git*|*\\\\*|*\\'*) printf '%s' "$payload" | ${coordNodeCommand(cliEntry)} ${shellQuote(resolve(cliEntry))} git-guard --vendor ${vendor} --clone ${shellQuote(resolve(clone))} ;; *) ${allow ? `printf '%s\\n' ${shellQuote(allow)}` : ':'} ;; esac`;
  return `COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} /bin/sh -c ${shellQuote(script)}`;
};
export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const hasManagedGuard = (document: unknown, agent: string): boolean => {
  if (!isObject(document)) return false;
  const vendor = vendorForAgent(agent);
  const hooks = agent === "antigravity" ? document[ANTIGRAVITY_HOOK_NAME] : document.hooks;
  if (!isObject(hooks)) return false;
  const managed = (handler: unknown): boolean => {
    const command = commandOf(handler);
    return !!command && command.startsWith(`COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} `) &&
      command.includes(` git-guard --vendor ${vendor} `);
  };
  if (vendor === "copilot") {
    const entries = hooks.preToolUse;
    return Array.isArray(entries) && entries.some(managed);
  }
  const entries = hooks.PreToolUse;
  if (!Array.isArray(entries)) return false;
  return entries.some(entry => isObject(entry) && Array.isArray(entry.hooks) && entry.hooks.some(managed));
};

export const readDocument = (path: string): JsonObject => {
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Cannot install lifecycle hooks into invalid JSON ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(parsed)) throw new Error(`Cannot install lifecycle hooks into non-object JSON ${path}.`);
  return parsed;
};

const hooksObject = (document: JsonObject, path: string): JsonObject => {
  const hooks = document.hooks;
  if (hooks === undefined) return {};
  if (!isObject(hooks)) throw new Error(`Cannot install lifecycle hooks: ${path} has a non-object 'hooks' value.`);
  return hooks;
};

const commandOf = (value: unknown): string | null =>
  isObject(value)
    ? typeof value.bash === "string"
      ? value.bash
      : typeof value.command === "string"
        ? value.command
        : null
    : null;

const ownsCopilotEditorMode = (document: JsonObject, path: string): boolean =>
  eventArray(hooksObject(document, path), "sessionStart", path).some((handler) => {
    const command = commandOf(handler);
    return command?.includes(AGENT_LIFECYCLE_HOOK_MARKER) === true &&
      command.startsWith(`${COPILOT_EDITOR_MODE_MARKER} `);
  });

const ownsClaudeEditorMode = (document: JsonObject, path: string): boolean =>
  eventArray(hooksObject(document, path), "SessionStart", path).some((entry) =>
    isObject(entry) && Array.isArray(entry.hooks) && entry.hooks.some((handler) => {
      const command = commandOf(handler);
      return command?.includes(AGENT_LIFECYCLE_HOOK_MARKER) === true &&
        command.startsWith(`${CLAUDE_EDITOR_MODE_MARKER} `);
    })
  );

/** Remove only marked handlers, retaining owner handlers even in the same matcher group. */
const withoutManagedNestedHandlers = (value: unknown): { value: unknown | null; found: boolean } => {
  if (!isObject(value) || !Array.isArray(value.hooks)) return { value, found: false };
  let found = false;
  const hooks = value.hooks.filter((handler) => {
    const managed = commandOf(handler)?.includes(AGENT_LIFECYCLE_HOOK_MARKER) === true;
    if (managed) found = true;
    return !managed;
  });
  return { value: hooks.length === 0 ? null : { ...value, hooks }, found };
};

const eventArray = (hooks: JsonObject, event: string, path: string): unknown[] => {
  const current = hooks[event];
  if (current === undefined) return [];
  if (!Array.isArray(current)) throw new Error(`Cannot install lifecycle hooks: ${path} hook '${event}' is not an array.`);
  return current;
};

const nestedEvents: Record<"codex" | "claude" | "grok", readonly string[]> = {
  // The guard only: Grok has no lifecycle, token or usage hooks here.
  grok: ["PreToolUse"],
  codex: ["SessionStart", "UserPromptSubmit", "PermissionRequest", "Interrupt", "Stop", "SessionEnd", "PreToolUse", "PostToolUse"],
  claude: ["SessionStart", "UserPromptSubmit", "PermissionRequest", "Interrupt", "Stop", "StopFailure", "SessionEnd", "PreToolUse", "PostToolUse", "PostToolUseFailure"]
};

/** Every event an earlier coord installed for the Cursor CLI, kept for removal on upgrade. */
export const cursorManagedEvents = ["sessionStart", "beforeSubmitPrompt", "stop", "sessionEnd",
  "postToolUse", "postToolUseFailure", "afterAgentResponse", "beforeShellExecution"] as const;
export const copilotManagedEvents = [
  "sessionStart",
  "sessionEnd",
  "userPromptSubmitted",
  "preToolUse",
  "postToolUse",
  "agentStop",
  "errorOccurred",
  "permissionRequest"
] as const;
const antigravityEvents = ["PreInvocation", "PostInvocation", "Stop"] as const;

const plannedDocument = (input: {
  path: string;
  clone: string;
  cliEntry: string;
  vendor: Exclude<GuardVendor, "cursor">;
  existing: JsonObject;
}): JsonObject => {
  if (input.vendor === "copilot") {
    const managesEditorMode = !Object.hasOwn(input.existing, "editorMode") || ownsCopilotEditorMode(input.existing, input.path);
    const hooks = { ...hooksObject(input.existing, input.path) };
    for (const event of copilotManagedEvents) {
      const existing = eventArray(hooks, event, input.path).filter(
        (entry) => !commandOf(entry)?.includes(AGENT_LIFECYCLE_HOOK_MARKER)
      );
      if (event === "preToolUse") {
        hooks[event] = [
          ...existing,
          {
            type: "command",
            bash: renderShellGuardHookCommand(input.cliEntry, input.clone, "copilot"),
            matcher: "bash|powershell",
            timeoutSec: 10
          },
          {
            type: "command",
            bash: renderAgentLifecycleHookCommand(input.cliEntry, input.clone, "copilot", event),
            timeoutSec: 5
          }
        ];
      } else {
        hooks[event] = [
          ...existing,
          {
            type: "command",
            bash: `${managesEditorMode && event === "sessionStart" ? `${COPILOT_EDITOR_MODE_MARKER} ` : ""}${renderAgentLifecycleHookCommand(input.cliEntry, input.clone, "copilot", event)}`,
            timeoutSec: 5
          }
        ];
      }
    }
    return {
      ...input.existing,
      hooks,
      ...(!Object.hasOwn(input.existing, "editorMode") ? { editorMode: "normal" } : {})
    };
  }
  if (input.vendor === "codex" || input.vendor === "claude" || input.vendor === "grok") {
    const { vendor } = input;
    const managesEditorMode = input.vendor === "claude" &&
      (!Object.hasOwn(input.existing, "editorMode") || ownsClaudeEditorMode(input.existing, input.path));
    const hooks = { ...hooksObject(input.existing, input.path) };
    for (const event of nestedEvents[vendor]) {
      const existing = eventArray(hooks, event, input.path).flatMap((entry) => {
        const cleaned = withoutManagedNestedHandlers(entry);
        return cleaned.value === null ? [] : [cleaned.value];
      });
      const lifecycle = vendor === "grok" ? [] : [{
        hooks: [
          {
            type: "command",
            command: `${managesEditorMode && event === "SessionStart" ? `${CLAUDE_EDITOR_MODE_MARKER} ` : ""}${renderAgentLifecycleHookCommand(input.cliEntry, input.clone, vendor, event)}`,
            timeout: 5
          }
        ]
      }];
      // PreToolUse carries the Bash shell guard and, for every tool, watchdog activity.
      hooks[event] = [
        ...existing,
        ...(event === "PreToolUse"
          ? [{ matcher: "Bash", hooks: [{ type: "command", command: renderShellGuardHookCommand(input.cliEntry, input.clone, input.vendor), timeout: 10 }] }]
          : []),
        ...lifecycle
      ];
    }
    return {
      ...input.existing,
      hooks,
      ...(input.vendor === "claude" && !Object.hasOwn(input.existing, "editorMode") ? { editorMode: "normal" } : {})
    };
  }

  const prior = input.existing[ANTIGRAVITY_HOOK_NAME];
  const document = { ...input.existing };
  if (prior !== undefined && !JSON.stringify(prior).includes(AGENT_LIFECYCLE_HOOK_MARKER)) {
    throw new Error(`Cannot install lifecycle hooks: ${input.path} already defines '${ANTIGRAVITY_HOOK_NAME}'.`);
  }
  const hooks = isObject(prior) ? { ...prior } : {};
  for (const event of antigravityEvents) {
    hooks[event] = [
      ...eventArray(hooks, event, input.path).filter((entry) => !commandOf(entry)?.includes(AGENT_LIFECYCLE_HOOK_MARKER)),
      { type: "command", command: renderAgentLifecycleHookCommand(input.cliEntry, input.clone, input.vendor, event), timeout: 5 }
    ];
  }
  hooks.PreToolUse = [
    ...eventArray(hooks, "PreToolUse", input.path).flatMap((entry) => {
      const cleaned = withoutManagedNestedHandlers(entry);
      return cleaned.value === null ? [] : [cleaned.value];
    }),
    { matcher: "run_command", hooks: [{ type: "command", command: renderShellGuardHookCommand(input.cliEntry, input.clone, input.vendor), timeout: 10 }] }
  ];
  document[ANTIGRAVITY_HOOK_NAME] = hooks;
  return document;
};

export const trackedHookWarning = (agent: string, path: string, telemetryOnly = false): string =>
  `${agent}: Git tracks ${path}. ${telemetryOnly ? "Claude status-line telemetry is skipped" : "Native hooks and signals are skipped"}. ` +
  "Git hooks, action.md and coord next remain active.";

export type AgentHookSyncOutcome = {
  tracked?: string;
  conflict?: { path: string; reason: string };
  supported: boolean;
  path: string | null;
  changed: boolean;
};

const isRedirected = (clone: string, path: string): boolean => {
  try { assertNoSymlink(clone, path); return false; } catch { return true; }
};

export type CopilotHookConflict = { path: string; reason: string };

const hasNonEmptyHooks = (hooks: unknown): boolean => {
  if (hooks === undefined) return false;
  if (!isObject(hooks)) return true;
  return Object.values(hooks).some((value) => !Array.isArray(value) || value.length > 0);
};

const inspectExternalCopilotHookFile = (clone: string, filePath: string, label: string): CopilotHookConflict | null => {
  if (isRedirected(clone, filePath)) {
    return { path: filePath, reason: `${label} is reached through a symbolic link.` };
  }
  if (!existsSync(filePath)) return null;
  const stat = lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    return { path: filePath, reason: `${label} is not a regular file.` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return { path: filePath, reason: `${label} is malformed JSON and cannot be verified hook-free.` };
  }
  if (!isObject(parsed)) {
    return { path: filePath, reason: `${label} is not a JSON object.` };
  }
  if (parsed.disableAllHooks === true) {
    return { path: filePath, reason: `${label} sets disableAllHooks=true, which disables coord's Copilot hooks.` };
  }
  if (hasNonEmptyHooks(parsed.hooks)) {
    return { path: filePath, reason: `${label} defines repository hooks that overlap coord's Copilot guard.` };
  }
  return null;
};

const inspectCopilotLocalForeignHooks = (clone: string, filePath: string): CopilotHookConflict | null => {
  if (isRedirected(clone, filePath)) {
    return { path: filePath, reason: `${filePath} is reached through a symbolic link.` };
  }
  if (!existsSync(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return { path: filePath, reason: `${filePath} is malformed JSON.` };
  }
  if (!isObject(parsed)) {
    return { path: filePath, reason: `${filePath} is not a JSON object.` };
  }
  if (parsed.disableAllHooks === true) {
    return { path: filePath, reason: `${filePath} sets disableAllHooks=true, which disables coord's Copilot hooks.` };
  }
  if (parsed.hooks === undefined) return null;
  if (!isObject(parsed.hooks)) {
    return { path: filePath, reason: `${filePath} has a non-object 'hooks' field.` };
  }
  for (const [event, value] of Object.entries(parsed.hooks)) {
    if (!Array.isArray(value)) {
      return { path: filePath, reason: `${filePath} has a non-array '${event}' hook entry.` };
    }
    for (const entry of value) {
      const cmd = commandOf(entry);
      if (!cmd || !cmd.includes(AGENT_LIFECYCLE_HOOK_MARKER)) {
        return { path: filePath, reason: `${filePath} defines a foreign '${event}' hook handler that overlaps coord's Copilot guard.` };
      }
    }
  }
  return null;
};

/** Inspect every effective Claude/Copilot hook source Copilot CLI loads in a clone. */
export const inspectCopilotHookConflicts = (clone: string, lookup: TrackedLookup = trackedLookup(clone)): CopilotHookConflict | null => {
  const claudeSettings = join(clone, ".claude", "settings.json");
  const claudeLocal = join(clone, ".claude", "settings.local.json");
  const copilotSettings = join(clone, ".github", "copilot", "settings.json");
  const copilotLocal = join(clone, ".github", "copilot", "settings.local.json");
  const githubHooksDir = join(clone, ".github", "hooks");

  for (const [filePath, label] of [
    [claudeSettings, ".claude/settings.json"],
    [claudeLocal, ".claude/settings.local.json"],
    [copilotSettings, ".github/copilot/settings.json"]
  ] as const) {
    const trackedVariant = lookup(filePath);
    if (trackedVariant) {
      const trackedFull = join(clone, trackedVariant);
      const conflict = inspectExternalCopilotHookFile(clone, trackedFull, trackedVariant);
      if (conflict !== null) return conflict;
    }
    const conflict = inspectExternalCopilotHookFile(clone, filePath, label);
    if (conflict !== null) return conflict;
  }

  if (isRedirected(clone, githubHooksDir)) {
    return { path: githubHooksDir, reason: ".github/hooks is reached through a symbolic link." };
  }
  if (existsSync(githubHooksDir)) {
    const stat = lstatSync(githubHooksDir, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) {
      return { path: githubHooksDir, reason: ".github/hooks is not a regular directory." };
    }
    for (const entry of readdirSync(githubHooksDir)) {
      if (entry.toLowerCase().endsWith(".json")) {
        const hookFile = join(githubHooksDir, entry);
        return { path: hookFile, reason: `${hookFile} defines repository hooks under .github/hooks/ that overlap coord's Copilot guard.` };
      }
    }
  }

  const localConflict = inspectCopilotLocalForeignHooks(clone, copilotLocal);
  if (localConflict !== null) return localConflict;

  return null;
};

/**
 * Strip stale coord-managed Claude handlers from `.claude/settings.local.json`
 * ONLY when it is untracked, non-symlinked, valid JSON, has no `disableAllHooks`,
 * and every handler inside `hooks` belongs to coord.
 */
const cleanStaleCoordClaudeLocalForCopilot = (clone: string, lookup: TrackedLookup, options: EffectOptions): void => {
  const claudeLocal = join(clone, ".claude", "settings.local.json");
  if (!existsSync(claudeLocal) || lookup(claudeLocal) || isRedirected(clone, claudeLocal)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(claudeLocal, "utf8")) as unknown;
  } catch {
    return;
  }
  if (!isObject(parsed) || parsed.disableAllHooks === true || !isObject(parsed.hooks)) return;
  let hasAnyHandler = false;
  for (const value of Object.values(parsed.hooks)) {
    if (!Array.isArray(value)) return;
    for (const entry of value) {
      if (!isObject(entry) || !Array.isArray(entry.hooks)) return;
      for (const handler of entry.hooks) {
        hasAnyHandler = true;
        if (commandOf(handler)?.includes(AGENT_LIFECYCLE_HOOK_MARKER) !== true) return;
      }
    }
  }
  if (!hasAnyHandler) return;
  removeHooksFrom(clone, claudeLocal, "claude", options, lookup);
};

export const syncAgentLifecycleHooks = (input: {
  clone: string;
  agent: string;
  cliEntry: string;
  options: EffectOptions;
  tracked?: TrackedLookup;
}): AgentHookSyncOutcome => {
  const lookup = input.tracked ?? trackedLookup(input.clone);
  const vendor = vendorForAgent(input.agent);
  const path = agentLifecycleHookPath(input.clone, input.agent);
  if (vendor === null || path === null) return { supported: false, path: null, changed: false };
  if (vendor === "grok") {
    for (const file of [legacyCursorHookPath(input.clone), path]) {
      if (isRedirected(input.clone, file)) {
        throw new Error(`${file} is reached through a symbolic link, so coord will not change it. Replace the link with a real file or folder, then re-run coord install.`);
      }
    }
    // Grok also loads .cursor/hooks.json, so the old managed handlers would still run.
    removeHooksFrom(input.clone, legacyCursorHookPath(input.clone), "cursor", input.options, lookup);
  }
  if (vendor === "copilot") {
    cleanStaleCoordClaudeLocalForCopilot(input.clone, lookup, input.options);
    const tracked = lookup(path);
    if (tracked) {
      input.options.log(`Warning: ${trackedHookWarning(vendor, tracked)}\n`);
      return { supported: true, path, changed: false, tracked };
    }
    const conflict = inspectCopilotHookConflicts(input.clone, lookup);
    if (conflict !== null) {
      // Never run coord's Copilot hooks alongside conflicting Claude or foreign Copilot hooks.
      let stripped = false;
      if (!isRedirected(input.clone, path) && existsSync(path)) {
        try {
          const removed = removeHooksFrom(input.clone, path, "copilot", input.options, lookup);
          stripped = removed.changed;
        } catch { /* leave malformed local file untouched */ }
      }
      input.options.log(
        `Warning: copilot hooks blocked by conflicting hook source ${conflict.path}: ${conflict.reason} ` +
          "Remove or disable the conflicting repository hooks, then re-run coord install.\n"
      );
      return { supported: true, path, changed: stripped, conflict };
    }
  }
  const tracked = lookup(path);
  if (tracked) {
    input.options.log(`Warning: ${trackedHookWarning(vendor, tracked)}\n`);
    return { supported: true, path, changed: false, tracked };
  }
  const existing = readDocument(path);
  const planned = plannedDocument({ path, clone: input.clone, cliEntry: input.cliEntry, vendor, existing });
  if (JSON.stringify(existing) === JSON.stringify(planned)) return { supported: true, path, changed: false };
  input.options.changes.push(`write ${vendor} lifecycle hooks in ${input.clone}`);
  input.options.log(`${input.options.dryRun ? "would write" : "wrote"} ${vendor} lifecycle hooks in ${path}\n`);
  if (!input.options.dryRun) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    atomicWriteJson(input.clone, path, planned);
  }
  return { supported: true, path, changed: true };
};

export type AgentHookRemovalOutcome = { path: string | null; changed: boolean; kept: boolean; tracked?: string; redirected?: string };

export const removeAgentLifecycleHooks = (input: {
  clone: string;
  agent: string;
  options: EffectOptions;
  tracked?: TrackedLookup;
}): AgentHookRemovalOutcome => {
  const lookup = input.tracked ?? trackedLookup(input.clone);
  const vendor = vendorForAgent(input.agent);
  const path = agentLifecycleHookPath(input.clone, input.agent);
  if (vendor === null || path === null) return { path, changed: false, kept: false };
  if (vendor === "grok") {
    // Neither file is followed out of the clone; the caller reports what was kept.
    const files = [[legacyCursorHookPath(input.clone), "cursor"], [path, "grok"]] as const;
    const redirected = files.find(([file]) => isRedirected(input.clone, file))?.[0];
    const outcomes = files.filter(([file]) => !isRedirected(input.clone, file))
      .map(([file, owner]) => removeHooksFrom(input.clone, file, owner, input.options, lookup));
    if (redirected) return { path, changed: outcomes.some((outcome) => outcome.changed), kept: true, redirected };
    return outcomes[1]!;
  }
  if (vendor === "copilot" && isRedirected(input.clone, path)) {
    return { path, changed: false, kept: true, redirected: path };
  }
  return removeHooksFrom(input.clone, path, vendor, input.options, lookup);
};

/** Remove only coord's marked handlers from one vendor file. */
const removeHooksFrom = (clone: string, path: string, vendor: GuardVendor, options: EffectOptions, lookup: TrackedLookup): AgentHookRemovalOutcome => {
  const input = { clone, options };
  const tracked = lookup(path);
  if (tracked) return { path, changed: false, kept: true, tracked };
  if (!existsSync(path)) return { path, changed: false, kept: false };
  const existing = readDocument(path);
  let next: JsonObject = { ...existing };
  let found = false;
  if (vendor !== "antigravity") {
    const hooks = { ...hooksObject(existing, path) };
    const events = vendor === "cursor" ? cursorManagedEvents : vendor === "copilot" ? copilotManagedEvents : nestedEvents[vendor];
    for (const event of events) {
      const values = eventArray(hooks, event, path);
      const kept = values.flatMap((entry) => {
        if (vendor === "cursor" || vendor === "copilot") {
          const managed = commandOf(entry)?.includes(AGENT_LIFECYCLE_HOOK_MARKER) === true;
          if (managed) found = true;
          return managed ? [] : [entry];
        }
        const cleaned = withoutManagedNestedHandlers(entry);
        if (cleaned.found) found = true;
        return cleaned.value === null ? [] : [cleaned.value];
      });
      if (kept.length === 0) delete hooks[event];
      else hooks[event] = kept;
    }
    if (Object.keys(hooks).length === 0) delete next.hooks;
    else next.hooks = hooks;
    if (vendor === "cursor" && Object.keys(next).length === 1 && next.version === 1) next = {};
  } else {
    const value = next[ANTIGRAVITY_HOOK_NAME];
    if (isObject(value)) {
      const hooks = { ...value };
      for (const event of [...antigravityEvents, "PreToolUse"]) {
        const kept = eventArray(hooks, event, path).flatMap((entry) => {
          const cleaned = event === "PreToolUse" ? withoutManagedNestedHandlers(entry)
            : { found: commandOf(entry)?.includes(AGENT_LIFECYCLE_HOOK_MARKER) === true, value: entry };
          if (cleaned.found) found = true;
          return cleaned.value === null || (event !== "PreToolUse" && cleaned.found) ? [] : [cleaned.value];
        });
        if (kept.length === 0) delete hooks[event];
        else hooks[event] = kept;
      }
      if (Object.keys(hooks).length === 0) delete next[ANTIGRAVITY_HOOK_NAME];
      else next[ANTIGRAVITY_HOOK_NAME] = hooks;
    }
  }
  if (!found) return { path, changed: false, kept: false };
  if (vendor === "claude" && next.editorMode === "normal" && ownsClaudeEditorMode(existing, path)) {
    delete next.editorMode;
  }
  if (vendor === "copilot" && next.editorMode === "normal" && ownsCopilotEditorMode(existing, path)) {
    delete next.editorMode;
  }
  input.options.changes.push(`remove ${vendor} lifecycle hooks from ${input.clone}`);
  input.options.log(`${input.options.dryRun ? "would remove" : "removed"} ${vendor} lifecycle hooks from ${path}\n`);
  if (!input.options.dryRun) {
    if (Object.keys(next).length === 0) {
      rmSync(path);
      if (vendor === "copilot") {
        // Prune only empty `.github/copilot`; never remove `.github`.
        try { rmdirSync(dirname(path)); } catch { /* leave non-empty dir */ }
      }
    } else {
      atomicWriteJson(input.clone, path, next);
    }
  }
  return { path, changed: true, kept: false };
};

export type AgentHookInspection =
  | { kind: "tracked"; path: string }
  | { kind: "conflict"; path: string; reason: string }
  | { kind: "unsupported" | "missing" | "current" | "modified"; path: string | null };

export const inspectAgentLifecycleHooks = (input: {
  clone: string;
  agent: string;
  cliEntry: string;
  tracked?: TrackedLookup;
}): AgentHookInspection => {
  const vendor = vendorForAgent(input.agent);
  const path = agentLifecycleHookPath(input.clone, input.agent);
  if (vendor === null || path === null) return { kind: "unsupported", path: null };
  const lookup = input.tracked ?? trackedLookup(input.clone);
  if (vendor === "grok" && isRedirected(input.clone, path)) return { kind: "modified", path };
  const tracked = lookup(path);
  if (tracked) return { kind: "tracked", path: tracked };
  if (vendor === "copilot") {
    const conflict = inspectCopilotHookConflicts(input.clone, lookup);
    if (conflict !== null) return { kind: "conflict", path: conflict.path, reason: conflict.reason };
  }
  if (!existsSync(path)) return { kind: "missing", path };
  let existing: JsonObject;
  try {
    existing = readDocument(path);
  } catch {
    return { kind: "modified", path };
  }
  try {
    const planned = plannedDocument({ path, clone: input.clone, cliEntry: input.cliEntry, vendor, existing });
    const named = existing[ANTIGRAVITY_HOOK_NAME];
    if (existing.disableAllHooks === true || (vendor === "antigravity" && isObject(named) && named.enabled === false)) {
      return { kind: "modified", path };
    }
    return JSON.stringify(planned) === JSON.stringify(existing)
      ? { kind: "current", path }
      : { kind: JSON.stringify(existing).includes(AGENT_LIFECYCLE_HOOK_MARKER) ? "modified" : "missing", path };
  } catch {
    return { kind: "modified", path };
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

  const conflict = inspectCopilotHookConflicts(clone, tracked);
  if (conflict !== null) {
    throw new Error(
      `Copilot was not started for ${clone}: conflicting hook source ${conflict.path} (${conflict.reason}). ` +
        "Remove or disable conflicting repository hooks, then re-run coord install."
    );
  }
  const guard = inspectAgentLifecycleHooks({ clone, agent: input.agent.id, cliEntry, tracked });
  if (guard.kind === "tracked") {
    throw new Error(
      `Git tracks ${guard.path}, so coord cannot install Copilot's native guard and will not start Copilot here. ` +
        `Remove it from Git, then run coord install.`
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

// Antigravity exposes queue depth only through its one user-global status-line
// command. The managed wrapper tees the payload to coord and then runs the
// owner's prior command so installation does not replace their display.
const statusLinePaths = (home: string) => {
  const root = join(resolve(home), ".gemini", "antigravity-cli");
  return {
    root,
    settings: join(root, "settings.json"),
    wrapper: join(root, "coord-agent-lifecycle-statusline.sh"),
    manifest: join(root, "coord-agent-lifecycle-statusline.json")
  };
};

type StatusLineManifest = {
  version: 1;
  marker: typeof AGENT_LIFECYCLE_HOOK_MARKER;
  hadStatusLine: boolean;
  previousStatusLine?: unknown;
};

const readStatusLineManifest = (path: string): StatusLineManifest | null => {
  if (!existsSync(path)) return null;
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (
      !isObject(value) ||
      value.version !== 1 ||
      value.marker !== AGENT_LIFECYCLE_HOOK_MARKER ||
      typeof value.hadStatusLine !== "boolean"
    ) {
      return null;
    }
    return {
      version: 1,
      marker: AGENT_LIFECYCLE_HOOK_MARKER,
      hadStatusLine: value.hadStatusLine,
      ...(Object.hasOwn(value, "previousStatusLine") ? { previousStatusLine: value.previousStatusLine } : {})
    };
  } catch {
    return null;
  }
};

const statusLineCommand = (value: unknown): string | null =>
  isObject(value) && typeof value.command === "string" ? value.command : null;

const renderStatusLineWrapper = (cliEntry: string, previousStatusLine: unknown): string => {
  const downstream = statusLineCommand(previousStatusLine);
  return [
    "#!/usr/bin/env bash",
    `# ${AGENT_LIFECYCLE_HOOK_MARKER}`,
    "set -u",
    "payload=\"$(cat)\"",
    // Status rendering must not wait for a cold Node process. The receiver is
    // observational and owns its own lock, so forwarding can finish async.
    `(printf '%s' "$payload" | ${coordNodeCommand(cliEntry)} ${shellQuote(resolve(cliEntry))} agent-event --vendor antigravity --event status-line >/dev/null 2>&1) &`,
    ...(downstream === null
      ? ["printf '%s\\n' 'coord lifecycle'"]
      : [`printf '%s' "$payload" | /bin/sh -c ${shellQuote(downstream)}`]),
    ""
  ].join("\n");
};

export const syncAntigravityStatusLine = (input: {
  home: string;
  cliEntry: string;
  options: EffectOptions;
}): { changed: boolean; settingsPath: string } => {
  const paths = statusLinePaths(input.home);
  const settings = readDocument(paths.settings);
  const manifest = readStatusLineManifest(paths.manifest);
  if (existsSync(paths.manifest) && manifest === null) {
    throw new Error(`Cannot update invalid coordinator status-line manifest ${paths.manifest}.`);
  }
  if (manifest === null && statusLineCommand(settings.statusLine) === paths.wrapper) {
    throw new Error(`Cannot preserve the prior Antigravity status line because ${paths.manifest} is missing.`);
  }
  const ownership: StatusLineManifest =
    manifest ?? {
      version: 1,
      marker: AGENT_LIFECYCLE_HOOK_MARKER,
      hadStatusLine: Object.hasOwn(settings, "statusLine"),
      ...(Object.hasOwn(settings, "statusLine") ? { previousStatusLine: settings.statusLine } : {})
    };
  const priorObject = isObject(ownership.previousStatusLine) ? ownership.previousStatusLine : {};
  const plannedStatusLine = {
    ...priorObject,
    type: "command",
    command: paths.wrapper
  };
  const plannedSettings = { ...settings, statusLine: plannedStatusLine };
  const wrapper = renderStatusLineWrapper(input.cliEntry, ownership.previousStatusLine);
  const settingsCurrent = JSON.stringify(settings) === JSON.stringify(plannedSettings);
  const wrapperCurrent = existsSync(paths.wrapper) && readFileSync(paths.wrapper, "utf8") === wrapper;
  const manifestCurrent = manifest !== null;
  if (settingsCurrent && wrapperCurrent && manifestCurrent) return { changed: false, settingsPath: paths.settings };

  input.options.changes.push("install Antigravity lifecycle status-line multiplexer");
  input.options.log(
    `${input.options.dryRun ? "would install" : "installed"} Antigravity lifecycle status-line multiplexer at ${paths.wrapper}\n`
  );
  if (!input.options.dryRun) {
    mkdirSync(paths.root, { recursive: true, mode: 0o700 });
    writeFileSync(paths.wrapper, wrapper, { mode: 0o700 });
    chmodSync(paths.wrapper, 0o700);
    atomicWriteJson(resolve(input.home), paths.manifest, ownership);
    atomicWriteJson(resolve(input.home), paths.settings, plannedSettings);
  }
  return { changed: true, settingsPath: paths.settings };
};

export const removeAntigravityStatusLine = (input: {
  home: string;
  options: EffectOptions;
}): { changed: boolean; kept: boolean } => {
  const paths = statusLinePaths(input.home);
  const manifest = readStatusLineManifest(paths.manifest);
  if (manifest === null || !existsSync(paths.settings)) return { changed: false, kept: existsSync(paths.manifest) };
  const settings = readDocument(paths.settings);
  if (statusLineCommand(settings.statusLine) !== paths.wrapper) return { changed: false, kept: true };
  const planned = { ...settings };
  if (manifest.hadStatusLine) planned.statusLine = manifest.previousStatusLine;
  else delete planned.statusLine;
  input.options.changes.push("remove Antigravity lifecycle status-line multiplexer");
  input.options.log(
    `${input.options.dryRun ? "would remove" : "removed"} Antigravity lifecycle status-line multiplexer from ${paths.settings}\n`
  );
  if (!input.options.dryRun) {
    atomicWriteJson(resolve(input.home), paths.settings, planned);
    rmSync(paths.wrapper, { force: true });
    rmSync(paths.manifest, { force: true });
  }
  return { changed: true, kept: false };
};
