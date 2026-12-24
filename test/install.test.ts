import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAgentIssueBranches } from "../src/prepareAgentBranch.js";
import { syncAgentTrust } from "../src/agentTrust.js";
import { assertInstallDeletionAllowed, install, uninstall } from "../src/install.js";
import {
  chooseImportWindowCall,
  chooseImportWindowHandlerSource,
  pathTerminalProfileHost,
  type TerminalProfileHost
} from "../src/terminalProfiles.js";
import { readConfig } from "../src/state.js";
import { cloneGitHubWiringProblem } from "../src/setupWorkspace.js";
import { nestedConfigPath } from "../src/workspace.js";
import { DEFAULT_CLONE_IGNORES } from "../src/productIgnore.js";
import {
  declaredChecks,
  ensureBuilt,
  git,
  makeProduct,
  passingVerify,
  repoRoot,
  silence,
  tryGit,
  writeDeclaration,
  type ProductFixture
} from "./support/workspaceFixture.js";

const fixtures: ProductFixture[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

const product = (kind: "go" | "plain" = "go"): ProductFixture => {
  ensureBuilt();
  const fixture = makeProduct(kind);
  fixtures.push(fixture);
  return fixture;
};

const installOnce = (
  fixture: ProductFixture,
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

describe("coord install — two-mode footprint", () => {
  it("uses the selected pnpm in setup helpers without enabling Corepack, and keeps dry-run inert", () => {
    const fixture = product("plain");
    const bin = join(fixture.workspaceRoot, "native-pnpm");
    const pnpmLog = join(fixture.workspaceRoot, "pnpm.log");
    const corepackLog = join(fixture.workspaceRoot, "corepack.log");
    mkdirSync(bin);
    writeFileSync(join(fixture.productRoot, "package.json"), JSON.stringify({ name: "native-pnpm-fixture" }));
    writeFileSync(join(fixture.productRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    writeFileSync(join(bin, "pnpm"), '#!/bin/sh\nprintf "%s\\n" "$PWD" "$*" >"$SETUP_PNPM_LOG"\n', { mode: 0o700 });
    writeFileSync(join(bin, "corepack"), '#!/bin/sh\necho invoked >"$SETUP_COREPACK_LOG"\nexit 42\n', { mode: 0o700 });
    const setup = (dryRun: boolean) => spawnSync("bash", ["-c",
      '. "$1"; CLONE_DIR="$2"; DRY_RUN="$3"; common_detect_project',
      "_", join(repoRoot, "scripts/setup_common.sh"), fixture.productRoot, String(dryRun)], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, SETUP_PNPM_LOG: pnpmLog, SETUP_COREPACK_LOG: corepackLog }
    });

    const dryRun = setup(true);
    expect(dryRun.status, dryRun.stderr).toBe(0);
    expect(dryRun.stdout).toContain("DRY-RUN:");
    expect(existsSync(pnpmLog)).toBe(false);
    expect(existsSync(corepackLog)).toBe(false);

    const installed = setup(false);
    expect(installed.status, installed.stderr).toBe(0);
    expect(existsSync(corepackLog)).toBe(false);
    expect(readFileSync(pnpmLog, "utf8")).toBe(`${fixture.productRoot}\ninstall --frozen-lockfile\n`);
  });

  it("isolates its bootstrap Node PATH from the product environment", () => {
    const fixture = product();
    const oldBin = join(fixture.workspaceRoot, "old-node");
    mkdirSync(oldBin);
    writeFileSync(join(oldBin, "node"), "#!/bin/sh\necho v16.18.0\n", { mode: 0o700 });
    const productPath = `${oldBin}${delimiter}${process.env.PATH ?? ""}`;
    vi.stubEnv("PATH", productPath);
    const original = childProcess.spawnSync;
    const paths: (string | undefined)[] = [];
    const commands: unknown[] = [];
    const spy = vi.spyOn(childProcess, "spawnSync").mockImplementation((command, args, options) => {
      if (command !== "pnpm") return original(command, args, options);
      commands.push(args);
      paths.push(options?.env?.PATH);
      return { pid: 0, output: [], stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), status: 0, signal: null };
    });
    syncBuiltinESMExports();
    try {
      installOnce(fixture, { bootstrap: true });
      expect(commands).toEqual([["install", "--frozen-lockfile"], ["build"]]);
      expect(paths).toEqual(Array(2).fill(`${dirname(process.execPath)}${delimiter}${productPath}`));
      expect(process.env.PATH).toBe(productPath);
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
      vi.unstubAllEnvs();
    }
  });

  it("persists parent trust for all vendors while preserving existing settings and repeat-install bytes", () => {
    const fixture = product();
    // Outside the product parent: a home inside it is never trusted as one.
    const home = join(product().workspaceRoot, "home");
    const parent = realpathSync(fixture.workspaceRoot);
    const codexConfig = join(home, ".codex/config.toml");
    const claudeConfig = join(home, ".claude.json");
    const agyConfig = join(home, ".gemini/antigravity-cli/settings.json");
    mkdirSync(dirname(codexConfig), { recursive: true });
    mkdirSync(dirname(agyConfig), { recursive: true });
    writeFileSync(codexConfig, `model = "owner-model"\n[projects.'${parent}'] # keep this table\ntrust_level = "untrusted"\nowner_setting = true\n`);
    writeFileSync(claudeConfig, JSON.stringify({ theme: "dark", projects: { [parent]: { allowedTools: ["Read"] } } }));
    writeFileSync(agyConfig, JSON.stringify({ model: "owner-model", allowNonWorkspaceAccess: false, trustedWorkspaces: ["/owner/notes"] }));
    const agents = ["claude", "codex", "grok", "antigravity"];
    const messages: string[] = [];
    installOnce(fixture, { agents, home, log: (text) => messages.push(text) });
    // Grok's trust is requested at launch for its one clone: disclosed here, never written.
    expect(messages.join("")).toContain(`Selecting Grok trusts ${join(parent, "myserver-grok")}`);
    for (const vendor of [".cursor", ".grok"]) expect(existsSync(join(home, vendor))).toBe(false);
    const codex = readFileSync(codexConfig, "utf8");
    expect(codex).toContain('model = "owner-model"');
    expect(codex).toContain(`projects.'${parent}'] # keep this table\ntrust_level = "trusted"\nowner_setting = true`);
    expect(codex).toContain(`[projects.${JSON.stringify(join(parent, "myserver-codex"))}]\ntrust_level = "trusted"`);
    expect(JSON.parse(readFileSync(claudeConfig, "utf8"))).toMatchObject({ theme: "dark", projects: {
      [parent]: { hasTrustDialogAccepted: true, allowedTools: ["Read"] },
      [join(parent, "myserver-claude")]: { hasTrustDialogAccepted: true }
    } });
    expect(JSON.parse(readFileSync(agyConfig, "utf8"))).toMatchObject({
      model: "owner-model", allowNonWorkspaceAccess: false, trustedWorkspaces: ["/owner/notes", parent]
    });
    const paths = [codexConfig, claudeConfig, agyConfig];
    const bytes = paths.map((path) => readFileSync(path, "utf8"));
    const repeated = installOnce(fixture, { agents, home });
    expect(repeated.changes.filter((entry) => entry.includes("folder trust"))).toEqual([]);
    expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(bytes);
  }, 30_000);

  it("shares trust with setup scripts, respects vendor homes, and makes dry-run write nothing", () => {
    const fixture = product();
    const parent = realpathSync(fixture.workspaceRoot);
    const home = join(parent, "isolated-home");
    const options = { dryRun: true, log: () => undefined, changes: [] as string[] };
    for (const agent of ["claude", "codex", "antigravity"]) {
      syncAgentTrust({ agent, productRoot: realpathSync(fixture.productRoot), clone: join(parent, `myserver-${agent}`), home, options });
      expect(readFileSync(join(repoRoot, `scripts/setup_${agent}.sh`), "utf8")).toContain("common_configure_trust\n");
    }
    // This artificial home is inside the parent, so trust only each clone.
    expect(options.changes).toHaveLength(3);
    expect(existsSync(home)).toBe(false);
    options.dryRun = false;
    syncAgentTrust({ agent: "claude", productRoot: fixture.productRoot, clone: join(parent, "myserver-claude"), home,
      env: { CLAUDE_CONFIG_DIR: join(parent, "claude-config") }, options });
    expect(existsSync(join(parent, "claude-config/.claude.json"))).toBe(true);
    // Execute the shared setup helper against an installed clone without
    // running the rest of the legacy identity/MCP/permission setup.
    const installed = installOnce(fixture, { agents: ["codex"], home: null });
    const codexHome = join(parent, "codex-config");
    const productBin = join(parent, "product-node");
    mkdirSync(productBin);
    writeFileSync(join(productBin, "node"), "#!/bin/sh\n[ \"$1\" = --version ] || exit 99\necho v16.18.0\n", { mode: 0o700 });
    const setupTrust = (dryRun: boolean) => execFileSync("bash", ["-c",
      '. "$1"; AGENT_NAME=codex; MASTER_ROOT="$2"; CLONE_DIR="$3"; DRY_RUN="$4"; common_configure_trust',
      "_", join(repoRoot, "scripts/setup_common.sh"), fixture.productRoot, installed.clones[0]!, String(dryRun)], {
        env: { ...process.env, CODEX_HOME: codexHome, PATH: `${productBin}:/usr/bin:/bin`, COORD_NODE: process.execPath }, stdio: "pipe"
      });
    setupTrust(true);
    expect(existsSync(codexHome)).toBe(false);
    setupTrust(false);
    expect(readFileSync(join(codexHome, "config.toml"), "utf8")).toContain(`[projects.${JSON.stringify(parent)}]`);
    expect(existsSync(home)).toBe(false);
  });

  it.each(["home", "ancestor", "filesystem root", "shallow folder"])("does not use %s as the shared trusted parent", (layout) => {
    const fixture = product();
    const home = realpathSync(fixture.workspaceRoot);
    const parent = layout === "home" ? home : layout === "ancestor" ? dirname(home) : layout === "filesystem root" ? "/" : "/repos";
    const productRoot = join(parent, "myserver");
    const options = { dryRun: false, log: () => undefined, changes: [] as string[] };
    for (const agent of ["claude", "codex", "antigravity"]) {
      syncAgentTrust({ agent, productRoot, clone: join(parent, `myserver-${agent}`), home, options });
    }
    const claude = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")) as { projects: Record<string, unknown> };
    expect(Object.keys(claude.projects)).toEqual([join(parent, "myserver-claude")]);
    const codex = readFileSync(join(home, ".codex/config.toml"), "utf8");
    expect(codex).not.toContain(`[projects.${JSON.stringify(parent)}]`);
    expect(codex).toContain(`[projects.${JSON.stringify(join(parent, "myserver-codex"))}]`);
    const agy = JSON.parse(readFileSync(join(home, ".gemini/antigravity-cli/settings.json"), "utf8")) as { trustedWorkspaces: string[] };
    expect(agy.trustedWorkspaces).toEqual([join(parent, "myserver-antigravity")]);
  });

  it.each(["missing install root", "missing trust module"])("explains setup trust failure for a %s", (scenario) => {
    const fixture = product();
    if (scenario === "missing trust module") git(fixture.productRoot, "config", "coord.installRoot", fixture.workspaceRoot);
    const result = spawnSync("bash", ["-c",
      '. "$1"; AGENT_NAME=codex; MASTER_ROOT="$2"; CLONE_DIR="$2"; common_configure_trust',
      "_", join(repoRoot, "scripts/setup_common.sh"), fixture.productRoot], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ERROR:");
    expect(result.stderr).toContain(scenario === "missing install root" ? "coord install/onboard" : "pnpm build");
  });

  it("adds Codex trust when the same path appears only as an unrelated value", () => {
    const fixture = product();
    // A home outside the parent, so the parent itself is trusted and checked.
    const home = join(product().workspaceRoot, "home");
    const parent = realpathSync(fixture.workspaceRoot);
    const config = join(home, ".codex/config.toml");
    mkdirSync(dirname(config), { recursive: true });
    const root = JSON.stringify(parent);
    const sync = () => syncAgentTrust({ agent: "codex", productRoot: fixture.productRoot, clone: join(parent, "myserver-codex"),
      home, options: { dryRun: false, log: () => undefined, changes: [] } });
    for (const before of [
      `sandbox_workspace_write.writable_roots = [${root}]\n`,
      `[mcp_servers.example]\ncwd = ${root}\n`,
      `[unrelated]\n${root} = "owner value"\nprojects = "owner value"\n`
    ]) {
      writeFileSync(config, before);
      sync();
      expect(readFileSync(config, "utf8")).toContain(before);
      expect(readFileSync(config, "utf8")).toContain(`[projects.${root}]`);
    }
    for (const before of [
      `projects = { ${root} = { trust_level = "untrusted" } }\n`,
      `projects.${root}.trust_level = "untrusted"\n`,
      `projects.${root} = { trust_level = "untrusted" }\n`,
      `[projects]\n${root} = { trust_level = "untrusted" }\n`,
      `[projects]\n${root}.trust_level = "untrusted"\n`
    ]) {
      writeFileSync(config, before);
      expect(sync).toThrow("Cannot update Codex trust");
      expect(readFileSync(config, "utf8")).toBe(before);
    }
  });

  it.each([
    ["claude", ".claude.json", '{"projects": []}'],
    ["antigravity", ".gemini/antigravity-cli/settings.json", '{"trustedWorkspaces": "invalid"}'],
    ["claude", ".claude.json", "not JSON"]
  ])("refuses malformed %s trust settings without replacing them", (agent, relative, contents) => {
    const fixture = product();
    const home = join(fixture.workspaceRoot, "home");
    const path = join(home, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
    expect(() => syncAgentTrust({ agent, productRoot: fixture.productRoot, clone: fixture.productRoot, home,
      options: { dryRun: false, log: () => undefined, changes: [] } })).toThrow();
    expect(readFileSync(path, "utf8")).toBe(contents);
  });

  it("advertises owner-driven manual work after installation", () => {
    const fixture = product();
    const output: string[] = [];
    installOnce(fixture, { log: (message) => output.push(message) });
    expect(output.join("")).toContain("coord manual --product ");
  });

  it("writes per-agent Terminal profile defaults into workspace config", () => {
    const fixture = product();
    const result = installOnce(fixture, {
      agents: ["claude", "codex", "grok", "antigravity"]
    });
    const profiles = Object.fromEntries(
      readConfig(result.configPath).agents.map((agent) => [agent.id, agent.terminalProfile])
    );
    expect(profiles).toEqual({
      claude: "Claude 1",
      codex: "Codex 1",
      grok: "Grok 1",
      antigravity: "Gemini 1"
    });
  });

  it("keeps active identities manual-aware and retires clone instruction writers", () => {
    const retired = spawnSync("bash", [join(repoRoot, "scripts/setup_cursor.sh")], { encoding: "utf8" });
    expect(retired.status).toBe(1);
    expect(retired.stderr).toContain("coord onboard");
    const branches = { codex: "codex/<name>" };
    for (const [agent, branch] of Object.entries(branches)) {
      const source = readFileSync(join(repoRoot, `scripts/setup_${agent}.sh`), "utf8");
      expect(source).toContain("manual chat task");
      expect(source).toContain(branch);
      expect(source).toContain("fabricate coordinator evidence");
      expect(source).toContain("NEVER use --no-verify");
      expect(source).toContain("action.md");
      expect(source).toContain("protocol.md");
      expect(source).not.toContain("Session start: ");
    }
    for (const agent of ["claude", "antigravity"]) {
      const source = readFileSync(join(repoRoot, `scripts/setup_${agent}.sh`), "utf8");
      expect(source).not.toMatch(/(?:CLAUDE|GEMINI|AGENT_IDENTITY)\.md/i);
    }
  });

  it("leaves the product master with an empty git status", () => {
    const fixture = product();
    installOnce(fixture);
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
    expect(existsSync(join(fixture.productRoot, "githooks"))).toBe(false);
    expect(existsSync(join(fixture.productRoot, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(fixture.productRoot, ".gitignore"))).toBe(false);
  });

  it("leaves a fresh human clone with no coordination hooks and no new obligations", () => {
    const fixture = product();
    installOnce(fixture);

    const humanClone = join(fixture.workspaceRoot, "human");
    git(fixture.workspaceRoot, "clone", "-q", fixture.originPath, humanClone);
    git(humanClone, "config", "user.name", "Human");
    git(humanClone, "config", "user.email", "human@example.com");

    expect(existsSync(join(humanClone, ".git", "hooks", "coord-hooks.json"))).toBe(false);
    expect(existsSync(join(humanClone, ".git", "hooks", "pre-commit"))).toBe(false);

    // On main, with no agent prefix, and with no coordination anywhere on PATH.
    writeFileSync(join(humanClone, "notes.txt"), "human edit\n");
    git(humanClone, "add", "-A");
    const committed = tryGit(humanClone, "commit", "-qm", "just a normal commit");
    expect(committed.exitCode).toBe(0);
    expect(`${committed.stdout}${committed.stderr}`).not.toContain("coordination");
  });

  it("wires the agent clone rather than the product", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const clone = result.clones[0] as string;

    expect(existsSync(join(clone, ".git", "hooks", "pre-commit"))).toBe(true);
    expect(existsSync(join(clone, "start-claude.sh"))).toBe(true);
    const launcher = readFileSync(join(clone, "start-claude.sh"), "utf8");
    expect(launcher).toContain("Owner-driven manual mode");
    expect(launcher).toContain("claude/<name>");
    expect(launcher).toContain('exec "${coord_agent_cmd[@]}" --permission-mode auto');
    expect(git(clone, "config", "--local", "--get", "consensus.agentId")).toBe("claude");
    expect(git(clone, "config", "--local", "--get", "coord.installRoot")).toBe(repoRoot);
    expect(git(clone, "config", "--local", "--get", "coord.workspaceConfig")).toBe(result.configPath);
    expect(readConfig(result.configPath).prPolicy).toBe("coord-open-unmerged");
    expect(readFileSync(join(clone, ".git", "info", "exclude"), "utf8")).toContain("/start-*.sh");
    for (const name of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "AGENT_IDENTITY.md"]) {
      expect(existsSync(join(clone, name))).toBe(false);
      expect(DEFAULT_CLONE_IGNORES).not.toContain("/" + name);
      expect(DEFAULT_CLONE_IGNORES).not.toContain(name);
    }
  });

  it.each([false, true])("keeps tracked instructions and hooks clean through uninstall (case aliases %s)", aliases => {
    const f = product("plain");
    const agents = ["codex", "antigravity", "claude", "grok"];
    const names = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "AGENT_IDENTITY.md",
      ".codex/hooks.json", ".agents/hooks.json", ".claude/settings.local.json", ".grok/hooks/coord.json"]
      .map(name => aliases ? name.toUpperCase() : name);
    for (const name of names) {
      mkdirSync(dirname(join(f.productRoot, name)), { recursive: true });
      writeFileSync(join(f.productRoot, name), `owner ${name}\n`);
    }
    git(f.productRoot, "add", "-f", ...names);
    git(f.productRoot, "commit", "-qm", "owner files");
    git(f.productRoot, "push", "-q", "origin", "main");
    const baselineSha = git(f.productRoot, "rev-parse", "HEAD");
    const index = git(f.productRoot, "ls-files", "-s", "-v");
    const { clones } = installOnce(f, { agents });
    const unchanged = () => {
      for (const clone of clones) {
        expect(git(clone, "ls-files", "-s", "-v")).toBe(index);
        expect(git(clone, "status", "--porcelain")).toBe("");
        const entries = readdirSync(clone, { recursive: true, encoding: "utf8" });
        for (const name of names) {
          expect(entries.filter(path => path.toLowerCase() === name.toLowerCase())).toEqual([name]);
          expect(readFileSync(join(clone, name), "utf8")).toBe(`owner ${name}\n`);
        }
      }
    };
    unchanged();
    installOnce(f, { agents });
    unchanged();
    prepareAgentIssueBranches({ agents: agents.map((id, i) => ({ id, root: clones[i]! })), issue: 295,
      branchTemplate: "issue-{issue}/{agent}", baselineSha, baseBranch: "main" });
    unchanged();
    const { kept } = uninstallOnce(f);
    for (const path of names.slice(4)) expect(kept.join("\n")).toContain(`Git tracks ${path}`);
    unchanged();
  }, 30_000);

  it.each(["edited", "tracked"])("preserves and reports a %s Git shim", state => {
    const f = product();
    const clone = installOnce(f).clones[0]!;
    const path = join(clone, ".coord/bin/git");
    if (state === "edited") writeFileSync(path, "# owner edits\n", { flag: "a" });
    else git(clone, "add", "-f", "--", ".coord/bin/git");
    const before = readFileSync(path);
    expect(uninstallOnce(f).kept.join("\n")).toContain(path);
    expect(readFileSync(path)).toEqual(before);
  });

  it("seeds new agent clones from origin, not diverged local product main", () => {
    const fixture = product();
    writeFileSync(join(fixture.productRoot, "local-only.txt"), "should not seed clones\n");
    git(fixture.productRoot, "add", "local-only.txt");
    git(fixture.productRoot, "commit", "-qm", "local-only product commit");
    const result = installOnce(fixture);
    const clone = result.clones[0] as string;
    expect(existsSync(join(clone, "local-only.txt"))).toBe(false);
    expect(git(clone, "rev-parse", "HEAD")).toBe(git(fixture.originPath, "rev-parse", "refs/heads/main"));
    expect(git(clone, "remote", "get-url", "origin")).toBe(fixture.originPath);
  });

  it("binds clones to a selected GitHub account without storing a token, keeps it on reinstall, and removes it on uninstall", () => {
    const fixture = product();
    const origin = "https://acct@github.com/example/myserver.git";
    const bin = join(fixture.workspaceRoot, "fake-gh");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), [
      "#!/bin/sh",
      'if [ "$1 $2" = "auth token" ] && [ "$6" = acct ] && [ -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]; then echo selected-token',
      'elif [ "$1 $2" = "api user" ] && [ "$GH_TOKEN" = selected-token ]; then echo \'{"login":"Acct","id":42}\'',
      "else exit 2; fi", ""
    ].join("\n"), { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    vi.stubEnv("GH_TOKEN", "unrelated-token");
    const helper = "credential.https://github.com.helper";
    const coordHelper = `!'${join(repoRoot, "scripts/lib/node-runtime.sh")}' --fallback-node '${process.execPath}' '${join(repoRoot, "dist", "main.js")}' auth git-credential --account acct`;
    const helpers = () => tryGit(clone, "config", "--local", "--get-all", helper).stdout.split("\n").slice(0, -1);
    const result = installOnce(fixture, { origin, githubAccount: "acct" });
    const clone = result.clones[0] as string;
    expect(readConfig(result.configPath).github).toEqual({ account: "acct", profile: { login: "Acct", id: 42 } });
    expect(git(clone, "config", "--local", "user.name")).toBe("Acct");
    expect(git(clone, "config", "--local", "user.email")).toBe("42+Acct@users.noreply.github.com");
    expect(git(clone, "config", "--local", "--get", "coord.githubAccount")).toBe("acct");
    expect(helpers()).toEqual(["", coordHelper]);
    expect(cloneGitHubWiringProblem(clone, "acct")).toBeNull();
    const launcher = readFileSync(join(clone, "start-claude.sh"), "utf8");
    expect(launcher).toContain('gh auth token --hostname github.com --user "$coord_github_account"');
    expect(launcher).not.toMatch(/GH_TOKEN=["']?[A-Za-z0-9_]{8,}/);

    // The saved profile suffices for direct repairs even when gh is unavailable.
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
    // A repair run without the option keeps the selection (dry run: no fetch from github.com).
    expect(installOnce(fixture, { origin, dryRun: true }).changes).toEqual([]);

    // An owner's own helper survives a real repair (fetch redirected to the local origin) and
    // stays ahead of coord's reset; a later reset would defeat coord's helper and is reported.
    const mirror = join(fixture.coordRoot, "mirror.git");
    git(fixture.coordRoot, "init", "--bare", mirror);
    git(clone, "config", "--local", "user.name", "Stale");
    expect(installOnce(fixture, { origin, dryRun: true }).changes.length).toBeGreaterThan(0);
    expect(git(clone, "config", "--local", "user.name")).toBe("Stale");
    expect(tryGit(mirror, "config", "--local", "--get", "user.name").exitCode).toBe(1);
    git(clone, "config", `url.${fixture.originPath}.insteadOf`, origin);
    git(clone, "config", "--local", "--add", helper, "cache --timeout=42");
    installOnce(fixture, { origin });
    expect(git(clone, "config", "--local", "user.name")).toBe("Acct");
    expect(git(mirror, "config", "--local", "user.email")).toBe("42+Acct@users.noreply.github.com");
    expect(helpers()).toEqual(["cache --timeout=42", "", coordHelper]);
    expect(installOnce(fixture, { origin }).changes).toEqual([]);
    git(clone, "config", "--local", "--add", helper, "");
    expect(cloneGitHubWiringProblem(clone, "acct")).toMatch(/no effective GitHub credential helper/);

    git(clone, "config", "--local", "user.name", "Owner edit");
    uninstallOnce(fixture);
    expect(git(clone, "config", "--local", "user.name")).toBe("Owner edit");
    expect(tryGit(clone, "config", "--local", "--get", "user.email").exitCode).toBe(1);
    expect(tryGit(mirror, "config", "--local", "--get", "user.email").exitCode).toBe(1);
    expect(tryGit(clone, "config", "--local", "--get", "coord.githubAccount").exitCode).not.toBe(0);
    expect(helpers()).toEqual(["cache --timeout=42", ""]);
  });

  it("launches an agent with the selected account's token only after GitHub accepts it", () => {
    const fixture = product();
    const clone = installOnce(fixture, { origin: "https://github.com/example/myserver.git", githubAccount: "acct", githubProfile: { login: "acct", id: 42 } }).clones[0] as string;
    const bin = join(fixture.workspaceRoot, "fake-bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "gh"), [
      "#!/usr/bin/env bash",
      'case "$1 $2" in',
      '  "auth token") [[ -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}" && "$6" == acct ]] || exit 9; echo selected-token ;;',
      '  "api user") case "$FAKE_GH" in',
      "    ok) echo Acct ;; other) echo someone-else ;;",
      "    revoked) echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1 ;;",
      "    offline) echo 'error connecting to api.github.com' >&2; exit 1 ;;",
      "  esac ;;",
      "  *) exit 8 ;;",
      "esac", ""
    ].join("\n"), { mode: 0o755 });
    writeFileSync(join(bin, "claude"), '#!/usr/bin/env bash\necho "harness GH_TOKEN=$GH_TOKEN GITHUB_TOKEN=${GITHUB_TOKEN:-}"\n', { mode: 0o755 });
    const launch = (mode: string) => spawnSync("bash", [join(clone, "start-claude.sh")], {
      cwd: clone, encoding: "utf8",
      env: { ...process.env, HOME: join(fixture.workspaceRoot, "home"), PATH: `${bin}:${process.env.PATH ?? ""}`, COORD_NODE: join(bin, "node"),
        FAKE_GH: mode, GH_TOKEN: "ambient", GITHUB_TOKEN: "ambient", COORD_ISSUE: "" }
    });

    for (const mode of ["ok", "offline"]) {
      const launched = launch(mode);
      expect(launched.status, launched.stderr).toBe(0);
      expect(launched.stdout).toContain("harness GH_TOKEN=selected-token GITHUB_TOKEN=\n");
    }
    expect(launch("offline").stderr).toContain("WARNING: could not verify GitHub account acct");
    const revoked = launch("revoked");
    expect(revoked.status).toBe(1);
    expect(revoked.stderr).toContain("GitHub authentication for acct has expired or been revoked.\nRun: coord auth login");
    const other = launch("other");
    expect(other.status).toBe(1);
    expect(other.stderr).toContain("authenticates as someone-else");
    for (const refused of [revoked, other]) expect(refused.stdout).not.toContain("harness");
  });

  it("refuses a selected GitHub account on an SSH origin before creating any clone", () => {
    const fixture = product();
    expect(() => installOnce(fixture, { origin: "git@github.com:example/myserver.git", githubAccount: "acct" }))
      .toThrow("needs an https://github.com/");
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });
});

describe("coord install — idempotence", () => {
  it("makes no changes on a second run", () => {
    const fixture = product();
    const first = installOnce(fixture);
    expect(first.changes.length).toBeGreaterThan(0);
    const clone = first.clones[0]!;
    git(clone, "config", "--local", "user.name", "Owner");
    git(clone, "config", "--local", "user.email", "owner@example.com");

    const second = installOnce(fixture);
    expect(second.changes).toEqual([]);
    expect(git(clone, "config", "--local", "user.name")).toBe("Owner");
    expect(git(clone, "config", "--local", "user.email")).toBe("owner@example.com");
  });

  it("dry-run reports work without performing it", () => {
    const fixture = product();
    const dry = installOnce(fixture, { dryRun: true });
    expect(dry.changes.length).toBeGreaterThan(0);
    expect(existsSync(dry.configPath)).toBe(false);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
  });
});

describe("coord install — emitted config", () => {
  it("uses a supplied tracking branch without creating an owner branch", () => {
    const fixture = product();
    const branch = "release/alpha";
    git(fixture.productRoot, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    const result = installOnce(fixture, { baseBranch: branch });
    expect(readConfig(result.configPath).baseBranch).toBe(branch);
    expect(git(result.clones[0]!, "config", "--local", "consensus.sharedBranch")).toBe(branch);
    expect(tryGit(fixture.productRoot, "show-ref", "--verify", `refs/heads/${branch}`).exitCode).not.toBe(0);
    expect(git(fixture.productRoot, "branch", "--show-current")).toBe("main");
  });

  it.each(["bad..branch", "@{-1}", "missing/branch"])("rejects unusable branch %s before clone/config writes", (branch) => {
    const fixture = product();
    // @{-1} is revision shorthand, even when Git can resolve it to a valid branch.
    git(fixture.productRoot, "checkout", "-qb", "feature/work");
    expect(() => installOnce(fixture, { baseBranch: branch })).toThrow(
      branch === "missing/branch" ? /neither a local.*Fetch origin.*--base-branch/ : /Invalid shared branch/
    );
    expect(existsSync(join(fixture.coordRoot, "config.json"))).toBe(false);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });

  it("is accepted by the driver's own config parser unchanged", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const config = readConfig(result.configPath);
    expect(config.project).toBe("myserver");
    expect(config.checks).toEqual(declaredChecks);
    expect(config.coordination?.installRoot).toBe(repoRoot);
    // Independent of `packageVersion`, which is what wrote this field.
    const expected = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { version: string })
      .version;
    expect(config.coordination?.version).toBe(expected);
    expect(config.coordination?.vendored).toBe(false);
    expect(config.agents[0]?.launcher).toBe("start-claude.sh");
  });

  it("installs, preserves and explicitly clears the owner's post-completion hooks", () => {
    const fixture = product();
    const postComplete = [{ name: "grade", argv: ["./grade", "literal *"], timeoutMs: 5000 }, { name: "notify", argv: ["true"] }];
    const declare = (entries: unknown) => writeDeclaration(fixture.workspaceRoot, { checks: [], verify: passingVerify, postComplete: entries }, "owner");
    for (const invalid of [{ argv: [] }, { argv: [" "] }, { argv: ["true"], timeoutMs: 0 }, { argv: ["true"], retry: 1 }]) {
      expect(() => installOnce(fixture, { declarePath: declare([{ name: "invalid", ...invalid }]) })).toThrow(/Invalid --declare/);
    }
    const { configPath } = installOnce(fixture, { declarePath: declare(postComplete) });
    expect(readConfig(configPath).postComplete).toEqual(postComplete);
    installOnce(fixture, { declarePath: undefined });
    expect(readConfig(configPath).postComplete).toEqual(postComplete);
    installOnce(fixture, { declarePath: declare([]) });
    expect(readConfig(configPath).postComplete).toEqual([]);
  });

  it("records the install stamp under coord-runtime, never in the product tree", () => {
    const fixture = product();
    const result = installOnce(fixture);
    expect(result.configPath.startsWith(fixture.coordRoot)).toBe(true);
    expect(result.configPath).toBe(join(fixture.coordRoot, "config.json"));
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
  });

  it("installs a new workspace with intentional empty final checks", () => {
    const fixture = product("plain");
    const result = installOnce(fixture, { declarePath: writeDeclaration(fixture.workspaceRoot, { verify: passingVerify }, "verify-only") });
    expect(readConfig(result.configPath).checks).toEqual([]);
  });
});

describe("coord install — opt-in product changes", () => {
  it("writes the managed ignore block and AGENTS.md only with --write-product", () => {
    const fixture = product();
    installOnce(fixture, { writeProduct: true });
    const ignore = readFileSync(join(fixture.productRoot, ".gitignore"), "utf8");
    expect(ignore).toContain("coordination managed block");
    expect(ignore).toContain("/start-*.sh");
    expect(existsSync(join(fixture.productRoot, "AGENTS.md"))).toBe(true);
    expect(git(fixture.productRoot, "status", "--porcelain")).not.toBe("");
  });

  it.each(["AGENTS.md", "AGENTS.MD"])("preserves existing product %s verbatim", name => {
    const f = product();
    const path = join(f.productRoot, name);
    const original = "# ours\n<!-- coordination protocol — coord install -->\nowner\n<!-- /coordination protocol -->\n";
    writeFileSync(path, original);
    installOnce(f, { writeProduct: true });
    uninstallOnce(f);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(readdirSync(f.productRoot).filter(p => p.toLowerCase() === "agents.md")).toEqual([name]);
  });

  it("leaves an absent but committed case alias absent", () => {
    const f = product();
    writeFileSync(join(f.productRoot, "AGENTS.MD"), "owner");
    git(f.productRoot, "add", "AGENTS.MD");
    git(f.productRoot, "commit", "-qm", "instructions");
    git(f.productRoot, "rm", "-q", "AGENTS.MD");
    installOnce(f, { writeProduct: true });
    expect(existsSync(join(f.productRoot, "AGENTS.md"))).toBe(false);
  });

  it.each(["edited", "tracked", "unchanged"])("only removes untouched product instructions after reinstall (%s)", state => {
    const f = product();
    const path = join(f.productRoot, "AGENTS.md");
    const { configPath } = installOnce(f, { writeProduct: true });
    const before = readFileSync(configPath, "utf8");
    installOnce(f, { writeProduct: true });
    expect(readFileSync(configPath, "utf8")).toBe(before);
    if (state === "edited") writeFileSync(path, "owner");
    if (state === "tracked") git(f.productRoot, "add", "AGENTS.md");
    const bytes = readFileSync(path);
    const { kept } = uninstallOnce(f);
    if (state === "unchanged") expect(existsSync(path)).toBe(false);
    else {
      expect(readFileSync(path)).toEqual(bytes);
      expect(kept.join("\n")).toContain(path);
    }
  });
});

const uninstallOnce = (fixture: ProductFixture, overrides: Partial<Parameters<typeof uninstall>[0]> = {}) =>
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

const expectCoordinationDeletionRefused = (
  fixture: ProductFixture,
  installed: ReturnType<typeof install>
): void => {
  const owned = readConfig(installed.configPath).coordination?.ownsInstallRoot === true;
  expect(() => uninstallOnce(fixture, { deleteCoordination: true })).toThrow(
    owned ? /test run \(VITEST is set\) must not delete/ : /not create the coordination checkout/
  );
  expect(existsSync(join(repoRoot, "package.json"))).toBe(true);
};

describe("install deletion guard", () => {
  it("refuses to delete an install while VITEST is set", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: false,
        cwd: "/elsewhere",
        env: { VITEST: "true" }
      })
    ).toThrow(/test run \(VITEST is set\) must not delete/);
  });

  it("does not treat --force as a test-run escape hatch", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: true,
        cwd: "/elsewhere",
        env: { VITEST: "true" }
      })
    ).toThrow(/test run \(VITEST is set\) must not delete/);
  });

  it("allows a disposable install when COORD_ALLOW_DELETE_INSTALL is set", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: false,
        cwd: "/elsewhere",
        env: { VITEST: "true", COORD_ALLOW_DELETE_INSTALL: "1" }
      })
    ).not.toThrow();
  });

  it("refuses to delete the install that contains cwd unless --force", () => {
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: false,
        cwd: "/tmp/coord-install/src",
        env: {}
      })
    ).toThrow(/current working directory/);
    expect(() =>
      assertInstallDeletionAllowed("/tmp/coord-install", {
        force: true,
        cwd: "/tmp/coord-install/src",
        env: {}
      })
    ).not.toThrow();
  });
});

