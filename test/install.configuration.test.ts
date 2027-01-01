import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ownsProductInstructions, writeProductAgentsProtocol } from "../src/agentsProtocol.js";
import { DEFAULT_AGENTS, readDeclaration } from "../src/install.js";
import { resolveProjectChecks } from "../src/projectChecks.js";
import { coordinatorConfigSchema, readConfig, type CoordinatorConfig } from "../src/state.js";
import { git, passingVerify, repoRoot, tryGit, writeDeclaration } from "./support/workspaceFixture.js";
import {
  configuredWorkspace, fakeGit, generatedFiles, gitRepo, installOnce, localProduct, product, recordedEffects, tempProject, trackedProduct,
  uninstallOnce, useFakeGit
} from "./support/installFixture.js";

describe("agent settings on reinstall", () => {
  it.each(["codex", "claude", "cursor", "grok", "antigravity", "muse", "opencode", "copilot"])("keeps %s overrides across two builds", id => {
    const { config, build } = configuredWorkspace({ agents: [id] });
    const grok = id === "cursor" || id === "grok";
    const agent = config.agents[0]!;
    Object.assign(agent, { root: "stale", delivery: "pull", xterm: { theme: "Grass" }, terminalProfile: "Custom",
      nudgePrelude: ["Custom"], nudgeSubmit: ["C-x"], harnessProcess: "custom" });
    agent.model = id === "opencode" ? "vendor/model" : id === "copilot" ? "gpt-5.4" : `${id}-model`;
    if (id !== "opencode") agent.effort = "high";
    if (id === "codex") agent.codexQuota = { accountId: "account", codexHome: "/custom", validatedVersion: "1.2.3" };
    const log = vi.fn();
    const saved = build({ saved: config, log });
    expect(saved.agents[0]).toEqual({ ...agent, root: expect.not.stringMatching(/^stale$/),
      ...(grok && { nudgePrelude: [], nudgeSubmit: ["Enter"] }) });
    expect(log).toHaveBeenCalledTimes(grok ? 2 : id === "muse" ? 1 : 0);
    log.mockClear();
    expect(build({ saved, log, agentSettings: { reviewed: saved.agents, museDelivery: "pull" } })).toEqual(saved);
    expect(log).not.toHaveBeenCalled();
    if (id === "muse") {
      expect(build({ saved, log, agentSettings: { reviewed: saved.agents, museDelivery: "both" } }).agents[0]?.delivery).toBe("both");
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/pull.*both/));
    }
    if (id === "codex") {
      const replacement = { codexHome: "/custom", accountId: "other" };
      for (const codexQuota of [replacement, null]) {
        log.mockClear();
        const changed = build({ saved, log, agentSettings: { reviewed: saved.agents, codexQuota } });
        expect(changed.agents[0]?.codexQuota).toEqual(codexQuota);
        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(expect.stringContaining(
          `codexQuota ${JSON.stringify(saved.agents[0]?.codexQuota)} -> ${JSON.stringify(codexQuota)}`));
      }
      const disabled = build({ saved, agentSettings: { reviewed: saved.agents, codexQuota: null } });
      expect(build({ saved: disabled }).agents[0]?.codexQuota).toBeNull();
    }
  });

  it.each([
    ["claude", { delivery: "nudge", terminalProfile: "Pro", nudgeSubmit: ["Enter"] }],
    ["claude", { nudgeSubmit: ["C-m"] }],
    ["codex", { terminalProfile: "Grass", nudgeSubmit: ["C-j"] }],
    ["codex", { nudgeSubmit: ["C-j", "C-m"] }],
    ["cursor", { harnessProcess: "cursor", terminalProfile: "Ocean", nudgeSubmit: ["C-m"] }],
    ["cursor", { harnessProcess: "agent", nudgeSubmit: ["Escape", "Enter"] }],
    ["antigravity", { harnessProcess: "antigravity", terminalProfile: "Red Sands", nudgeSubmit: ["Escape", "Enter"] }],
    ["antigravity", { nudgeSubmit: ["C-m"] }],
    ["grok", { terminalProfile: "Basic" }], ["muse", { terminalProfile: "Basic" }],
    ["opencode", { terminalProfile: "Basic", delivery: "both" }],
    ["copilot", { terminalProfile: "Basic" }],
    ["custom", { nudgeSubmit: ["Enter"] }], ["custom", { nudgeSubmit: ["C-m"] }]
  ] as const)("reports retired defaults on %s", (id, old) => {
    const { config, build } = configuredWorkspace({ agents: [id] });
    const log = vi.fn();
    const saved = { ...config, agents: [Object.assign({ ...config.agents[0]! }, old)] };
    expect(build({ saved, log })).toEqual(config);
    expect(log).toHaveBeenCalledTimes(Object.keys(old).length);
    for (const [key, value] of Object.entries(old)) {
      const current = config.agents[0]![key as keyof CoordinatorConfig["agents"][number]];
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`${key} ${JSON.stringify(value)} -> ${JSON.stringify(current)}`));
    }
  });

  it("keeps DEFAULT_AGENTS unchanged and gives opt-in copilot its defaults while preserving model", () => {
    expect(DEFAULT_AGENTS).not.toContain("copilot");
    const { config, build } = configuredWorkspace({ agents: ["copilot"] });
    expect(config.agents[0]).toMatchObject({
      id: "copilot",
      delivery: "both",
      harnessProcess: "copilot",
      nudgePrelude: [],
      nudgeSubmit: ["Enter"],
      terminalProfile: "Copilot 1"
    });
    const saved = { ...config, agents: [{ ...config.agents[0]!, model: "gpt-5.4" }] };
    expect(build({ saved }).agents[0]?.model).toBe("gpt-5.4");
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
    const fixture = localProduct();
    // Only the Terminal owner UI may touch Apple's profiles.
    const installed = vi.fn(() => new Set<string>());
    const dry = installOnce(fixture, { dryRun: true, ownerUi: "none", agentSettings: { reviewed: [] },
      terminalProfileHost: { installed, importProfile: vi.fn() } });
    expect(installed).not.toHaveBeenCalled();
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

  it("declares, preserves and explicitly clears the owner's post-completion hooks", () => {
    const { workspaceRoot, build } = configuredWorkspace();
    const postComplete = [{ name: "grade", argv: ["./grade", "literal *"], timeoutMs: 5000 }, { name: "notify", argv: ["true"] }];
    const declare = (entries: unknown) => readDeclaration(
      writeDeclaration(workspaceRoot, { checks: [], verify: passingVerify, postComplete: entries }, "owner"));
    for (const invalid of [{ argv: [] }, { argv: [" "] }, { argv: ["true"], timeoutMs: 0 }, { argv: ["true"], retry: 1 }]) {
      expect(() => declare([{ name: "invalid", ...invalid }])).toThrow(/Invalid --declare/);
    }
    const first = build({ declared: declare(postComplete) });
    expect(first.postComplete).toEqual(postComplete);
    expect(build({ declared: null, saved: first }).postComplete).toEqual(postComplete);
    expect(build({ declared: declare([]), saved: first }).postComplete).toEqual([]);
  });

  it("defaults remotes to empty, preserves them across rebuilds, and rejects duplicates or NUL characters", () => {
    const { build } = configuredWorkspace();
    const fresh = build();
    expect(fresh.remotes).toEqual([]);
    const remotes = [{ name: "aws", host: "my-server", repository: "~/work/my-app" }];
    const saved = coordinatorConfigSchema.parse({ ...fresh, remotes });
    expect(build({ declared: null, saved }).remotes).toEqual(remotes);
    expect(
      coordinatorConfigSchema.safeParse({
        ...fresh,
        remotes: [...remotes, { name: "aws", host: "other", repository: "/srv/app" }]
      }).success
    ).toBe(false);
    for (const bad of [
      { name: "a\0b", host: "my-server", repository: "/srv/app" },
      { name: "aws", host: "my\0server", repository: "/srv/app" },
      { name: "aws", host: "my-server", repository: "/srv/\0app" },
      { name: "-bad", host: "my-server", repository: "/srv/app" },
      { name: "aws", host: "bad host", repository: "/srv/app" }
    ]) {
      expect(coordinatorConfigSchema.safeParse({ ...fresh, remotes: [bad] }).success).toBe(false);
    }
  });

  it("accepts intentional empty final checks for a new workspace", () => {
    const { workspaceRoot, productRoot, build } = configuredWorkspace();
    const declared = readDeclaration(writeDeclaration(workspaceRoot, { verify: passingVerify }, "verify-only"));
    expect(build({ declared: { ...declared, ...resolveProjectChecks(productRoot, declared, null) } }).checks).toEqual([]);
  });
});

