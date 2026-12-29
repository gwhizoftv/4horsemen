import { appendFileSync, cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterEach, vi } from "vitest";
import { install, uninstall } from "../../src/install.js";
import {
  agentCloneDirectory, agentLabel, buildWorkspaceConfig, effectOptions, resolveRealGit, writeAgentLauncher, writeGitWrapper,
  type EffectOptions, type WorkspaceConfigInput
} from "../../src/setupWorkspace.js";
import type { CoordinatorConfig } from "../../src/state.js";
import { syncAgentLifecycleHooks } from "../../src/agentHookSync.js";
import { syncClaudeStatusLine } from "../../src/claudeStatusLine.js";
import { canonicalSourceDigest, writeCloneHooks, type HookMode } from "../../src/hookSync.js";
import { plainClone, plainGitDir } from "./plainClones.js";
import {
  declaredChecks,
  ensureBuilt,
  git,
  makeGitRepo,
  makeLocalProduct,
  makeProduct,
  makeTempDirectory,
  seedTrackingRef,
  passingVerify,
  repoRoot,
  silence,
  writeDeclaration,
  type LocalProduct,
  type ProductFixture,
  type ProductKind,
  type TempDirectory
} from "./workspaceFixture.js";

const fixtures: TempDirectory[] = [];
const track = <T extends TempDirectory>(fixture: T): T => {
  fixtures.push(fixture);
  return fixture;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

export const tempDirectory = () => track(makeTempDirectory());

export const tempProject = () => {
  const { workspaceRoot } = tempDirectory();
  const productRoot = join(workspaceRoot, "myserver");
  mkdirSync(productRoot);
  return { workspaceRoot, productRoot };
};

export const gitRepo = () => track(makeGitRepo());

/** Effects that are applied, with their log lines and changes kept for assertions. */
export const recordedEffects = (dryRun = false): EffectOptions & { lines: string[] } => {
  const { log, lines } = silence();
  return { ...effectOptions(log, dryRun), lines };
};

/**
 * A `git` for code that asks about a repository the test does not have. It
 * answers config reads from this table and the installer's preflight questions,
 * and fails loudly on anything else, so no test can come to rely on it for
 * behavior that belongs to Git.
 */
export const fakeGit = (bin: string, config: Record<string, string> = {}): string => {
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
  mkdirSync(bin, { recursive: true });
  const path = join(bin, "git");
  writeFileSync(path, [
    "#!/bin/sh",
    'case "$1 $2" in',
    '  "config --local"|"config --get")',
    '    for key; do :; done',
    '    case "$key" in',
    ...Object.entries(config).map(([key, value]) => `      ${quote(key)}) printf '%s\\n' ${quote(value)} ;;`),
    "      *) exit 1 ;;",
    "    esac ;;",
    '  "rev-parse --show-toplevel") pwd -P ;;',
    '  "check-ref-format --branch") printf \'%s\\n\' "$3" ;;',
    '  "rev-parse --verify"|"ls-files --stage") ;;',
    '  *) echo "fake git cannot answer: $*" >&2; exit 99 ;;',
    "esac", ""
  ].join("\n"), { mode: 0o755 });
  return path;
};

/** Put `fakeGit` first on PATH for code that runs in this process. */
export const useFakeGit = (config: Record<string, string> = {}): void => {
  resolveRealGit(); // Remembered per process, so a later test's shim must not be given this fake.
  const bin = join(tempDirectory().workspaceRoot, "fake-git");
  fakeGit(bin, config);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
};

/** The two files `install` generates for an agent, written to a plain directory. */
export const generatedFiles = (clone: string, agent: string, options: EffectOptions = recordedEffects()): string => {
  mkdirSync(clone, { recursive: true });
  writeAgentLauncher({ installRoot: repoRoot, clone, agent, label: agentLabel(agent), baseBranch: "main", options });
  writeGitWrapper({ installRoot: repoRoot, clone, options });
  return join(clone, `start-${agent}.sh`);
};

/** Append keys to a repository's config without one Git process per key. */
export const addConfig = (repo: string, values: Record<string, string>): void => {
  appendFileSync(join(repo, ".git/config"), Object.entries(values).map(([key, value]) => {
    const [section, name] = key.split(".") as [string, string];
    return `[${section}]\n\t${name} = ${JSON.stringify(value)}\n`;
  }).join(""));
};

type Stamp = NonNullable<CoordinatorConfig["coordination"]>;

/** The config `install` writes, for tests about reading, keeping or removing a workspace rather than about its clones. */
export const configuredWorkspace = (input: {
  agents?: string[]; coordRoot?: string; productRoot?: string; configPath?: string;
  config?: Partial<WorkspaceConfigInput>; stamp?: Partial<Stamp>;
} = {}) => {
  const productRoot = input.productRoot ?? tempProject().productRoot;
  const workspaceRoot = dirname(productRoot);
  const coordRoot = input.coordRoot ?? tempDirectory().workspaceRoot;
  const configPath = input.configPath ?? join(coordRoot, "config.json");
  const agents = input.agents ?? ["claude"];
  const project = productRoot.slice(workspaceRoot.length + 1);
  const base: WorkspaceConfigInput = {
    project, origin: join(workspaceRoot, "unused.git"), baseBranch: "main", agents, profile: "solo", cloneRoot: workspaceRoot,
    workspaceDir: dirname(configPath), declared: { checks: declaredChecks, verify: passingVerify },
    proposal: { workflowCriticalPrefixes: [], workflowCriticalFiles: [] }, completesRoot: join(workspaceRoot, "completes"), ...input.config
  };
  const stamp: Stamp = {
    installRoot: repoRoot, cliEntry: join(repoRoot, "dist/main.js"), version: "0.0.0", commit: "a".repeat(40), canonicalDigest: "b".repeat(64),
    installedAt: "2026-12-29T00:00:00.000Z", productRoot, cloneRoot: workspaceRoot, vendored: false, bootstrapped: false,
    ownsInstallRoot: false, wroteProductIgnore: false, wroteAgentsMd: false, ...input.stamp
  };
  const build = (overrides: Partial<WorkspaceConfigInput> = {}) => buildWorkspaceConfig({ ...base, ...overrides }, stamp);
  const save = (config: CoordinatorConfig) => {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(config));
  };
  const config = build();
  save(config);
  return { workspaceRoot, productRoot, coordRoot, configPath, config, build, save,
    clones: agents.map((agent) => agentCloneDirectory(workspaceRoot, project, agent)) };
};

