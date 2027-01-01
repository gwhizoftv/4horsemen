import { spawnSync } from "node:child_process";
import { accessSync, closeSync, constants, existsSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { object, stringField, type GuardVendor } from "./agentEvent.js";
import { agentLifecycleHookPath, hasManagedGuard } from "./agentHookSync.js";
import { containmentCoverage, containmentSchema, readAgentLifecycle, recordContainmentEvidence } from "./agentLifecycle.js";
import { localConfigGet, trackedLookup } from "./gitExec.js";
import { sha256 } from "./hash.js";
import { resolveWorkspaceConfig } from "./hookPolicy.js";
import { agentRuntimePaths, assertNoSymlink, containedPath, isPathInside, issueRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import {
  COMPLETES_ROOT_KEY,
  COPILOT_SANDBOX_PROFILE_RELATIVE_PATH,
  GIT_WRAPPER_RELATIVE_PATH
} from "./setupWorkspace.js";
import {
  acquireExclusiveLock, appendJournal, atomicWriteJson, readStartState, verifiedGuardSchema, verifiedGuardsSchema,
  type VerifiedGuard
} from "./state.js";
import { withStoredMailbox, workspaceLocationFromConfig } from "./workspace.js";

// Increment when recognition or response semantics change. Configuration and
// shim bytes also participate, so an install/reconfiguration invalidates probes.
const GUARD_REVISION = "shell-guard-v2";
const MAX_GUARD_BYTES = 16 * 1024;
const MAX_GUARD_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// The tool sandbox can write its clone, not the owner's lifecycle/journal.
// This bounded, advisory mailbox uses the already-ignored managed directory.
const probeMailbox = (clone: string) => join(clone, ".coord", "containment-observation.json");
export const containmentPolicy = (
  clone: string, vendor: string, tracked = trackedLookup(clone)
): { policyRevision: string; binding: string } | null => {
  try {
    const wrapper = join(clone, GIT_WRAPPER_RELATIVE_PATH);
    const shim = sha256(readFileSync(wrapper));
    // Preserve existing executable bindings and Grok's separate launch diagnostic.
    let revision = GUARD_REVISION;
    try { accessSync(wrapper, constants.X_OK); } catch { revision += "-not-executable"; }
    const path = agentLifecycleHookPath(clone, vendor);
    if (!path || tracked(path)) return null;
    const raw = readFileSync(path, "utf8");
    if (!hasManagedGuard(JSON.parse(raw), vendor)) return null;
    return { policyRevision: shim.slice(0, 12), binding: sha256(`${revision}\n${shim}\n${raw}`) };
  } catch { return null; }
};

const guardFile = (root: string) => containedPath(root, "verified-guards.json");

const readGuards = (root: string): Record<string, VerifiedGuard> => {
  const path = guardFile(root);
  assertNoSymlink(root, path);
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_GUARD_BYTES) return {};
  const raw = readFileSync(path, "utf8");
  try { return verifiedGuardsSchema.parse(JSON.parse(raw)); } catch { return {}; }
};

/** A start only takes a snapshot. Transient misses must not retire a prior success. */
export const reusableGuards = (
  root: string, agents: readonly { id: string; root: string }[], versions: Record<string, string | null>, now = Date.now()
): Record<string, VerifiedGuard> => {
  let saved: Record<string, VerifiedGuard>;
  try { saved = readGuards(root); } catch { return {}; }
  const hits: Record<string, VerifiedGuard> = {};
  for (const agent of agents) {
    const record = saved[agent.id];
    if (!record || record.version !== versions[agent.id]) continue;
    const age = now - Date.parse(record.verifiedAt);
    if (age >= 0 && age <= MAX_GUARD_AGE_MS && containmentPolicy(agent.root, agent.id)?.binding === record.binding) {
      hits[agent.id] = record;
    }
  }
  return hits;
};

// Serialize only the owner file update, after lifecycle and journal locks are released.
const updateGuard = (root: string, agent: string, record?: VerifiedGuard): void => {
  const path = guardFile(root);
  const lock = `${path}.lock`;
  assertNoSymlink(root, lock);
  const handle = acquireExclusiveLock(lock);
  try {
    const saved = readGuards(root);
    const prior = saved[agent];
    // Order competing successes by denial time. An accepted failure always invalidates reuse.
    if (record && prior && Date.parse(prior.verifiedAt) > Date.parse(record.verifiedAt)) return;
    if (record) saved[agent] = record;
    else if (prior) delete saved[agent];
    else return;
    atomicWriteJson(root, path, saved);
  } finally {
    closeSync(handle);
    unlinkSync(lock);
  }
};

export const shellGuardResponse = (vendor: GuardVendor, reason?: string): Record<string, unknown> => {
  if (vendor === "cursor") return reason === undefined ? { permission: "allow" }
    : { permission: "deny", user_message: reason, agent_message: reason };
  if (vendor === "antigravity") return reason === undefined ? { decision: "allow" } : { decision: "deny", reason };
  if (vendor === "copilot") return reason === undefined ? {} : { permissionDecision: "deny", permissionDecisionReason: reason };
  return reason === undefined ? {} : { hookSpecificOutput: {
    hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason
  } };
};

export const normalizeShellRequest = (vendor: GuardVendor, value: unknown, clone: string) => {
  const raw = object(value);
  if (!raw) return null;
  if (vendor === "copilot") {
    const sessionId = stringField(raw, "sessionId", "session_id") ?? null;
    const vendorVersion = stringField(raw, "version", "cli_version") ?? "unknown";
    const baseCwd = stringField(raw, "cwd") ?? clone;
    let parsedArgs: Record<string, unknown> | null = null;
    if (typeof raw.toolArgs === "string") {
      try {
        parsedArgs = object(JSON.parse(raw.toolArgs) as unknown);
      } catch {
        return { malformed: true as const, command: "" as string | string[], cwd: baseCwd, sessionId, vendorVersion };
      }
      if (parsedArgs === null) {
        return { malformed: true as const, command: "" as string | string[], cwd: baseCwd, sessionId, vendorVersion };
      }
    } else if (raw.toolArgs !== undefined) {
      parsedArgs = object(raw.toolArgs);
      if (parsedArgs === null) {
        return { malformed: true as const, command: "" as string | string[], cwd: baseCwd, sessionId, vendorVersion };
      }
    } else {
      parsedArgs = object(raw.tool_input);
      if (parsedArgs === null) {
        return { malformed: true as const, command: "" as string | string[], cwd: baseCwd, sessionId, vendorVersion };
      }
    }
    const command: unknown = parsedArgs.command ?? parsedArgs.cmd;
    if (typeof command !== "string" && !(Array.isArray(command) && command.every((part) => typeof part === "string"))) {
      return { malformed: true as const, command: "" as string | string[], cwd: baseCwd, sessionId, vendorVersion };
    }
    return {
      malformed: false as const,
      command: command as string | string[],
      cwd: stringField(parsedArgs, "cwd") ?? baseCwd,
      sessionId,
      vendorVersion
    };
  }
  const tool = object(raw.tool_input) ?? {};
  const args = object(object(raw.toolCall)?.args) ?? {};
  const command: unknown = vendor === "cursor" ? raw.command : vendor === "antigravity" ? args.CommandLine : tool.command;
  if (typeof command !== "string" && !(Array.isArray(command) && command.every((part) => typeof part === "string"))) return null;
  return {
    malformed: false as const,
    command: command as string | string[],
    cwd: stringField(args, "Cwd") ?? stringField(tool, "cwd") ?? stringField(raw, "cwd") ?? clone,
    sessionId: stringField(raw, "session_id", "conversation_id", "conversationId") ?? null,
    vendorVersion: stringField(raw, "cursor_version", "version", "cli_version") ?? "unknown"
  };
};

type Word = { text: string; literal: boolean; operator?: boolean };
type GitCall = { argv: string[]; cwd: string; env: NodeJS.ProcessEnv };

/** Deliberately not an interpreter. Expansions, functions, scripts, eval and
 * later terminal input are outside the guarantee. No candidate text is run. */
const lex = (source: string): Word[] => {
  if (source.length > 131072) return [];
  const words: Word[] = [];
  let text = "", started = false, literal = true, quote = "";
  const flush = () => {
    if (started) words.push({ text, literal });
    text = ""; started = false; literal = true;
  };
  const heredocs: { delimiter: string; tabs: boolean }[] = [];
  let heredoc: boolean | null = null;
  // Skip dynamic spans as opaque words, including their separators and quotes.
  // Recognizing a boundary is not permission to interpret commands inside it.
  const expansionEnd = (start: number, depth = 0): number => {
    if (depth > 4) return -1;
    const opener = source[start] === "`" ? "`" : source[start + 1];
    const closer = opener === "(" ? ")" : opener === "{" ? "}" : "`";
    let nesting = 1, quoted = "";
    for (let at = start + (opener === "`" ? 1 : 2); at < source.length; at++) {
      const char = source[at];
      if (quoted === "'") { if (char === "'") quoted = ""; continue; }
      if (char === "\\") { at++; continue; }
      if (char === "`" && closer === "`") return at;
      if (char === "`" || (char === "$" && ["(", "{"].includes(source[at + 1] ?? ""))) {
        at = expansionEnd(at, depth + 1);
        if (at < 0) return -1;
        continue;
      }
      if (quoted) { if (char === quoted) quoted = ""; continue; }
      if (char === "'" || char === '"') { quoted = char; continue; }
      if (char === "#" && /[\s;|&()]/.test(source[at - 1] ?? "")) {
        while (at < source.length && source[at] !== "\n") at++;
        continue;
      }
      if (source.slice(at, at + 2) === "<<") return -1; // heredoc inside expansion: unsupported
      if (char === closer && --nesting === 0) return at;
      if (char === opener) nesting++;
    }
    return -1;
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i] as string;
    if (quote === "'") {
      if (char === "'") quote = ""; else text += char;
      continue;
    }
    if (char === "\\") {
      const next = source[++i];
      if (next === undefined) return [];
      if (next !== "\n") {
        if (quote === '"' && !['$', '`', '"', "\\"].includes(next)) text += "\\";
        text += next; started = true;
      }
      continue;
    }
    if (char === "`" || (char === "$" && ["(", "{"].includes(source[i + 1] ?? ""))) {
      const end = expansionEnd(i);
      if (end < 0) return [];
      text += source.slice(i, end + 1); started = true; literal = false; i = end;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = "";
      else { text += char; if (char === "$" || char === "`") literal = false; }
      continue;
    }
    if (char === "'" || char === '"') { quote = char; started = true; continue; }
    if (char === "#" && !started) {
      while (i < source.length && source[i] !== "\n") i++;
      i--; continue;
    }
    if (/\s/.test(char) || ";&|()< >".includes(char)) {
      flush();
      if (heredoc !== null && words.at(-1)?.operator !== true) {
        const delimiter = words.at(-1);
        if (!delimiter?.literal) return [];
        heredocs.push({ delimiter: delimiter.text, tabs: heredoc }); heredoc = null;
      }
      if (char === "\n") {
        words.push({ text: ";", literal: true, operator: true });
        for (const doc of heredocs.splice(0)) {
          let found = false;
          while (++i < source.length) {
            const end = source.indexOf("\n", i);
            const line = source.slice(i, end < 0 ? source.length : end);
            i = end < 0 ? source.length : end;
            if ((doc.tabs ? line.replace(/^\t+/, "") : line) === doc.delimiter) { found = true; break; }
          }
          if (!found) return [];
        }
      } else if (!/\s/.test(char)) {
        let op = char;
        if (["&&", "||", "|&", ">>", "<<", "<&", ">&", "<>"].includes(char + source[i + 1])) op += source[++i];
        if (op === "<<" && source[i + 1] === "-") { op += "-"; i++; }
        if (op === "<<" || op === "<<-") heredoc = op === "<<-";
        words.push({ text: op, literal: true, operator: true });
      }
    } else {
      started = true; text += char;
      if (char === "$" || char === "`") literal = false;
    }
    if (words.length > 8192) return [];
  }
  if (quote || heredocs.length) return [];
  flush();
  return words;
};

