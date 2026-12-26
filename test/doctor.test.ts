import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DOCTOR_CODES, doctor, inspectStartupAgent, renderDoctorReport } from "../src/doctor.js";
import { initializeOperationalState, readConfig, writeCursorsState, type StartState } from "../src/state.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { install } from "../src/install.js";
import { inspectXtermHost } from "../src/xtermOwnerUi.js";
import {
  declaredChecks,
  ensureBuilt,
  git,
  makeProduct,
  passingVerify,
  repoRoot,
  silence,
  writeDeclaration,
  type ProductFixture
} from "./support/workspaceFixture.js";

const fixtures: ProductFixture[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

type Installed = { fixture: ProductFixture; clone: string; configPath: string };

const installed = (
  declaration: Record<string, unknown> = { checks: declaredChecks, verify: passingVerify },
  kind: "go" | "plain" = "go",
  agents: readonly string[] = ["claude"]
): Installed => {
  ensureBuilt();
  const fixture = makeProduct(kind);
  fixtures.push(fixture);
  git(fixture.productRoot, "remote", "set-url", "origin", "https://github.com/example/myserver.git");
  const result = install({
    home: null,
    installRoot: repoRoot,
    productRoot: fixture.productRoot,
    coordRoot: fixture.coordRoot,
    agents,
    profile: "solo",
    declarePath: writeDeclaration(fixture.workspaceRoot, declaration),
    writeProduct: false,
    vendor: false,
    bootstrap: false,
    dryRun: false,
    log: silence().log
  });
  return { fixture, clone: result.clones[0] as string, configPath: result.configPath };
};

const report = (fixture: ProductFixture) => doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home: null });

const editConfig = (configPath: string, mutate: (config: Record<string, unknown>) => void): void => {
  const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
  mutate(config);
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
};

