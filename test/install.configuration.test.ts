import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ownsProductInstructions, writeProductAgentsProtocol } from "../src/agentsProtocol.js";
import { readDeclaration } from "../src/install.js";
import { resolveProjectChecks } from "../src/projectChecks.js";
import { readConfig, agentConfigSchema, type AgentConfig, type CoordinatorConfig } from "../src/state.js";
import { AGENT_SETTING_GROUPS } from "../src/setupWorkspace.js";
import { git, passingVerify, repoRoot, tryGit, writeDeclaration } from "./support/workspaceFixture.js";
import {
  configuredWorkspace, fakeGit, generatedFiles, gitRepo, installOnce, localProduct, product, recordedEffects, tempProject, trackedProduct,
  uninstallOnce, useFakeGit
} from "./support/installFixture.js";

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
    const dry = installOnce(fixture, { dryRun: true, ownerUi: "none", terminalProfileHost: { installed, importProfile: vi.fn() } });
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

describe("coord install — agent setting preservation", () => {
  it("assigns every agentConfigSchema field to a rebuild group", () => {
    expect(Object.keys(AGENT_SETTING_GROUPS).sort()).toEqual(Object.keys(agentConfigSchema.shape).sort());
  });

  it("keeps owner and custom defaulted settings across two rebuilds and enforces OpenCode and Grok safety rules", () => {
    const agents = ["claude", "codex", "antigravity", "muse", "grok", "cursor", "opencode"];
    const customQuota = { codexHome: "/owner/.codex", accountId: "acct-1", validatedVersion: "0.180.0" };
    // Build separately for cursor vs grok since cursor and grok share one seat.
    for (const grokId of ["grok", "cursor"] as const) {
      const seatAgents = agents.filter((id) => id !== (grokId === "grok" ? "cursor" : "grok"));
      const { build, config: initial } = configuredWorkspace({ agents: seatAgents });
      const saved: CoordinatorConfig = {
        ...initial,
        agents: initial.agents.map((agent): AgentConfig => ({
          ...agent,
          root: "/stale/custom/root",
          delivery: agent.id === "opencode" ? "pull" : agent.id === "muse" ? "both" : "pull",
          harnessProcess: `custom-${agent.id}`,
          nudgePrelude: ["C-a"],
          nudgeSubmit: ["C-s"],
          terminalProfile: `Custom ${agent.id}`,
          xterm: { theme: "Ocean", fontSize: 18 },
          ...(agent.id === "codex" ? { codexQuota: customQuota } : {}),
          ...(agent.id === "opencode" ? { model: "openrouter/vendor/model:free" } : {}),
          ...(agent.id === grokId ? { model: "grok-build-custom" } : {})
        }))
      };
      const firstLogs: string[] = [];
      const first = build({ saved, log: (line) => firstLogs.push(line) });
      const secondLogs: string[] = [];
      const second = build({ saved: first, log: (line) => secondLogs.push(line) });
      expect(second).toEqual(first);
      expect(secondLogs).toEqual([]);
      // Only Grok/Cursor's two safety-enforced key fields reset on the first pass.
      expect(firstLogs).toHaveLength(2);
      expect(firstLogs.join("")).toContain(`Agent ${grokId}: nudgePrelude ["C-a"] -> [] (safety rule)`);
      expect(firstLogs.join("")).toContain(`Agent ${grokId}: nudgeSubmit ["C-s"] -> ["Enter"] (safety rule)`);
      for (const agent of first.agents) {
        expect(agent.root).not.toBe("/stale/custom/root");
        expect(agent.harnessProcess).toBe(`custom-${agent.id}`);
        expect(agent.terminalProfile).toBe(`Custom ${agent.id}`);
        expect(agent.xterm).toEqual({ theme: "Ocean", fontSize: 18 });
        if (agent.id === grokId) {
          expect(agent.nudgePrelude).toEqual([]);
          expect(agent.nudgeSubmit).toEqual(["Enter"]);
          expect(agent.delivery).toBe("pull");
          expect(agent.model).toBe("grok-build-custom");
        } else {
          expect(agent.nudgePrelude).toEqual(["C-a"]);
          expect(agent.nudgeSubmit).toEqual(["C-s"]);
          expect(agent.delivery).toBe(agent.id === "muse" ? "both" : "pull");
        }
        if (agent.id === "codex") expect(agent.codexQuota).toEqual(customQuota);
        if (agent.id === "opencode") expect(agent.model).toBe("openrouter/vendor/model:free");
      }
    }

    // codexQuota: null (owner opt-out) also survives rebuilds untouched.
    const { build: buildCodex, config: codexBase } = configuredWorkspace({ agents: ["codex"] });
    const disabled: CoordinatorConfig = { ...codexBase, agents: [{ ...codexBase.agents[0]!, codexQuota: null }] };
    const rebuilt = buildCodex({ saved: disabled });
    expect(rebuilt.agents[0]?.codexQuota).toBeNull();
    expect(buildCodex({ saved: rebuilt }).agents[0]?.codexQuota).toBeNull();

    // Even a corrupted saved OpenCode delivery is forced back to pull with a safety reset line.
    const { build: buildOpenCode, config: openCodeBase } = configuredWorkspace({ agents: ["opencode"] });
    const forcedLogs: string[] = [];
    const openCodeRebuilt = buildOpenCode({
      saved: { ...openCodeBase, agents: [{ ...openCodeBase.agents[0]!, delivery: "both" as "pull" }] },
      log: (line) => forcedLogs.push(line)
    });
    expect(openCodeRebuilt.agents[0]?.delivery).toBe("pull");
    expect(forcedLogs).toEqual(['Agent opencode: delivery "both" -> "pull" (safety rule)\n']);
  });

  it("migrates every retired coord default with one reset line per replaced value and prints nothing when unchanged", () => {
    const cases: Array<{ agent: string; field: keyof AgentConfig; oldValue: unknown; currentValue: unknown }> = [
      { agent: "claude", field: "delivery", oldValue: "nudge", currentValue: "both" },
      { agent: "claude", field: "nudgeSubmit", oldValue: ["Enter"], currentValue: ["Escape", "Enter"] },
      { agent: "claude", field: "nudgeSubmit", oldValue: ["C-m"], currentValue: ["Escape", "Enter"] },
      { agent: "claude", field: "terminalProfile", oldValue: "Pro", currentValue: "Claude 1" },
      { agent: "codex", field: "nudgeSubmit", oldValue: ["C-j"], currentValue: ["Enter"] },
      { agent: "codex", field: "nudgeSubmit", oldValue: ["C-j", "C-m"], currentValue: ["Enter"] },
      { agent: "codex", field: "terminalProfile", oldValue: "Grass", currentValue: "Codex 1" },
      { agent: "cursor", field: "harnessProcess", oldValue: "cursor", currentValue: "agent-host" },
      { agent: "cursor", field: "harnessProcess", oldValue: "agent", currentValue: "agent-host" },
      { agent: "cursor", field: "nudgeSubmit", oldValue: ["C-m"], currentValue: ["Enter"] },
      { agent: "cursor", field: "nudgeSubmit", oldValue: ["Escape", "Enter"], currentValue: ["Enter"] },
      { agent: "cursor", field: "terminalProfile", oldValue: "Ocean", currentValue: "Cursor 1" },
      { agent: "antigravity", field: "harnessProcess", oldValue: "antigravity", currentValue: "agy" },
      { agent: "antigravity", field: "nudgeSubmit", oldValue: ["C-m"], currentValue: ["Enter"] },
      { agent: "antigravity", field: "nudgeSubmit", oldValue: ["Escape", "Enter"], currentValue: ["Enter"] },
      { agent: "antigravity", field: "terminalProfile", oldValue: "Red Sands", currentValue: "Gemini 1" },
      { agent: "grok", field: "terminalProfile", oldValue: "Basic", currentValue: "Grok 1" },
      { agent: "muse", field: "terminalProfile", oldValue: "Basic", currentValue: "Muse 1" },
      { agent: "opencode", field: "terminalProfile", oldValue: "Basic", currentValue: "OpenCode 1" },
      { agent: "custom", field: "nudgeSubmit", oldValue: ["Enter"], currentValue: ["Escape", "Enter"] },
      { agent: "custom", field: "nudgeSubmit", oldValue: ["C-m"], currentValue: ["Escape", "Enter"] }
    ];
    for (const entry of cases) {
      const { build, config } = configuredWorkspace({ agents: [entry.agent] });
      const logs: string[] = [];
      const saved: CoordinatorConfig = {
        ...config,
        agents: [{ ...config.agents[0]!, [entry.field]: entry.oldValue }]
      };
      const migrated = build({ saved, log: (line) => logs.push(line) });
      expect(migrated.agents[0]?.[entry.field]).toEqual(entry.currentValue);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(entry.agent);
      expect(logs[0]).toContain(entry.field);
      expect(logs[0]).toContain(JSON.stringify(entry.oldValue));
      expect(logs[0]).toContain(JSON.stringify(entry.currentValue));

      const repeatLogs: string[] = [];
      expect(build({ saved: migrated, log: (line) => repeatLogs.push(line) })).toEqual(migrated);
      expect(repeatLogs).toEqual([]);
    }
  });

  it("handles ambiguous Muse pull delivery safely across non-interactive and interactive choices", () => {
    const { build, config } = configuredWorkspace({ agents: ["muse"] });
    const saved: CoordinatorConfig = { ...config, agents: [{ ...config.agents[0]!, delivery: "pull" }] };

    const warnLogs: string[] = [];
    const unanswered = build({ saved, log: (line) => warnLogs.push(line) });
    expect(unanswered.agents[0]?.delivery).toBe("pull");
    expect(warnLogs.join("")).toMatch(/Warning:.*muse.*pull/i);

    const keepLogs: string[] = [];
    const kept = build({ saved, agentSettings: { reviewed: saved.agents, museDelivery: "pull" }, log: (line) => keepLogs.push(line) });
    expect(kept.agents[0]?.delivery).toBe("pull");
    expect(keepLogs).toEqual([]);

    const switchLogs: string[] = [];
    const switched = build({ saved, agentSettings: { reviewed: saved.agents, museDelivery: "both" }, log: (line) => switchLogs.push(line) });
    expect(switched.agents[0]?.delivery).toBe("both");
    expect(switchLogs).toEqual(['Agent muse: delivery "pull" -> "both" (current coord default)\n']);
  });
});