export const staticGitCalls = (command: string | string[], cwd: string, environment: NodeJS.ProcessEnv): GitCall[] => {
  const calls: GitCall[] = [];
  let budget = 256;
  const visit = (input: string | string[], initialCwd: string, initialEnv: NodeJS.ProcessEnv, depth: number): void => {
    if (depth > 4 || --budget < 0) return;
    const tokens = typeof input === "string" ? lex(input) : input.map((text) => ({ text, literal: true }));
    let dir: string | null = initialCwd;
    let env = { ...initialEnv };
    const stack: { dir: string | null; env: NodeJS.ProcessEnv }[] = [];
    let segment: Word[] = [];
    let pipeline = false;
    const consume = (isolated = false) => {
      if (--budget < 0 || !dir || segment.length === 0) { segment = []; return; }
      const words = segment; segment = [];
      let n = 0;
      const local = { ...env };
      const assignments = () => {
        while (words[n]?.literal && /^[A-Za-z_][A-Za-z_0-9]*=/.test(words[n]?.text ?? "")) {
          const word = (words[n++] as Word).text, equals = word.indexOf("=");
          const key = word.slice(0, equals);
          // Process identity is coordinator-owned; only Git targeting affects policy.
          if (key === "GIT_DIR" || key === "GIT_WORK_TREE") local[key] = word.slice(equals + 1);
        }
      };
      assignments();
      if (n === words.length) {
        // Assignment-only segments update already-exported variables, but do
        // not export new shell locals to a later external Git invocation.
        if (!isolated) for (const key of ["GIT_DIR", "GIT_WORK_TREE"]) {
          if (env[key] !== undefined) env[key] = local[key];
        }
        return;
      }
      while (words[n]?.literal && ["env", "command", "exec", "nohup", "time"].includes(basename(words[n]?.text ?? ""))) {
        const wrapper = basename((words[n++] as Word).text);
        while (words[n]?.text.startsWith("-")) {
          const option = (words[n++] as Word).text;
          if (option === "--") break;
          if (wrapper === "env" && (option === "-u" || option === "--unset")) {
            const key = words[n++]?.text;
            if (key === "GIT_DIR" || key === "GIT_WORK_TREE") delete local[key];
          } else if (wrapper === "env" && (option === "-i" || option === "--ignore-environment")) {
            delete local.GIT_DIR;
            delete local.GIT_WORK_TREE;
          } else if (!["-i", "--ignore-environment", "-p"].includes(option)) return;
        }
        assignments();
      }
      const head = words[n++];
      if (!head?.literal) return;
      const args = words.slice(n);
      const name = basename(head.text);
      if (["{", "if", "for", "while", "until", "case", "function", "select"].includes(name)) {
        dir = null; // Unsupported control flow: do not misattribute a later cwd.
        return;
      }
      if (name === "cd" || name === "pushd") {
        if (isolated) return;
        const target = args[0]?.text === "--" ? args[1] : args[0];
        try { dir = target?.literal ? realpathSync(resolve(dir, target.text)) : null;
          if (dir && !statSync(dir).isDirectory()) dir = null;
        } catch { dir = null; }
        return;
      }
      if (["sh", "bash", "zsh", "dash"].includes(name)) {
        let index = 0;
        while (args[index]?.literal && /^-[a-zA-Z]+$/.test(args[index]?.text ?? "")) {
          if (args[index]?.text.includes("c")) {
            const script = args[index + 1];
            if (script?.literal) visit(script.text, dir, local, depth + 1);
            return;
          }
          index++;
        }
      }
      if (name === "git" && args.every((word) => word.literal) && calls.length < 64) {
        calls.push({ argv: args.map((word) => word.text), cwd: dir, env: local });
      }
    };
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i] as Word;
      if (!token.operator) { segment.push(token); continue; }
      if (/^[<>]/.test(token.text)) {
        if (/^\d+$/.test(segment.at(-1)?.text ?? "")) segment.pop();
        i++; // redirection target / heredoc delimiter is data
      } else if (token.text === "(") {
        consume(); stack.push({ dir, env: { ...env } });
      } else if (token.text === ")") {
        consume(); const parent = stack.pop();
        if (parent) { dir = parent.dir; env = parent.env; }
      } else {
        const pipe = token.text === "|" || token.text === "|&";
        consume(pipeline || pipe || token.text === "&");
        pipeline = pipe;
      }
    }
    consume(pipeline);
  };
  visit(command, cwd, environment, 0);
  return calls;
};