describe("coord doctor", () => {
  it("warns about missing Terminal profiles without failing or guessing after a read error", () => {
    const { fixture } = installed();
    const check = (installed: () => Set<string> | null) => doctor({
      coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home: null,
      terminalProfileHost: { installed, importProfile: () => { throw new Error("doctor is read-only"); } }
    });
    const missing = check(() => new Set());
    expect(missing.exitCode).toBe(0);
    expect(renderDoctorReport(missing)).toMatch(/Warning: Missing Terminal profiles.*Claude 1.*coord install/);
    expect(check(() => null)).toMatchObject({ warnings: [], exitCode: 0 });
    expect(check(() => { throw new Error("unreadable preferences"); })).toMatchObject({ warnings: [], exitCode: 0 });
    expect(check(() => new Set(["Claude 1"]))).toMatchObject({ warnings: [], exitCode: 0 });
  });

  it("checks the browser viewer only when it is chosen, as warnings beside the usual findings", () => {
    const { fixture, configPath } = installed();
    const profiles = { installed: () => new Set<string>(), importProfile: () => { throw new Error("doctor is read-only"); } };
    const seen: unknown[] = [];
    const check = (ownerUi?: "terminal" | "xterm" | "none") => doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home: null, ownerUi,
      terminalProfileHost: profiles, xtermHost: (options) => { seen.push(options); return { daemon: "stale", warnings: ["Browser terminals: node-pty is not installed."] }; } });
    const before = readFileSync(configPath, "utf8");
    expect(check().warnings).toEqual([expect.stringContaining("Missing Terminal profiles")]);
    expect(check("none").warnings).toEqual([]);
    expect(seen).toEqual([]);
    editConfig(configPath, (config) => { config.ownerUi = "xterm"; });
    const browser = check();
    expect(browser).toMatchObject({ exitCode: 0, findings: [], browserDaemon: "stale", warnings: ["Browser terminals: node-pty is not installed."] });
    expect(renderDoctorReport(browser)).toMatch(/Browser daemon: .+[^]*Warning: Browser terminals/);
    expect(seen).toEqual([{ root: dirname(configPath) }]);
    editConfig(configPath, (config) => { config.checks = [{ name: "gone", argv: ["missing-check-317"] }]; });
    expect(check()).toMatchObject({ warnings: ["Browser terminals: node-pty is not installed."], findings: [expect.anything()] });
    editConfig(configPath, (config) => { Object.assign(config, JSON.parse(before)); delete config.ownerUi; });
    expect(readFileSync(configPath, "utf8")).toBe(before);
  });

  it("reports what is wrong with this computer for the browser viewer without changing it", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-host-"));
    try {
      const look = (modulePath: string | null = null) => inspectXtermHost({ root, modulePath });
      expect(look()).toMatchObject({ daemon: "stopped", warnings: expect.arrayContaining([expect.stringContaining("node-pty is not installed")]) });
      expect(inspectXtermHost({ root, modulePath: null, env: { PATH: "" } }).warnings.join("\n")).toContain("tmux is not on PATH");
      expect(readdirSync(root)).toEqual([]);
      // It loads, but no terminal can start: the case an import check alone would miss.
      const broken = join(root, "broken.js");
      writeFileSync(broken, "exports.spawn=()=>{throw new Error('posix_spawnp failed.')}");
      expect(look(broken).warnings.join("\n")).toContain("node-pty is installed but cannot start a terminal");
      mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
      const record = { protocol: 1, instance: "99999999-9999-4999-8999-999999999999", pid: 2 ** 22 + 1, port: 9, token: "0".repeat(64) };
      writeFileSync(join(root, "owner-ui", "daemon.json"), JSON.stringify(record), { mode: 0o600 });
      expect(look().daemon).toBe("stale");
      expect(readdirSync(join(root, "owner-ui"))).toEqual(["daemon.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["local", "coordinator"] as const)("inspects the active %s policy after saved settings change", (mode) => {
    const { fixture, clone, configPath } = installed();
    const config = readConfig(configPath);
    const paths = issueRuntimePaths(dirname(configPath), 161, join(fixture.workspaceRoot, "completes"));
    createIssueRuntime(paths, ["claude"]);
    const { start, cursors } = initializeOperationalState(paths, {
      issue: 161, issueSessionId: `issue-161:${"a".repeat(40)}`, baselineSha: "a".repeat(40),
      profile: "solo", originalRoster: ["claude"], branchTemplate: config.branch,
      baseBranch: config.baseBranch, maxRevisionRounds: 3, prPolicy: "owner-only",
      automationDigest: "b".repeat(64), automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }], trustedSourceCommit: "c".repeat(40),
      origin: config.origin, coordRoot: dirname(configPath), configPath, agents: config.agents,
      postComplete: [{ name: "audit", argv: ["./owner-audit"] }, { name: "repeat", argv: ["./owner-audit"] }], productRoot: fixture.productRoot,
      checks: [{ name: "frozen-final", argv: ["missing-frozen-check-261"] }],
      verify: mode === "local" ? passingVerify : { precommit: [{ name: "unused-local", argv: ["unused-local-check-261"] }], prepush: [] },
      ...(mode === "coordinator" ? { verification: { mode, coordinated: passingVerify, maxConcurrentExpensive: 1,
        candidate: { checks: declaredChecks, covers: { prefixes: [], files: [] }, rules: [] } } } : {}),
      pollIntervalMs: 100
    });
    git(clone, "checkout", "-qb", "issue-161/claude");
    editConfig(configPath, (saved) => {
      saved.checks = [];
      saved.verify = { precommit: [{ name: "future", argv: ["missing-future-check-261"] }], prepush: [] };
    });
    const active = report(fixture).findings.filter((entry) => entry.class === "toolchain");
    expect(active.map((entry) => entry.subject)).toEqual(["missing-frozen-check-261", "./owner-audit"]);
    writeFileSync(join(fixture.productRoot, "owner-audit"), "#!/bin/sh\nexit 7\n", { mode: 0o700 });
    expect(report(fixture).findings.some(entry => entry.subject === "./owner-audit")).toBe(false);
    expect(active[0]?.message).toContain("Active issue 161");
    const startup = inspectStartupAgent(start, config.agents[0]!).join("\n");
    expect(startup).toContain("missing-frozen-check-261");
    expect(startup).not.toMatch(/missing-future|unused-local|owner-audit/);
    writeCursorsState(paths, { ...cursors, completed: true });
    expect(report(fixture).findings.filter((entry) => entry.class === "toolchain").map((entry) => entry.subject))
      .toEqual(["missing-future-check-261"]);
  });

  it("reuses installation checks for startup without claiming runtime trust", () => {
    const { clone, configPath } = installed();
    const agent = readConfig(configPath).agents[0]!;
    const start = { configPath, issue: 161, branchTemplate: "issue-{issue}/{agent}" } as StartState;
    expect(inspectStartupAgent(start, agent).join("\n")).toContain("Expected issue branch issue-161/claude");
    git(clone, "checkout", "-b", "issue-161/claude");
    expect(inspectStartupAgent(start, agent)).toEqual([]);
    const hooks = join(clone, ".claude/settings.local.json");
    const doc = JSON.parse(readFileSync(hooks, "utf8")) as { hooks: Record<string, unknown> };
    delete doc.hooks.Stop;
    writeFileSync(hooks, JSON.stringify(doc));
    expect(inspectStartupAgent(start, agent).join("\n")).toMatch(/Stop|hook/i);
    git(clone, "config", "consensus.agentId", "codex");
    expect(inspectStartupAgent(start, agent).join("\n")).toContain("consensus.agentId");
  });
  it("distinguishes a missing or disabled shim from a removed native guard", () => {
    const { fixture, clone } = installed();
    const shim = join(clone, ".coord/bin/git");
    chmodSync(shim, 0o600);
    expect(report(fixture).findings.map((item) => item.class)).toContain("gitShim");
    rmSync(shim);
    expect(report(fixture).findings.map((item) => item.class)).toContain("gitShim");
    const hooks = join(clone, ".claude/settings.local.json");
    const doc = JSON.parse(readFileSync(hooks, "utf8")) as { hooks: Record<string, unknown> };
    delete doc.hooks.PreToolUse;
    writeFileSync(hooks, JSON.stringify(doc));
    expect(report(fixture).findings).toContainEqual(expect.objectContaining({ class: "lifecycleHooks", message: expect.stringContaining("shell guard") }));
  });
  it("reports nothing on a healthy install", () => {
    const { fixture } = installed();
    const result = report(fixture);
    expect(result.findings).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(renderDoctorReport(result)).toContain("no findings");
  });

  it("reports an outdated Grok launcher and a tracked Git guard with their remedies", () => {
    const { fixture, clone } = installed(undefined, "go", ["grok"]);
    expect(report(fixture).findings).toEqual([]);
    writeFileSync(join(clone, "start-grok.sh"), '#!/bin/bash\nlauncher_environment "cursor" "agent"\n');
    expect(report(fixture).findings).toEqual([expect.objectContaining({ class: "launcher", message: expect.stringContaining("retired Cursor CLI") })]);
    git(clone, "add", "-f", ".grok/hooks/coord.json");
    expect(report(fixture).findings).toContainEqual(expect.objectContaining({ class: "lifecycleHooks", message: expect.stringContaining("will not start Grok") }));
  });

  it("reports a missing install root distinctly", () => {
    const { fixture, configPath } = installed();
    editConfig(configPath, (config) => {
      (config.coordination as Record<string, unknown>).installRoot = join(fixture.workspaceRoot, "gone");
    });
    const result = report(fixture);
    expect(result.exitCode).toBe(DOCTOR_CODES.installRoot);
    expect(result.findings.map((item) => item.class)).toContain("installRoot");
  });

  it("reports missing hooks distinctly from a missing launcher", () => {
    const withoutHooks = installed();
    rmSync(join(withoutHooks.clone, ".git", "hooks", "coord-hooks.json"));
    rmSync(join(withoutHooks.clone, ".git", "hooks", "pre-commit"));
    expect(report(withoutHooks.fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.hooks);

    const withoutLauncher = installed();
    rmSync(join(withoutLauncher.clone, "start-claude.sh"));
    const launcherFindings = report(withoutLauncher.fixture).findings;
    expect(launcherFindings.map((item) => item.code)).toContain(DOCTOR_CODES.launcher);
    expect(launcherFindings.map((item) => item.code)).not.toContain(DOCTOR_CODES.hooks);
  });

  it("reports disabled Claude quota telemetry without changing anything", () => {
    const { fixture, clone } = installed();
    const launcher = join(clone, "start-claude.sh");
    writeFileSync(launcher, `${readFileSync(launcher, "utf8")}\n# exec claude --settings /elsewhere.json\n`);
    const local = readFileSync(join(clone, ".claude", "settings.local.json"), "utf8");
    const telemetry = report(fixture).findings.filter((item) => item.class === "resourceTelemetry");
    expect(telemetry).toEqual([expect.objectContaining({ code: DOCTOR_CODES.resourceTelemetry, message: expect.stringContaining("--settings") })]);
    expect(readFileSync(join(clone, ".claude", "settings.local.json"), "utf8")).toBe(local);
  });

  it("reports missing CLI lifecycle hooks separately from Git hooks", () => {
    const { fixture, clone } = installed();
    rmSync(join(clone, ".claude", "settings.local.json"));
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.lifecycleHooks);
    expect(findings.map((item) => item.code)).not.toContain(DOCTOR_CODES.hooks);
  });

  it("reports nudge delivery for an agent id with no lifecycle vendor mapping", () => {
    const { fixture, clone, configPath } = installed();
    editConfig(configPath, (config) => {
      const agent = (config.agents as Array<Record<string, unknown>>)[0];
      if (agent === undefined) throw new Error("missing fixture agent");
      agent.id = "claude-a";
    });
    git(clone, "config", "--local", "consensus.agentId", "claude-a");

    const lifecycle = report(fixture).findings.find((item) => item.class === "lifecycleHooks");
    expect(lifecycle?.message).toContain("no supported lifecycle-hook vendor mapping");
    expect(lifecycle?.remediation).toContain("delivery to pull");
  });

  it("accepts Muse's automatic delivery through its terminal adapter, without lifecycle hooks", () => {
    const { fixture, configPath } = installed(undefined, "go", ["muse"]);
    expect(readConfig(configPath).agents).toMatchObject([{ id: "muse", delivery: "both" }]);
    expect(report(fixture)).toMatchObject({ findings: [], exitCode: 0 });
  });

  it("reports a missing or crossed agent identity", () => {
    const { fixture, clone } = installed();
    git(clone, "config", "--local", "--unset", "consensus.agentId");
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.identity);

    git(clone, "config", "--local", "consensus.agentId", "codex");
    const crossed = report(fixture).findings.find((item) => item.class === "identity");
    expect(crossed?.message).toContain("'codex'");
  });

  it("reports a stale vendor stamp", () => {
    // A genuine vendor install: the copies exist, so what makes them stale is
    // the recorded source commit, not their absence.
    ensureBuilt();
    const fixture = makeProduct();
    fixtures.push(fixture);
    install({
      home: null,
      installRoot: repoRoot,
      productRoot: fixture.productRoot,
      coordRoot: fixture.coordRoot,
      agents: ["claude"],
      profile: "solo",
      declarePath: writeDeclaration(fixture.workspaceRoot, { checks: declaredChecks, verify: passingVerify }),
      writeProduct: false,
      vendor: true,
      bootstrap: false,
      dryRun: false,
      log: silence().log
    });
    const configPath = join(fixture.coordRoot, "config.json");
    editConfig(configPath, (config) => {
      (config.coordination as Record<string, unknown>).commit = "a".repeat(40);
    });
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.vendorStamp);
  });

  it("reports a config coord start would refuse", () => {
    const { fixture, configPath } = installed();
    editConfig(configPath, (config) => {
      config.prPolicy = "coord-open-unmerged";
      config.origin = "/local/path/not-github.git";
    });
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.startCompatibility);
    expect(findings.find((item) => item.class === "startCompatibility")?.message).toContain("github.com");
  });

  it("reports a declared executable that is not on PATH, at install time", () => {
    const { fixture } = installed({
      checks: [{ name: "test", argv: ["definitely-not-a-real-binary-xyz"] }],
      verify: passingVerify
    });
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.toolchain);
    expect(findings.find((item) => item.class === "toolchain")?.subject).toBe("definitely-not-a-real-binary-xyz");
  });

  it("accepts intentional empty local checks but reports truly undeclared verify", () => {
    const { fixture, configPath } = installed({ checks: declaredChecks }, "plain");
    expect(readConfig(configPath).verify).toEqual({ precommit: [], prepush: [] });
    expect(report(fixture).findings.map((item) => item.code)).not.toContain(DOCTOR_CODES.verifyUndeclared);
    editConfig(configPath, (config) => { delete config.verify; });
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.verifyUndeclared);
  });

  it("reports install-root drift separately from a missing install root", () => {
    const { fixture, configPath } = installed();
    editConfig(configPath, (config) => {
      (config.coordination as Record<string, unknown>).commit = "b".repeat(40);
    });
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.installDrift);
    expect(findings.map((item) => item.code)).not.toContain(DOCTOR_CODES.installRoot);
  });

  it("exits with the lowest code when several classes are wrong at once", () => {
    const { fixture, clone } = installed();
    rmSync(join(clone, "start-claude.sh"));
    git(clone, "config", "--local", "--unset", "consensus.agentLabel");
    const result = report(fixture);
    expect(result.findings.length).toBeGreaterThan(1);
    expect(result.exitCode).toBe(Math.min(...result.findings.map((item) => item.code)));
    expect(renderDoctorReport(result)).toContain(`exit ${result.exitCode}`);
  });
});