describe("coord uninstall", () => {
  it("checks all retained indexes before unwiring and allows whole-clone deletion after an index failure", () => {
    const fixture = product();
    const { clones } = installOnce(fixture, { agents: ["codex", "claude"] });
    const hooks = join(clones[0]!, ".codex/hooks.json");
    const before = readFileSync(hooks);
    writeFileSync(join(clones[1]!, ".git/index"), "broken");
    expect(() => uninstallOnce(fixture)).toThrow(/tracked paths/);
    expect(readFileSync(hooks)).toEqual(before);
    expect(existsSync(join(clones[0]!, ".git/hooks/pre-commit"))).toBe(true);
    uninstallOnce(fixture, { deleteClones: true });
    for (const clone of clones) expect(existsSync(clone)).toBe(false);
  });

  it("clears the wiring and the workspace entry, and keeps the clone", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const clone = result.clones[0] as string;

    uninstallOnce(fixture);

    expect(existsSync(clone)).toBe(true);
    expect(existsSync(join(clone, ".coord"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "coord-hooks.json"))).toBe(false);
    expect(existsSync(join(clone, "start-claude.sh"))).toBe(false);
    expect(tryGit(clone, "config", "--local", "--get", "consensus.agentId").exitCode).not.toBe(0);
    expect(readFileSync(join(clone, ".git", "info", "exclude"), "utf8")).not.toContain("coordination managed block");
    expect(existsSync(result.configPath)).toBe(false);
  });

  it("installs the Claude status-line tee in the ignored clone layer and removes it on uninstall", () => {
    const fixture = product();
    const home = join(fixture.workspaceRoot, "owner-home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "echo owner" } }));
    const clone = installOnce(fixture, { home }).clones[0] as string;
    const local = join(clone, ".claude", "settings.local.json");
    const settings = JSON.parse(readFileSync(local, "utf8")) as { statusLine?: { command?: string }; hooks?: unknown };
    expect(settings.statusLine?.command).toBe(join(clone, ".claude", "coord-statusline.sh"));
    expect(readFileSync(join(clone, ".claude", "coord-statusline.sh"), "utf8")).toContain("'echo owner'");
    expect(git(clone, "status", "--porcelain")).toBe("");
    const other = join(clone, ".coord", "owner");
    writeFileSync(other, "preserve");
    uninstallOnce(fixture, { home });
    expect(readFileSync(other, "utf8")).toBe("preserve");
    expect(existsSync(join(clone, ".coord/bin"))).toBe(false);
    expect(existsSync(join(clone, ".claude", "coord-statusline.sh"))).toBe(false);
    expect(existsSync(local) && "statusLine" in (JSON.parse(readFileSync(local, "utf8")) as object)).toBe(false);
  });

  it("removes the managed product ignore block only when the install wrote it", () => {
    const written = product();
    writeFileSync(join(written.productRoot, ".gitignore"), "# product's own\nbuild/\n");
    installOnce(written, { writeProduct: true });
    uninstallOnce(written);
    const remaining = readFileSync(join(written.productRoot, ".gitignore"), "utf8");
    expect(remaining).toContain("build/");
    expect(remaining).not.toContain("coordination managed block");

    const untouched = product();
    writeFileSync(join(untouched.productRoot, ".gitignore"), "# product's own\nbuild/\n");
    git(untouched.productRoot, "add", "-A");
    git(untouched.productRoot, "commit", "-qm", "add ignore");
    installOnce(untouched);
    uninstallOnce(untouched);
    expect(readFileSync(join(untouched.productRoot, ".gitignore"), "utf8")).toBe("# product's own\nbuild/\n");
  });

  it("refuses to delete a dirty clone without --force", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const clone = result.clones[0] as string;
    writeFileSync(join(clone, "cmd", "extra.go"), "package main\n");
    git(clone, "add", "-A");

    expect(() => uninstallOnce(fixture, { deleteClones: true })).toThrow(/uncommitted changes/);
    expect(existsSync(clone)).toBe(true);

    uninstallOnce(fixture, { deleteClones: true, force: true });
    expect(existsSync(clone)).toBe(false);
  });

  it("refuses --delete-coordination for a checkout it did not create", () => {
    const fixture = product();
    const installed = installOnce(fixture);
    expectCoordinationDeletionRefused(fixture, installed);
  });
});