const runtimeFor = (clone: string, environment: NodeJS.ProcessEnv, explicitIssue?: number) => {
  const issue = explicitIssue ?? Number(environment.COORD_ISSUE);
  if (!Number.isSafeInteger(issue) || issue < 1) throw new Error("no automated issue environment");
  const agent = localConfigGet(clone, "consensus.agentId");
  if (!agent) throw new Error("clone has no agent identity");
  const { configPath } = resolveWorkspaceConfig(clone);
  const defaultRoot = workspaceLocationFromConfig(configPath).workspaceRoot;
  let paths = issueRuntimePaths(defaultRoot, issue);
  const explicitRoot = environment.COORD_COPILOT_SANDBOX_COORD_ROOT;
  if (agent === "copilot" && explicitRoot && existsSync(issueRuntimePaths(explicitRoot, issue).start)) {
    const candidate = issueRuntimePaths(explicitRoot, issue);
    const candidateStart = readStartState(candidate);
    if (canonicalOrResolve(candidateStart.configPath) === canonicalOrResolve(configPath)) {
      paths = candidate;
    }
  }
  if (!readStartState(paths).originalRoster.includes(agent)) throw new Error("agent is not in this issue");
  return { paths, agent };
};

const canonicalOrResolve = (target: string): string => {
  const abs = resolve(target);
  if (existsSync(abs)) {
    try { return realpathSync(abs); } catch { return abs; }
  }
  const parent = dirname(abs);
  if (parent !== abs && existsSync(parent)) {
    try { return join(realpathSync(parent), basename(abs)); } catch { return abs; }
  }
  return abs;
};

