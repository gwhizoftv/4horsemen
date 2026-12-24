import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { inspectAgentLifecycleHooks } from "./agentHookSync.js";
import { localConfigGet, trackedPath } from "./gitExec.js";
import { sha256 } from "./hash.js";
import { agentRuntimePaths, assertNoSymlink, isPathInside, type IssueRuntimePaths } from "./paths.js";
import { GIT_WRAPPER_RELATIVE_PATH, GROK_MARKER, type EffectOptions } from "./setupWorkspace.js";
import { isGrok, readConfig, readCursorsState, readStartState, type AgentConfig } from "./state.js";

const file = (clone: string) => join(clone, ".grok", "sandbox.toml");
const marker = "# coord-managed-grok-v1 ";
const owned = (text: string) => {
  const end = text.indexOf("\n");
  return end > 0 && text.slice(0, end) === marker + sha256(text.slice(end + 1));
};
const canonical = (root: string): string => existsSync(root) ? realpathSync(root) : resolve(root);

export const removeGrokProfile = (clone: string, options: EffectOptions): void => {
  const path = file(clone);
  assertNoSymlink(clone, path);
  if (!existsSync(path) || trackedPath(clone, path) || !owned(readFileSync(path, "utf8"))) return;
  options.changes.push(`remove ${path}`);
  if (!options.dryRun) rmSync(path);
};