describe("coord doctor — broken clones and configs", () => {
  it("reports, rather than throws, when a clone is no longer a repository", () => {
    const { fixture, clone } = installed();
    rmSync(join(clone, ".git"), { recursive: true, force: true });
    const result = report(fixture);
    expect(result.findings.map((item) => item.code)).toContain(DOCTOR_CODES.cloneMissing);
    expect(result.findings.map((item) => item.class)).not.toContain("identity");
  });

  it("reports a missing clone under its own class, not as an identity fault", () => {
    const { fixture, clone } = installed();
    rmSync(clone, { recursive: true, force: true });
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.cloneMissing);
    expect(findings.map((item) => item.code)).not.toContain(DOCTOR_CODES.identity);
  });

  it("classifies a config coord start could not read", () => {
    const { fixture, configPath } = installed();
    writeFileSync(configPath, "{ not json");
    const result = report(fixture);
    expect(result.exitCode).toBe(DOCTOR_CODES.startCompatibility);
    expect(result.findings[0]?.class).toBe("startCompatibility");
  });

  // Branch preparation clears the bit to move HEAD and re-sets it afterwards. A
  // clone found with it clear means that restore did not finish, and the only
  // other symptom is a confusing "uncommitted changes" refusal on the next start.
  it("reports a clone with an unreadable index and continues checking the other agents", () => {
    const { fixture, clone, configPath } = installed(undefined, "plain", ["claude", "codex"]);
    const other = readConfig(configPath).agents[1]!;
    writeFileSync(join(clone, ".git/index"), "broken");
    rmSync(resolve(dirname(configPath), other.root, other.launcher));
    const result = report(fixture);
    expect(result.findings).toContainEqual(expect.objectContaining({ class: "cloneMissing", subject: clone }));
    expect(result.findings.some(item => item.class === "launcher")).toBe(true);
  });

  it.each(["settings.local.json", "coord-statusline.sh"])("warns for tracked Claude %s without masking drift", (name) => {
    const { fixture, clone, configPath } = installed();
    const agent = { ...readConfig(configPath).agents[0]!, root: clone };
    const start = { configPath, issue: 295, branchTemplate: "issue-{issue}/{agent}" } as StartState;
    git(clone, "checkout", "-b", "issue-295/claude");
    const file = `.claude/${name}`;
    git(clone, "add", "-f", file);
    const result = report(fixture);
    expect(result.findings).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.warnings).toHaveLength(1);
    const warning = result.warnings[0]!;
    expect(warning).toContain(file);
    expect(warning).toContain(name === "settings.local.json" ? "Native hooks" : "status-line telemetry");
    expect(renderDoctorReport(result)).toContain(warning);
    expect(inspectStartupAgent(start, agent)).toContain(warning);
    git(clone, "config", "consensus.agentId", "codex");
    expect(report(fixture)).toMatchObject({ exitCode: DOCTOR_CODES.identity, warnings: [warning],
      findings: expect.arrayContaining([expect.objectContaining({ class: "identity" })]) });
  });

  it("reports a clone redirected at a different install root", () => {
    const { fixture, clone } = installed();
    git(clone, "config", "--local", "coord.installRoot", join(fixture.workspaceRoot, "another-checkout"));
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.installDrift);
  });

  it("reports hooks that lost the execute bit", () => {
    const { fixture, clone } = installed();
    chmodSync(join(clone, ".git", "hooks", "pre-commit"), 0o644);
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.hooks);
    expect(findings.find((item) => item.class === "hooks")?.message).toContain("not executable");
  });

  it("reports a manifest that names a path it may not", () => {
    const { fixture, clone } = installed();
    const manifestFile = join(clone, ".git", "hooks", "coord-hooks.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { files: Record<string, string> };
    manifest.files["../../../victim"] = "a".repeat(64);
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.hooks);
  });
});