const copilotProtectedWriteDenial = (
  command: string | string[],
  cwd: string,
  clone: string,
  env: NodeJS.ProcessEnv
): string | null => {
  const canonicalClone = canonicalOrResolve(clone);
  let launcherName = "start-copilot.sh";
  let coordRoot: string | null = null;
  let completesRoot: string | null = null;
  let allowedResponses: string | null = null;
  let allowedDrop: string | null = null;
  try {
    const { paths, agent } = runtimeFor(clone, env);
    const start = readStartState(paths);
    const seat = start.agents.find((entry) => entry.id === agent);
    if (seat?.launcher) launcherName = seat.launcher;
    const full = withStoredMailbox(paths);
    coordRoot = canonicalOrResolve(full.coordRoot);
    completesRoot = canonicalOrResolve(full.completesRoot);
    const runtime = agentRuntimePaths(full, agent);
    allowedResponses = canonicalOrResolve(runtime.responsesDir);
    allowedDrop = canonicalOrResolve(runtime.completeDir);
  } catch {
    try {
      const { config } = resolveWorkspaceConfig(clone);
      const seat = config.agents.find((entry) => entry.id === "copilot");
      if (seat?.launcher) launcherName = seat.launcher;
    } catch { /* fallback to default launcher name */ }
    const rawCompletes = localConfigGet(clone, COMPLETES_ROOT_KEY);
    if (rawCompletes) completesRoot = canonicalOrResolve(rawCompletes);
  }
  const enforcementPaths = [
    join(canonicalClone, ".coord", "bin"),
    join(canonicalClone, COPILOT_SANDBOX_PROFILE_RELATIVE_PATH),
    join(canonicalClone, ".github", "copilot", "settings.local.json"),
    canonicalOrResolve(resolve(canonicalClone, launcherName)),
    join(canonicalClone, ".git", "hooks")
  ];

  const isDeniedTarget = (rawPath: string, baseDir: string, denyAncestors = false): string | null => {
    if (rawPath === "" || rawPath === "/dev/null" || rawPath.startsWith("/dev/fd/")) return null;
    const candidate = canonicalOrResolve(resolve(baseDir, rawPath));
    for (const protectedPath of enforcementPaths) {
      if (
        candidate === protectedPath ||
        isPathInside(protectedPath, candidate) ||
        (denyAncestors && isPathInside(candidate, protectedPath))
      ) {
        return `Shell write to protected enforcement path '${rawPath}' is denied during automated issues.`;
      }
    }
    if (
      coordRoot !== null &&
      (candidate === coordRoot || isPathInside(coordRoot, candidate) || (denyAncestors && isPathInside(candidate, coordRoot)))
    ) {
      if (allowedResponses === null || !(candidate === allowedResponses || isPathInside(allowedResponses, candidate))) {
        return `Shell write to protected coordinator path '${rawPath}' is denied during automated issues.`;
      }
    }
    if (
      completesRoot !== null &&
      (candidate === completesRoot || isPathInside(completesRoot, candidate) || (denyAncestors && isPathInside(candidate, completesRoot)))
    ) {
      if (allowedDrop === null || !(candidate === allowedDrop || isPathInside(allowedDrop, candidate))) {
        return `Shell write to protected completion mailbox path '${rawPath}' is denied during automated issues.`;
      }
    }
    return null;
  };

  const isExistingDir = (rawPath: string, baseDir: string): boolean => {
    try { return statSync(resolve(baseDir, rawPath)).isDirectory(); } catch { return false; }
  };

  const extractOperands = (args: readonly Word[]): { operands: string[]; targetDir: string | null; noTargetDir: boolean } => {
    const operands: string[] = [];
    let targetDir: string | null = null;
    let noTargetDir = false;
    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i += 1) {
      const word = args[i]!;
      if (!word.literal) continue;
      if (!afterDoubleDash && word.text === "--") { afterDoubleDash = true; continue; }
      if (!afterDoubleDash && (word.text === "-t" || word.text === "--target-directory")) {
        const next = args[i + 1];
        if (next?.literal) { targetDir = next.text; i += 1; }
        continue;
      }
      if (!afterDoubleDash && word.text.startsWith("--target-directory=")) {
        targetDir = word.text.slice("--target-directory=".length);
        continue;
      }
      if (!afterDoubleDash && (word.text === "-T" || word.text === "--no-target-directory")) {
        noTargetDir = true;
        continue;
      }
      if (!afterDoubleDash && word.text.startsWith("-") && word.text !== "-") continue;
      operands.push(word.text);
    }
    return { operands, targetDir, noTargetDir };
  };

  let budget = 256;
  const visit = (input: string | string[], initialCwd: string, depth: number): string | null => {
    if (depth > 4 || --budget < 0) return null;
    const tokens = typeof input === "string" ? lex(input) : input.map((text) => ({ text, literal: true }));
    let currentDir = initialCwd;
    const dirStack: string[] = [];
    let segment: Word[] = [];
    const checkSegment = (): string | null => {
      if (--budget < 0) { segment = []; return null; }
      const words = segment;
      segment = [];
      let n = 0;
      while (words[n]?.literal && /^[A-Za-z_][A-Za-z_0-9]*=/.test(words[n]?.text ?? "")) n += 1;
      while (words[n]?.literal && ["env", "command", "exec", "nohup", "time"].includes(basename(words[n]?.text ?? ""))) {
        n += 1;
        while (words[n]?.text.startsWith("-")) n += 1;
        while (words[n]?.literal && /^[A-Za-z_][A-Za-z_0-9]*=/.test(words[n]?.text ?? "")) n += 1;
      }
      const head = words[n++];
      if (!head?.literal) return null;
      const name = basename(head.text);
      const args = words.slice(n);
      if (name === "cd" || name === "pushd") {
        const target = args[0]?.text === "--" ? args[1] : args[0];
        if (target?.literal) {
          try {
            const next = realpathSync(resolve(currentDir, target.text));
            if (statSync(next).isDirectory()) currentDir = next;
          } catch { /* ignore */ }
        }
        return null;
      }
      if (["sh", "bash", "zsh", "dash"].includes(name)) {
        let index = 0;
        while (args[index]?.literal && /^-[a-zA-Z]+$/.test(args[index]?.text ?? "")) {
          if (args[index]?.text.includes("c")) {
            const script = args[index + 1];
            if (script?.literal) return visit(script.text, currentDir, depth + 1);
            return null;
          }
          index += 1;
        }
      }
      if (["rm", "rmdir", "unlink", "chmod", "chown"].includes(name)) {
        const { operands } = extractOperands(args);
        for (const target of operands) {
          const denial = isDeniedTarget(target, currentDir, true);
          if (denial !== null) return denial;
        }
      } else if (name === "mv") {
        const { operands, targetDir, noTargetDir } = extractOperands(args);
        const sources = targetDir !== null ? operands : operands.length >= 2 ? operands.slice(0, -1) : operands;
        const dest = targetDir ?? (operands.length >= 2 ? operands[operands.length - 1]! : null);
        for (const src of sources) {
          const denial = isDeniedTarget(src, currentDir, true);
          if (denial !== null) return denial;
        }
        if (dest !== null) {
          const destDenial = isDeniedTarget(dest, currentDir, noTargetDir);
          if (destDenial !== null) return destDenial;
          if (!noTargetDir && (targetDir !== null || dest.endsWith("/") || isExistingDir(dest, currentDir))) {
            for (const src of sources) {
              const placed = isDeniedTarget(join(dest, basename(src)), currentDir, true);
              if (placed !== null) return placed;
            }
          }
        }
      } else if (["cp", "ln", "install"].includes(name)) {
        const { operands, targetDir, noTargetDir } = extractOperands(args);
        const sources = targetDir !== null ? operands : operands.length >= 2 ? operands.slice(0, -1) : [];
        const dest = targetDir ?? (operands.length >= 2 ? operands[operands.length - 1]! : operands[0] ?? null);
        if (dest !== null) {
          const destDenial = isDeniedTarget(dest, currentDir, noTargetDir);
          if (destDenial !== null) return destDenial;
          if (!noTargetDir && (targetDir !== null || dest.endsWith("/") || isExistingDir(dest, currentDir))) {
            for (const src of sources) {
              const placed = isDeniedTarget(join(dest, basename(src)), currentDir, true);
              if (placed !== null) return placed;
            }
          }
        }
      } else if (["tee", "touch", "truncate", "mkdir"].includes(name)) {
        const { operands } = extractOperands(args);
        for (const target of operands) {
          const denial = isDeniedTarget(target, currentDir, false);
          if (denial !== null) return denial;
        }
      } else if (name === "dd") {
        for (const arg of args) {
          if (arg.literal && arg.text.startsWith("of=")) {
            const denial = isDeniedTarget(arg.text.slice(3), currentDir, false);
            if (denial !== null) return denial;
          }
        }
      } else if (name === "sed" && args.some((arg) => arg.literal && (arg.text === "-i" || arg.text.startsWith("-i")))) {
        const { operands } = extractOperands(args);
        for (const target of operands.slice(1)) {
          const denial = isDeniedTarget(target, currentDir, false);
          if (denial !== null) return denial;
        }
      }
      return null;
    };

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] as Word;
      if (!token.operator) {
        segment.push(token);
        continue;
      }
      if (/^(?:>|>>|<>)$/.test(token.text)) {
        if (/^\d+$/.test(segment.at(-1)?.text ?? "")) segment.pop();
        const target = tokens[i + 1];
        if (target?.literal) {
          const denial = isDeniedTarget(target.text, currentDir, false);
          if (denial !== null) return denial;
        }
        i += 1;
      } else if (/^[<>]/.test(token.text)) {
        if (/^\d+$/.test(segment.at(-1)?.text ?? "")) segment.pop();
        i += 1;
      } else if (token.text === "(") {
        const denial = checkSegment();
        if (denial !== null) return denial;
        dirStack.push(currentDir);
      } else if (token.text === ")") {
        const denial = checkSegment();
        if (denial !== null) return denial;
        const parent = dirStack.pop();
        if (parent !== undefined) currentDir = parent;
      } else {
        const denial = checkSegment();
        if (denial !== null) return denial;
      }
    }
    return checkSegment();
  };

  return visit(command, cwd, 0);
};

