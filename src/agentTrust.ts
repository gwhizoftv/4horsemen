import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { isObject, readDocument, type JsonObject } from "./agentHookSync.js";
import { localConfigGet, localConfigSet, localConfigUnset } from "./gitExec.js";
import { isPathInside } from "./paths.js";
import { atomicWriteJson } from "./state.js";
import type { EffectOptions } from "./setupWorkspace.js";

export const agentCodexHome = (home: string, env: NodeJS.ProcessEnv): string => env.CODEX_HOME || join(home, ".codex");
export const agentCopilotHome = (home: string, env: NodeJS.ProcessEnv): string =>
  env.COPILOT_HOME ? resolve(env.COPILOT_HOME) : join(home, ".copilot");

export const COPILOT_TRUST_KEY = "coord.copilotTrust";

export type CopilotConfigJsonc = { prefix: string; data: JsonObject };

/** Parse Copilot's `$COPILOT_HOME/config.json`, preserving leading `//` JSONC comment lines. */
export const readCopilotConfigJsonc = (path: string): CopilotConfigJsonc => {
  if (!existsSync(path)) return { prefix: "", data: {} };
  const raw = readFileSync(path, "utf8");
  const lines = raw.split("\n");
  let index = 0;
  while (index < lines.length) {
    const trimmed = lines[index]!.trim();
    if (trimmed === "" || trimmed.startsWith("//")) {
      index += 1;
      continue;
    }
    break;
  }
  const prefix = index > 0 ? `${lines.slice(0, index).join("\n")}\n` : "";
  const body = lines.slice(index).join("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error(`Cannot parse Copilot config ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(parsed)) throw new Error(`Invalid Copilot config ${path}: expected a JSON object.`);
  return { prefix, data: parsed };
};

const assertCopilotConfigNotSymlink = (path: string): void => {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing to modify symlinked Copilot config ${path}.`);
  }
};

const writeCopilotConfigJsonc = (path: string, prefix: string, data: JsonObject): void => {
  assertCopilotConfigNotSymlink(path);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const staged = `${path}.${randomUUID()}.tmp`;
  writeFileSync(staged, `${prefix}${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    renameSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
};

/** A model Copilot can be started with. `auto` would let it change during an issue. */
export const isConcreteCopilotModel = (model: unknown): model is string =>
  typeof model === "string" && model.toLowerCase() !== "auto" && /^[A-Za-z0-9][^\s\p{Cc}]*$/u.test(model);

/** The model set outside the workspace, and where. Throws on settings that cannot be read, which are not "no model". */
export const copilotConfiguredModel = (
  home: string | null | undefined, env: NodeJS.ProcessEnv = process.env
): { model: string; source: string } | null => {
  const fromEnv = env.COPILOT_MODEL?.trim();
  if (fromEnv) return { model: fromEnv, source: "COPILOT_MODEL" };
  if (home === null) return null;
  const source = join(agentCopilotHome(resolve(home ?? homedir()), env), "settings.json");
  if (!existsSync(source)) return null;
  let model: unknown;
  try {
    const parsed: unknown = JSON.parse(readFileSync(source, "utf8"));
    if (!isObject(parsed)) throw new Error("expected a JSON object");
    model = parsed.model;
  } catch (error) {
    throw new Error(`Cannot read the Copilot model from ${source}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (model === undefined) return null;
  if (typeof model !== "string") throw new Error(`The Copilot model in ${source} is not a string.`);
  return model.trim() === "" ? null : { model: model.trim(), source };
};

export type CopilotAuthStatus =
  | { status: "token" }
  | { status: "byok-local" }
  | { status: "saved-unverified"; login: string; configPath: string }
  | { status: "stale"; reason: string }
  | { status: "missing"; reason: string };

const isLoopbackUrl = (rawUrl: string): boolean => {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
};

const extractCopilotLogin = (entry: unknown): string | null => {
  if (typeof entry === "string" && entry.trim() !== "") return entry.trim();
  if (isObject(entry) && typeof entry.login === "string" && entry.login.trim() !== "") return entry.login.trim();
  return null;
};

/**
 * Local, offline inspection of GitHub Copilot CLI sign-in state.
 * Deliberately never counts GH_TOKEN or GITHUB_TOKEN because start-copilot.sh
 * strips workspace repo tokens before launching Copilot.
 */
export const inspectCopilotAuth = (home: string, env: NodeJS.ProcessEnv = process.env): CopilotAuthStatus => {
  if ((env.COPILOT_GITHUB_TOKEN ?? "").trim() !== "") return { status: "token" };
  const byokUrl = (env.COPILOT_PROVIDER_BASE_URL ?? "").trim();
  if (byokUrl !== "") {
    const hasProviderAuth = [
      env.COPILOT_PROVIDER_API_KEY,
      env.COPILOT_PROVIDER_BEARER_TOKEN,
      env.COPILOT_PROVIDER_API_KEY_COMMAND
    ].some((value) => (value ?? "").trim() !== "");
    if (hasProviderAuth || isLoopbackUrl(byokUrl)) return { status: "byok-local" };
    return {
      status: "missing",
      reason: "COPILOT_PROVIDER_BASE_URL targets a non-loopback host without provider credentials (set COPILOT_PROVIDER_API_KEY, COPILOT_PROVIDER_BEARER_TOKEN, or COPILOT_PROVIDER_API_KEY_COMMAND)."
    };
  }
  const copilotHome = agentCopilotHome(resolve(home), env);
  const configPath = join(copilotHome, "config.json");
  const settingsPath = join(copilotHome, "settings.json");
  let storePlaintext = false;
  if (existsSync(settingsPath)) {
    try {
      const settings: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (isObject(settings) && settings.storeTokenPlaintext === true) storePlaintext = true;
    } catch {
      /* ignore unreadable settings here; config.json check still runs */
    }
  }
  if (!existsSync(configPath)) {
    return { status: "missing", reason: `GitHub Copilot CLI is not signed in (${configPath} not found).` };
  }
  let config: JsonObject;
  try {
    config = readCopilotConfigJsonc(configPath).data;
  } catch (error) {
    return {
      status: "stale",
      reason: error instanceof Error ? error.message : `Malformed Copilot config at ${configPath}.`
    };
  }
  const lastLogin = extractCopilotLogin(config.last_logged_in_user);
  const loggedInRaw = config.logged_in_users;
  const loggedInUsers = Array.isArray(loggedInRaw)
    ? loggedInRaw.map(extractCopilotLogin).filter((login): login is string => login !== null)
    : [];
  if (lastLogin !== null && Array.isArray(loggedInRaw) && loggedInUsers.length === 0) {
    return {
      status: "stale",
      reason: `${configPath} records last_logged_in_user '${lastLogin}' but logged_in_users is empty.`
    };
  }
  if (lastLogin !== null && loggedInUsers.length > 0 && !loggedInUsers.includes(lastLogin)) {
    return {
      status: "stale",
      reason: `${configPath} records last_logged_in_user '${lastLogin}' which is absent from logged_in_users.`
    };
  }
  const activeLogin = lastLogin && loggedInUsers.includes(lastLogin) ? lastLogin : loggedInUsers[0] ?? null;
  if (activeLogin === null) {
    return {
      status: "missing",
      reason: `GitHub Copilot CLI has no signed-in account in ${configPath}.`
    };
  }
  if (storePlaintext) {
    const tokens = isObject(config.copilot_tokens) ? config.copilot_tokens : null;
    const hasToken = tokens !== null && Object.entries(tokens).some(([key, value]) =>
      typeof value === "string" && value.trim() !== "" &&
      (key === activeLogin || key.endsWith(`:${activeLogin}`))
    );
    if (hasToken) return { status: "token" };
    return {
      status: "stale",
      reason: `${settingsPath} sets storeTokenPlaintext=true, but ${configPath} has no saved token for '${activeLogin}'.`
    };
  }
  return { status: "saved-unverified", login: activeLogin, configPath };
};

/** Change only the trust key in Codex's standard project tables. */
const trustCodexProject = (text: string, root: string): string => {
  const quoted = JSON.stringify(root);
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const key = `${escape(quoted)}|${escape(`'${root}'`)}`;
  const header = new RegExp(`^\\s*\\[\\s*projects\\s*\\.\\s*(?:${key})\\s*\\]\\s*(?:#.*)?$`);
  const lines = text.split("\n");
  const index = lines.findIndex((line) => header.test(line));
  if (index < 0) {
    // Inline/dotted project definitions need a TOML-aware merge. Do not append
    // a competing table. A path used as a value or in another table is unrelated.
    const rootDefinition = new RegExp(`^\\s*projects\\s*(?:=|\\.\\s*(?:${key})\\s*[.=])`);
    const projectDefinition = new RegExp(`^\\s*(?:${key})\\s*[.=]`);
    let section: "root" | "projects" | "other" = "root";
    const competing = lines.some((line) => {
      if (/^\s*\[/.test(line)) section = /^\s*\[\s*projects\s*\]\s*(?:#.*)?$/.test(line) ? "projects" : "other";
      return section === "root" ? rootDefinition.test(line) : section === "projects" && projectDefinition.test(line);
    });
    if (competing) {
      throw new Error(`Cannot update Codex trust for ${root}: use a [projects.${quoted}] table.`);
    }
    return `${text}${text.endsWith("\n") || text === "" ? "" : "\n"}\n[projects.${quoted}]\ntrust_level = "trusted"\n`;
  }
  let end = index + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end++;
  const keyIndex = lines.findIndex((line, i) => i > index && i < end && /^\s*trust_level\s*=/.test(line));
  if (keyIndex >= 0) {
    if (/^\s*trust_level\s*=\s*(?:"trusted"|'trusted')\s*(?:#.*)?$/.test(lines[keyIndex]!)) return text;
    lines[keyIndex] = 'trust_level = "trusted"';
  } else lines.splice(index + 1, 0, 'trust_level = "trusted"');
  return lines.join("\n");
};

/**
 * Persistent setup trust; launchers keep their existing permission/sandbox flags.
 * Grok is absent: its launcher passes `--trust` for the registered clone, so
 * coord never writes Grok's own trust store.
 */
export const syncAgentTrust = (input: {
  agent: string;
  productRoot: string;
  clone: string;
  /** An explicit home isolates tests/embedders from the owner's environment. */
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  options: EffectOptions;
}): void => {
  if (input.home === null || !["claude", "codex", "antigravity", "copilot"].includes(input.agent)) return;
  const home = resolve(input.home ?? homedir());
  const env = input.env ?? (input.home === undefined ? process.env : {});
  const canonical = (path: string) => existsSync(path) ? realpathSync(path) : resolve(path);
  const parent = dirname(canonical(input.productRoot));
  const clone = canonical(input.clone);
  // Keep setup trust within project folders. Broad parents would also trust
  // unrelated repositories.
  const inherits = (root: string) => root.split(sep).filter(Boolean).length >= 3 &&
    !isPathInside(root, home) && !isPathInside(root, canonical(home));
  const shared = inherits(parent) ? [parent] : [];
  const change = (path: string, effect: () => void) => {
    const description = `configure ${input.agent} folder trust in ${path}`;
    input.options.changes.push(description);
    input.options.log(`${input.options.dryRun ? "would " : ""}${description}\n`);
    if (!input.options.dryRun) effect();
  };
  const writeJson = (path: string, before: unknown, after: unknown) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      change(path, () => atomicWriteJson(dirname(path), path, after));
    }
  };
  switch (input.agent) {
    case "codex": {
      const path = join(agentCodexHome(home, env), "config.toml");
      const before = existsSync(path) ? readFileSync(path, "utf8") : "";
      // Own-repository entries also ensure project-local config/hooks load.
      const after = [...new Set([...shared, clone])].reduce(trustCodexProject, before);
      if (after !== before) change(path, () => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, after, { mode: 0o600 });
      });
      break;
    }
    case "claude": {
      const path = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(home, ".claude.json");
      const before = readDocument(path);
      if (before.projects !== undefined && !isObject(before.projects)) throw new Error(`Invalid projects object in ${path}`);
      const projects = { ...before.projects as Record<string, unknown> | undefined };
      for (const root of new Set([...shared, clone])) {
        const entry = projects[root];
        if (entry !== undefined && !isObject(entry)) throw new Error(`Invalid project ${root} in ${path}`);
        projects[root] = { ...entry as Record<string, unknown> | undefined, hasTrustDialogAccepted: true };
      }
      writeJson(path, before, { ...before, projects });
      break;
    }
    case "antigravity": {
      const path = join(home, ".gemini", "antigravity-cli", "settings.json");
      const before = readDocument(path);
      const trusted = before.trustedWorkspaces ?? [];
      if (!Array.isArray(trusted) || !trusted.every((entry) => typeof entry === "string")) {
        throw new Error(`Invalid trustedWorkspaces array in ${path}`);
      }
      const roots = shared.length > 0 && isPathInside(parent, clone) ? shared : [...shared, clone];
      writeJson(path, before, { ...before, trustedWorkspaces: [...new Set([...trusted, ...roots])] });
      break;
    }
    case "copilot": {
      const copilotHome = agentCopilotHome(home, env);
      const path = join(copilotHome, "config.json");
      let parsed: CopilotConfigJsonc;
      try {
        assertCopilotConfigNotSymlink(path);
        parsed = readCopilotConfigJsonc(path);
      } catch (error) {
        throw new Error(
          `Cannot configure Copilot folder trust in ${path}: ${error instanceof Error ? error.message : String(error)} ` +
            `Fix ${path}, or approve only ${clone} manually at Copilot's trust prompt.`
        );
      }
      const existingFolders = parsed.data.trustedFolders ?? [];
      if (!Array.isArray(existingFolders) || !existingFolders.every((entry) => typeof entry === "string")) {
        throw new Error(
          `Invalid trustedFolders array in ${path}. Fix ${path}, or approve only ${clone} manually at Copilot's trust prompt.`
        );
      }
      if (!existingFolders.includes(clone)) {
        const after: JsonObject = { ...parsed.data, trustedFolders: [...existingFolders, clone] };
        change(path, () => {
          writeCopilotConfigJsonc(path, parsed.prefix, after);
          const canonicalConfigPath = canonical(path);
          localConfigSet(input.clone, COPILOT_TRUST_KEY, JSON.stringify({ configPath: canonicalConfigPath, clone }));
        });
      }
      break;
    }
  }
};

export type TrustRemovalOutcome = { changed: boolean; kept?: string };

/** Remove only trust entries whose provenance proves coord added them for this clone. */
export const removeAgentTrust = (input: {
  agent: string;
  clone: string;
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  options: EffectOptions;
}): TrustRemovalOutcome => {
  if (input.agent !== "copilot") return { changed: false };
  const rawProvenance = localConfigGet(input.clone, COPILOT_TRUST_KEY);
  if (rawProvenance === null) return { changed: false };
  let recorded: { configPath: string; clone: string };
  try {
    const parsed: unknown = JSON.parse(rawProvenance);
    if (!isObject(parsed) || typeof parsed.configPath !== "string" || typeof parsed.clone !== "string") {
      return { changed: false, kept: `${input.clone}: ${COPILOT_TRUST_KEY} is malformed; Copilot folder trust was left in place` };
    }
    recorded = { configPath: parsed.configPath, clone: parsed.clone };
  } catch {
    return { changed: false, kept: `${input.clone}: ${COPILOT_TRUST_KEY} is unreadable; Copilot folder trust was left in place` };
  }
  if (input.home === null) {
    return { changed: false, kept: `Copilot folder trust recorded in ${recorded.configPath} was left in place (no home configured)` };
  }
  const home = resolve(input.home ?? homedir());
  const env = input.env ?? (input.home === undefined ? process.env : {});
  const canonical = (path: string) => existsSync(path) ? realpathSync(path) : resolve(path);
  const rawConfigPath = join(agentCopilotHome(home, env), "config.json");
  if (lstatSync(rawConfigPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return { changed: false, kept: `Copilot config ${rawConfigPath} is a symbolic link; folder trust was left in place` };
  }
  const activeConfigPath = canonical(rawConfigPath);
  if (recorded.configPath !== activeConfigPath) {
    return {
      changed: false,
      kept: `Copilot folder trust was recorded in ${recorded.configPath}, which differs from active ${activeConfigPath}, so it was left in place`
    };
  }
  if (!existsSync(activeConfigPath)) {
    if (!input.options.dryRun) localConfigUnset(input.clone, COPILOT_TRUST_KEY);
    return { changed: false };
  }
  let parsed: CopilotConfigJsonc;
  try {
    parsed = readCopilotConfigJsonc(activeConfigPath);
  } catch {
    return { changed: false, kept: `Copilot config ${activeConfigPath} is unreadable; folder trust was left in place` };
  }
  const folders = parsed.data.trustedFolders;
  if (!Array.isArray(folders) || !folders.every((entry) => typeof entry === "string")) {
    return { changed: false, kept: `Copilot config ${activeConfigPath} has an invalid trustedFolders array; folder trust was left in place` };
  }
  const filtered = folders.filter((entry) => entry !== recorded.clone);
  const description = `remove copilot folder trust for ${recorded.clone} from ${activeConfigPath}`;
  if (filtered.length !== folders.length) {
    input.options.changes.push(description);
    input.options.log(`${input.options.dryRun ? "would " : ""}${description}\n`);
    if (!input.options.dryRun) {
      writeCopilotConfigJsonc(activeConfigPath, parsed.prefix, { ...parsed.data, trustedFolders: filtered });
      localConfigUnset(input.clone, COPILOT_TRUST_KEY);
    }
    return { changed: true };
  }
  if (!input.options.dryRun) localConfigUnset(input.clone, COPILOT_TRUST_KEY);
  return { changed: false };
};

/** Where Grok reads owner policy. Tests replace the home and temporary roots. */
export type GrokHost = { home?: string | null; env: NodeJS.ProcessEnv; tempRoots?: readonly string[] };

export const grokHome = (host: GrokHost): string | null => host.env.GROK_HOME ? resolve(host.env.GROK_HOME)
  : host.home === null ? null : join(resolve(host.home ?? homedir()), ".grok");

const COMPATIBLE_BASES = ["", "off", "workspace"];

/**
 * Refuse a launch the owner's or an administrator's policy would change.
 *
 * This recognizes ordinary TOML tables and fails closed on any other spelling
 * of a relevant setting. It names the file to review, never its contents, and
 * never edits it. Grok itself still enforces every setting.
 */
export const assertGrokPolicy = (input: { clone: string; profile: string; host: GrokHost }): void => {
  const refuse = (source: string, reason: string): never => {
    throw new Error(`Grok was not started for ${input.clone}: ${source} ${reason}. ` +
      "Review that setting yourself, then run coord install and coord <issue>.");
  };
  if (!COMPATIBLE_BASES.includes(input.host.env.GROK_SANDBOX ?? "")) refuse("GROK_SANDBOX", "selects another sandbox profile");
  const home = grokHome(input.host);
  if (home !== null && lstatSync(home, { throwIfNoEntry: false })?.isSymbolicLink()) refuse(home, "is a symbolic link, which Grok's sandbox refuses");
  const read = (path: string): string => {
    try {
      return existsSync(path) ? readFileSync(path, "utf8") : "";
    } catch { return refuse(path, "cannot be read"); }
  };
  const layers = [["/etc/grok", "managed_config.toml"], ["/etc/grok", "requirements.toml"],
    ...(home === null ? [] : ["managed_config.toml", "config.toml", "requirements.toml"].map((name) => [home, name]))] as [string, string][];
  for (const [root, name] of layers) {
    const path = join(root, name);
    const text = read(path);
    if (text.includes(input.profile)) refuse(path, "already defines coord's sandbox profile name");
    const relevant = /sandbox|allow_managed_hooks_only|\\u/i;
    if (!relevant.test(text)) continue;
    // A multi-line string or an escaped key could disguise a table.
    if (/"""|'''|\\u/i.test(text)) refuse(path, "uses syntax coord cannot check for sandbox settings");
    let table = "";
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#")) continue;
      const header = /^\[+\s*([^\]]+?)\s*\]+/.exec(line);
      if (header) {
        table = header[1]!.replace(/\s*\.\s*/g, ".");
        if (/^["']?sandbox/i.test(table) && table !== "sandbox" && !/^sandbox\.profiles\.[\w-]+$/.test(table)) {
          refuse(path, "has a sandbox table coord cannot interpret");
        }
        continue;
      }
      const equals = line.indexOf("=");
      const key = (equals < 0 ? line : line.slice(0, equals)).trim();
      const value = equals < 0 ? "" : line.slice(equals + 1).trim();
      if (/allow_managed_hooks_only/.test(line) && !/^allow_managed_hooks_only\s*=\s*false\b/.test(line)) {
        refuse(path, "allows only managed hooks, so coord's Git guard cannot run");
      }
      if (table === "" && /^["']?sandbox/i.test(key)) refuse(path, "has a sandbox setting coord cannot interpret");
      if (table !== "sandbox") continue;
      if (/^["']/.test(key) || key.includes(".")) refuse(path, "has a sandbox setting coord cannot interpret");
      if (key !== "profile") continue;
      if (name === "requirements.toml") refuse(path, "pins the sandbox profile");
      const selected = /^(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/.exec(value);
      if (!selected || !COMPATIBLE_BASES.includes(selected[1] ?? selected[2] ?? "")) refuse(path, "selects another sandbox profile");
    }
  }
  if (home === null) return;
  const profiles = join(home, "sandbox.toml");
  if (read(profiles).includes(input.profile)) refuse(profiles, "already defines coord's sandbox profile name");
  const disabled = join(home, "disabled-hooks");
  if (/git-guard|\.grok\/hooks\/coord|project\/coord/.test(read(disabled))) refuse(disabled, "disables coord's Git guard");
  // Only a recorded decision about this clone counts; coord asks Grok to trust nothing else.
  const store = join(home, "trusted_folders.toml");
  const lines = read(store).split("\n");
  for (const clone of new Set([resolve(input.clone), existsSync(input.clone) ? realpathSync(input.clone) : resolve(input.clone)])) {
    const names = [JSON.stringify(clone), `'${clone}'`];
    const at = lines.findIndex((line) => names.some((quoted) => line.trim().startsWith(`[folders.${quoted}]`)));
    if (at < 0) {
      if (lines.some((line) => names.some((quoted) => line.includes(quoted)))) refuse(store, "records this clone in a form coord cannot interpret");
      continue;
    }
    const end = lines.findIndex((line, index) => index > at && /^\s*\[/.test(line));
    const entry = lines.slice(at + 1, end < 0 ? undefined : end);
    if (!entry.some((line) => /^\s*trusted\s*=\s*true\s*(?:#.*)?$/.test(line))) refuse(store, "records that this clone is not trusted");
  }
};