describe("coord install — preflight before effects", () => {
  it("rejects a malformed or duplicated agent id before creating anything", () => {
    const fixture = product();
    expect(() => installOnce(fixture, { agents: ["../../escaped"] })).toThrow(/not a valid agent id/);
    expect(() => installOnce(fixture, { agents: ["claude", "claude"] })).toThrow(/more than once/);
    expect(() => installOnce(fixture, { agents: ["nosuchagent"] })).toThrow(/No launch command/);
    expect(readdirSync(fixture.workspaceRoot).sort()).toEqual(["d.json", "declare.json", "myserver", "myserver-origin.git"].filter((entry) => readdirSync(fixture.workspaceRoot).includes(entry)));
    expect(existsSync(join(fixture.workspaceRoot, "escaped"))).toBe(false);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });

  it("keeps invalid declarations from leaving a wired clone behind", () => {
    const fixture = product("plain");
    expect(() => installOnce(fixture, { declarePath: writeDeclaration(fixture.workspaceRoot, { checks: [{ name: "invalid", argv: [] }] }, "bad-checks") })).toThrow(/Invalid --declare/);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });

  it("refuses to adopt a directory that is not a clone of this product", () => {
    const notARepo = product();
    const path = join(notARepo.workspaceRoot, "myserver-claude");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "UNRELATED.txt"), "someone else's files\n");
    expect(() => installOnce(notARepo)).toThrow(/not the root of a git worktree/);
    expect(readdirSync(path)).toEqual(["UNRELATED.txt"]);

    const wrongOrigin = product();
    const stranger = join(wrongOrigin.workspaceRoot, "myserver-claude");
    git(wrongOrigin.workspaceRoot, "init", "-q", stranger);
    git(stranger, "remote", "add", "origin", "https://example.com/other.git");
    expect(() => installOnce(wrongOrigin)).toThrow(/not of /);
  });

  it("leaves no staging file in the clone during a dry run", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const dry = installOnce(fixture, { dryRun: true });
    expect(dry.changes).toEqual([]);
    expect(readdirSync(result.clones[0] as string).filter((entry) => entry.includes("coord-tmp"))).toEqual([]);
  });
});