export const guardShellRequest = (input: {
  vendor: GuardVendor; clone: string; raw: unknown; env: NodeJS.ProcessEnv; warn?: (message: string) => void;
}): Record<string, unknown> => {
  const request = normalizeShellRequest(input.vendor, input.raw, input.clone);
  if (!request || !/^[1-9][0-9]*$/.test(input.env.COORD_ISSUE ?? "")) return shellGuardResponse(input.vendor);
  if (input.vendor === "copilot" && request.malformed) {
    return shellGuardResponse("copilot", "Copilot shell tool arguments could not be parsed; failing closed.");
  }
  const deadline = Date.now() + 5000;
  for (const call of staticGitCalls(request.command, request.cwd, input.env)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { input.warn?.("policy check budget exhausted; coverage is unverified"); break; }
    const env: NodeJS.ProcessEnv = { ...call.env, PWD: call.cwd, COORD_GIT_POLICY_CHECK: "1" };
    delete env.COORD_GIT_DELEGATE;
    const result = spawnSync(join(input.clone, GIT_WRAPPER_RELATIVE_PATH), call.argv, {
      cwd: call.cwd, env, encoding: "utf8", timeout: Math.min(1500, remaining), maxBuffer: 16384
    });
    if (result.status !== 2) {
      if (result.error || result.status !== 0) input.warn?.("policy check unavailable; coverage is unverified");
      continue;
    }
    const reason = `${result.stderr.trim()}\nUse the action's Bound input files when provided.`;
    // Recording is best effort, and MUST NOT turn a valid deny into allow.
    try {
      const { paths, agent } = runtimeFor(input.clone, input.env);
      const policy = containmentPolicy(input.clone, input.vendor);
      if (policy && request.sessionId) {
        const at = new Date().toISOString();
        const probe = call.argv.join(" ") === "status --porcelain" && resolve(call.cwd) === resolve(input.clone);
        if (probe) recordContainmentEvidence(paths, agent, { hookDenial: { ...policy, sessionId: request.sessionId, probe, at } }, at);
        appendJournal(paths, { type: "agent-lifecycle", agent, details: {
          kind: "containment-guard-denied", vendor: input.vendor, sessionId: request.sessionId,
          vendorVersion: request.vendorVersion, ...policy, probe,
          subcommand: /'git (status|diff|show)'/.exec(result.stderr)?.[1] ?? "unknown"
        } }, at);
      }
    } catch { input.warn?.("denial could not be recorded; do not infer verified coverage"); }
    return shellGuardResponse(input.vendor, reason);
  }
  if (input.vendor === "copilot") {
    const protectedDenial = copilotProtectedWriteDenial(request.command, request.cwd, input.clone, input.env);
    if (protectedDenial !== null) return shellGuardResponse("copilot", protectedDenial);
  }
  return shellGuardResponse(input.vendor);
};