describe("coord install — opt-in product changes", () => {
  it("writes product files only with --write-product, stamps them, and removes its own on uninstall", () => {
    const fixture = trackedProduct();
    const ignore = join(fixture.productRoot, ".gitignore"), instructions = join(fixture.productRoot, "AGENTS.md");
    installOnce(fixture);
    expect([ignore, instructions].map(existsSync)).toEqual([false, false]);

    const { configPath } = installOnce(fixture, { writeProduct: true });
    expect(readFileSync(ignore, "utf8")).toContain("coordination managed block");
    expect(readFileSync(ignore, "utf8")).toContain("/start-*.sh");
    expect(existsSync(instructions)).toBe(true);
    expect(git(fixture.productRoot, "status", "--porcelain")).not.toBe("");
    expect(readConfig(configPath).coordination).toMatchObject({ wroteProductIgnore: true, wroteAgentsMd: true });
    const before = readFileSync(configPath, "utf8");
    installOnce(fixture, { writeProduct: true });
    expect(readFileSync(configPath, "utf8")).toBe(before);

    uninstallOnce(fixture);
    expect(readFileSync(ignore, "utf8")).not.toContain("coordination managed block");
    expect(existsSync(instructions)).toBe(false);
  });

  it.each(["AGENTS.md", "AGENTS.MD"])("preserves existing product %s verbatim", name => {
    useFakeGit();
    const f = configuredWorkspace();
    const path = join(f.productRoot, name);
    const original = "# ours\n<!-- coordination protocol — coord install -->\nowner\n<!-- /coordination protocol -->\n";
    writeFileSync(path, original);
    expect(writeProductAgentsProtocol(f.productRoot, repoRoot, f.config, recordedEffects())).toBe(false);
    uninstallOnce(f);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(readdirSync(f.productRoot).filter(p => p.toLowerCase() === "agents.md")).toEqual([name]);
  });

  it("leaves an absent but committed case alias absent", () => {
    const { productRoot } = gitRepo();
    writeFileSync(join(productRoot, "AGENTS.MD"), "owner");
    git(productRoot, "add", "AGENTS.MD");
    git(productRoot, "commit", "-qm", "instructions");
    git(productRoot, "rm", "-q", "AGENTS.MD");
    const { config } = configuredWorkspace({ productRoot });
    expect(writeProductAgentsProtocol(productRoot, repoRoot, config, recordedEffects())).toBe(false);
    expect(existsSync(join(productRoot, "AGENTS.md"))).toBe(false);
  });

  it("claims only the untouched, untracked product instructions it wrote", () => {
    const { productRoot } = gitRepo();
    const { config } = configuredWorkspace({ productRoot, stamp: { wroteAgentsMd: true } });
    const path = join(productRoot, "AGENTS.md");
    expect(writeProductAgentsProtocol(productRoot, repoRoot, config, recordedEffects())).toBe(true);
    const written = readFileSync(path);
    expect(ownsProductInstructions(config)).toBe(true);
    writeFileSync(path, "owner");
    expect(ownsProductInstructions(config)).toBe(false);
    writeFileSync(path, written);
    git(productRoot, "add", "AGENTS.md");
    expect(ownsProductInstructions(config)).toBe(false);
  });

  it("keeps and reports product instructions it can no longer claim", () => {
    useFakeGit();
    const f = configuredWorkspace({ stamp: { wroteAgentsMd: true } });
    const path = join(f.productRoot, "AGENTS.md");
    writeFileSync(path, "owner");
    expect(uninstallOnce(f).kept.join("\n")).toContain(path);
    expect(readFileSync(path, "utf8")).toBe("owner");
  });
});

