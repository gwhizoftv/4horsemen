import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/state.js";
import { declaredChecks, git, passingVerify, repoRoot, tryGit, writeDeclaration } from "./support/workspaceFixture.js";
import { localProduct, product, trackedProduct, installOnce, uninstallOnce } from "./support/installFixture.js";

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
    const fixture = localProduct();
    const dry = installOnce(fixture, { dryRun: true });
    expect(dry.changes.length).toBeGreaterThan(0);
    expect(existsSync(dry.configPath)).toBe(false);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
  });
});

describe("coord install — emitted config", () => {
  it("uses a supplied tracking branch without creating an owner branch", () => {
    const fixture = trackedProduct();
    const branch = "release/alpha";
    git(fixture.productRoot, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    const result = installOnce(fixture, { baseBranch: branch });
    expect(readConfig(result.configPath).baseBranch).toBe(branch);
    expect(git(result.clones[0]!, "config", "--local", "consensus.sharedBranch")).toBe(branch);
    expect(tryGit(fixture.productRoot, "show-ref", "--verify", `refs/heads/${branch}`).exitCode).not.toBe(0);
    expect(git(fixture.productRoot, "branch", "--show-current")).toBe("main");
  });

  it.each(["bad..branch", "@{-1}", "missing/branch"])("rejects unusable branch %s before clone/config writes", (branch) => {
    const fixture = localProduct();
    // @{-1} is revision shorthand, even when Git can resolve it to a valid branch.
    git(fixture.productRoot, "checkout", "-qb", "feature/work");
    expect(() => installOnce(fixture, { baseBranch: branch })).toThrow(
      branch === "missing/branch" ? /neither a local.*Fetch origin.*--base-branch/ : /Invalid shared branch/
    );
    expect(existsSync(join(fixture.coordRoot, "config.json"))).toBe(false);
    expect(existsSync(join(fixture.workspaceRoot, "myserver-claude"))).toBe(false);
  });

  it("is accepted by the driver's own config parser unchanged", () => {
    const fixture = trackedProduct();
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
    const fixture = trackedProduct();
    const result = installOnce(fixture);
    expect(result.configPath.startsWith(fixture.coordRoot)).toBe(true);
    expect(result.configPath).toBe(join(fixture.coordRoot, "config.json"));
    expect(git(fixture.productRoot, "status", "--porcelain")).toBe("");
  });

  it("installs a new workspace with intentional empty final checks", () => {
    const fixture = trackedProduct("plain");
    const result = installOnce(fixture, { declarePath: writeDeclaration(fixture.workspaceRoot, { verify: passingVerify }, "verify-only") });
    expect(readConfig(result.configPath).checks).toEqual([]);
  });
});

describe("coord install — opt-in product changes", () => {
  it("writes the managed ignore block and AGENTS.md only with --write-product", () => {
    const fixture = trackedProduct();
    installOnce(fixture, { writeProduct: true });
    const ignore = readFileSync(join(fixture.productRoot, ".gitignore"), "utf8");
    expect(ignore).toContain("coordination managed block");
    expect(ignore).toContain("/start-*.sh");
    expect(existsSync(join(fixture.productRoot, "AGENTS.md"))).toBe(true);
    expect(git(fixture.productRoot, "status", "--porcelain")).not.toBe("");
  });

  it.each(["AGENTS.md", "AGENTS.MD"])("preserves existing product %s verbatim", name => {
    const f = trackedProduct();
    const path = join(f.productRoot, name);
    const original = "# ours\n<!-- coordination protocol — coord install -->\nowner\n<!-- /coordination protocol -->\n";
    writeFileSync(path, original);
    installOnce(f, { writeProduct: true });
    uninstallOnce(f);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(readdirSync(f.productRoot).filter(p => p.toLowerCase() === "agents.md")).toEqual([name]);
  });

  it("leaves an absent but committed case alias absent", () => {
    const f = trackedProduct();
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

it("preserves chosen timing on reinstall and refuses malformed saved settings", () => {
  const fixture = trackedProduct("plain");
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