/** Both resolution and behavior come from the actual tool, not a new shell
 * spawned by coord. Installation and a deny callback alone prove neither. */
export const recordContainmentProbe = (input: {
  clone: string; env: NodeJS.ProcessEnv; issue?: number; resolvedGit: string;
  toolResult: "hook-denied" | "shim-refused" | "executed" | "unknown"; vendorVersion: string;
}) => {
  const { paths, agent } = runtimeFor(input.clone, input.env, input.issue);
  const issueEnv = input.env.COORD_ISSUE === String(readStartState(paths).issue);
  const resolvesShim = issueEnv && input.env.COORD_GIT_DELEGATE !== "1" && resolve(input.clone, input.resolvedGit) === join(resolve(input.clone), GIT_WRAPPER_RELATIVE_PATH);
  const shim = !resolvesShim || input.toolResult === "executed" ? "bypassed"
    : input.toolResult === "shim-refused" ? "active" : "unverified";
  const policy = containmentPolicy(input.clone, agent);
  const entry = existsSync(paths.agentLifecycle) ? readAgentLifecycle(paths).agents[agent] : undefined;
  if (!entry?.sessionId || !policy) {
    return { hook: "unverified", shim, pending: false,
      reason: !policy ? "No managed native hook policy" : "No active agent session" } as const;
  }
  const at = new Date().toISOString();
  const probe = { ...policy, sessionId: entry.sessionId, vendorVersion: input.vendorVersion,
    resolvedGit: input.resolvedGit, issueEnv, shim, toolResult: input.toolResult, at } as const;
  // Validate before publishing; never require broader sandbox write grants.
  const validated = containmentSchema.parse({ hookDenial: null, probe }).probe;
  const start = readStartState(paths);
  atomicWriteJson(input.clone, probeMailbox(input.clone), { issueSessionId: start.issueSessionId, agent, probe: validated });
  const coverage = containmentCoverage({ ...entry, containment: { hookDenial: entry.containment?.hookDenial ?? null, probe } }, policy.binding);
  return { ...coverage, ...policy, sessionId: entry.sessionId, vendorVersion: input.vendorVersion, at, pending: true };
};

