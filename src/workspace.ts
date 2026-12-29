import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { localConfigGet, localConfigSet, localConfigUnset, worktreeRoot } from "./gitExec.js";
import { containedPath, issueRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import { readConfig, readStartStateHeader, type CoordinatorConfig } from "./state.js";

export const OWNER_WORKSPACE_CONFIG_KEY = "coord.ownerWorkspaceConfig";

export type WorkspaceLocation = {
  coordRoot: string;
  workspaceRoot: string;
  configPath: string;
  layout: "flat" | "nested";
};

const assertProject = (project: string): void => {
  if (!/^[A-Za-z0-9._-]+$/.test(project)) throw new Error(`Invalid project name '${project}'.`);
};

export const flatConfigPath = (coordRoot: string): string => containedPath(resolve(coordRoot), "config.json");

export const nestedWorkspaceRoot = (coordRoot: string, project: string): string => {
  assertProject(project);
  return containedPath(resolve(coordRoot), "workspaces", project);
};

export const nestedConfigPath = (coordRoot: string, project: string): string =>
  join(nestedWorkspaceRoot(coordRoot, project), "config.json");

const location = (coordRoot: string, project: string, layout: "flat" | "nested"): WorkspaceLocation => {
  const outer = resolve(coordRoot);
  const workspaceRoot = layout === "flat" ? outer : nestedWorkspaceRoot(outer, project);
  return { coordRoot: outer, workspaceRoot, configPath: join(workspaceRoot, "config.json"), layout };
};

const projectAt = (path: string): { kind: "valid"; project: string } | { kind: "invalid" } | { kind: "missing" } => {
  if (!existsSync(path)) return { kind: "missing" };
  try {
    return { kind: "valid", project: readConfig(path).project };
  } catch {
    return { kind: "invalid" };
  }
};

const sameExistingPath = (left: string, right: string): boolean => {
  try {
    return resolve(realpathSync(left)) === resolve(realpathSync(right));
  } catch {
    return false;
  }
};

const hasFlatRuntimeState = (coordRoot: string): boolean => {
  if (!existsSync(coordRoot)) return false;
  return readdirSync(coordRoot).some((entry) => entry === "mirror.git" || /^issue-[1-9][0-9]*$/.test(entry));
};

/** Issue numbers with runtime directories under this workspace root. */
export const listIssueNumbersInWorkspace = (workspaceRoot: string): number[] => {
  if (!existsSync(workspaceRoot)) return [];
  const issues: number[] = [];
  for (const entry of readdirSync(workspaceRoot)) {
    const matched = entry.match(/^issue-([1-9][0-9]*)$/);
    if (matched?.[1] !== undefined) issues.push(Number(matched[1]));
  }
  return issues.sort((left, right) => left - right);
};

/** Resolve an installed config, preferring a matching flat workspace. */
export const resolveWorkspaceLocation = (
  coordRoot: string,
  project: string,
  options: { acceptUnreadableFlat?: boolean } = {}
): WorkspaceLocation | null => {
  assertProject(project);
  const flat = location(coordRoot, project, "flat");
  const flatProject = projectAt(flat.configPath);
  if (flatProject.kind === "valid" && flatProject.project === project) return flat;

  const nested = location(coordRoot, project, "nested");
  if (existsSync(nested.configPath)) return nested;

  // Doctor explicitly opts in so it can classify the broken config. Mutating
  // callers must not adopt an unreadable flat slot as the requested product.
  if (flatProject.kind === "invalid" && options.acceptUnreadableFlat === true) return flat;
  return null;
};

/** Select the stable write target without replacing another product's flat slot. */
export const selectWorkspaceLocation = (coordRoot: string, project: string): WorkspaceLocation => {
  assertProject(project);
  const flat = location(coordRoot, project, "flat");
  const flatProject = projectAt(flat.configPath);
  if (flatProject.kind === "valid" && flatProject.project === project) return flat;

  const nested = location(coordRoot, project, "nested");
  if (existsSync(nested.configPath)) return nested;
  if (flatProject.kind !== "missing") return nested;
  if (hasFlatRuntimeState(resolve(coordRoot))) return nested;

  const workspaces = containedPath(resolve(coordRoot), "workspaces");
  if (existsSync(workspaces)) {
    const occupied = readdirSync(workspaces, { withFileTypes: true }).some(
      (entry) => entry.isDirectory() && existsSync(join(workspaces, entry.name, "config.json"))
    );
    if (occupied) return location(coordRoot, project, "nested");
  }
  return flat;
};

export const workspaceLocationFromConfig = (configPath: string, project = readConfig(configPath).project): WorkspaceLocation => {
  const absolute = resolve(configPath);
  const workspaceRoot = dirname(absolute);
  const parent = dirname(workspaceRoot);
  if (basename(parent) === "workspaces" && basename(workspaceRoot) === project) {
    return { coordRoot: dirname(parent), workspaceRoot, configPath: absolute, layout: "nested" };
  }
  return { coordRoot: workspaceRoot, workspaceRoot, configPath: absolute, layout: "flat" };
};

// Header errors can quote saved data. Distinguish them from workspace lookup
// failures while retaining the original diagnostic for operational commands.
export class IssueStateReadError extends Error {}

const lookupStartHeader = (paths: IssueRuntimePaths) => {
  try {
    return readStartStateHeader(paths);
  } catch (cause) {
    throw new IssueStateReadError(cause instanceof Error ? cause.message : String(cause), { cause });
  }
};

/**
 * Re-derive the paths using the mailbox root frozen in `start.json`.
 *
 * The configured root is only the default for a *new* issue. Once an issue is
 * running, its receipts must keep resolving to the tree the agents were granted
 * at launch: `coord install` may rewrite config mid-issue, and re-reading the
 * mailbox from config would leave the coordinator polling a directory no
 * harness can write.
 */
export const withStoredMailbox = (paths: IssueRuntimePaths): IssueRuntimePaths => {
  if (!existsSync(paths.start)) return paths;
  const start = lookupStartHeader(paths);
  if (start.completesRoot === undefined || resolve(start.completesRoot) === paths.completesRoot) return paths;
  return issueRuntimePaths(paths.coordRoot, paths.issue, start.completesRoot);
};

/** Explicit runtime overrides outside the installed workspace keep their own scope. */
export const legacyRoot = (runtimeRoot: string, configPath: string, project: string): string | null => {
  const workspace = workspaceLocationFromConfig(configPath, project);
  return workspace.layout === "nested" && resolve(runtimeRoot) === workspace.workspaceRoot ? workspace.coordRoot : null;
};

export const matchesConfig = (paths: IssueRuntimePaths, configPath: string): boolean => {
  if (!existsSync(paths.start)) return false;
  const start = lookupStartHeader(paths);
  return resolve(start.configPath) === resolve(configPath);
};

// The outer root can contain unrelated flat products. Only adopt positively
// identified issues during discovery. Explicit issue lookups stay strict.
export const matchingLegacyIssues = (outer: string, configPath: string): number[] =>
  listIssueNumbersInWorkspace(outer).filter(issue => {
    try { return matchesConfig(issueRuntimePaths(outer, issue), configPath); }
    catch (error) {
      if (error instanceof IssueStateReadError) return false;
      throw error;
    }
  });

export class RuntimeConflict extends Error {}

/** Find durable state for product-resolved commands, including old nested installs. */
export const existingIssueRuntime = (resolution: {
  runtimeRoot: string; configPath: string; config: CoordinatorConfig;
}, issue: number): IssueRuntimePaths | null => {
  const current = issueRuntimePaths(resolution.runtimeRoot, issue);
  const currentMatches = matchesConfig(current, resolution.configPath);
  const outer = legacyRoot(resolution.runtimeRoot, resolution.configPath, resolution.config.project);
  const legacy = outer ? issueRuntimePaths(outer, issue) : null;
  if (legacy && matchesConfig(legacy, resolution.configPath)) {
    if (currentMatches) {
      throw new RuntimeConflict(
        `Issue ${issue} has both workspace-scoped and legacy runtime state for ${resolution.config.project}; ` +
          "remove or archive the stale copy before continuing."
      );
    }
    return withStoredMailbox(legacy);
  }
  if (currentMatches) return withStoredMailbox(current);
  if (existsSync(current.start)) {
    throw new RuntimeConflict(`Issue ${issue} runtime at ${current.issueRoot} belongs to a different workspace.`);
  }
  return null;
};

export const recordOwnerWorkspace = (productRoot: string, configPath: string): void => {
  const root = worktreeRoot(resolve(productRoot));
  if (root === null) throw new Error(`${productRoot} is not a Git worktree.`);
  const config = readConfig(resolve(configPath));
  if (config.coordination === undefined || !sameExistingPath(config.coordination.productRoot, root)) {
    throw new Error(`Workspace config ${configPath} is not installed for product worktree ${root}.`);
  }
  localConfigSet(productRoot, OWNER_WORKSPACE_CONFIG_KEY, resolve(configPath));
};

export const clearOwnerWorkspace = (productRoot: string, configPath: string): void => {
  const configured = localConfigGet(productRoot, OWNER_WORKSPACE_CONFIG_KEY);
  if (
    configured !== null &&
    (resolve(configured) === resolve(configPath) ||
      (isAbsolute(configured) && existsSync(configured) && existsSync(configPath) && sameExistingPath(configured, configPath)))
  ) {
    localConfigUnset(productRoot, OWNER_WORKSPACE_CONFIG_KEY);
  }
};

export const clearOwnerWorkspaceLocator = (productRoot: string): void => {
  if (localConfigGet(productRoot, OWNER_WORKSPACE_CONFIG_KEY) !== null) {
    localConfigUnset(productRoot, OWNER_WORKSPACE_CONFIG_KEY);
  }
};

const ownerLocation = (root: string, configured: string | null, load: typeof readConfig): WorkspaceLocation => {
  if (configured === null) {
    throw new Error(
      `${root} is not onboarded in this worktree. Run \`coord onboard ${root}\`, or pass --product for an onboarded repository.`
    );
  }
  if (!isAbsolute(configured) || !existsSync(configured)) {
    throw new Error(
      `${OWNER_WORKSPACE_CONFIG_KEY} points at missing workspace config '${configured}'. Re-run \`coord onboard ${root}\`.`
    );
  }
  const config = load(configured);
  if (config.coordination === undefined || !sameExistingPath(config.coordination.productRoot, root)) {
    throw new Error(
      `${OWNER_WORKSPACE_CONFIG_KEY} points at a workspace for another repository. Re-run \`coord onboard ${root}\`.`
    );
  }
  return workspaceLocationFromConfig(configured, config.project);
};

const requireWorktree = (cwd: string) => {
  const root = worktreeRoot(resolve(cwd));
  if (root === null) throw new Error(`${cwd} is not a Git worktree; run from an onboarded repository or pass --product <repository-path>.`);
  return root;
};

export const resolveWorkspaceFromProduct = (productOrClone: string, load = readConfig): WorkspaceLocation => {
  const root = requireWorktree(productOrClone);
  return ownerLocation(root, localConfigGet(root, OWNER_WORKSPACE_CONFIG_KEY), load);
};

/** Owner commands may infer context only from a validated owner or registered clone locator. */
export const resolveWorkspaceFromWorktree = (cwd: string, load = readConfig): WorkspaceLocation => {
  const root = requireWorktree(cwd);
  const owner = localConfigGet(root, OWNER_WORKSPACE_CONFIG_KEY);
  const configured = localConfigGet(root, "coord.workspaceConfig");
  if (configured === null) return ownerLocation(root, owner, load);
  if (owner !== null &&
      (!isAbsolute(owner) || !isAbsolute(configured) || !sameExistingPath(owner, configured))) {
    throw new Error("This worktree has owner and agent locators for different workspaces; pass --product or --coord-runtime explicitly, or repair the installation.");
  }
  // When both locators agree, validate both roles rather than hiding stale agent wiring.
  const ownerWorkspace = owner === null ? null : ownerLocation(root, owner, load);
  if (!isAbsolute(configured) || !existsSync(configured)) throw new Error("This agent's workspace locator is missing or invalid; pass --coord-runtime or repair the installation.");
  const config = load(configured);
  const id = localConfigGet(root, "consensus.agentId");
  if (!config.agents.some((agent) => agent.id === id && sameExistingPath(resolve(dirname(configured), agent.root), root))) {
    throw new Error("This workspace locator belongs to a different agent/repository; pass --coord-runtime or repair the installation.");
  }
  return ownerWorkspace ?? workspaceLocationFromConfig(configured, config.project);
};