describe("coord install — reinstall", () => {
  it("refreshes Claude's native preference in installed launchers with old Node first", () => {
    const fixture = product("plain"), home = join(fixture.workspaceRoot, "home");
    const clone = installOnce(fixture, { home }).clones[0] as string;
    const ownerBin = join(home, ".nvm/versions/node/v16.18.0/bin");
    const coordBin = join(fixture.workspaceRoot, "coord-bin"), localBin = join(home, ".local/bin");
    for (const dir of [ownerBin, coordBin, localBin]) mkdirSync(dir, { recursive: true });
    symlinkSync(process.execPath, join(coordBin, "node"));
    writeFileSync(join(ownerBin, "node"), '#!/bin/sh\necho v16.18.0\n', { mode: 0o755 });
    writeFileSync(join(ownerBin, "claude"), '#!/bin/sh\necho "Error: claude native binary not installed." >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(localBin, "claude"), '#!/bin/sh\nprintf "%s|%s\\n" "$0" "$(node --version)"\n', { mode: 0o755 });
    const path = join(clone, "start-claude.sh");
    const current = readFileSync(path, "utf8");
    // Simulate the pre-#243 embedded helper left by an earlier installation.
    const stale = current.replace(' "$1" == claude ||', "");
    expect(stale).not.toBe(current);
    writeFileSync(path, stale);
    const launch = () => spawnSync("/bin/bash", [path], {
      cwd: clone, encoding: "utf8",
      env: { ...process.env, HOME: home, NVM_DIR: join(home, ".nvm"),
        PATH: `${ownerBin}:${coordBin}:/usr/bin:/bin`, COORD_NODE: join(coordBin, "node"), COORD_ISSUE: "" }
    });
    const broken = launch();
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain("Error: claude native binary not installed.");

    installOnce(fixture, { home });
    const repaired = launch();
    expect(repaired.status, repaired.stderr).toBe(0);
    expect(repaired.stdout).toContain(`${join(localBin, "claude")}|v16.18.0`);
    expect(repaired.stderr).not.toContain("claude native binary not installed");
  });

  it("fast-forwards a clean clone and refuses to rewrite a dirty one", () => {
    const fixture = product();
    const clone = installOnce(fixture).clones[0] as string;
    const before = git(clone, "rev-parse", "HEAD");

    writeFileSync(join(fixture.productRoot, "cmd", "later.go"), "package main\n");
    git(fixture.productRoot, "add", "-A");
    git(fixture.productRoot, "commit", "-qm", "later work");
    git(fixture.productRoot, "push", "-q", "origin", "main");

    installOnce(fixture);
    expect(git(clone, "rev-parse", "HEAD")).not.toBe(before);

    writeFileSync(join(clone, "dirty.txt"), "uncommitted\n");
    const advanced = git(clone, "rev-parse", "HEAD");
    installOnce(fixture);
    expect(git(clone, "rev-parse", "HEAD")).toBe(advanced);
    expect(readFileSync(join(clone, "dirty.txt"), "utf8")).toBe("uncommitted\n");
  });

  it("refreshes every stamp field that the run's options changed", () => {
    const fixture = product();
    installOnce(fixture);
    const result = installOnce(fixture, { writeProduct: true });
    expect(readConfig(result.configPath).coordination?.wroteProductIgnore).toBe(true);

    uninstallOnce(fixture);
    expect(readFileSync(join(fixture.productRoot, ".gitignore"), "utf8")).not.toContain("coordination managed block");
    expect(existsSync(join(fixture.productRoot, "AGENTS.md"))).toBe(false);
  });
});

describe("coord uninstall — scope", () => {
  it("keeps owner-authored material in the workspace directory", () => {
    const fixture = product();
    const result = installOnce(fixture);
    const plans = join(dirname(result.configPath), ".plans", "issue-7");
    mkdirSync(plans, { recursive: true });
    writeFileSync(join(plans, "plan.md"), "# owner-authored plan\n");

    uninstallOnce(fixture);
    expect(existsSync(result.configPath)).toBe(false);
    expect(readFileSync(join(plans, "plan.md"), "utf8")).toContain("owner-authored");
  });

  it("decides the dirty-clone refusal before unwiring anything", () => {
    const fixture = product();
    const result = install({
      home: null,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["claude", "codex"],
      profile: "consensus",
      declarePath: writeDeclaration(fixture.workspaceRoot, { checks: declaredChecks, verify: passingVerify }, "two"),
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const [claude, codex] = result.clones as [string, string];
    writeFileSync(join(codex, "dirty.txt"), "uncommitted\n");

    expect(() => uninstallOnce(fixture, { deleteClones: true })).toThrow(/Nothing has been changed/);
    expect(existsSync(claude)).toBe(true);
    expect(existsSync(join(claude, ".git", "hooks", "pre-commit"))).toBe(true);
    expect(git(claude, "config", "--local", "--get", "consensus.agentId")).toBe("claude");
  });

  it("flat --wipe-runtime deletes the outer root when it is the sole workspace", () => {
    const fixture = product();
    installOnce(fixture);
    mkdirSync(join(fixture.coordRoot, "issue-1"));
    mkdirSync(join(fixture.coordRoot, "mirror.git"));
    uninstallOnce(fixture, { wipeRuntime: true });
    expect(existsSync(fixture.coordRoot)).toBe(false);
  });

  it("flat --wipe-runtime never deletes nested siblings when forced on a shared root", () => {
    const first = product();
    installOnce(first);
    const second = makeProduct("go", "otherserver");
    fixtures.push(second);
    install({
      home: null,
      installRoot: repoRoot,
      productRoot: second.productRoot,
      coordRoot: first.coordRoot,
      agents: ["codex"],
      profile: "solo",
      declarePath: writeDeclaration(second.workspaceRoot, { checks: declaredChecks, verify: passingVerify }),
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    // Two products share one runtime; both workspaces live under it.
    const otherWorkspace = dirname(nestedConfigPath(first.coordRoot, "otherserver"));
    expect(existsSync(otherWorkspace)).toBe(true);
    mkdirSync(join(first.coordRoot, "issue-1"));
    mkdirSync(join(first.coordRoot, "mirror.git"));

    expect(() => uninstallOnce(first, { wipeRuntime: true })).toThrow(/other workspace/);
    expect(existsSync(otherWorkspace)).toBe(true);
    uninstallOnce(first, { wipeRuntime: true, force: true });
    expect(existsSync(first.coordRoot)).toBe(true);
    expect(existsSync(nestedConfigPath(first.coordRoot, "otherserver"))).toBe(true);
    expect(existsSync(join(first.coordRoot, "issue-1"))).toBe(false);
    expect(existsSync(join(first.coordRoot, "mirror.git"))).toBe(false);
  });

  it("refuses --delete-coordination because no install owns the checkout", () => {
    const fixture = product();
    const installed = installOnce(fixture, { bootstrap: false });
    expectCoordinationDeletionRefused(fixture, installed);
  });
});

describe("completion mailbox wiring", () => {
  /**
   * The grant is resolved by the generated launcher at exec time, not baked in
   * at install: `githooks/post-merge` regenerates that file with no issue
   * number in hand, so a baked-in path would disagree with whichever writer ran
   * last. The clone key is how both writers reach the same mailbox.
   */
  it("records the mailbox root in the clone and grants only the current drop", () => {
    const fixture = product();
    const result = installOnce(fixture, { agents: ["claude", "codex"] });
    const config = JSON.parse(readFileSync(result.configPath, "utf8")) as {
      completesRoot?: string;
      coordination?: { completesRoot?: string };
    };
    const mailbox = config.completesRoot as string;

    expect(mailbox).toBeDefined();
    expect(isAbsolute(mailbox)).toBe(true);
    // A sibling, not a child: granting a path inside the runtime directory would grant
    // cursors.json and every peer's action.md along with it.
    expect(mailbox.startsWith(`${resolve(fixture.coordRoot)}/`)).toBe(false);
    expect(existsSync(mailbox)).toBe(true);
    expect(config.coordination?.completesRoot).toBe(mailbox);

    for (const clone of result.clones) {
      expect(git(clone, "config", "--local", "--get", "coord.completesRoot")).toBe(mailbox);
    }

    const launcher = readFileSync(join(result.clones[0] as string, "start-claude.sh"), "utf8");
    expect(launcher).toContain("--add-dir");
    expect(launcher).toContain('coord_drop="$coord_completes_root/issue-$COORD_ISSUE/claude"');
    // Never the whole mailbox (peers' receipts) and never the runtime.
    expect(launcher).not.toContain(`--add-dir "${mailbox}"`);
    expect(launcher).not.toContain(resolve(fixture.coordRoot));
  });

  it("installs and restores Codex automatic approval review without blanket filesystem access", () => {
    const fixture = product();
    const result = installOnce(fixture, { agents: ["codex"] });
    const path = join(result.clones[0] as string, "start-codex.sh");
    const launcher = readFileSync(path, "utf8");
    expect(launcher).not.toContain("danger-full-access");
    expect(launcher).toContain("--approve-for-me");
    expect(launcher).not.toContain("--sandbox");
    expect(launcher).not.toContain("--ask-for-approval");
    writeFileSync(path, launcher.replace("--approve-for-me", "--ask-for-approval never --sandbox workspace-write"));
    installOnce(fixture, { agents: ["codex"] });
    expect(readFileSync(path, "utf8")).toBe(launcher);
  });

  /**
   * Executes the real generated launchers against stub harnesses and asserts the
   * exact argv. Asserting the rendered text alone cannot see an expansion that
   * aborts, a flag that lands in the wrong order, or a path with a space that
   * splits into two arguments — all of which reach the vendor, not the file.
   */
  it("passes each harness exactly its own current drop, and nothing in manual mode", () => {
    const fixture = product("plain");
    // A space in the path: the grant has to survive as one argument.
    const completesRoot = join(fixture.workspaceRoot, "completion mailbox");
    const agents = ["claude", "codex", "antigravity"] as const;
    // The Antigravity launcher prepends $HOME/.local/bin, so HOME must point at
    // the fixture or the machine's real agy would shadow the stub.
    const home = join(fixture.workspaceRoot, "home");
    const result = installOnce(fixture, { agents, completesRoot, home });
    const bin = join(fixture.workspaceRoot, "stub-bin");
    mkdirSync(bin);
    // Keep runtime selection beside the fake vendors, never the host installs.
    symlinkSync(process.execPath, join(bin, "node"));
    for (const command of ["claude", "codex", "agy"]) {
      writeFileSync(join(bin, command), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CAPTURE"\n', { mode: 0o755 });
    }

    const expected = {
      claude: ["--permission-mode", "auto"],
      codex: ["-c", "check_for_update_on_startup=false", "-c", "tui.vim_mode_default=false", "--approve-for-me", "--no-alt-screen", "--no-daemon"],
      antigravity: ["--mode", "accept-edits", "--dangerously-skip-permissions"]
    } as const;

    for (const [index, agent] of agents.entries()) {
      const clone = result.clones[index] as string;
      const drop = join(completesRoot, "issue-17", agent);
      mkdirSync(drop, { recursive: true });
      const responses = join(fixture.coordRoot, "issue-17", "agents", agent, "responses");
      mkdirSync(responses, { recursive: true });
      // Created before any harness starts, because the launcher resolves grants
      // once at exec and a directory appearing later can never reach it.
      const inputs = join(fixture.coordRoot, "issue-17", "inputs");
      const worktrees = join(fixture.coordRoot, "issue-17", "worktrees");
      mkdirSync(inputs, { recursive: true });
      mkdirSync(worktrees, { recursive: true });
      const capture = join(fixture.workspaceRoot, `${agent}.args`);
      const launcher = join(clone, `start-${agent}.sh`);
      const env = { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"),
        COORD_ISSUE: "17", CAPTURE: capture };
      // /bin/bash, not `bash`: macOS ships 3.2, where expanding an empty array
      // as "${a[@]}" under `set -u` aborts. A test that resolves a newer bash
      // from PATH cannot see that, and the launcher runs under whatever the
      // machine has.
      execFileSync("/bin/bash", [launcher], { cwd: clone, env, stdio: "pipe" });
      const argv = readFileSync(capture, "utf8").trimEnd().split("\n");
      expect(argv).toEqual([
        ...expected[agent],
        "--add-dir",
        drop,
        "--add-dir",
        responses,
        "--add-dir",
        inputs,
        "--add-dir",
        worktrees
      ]);
      // Never the runtime root as a grant, never the whole mailbox, never a peer's drop.
      expect(argv).not.toContain(fixture.coordRoot);
      expect(argv).not.toContain(completesRoot);
      expect(argv).not.toContain(join(completesRoot, "issue-17", agents[(index + 1) % agents.length]));
      expect(argv).not.toContain(join(fixture.coordRoot, "issue-17", "agents", agents[(index + 1) % agents.length], "responses"));
    }

    // Manual mode: no issue, so no grant — and the harness must still start.
    for (const [index, agent] of ["claude", "codex"].entries()) {
      const clone = result.clones[index] as string;
      const manual = join(fixture.workspaceRoot, `${agent}-manual.args`);
      execFileSync("/bin/bash", [join(clone, `start-${agent}.sh`)], {
        cwd: clone,
        env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"), COORD_ISSUE: "", CAPTURE: manual },
        stdio: "ignore"
      });
      const args = readFileSync(manual, "utf8").trimEnd();
      expect(args.split("\n")).toEqual(expected[agent as "claude" | "codex"]);
    }
  });

  it("starts Grok only with the prepared profile, passing no added directories and no approval mode", () => {
    const fixture = product("plain");
    const home = join(fixture.workspaceRoot, "home");
    const clone = installOnce(fixture, { agents: ["grok"], home }).clones[0] as string;
    const bin = join(fixture.workspaceRoot, "stub bin"), capture = join(fixture.workspaceRoot, "grok.args");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "grok"), `#!/bin/sh
case "$1" in
  --version) echo 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]' ;;
  --help) printf '  --sandbox <profile>\\n  --model <id>\\n' ;;
  *) printf '%s\\n' "$@" "runtime=\${COORD_GROK_RUNTIME-unset}" > "$CAPTURE" ;;
esac
`, { mode: 0o755 });
    const launch = (env: Record<string, string>, ...args: string[]) => {
      rmSync(capture, { force: true });
      const result = spawnSync("/bin/bash", [join(clone, "start-grok.sh"), ...args], { cwd: clone, encoding: "utf8",
        env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node"), COORD_ISSUE: "", CAPTURE: capture, ...env } });
      return { ...result, argv: existsSync(capture) ? readFileSync(capture, "utf8").trimEnd().split("\n") : null };
    };
    // Owner-driven work uses the installed coordinator and the owner's own Grok settings.
    expect(launch({}).argv).toEqual(["--no-alt-screen", "runtime=unset"]);
    // An issue nobody started cannot select a sandbox, so Grok never starts.
    expect(launch({ COORD_ISSUE: "17" })).toMatchObject({ status: 1, argv: null });
    const entry = join(fixture.workspaceRoot, "stub install/dist/main.js");
    mkdirSync(dirname(entry), { recursive: true });
    symlinkSync(join(repoRoot, "scripts"), join(fixture.workspaceRoot, "stub install/scripts"));
    git(clone, "config", "--local", "coord.cliEntry", entry);
    writeFileSync(entry, 'console.log("profile=coord-issue-17-grok-0123456789\\nmodel=grok-build");\n');
    const issue = { COORD_ISSUE: "17", COORD_GROK_RUNTIME: "/runtime" };
    const argv = ["--trust", "--sandbox", "coord-issue-17-grok-0123456789", "--no-alt-screen", "--model", "grok-build", "runtime=unset"];
    expect(launch(issue).argv).toEqual(argv);
    expect(launch(issue, "--model", "grok-build").argv).toEqual(argv);
    expect(launch(issue, "--model", "another")).toMatchObject({ status: 1, argv: null });
    expect(launch(issue, "--sandbox", "off")).toMatchObject({ status: 1, argv: null });
    writeFileSync(entry, "process.exit(2);\n");
    expect(launch(issue)).toMatchObject({ status: 1, argv: null });
    writeFileSync(entry, 'console.log("manual");\n');
    expect(launch(issue)).toMatchObject({ status: 1, argv: null });
  });

  it("keeps an upgraded Cursor participant's id and clone, and refuses two clones of the one participant", () => {
    const fixture = product("plain");
    const clone = join(fixture.workspaceRoot, "myserver-cursor");
    git(fixture.workspaceRoot, "clone", "-q", fixture.originPath, clone);
    // Generated by an earlier coord.
    writeFileSync(join(clone, "start-cursor.sh"), '#!/bin/bash\nlauncher_environment "cursor" "agent"\n', { mode: 0o700 });
    for (let run = 0; run < 2; run++) {
      const result = installOnce(fixture, { agents: ["claude", "grok"] });
      expect(readConfig(result.configPath).agents.map(({ id, launcher }) => [id, launcher])).toEqual([["claude", "start-claude.sh"], ["cursor", "start-cursor.sh"]]);
      expect(realpathSync(result.clones[1]!)).toBe(realpathSync(clone));
      expect(readFileSync(join(clone, "start-cursor.sh"), "utf8")).toContain("# coord-grok-launcher-v1");
    }
    expect(git(clone, "config", "--local", "consensus.agentId")).toBe("cursor");
    expect(() => installOnce(fixture, { agents: ["cursor", "grok"] })).toThrow(/name one participant/);
    const custom = "#!/bin/sh\n# mine\n", launcher = join(clone, "start-cursor.sh");
    writeFileSync(launcher, custom);
    const { configPath } = installOnce(fixture, { agents: ["claude", "grok"] });
    expect(readFileSync(launcher, "utf8")).toBe(custom);
    // An owner's delivery choice survives a reinstall too.
    const config = JSON.parse(readFileSync(configPath, "utf8")) as { agents: { delivery: string }[] };
    config.agents[1]!.delivery = "pull";
    writeFileSync(configPath, JSON.stringify(config));
    installOnce(fixture, { agents: ["claude", "grok"] });
    expect(readConfig(configPath).agents.map(({ delivery }) => delivery)).toEqual(["both", "pull"]);

    const both = product("plain");
    for (const id of ["cursor", "grok"]) git(both.workspaceRoot, "clone", "-q", both.originPath, join(both.workspaceRoot, `myserver-${id}`));
    expect(() => installOnce(both, { agents: ["grok"] })).toThrow(/are clones of this product/);
  });

  it("uninstalls only the Grok launcher coord generated", () => {
    const fixture = product("plain");
    const clone = installOnce(fixture, { agents: ["grok"] }).clones[0]!, launcher = join(clone, "start-grok.sh");
    const generated = readFileSync(launcher, "utf8"), custom = "#!/bin/sh\n# mine\n";
    const remove = (dryRun = false) => uninstall({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, deleteClones: false,
      wipeRuntime: false, deleteCoordination: false, force: false, dryRun, log: () => undefined, home: null });
    writeFileSync(launcher, custom);
    expect(remove().kept.join()).toContain(launcher);
    expect(readFileSync(launcher, "utf8")).toBe(custom);
    writeFileSync(launcher, generated);
    installOnce(fixture, { agents: ["grok"] });
    git(clone, "add", "-f", "start-grok.sh");
    expect(remove(true).kept.join()).toContain(launcher);
    git(clone, "rm", "-q", "--cached", "start-grok.sh");
    expect(remove().kept.join()).not.toContain(launcher);
    expect(existsSync(launcher)).toBe(false);
  });

  /**
   * `scripts/setup_antigravity.sh` writes a user-global settings file that no
   * `coord` command reads back, so an upgrade repairs it or nothing does. Runs
   * the script's own embedded node program against a settings.json from before
   * the mailbox existed.
   */
  it("withdraws the peer-clone trust and non-workspace access an older Antigravity install kept", () => {
    const fixture = product();
    const script = readFileSync(join(repoRoot, "scripts", "setup_antigravity.sh"), "utf8");
    const program = /^node - "\$SETTINGS_FILE" "\$CLONE_DIR" <<'EOF'\n([\s\S]*?)\nEOF$/m.exec(script)?.[1];
    expect(program).toBeDefined();
    // .cjs: the embedded program uses require(), and this package is type: module.
    const programPath = join(fixture.workspaceRoot, "antigravity-settings.cjs");
    writeFileSync(programPath, program as string);

    const clone = join(fixture.workspaceRoot, "myapp-antigravity");
    const settingsPath = join(fixture.workspaceRoot, "settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({
        // What an install from before this issue left behind.
        allowNonWorkspaceAccess: true,
        permissions: { allow: ["command(ls)"] },
        trustedWorkspaces: [
          join(fixture.workspaceRoot, "myapp-claude"),
          join(fixture.workspaceRoot, "myapp-codex"),
          clone,
          join(fixture.workspaceRoot, "owner-notes")
        ]
      })
    );

    execFileSync("node", [programPath, settingsPath, clone], { stdio: "ignore" });
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      allowNonWorkspaceAccess: boolean;
      permissions: { allow: string[] };
      trustedWorkspaces: string[];
    };

    // A user-global grant of non-workspace access hands back the coordinator
    // runtime the mailbox exists to keep out; a launcher flag cannot narrow it.
    expect(settings.allowNonWorkspaceAccess).toBe(false);
    // Old per-peer entries are still removed. Parent trust is now established
    // separately by the shared setup helper; permission settings stay separate.
    expect(settings.trustedWorkspaces).not.toContain(join(fixture.workspaceRoot, "myapp-claude"));
    expect(settings.trustedWorkspaces).not.toContain(join(fixture.workspaceRoot, "myapp-codex"));
    // Its own clone stays, and owner-authored entries are not this script's to
    // delete.
    expect(settings.trustedWorkspaces).toContain(clone);
    expect(settings.trustedWorkspaces).toContain(join(fixture.workspaceRoot, "owner-notes"));
    expect(settings.permissions.allow).toContain("command(ls)");
  });

  it("refuses a second workspace that would share one mailbox", () => {
    const first = product();
    const second = product();
    const shared = join(first.workspaceRoot, "shared-mailbox");
    installOnce(first, { completesRoot: shared });
    // Same receipts directory for a different workspace: issue-42/claude/complete
    // would be one file for two products, and the last writer would win.
    expect(() => installOnce(second, { completesRoot: shared })).toThrow(/already holds receipts for/);
  });

  it("uninstall clears the mailbox key so a stale grant cannot survive", () => {
    const fixture = product();
    const installed = installOnce(fixture, { agents: ["claude"] });
    uninstallOnce(fixture);
    expect(tryGit(installed.clones[0] as string, "config", "--local", "--get", "coord.completesRoot").exitCode).not.toBe(
      0
    );
  });
});

/**
 * The shim is what stops an agent re-deriving checkout state coordination
 * already owns. Asserting the rendered text is not enough: what matters is the
 * exit code real git invocations get, so these run the generated file.
 */
const shimEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.COORD_GIT_DELEGATE;
  return env;
};

describe("generated git shim", () => {
  it("check mode decides without running an allowed real Git command, including delegate/manual branches", () => {
    const f = product();
    const marker = join(f.workspaceRoot, "real-git-ran");
    const fake = join(f.workspaceRoot, "fake-git");
    // The policy itself may read clone config (to resolve the runtime); only an
    // allowed command actually running would leave the marker.
    writeFileSync(fake, `#!/bin/sh\n[ "$1" = config ] && exit 1\nprintf ran > '${marker}'\n`, { mode: 0o700 });
    const shim = join(f.productRoot, ".coord/bin/git");
    execFileSync("bash", ["-c", '. "$1"; write_git_wrapper "$2" "$3" "$4"', "_",
      join(repoRoot, "scripts/lib/launcher.sh"), shim, fake, realpathSync(f.productRoot)]);
    const check = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(shim, args, {
      cwd: f.productRoot, encoding: "utf8", env: { ...shimEnv(), COORD_ISSUE: "42", COORD_GIT_POLICY_CHECK: "1", ...env }
    });
    expect(check(["status"]).status).toBe(2);
    for (const result of [check(["log", "-1"]), check(["push"]), check(["-C", f.workspaceRoot, "status"]),
      check(["status"], { COORD_ISSUE: "" }), check(["status"], { COORD_GIT_DELEGATE: "1" })]) {
      expect(result.status).toBe(0); expect(result.stdout).toBe("");
    }
    expect(existsSync(marker)).toBe(false);
    expect(check(["log"], { COORD_GIT_POLICY_CHECK: "" }).status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });
  const runGit = (
    clone: string,
    cwd: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv = {}
  ): { status: number; stderr: string } => {
    const result = execFileSync("/bin/bash", ["-c", 'PATH="$1:$PATH"; shift; git "$@"; echo "exit=$?"', "_",
      join(clone, ".coord", "bin"), ...args], {
      cwd,
      encoding: "utf8",
      // `git commit` in a coord-launched session runs through this very shim,
      // which exports COORD_GIT_DELEGATE=1 before exec'ing real git. Inherited,
      // it makes the shim under test delegate instead of deciding, so the
      // refusal cases silently pass through. The suite runs inside that hook.
      env: { ...shimEnv(), COORD_ISSUE: "42", ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const match = /exit=(\d+)\s*$/.exec(result);
    return { status: Number(match?.[1] ?? -1), stderr: "" };
  };
  // A live automated issue: COORD_ISSUE alone names one only while its runtime exists.
  const liveIssue = (clone: string): void => {
    mkdirSync(join(dirname(git(clone, "config", "--get", "coord.workspaceConfig")), "issue-42"), { recursive: true });
  };

  it("installs an untracked shim the launcher puts on PATH", () => {
    const fixture = product();
    const result = installOnce(fixture, { agents: ["claude"] });
    const clone = result.clones[0] as string;
    const shim = join(clone, ".coord", "bin", "git");

    expect(existsSync(shim)).toBe(true);
    const body = readFileSync(shim, "utf8");
    const realGit = /^REAL_GIT="(.+)"$/m.exec(body)?.[1] as string;
    expect(isAbsolute(realGit)).toBe(true);
    // Resolved from a PATH without .coord/bin, or the shim would invoke itself.
    expect(realGit).not.toContain("/.coord/bin/");
    expect(/^COORD_CLONE="(.+)"$/m.exec(body)?.[1]).toBeDefined();

    // Untracked and excluded, so the clone stays clean.
    expect(readFileSync(join(clone, ".git", "info", "exclude"), "utf8")).toContain(".coord/");
    expect(git(clone, "status", "--porcelain")).toBe("");
    // A sandbox-local pnpm store is cache, so it must not dirty the clone either.
    mkdirSync(join(clone, ".pnpm-store", "v10"), { recursive: true });
    writeFileSync(join(clone, ".pnpm-store", "v10", "index"), "cache\n");
    expect(git(clone, "status", "--porcelain")).toBe("");

    const launcher = readFileSync(join(clone, "start-claude.sh"), "utf8");
    expect(launcher).toContain('.coord/bin:$PATH');
    // The startup read is exactly what the shim now refuses.
    expect(launcher).not.toContain("git status -sb");
  });

  it("refuses the reads coordination owns and delegates everything else", () => {
    const fixture = product();
    const clone = installOnce(fixture, { agents: ["claude"] }).clones[0] as string;
    liveIssue(clone);
    const head = git(clone, "rev-parse", "HEAD");
    const tracked = git(clone, "ls-tree", "--name-only", "HEAD").split("\n")[0] as string;

    for (const args of [["status"], ["status", "--porcelain"], ["diff"], ["--no-pager", "diff"], ["-C", ".", "status"]]) {
      expect(runGit(clone, clone, args).status, args.join(" ")).toBe(2);
    }
    // Open-ended reconnaissance is refused; the exact pinned peer read stays as
    // the documented fallback for a file the coordinator could not export.
    expect(runGit(clone, clone, ["show", "HEAD"]).status).toBe(2);
    expect(runGit(clone, clone, ["show", `${head}:${tracked}`]).status).toBe(0);

    // Publishing must never be blocked, and the installed hooks run under the
    // delegate guard, so a commit that triggers them still completes.
    for (const args of [["rev-parse", "HEAD"], ["log", "--oneline", "-1"], ["config", "--get", "consensus.agentId"]]) {
      expect(runGit(clone, clone, args).status, args.join(" ")).toBe(0);
    }
  });

  it("refuses even when the suite itself runs under a delegated git", () => {
    const fixture = product();
    const clone = installOnce(fixture, { agents: ["claude"] }).clones[0] as string;
    liveIssue(clone);
    const prior = process.env.COORD_GIT_DELEGATE;
    try {
      process.env.COORD_GIT_DELEGATE = "1";
      expect(runGit(clone, clone, ["status"]).status).toBe(2);
    } finally {
      if (prior === undefined) delete process.env.COORD_GIT_DELEGATE;
      else process.env.COORD_GIT_DELEGATE = prior;
    }
  });

  /**
   * The reason the shim resolves the target repository instead of refusing on
   * the subcommand alone. A product's own tooling shells out to git against
   * other repositories, and this repository's fast suite does exactly that; a
   * blanket block breaks `pnpm check:fast`, which is the check an agent has to
   * pass before it can commit anything.
   */
  it("stays out of the way of manual mode and of other repositories", () => {
    const fixture = product();
    const clone = installOnce(fixture, { agents: ["claude"] }).clones[0] as string;
    const elsewhere = fixture.productRoot;

    expect(runGit(clone, clone, ["status"], { COORD_ISSUE: "" }).status).toBe(0);
    expect(runGit(clone, clone, ["status"], { COORD_GIT_DELEGATE: "1" }).status).toBe(0);
    expect(runGit(clone, elsewhere, ["status", "--porcelain"]).status).toBe(0);
    expect(runGit(clone, clone, ["-C", elsewhere, "status", "--porcelain"]).status).toBe(0);
    expect(runGit(clone, elsewhere, ["--git-dir", join(elsewhere, ".git"), "status", "--porcelain"]).status).toBe(0);
  });

  /**
   * The pinned peer read is the fallback for a file the coordinator could not
   * export. Once the action lists the files, the same read is the expensive
   * route to bytes already on disk — the repetition this change exists to stop.
   */
  it("blocks the pinned peer read only once the action lists the files", () => {
    const fixture = product();
    const clone = installOnce(fixture, { agents: ["claude"] }).clones[0] as string;
    const head = git(clone, "rev-parse", "HEAD");
    const tracked = git(clone, "ls-tree", "--name-only", "HEAD").split("\n")[0] as string;
    const pinned = ["show", `${head}:${tracked}`];

    const configPath = git(clone, "config", "--local", "--get", "coord.workspaceConfig");
    const actionDir = join(dirname(configPath), "issue-42", "agents", "claude");
    mkdirSync(actionDir, { recursive: true });
    const action = join(actionDir, "action.md");

    // No action yet, and an action without the section: the fallback stands.
    expect(runGit(clone, clone, pinned).status).toBe(0);
    writeFileSync(action, "body\n\n## Repo context\n\n\"docs/repo-map.md\"\n");
    expect(runGit(clone, clone, pinned).status).toBe(0);

    // The coordinator exported the files; the expensive route closes.
    writeFileSync(action, "body\n\n## Bound input files\n\n- plan from codex: \"/tmp/x\"\n");
    expect(runGit(clone, clone, pinned).status).toBe(2);

    // But `<rev>:<path>` against this clone's own history is an ordinary file
    // read, not peer reconnaissance, and a product's tooling makes it — this
    // repository's own language test reads HEAD:AGENTS.md that way.
    expect(runGit(clone, clone, ["show", `HEAD:${tracked}`]).status).toBe(0);

    // A partial export keeps the fallback open for what is missing.
    writeFileSync(
      action,
      "body\n\n## Bound input files\n\nNot every bound input could be exported; `git show <sha>:<path>` remains available for the rest.\n\n- plan from codex: \"/tmp/x\"\n"
    );
    expect(runGit(clone, clone, pinned).status).toBe(0);

    // Manual mode and the delegate guard are unaffected either way.
    expect(runGit(clone, clone, pinned, { COORD_ISSUE: "" }).status).toBe(0);
    expect(runGit(clone, clone, pinned, { COORD_GIT_DELEGATE: "1" }).status).toBe(0);
  });

  /**
   * Unlike the launcher, which may carry owner customisation, the shim is
   * coordinator-owned policy: a clone left holding an older copy keeps
   * enforcing rules this install has already withdrawn.
   */
  it("replaces its own stale copy but never a file it did not write", () => {
    const fixture = product();
    const clone = installOnce(fixture, { agents: ["claude"] }).clones[0] as string;
    const shim = join(clone, ".coord", "bin", "git");
    const canonical = readFileSync(shim, "utf8");

    writeFileSync(shim, canonical.replace("# coord-managed-git-wrapper", "# coord-managed-git-wrapper\n# stale"));
    installOnce(fixture, { agents: ["claude"] });
    expect(readFileSync(shim, "utf8")).toBe(canonical);

    writeFileSync(shim, "#!/bin/sh\necho someone else wrote this\n");
    installOnce(fixture, { agents: ["claude"] });
    expect(readFileSync(shim, "utf8")).toContain("someone else wrote this");
  });
});

describe("generated agent launchers", () => {
  it("installs OpenCode with a persistent model and forwards argv without changing owner permissions", () => {
    const fixture = product("plain");
    const home = join(fixture.workspaceRoot, "home with spaces");
    const completesRoot = join(fixture.workspaceRoot, "completion mailbox");
    const settings = join(home, ".config/opencode/opencode.json");
    const nativeConfig = '{"permission":{"bash":"deny"}}\n';
    mkdirSync(dirname(settings), { recursive: true });
    writeFileSync(settings, nativeConfig);
    const options = { agents: ["opencode"], completesRoot, home };
    const result = installOnce(fixture, options);
    const clone = result.clones[0] as string;
    const config = readConfig(result.configPath);
    expect(config.agents).toEqual([expect.objectContaining({
      id: "opencode", delivery: "pull", harnessProcess: "opencode", nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "OpenCode 1"
    })]);
    const model = "openrouter/vendor/model:free";
    config.agents[0]!.model = model;
    writeFileSync(result.configPath, JSON.stringify(config, null, 2) + "\n");
    installOnce(fixture, options);
    expect(readConfig(result.configPath).agents[0]?.model).toBe(model);
    expect(installOnce(fixture, options).changes).toEqual([]);
    delete config.agents[0]!.model;
    writeFileSync(result.configPath, JSON.stringify(config, null, 2) + "\n");
    installOnce(fixture, options);
    expect(readConfig(result.configPath).agents[0]?.model).toBeUndefined();
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");

    for (const directory of [
      join(completesRoot, "issue-17", "opencode"),
      join(fixture.coordRoot, "issue-17", "agents", "opencode", "responses"),
      join(fixture.coordRoot, "issue-17", "inputs"),
      join(fixture.coordRoot, "issue-17", "worktrees")
    ]) mkdirSync(directory, { recursive: true });
    const installedBin = join(home, ".opencode/bin");
    const pathBin = join(fixture.workspaceRoot, "path-bin");
    const stub = '#!/usr/bin/env node\n' +
      'require("node:fs").writeFileSync(process.env.CAPTURE, JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), ' +
      'update:process.env.OPENCODE_DISABLE_AUTOUPDATE, permission:process.env.OPENCODE_PERMISSION, ' +
      'git:require("node:child_process").execFileSync("/bin/sh",["-c","command -v git"],{encoding:"utf8"}).trim(), binary:__filename}));\n';
    for (const bin of [installedBin, pathBin]) {
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "opencode"), stub, { mode: 0o755 });
    }
    const permission = '{"bash":"deny","edit":"deny"}';
    for (const fromPath of [false, true]) {
      for (const issue of ["17", ""]) {
        for (const args of [[], ["--model", model]]) {
          const capture = join(fixture.workspaceRoot, "opencode-capture.json");
          const run = spawnSync("/bin/bash", [join(clone, "start-opencode.sh"), ...args], {
            cwd: fixture.workspaceRoot, encoding: "utf8",
            env: { ...process.env, HOME: home, PATH: `${fromPath ? pathBin + ":" : ""}/usr/bin:/bin`, COORD_NODE: process.execPath,
              COORD_ISSUE: issue, OPENCODE_PERMISSION: permission, CAPTURE: capture }
          });
          expect(run.status, run.stderr).toBe(0);
          expect(run.stdout).toContain("OpenCode agent");
          expect(JSON.parse(readFileSync(capture, "utf8"))).toEqual({ args, cwd: realpathSync(clone), update: "1", permission,
            git: `${realpathSync(clone)}/.coord/bin/git`, binary: realpathSync(join(fromPath ? pathBin : installedBin, "opencode")) });
        }
      }
    }
    expect(readFileSync(settings, "utf8")).toBe(nativeConfig);
    expect(existsSync(join(clone, "opencode.json"))).toBe(false);
  });

  it.each([
    { pnpm: true, corepack: true, lockfile: true },
    { pnpm: true, corepack: false, lockfile: true },
    { pnpm: false, corepack: true, lockfile: true },
    { pnpm: true, corepack: true, lockfile: false }
  ])("uses native pnpm without Corepack (pnpm=$pnpm, corepack=$corepack, lockfile=$lockfile)", (available) => {
    const fixture = product("plain");
    const home = join(fixture.workspaceRoot, "home");
    const clone = installOnce(fixture, { home }).clones[0] as string;
    const bin = join(fixture.workspaceRoot, "bin");
    const pnpmLog = join(fixture.workspaceRoot, "pnpm.log");
    const corepackLog = join(fixture.workspaceRoot, "corepack.log");
    const capture = join(fixture.workspaceRoot, "claude.args");
    mkdirSync(bin);
    // Expose only launcher prerequisites; host pnpm/Corepack installs must not
    // leak into the cases that deliberately omit them.
    for (const command of ["dirname", "git"]) {
      const executable = execFileSync("/bin/bash", ["-c", 'command -v "$1"', "_", command], { encoding: "utf8" }).trim();
      symlinkSync(executable, join(bin, command));
    }
    symlinkSync(process.execPath, join(bin, "node"));
    if (available.lockfile) writeFileSync(join(clone, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    if (available.pnpm) writeFileSync(join(bin, "pnpm"),
      '#!/bin/sh\nprintf "%s\\n" "$PWD" "$*" >"$PNPM_LOG"\necho 12.15.0\n', { mode: 0o755 });
    if (available.corepack) writeFileSync(join(bin, "corepack"),
      '#!/bin/sh\necho invoked >"$COREPACK_LOG"\nexit 42\n', { mode: 0o755 });
    writeFileSync(join(bin, "claude"), '#!/bin/sh\nprintf "%s\\n" "$@" >"$CAPTURE"\n', { mode: 0o755 });

    const launched = spawnSync("/bin/bash", [join(clone, "start-claude.sh")], {
      cwd: clone,
      encoding: "utf8",
      env: {
        ...process.env, HOME: home, PATH: bin, COORD_NODE: join(bin, "node"),
        COORD_ISSUE: "", PNPM_LOG: pnpmLog, COREPACK_LOG: corepackLog, CAPTURE: capture
      }
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(readFileSync(capture, "utf8")).toBe("--permission-mode\nauto\n");
    expect(existsSync(corepackLog)).toBe(false);
    if (available.pnpm && available.lockfile) {
      expect(readFileSync(pnpmLog, "utf8")).toBe(`${clone}\n--version\n`);
      expect(launched.stdout).toContain("pnpm: 12.15.0");
    } else {
      expect(existsSync(pnpmLog)).toBe(false);
      expect(launched.stdout).not.toContain("pnpm:");
    }
  });

  it("launches Muse unsandboxed with automatic delivery and no self-update", () => {
    const fixture = product("plain");
    const home = join(fixture.workspaceRoot, "home with spaces");
    const completesRoot = join(fixture.workspaceRoot, "completion mailbox");
    const result = installOnce(fixture, { agents: ["muse"], completesRoot, home });
    const clone = result.clones[0] as string;
    for (const directory of [
      join(completesRoot, "issue-17", "muse"),
      join(fixture.coordRoot, "issue-17", "agents", "muse", "responses"),
      join(fixture.coordRoot, "issue-17", "inputs"),
      join(fixture.coordRoot, "issue-17", "worktrees")
    ]) mkdirSync(directory, { recursive: true });
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "muse"), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CAPTURE"\n' +
      'printf \'%s\\n\' "$MUSE_NO_AUTO_UPDATE" "$(command -v git)" "$COORD_ISSUE" > "$CAPTURE.env"\n',
    { mode: 0o755 });
    for (const issue of ["17", ""]) {
      const capture = join(fixture.workspaceRoot, `muse-${issue || "manual"}.args`);
      execFileSync("/bin/bash", [join(clone, "start-muse.sh")], {
        cwd: clone,
        env: { ...process.env, HOME: home, PATH: "/usr/bin:/bin", COORD_NODE: join(bin, "node"), COORD_ISSUE: issue, CAPTURE: capture },
        stdio: "pipe"
      });
      expect(readFileSync(capture, "utf8").trimEnd().split("\n")).toEqual([
        "--approval-mode", "never", "--disable-sandbox", "--trust-workspace"
      ]);
      expect(readFileSync(`${capture}.env`, "utf8")).toBe(`1\n${clone}/.coord/bin/git\n${issue}\n`);
    }
    expect(readConfig(result.configPath).agents).toMatchObject([{
      id: "muse", delivery: "both", harnessProcess: "muse", nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Muse 1"
    }]);
    expect(DEFAULT_CLONE_IGNORES).toContain(".muse/");
    for (const path of [".gitignore", "templates/product/gitignore.coordination.block"]) {
      expect(readFileSync(join(repoRoot, path), "utf8").split("\n")).toContain(".muse/");
    }
    expect(git(clone, "check-ignore", ".muse/hooks.json")).toBe(".muse/hooks.json");
    expect(existsSync(join(clone, ".muse/hooks.json"))).toBe(false);
  });

  /**
   * `--mode accept-edits` is an execution mode, not a permission grant, so on
   * its own it left every out-of-whitelist tool call waiting on an owner
   * prompt — time analytics attributes to agent wait rather than to work. Both
   * flags are needed, and asserting the generated content is what stops the
   * grant being dropped again by a later launcher edit.
   */
  it("launches Antigravity unattended without losing its execution mode", () => {
    const fixture = product();
    const result = installOnce(fixture, { agents: ["antigravity"] });
    const clone = result.clones[0] as string;
    const launcher = readFileSync(join(clone, "start-antigravity.sh"), "utf8");
    expect(launcher).toContain('exec "${coord_agent_cmd[@]}" --mode accept-edits --dangerously-skip-permissions');
    expect(launcher).toContain('export PATH="$HOME/.local/bin:$PATH"');
    // The user-global status line lands in the fixture, never the owner's home.
    expect(existsSync(join(fixture.workspaceRoot, "home", ".gemini", "antigravity-cli", "settings.json"))).toBe(true);
  });
});

it("preserves chosen timing on reinstall and refuses malformed saved settings", () => {
  const fixture = product("plain");
  const settings = { checks: [], verify: { precommit: [{ name: "build", argv: ["true"] }], prepush: [] } };
  const first = installOnce(fixture, { declarePath: undefined, checkSettings: settings });
  git(first.clones[0]!, "checkout", "-qb", "claude/work");
  installOnce(fixture, { declarePath: undefined });
  expect(readConfig(first.configPath)).toMatchObject(settings);
  const legacy = readConfig(first.configPath);
  delete legacy.verify;
  writeFileSync(first.configPath, JSON.stringify(legacy));
  installOnce(fixture, { declarePath: undefined });
  expect(readConfig(first.configPath).verify).toBeUndefined();
  expect(readConfig(first.configPath).checks).toEqual(settings.checks);
  writeFileSync(first.configPath, "{");
  expect(() => installOnce(fixture, { declarePath: undefined })).toThrow();
});

describe("coord install — macOS Terminal profiles", () => {
  type ImportCall = { name: string; file: string };

  const fakeHost = (installed: Iterable<string>, calls: ImportCall[]): TerminalProfileHost => ({
    installed: () => new Set(installed),
    importProfile: (name: string, file: string) => {
      calls.push({ name, file });
      return { status: "installed" };
    }
  });

  it("imports only missing profiles, then repeats with no profile changes", () => {
    const fixture = product();
    const calls: ImportCall[] = [];
    const present = new Set(["Claude 1"]);
    const host: TerminalProfileHost = {
      installed: () => new Set(present),
      importProfile: (name: string, file: string) => {
        calls.push({ name, file });
        present.add(name);
        return { status: "installed" };
      }
    };
    const io = silence();
    const first = installOnce(fixture, {
      agents: ["claude", "codex", "muse"],
      terminalProfileHost: host,
      log: io.log
    });
    expect(calls.map((call) => call.name)).toEqual(["Codex 1", "Muse 1"]);
    expect(first.changes).toContain("installed Terminal profile Codex 1");
    expect(first.changes).toContain("installed Terminal profile Muse 1");
    expect(io.lines.join("")).toContain("Configuring macOS Terminal profiles");
    calls.length = 0;
    const repeat = installOnce(fixture, {
      agents: ["claude", "codex", "muse"],
      terminalProfileHost: host,
      log: silence().log
    });
    expect(calls).toEqual([]);
    expect(repeat.changes.filter((change) => change.includes("Terminal profile"))).toEqual([]);
  });

  it("warns and succeeds when the profile list is unreadable", () => {
    const fixture = product();
    const calls: ImportCall[] = [];
    const io = silence();
    const result = installOnce(fixture, {
      agents: ["claude", "codex"],
      terminalProfileHost: {
        installed: () => null,
        importProfile: (name: string, file: string) => {
          calls.push({ name, file });
          return { status: "installed" };
        }
      },
      log: io.log
    });
    expect(calls).toEqual([]);
    expect(io.lines.join("")).toContain("could not read Terminal profiles");
    expect(result.clones).toHaveLength(2);
  });

  it("stops remaining imports after a skip and reports dry-run plans without importing", () => {
    const fixture = product();
    const calls: ImportCall[] = [];
    const io = silence();
    installOnce(fixture, {
      agents: ["claude", "codex", "muse"],
      terminalProfileHost: {
        installed: () => new Set(["Claude 1"]),
        importProfile: (name: string, file: string) => {
          calls.push({ name, file });
          return { status: "skipped", reason: "denied" };
        }
      },
      log: io.log
    });
    expect(calls.map((call) => call.name)).toEqual(["Codex 1"]);
    expect(io.lines.join("")).toContain("denied");
    const dryCalls: ImportCall[] = [];
    const dry = installOnce(fixture, {
      agents: ["claude", "codex"],
      terminalProfileHost: fakeHost([], dryCalls),
      dryRun: true,
      log: silence().log
    });
    expect(dryCalls).toEqual([]);
    expect(dry.changes).toContain("would install Terminal profile Claude 1");
    expect(dry.changes).toContain("would install Terminal profile Codex 1");
  });

  it("keeps saved profile names and provisions a shared custom name once", () => {
    const fixture = product();
    const calls: ImportCall[] = [];
    const first = installOnce(fixture, {
      agents: ["claude", "muse"],
      terminalProfileHost: fakeHost(["Claude 1", "Muse 1"], calls)
    });
    const config = JSON.parse(readFileSync(first.configPath, "utf8")) as {
      agents: Array<{ id: string; terminalProfile?: string }>;
    };
    for (const agent of config.agents) {
      agent.terminalProfile = agent.id === "claude" ? "Basic" : "Muse 1";
    }
    writeFileSync(first.configPath, `${JSON.stringify(config, null, 2)}\n`);
    installOnce(fixture, { agents: ["claude", "muse"], terminalProfileHost: fakeHost([], []) });
    const kept = (JSON.parse(readFileSync(first.configPath, "utf8")) as typeof config).agents;
    expect(kept.find((agent) => agent.id === "claude")?.terminalProfile).toBe("Basic");
    expect(kept.find((agent) => agent.id === "muse")?.terminalProfile).toBe("Muse 1");

    const custom = `My "A&B/C`;
    const customized = JSON.parse(readFileSync(first.configPath, "utf8")) as typeof config;
    for (const agent of customized.agents) agent.terminalProfile = custom;
    writeFileSync(first.configPath, `${JSON.stringify(customized, null, 2)}\n`);
    const customCalls: Array<{ name: string; content: string }> = [];
    installOnce(fixture, {
      agents: ["claude", "muse"],
      terminalProfileHost: {
        installed: () => new Set(["Claude 1"]),
        importProfile: (name: string, file: string) => {
          customCalls.push({ name, content: readFileSync(file, "utf8") });
          return { status: "installed" };
        }
      }
    });
    expect(customCalls.map((call) => call.name)).toEqual([custom]);
    const imported = customCalls[0]!.content;
    const donor = readFileSync(join(repoRoot, "templates/terminal-profiles/Claude 1.terminal"), "utf8");
    const storedName = (text: string): string => {
      const at = text.indexOf("<key>name</key>");
      const open = text.indexOf("<string>", at) + "<string>".length;
      const close = text.indexOf("</string>", open);
      return text.slice(open, close).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    };
    const withoutName = (text: string): string => {
      const at = text.indexOf("<key>name</key>");
      const open = text.indexOf("<string>", at);
      const close = text.indexOf("</string>", open) + "</string>".length;
      return text.slice(0, open) + text.slice(close);
    };
    expect(storedName(imported)).toBe(custom);
    expect(withoutName(imported)).toBe(withoutName(donor));
    const names = (JSON.parse(readFileSync(first.configPath, "utf8")) as typeof config).agents;
    expect(names.map((agent) => agent.terminalProfile)).toEqual([custom, custom]);
  });

  it("ships Codex-sized templates with distinct backgrounds and no startup data", () => {
    const dir = join(repoRoot, "templates/terminal-profiles");
    const expected = ["Claude 1", "Codex 1", "Cursor 1", "Gemini 1", "Grok 1", "Muse 1", "OpenCode 1"];
    expect(readdirSync(dir).sort()).toEqual(expected.map((name) => `${name}.terminal`).sort());
    const allowed = new Set([
      "type", "ProfileCurrentVersion", "Font", "columnCount", "rowCount", "BackgroundColor",
      "TextColor", "TextBoldColor", "useOptionAsMetaKey", "deleteSendsBackspace", "shellExitAction",
      "warnOnShellCloseAction", "ShowRepresentedURLPathInTitle", "ShowTerminalInDockIcon", "name"
    ]);
    const disallowed = ["CommandString", "RunCommandAsShell", "WorkingDirectory", "InitialWorkingDirectory",
      "BackgroundImageBookmark", "WindowTitle"];
    const dataOf = (text: string, key: string): string => {
      const at = text.indexOf(`<key>${key}</key>`);
      expect(at).toBeGreaterThanOrEqual(0);
      const open = text.indexOf("<data>", at) + "<data>".length;
      const close = text.indexOf("</data>", open);
      return Buffer.from(text.slice(open, close).replace(/\s+/g, ""), "base64").toString("utf8");
    };
    // NSKeyedArchiver values may be inline or UID references into $objects.
    const archivedObjects = (xml: string): string[] => {
      const arrayStart = xml.indexOf("<key>$objects</key>");
      const contentStart = xml.indexOf("<array>", arrayStart) + "<array>".length;
      const items: string[] = [];
      let depth = 0;
      let itemStart = -1;
      const tag = /<(\/)?(array|dict|string)>/g;
      tag.lastIndex = contentStart;
      let match: RegExpExecArray | null;
      while ((match = tag.exec(xml)) !== null) {
        const [full, closing] = match;
        if (closing === undefined) {
          if (depth === 0) itemStart = match.index;
          depth += 1;
        } else {
          depth -= 1;
          if (depth === 0 && itemStart !== -1) {
            items.push(xml.slice(itemStart, match.index + full.length));
            itemStart = -1;
          }
          if (depth < 0) break;
        }
      }
      return items;
    };
    const uidTarget = (objects: string[], dictXml: string, key: string): string => {
      const ref = new RegExp(`<key>${key}<\\/key>\\s*<dict>\\s*<key>CF\\$UID<\\/key>\\s*<integer>(\\d+)<\\/integer>`);
      const uid = Number(ref.exec(dictXml)?.[1]);
      expect(Number.isInteger(uid)).toBe(true);
      const target = objects[uid] ?? "";
      const open = target.indexOf("<string>") + "<string>".length;
      return target.slice(open, target.indexOf("</string>", open));
    };
    const inlineReal = (dictXml: string, key: string): number => {
      const at = dictXml.indexOf(`<key>${key}</key>`);
      expect(at).toBeGreaterThanOrEqual(0);
      const open = dictXml.indexOf("<real>", at) + "<real>".length;
      return Number(dictXml.slice(open, dictXml.indexOf("</real>", open)));
    };
    const innerText = (outer: string, key: string, inner: string): string => {
      const xml = dataOf(outer, key);
      const objects = archivedObjects(xml);
      const dict = objects[1] ?? "";
      if (inner === "NSName") return uidTarget(objects, dict, inner);
      return String(inlineReal(dict, inner));
    };
    const integerOf = (outer: string, key: string): number => {
      const at = outer.indexOf(`<key>${key}</key>`);
      const open = outer.indexOf("<integer>", at) + "<integer>".length;
      return Number(outer.slice(open, outer.indexOf("</integer>", open)));
    };
    const backgrounds: Array<{ name: string; rgb: [number, number, number] }> = [];
    for (const name of expected) {
      const text = readFileSync(join(dir, `${name}.terminal`), "utf8");
      const topLevel = text.split("<data>")[0]!;
      for (const key of [...topLevel.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]!)) {
        expect(allowed.has(key)).toBe(true);
      }
      for (const key of disallowed) expect(text.includes(`<key>${key}</key>`)).toBe(false);
      const at = text.indexOf("<key>name</key>");
      const open = text.indexOf("<string>", at) + "<string>".length;
      expect(text.slice(open, text.indexOf("</string>", open))).toBe(name);
      expect(innerText(text, "Font", "NSName")).toBe("SFMono-Regular");
      expect(Number(innerText(text, "Font", "NSSize"))).toBe(18);
      expect(integerOf(text, "columnCount")).toBe(80);
      expect(integerOf(text, "rowCount")).toBe(70);
      const rgb = ["NSRed", "NSGreen", "NSBlue"].map((component) => Number(innerText(text, "BackgroundColor", component))) as [number, number, number];
      backgrounds.push({ name, rgb });
      for (const component of ["NSRed", "NSGreen", "NSBlue"]) {
        expect(Number(innerText(text, "TextColor", component))).toBe(1);
      }
    }
    const linearize = (channel: number): number =>
      channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    const luminance = ([r, g, b]: [number, number, number]): number =>
      0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
    for (const { rgb } of backgrounds) {
      expect(1.05 / (luminance(rgb) + 0.05)).toBeGreaterThanOrEqual(3);
    }
    for (let i = 0; i < backgrounds.length; i += 1) {
      for (let j = i + 1; j < backgrounds.length; j += 1) {
        const [a, b] = [backgrounds[i]!.rgb, backgrounds[j]!.rgb];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(distance, `${backgrounds[i]!.name} vs ${backgrounds[j]!.name}`).toBeGreaterThanOrEqual(0.2);
      }
    }
  });

  it("reads and imports through PATH-resolved utilities without touching real Terminal", () => {
    const fixture = product("plain");
    const bin = join(fixture.workspaceRoot, "fakebin");
    mkdirSync(bin);
    const node = process.execPath;
    const exportFile = join(fixture.workspaceRoot, "terminal-export.plist");
    writeFileSync(exportFile, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Window Settings</key>
  <dict>
    <key>Claude 1</key><dict><key>type</key><string>Window Settings</string></dict>
    <key>Codex 1</key><dict><key>type</key><string>Window Settings</string></dict>
  </dict>
</dict>
</plist>
`);
    writeFileSync(join(bin, "defaults"), `#!/bin/sh\nif [ "$FAKE_DEFAULTS" = fail ]; then exit 1; fi\ncat "$FAKE_EXPORT"\n`, { mode: 0o700 });
    // The doubled backslashes below emit a working regex into the fake script.
    writeFileSync(join(bin, "plutil"), `#!${node}\n` + `const { readFileSync } = require("node:fs");
const last = process.argv[process.argv.length - 1];
if (process.env.FAKE_PLUTIL === "fail") process.exit(1);
const text = last === "-" ? readFileSync(0, "utf8") : readFileSync(last, "utf8");
const start = text.indexOf("Window Settings");
for (const match of text.slice(start).matchAll(/<key>([^<]+)<\\/key>\\s*<dict>/g)) console.log(match[1]);
`, { mode: 0o700 });
    writeFileSync(join(bin, "pgrep"), '#!/bin/sh\n[ "$FAKE_PGREP" = running ]\n', { mode: 0o700 });
    writeFileSync(join(bin, "osascript"), `#!/bin/sh\ni=1\nfor arg in "$@"; do printf '%s' "$arg" > "$FAKE_OSA_DIR/$i"; i=$((i + 1)); done\nprintf '%s' "$FAKE_OSA_REPLY"\n`, { mode: 0o700 });
    const osaDir = join(fixture.workspaceRoot, "osa");
    mkdirSync(osaDir);
    vi.stubEnv("PATH", `${bin}${delimiter}${dirname(node)}${delimiter}${process.env.PATH ?? ""}`);
    vi.stubEnv("FAKE_EXPORT", exportFile);
    try {
      const host = pathTerminalProfileHost();
      expect([...host.installed() ?? []]).toEqual(["Claude 1", "Codex 1"]);
      vi.stubEnv("FAKE_DEFAULTS", "fail");
      expect(host.installed()).toBeNull();
      vi.stubEnv("FAKE_DEFAULTS", "");
      vi.stubEnv("FAKE_PLUTIL", "fail");
      expect(host.installed()).toEqual(new Set());
      vi.stubEnv("FAKE_PLUTIL", "");

      vi.stubEnv("FAKE_PGREP", "stopped");
      vi.stubEnv("FAKE_OSA_DIR", osaDir);
      vi.stubEnv("FAKE_OSA_REPLY", "installed");
      expect(host.importProfile("Codex 1", "/tmp/x.terminal").status).toBe("skipped");
      expect(readdirSync(osaDir)).toEqual([]);

      vi.stubEnv("FAKE_PGREP", "running");
      expect(host.importProfile("Codex 1", "/tmp/x.terminal")).toEqual({ status: "installed" });
      const args = readdirSync(osaDir).sort().map((entry) => readFileSync(join(osaDir, entry), "utf8"));
      expect(args).toHaveLength(5);
      expect(args[0]).toBe("-e");
      expect(args[2]).toBe("--");
      expect(args[3]).toBe("Codex 1");
      expect(args[4]).toBe("/tmp/x.terminal");
      expect(args[1]).not.toContain("Codex 1");

      vi.stubEnv("FAKE_OSA_REPLY", "weird");
      expect(host.importProfile("Codex 1", "/tmp/x.terminal").status).toBe("skipped");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  const macIt = process.platform === "darwin" ? it : it.skip;
  macIt("closes only the single new window using the imported profile", () => {
    const runChoice = (before: number[], candidates: Array<{ id: number; tabs: string[] }>, profile: string): string => {
      const script = `${chooseImportWindowHandlerSource()}\nreturn ${chooseImportWindowCall(before, candidates, profile)}\n`;
      const result = spawnSync("osascript", ["-e", script], { encoding: "utf8" });
      expect(result.status).toBe(0);
      return (result.stdout ?? "").trim();
    };
    expect(runChoice([100], [{ id: 101, tabs: ["Muse 1"] }], "Muse 1")).toBe("101");
    expect(runChoice([100], [{ id: 101, tabs: ["Muse 1"] }, { id: 102, tabs: ["Muse 1"] }], "Muse 1")).toBe("-1");
    expect(runChoice([100, 101], [{ id: 101, tabs: ["Muse 1"] }], "Muse 1")).toBe("-1");
    expect(runChoice([100], [{ id: 101, tabs: ["Muse 1", "Basic"] }], "Muse 1")).toBe("-1");
  });
});