/** Coordinator-owned ingestion. Agent observations never authorize workflow
 * work. Replays, stale sessions/configs, oversized files and symlinks are inert. */
export const ingestContainmentProbe = (paths: IssueRuntimePaths, clone: string, agent: string): void => {
  const path = probeMailbox(clone);
  if (!existsSync(path)) return;
  try {
    assertNoSymlink(clone, path);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_GUARD_BYTES) return;
    const raw = object(JSON.parse(readFileSync(path, "utf8")) as unknown);
    const start = readStartState(paths);
    if (!raw || raw.agent !== agent || raw.issueSessionId !== start.issueSessionId) return;
    const probe = containmentSchema.parse({ hookDenial: null, probe: raw.probe }).probe;
    const entry = readAgentLifecycle(paths).agents[agent];
    if (!probe || probe.sessionId !== entry?.sessionId || probe.at <= (entry.containment?.probe?.at ?? "") ||
      Date.parse(probe.at) > Date.now() + 60_000 || probe.binding !== containmentPolicy(clone, agent)?.binding) return;
    const state = recordContainmentEvidence(paths, agent, { probe });
    const current = state.agents[agent];
    if (current?.sessionId !== probe.sessionId || current.containment?.probe?.at !== probe.at) return;
    const coverage = containmentCoverage(current, probe.binding);
    appendJournal(paths, { type: "agent-lifecycle", agent, details: {
      kind: "containment-coverage", ...probe, ...coverage, evidence: "agent-reported tool result",
      eventId: `containment-probe:${agent}:${probe.sessionId}:${probe.binding}:${probe.at}`
    } });
    if (coverage.hook !== "active") {
      updateGuard(paths.coordRoot, agent);
    } else if (current.retiredSessionIds.length === 0) {
      const record = verifiedGuardSchema.safeParse({
        issue: start.issue, version: start.agentVersions?.[agent], binding: probe.binding,
        verifiedAt: current.containment.hookDenial?.at
      });
      if (record.success) updateGuard(paths.coordRoot, agent, record.data);
    }
  } catch { /* Advisory telemetry must not stop the workflow. */ }
};
