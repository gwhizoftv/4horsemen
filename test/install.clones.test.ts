import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { prepareAgentIssueBranches } from "../src/prepareAgentBranch.js";
import { readConfig } from "../src/state.js";
import { removeAgentLifecycleHooks, syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { readLocalConfig, trackedLookup } from "../src/gitExec.js";
import {
  cloneGitHubWiringProblem, configureCloneGitHubCredential, configureGitAuthor, removeGitWrapper
} from "../src/setupWorkspace.js";
import { DEFAULT_CLONE_IGNORES } from "../src/productIgnore.js";
import { declaredChecks, git, repoRoot, tryGit } from "./support/workspaceFixture.js";
import {
  fakeGit, generatedFiles, gitRepo, installOnce, product, recordedEffects, tempProject, trackedProduct, uninstallOnce, useFakeGit
} from "./support/installFixture.js";

describe("coord install — two-mode footprint", () => {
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

  it("leaves the product master untouched and records the install under coord-runtime", () => {
    const fixture = trackedProduct();
    const output: string[] = [];
    const result = installOnce(fixture, { log: (message) => output.push(message) });
    expect(output.join("")).toContain("coord manual --product ");
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
    for (const name of ["githooks", "AGENTS.md", ".gitignore"]) expect(existsSync(join(fixture.productRoot, name))).toBe(false);

    // The driver's own parser accepts the config unchanged.
    expect(result.configPath).toBe(join(fixture.coordRoot, "config.json"));
    const config = readConfig(result.configPath);
    expect(config.project).toBe("myserver");
    expect(config.checks).toEqual(declaredChecks);
    expect(config.agents[0]?.launcher).toBe("start-claude.sh");
    // Independent of `packageVersion`, which is what wrote this field.
    const { version } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { version: string };
    expect(config.coordination).toMatchObject({ installRoot: repoRoot, version, vendored: false });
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
    const importProfile = vi.fn(() => ({ status: "installed" as const }));
    const result = installOnce(fixture, { ownerUi: "terminal", terminalProfileHost: { installed: () => new Set(), importProfile } });
    const clone = result.clones[0] as string;

    // The owner's own applications are set up too, for the agents selected.
    expect(importProfile).toHaveBeenCalledExactlyOnceWith("Claude 1", expect.any(String));
    expect(result.changes).toContainEqual(expect.stringContaining("folder trust"));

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

  const vendorHooks = [["codex", ".codex/hooks.json"], ["antigravity", ".agents/hooks.json"],
    ["claude", ".claude/settings.local.json"], ["grok", ".grok/hooks/coord.json"]] as const;
  const ownerFiles = (root: string, names: readonly string[]) => {
    for (const name of names) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), `owner ${name}\n`);
    }
    git(root, "add", "-f", ...names);
  };
  const expectOwnerFiles = (root: string, names: readonly string[]) => {
    const entries = readdirSync(root, { recursive: true, encoding: "utf8" });
    for (const name of names) {
      expect(entries.filter(path => path.toLowerCase() === name.toLowerCase())).toEqual([name]);
      expect(readFileSync(join(root, name), "utf8")).toBe(`owner ${name}\n`);
    }
  };

  it("keeps tracked instructions and hooks clean from install through uninstall", () => {
    const f = product("plain");
    const agents = ["codex", "antigravity"];
    // One name as coord spells it and one case alias of each kind.
    const names = ["AGENTS.md", "CLAUDE.MD", "GEMINI.md", "AGENT_IDENTITY.MD", ".codex/hooks.json", ".AGENTS/HOOKS.JSON"];
    ownerFiles(f.productRoot, names);
    git(f.productRoot, "commit", "-qm", "owner files");
    git(f.productRoot, "push", "-q", "origin", "main");
    const baselineSha = git(f.productRoot, "rev-parse", "HEAD");
    const index = git(f.productRoot, "ls-files", "-s", "-v");
    const { clones } = installOnce(f, { agents });
    const unchanged = () => {
      for (const clone of clones) {
        expect(git(clone, "ls-files", "-s", "-v")).toBe(index);
        expect(git(clone, "status", "--porcelain")).toBe("");
        expectOwnerFiles(clone, names);
      }
    };
    unchanged();
    // The user-global status line lands in the fixture, never the owner's home.
    const statusLine = () => {
      const settings = join(f.workspaceRoot, "home/.gemini/antigravity-cli/settings.json");
      return existsSync(settings) ? JSON.parse(readFileSync(settings, "utf8")).statusLine : undefined;
    };
    expect(statusLine()).toBeDefined();
    installOnce(f, { agents });
    prepareAgentIssueBranches({ agents: agents.map((id, i) => ({ id, root: clones[i]! })), issue: 295,
      branchTemplate: "issue-{issue}/{agent}", baselineSha, baseBranch: "main" });
    unchanged();
    const shim = join(clones[0]!, ".coord/bin/git");
    writeFileSync(shim, "# owner edits\n", { flag: "a" });
    const { kept } = uninstallOnce(f);
    for (const path of [...names.slice(4).map((name) => `Git tracks ${name}`), shim]) expect(kept.join("\n")).toContain(path);
    expect(statusLine()).toBeUndefined();
    rmSync(dirname(dirname(shim)), { recursive: true });
    unchanged();
  }, 30_000);

  it.each([false, true])("never writes or removes a vendor hook file Git tracks, for any agent (case aliases %s)", aliases => {
    const { productRoot: clone } = gitRepo();
    const names = vendorHooks.map(([, name]) => aliases ? name.toUpperCase() : name);
    ownerFiles(clone, names);
    const tracked = trackedLookup(clone), options = recordedEffects();
    for (const [i, [agent]] of vendorHooks.entries()) {
      expect(syncAgentLifecycleHooks({ clone, agent, cliEntry: join(repoRoot, "dist/main.js"), options, tracked }).tracked).toBe(names[i]);
      removeAgentLifecycleHooks({ clone, agent, options, tracked });
    }
    expect(options.changes).toEqual([]);
    expectOwnerFiles(clone, names);
  });

  it.each(["edited", "tracked"])("preserves and reports a %s Git shim", state => {
    const clone = state === "tracked" ? gitRepo().productRoot : tempProject().productRoot;
    generatedFiles(clone, "claude");
    const path = join(clone, ".coord/bin/git");
    if (state === "edited") writeFileSync(path, "# owner edits\n", { flag: "a" });
    else git(clone, "add", "-f", "--", ".coord/bin/git");
    const before = readFileSync(path);
    expect(removeGitWrapper(clone, recordedEffects())).toBe(path);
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
    const saved = (repo: string, ...keys: string[]) => {
      const local = readLocalConfig(repo);
      return { helpers: local.values(helper), ...Object.fromEntries(keys.map((key) => [key, local.get(key)])) };
    };
    const result = installOnce(fixture, { origin, githubAccount: "acct" });
    const clone = result.clones[0] as string;
    expect(readConfig(result.configPath).github).toEqual({ account: "acct", profile: { login: "Acct", id: 42 } });
    expect(saved(clone, "user.name", "user.email", "coord.githubAccount")).toEqual({ "user.name": "Acct",
      "user.email": "42+Acct@users.noreply.github.com", "coord.githubAccount": "acct", helpers: ["", coordHelper] });
    expect(cloneGitHubWiringProblem(clone, "acct")).toBeNull();
    const launcher = readFileSync(join(clone, "start-claude.sh"), "utf8");
    expect(launcher).toContain('gh auth token --hostname github.com --user "$coord_github_account"');
    expect(launcher).not.toMatch(/GH_TOKEN=["']?[A-Za-z0-9_]{8,}/);

    // The saved profile suffices for direct repairs even when gh is unavailable.
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
    // A repair run without the option keeps the selection (dry run: no fetch from github.com).
    expect(installOnce(fixture, { origin, dryRun: true }).changes).toEqual([]);

    // A reinstall finds what drifted, in the clone and in the coordinator's mirror.
    const mirror = join(fixture.coordRoot, "mirror.git");
    git(fixture.coordRoot, "init", "--bare", mirror);
    git(clone, "config", "--local", "user.name", "Stale");
    const drifted = installOnce(fixture, { origin, dryRun: true }).changes;
    expect(drifted).toEqual([mirror, clone].map((repo) => `update Git author in ${repo}`));
    expect(saved(clone, "user.name")).toMatchObject({ "user.name": "Stale" });
    expect(saved(mirror, "user.name")).toMatchObject({ "user.name": null });
    const options = recordedEffects(), profile = { login: "Acct", id: 42 };
    for (const repo of [mirror, clone]) configureGitAuthor(repo, profile, options);
    expect(options.changes).toEqual(drifted);
    expect(saved(clone, "user.name")).toMatchObject({ "user.name": "Acct" });
    expect(saved(mirror, "user.email")).toMatchObject({ "user.email": "42+Acct@users.noreply.github.com" });

    // An owner's own helper survives a repair and stays ahead of coord's reset;
    // a later reset would defeat coord's helper and is reported.
    git(clone, "config", "--local", "--add", helper, "cache --timeout=42");
    configureCloneGitHubCredential(clone, "acct", join(repoRoot, "dist/main.js"), options);
    expect(saved(clone).helpers).toEqual(["cache --timeout=42", "", coordHelper]);
    expect(cloneGitHubWiringProblem(clone, "acct")).toBeNull();
    git(clone, "config", "--local", "--add", helper, "");
    expect(cloneGitHubWiringProblem(clone, "acct")).toMatch(/no effective GitHub credential helper/);

    git(clone, "config", "--local", "user.name", "Owner edit");
    uninstallOnce(fixture);
    expect(saved(clone, "user.name", "user.email", "coord.githubAccount")).toEqual({ "user.name": "Owner edit",
      "user.email": null, "coord.githubAccount": null, helpers: ["cache --timeout=42", ""] });
    expect(saved(mirror, "user.email")).toMatchObject({ "user.email": null });
  });

  it("launches an agent with the selected account's token only after GitHub accepts it", () => {
    const fixture = tempProject(), clone = fixture.productRoot;
    const launcher = generatedFiles(clone, "claude");
    const bin = join(fixture.workspaceRoot, "fake-bin");
    fakeGit(bin, { "coord.githubAccount": "acct" });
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
    const launch = (mode: string) => spawnSync("bash", [launcher], {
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
    useFakeGit();
    const { workspaceRoot, productRoot } = tempProject();
    const fixture = { workspaceRoot, productRoot, coordRoot: join(workspaceRoot, "runtime") };
    expect(() => installOnce(fixture, { origin: "git@github.com:example/myserver.git", githubAccount: "acct" }))
      .toThrow("needs an https://github.com/");
    expect(existsSync(join(workspaceRoot, "myserver-claude"))).toBe(false);
  });
});