describe("coord install — reinstall", () => {
  it("refreshes Claude's native preference in installed launchers with old Node first", () => {
    const fixture = tempProject(), home = join(fixture.workspaceRoot, "home"), clone = fixture.productRoot;
    generatedFiles(clone, "claude");
    const ownerBin = join(home, ".nvm/versions/node/v16.18.0/bin");
    const coordBin = join(fixture.workspaceRoot, "coord-bin"), localBin = join(home, ".local/bin");
    for (const dir of [ownerBin, coordBin, localBin]) mkdirSync(dir, { recursive: true });
    fakeGit(coordBin);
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

    generatedFiles(clone, "claude");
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
});

it("preserves chosen timing on reinstall and refuses malformed saved settings", () => {
  useFakeGit();
  const fixture = configuredWorkspace();
  const settings = { checks: [], verify: { precommit: [{ name: "build", argv: ["true"] }], prepush: [] } };
  const again = (saved: CoordinatorConfig) =>
    fixture.build({ saved, declared: resolveProjectChecks(fixture.productRoot, null, saved) });
  const saved = again(fixture.build({ declared: settings }));
  expect(saved).toMatchObject(settings);
  delete saved.verify;
  expect(again(saved).verify).toBeUndefined();
  expect(again(saved).checks).toEqual(settings.checks);
  writeFileSync(fixture.configPath, "{");
  expect(() => installOnce(fixture, { origin: "/unused.git", declarePath: undefined })).toThrow(/JSON|parse/i);
  expect(existsSync(fixture.clones[0]!)).toBe(false);
});
