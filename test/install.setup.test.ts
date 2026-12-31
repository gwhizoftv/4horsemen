import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { syncAgentTrust } from "../src/agentTrust.js";
import { ensureBuilt, git, repoRoot, tryGit, writeDeclaration } from "./support/workspaceFixture.js";
import {
  addConfig, generatedFiles, gitRepo, installOnce, localProduct, recordedEffects, tempDirectory, tempProject, useFakeGit
} from "./support/installFixture.js";

describe("coord install — two-mode footprint", () => {
  it("uses the selected pnpm in setup helpers without enabling Corepack, and keeps dry-run inert", () => {
    const fixture = tempProject();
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
    useFakeGit();
    const { workspaceRoot, productRoot } = tempProject();
    const fixture = { workspaceRoot, productRoot, coordRoot: join(workspaceRoot, "runtime") };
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
      // Bootstrap runs first; this project has no origin, so nothing after it does.
      expect(() => installOnce(fixture, { bootstrap: true })).toThrow(/has no 'origin' remote/);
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
    const fixture = tempProject();
    // Outside the product parent: a home inside it is never trusted as one.
    const home = join(tempDirectory().workspaceRoot, "home");
    const parent = realpathSync(fixture.workspaceRoot);
    const codexConfig = join(home, ".codex/config.toml");
    const claudeConfig = join(home, ".claude.json");
    const agyConfig = join(home, ".gemini/antigravity-cli/settings.json");
    mkdirSync(dirname(codexConfig), { recursive: true });
    mkdirSync(dirname(agyConfig), { recursive: true });
    writeFileSync(codexConfig, `model = "owner-model"\n[projects.'${parent}'] # keep this table\ntrust_level = "untrusted"\nowner_setting = true\n`);
    writeFileSync(claudeConfig, JSON.stringify({ theme: "dark", projects: { [parent]: { allowedTools: ["Read"] } } }));
    writeFileSync(agyConfig, JSON.stringify({ model: "owner-model", allowNonWorkspaceAccess: false, trustedWorkspaces: ["/owner/notes"] }));
    const sync = () => {
      const options = recordedEffects();
      for (const agent of ["claude", "codex", "grok", "antigravity"]) {
        syncAgentTrust({ agent, productRoot: fixture.productRoot, clone: join(parent, `myserver-${agent}`), home, options });
      }
      return options.changes;
    };
    expect(sync().filter((entry) => entry.includes("folder trust"))).not.toEqual([]);
    // Grok's trust is requested at launch for its one clone, never written.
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
    expect(sync()).toEqual([]);
    expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(bytes);
  });

  it("shares trust with setup scripts, respects vendor homes, and makes dry-run write nothing", () => {
    const fixture = gitRepo();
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
    // Execute the shared setup helper against a clone that names its install
    // root, without the rest of the legacy identity/MCP/permission setup.
    ensureBuilt();
    addConfig(fixture.productRoot, { "coord.installRoot": repoRoot });
    const codexHome = join(parent, "codex-config");
    const productBin = join(parent, "product-node");
    mkdirSync(productBin);
    writeFileSync(join(productBin, "node"), "#!/bin/sh\n[ \"$1\" = --version ] || exit 99\necho v16.18.0\n", { mode: 0o700 });
    const setupTrust = (dryRun: boolean) => execFileSync("bash", ["-c",
      '. "$1"; AGENT_NAME=codex; MASTER_ROOT="$2"; CLONE_DIR="$3"; DRY_RUN="$4"; common_configure_trust',
      "_", join(repoRoot, "scripts/setup_common.sh"), fixture.productRoot, fixture.productRoot, String(dryRun)], {
        env: { ...process.env, CODEX_HOME: codexHome, PATH: `${productBin}:/usr/bin:/bin`, COORD_NODE: process.execPath }, stdio: "pipe"
      });
    setupTrust(true);
    expect(existsSync(codexHome)).toBe(false);
    setupTrust(false);
    expect(readFileSync(join(codexHome, "config.toml"), "utf8")).toContain(`[projects.${JSON.stringify(parent)}]`);
    expect(existsSync(home)).toBe(false);
  });

  it.each(["home", "ancestor", "filesystem root", "shallow folder"])("does not use %s as the shared trusted parent", (layout) => {
    const fixture = tempDirectory();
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
    const fixture = gitRepo();
    if (scenario === "missing trust module") git(fixture.productRoot, "config", "coord.installRoot", fixture.workspaceRoot);
    const result = spawnSync("bash", ["-c",
      '. "$1"; AGENT_NAME=codex; MASTER_ROOT="$2"; CLONE_DIR="$2"; common_configure_trust',
      "_", join(repoRoot, "scripts/setup_common.sh"), fixture.productRoot], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ERROR:");
    expect(result.stderr).toContain(scenario === "missing install root" ? "coord install/onboard" : "pnpm build");
  });

  it("adds Codex trust when the same path appears only as an unrelated value", () => {
    const fixture = tempProject();
    // A home outside the parent, so the parent itself is trusted and checked.
    const home = join(tempDirectory().workspaceRoot, "home");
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
    ["claude", ".claude.json", "not JSON"],
    ["copilot", ".copilot/config.json", '{"trustedFolders": "invalid"}'],
    ["copilot", ".copilot/config.json", "// comment\nnot JSON"]
  ])("refuses malformed %s trust settings without replacing them", (agent, relative, contents) => {
    const fixture = tempProject();
    const home = join(fixture.workspaceRoot, "home");
    const path = join(home, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
    expect(() => syncAgentTrust({ agent, productRoot: fixture.productRoot, clone: fixture.productRoot, home,
      options: { dryRun: false, log: () => undefined, changes: [] } })).toThrow();
    expect(readFileSync(path, "utf8")).toBe(contents);
  });

  it("trusts only the canonical Copilot clone in JSONC config.json and records provenance only when added", () => {
    const fixture = gitRepo();
    const home = join(tempDirectory().workspaceRoot, "home");
    const copilotHome = join(home, "custom-copilot");
    const configPath = join(copilotHome, "config.json");
    const clone = join(fixture.workspaceRoot, "myserver-copilot");
    git(fixture.workspaceRoot, "clone", "-q", fixture.productRoot, clone);
    const canonicalClone = realpathSync(clone);
    const ownerFolder = "/owner/existing/folder";
    mkdirSync(copilotHome, { recursive: true });
    const header = "// User settings belong in settings.json.\n// This file is managed automatically.\n";
    writeFileSync(configPath, `${header}${JSON.stringify({ banner: "never", trustedFolders: [ownerFolder] }, null, 2)}\n`);

    const env = { COPILOT_HOME: copilotHome };
    const first = recordedEffects();
    syncAgentTrust({ agent: "copilot", productRoot: fixture.productRoot, clone, home, env, options: first });
    expect(first.changes).toHaveLength(1);
    const raw = readFileSync(configPath, "utf8");
    expect(raw.startsWith(header)).toBe(true);
    const parsed = JSON.parse(raw.slice(header.length)) as { banner: string; trustedFolders: string[] };
    expect(parsed.banner).toBe("never");
    expect(parsed.trustedFolders).toEqual([ownerFolder, canonicalClone]);
    expect(parsed.trustedFolders).not.toContain(realpathSync(fixture.workspaceRoot));
    expect(JSON.parse(git(clone, "config", "--local", "--get", "coord.copilotTrust"))).toEqual({
      configPath: realpathSync(configPath),
      clone: canonicalClone
    });

    // Repeat install is a no-op.
    const second = recordedEffects();
    syncAgentTrust({ agent: "copilot", productRoot: fixture.productRoot, clone, home, env, options: second });
    expect(second.changes).toEqual([]);

    // Pre-existing owner trust for the clone records no coord provenance.
    const preTrusted = join(fixture.workspaceRoot, "myserver-copilot-owner");
    git(fixture.workspaceRoot, "clone", "-q", fixture.productRoot, preTrusted);
    const canonicalPre = realpathSync(preTrusted);
    writeFileSync(configPath, `${header}${JSON.stringify({ trustedFolders: [canonicalPre] }, null, 2)}\n`);
    const third = recordedEffects();
    syncAgentTrust({ agent: "copilot", productRoot: fixture.productRoot, clone: preTrusted, home, env, options: third });
    expect(third.changes).toEqual([]);
    expect(tryGit(preTrusted, "config", "--local", "--get", "coord.copilotTrust").exitCode).not.toBe(0);

    // Symlinked config.json is refused rather than replaced with a regular file.
    const linkedHome = join(home, "linked-copilot");
    const targetFile = join(home, "dotfiles-copilot.json");
    mkdirSync(linkedHome, { recursive: true });
    writeFileSync(targetFile, '{"trustedFolders":[]}\n');
    const linkPath = join(linkedHome, "config.json");
    symlinkSync(targetFile, linkPath);
    expect(() => syncAgentTrust({
      agent: "copilot",
      productRoot: fixture.productRoot,
      clone,
      home,
      env: { COPILOT_HOME: linkedHome },
      options: recordedEffects()
    })).toThrow(/symlinked Copilot config/i);
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  });
});

describe("coord install — preflight before effects", () => {
  it("rejects a malformed or duplicated agent id before creating anything", () => {
    useFakeGit();
    const { workspaceRoot, productRoot } = tempProject();
    const fixture = { workspaceRoot, productRoot, coordRoot: join(tempDirectory().workspaceRoot, "runtime") };
    expect(() => installOnce(fixture, { agents: ["../../escaped"] })).toThrow(/not a valid agent id/);
    expect(() => installOnce(fixture, { agents: ["claude", "claude"] })).toThrow(/more than once/);
    expect(() => installOnce(fixture, { agents: ["nosuchagent"] })).toThrow(/No launch command/);
    expect(readdirSync(fixture.workspaceRoot).sort()).toEqual(["declare.json", "myserver"]);
    expect(existsSync(join(fixture.workspaceRoot, "escaped"))).toBe(false);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });

  it("keeps invalid declarations from leaving a wired clone behind", () => {
    ensureBuilt();
    useFakeGit({ "remote.origin.url": "/unused.git" });
    const { workspaceRoot, productRoot } = tempProject();
    const fixture = { workspaceRoot, productRoot, coordRoot: join(tempDirectory().workspaceRoot, "runtime") };
    expect(() => installOnce(fixture, { declarePath: writeDeclaration(fixture.workspaceRoot, { checks: [{ name: "invalid", argv: [] }] }, "bad-checks") })).toThrow(/Invalid --declare/);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });

  it("refuses to adopt a directory that is not a clone of this product", () => {
    const notARepo = localProduct();
    const path = join(notARepo.workspaceRoot, "myserver-claude");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "UNRELATED.txt"), "someone else's files\n");
    expect(() => installOnce(notARepo)).toThrow(/not the root of a git worktree/);
    expect(readdirSync(path)).toEqual(["UNRELATED.txt"]);

    const wrongOrigin = localProduct();
    const stranger = join(wrongOrigin.workspaceRoot, "myserver-claude");
    git(wrongOrigin.workspaceRoot, "init", "-q", stranger);
    git(stranger, "remote", "add", "origin", "https://example.com/other.git");
    expect(() => installOnce(wrongOrigin)).toThrow(/not of /);
  });

  it("leaves the clone exactly as it was during a dry run", () => {
    const clone = join(tempDirectory().workspaceRoot, "myserver-claude");
    const launcher = generatedFiles(clone, "claude");
    const files = () => readdirSync(clone, { recursive: true, encoding: "utf8" }).sort();
    const before = files();
    const current = recordedEffects(true);
    generatedFiles(clone, "claude", current);
    expect(current.changes).toEqual([]);
    // With work to report, the render is still staged outside the clone.
    writeFileSync(launcher, "stale");
    const pending = recordedEffects(true);
    generatedFiles(clone, "claude", pending);
    expect(pending.changes).toEqual([`write launcher ${launcher}`]);
    expect(readFileSync(launcher, "utf8")).toBe("stale");
    expect(files()).toEqual(before);
  });
});
