import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { prepareAgentIssueBranches } from "../src/prepareAgentBranch.js";
import { readConfig } from "../src/state.js";
import { cloneGitHubWiringProblem } from "../src/setupWorkspace.js";
import { DEFAULT_CLONE_IGNORES } from "../src/productIgnore.js";
import { git, repoRoot, tryGit } from "./support/workspaceFixture.js";
import { gitRepo, product, trackedProduct, installOnce, uninstallOnce } from "./support/installFixture.js";

describe("coord install — two-mode footprint", () => {
  it("advertises owner-driven manual work after installation", () => {
    const fixture = trackedProduct();
    const output: string[] = [];
    installOnce(fixture, { log: (message) => output.push(message) });
    expect(output.join("")).toContain("coord manual --product ");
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
    const fixture = trackedProduct();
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
    const f = trackedProduct();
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
    const fixture = trackedProduct();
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
    const fixture = gitRepo();
    expect(() => installOnce(fixture, { origin: "git@github.com:example/myserver.git", githubAccount: "acct" }))
      .toThrow("needs an https://github.com/");
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });
});