const agentSettings = (agent: string, workspace: { configPath: string; config: CoordinatorConfig }): Record<string, string> => ({
  "consensus.agentId": agent, "consensus.agentLabel": agentLabel(agent), "consensus.sharedBranch": "main", "consensus.remoteName": "origin",
  "coord.installRoot": workspace.config.coordination!.installRoot, "coord.cliEntry": workspace.config.coordination!.cliEntry,
  "coord.workspaceConfig": workspace.configPath, "coord.completesRoot": workspace.config.completesRoot!
});

/**
 * What `install` leaves behind, written by its own helpers into plain folders:
 * the workspace config, and for each agent a clone with its launcher, Git shim,
 * hooks, vendor hooks and settings. The install root is a plain folder too,
 * linked to this checkout's sources. For a test file that mocks `gitExec` with
 * `withPlainClones`; test/doctor.test.ts holds it to a real install's health.
 */
export const plainInstall = ({ agents = ["claude"], declared = { checks: declaredChecks, verify: passingVerify }, mode = "shim" }: {
  agents?: string[]; declared?: WorkspaceConfigInput["declared"]; mode?: HookMode;
} = {}) => {
  const cliEntry = ensureBuilt(), commit = "c".repeat(40), installRoot = join(tempDirectory().workspaceRoot, "coordination");
  mkdirSync(installRoot);
  for (const name of ["githooks", "templates", "scripts"]) symlinkSync(join(repoRoot, name), join(installRoot, name));
  plainClone(installRoot, {}, { commit });
  const canonicalDigest = canonicalSourceDigest(installRoot);
  const workspace = configuredWorkspace({ agents, config: { origin: "https://github.com/example/myserver.git", declared },
    stamp: { installRoot, cliEntry, commit, canonicalDigest, vendored: mode === "vendor" } });
  plainClone(workspace.productRoot, { "remote.origin.url": workspace.config.origin }, { branch: "main" });
  const options = recordedEffects();
  for (const [index, agent] of agents.entries()) {
    const clone = workspace.clones[index]!;
    const launcher = generatedFiles(clone, agent, options);
    const { "coord.installRoot": root, ...settings } = agentSettings(agent, workspace);
    plainClone(clone, mode === "vendor" ? settings : { ...settings, "coord.installRoot": root! }, { branch: "main" });
    syncAgentLifecycleHooks({ clone, agent, cliEntry, options });
    if (agent === "claude") syncClaudeStatusLine({ clone, cliEntry, options, home: null, launcher });
    writeCloneHooks({ clone, installRoot, version: "0.0.0", sourceCommit: commit, canonicalDigest, mode, dryRun: false });
  }
  return { ...workspace, installRoot, clone: workspace.clones[0]!, hooksDir: join(plainGitDir(workspace.clones[0]!), "hooks") };
};

