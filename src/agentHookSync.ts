import { readdirSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { localConfigGet, trackedLookup, type TrackedLookup } from "./gitExec.js";
import { assertNoSymlink } from "./paths.js";
import { atomicWriteJson, isGrokSeat } from "./state.js";
import { coordNodeCommand } from "./githubAuth.js";
import { assertCopilotLauncher, copilotWrappers, checkCopilotSandboxHost, effectOptions, type EffectOptions } from "./setupWorkspace.js";
import type { GuardVendor, LifecycleVendor } from "./agentEvent.js";

export const AGENT_LIFECYCLE_HOOK_MARKER = "coord-managed-agent-lifecycle-v1";
const ANTIGRAVITY_HOOK_NAME = "coord-agent-lifecycle";
// Store ownership on the managed hook, using a valid shell assignment rather
// than an extra vendor settings key. Uninstall must preserve an owner's normal.
const CLAUDE_EDITOR_MODE_MARKER = "COORD_CLAUDE_EDITOR_MODE=normal";

/** Either id of the Grok seat uses Grok's guard; `cursor` hooks are only ever removed. */
const vendorForAgent = (agent: string): Exclude<GuardVendor, "cursor"> | null =>
  agent === "copilot" || agent === "codex" || agent === "claude" || agent === "antigravity" ? agent : isGrokSeat(agent) ? "grok" : null;

const legacyCursorHookPath = (clone: string): string => join(clone, ".cursor", "hooks.json");

export const agentLifecycleHookPath = (clone: string, agent: string): string | null => {
  switch (vendorForAgent(agent)) {
    case "copilot": return join(clone, ".github/copilot/settings.local.json");
    case "codex":
      return join(clone, ".codex", "hooks.json");
    case "claude":
      return join(clone, ".claude", "settings.local.json");
    case "grok":
      return join(clone, ".grok", "hooks", "coord.json");
    case "antigravity":
      return join(clone, ".agents", "hooks.json");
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
  if (vendor === "copilot") return `COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} ${coordNodeCommand(cliEntry)} ${shellQuote(resolve(cliEntry))} git-guard --vendor copilot --clone ${shellQuote(resolve(clone))}`;
  const allow = vendor === "cursor" ? '{"permission":"allow"}' : vendor === "antigravity" ? '{"decision":"allow"}' : '';
  const script = `payload=$(cat); case "$payload" in *git*|*\\\\*|*\\'*) printf '%s' "$payload" | ${coordNodeCommand(cliEntry)} ${shellQuote(resolve(cliEntry))} git-guard --vendor ${vendor} --clone ${shellQuote(resolve(clone))} ;; *) ${allow ? `printf '%s\\n' ${shellQuote(allow)}` : ':'} ;; esac`;
  return `COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} /bin/sh -c ${shellQuote(script)}`;
};
export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const hasManagedGuard = (document: unknown, agent: string): boolean => {
  if (!isObject(document)) return false;
  const hooks = agent === "antigravity" ? document[ANTIGRAVITY_HOOK_NAME] : document.hooks;
  if (!isObject(hooks)) return false;
  const entries = agent === "copilot" ? hooks.preToolUse : hooks.PreToolUse;
  const vendor = vendorForAgent(agent);
  if (!Array.isArray(entries)) return false;
  const managed = (handler: unknown): boolean => {
    const command = commandOf(handler);
    return !!command && command.startsWith(`COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} `) &&
      command.includes(` git-guard --vendor ${vendor} `);
  };
  if (vendor === "copilot") return entries.some(managed);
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
  isObject(value) && typeof value.command === "string" ? value.command : isObject(value) && typeof value.bash === "string" ? value.bash : null;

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
const antigravityEvents = ["PreInvocation", "PostInvocation", "Stop"] as const;

const copilotEvents = ["sessionStart", "sessionEnd", "userPromptSubmitted", "preToolUse", "postToolUse", "agentStop", "errorOccurred", "permissionRequest"];
const editorMarker = "COORD_COPILOT_EDITOR_MODE=normal ";
const ownsCopilotMode = (doc: JsonObject) => isObject(doc.hooks) && Array.isArray(doc.hooks.sessionStart) &&
  doc.hooks.sessionStart.some(entry => commandOf(entry)?.startsWith(editorMarker));

const copilotConflict = (clone: string, lookup: TrackedLookup, local: string): string | null => {
  const dir = join(clone, ".github/hooks");
  if (isRedirected(clone, dir)) return dir;
  if (existsSync(dir)) {
    const file = readdirSync(dir).find(name => /\.json$/i.test(name));
    if (file) return join(dir, file);
  }
  for (const file of [join(clone, ".claude/settings.json"), join(clone, ".claude/settings.local.json"), join(clone, ".github/copilot/settings.json"), local]) {
    const tracked = lookup(file);
    if (isRedirected(clone, file) || (tracked && (file === local || !existsSync(file)))) return file;
    try {
      const doc = readDocument(file);
      if (doc.disableAllHooks === true) return file;
      for (const entries of Object.values(hooksObject(doc, file))) {
        if (!Array.isArray(entries) || entries.some(entry => file !== local ||
          !commandOf(entry)?.includes("COORD_AGENT_LIFECYCLE_HOOK=" + AGENT_LIFECYCLE_HOOK_MARKER))) return file;
      }
    } catch { return file; }
  }
  return null;
};

const plannedDocument = (input: {
  path: string;
  clone: string;
  cliEntry: string;
  vendor: Exclude<GuardVendor, "cursor">;
  existing: JsonObject;
}): JsonObject => {
  if (input.vendor === "copilot") {
    const managed = !Object.hasOwn(input.existing, "editorMode") || ownsCopilotMode(input.existing);
    const hooks: JsonObject = {};
    for (const event of copilotEvents) {
      const prefix = managed && event === "sessionStart" ? editorMarker : "";
      hooks[event] = [
        ...(event === "preToolUse" ? [{ type: "command", matcher: "bash|powershell", timeoutSec: 10,
          bash: renderShellGuardHookCommand(input.cliEntry, input.clone, "copilot") }] : []),
        { type: "command", timeoutSec: 5, bash: prefix + renderAgentLifecycleHookCommand(input.cliEntry, input.clone, "copilot", event) }
      ];
    }
    return { ...input.existing, hooks, ...(managed ? { editorMode: "normal" } : {}) };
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
  supported: boolean;
  path: string | null;
  changed: boolean;
};

const isRedirected = (clone: string, path: string): boolean => {
  try { assertNoSymlink(clone, path); return false; } catch { return true; }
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
  if (vendor === "copilot") {
    const stale = join(input.clone, ".claude/settings.local.json");
    if (!lookup(stale) && !isRedirected(input.clone, stale) && existsSync(stale)) {
      const handlers = Object.values(hooksObject(readDocument(stale), stale)).flat();
      if (handlers.length && handlers.every(entry => isObject(entry) && Array.isArray(entry.hooks) &&
        entry.hooks.every(handler => commandOf(handler)?.includes(AGENT_LIFECYCLE_HOOK_MARKER))))
        removeHooksFrom(input.clone, stale, "claude", input.options, lookup);
    }
    const conflict = copilotConflict(input.clone, lookup, path);
    if (conflict) {
      if (!isRedirected(input.clone, path)) removeHooksFrom(input.clone, path, vendor, input.options, lookup);
      input.options.log(`Copilot blocked by conflicting hooks at ${conflict}. Resolve the conflict and rerun coord install.\n`);
      return { supported: true, path, changed: false };
    }
  }
  if (vendor === "grok") {
    for (const file of [legacyCursorHookPath(input.clone), path]) {
      if (isRedirected(input.clone, file)) {
        throw new Error(`${file} is reached through a symbolic link, so coord will not change it. Replace the link with a real file or folder, then re-run coord install.`);
      }
    }
    // Grok also loads .cursor/hooks.json, so the old managed handlers would still run.
    removeHooksFrom(input.clone, legacyCursorHookPath(input.clone), "cursor", input.options, lookup);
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
  return removeHooksFrom(input.clone, path, vendor, input.options, lookup);
};

/** Remove only coord's marked handlers from one vendor file. */
const removeHooksFrom = (clone: string, path: string, vendor: GuardVendor, options: EffectOptions, lookup: TrackedLookup): AgentHookRemovalOutcome => {
  if (vendor === "copilot" && isRedirected(clone, path)) return { path, changed: false, kept: true, redirected: path };
  const input = { clone, options };
  const tracked = lookup(path);
  if (tracked) return { path, changed: false, kept: true, tracked };
  if (!existsSync(path)) return { path, changed: false, kept: false };
  const existing = readDocument(path);
  let next: JsonObject = { ...existing };
  let found = false;
  if (vendor !== "antigravity") {
    const hooks = { ...hooksObject(existing, path) };
    const events = vendor === "copilot" ? copilotEvents : vendor === "cursor" ? cursorManagedEvents : nestedEvents[vendor];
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
  if (vendor === "copilot" && next.editorMode === "normal" && ownsCopilotMode(existing)) delete next.editorMode;
  if (vendor === "claude" && next.editorMode === "normal" && ownsClaudeEditorMode(existing, path)) {
    delete next.editorMode;
  }
  input.options.changes.push(`remove ${vendor} lifecycle hooks from ${input.clone}`);
  input.options.log(`${input.options.dryRun ? "would remove" : "removed"} ${vendor} lifecycle hooks from ${path}\n`);
  if (!input.options.dryRun) {
    if (Object.keys(next).length === 0) rmSync(path);
    else atomicWriteJson(input.clone, path, next);
  }
  return { path, changed: true, kept: false };
};

export type AgentHookInspection = { kind: "tracked"; path: string } | { kind: "unsupported" | "missing" | "current" | "modified"; path: string | null };

export const inspectAgentLifecycleHooks = (input: {
  clone: string;
  agent: string;
  cliEntry: string;
  tracked?: TrackedLookup;
}): AgentHookInspection => {
  const vendor = vendorForAgent(input.agent);
  const path = agentLifecycleHookPath(input.clone, input.agent);
  if (vendor === null || path === null) return { kind: "unsupported", path: null };
  if (vendor === "copilot") {
    const conflict = copilotConflict(input.clone, input.tracked ?? trackedLookup(input.clone), path);
    if (conflict) return { kind: "modified", path: conflict };
  }
  if (vendor === "grok" && isRedirected(input.clone, path)) return { kind: "modified", path };
  const tracked = (input.tracked ?? trackedLookup(input.clone))(path);
  if (tracked) return { kind: "tracked", path: tracked };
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

export function assertCopilotLaunchReady(clone: string, launcher: string, branch: string) {
  const cliEntry = localConfigGet(clone, "coord.cliEntry");
  if (!cliEntry) throw new Error("Missing coord.cliEntry. Run coord install.");
  const hooks = inspectAgentLifecycleHooks({ clone, agent: "copilot", cliEntry });
  if (hooks.kind !== "current") throw new Error(`Missing or conflicting Copilot hooks at ${hooks.path}. Resolve and re-run coord install.`);
  assertCopilotLauncher(clone, launcher, branch);
  copilotWrappers(clone, "check", effectOptions(() => {}, true));
  checkCopilotSandboxHost();
}

