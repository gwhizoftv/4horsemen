import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { localConfigGet, localConfigSet, localConfigUnset } from "./gitExec.js";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { isObject, readDocument } from "./agentHookSync.js";
import { isPathInside } from "./paths.js";
import { atomicWriteJson } from "./state.js";
import type { EffectOptions } from "./setupWorkspace.js";

export const agentCodexHome = (home: string, env: NodeJS.ProcessEnv): string => env.CODEX_HOME || join(home, ".codex");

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
    case "copilot": {
      updateCopilotTrust(clone, home, env, input.options, false);
      return;
    }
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
  }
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

const copilotHome = (home: string, env: NodeJS.ProcessEnv) => resolve(env.COPILOT_HOME || join(home, ".copilot"));

function copilotJson(path: string) {
  const text = existsSync(path) ? readFileSync(path, "utf8") : "{}";
  const header = /^(?:\s*\/\/[^\n]*\n)*/.exec(text)![0];
  const doc: unknown = JSON.parse(text.slice(header.length));
  if (!isObject(doc)) throw new Error(`Invalid Copilot settings at ${path}`);
  return { header, doc };
}

export function copilotModel(home: string, env: NodeJS.ProcessEnv) {
  const model = env.COPILOT_MODEL || copilotJson(join(copilotHome(home, env), "settings.json")).doc.model;
  return typeof model === "string" ? model : undefined;
}

export function inspectCopilotAuth(home: string, env: NodeJS.ProcessEnv) {
  if (env.COPILOT_GITHUB_TOKEN?.trim()) return "token";
  try {
    if (env.COPILOT_PROVIDER_BASE_URL) {
      const host = new URL(env.COPILOT_PROVIDER_BASE_URL).hostname;
      return ["localhost", "127.0.0.1", "[::1]"].includes(host) || env.COPILOT_PROVIDER_API_KEY ||
        env.COPILOT_PROVIDER_BEARER_TOKEN || env.COPILOT_PROVIDER_API_KEY_COMMAND ? "provider" : "missing";
    }
    const root = copilotHome(home, env);
    const { doc } = copilotJson(join(root, "config.json"));
    const last = doc.last_logged_in_user ?? doc.lastLoggedInUser;
    const users = doc.logged_in_users ?? doc.loggedInUsers;
    const login = (v: unknown) => isObject(v) ? v.login ?? v.user : v;
    const active = Array.isArray(users) && users.find(u => login(u) && (!last || login(u) === login(last)));
    if (!active) return last ? "stale" : "missing";
    if (copilotJson(join(root, "settings.json")).doc.storeTokenPlaintext === true) {
      return isObject(doc.copilot_tokens) && Object.entries(doc.copilot_tokens).some(([key, value]) =>
        key.split(/[:/]/).includes(String(login(active))) && typeof value === "string" && value.trim()) ? "token" : "stale";
    }
    return "saved-unverified";
  } catch { return "stale"; }
}

export function updateCopilotTrust(clone: string, home: string, env: NodeJS.ProcessEnv, options: EffectOptions, remove: boolean) {
  const key = "coord.copilotTrust";
  const receipt = localConfigGet(clone, key);
  if (remove && !receipt) return;
  const dir = copilotHome(home, env);
  const configPath = join(existsSync(dir) ? realpathSync(dir) : dir, "config.json");
  const identity = JSON.stringify({ configPath, clone: realpathSync(clone) });
  if (receipt && receipt !== identity) {
    options.log("Kept Copilot trust because the registered home or clone changed. Review folder trust manually.\n");
    return;
  }
  if (lstatSync(configPath, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Resolve symlink at ${configPath} before syncing trust`);
  const { doc, header } = copilotJson(configPath);
  const folders = doc.trustedFolders ?? [];
  if (!Array.isArray(folders) || !folders.every(v => typeof v === "string")) throw new Error(`Repair trustedFolders in ${configPath}`);
  const root = realpathSync(clone);
  if (folders.includes(root) === remove) {
    options.changes.push(`${remove ? "remove" : "add"} Copilot trust for ${root}`);
    if (options.dryRun) return;
    doc.trustedFolders = remove ? folders.filter(v => v !== root) : [...folders, root];
    atomicWriteJson(dirname(configPath), configPath, doc, header);
    if (!remove) localConfigSet(clone, key, identity);
  }
  if (remove && !options.dryRun) localConfigUnset(clone, key);
}
