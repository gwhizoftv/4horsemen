import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ownsProductInstructions, writeProductAgentsProtocol } from "../src/agentsProtocol.js";
import { readDeclaration } from "../src/install.js";
import { resolveProjectChecks } from "../src/projectChecks.js";
import { readConfig, type CoordinatorConfig } from "../src/state.js";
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

describe("coord install — agent settings preservation (#328)", () => {
  const agents = ["claude", "codex", "antigravity", "grok", "muse", "opencode"];
  const savedWith = (mutate: (agent: Record<string, unknown>) => void) => {
    const w = configuredWorkspace({ agents });
    const saved = JSON.parse(JSON.stringify(w.config)) as CoordinatorConfig;
    for (const agent of saved.agents as unknown as Array<Record<string, unknown>>) mutate(agent);
    return { w, saved };
  };

  it("keeps owner and custom defaulted settings across two builds and rebuilds root", () => {
    const { w, saved } = savedWith((agent) => {
      if (agent.id === "codex") agent.codexQuota = { codexHome: "/owner/.codex", accountId: "acct-1", validatedVersion: "0.180.0" };
      if (agent.id === "claude") { agent.terminalProfile = "Owner Profile"; agent.nudgePrelude = ["x"]; agent.harnessProcess = "owner-harness"; }
      if (agent.id === "muse") agent.xterm = { fontSize: 20 };
      if (agent.id === "grok") agent.model = "grok-custom";
      if (agent.id === "opencode") agent.model = "provider/model";
    });
    const lines: string[] = [];
    const first = w.build({ saved, log: (m) => lines.push(m) });
    const byId = (c: CoordinatorConfig) => Object.fromEntries(c.agents.map((a) => [a.id, a]));
    expect(byId(first).codex?.codexQuota).toEqual({ codexHome: "/owner/.codex", accountId: "acct-1", validatedVersion: "0.180.0" });
    expect(byId(first).claude).toMatchObject({ terminalProfile: "Owner Profile", nudgePrelude: ["x"], harnessProcess: "owner-harness" });
    expect(byId(first).muse?.xterm).toEqual({ fontSize: 20 });
    expect(byId(first).grok?.model).toBe("grok-custom");
    expect(byId(first).opencode?.model).toBe("provider/model");
    expect(byId(first).claude?.root).toBe(w.config.agents[0]?.root);
    const second = w.build({ saved: first, log: (m) => lines.push(m) });
    expect(second.agents).toEqual(first.agents);
  });

  it("keeps pull on Claude, Codex, Antigravity and Grok, and migrates retired defaults with one line each", () => {
    const { w, saved } = savedWith((agent) => {
      agent.delivery = "pull";
      if (agent.id === "claude") agent.terminalProfile = "Pro";
      if (agent.id === "codex") { agent.terminalProfile = "Grass"; agent.nudgeSubmit = ["C-j", "C-m"]; }
      if (agent.id === "antigravity") { agent.harnessProcess = "antigravity"; agent.terminalProfile = "Red Sands"; }
    });
    const lines: string[] = [];
    const built = w.build({ saved, log: (m) => lines.push(m) });
    for (const id of ["claude", "codex", "antigravity", "grok"]) expect(built.agents.find((a) => a.id === id)?.delivery).toBe("pull");
    expect(built.agents.find((a) => a.id === "claude")?.terminalProfile).toBe("Claude 1");
    expect(built.agents.find((a) => a.id === "codex")).toMatchObject({ terminalProfile: "Codex 1", nudgeSubmit: ["Enter"] });
    expect(built.agents.find((a) => a.id === "antigravity")).toMatchObject({ harnessProcess: "agy", terminalProfile: "Gemini 1" });
    expect(lines.filter((l) => l.includes("terminalProfile"))).toHaveLength(3);
    expect(lines.join("")).toContain('"Pro" -> "Claude 1"');
    // An unchanged config prints nothing.
    const again: string[] = [];
    w.build({ saved: built, log: (m) => again.push(m) });
    expect(again.filter((l) => l.includes("->"))).toEqual([]);
  });

  it("handles Muse pull by owner answer, and enforces OpenCode and Grok safety", () => {
    const { w, saved } = savedWith((agent) => {
      if (agent.id === "muse") agent.delivery = "pull";
      if (agent.id === "opencode") agent.delivery = "both";
      if (agent.id === "grok") { agent.nudgePrelude = ["a"]; agent.nudgeSubmit = ["Escape", "Enter"]; }
    });
    const warned: string[] = [];
    expect(w.build({ saved, log: (m) => warned.push(m) }).agents.find((a) => a.id === "muse")?.delivery).toBe("pull");
    expect(warned.join("")).toMatch(/muse.*pull/s);
    expect(w.build({ saved, agentSettings: { reviewed: saved.agents, museDelivery: "both" } })
      .agents.find((a) => a.id === "muse")?.delivery).toBe("both");
    const built = w.build({ saved });
    expect(built.agents.find((a) => a.id === "opencode")?.delivery).toBe("pull");
    expect(built.agents.find((a) => a.id === "grok")).toMatchObject({ nudgePrelude: [], nudgeSubmit: ["Enter"] });
  });

  it("preserves a saved cursor seat's pull and Grok safety under the grok seat", () => {
    const w = configuredWorkspace({ agents: ["grok"] });
    const saved = JSON.parse(JSON.stringify(w.config)) as CoordinatorConfig;
    const cursor = saved.agents[0] as unknown as Record<string, unknown>;
    cursor.id = "cursor"; cursor.delivery = "pull"; cursor.nudgePrelude = ["a"]; cursor.nudgeSubmit = ["Escape"];
    const built = w.build({ saved });
    expect(built.agents[0]).toMatchObject({ id: "grok", delivery: "pull", nudgePrelude: [], nudgeSubmit: ["Enter"] });
  });
});