/** Turn one clone of a `plainInstall` into a repository with a commit, for what Git tracks or cannot read. */
export const intoRepository = (workspace: { configPath: string; config: CoordinatorConfig }, clone: string, agent: string, branch = "main"): void => {
  git(clone, "init", "-q", `--initial-branch=${branch}`);
  addConfig(clone, agentSettings(agent, workspace));
  git(clone, "commit", "-q", "--allow-empty", "-m", "base");
  cpSync(join(clone, "plain-git-dir/hooks"), join(clone, ".git/hooks"), { recursive: true });
  rmSync(join(clone, "plain-git-dir"), { recursive: true });
};

/** Pass installer preflight without seeding shared history or contacting a server. */
export const localProduct = (kind: ProductKind = "go") => {
  ensureBuilt();
  const fixture = track(makeLocalProduct(kind));
  git(fixture.productRoot, "remote", "add", "origin", join(fixture.workspaceRoot, "unused.git"));
  return fixture;
};

export const trackedProduct = (kind: ProductKind = "go", name?: string) => {
  ensureBuilt();
  return track(seedTrackingRef(makeLocalProduct(kind, name)));
};

export const product = (kind: ProductKind = "go"): ProductFixture => {
  ensureBuilt();
  return track(makeProduct(kind));
};

type InstallPaths = Pick<LocalProduct, "workspaceRoot" | "productRoot" | "coordRoot">;

export const installOnce = (
  fixture: InstallPaths,
  overrides: Partial<Parameters<typeof install>[0]> = {}
): ReturnType<typeof install> => {
  const io = silence();
  return install({
    installRoot: repoRoot,
    productRoot: fixture.productRoot,
    coordRoot: fixture.coordRoot,
    agents: ["claude"],
    profile: "solo",
    writeProduct: false,
    vendor: false,
    bootstrap: false,
    dryRun: false,
    log: io.log,
    declarePath: writeDeclaration(fixture.workspaceRoot, { checks: declaredChecks, verify: passingVerify }),
    // Never the owner's real home: an Antigravity install writes user-global settings there.
    home: join(fixture.workspaceRoot, "home"),
    ...overrides
  });
};

export const uninstallOnce = (fixture: InstallPaths, overrides: Partial<Parameters<typeof uninstall>[0]> = {}) =>
  uninstall({
    coordRoot: fixture.coordRoot,
    productRoot: fixture.productRoot,
    deleteClones: false,
    wipeRuntime: false,
    deleteCoordination: false,
    force: false,
    dryRun: false,
    log: silence().log,
    home: join(fixture.workspaceRoot, "home"),
    ...overrides
  });
