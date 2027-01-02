import { existsSync, linkSync, mkdirSync, statSync, chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { repairHelper } from "../src/xtermOwnerUi.js";
import { DOCTOR_CODES, doctor, inspectStartupAgent, renderDoctorReport } from "../src/doctor.js";
import { sandboxProcessProbe } from "../src/processIdentity.js";
import { effectOptions, writeCopilotBashWrapper, writeGhWrapper } from "../src/setupWorkspace.js";
import { initializeOperationalState, readConfig, writeCursorsState, type StartState, type WorkspaceDeclaration } from "../src/state.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import type { HookMode } from "../src/hookSync.js";
import { changePlainClone, forgetPlainClone } from "./support/plainClones.js";
import { addConfig, installOnce, intoRepository, plainInstall } from "./support/installFixture.js";
import {
  declaredChecks,
  ensureBuilt,
  git,
  makeLocalProduct,
  makeTempDirectory,
  repoRoot,
  seedTrackingRef,
  type TempDirectory,
  passingVerify,
  type LocalProduct
} from "./support/workspaceFixture.js";

const fixtures: TempDirectory[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

/** A healthy workspace for a case to break. Its folders are not repositories; see `intoRepository`. */
const installed = (
  declared: WorkspaceDeclaration = { checks: declaredChecks, verify: passingVerify },
  agents: string[] = ["claude"],
  mode?: HookMode
) => {
  const workspace = plainInstall({ agents, declared, ...(mode === undefined ? {} : { mode }) });
  return { ...workspace, fixture: workspace };
};

const report = (fixture: Pick<LocalProduct, "coordRoot" | "productRoot">) => doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home: null });

it("checks the launcher pin once per clone with or without checks and sees a later install", () => {
  const { fixture, clone, configPath } = installed();
  writeFileSync(join(clone, ".nvmrc"), "99.99.99");
  const env = { ...process.env, NVM_DIR: fixture.workspaceRoot };
  const pins = () => doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home: null, env })
    .findings.filter(row => row.class === "toolchain" && row.message.includes("99.99.99"));
  expect(pins()).toMatchObject([{ remediation: expect.stringContaining("nvm install 99.99.99") }]);
  const home = join(fixture.workspaceRoot, "owner");
  mkdirSync(join(home, ".nvm"), { recursive: true });
  writeFileSync(join(home, ".nvm/nvm.sh"), 'nvm() { test "$1" = use; }\n');
  expect(doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home })
    .findings.filter(row => row.class === "toolchain")).toEqual([]);
  editConfig(configPath, config => { config.checks = []; config.verify = { precommit: [], prepush: [] }; });
  const file = join(clone, ".nvmrc");
  rmSync(file);
  writeFileSync(join(clone, "node-version"), "99.99.99");
  symlinkSync("node-version", file);
  expect(pins()).toHaveLength(1);
  writeFileSync(join(env.NVM_DIR, "nvm.sh"), 'nvm() { test "$1" = use; }\n');
  expect(pins()).toEqual([]);
  rmSync(join(clone, "node-version"));
  expect(report(fixture).findings.filter(row => row.class === "toolchain"))
    .toMatchObject([{ subject: file, message: expect.stringContaining("Cannot read") }]);
});

const editConfig = (configPath: string, mutate: (config: Record<string, unknown>) => void): void => {
  const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
  mutate(config);
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
};