// Read only unambiguous built-in settings. Never try to merge an owner's TOML.
const checkPolicy = (home: string, name: string, env: NodeJS.ProcessEnv): void => {
  const conflict = (where: string): never => {
    throw new Error(`Cannot establish a compatible Grok sandbox and trust policy. Review ${where} before resuming.`);
  };
  if (env.GROK_SANDBOX && !["off", "workspace"].includes(env.GROK_SANDBOX)) conflict("GROK_SANDBOX");
  const profiles = join(home, "sandbox.toml");
  if (existsSync(profiles)) {
    const definitions = readFileSync(profiles, "utf8");
    if (definitions.includes(name) || /\\[uU][0-9a-f]{4}/i.test(definitions)) conflict(profiles);
  }
  for (const path of [join(home, "config.toml"), ...[home, "/etc/grok"].flatMap((root) =>
    [join(root, "managed_config.toml"), join(root, "requirements.toml")])]) {
    if (!existsSync(path)) continue;
    let sandbox = false;
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      if (/\\[uU][0-9a-f]{4}|"""|'{3}|(?:untrusted|trust(?:ed)?["']?\s*=\s*false|disable_all_hooks["']?\s*=\s*true)/i.test(line)) conflict(path);
      if (line.startsWith("[")) {
        sandbox = /^\[\s*sandbox\s*\]\s*(?:#.*)?$/.test(line);
        if (sandbox && path !== join(home, "config.toml")) conflict(path);
        if (!sandbox && /sandbox/i.test(line)) conflict(path);
      } else if (sandbox) {
        if (!/^(?:profile\s*=\s*(["'])(?:workspace|off)\1|auto_allow_bash\s*=\s*(?:false|true))\s*(?:#.*)?$/.test(line)) conflict(path);
      } else if (/^[^=]*sandbox/i.test(line)) conflict(path);
    }
  }
};

export const grokGrants = (
  paths: IssueRuntimePaths, id: string, writable: readonly string[]
): string[] => {
  const { completeDir, responsesDir } = agentRuntimePaths(paths, id);
  const overlap = (a: string, b: string) => isPathInside(a, b) || isPathInside(b, a);
  const roots = [paths.completesRoot, paths.coordRoot].map(real => realpathSync(real));
  if (overlap(roots[0]!, roots[1]!)) throw new Error("Grok mailbox and runtime overlap.");
  for (const root of roots) {
    if (writable.some((area) => overlap(root, canonical(area)))) {
      throw new Error(`Move ${root} outside Grok's writable clone, home and temporary directories before starting.`);
    }
  }
  return [completeDir, responsesDir].map((path, i) => {
    assertNoSymlink(i === 0 ? paths.completesRoot : paths.coordRoot, path);
    const grant = realpathSync(path);
    if (!statSync(grant).isDirectory() || /[*?[\]{}\\\p{Cc}]/u.test(grant)) throw new Error(`Unsafe Grok grant: ${path}`);
    return grant;
  });
};

/** The owner preflights without writing. The launcher rechecks and installs at exec. */
export const prepareGrok = (
  paths: IssueRuntimePaths, agent: AgentConfig, env: NodeJS.ProcessEnv, install = false,
  temporaryRoots: readonly string[] = ["/tmp", "/var/tmp", tmpdir()]
): string => {
  const { id, root } = agent;
  const start = readStartState(paths);
  const state = readCursorsState(paths);
  const saved = start.agents.find((a) => a.id === id);
  const entry = localConfigGet(root, "coord.cliEntry");
  const config = readConfig(start.configPath);
  const registration = config.agents.find((agent) => agent.id === id);
  if (!registration || config.coordination?.cliEntry !== entry ||
      realpathSync(resolve(dirname(start.configPath), registration.root)) !== realpathSync(root)) {
    throw new Error("Grok clone does not match its registered workspace. Run coord install.");
  }
  if (!entry || !isGrok(id) || !saved || !start.originalRoster.includes(id) || realpathSync(saved.root) !== realpathSync(root) ||
      localConfigGet(root, "consensus.agentId") !== id || start.issue !== paths.issue ||
      resolve(start.coordRoot) !== paths.coordRoot || localConfigGet(root, "coord.workspaceConfig") !== start.configPath ||
      (start.completesRoot && resolve(start.completesRoot) !== paths.completesRoot) ||
      !state.activeRoster.includes(id) || state.completed || state.abandoned) {
    throw new Error("Grok clone does not match this active issue. Check the workspace and run coord install.");
  }
  const shim = join(root, GIT_WRAPPER_RELATIVE_PATH);
  assertNoSymlink(root, shim);
  assertNoSymlink(root, join(root, saved.launcher));
  if (!readFileSync(join(root, saved.launcher), "utf8").includes(GROK_MARKER) || trackedPath(root, join(root, saved.launcher), shim) ||
      inspectAgentLifecycleHooks({ clone: root, agent: id, cliEntry: entry }).kind !== "current" ||
      !existsSync(shim) || !(statSync(shim).mode & 0o111)) {
    throw new Error("Grok shell guard is missing or modified. Review project hooks and run coord install.");
  }
  const home = resolve(env.GROK_HOME || join(env.HOME || homedir(), ".grok"));
  const name = `coord-issue-${paths.issue}-${id}`;
  checkPolicy(home, name, env);
  const writable = [root, home, ...temporaryRoots, env.TMPDIR, env.TMP, env.TEMP].filter((v): v is string => !!v);
  const grants = grokGrants(paths, id, writable);
  const path = file(root);
  assertNoSymlink(root, path);
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (trackedPath(root, path) || (before !== null && !owned(before))) {
    throw new Error(`Preserve owner settings: review ${path} before starting Grok. Refusing to replace this file.`);
  }
  const body = `[profiles.${name}]\nextends = "workspace"\nread_write = ${JSON.stringify(grants)}\n`;
  const text = `${marker}${sha256(body)}\n${body}`;
  if (install && text !== before) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const dest = before === null ? path : `${path}.${randomUUID()}`;
    writeFileSync(dest, text, { mode: 0o600, flag: "wx" });
    if (dest !== path) {
      try {
        assertNoSymlink(root, path);
        if (readFileSync(path, "utf8") !== before) throw new Error(`Grok settings changed during launch: ${path}`);
        renameSync(dest, path);
      } finally { rmSync(dest, { force: true }); }
    }
  }
  return name;
};