describe("coord doctor", () => {
  it("probes xterm without touching Apple settings or creating daemon files", () => {
    const { fixture, configPath } = installed();
    editConfig(configPath, config => { config.ownerUi = "xterm"; });
    let inspected = false;
    const result = doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home: null,
      terminalProfileHost: { installed: () => { inspected = true; return null; }, importProfile: () => { throw Error(); } } });
    expect(result.exitCode).toBe(0);
    expect(renderDoctorReport(result)).toContain("daemon stopped");
    expect(inspected).toBe(false);
    expect(existsSync(join(dirname(configPath), "owner-ui"))).toBe(false);
  });
  it("repairs a private copy without chmod of a hard-linked store entry", () => {
    const fixture = makeTempDirectory();
    fixtures.push(fixture);
    const root = fixture.workspaceRoot;
    writeFileSync(join(root, "package.json"), '{"version":"1.1.0"}');
    const store = join(root, "store");
    writeFileSync(store, "test", { mode: 0o600 });
    const helper = join(root, "spawn-helper");
    linkSync(store, helper);
    repairHelper(root, join(root, "pty.node"));
    expect(statSync(helper).mode & 0o777).toBe(0o700);
    expect(statSync(store).mode & 0o777).toBe(0o600);
  });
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

  it("checks the approved clone installer independently of the final commands while idle", () => {
    const { fixture, clone, configPath } = installed();
    const check = (cwd: string) => {
      editConfig(configPath, saved => {
        saved.checks = [{ name: "install", argv: ["true"] }];
        saved.dependencyInstall = { argv: ["./setup"], cwd };
      });
      return report(fixture).findings.filter(entry => entry.class === "toolchain").map(entry => entry.subject);
    };
    expect(check("client")).toEqual([expect.stringContaining("Missing install folder")]);
    mkdirSync(join(clone, "client"));
    symlinkSync("client", join(clone, "alias"));
    expect(check("alias")).toEqual([expect.stringContaining("symlink")]);
    expect(check("client")).toEqual(["./setup"]);
    writeFileSync(join(clone, "client/setup"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    expect(check("client")).toEqual([]);
    writeFileSync(join(clone, "client/.nvmrc"), "99.99.99");
    expect(check("client")).toEqual(["node (99.99.99 required by .nvmrc)"]);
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
    changePlainClone(clone, {}, { branch: "issue-161/claude" });
    editConfig(configPath, (saved) => {
      saved.checks = [];
      saved.dependencyInstall = { argv: ["missing-future-installer"] };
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
      .toEqual(["missing-future-check-261", "missing-future-installer"]);
  });

  it("reuses installation checks for startup without claiming runtime trust", () => {
    const { clone, configPath } = installed();
    const agent = readConfig(configPath).agents[0]!;
    const start = { configPath, issue: 161, branchTemplate: "issue-{issue}/{agent}" } as StartState;
    expect(inspectStartupAgent(start, agent).join("\n")).toContain("Expected issue branch issue-161/claude");
    changePlainClone(clone, {}, { branch: "issue-161/claude" });
    expect(inspectStartupAgent(start, agent)).toEqual([]);
    const hooks = join(clone, ".claude/settings.local.json");
    const doc = JSON.parse(readFileSync(hooks, "utf8")) as { hooks: Record<string, unknown> };
    delete doc.hooks.Stop;
    writeFileSync(hooks, JSON.stringify(doc));
    expect(inspectStartupAgent(start, agent).join("\n")).toMatch(/Stop|hook/i);
    changePlainClone(clone, { "consensus.agentId": "codex" });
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
    // The one real install here. Every other case starts from `installed`, which must be as healthy.
    ensureBuilt();
    const fixture = seedTrackingRef(makeLocalProduct(), "https://github.com/example/myserver.git");
    fixtures.push(fixture);
    installOnce(fixture, { home: null });
    const trackingTip = git(fixture.productRoot, "rev-parse", "refs/remotes/origin/main");
    expect(trackingTip).toBe(git(fixture.productRoot, "rev-parse", "HEAD"));
    const result = report(fixture);
    expect(result.findings).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(renderDoctorReport(result)).toContain("no findings");
    expect(report(installed().fixture)).toMatchObject({ findings: [], warnings: result.warnings, exitCode: 0 });
  });

  it("reports an outdated Grok launcher and a tracked Git guard with their remedies", () => {
    const { fixture, clone } = installed(undefined, ["grok"]);
    expect(report(fixture).findings).toEqual([]);
    writeFileSync(join(clone, "start-grok.sh"), '#!/bin/bash\nlauncher_environment "cursor" "agent"\n');
    expect(report(fixture).findings).toEqual([expect.objectContaining({ class: "launcher", message: expect.stringContaining("retired Cursor CLI") })]);
    intoRepository(fixture, clone, "grok");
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
    rmSync(join(withoutHooks.hooksDir, "coord-hooks.json"));
    rmSync(join(withoutHooks.hooksDir, "pre-commit"));
    expect(report(withoutHooks.fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.hooks);

    const withoutLauncher = installed();
    rmSync(join(withoutLauncher.clone, "start-claude.sh"));
    const launcherFindings = report(withoutLauncher.fixture).findings;
    expect(launcherFindings.map((item) => item.code)).toContain(DOCTOR_CODES.launcher);
    expect(launcherFindings.map((item) => item.code)).not.toContain(DOCTOR_CODES.hooks);
  });

  it("reports a launcher that cannot apply the configured effort", () => {
    const { fixture, clone, config, save } = installed(undefined, ["codex"]);
    const launcher = join(clone, "start-codex.sh");
    config.agents[0]!.effort = "high";
    save(config);
    expect(report(fixture).findings).toEqual([]);
    writeFileSync(launcher, readFileSync(launcher, "utf8").replace("# coord-start-settings-v1\n", ""));
    expect(report(fixture).findings).toMatchObject([{
      class: "launcher", subject: launcher, message: expect.stringContaining("starting settings"), remediation: expect.stringContaining("coord install")
    }]);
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
    changePlainClone(clone, { "consensus.agentId": "claude-a" });

    const lifecycle = report(fixture).findings.find((item) => item.class === "lifecycleHooks");
    expect(lifecycle?.message).toContain("no supported lifecycle-hook vendor mapping");
    expect(lifecycle?.remediation).toContain("delivery to pull");
  });

  it("accepts Muse's automatic delivery through its terminal adapter, without lifecycle hooks", () => {
    const { fixture, configPath } = installed(undefined, ["muse"]);
    expect(readConfig(configPath).agents).toMatchObject([{ id: "muse", delivery: "both" }]);
    expect(report(fixture)).toMatchObject({ findings: [], exitCode: 0 });
  });

  it("reports a missing or crossed agent identity", () => {
    const { fixture, clone } = installed();
    changePlainClone(clone, { "consensus.agentId": undefined });
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.identity);

    changePlainClone(clone, { "consensus.agentId": "codex" });
    const crossed = report(fixture).findings.find((item) => item.class === "identity");
    expect(crossed?.message).toContain("'codex'");
  });

  it("reports a clone wired to another workspace", () => {
    const { fixture, clone, configPath } = installed();
    changePlainClone(clone, { "coord.workspaceConfig": join(fixture.workspaceRoot, "other/config.json") });
    expect(report(fixture).findings).toMatchObject([{ class: "startCompatibility", subject: clone,
      message: expect.stringContaining(`does not point at ${configPath}`) }]);
  });

  it("reports hooks that a local core.hooksPath shadows", () => {
    const { fixture, clone } = installed();
    changePlainClone(clone, { "core.hooksPath": "elsewhere" });
    expect(report(fixture).findings).toMatchObject([{ class: "hooks", subject: clone, message: expect.stringContaining("'elsewhere'") }]);
  });

  it("reports a stale vendor stamp", () => {
    // The copies exist, so what makes them stale is the recorded source
    // commit, not their absence.
    const { fixture, configPath } = installed(undefined, ["claude"], "vendor");
    expect(report(fixture).findings).toEqual([]);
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
    const { fixture, configPath } = installed({ checks: declaredChecks });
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
    changePlainClone(clone, { "consensus.agentLabel": undefined });
    const result = report(fixture);
    expect(result.findings.length).toBeGreaterThan(1);
    expect(result.exitCode).toBe(Math.min(...result.findings.map((item) => item.code)));
    expect(renderDoctorReport(result)).toContain(`exit ${result.exitCode}`);
  });
});

describe("coord doctor — broken clones and configs", () => {
  it("reports, rather than throws, when a clone is no longer a repository", () => {
    const { fixture, clone } = installed();
    forgetPlainClone(clone);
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
    const root = makeTempDirectory();
    fixtures.push(root);
    writeFileSync(join(root.workspaceRoot, "config.json"), "{ not json");
    const result = doctor({ coordRoot: root.workspaceRoot, project: "myserver", home: null });
    expect(result.exitCode).toBe(DOCTOR_CODES.startCompatibility);
    expect(result.findings[0]?.class).toBe("startCompatibility");
  });

  // Branch preparation clears the bit to move HEAD and re-sets it afterwards. A
  // clone found with it clear means that restore did not finish, and the only
  // other symptom is a confusing "uncommitted changes" refusal on the next start.
  it("reports a clone with an unreadable index and continues checking the other agents", () => {
    const { fixture, clone, configPath } = installed(undefined, ["claude", "codex"]);
    intoRepository(fixture, clone, "claude");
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
    intoRepository(fixture, clone, "claude", "issue-295/claude");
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
    addConfig(clone, { "consensus.agentId": "codex" });
    expect(report(fixture)).toMatchObject({ exitCode: DOCTOR_CODES.identity, warnings: [warning],
      findings: expect.arrayContaining([expect.objectContaining({ class: "identity" })]) });
  });

  it("reports a clone redirected at a different install root", () => {
    const { fixture, clone } = installed();
    changePlainClone(clone, { "coord.installRoot": join(fixture.workspaceRoot, "another-checkout") });
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.installDrift);
  });

  it("reports hooks that lost the execute bit", () => {
    const { fixture, hooksDir } = installed();
    chmodSync(join(hooksDir, "pre-commit"), 0o644);
    const findings = report(fixture).findings;
    expect(findings.map((item) => item.code)).toContain(DOCTOR_CODES.hooks);
    expect(findings.find((item) => item.class === "hooks")?.message).toContain("not executable");
  });

  it("reports a manifest that names a path it may not", () => {
    const { fixture, hooksDir } = installed();
    const manifestFile = join(hooksDir, "coord-hooks.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { files: Record<string, string> };
    manifest.files["../../../victim"] = "a".repeat(64);
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    expect(report(fixture).findings.map((item) => item.code)).toContain(DOCTOR_CODES.hooks);
  });

  it("checks Copilot CLI availability, offline login state, hook conflicts, and enforcement wrapper integrity", () => {
    const { fixture, clone } = installed(undefined, ["copilot"]);
    const opts = effectOptions(() => undefined, false);
    writeGhWrapper({ installRoot: repoRoot, clone, options: opts });
    writeCopilotBashWrapper({ installRoot: repoRoot, clone, options: opts });
    const home = join(fixture.workspaceRoot, "copilot-home");
    const localBin = join(home, ".local/bin");
    const copilotDir = join(home, ".copilot");
    mkdirSync(localBin, { recursive: true });
    mkdirSync(copilotDir, { recursive: true });
    const baseEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: home };

    // 1. Missing copilot binary -> toolchain finding with install + login remediation.
    const missingBin = doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home, env: baseEnv });
    expect(missingBin.findings).toContainEqual(expect.objectContaining({
      code: DOCTOR_CODES.toolchain,
      subject: "copilot",
      remediation: expect.stringContaining("copilot login")
    }));

    // Install stub copilot binary in ~/.local/bin.
    writeFileSync(join(localBin, "copilot"), "#!/bin/sh\necho 1.0.129\n", { mode: 0o755 });

    // 2. Missing login fails even when GH_TOKEN is set or bare non-loopback BYOK URL lacks credentials.
    const withGhToken = doctor({
      coordRoot: fixture.coordRoot,
      productRoot: fixture.productRoot,
      home,
      env: { ...baseEnv, GH_TOKEN: "ghp_repo_only" }
    });
    expect(withGhToken.findings).toContainEqual(expect.objectContaining({ code: DOCTOR_CODES.toolchain, subject: "copilot" }));
    const bareByok = doctor({
      coordRoot: fixture.coordRoot,
      productRoot: fixture.productRoot,
      home,
      env: { ...baseEnv, COPILOT_PROVIDER_BASE_URL: "https://llm.example.com/v1" }
    });
    expect(bareByok.findings).toContainEqual(expect.objectContaining({ code: DOCTOR_CODES.toolchain, subject: "copilot" }));

    // 3. Stale account metadata (last_logged_in_user with empty logged_in_users) fails.
    writeFileSync(
      join(copilotDir, "config.json"),
      `// managed\n${JSON.stringify({ last_logged_in_user: { login: "octocat" }, logged_in_users: [] })}\n`
    );
    const staleEmpty = doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home, env: baseEnv });
    expect(staleEmpty.findings).toContainEqual(expect.objectContaining({ code: DOCTOR_CODES.toolchain, subject: "copilot" }));

    // 4. storeTokenPlaintext: true without matching token fails.
    writeFileSync(join(copilotDir, "settings.json"), JSON.stringify({ storeTokenPlaintext: true }));
    writeFileSync(
      join(copilotDir, "config.json"),
      JSON.stringify({ last_logged_in_user: { login: "octocat" }, logged_in_users: [{ login: "octocat" }], copilot_tokens: {} })
    );
    const stalePlain = doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home, env: baseEnv });
    expect(stalePlain.findings).toContainEqual(expect.objectContaining({ code: DOCTOR_CODES.toolchain, subject: "copilot" }));
    rmSync(join(copilotDir, "settings.json"));

    // 5. Saved keychain metadata passes with exit 0 + explicit offline warning.
    const savedKeychain = doctor({ coordRoot: fixture.coordRoot, productRoot: fixture.productRoot, home, env: baseEnv });
    expect(savedKeychain.exitCode).toBe(0);
    expect(savedKeychain.findings).toEqual([]);
    expect(savedKeychain.warnings.join("\n")).toContain("not verified offline");

    // 6. COPILOT_GITHUB_TOKEN passes cleanly with no auth warning.
    const withToken = doctor({
      coordRoot: fixture.coordRoot,
      productRoot: fixture.productRoot,
      home,
      env: { ...baseEnv, COPILOT_GITHUB_TOKEN: "ghu_copilot_token" }
    });
    expect(withToken.exitCode).toBe(0);
    expect(withToken.findings).toEqual([]);
    expect(withToken.warnings).toEqual([]);

    // 7. Foreign preToolUse handler in .github/copilot/settings.local.json reports DOCTOR_CODES.lifecycleHooks.
    const copilotSettings = join(clone, ".github/copilot/settings.local.json");
    const originalSettings = readFileSync(copilotSettings, "utf8");
    const parsedSettings = JSON.parse(originalSettings) as { hooks: Record<string, unknown[]> };
    parsedSettings.hooks.preToolUse!.push({ type: "command", bash: "echo owner-hook" });
    writeFileSync(copilotSettings, JSON.stringify(parsedSettings, null, 2));
    const conflictReport = doctor({
      coordRoot: fixture.coordRoot,
      productRoot: fixture.productRoot,
      home,
      env: { ...baseEnv, COPILOT_GITHUB_TOKEN: "ghu_copilot_token" }
    });
    expect(conflictReport.findings).toContainEqual(expect.objectContaining({
      code: DOCTOR_CODES.lifecycleHooks,
      subject: copilotSettings
    }));
    writeFileSync(copilotSettings, originalSettings);

    // 8. Tampered .coord/bin/copilot-bash, .coord/bin/gh, and start-copilot.sh report actionable findings.
    const bashShim = join(clone, ".coord/bin/copilot-bash");
    const origBash = readFileSync(bashShim, "utf8");
    writeFileSync(bashShim, `${origBash}\n# edited\n`, { mode: 0o755 });
    const tamperedBash = doctor({
      coordRoot: fixture.coordRoot,
      productRoot: fixture.productRoot,
      home,
      env: { ...baseEnv, COPILOT_GITHUB_TOKEN: "ghu_copilot_token" }
    });
    expect(tamperedBash.findings).toContainEqual(expect.objectContaining({ code: DOCTOR_CODES.gitShim, subject: bashShim }));
    writeFileSync(bashShim, origBash, { mode: 0o755 });

    const launcherPath = join(clone, "start-copilot.sh");
    const origLauncher = readFileSync(launcherPath, "utf8");
    writeFileSync(launcherPath, `${origLauncher}\n# edited\n`, { mode: 0o755 });
    const tamperedLauncher = doctor({
      coordRoot: fixture.coordRoot,
      productRoot: fixture.productRoot,
      home,
      env: { ...baseEnv, COPILOT_GITHUB_TOKEN: "ghu_copilot_token" }
    });
    expect(tamperedLauncher.findings).toContainEqual(expect.objectContaining({ code: DOCTOR_CODES.launcher, subject: launcherPath }));
    writeFileSync(launcherPath, origLauncher, { mode: 0o755 });

    // 9. Sandbox process-identification check fails on a failing probe command and on an empty-output probe both inside and outside.
    const defaultProbe = sandboxProcessProbe(process.pid);
    if (defaultProbe !== null) {
      const failingProbe = doctor({
        coordRoot: fixture.coordRoot,
        productRoot: fixture.productRoot,
        home,
        env: { ...baseEnv, COPILOT_GITHUB_TOKEN: "ghu_copilot_token" },
        copilotSandboxProbe: { command: "/bin/sh", args: ["-c", "exit 1"], parse: defaultProbe.parse }
      });
      expect(failingProbe.findings).toContainEqual(expect.objectContaining({
        code: DOCTOR_CODES.toolchain,
        subject: "copilot",
        message: expect.stringContaining("Process identification is unavailable inside Copilot's sandbox"),
        remediation: expect.stringContaining("process identification")
      }));

      const emptyProbe = doctor({
        coordRoot: fixture.coordRoot,
        productRoot: fixture.productRoot,
        home,
        env: { ...baseEnv, COPILOT_GITHUB_TOKEN: "ghu_copilot_token" },
        copilotSandboxProbe: { command: "/bin/sh", args: ["-c", "exit 0"], parse: defaultProbe.parse }
      });
      expect(emptyProbe.findings).toContainEqual(expect.objectContaining({
        code: DOCTOR_CODES.toolchain,
        subject: "copilot",
        message: expect.stringContaining("Process identification is unavailable inside Copilot's sandbox"),
        remediation: expect.stringContaining("process identification")
      }));
    }
  });
});
