import {
  chooseOnboardingSettings,
  chooseProjectChecks,
  detectDependencyInstall,
  discoverProjectChecks,
  parseCheckCommand,
  reconcileFinalChecks,
  resolveProjectChecks,
  settingsForChecks
} from "../src/projectChecks.js";
import { observeInstallOutputs, receiptOutputsIntact } from "../src/dependencyInstall.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  HookPolicyError,
  renderHookScope,
  runVerifyPhase,
  unresolvableCommands,
  verifyCommands
} from "../src/hookPolicy.js";
import { buildWorkspaceConfig, proposeProjectPolicy } from "../src/setupWorkspace.js";
import {
  classifyChanges,
  inspectOutgoingChanges,
  inspectRangeChanges,
  inspectStagedChanges,
  isCoordinationEvidencePath,
  selectCandidateVerification,
  selectVerification
} from "../src/changeClassification.js";
import { renderAgentsProtocolBlock } from "../src/agentsProtocol.js";
import { applyManagedBlock, ManagedBlockError, removeManagedBlock } from "../src/productIgnore.js";
import {
  themeNames,
  resolveOwnerUi,
  checkAmendmentSchema,
  coordinatorConfigSchema,
  startStateSchema,
  workspaceDeclarationSchema,
  type CoordinatorConfig
} from "../src/state.js";
import { git, makeGitRepo, makeLocalProduct, seedTrackingRef, repoRoot } from "./support/workspaceFixture.js";
import fastConfig from "../vitest.config.js";
import systemConfig from "../vitest.system.config.js";
import e2eConfig from "../vitest.e2e.config.js";

const config = (overrides: Record<string, unknown> = {}): CoordinatorConfig =>
  coordinatorConfigSchema.parse({
    project: "myserver",
    origin: "https://github.com/example/myserver.git",
    agents: [{ id: "claude", root: "../myserver-claude", launcher: "start-claude.sh" }],
    branch: "issue-{issue}/{agent}",
    checks: [{ name: "test", argv: ["go", "test", "./..."] }],
    ...overrides
  });

it("validates owner settings against the local palettes and resolves kind separately", () => {
  expect(Object.keys(JSON.parse(readFileSync(join(repoRoot, "templates/xterm/themes.json"), "utf8")))).toEqual([...themeNames]);
  expect(resolveOwnerUi(config({ ownerUi: "xterm" }).ownerUi)).toEqual({ kind: "xterm", fontSize: 16, fontFamily: "monospace" });
  expect(resolveOwnerUi({ kind: "terminal", fontSize: 24 }, "none")).toMatchObject({ kind: "none", fontSize: 24 });
  for (const ownerUi of ["bad", { kind: "xterm", fontFamily: "x\ny" }, { kind: "none", fontSize: 73 },
    { kind: "terminal", fontSize: 6.5 }, { kind: "xterm", extra: true }]) {
    expect(() => config({ ownerUi })).toThrow();
    expect(workspaceDeclarationSchema.safeParse({ ownerUi }).success).toBe(false);
  }
  expect(() => config({ agents: [{ ...config().agents[0], xterm: { theme: "custom" } }] })).toThrow();
});

describe("declared verification", () => {
  it("runs argument vectors from any ecosystem, in declared order", () => {
    const ran: string[][] = [];
    const result = runVerifyPhase({
      clone: "/tmp/clone",
      config: config({
        verify: {
          precommit: [
            { name: "vet", argv: ["go", "vet", "./..."] },
            { name: "test", argv: ["cargo", "test"] }
          ],
          prepush: []
        }
      }),
      phase: "precommit",
      log: () => undefined,
      runner: (command) => {
        ran.push([...command.argv]);
        return 0;
      }
    });
    expect(result.ok).toBe(true);
    expect(ran).toEqual([
      ["go", "vet", "./..."],
      ["cargo", "test"]
    ]);
  });

  it("stops at the first failure and names the command that failed", () => {
    const ran: string[] = [];
    const result = runVerifyPhase({
      clone: "/tmp/clone",
      config: config({
        verify: {
          precommit: [
            { name: "first", argv: ["make", "lint"] },
            { name: "second", argv: ["make", "test"] }
          ],
          prepush: []
        }
      }),
      phase: "precommit",
      log: () => undefined,
      runner: (command) => {
        ran.push(command.name);
        return command.name === "first" ? 3 : 0;
      }
    });
    expect(result).toMatchObject({ ok: false, exitCode: 3 });
    expect(ran).toEqual(["first"]);
  });

  it("treats a missing declaration as an error and an explicit empty one as consent", () => {
    expect(() => verifyCommands(config(), "precommit")).toThrow(HookPolicyError);
    expect(() => verifyCommands(config(), "precommit")).toThrow(/declares no `verify`/);

    const optedOut = config({ verify: { precommit: [], prepush: [] } });
    expect(verifyCommands(optedOut, "precommit")).toEqual([]);
    expect(runVerifyPhase({ clone: "/tmp/clone", config: optedOut, phase: "precommit", log: () => undefined })).toEqual({
      ok: true
    });
  });

  it("reports declared executables that are not on PATH", () => {
    const missing = unresolvableCommands(
      config({
        checks: [{ name: "test", argv: ["true"] }],
        verify: {
          precommit: [{ name: "nope", argv: ["definitely-not-a-real-binary-xyz"] }],
          prepush: []
        }
      }),
      repoRoot
    );
    expect(missing).toEqual(["definitely-not-a-real-binary-xyz"]);
  });

  it("resolves a relative command against the clone, and requires it to be executable", () => {
    const clone = mkdtempSync(join(tmpdir(), "coord-argv-"));
    try {
      const declared = config({ checks: [{ name: "local", argv: ["./scripts/check.sh"] }] });
      // Absent: reported wherever doctor happens to be invoked from.
      expect(unresolvableCommands(declared, clone)).toEqual(["./scripts/check.sh"]);

      // Present but not executable is still not something a hook can spawn.
      mkdirSync(join(clone, "scripts"), { recursive: true });
      writeFileSync(join(clone, "scripts", "check.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o644 });
      expect(unresolvableCommands(declared, clone)).toEqual(["./scripts/check.sh"]);

      chmodSync(join(clone, "scripts", "check.sh"), 0o755);
      expect(unresolvableCommands(declared, clone)).toEqual([]);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });
});

describe("pre-push scope", () => {
  it("renders declared prefixes and files as line-oriented output", () => {
    expect(
      renderHookScope(
        config({ workflowCriticalPrefixes: ["cmd/", "internal/"], workflowCriticalFiles: ["go.mod"] })
      )
    ).toBe("prefix\tcmd/\nprefix\tinternal/\nfile\tgo.mod\n");
  });

  it("renders nothing when no narrowing was declared, so the hook gates everything", () => {
    expect(renderHookScope(config())).toBe("");
  });

  it("rejects entries that would be ambiguous across the hook boundary", () => {
    expect(() => config({ workflowCriticalPrefixes: ["two words/"] })).toThrow();
  });
});

describe("installer proposals", () => {
  it.each(["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"])("proposes pytest without a linter for %s", (marker) => {
    const root = mkdtempSync(join(tmpdir(), "coord-python-"));
    try {
      writeFileSync(join(root, marker), "# fixture\n");
      const test = { name: "test", argv: ["pytest", "-q"] };
      expect(proposeProjectPolicy(root)).toEqual({
        toolchain: "python", verify: { precommit: [test], prepush: [] }, checks: [test],
        workflowCriticalPrefixes: ["src/", "tests/", "test/"],
        workflowCriticalFiles: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "pytest.ini", "tox.ini",
          "uv.lock", "poetry.lock", "Pipfile", "Pipfile.lock"]
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each([
    ["block dependency", "dependencies:\n  flutter:\n    sdk: flutter # SDK\n", true],
    ["quoted inline dependency", 'dependencies: {flutter: {sdk: "flutter"}}\n', true],
    ["development SDK", "dev_dependencies: {flutter_test: {sdk: flutter}}\n", true],
    ["plain Dart", 'environment: {sdk: "^3.0.0"}\n', false],
    ["description string", "description: |\n  sdk: flutter\n", false],
    ["comment", "# sdk: flutter\n", false],
    ["malformed YAML", "dependencies: [\n", false],
    ["non-mapping", "- sdk: flutter\n", false]
  ])("identifies Flutter by its SDK mapping: %s", (_name, manifest, flutter) => {
    const root = mkdtempSync(join(tmpdir(), "coord-flutter-"));
    try {
      writeFileSync(join(root, "pubspec.yaml"), String(manifest));
      const proposal = proposeProjectPolicy(root);
      if (flutter) {
        const analyze = { name: "analyze", argv: ["flutter", "analyze", "--no-fatal-infos", "--no-fatal-warnings"] };
        const test = { name: "test", argv: ["flutter", "test"] };
        expect(proposal).toEqual({
          toolchain: "flutter", verify: { precommit: [analyze], prepush: [test] }, checks: [analyze, test],
          workflowCriticalPrefixes: ["lib/", "test/", "integration_test/", "android/", "ios/", "web/", "macos/", "windows/", "linux/"],
          workflowCriticalFiles: ["pubspec.yaml", "pubspec.lock", "analysis_options.yaml"]
        });
      } else {
        expect(proposal.checks).toBeUndefined();
        expect(proposal.verify).toBeUndefined();
        expect(proposal.toolchain).toBeUndefined();
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("preserves usable project gates and only falls back from incidental tooling", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-mixed-"));
    try {
      writeFileSync(join(root, "pyproject.toml"), "# fixture\n");
      writeFileSync(join(root, "pubspec.yaml"), "dependencies: {flutter: {sdk: flutter}}\n");
      writeFileSync(join(root, "go.mod"), "module example.com/x\n");
      writeFileSync(join(root, "Cargo.toml"), "[package]\n");
      expect(proposeProjectPolicy(root).toolchain).toBe("cargo");
      rmSync(join(root, "Cargo.toml"));
      expect(proposeProjectPolicy(root).toolchain).toBe("go");
      rmSync(join(root, "go.mod"));
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "existing-test" } }));
      expect(proposeProjectPolicy(root).checks?.[0]?.argv).toEqual(["npm", "run", "--silent", "test"]);
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { lint: "incidental-tool" } }));
      expect(proposeProjectPolicy(root).toolchain).toBe("flutter");
      rmSync(join(root, "pubspec.yaml"));
      expect(proposeProjectPolicy(root)).toMatchObject({ toolchain: "npm", checks: undefined });
      rmSync(join(root, "package.json"));
      writeFileSync(join(root, "Makefile"), "check:\n\ttrue\ntest:\n\ttrue\n");
      expect(proposeProjectPolicy(root).checks?.[0]?.argv).toEqual(["make", "test"]);
      writeFileSync(join(root, "pubspec.yaml"), "dependencies: {flutter: {sdk: flutter}}\n");
      expect(proposeProjectPolicy(root).toolchain).toBe("make");
      writeFileSync(join(root, "Makefile"), "check:\n\ttrue\n");
      expect(proposeProjectPolicy(root).toolchain).toBe("flutter");
      rmSync(join(root, "pubspec.yaml"));
      expect(proposeProjectPolicy(root).toolchain).toBe("python");
      const declared = workspaceDeclarationSchema.parse({ toolchain: "custom", verify: { precommit: [], prepush: [] },
        checks: [{ name: "custom", argv: ["make", "check"] }], workflowCriticalPrefixes: ["custom/"], workflowCriticalFiles: [] });
      const configured = buildWorkspaceConfig({ project: "fixture", origin: "https://example.com/fixture.git", baseBranch: "main",
        agents: ["codex"], profile: "solo", cloneRoot: "/clones", workspaceDir: "/runtime", completesRoot: "/completes",
        declared, proposal: proposeProjectPolicy(root) }, undefined);
      expect(configured).toMatchObject(declared);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("proposes an exact tracked prose allowlist with empty checks and product fallback", () => {
    const fixture = makeGitRepo();
    try {
      const root = fixture.productRoot;
      const files = ["README.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md", "docs/guide.md", "docs/AGENTS.md",
        "docs/SKILL.md", "templates/product/AGENTS.md", "src/notes.md", "docs/build.ts", "docs/run.md"];
      for (const path of files) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), "fixture\n");
      }
      chmodSync(join(root, "docs/run.md"), 0o755);
      symlinkSync("guide.md", join(root, "docs/link.md"));
      git(root, "add", ...files, "docs/link.md");
      writeFileSync(join(root, "docs/untracked.md"), "not proposed\n");
      const proposal = proposeProjectPolicy(root);
      expect(proposal.documentation).toEqual({ paths: ["README.md", "docs/guide.md"], verify: { precommit: [], prepush: [] }, checks: [] });
      const input = { project: "fixture", origin: "https://example.com/fixture.git", baseBranch: "main",
        agents: ["codex"], profile: "solo", cloneRoot: "/clones", workspaceDir: "/runtime", completesRoot: "/completes",
        declared: workspaceDeclarationSchema.parse({ checks: [{ name: "product", argv: ["false"] }] }), proposal
      };
      const configured = buildWorkspaceConfig(input, undefined);
      expect(configured.documentation).toEqual(proposal.documentation);
      // Owners can declare reviewed reference documents even when their names
      // would otherwise identify agent instructions in the generated proposal.
      const referencePaths = ["docs/AGENTS.md", "docs/SKILL.md"];
      const explicit = buildWorkspaceConfig({ ...input, declared: workspaceDeclarationSchema.parse({
        ...input.declared,
        documentation: { paths: [...proposal.documentation!.paths, ...referencePaths],
          verify: { precommit: [], prepush: [] }, checks: [] }
      }) }, undefined);
      const changes = (paths: string[]) => ({ identity: "fixture", changes: paths.map((path) => ({ status: "M", paths: [Buffer.from(path)] })) });
      for (const phase of ["precommit", "prepush", "finalization"] as const) {
        expect(selectVerification(changes(["README.md"]), configured, phase, configured.checks).commands).toEqual([]);
        for (const path of [...referencePaths, "docs/run.md", "docs/link.md"]) {
          expect(selectVerification(changes([path]), configured, phase, configured.checks).commands).toEqual(configured.checks);
        }
        for (const path of referencePaths) {
          expect(selectVerification(changes([path]), explicit, phase, explicit.checks).commands).toEqual([]);
          expect(selectVerification(changes([path, "src/notes.md"]), explicit, phase, explicit.checks).commands).toEqual(explicit.checks);
        }
      }
      expect(classifyChanges(changes(["README.md", "docs/build.ts"]), configured).kind).toBe("product");
      expect(classifyChanges(changes(["docs/untracked.md"]), configured).kind).toBe("product");
      expect(config({ checks: [] }).checks).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("proposes from the project's own tree, and proposes nothing it cannot recognise", () => {
    // The coordination repo is a pnpm project, so its own proposal says so.
    const own = proposeProjectPolicy(repoRoot);
    expect(own.toolchain).toBe("pnpm");
    expect(own.verify?.precommit[0]?.argv).toEqual(["pnpm", "run", "check:fast"]);
    expect(own.verify?.prepush[0]?.argv).toEqual(["pnpm", "run", "test:e2e"]);

    // A directory with no recognisable ecosystem gets no proposal at all, so the
    // installer refuses rather than inventing checks nobody declared.
    const unknown = proposeProjectPolicy(join(repoRoot, "test", "support"));
    expect(unknown.verify).toBeUndefined();
    expect(unknown.checks).toBeUndefined();
  });

  it("omits verify when nothing was recognized, rather than writing an opt-out", () => {
    // An empty verify is the operator's explicit "this project has no local
    // checks". A proposal that found nothing must not sign that on their behalf.
    const root = mkdtempSync(join(tmpdir(), "coord-propose-"));
    try {
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "echo ok" } }));
      expect(proposeProjectPolicy(root).verify).toBeUndefined();
      writeFileSync(join(root, "README.md"), "not in git\n");
      expect(proposeProjectPolicy(root).documentation).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const makeRoot = mkdtempSync(join(tmpdir(), "coord-propose-"));
    try {
      writeFileSync(join(makeRoot, "Makefile"), "test:\n\techo ok\n");
      const proposal = proposeProjectPolicy(makeRoot);
      expect(proposal.toolchain).toBe("make");
      expect(proposal.verify).toBeUndefined();
    } finally {
      rmSync(makeRoot, { recursive: true, force: true });
    }
  });

  it("proposes non-Node argument vectors for non-Node trees", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-propose-"));
    try {
      writeFileSync(join(root, "go.mod"), "module example.com/x\n");
      const go = proposeProjectPolicy(root);
      expect(go.toolchain).toBe("go");
      expect(go.verify?.precommit[0]?.argv).toEqual(["go", "vet", "./..."]);
      expect(go.workflowCriticalFiles).toEqual(["go.mod", "go.sum"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const cargoRoot = mkdtempSync(join(tmpdir(), "coord-propose-"));
    try {
      writeFileSync(join(cargoRoot, "Cargo.toml"), "[package]\nname = \"x\"\n");
      const cargo = proposeProjectPolicy(cargoRoot);
      expect(cargo.toolchain).toBe("cargo");
      expect(cargo.checks?.[0]?.argv).toEqual(["cargo", "test"]);
    } finally {
      rmSync(cargoRoot, { recursive: true, force: true });
    }
  });
});

describe("shipped examples", () => {
  it("aligns tracked and refreshed verification instructions with evidence exemptions", () => {
    const normalize = (text: string) => text.replace(/\s+/g, " ");
    const tracked = normalize(readFileSync(join(repoRoot, "AGENTS.md"), "utf8").split("<!-- coordination protocol")[0]!);
    const protocol = normalize(renderAgentsProtocolBlock(repoRoot));
    for (const content of [tracked, protocol]) {
      expect(content).not.toContain("Run `pnpm check:fast` before commits");
      expect(content).not.toContain("`verify.precommit` is `pnpm check:fast`");
      expect(content).not.toContain("every required check");
      expect(content).not.toMatch(/hook owns (?:that|its) mandatory check/i);
      expect(content).not.toMatch(/investigate (?:a finding|findings)/i);
      expect(content).toContain("not a manual product suite");
      expect(content).toContain("run each test file this issue adds or changes, in full, in your own clone.");
      expect(content).toContain("Do not run the full suite yourself, even if the hooks run no checks.");
      expect(content).toContain("do not run the implementations' test files or suites, including your own, even if no results are recorded.");
      expect(content).toContain("write, run and cite small checks of your own, with the test runner if useful, including the same check against every implementation");
      expect(content).toContain("Report missing results as missing, not as a pass.");
      expect(content).toContain("Only when an issue is about the tests themselves may its approved plan explicitly ask for a wider run.");
      expect(content).toContain("Naming a hook or coordinator command in a plan does not assign it to you.");
      expect(content).toContain("owns any configured final checks");
    }
    expect(tracked).toContain("Either list may be empty");
    expect(tracked).toContain("owner-driven manual work, which has no final coordinator check");
    expect(protocol).toContain("When finalizing, do not run the full suite yourself, even if the hooks run no checks.");
    expect(protocol).toContain("coord owns any configured candidate and final checks");
    expect(protocol).not.toContain("pnpm");
  });

  it("declares a focused docs profile, not a Markdown-wide exemption", () => {
    const example = coordinatorConfigSchema.parse(JSON.parse(readFileSync(join(repoRoot, "config.example.json"), "utf8")));
    expect(example.documentation?.paths).toContain("README.md");
    expect(example.documentation?.paths).not.toContain("templates/product/AGENTS.protocol.md");
    expect(example.documentation?.checks.at(-1)?.argv).toEqual(["pnpm", "check:docs"]);
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["check:docs"]).toContain("shipped examples|verification instructions");
    expect(pkg.scripts["check:docs"]).not.toContain("check:fast");
  });
  it("ships release-preparation docs without machine-specific paths or private-install wording", () => {
    // The owner deferred LICENSE; this change prepares, but does not complete, the release.
    for (const file of ["CONTRIBUTING.md", "SECURITY.md"]) {
      expect(readFileSync(join(repoRoot, file), "utf8").trim(), file).not.toBe("");
    }
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { private?: boolean };
    expect(pkg.private).toBe(true);
    const files = [
      "README.md",
      ...readdirSync(join(repoRoot, "docs")).filter((file) => file.endsWith(".md")).map((file) => `docs/${file}`),
      "config.example.json",
      "config.product.example.json",
      "scripts/bootstrap.sh"
    ];
    for (const file of files) {
      const content = readFileSync(join(repoRoot, file), "utf8");
      expect(content, file).not.toMatch(/\/Volumes\/|\/Users\/[A-Za-z]/);
      expect(content, file).not.toMatch(/\b(?:repo|repository) is private\b|Private repos/i);
    }
  });

  it("declares coordinator verification whose final components equal pnpm check, over a disjoint test partition", () => {
    const example = coordinatorConfigSchema.parse(JSON.parse(readFileSync(join(repoRoot, "config.example.json"), "utf8")));
    expect(example.verification?.mode).toBe("coordinator");
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const leaves = (script: string): string[] => pkg.scripts[script]!.startsWith("pnpm ")
      ? pkg.scripts[script]!.split(" && ").flatMap((step) => leaves(step.replace(/^pnpm (?:run )?/, "")))
      : [script];
    expect(example.checks.map((check) => check.name).filter((name) => name !== "install").sort()).toEqual(leaves("check").sort());

    const tests = readdirSync(join(repoRoot, "test")).filter((file) => file.endsWith(".test.ts")).map((file) => `test/${file}`);
    const suites = [fastConfig, systemConfig, e2eConfig].map((config) => config.test!);
    for (const file of tests) {
      const owners = suites.filter((suite) => (suite.include ?? []).some((glob) => matchesGlob(file, glob)) &&
        !(suite.exclude ?? []).some((glob) => matchesGlob(file, glob)));
      expect(owners, file).toHaveLength(1);
    }

    // Caching across evidence-only commits is sound only if no cached check reads evidence paths.
    const tsconfigs = ["tsconfig.json", "test/tsconfig.json"].flatMap((file) =>
      (JSON.parse(readFileSync(join(repoRoot, file), "utf8")) as { include: string[] }).include);
    const roots = [...tsconfigs, ...suites.flatMap((suite) => suite.include ?? []), ...pkg.scripts.lint!.split(" ").slice(1)];
    for (const root of roots) {
      const normalized = root.replace(/^(?:\.\.?\/)+/, "");
      expect(isCoordinationEvidencePath(normalized) || normalized.startsWith("."), root).toBe(false);
    }
  });

  it("keeps config.product.example.json parseable by the driver's own schema", () => {
    const example = JSON.parse(readFileSync(join(repoRoot, "config.product.example.json"), "utf8")) as unknown;
    expect(coordinatorConfigSchema.safeParse(example).success).toBe(true);
  });
});

describe("shared change classification", () => {
  const docs = {
    paths: ["README.md", "docs/tab\tand\nnewline.md", "docs/picture.png"],
    verify: { precommit: [{ name: "docs", argv: ["true"] }], prepush: [{ name: "docs", argv: ["true"] }] },
    checks: [{ name: "docs-final", argv: ["true"] }]
  };
  const policy = config({ documentation: docs });
  const changed = (...paths: string[]) => ({ identity: "test-input", changes: paths.map((path) => ({ status: "M", paths: [Buffer.from(path)] })) });

  it.each([".plans/issue-1/plan.md", ".code-reviews/issue-1/comparison.md", ".signals/issue-1/ready.json",
    ".amendments/issue-1/a.json", ".escalations/issue-1/e.md"])("skips evidence %s without a product runner", (path) => {
    const measurements: unknown[] = [];
    expect(runVerifyPhase({ clone: "/unused", config: policy, phase: "precommit", changes: changed(path),
      log: () => {}, record: (row) => measurements.push(row), runner: () => { throw new Error("must not run"); } })).toEqual({ ok: true });
    expect(measurements).toEqual([expect.objectContaining({ command: null, classification: "coordination", exitCode: 0 })]);
  });

  it("selects documentation consistently in every phase, retaining product fallback", () => {
    for (const phase of ["precommit", "prepush", "finalization"] as const) {
      const product = [{ name: "product", argv: ["false"] }];
      expect(selectVerification(changed("README.md", ".signals/issue-1/ready.json"), policy, phase, product).commands)
        .toEqual(phase === "finalization" ? docs.checks : docs.verify[phase]);
      expect(selectVerification(changed("README.md", "src/main.ts"), policy, phase, product).commands).toEqual(product);
      expect(selectVerification({ changes: null, identity: "missing" }, policy, phase, product).commands).toEqual(product);
      expect(selectVerification(changed("README.md"), config(), phase, product).commands).toEqual(product);
    }
  });

  it.each(["src/main.ts", "test/docs.test.ts", "githooks/pre-commit", "templates/product/AGENTS.protocol.md",
    "package.json", "pnpm-lock.yaml", "vitest.config.ts", "unknown.md", "evil\n.signals/a"])("keeps %s in product checks", (path) => {
    expect(classifyChanges(changed(path), policy).kind).toBe("product");
  });

  it("includes both rename sides, exact unusual names, and fails closed on malformed/type changes", () => {
    expect(classifyChanges(changed("docs/tab\tand\nnewline.md"), policy).kind).toBe("documentation");
    expect(classifyChanges({ identity: "rename", changes: [{ status: "R100", paths: [Buffer.from("src/x"), Buffer.from("README.md")] }] }, policy).kind).toBe("product");
    for (const status of ["U", "T", "?", " ", "R100"]) {
      expect(classifyChanges({ identity: "bad", changes: [{ status, paths: [Buffer.from("README.md")] }] }, policy).kind).toBe("product");
    }
    expect(classifyChanges({ identity: "empty", changes: [] }, policy).kind).toBe("product");
    expect(classifyChanges({ identity: "encoding", changes: [{ status: "M", paths: [Buffer.from([255])] }] }, policy).kind).toBe("product");
    expect(classifyChanges(changed("README.md"), config({ documentation: docs, workflowCriticalFiles: ["README.md"] })).kind).toBe("product");
    expect(classifyChanges(changed("docs/picture.png"), config({ documentation: docs, workflowCriticalPrefixes: ["docs/"] })).kind).toBe("product");
  });

  it("inspects index and actual push refs, not unstaged work or HEAD alone", () => {
    const fixture = seedTrackingRef(makeLocalProduct("plain"));
    const root = fixture.productRoot;
    try {
      const base = git(root, "rev-parse", "HEAD");
      mkdirSync(join(root, "docs"));
      writeFileSync(join(root, "README.md"), "updated\n");
      writeFileSync(join(root, "docs/tab\tand\nnewline.md"), "unusual docs name\n");
      git(root, "add", "README.md", "docs/tab\tand\nnewline.md");
      writeFileSync(join(root, "source.ts"), "unstaged product\n");
      expect(classifyChanges(inspectStagedChanges(root), policy).kind).toBe("documentation");
      git(root, "commit", "-qm", "docs");
      const docPin = git(root, "rev-parse", "HEAD");
      const refs = `refs/heads/manual ${docPin} refs/heads/manual ${"0".repeat(40)}\n`;
      expect(classifyChanges(inspectOutgoingChanges(root, refs, "origin", "main"), policy).kind).toBe("documentation");
      expect(classifyChanges(inspectOutgoingChanges(root, refs, "missing", "main"), policy).kind).toBe("product");
      expect(classifyChanges(inspectRangeChanges(root, "f".repeat(40), docPin), policy).kind).toBe("product");
      git(root, "add", "source.ts");
      git(root, "commit", "-qm", "product");
      // A later HEAD is irrelevant when Git supplies the earlier outgoing pin.
      expect(classifyChanges(inspectOutgoingChanges(root, refs, "origin", "main"), policy).kind).toBe("documentation");
      const productPin = git(root, "rev-parse", "HEAD");
      const mixed = `${refs}refs/heads/other ${productPin} refs/heads/other ${base}\n`;
      expect(classifyChanges(inspectOutgoingChanges(root, mixed, "origin", "main"), policy).kind).toBe("product");
      expect(classifyChanges(inspectOutgoingChanges(root, "malformed", "origin", "main"), policy).kind).toBe("product");
      git(root, "mv", "source.ts", "docs/picture.png");
      expect(classifyChanges(inspectStagedChanges(root), policy).kind).toBe("product");
    } finally { fixture.cleanup(); }
  });

  it("selects candidate checks from declared coverage, pulling risk rules forward and expanding to the full gate", () => {
    const command = (name: string) => ({ name, argv: [name] });
    const start = {
      checks: ["install", "lint", "test:fast", "build", "test:e2e"].map(command),
      documentation: docs,
      verification: {
        mode: "coordinator" as const,
        maxConcurrentExpensive: 1,
        candidate: {
          checks: ["install", "lint", "test:fast"].map(command),
          covers: { prefixes: ["src/", "test/"], files: [] },
          rules: [
            { prefixes: ["githooks/"], files: [], add: ["test:e2e"] },
            { prefixes: [], files: ["pnpm-lock.yaml"], add: "all" as const }
          ]
        }
      }
    };
    const names = (input: Parameters<typeof selectCandidateVerification>[0]) =>
      selectCandidateVerification(input, start).commands.map((check) => check.name);
    const full = start.checks.map((check) => check.name);
    expect(names(changed(".signals/issue-1/ready.json"))).toEqual([]);
    expect(names(changed("README.md"))).toEqual(["docs-final"]);
    expect(names(changed("src/x.ts", ".plans/issue-1/plan.md"))).toEqual(["install", "lint", "test:fast"]);
    expect(names(changed("githooks/pre-push"))).toEqual(["install", "lint", "test:fast", "test:e2e"]);
    expect(names(changed("pnpm-lock.yaml"))).toEqual(full);
    expect(names(changed("tools/x"))).toEqual(full);
    expect(names({ identity: "rename", changes: [{ status: "R100", paths: [Buffer.from("src/a.ts"), Buffer.from("githooks/a")] }] }))
      .toEqual(["install", "lint", "test:fast", "test:e2e"]);
    expect(names({ identity: "encoding", changes: [{ status: "M", paths: [Buffer.from([255])] }] })).toEqual(full);
    expect(selectCandidateVerification({ identity: "missing", changes: null }, start)).toMatchObject({ expanded: true });
    expect(names({ identity: "missing", changes: null })).toEqual(full);
  });

  it("preserves an explicit docs profile through installation configuration", () => {
    const result = buildWorkspaceConfig({ project: "fixture", origin: "https://example.com/fixture.git", baseBranch: "main",
      agents: ["codex"], profile: "solo", cloneRoot: "/clones", workspaceDir: "/runtime", completesRoot: "/completes",
      declared: workspaceDeclarationSchema.parse({ documentation: docs }),
      proposal: { toolchain: "node", checks: [{ name: "product", argv: ["false"] }], workflowCriticalFiles: [], workflowCriticalPrefixes: [],
        documentation: { paths: ["README.md"], verify: { precommit: [], prepush: [] }, checks: [] } }
    }, undefined);
    expect(result.documentation).toEqual(docs);
  });
});

describe("hook bodies", () => {
  const bodies = readdirSync(join(repoRoot, "githooks")).filter((name) => name !== "lib");

  it("branch on no ecosystem marker and grep the product for no script name", () => {
    for (const name of bodies) {
      const body = readFileSync(join(repoRoot, "githooks", name), "utf8");
      expect(body, name).not.toMatch(/package\.json/);
      expect(body, name).not.toMatch(/pnpm-lock\.yaml|package-lock\.json|yarn\.lock/);
      expect(body, name).not.toMatch(/Cargo\.toml|go\.mod/);
      expect(body, name).not.toMatch(/check:fast|test:e2e/);
    }
    expect(bodies.sort()).toEqual(["commit-msg", "post-commit", "post-merge", "pre-commit", "pre-push"]);
  });

  it("pass through rather than blocking when there is no agent identity", () => {
    for (const name of bodies) {
      expect(readFileSync(join(repoRoot, "githooks", name), "utf8"), name).toContain(
        '[[ "$CONSENSUS_AGENT_CLONE" == true ]] || exit 0'
      );
    }
  });
});

describe("workspace declaration", () => {
  it("accepts project policy and refuses to let a file redirect a clone", () => {
    expect(
      workspaceDeclarationSchema.safeParse({
        checks: [{ name: "test", argv: ["make", "test"] }],
        verify: { precommit: [], prepush: [] }
      }).success
    ).toBe(true);

    // Agent roots, origin, and the install stamp are derived from the install's
    // own arguments. A declaration file that tried to supply them is rejected
    // rather than quietly ignored.
    for (const forbidden of [
      { agents: [{ id: "claude", root: "/elsewhere", launcher: "x" }] },
      { origin: "https://example.com/other.git" },
      { coordination: { installRoot: "/elsewhere" } }
    ]) {
      expect(workspaceDeclarationSchema.safeParse(forbidden).success, JSON.stringify(forbidden)).toBe(false);
    }
  });

  it("carries coordinator verification through installation and refuses ambiguous command identities", () => {
    const verification = {
      mode: "coordinator",
      coordinated: { precommit: [{ name: "lint", argv: ["make", "lint"] }], prepush: [] },
      candidate: { checks: [{ name: "test", argv: ["make", "test"] }], covers: { prefixes: ["src/"] },
        rules: [{ prefixes: ["hooks/"], add: ["e2e"] }] }
    };
    const checks = [{ name: "test", argv: ["make", "test"] }, { name: "e2e", argv: ["make", "e2e"] }];
    const build = (declared: Record<string, unknown>) => buildWorkspaceConfig({ project: "fixture",
      origin: "https://example.com/fixture.git", baseBranch: "main", agents: ["codex"], profile: "solo", cloneRoot: "/clones",
      workspaceDir: "/runtime", completesRoot: "/completes", declared: workspaceDeclarationSchema.parse(declared),
      proposal: { toolchain: "make", checks, workflowCriticalFiles: [], workflowCriticalPrefixes: [] } }, undefined);
    expect(build({ checks, verification }).verification).toMatchObject({ mode: "coordinator", maxConcurrentExpensive: 1 });
    for (const invalid of [
      { ...verification, candidate: undefined },
      { ...verification, candidate: { ...verification.candidate, rules: [{ files: ["x"], add: ["undeclared"] }] } },
      { ...verification, candidate: { ...verification.candidate, checks: [{ name: "test", argv: ["make", "quick-test"] }] } }
    ]) {
      expect(() => build({ checks, verification: invalid }), JSON.stringify(invalid)).toThrow();
    }
  });
});

describe("managed ignore block", () => {
  it("returns every byte outside the block unchanged across a round trip", () => {
    // A product's own grouping is not coordination's to reformat: collapsing
    // blank lines made install/uninstall show a diff in a file it does not own.
    const original = "# group one\nbuild/\n\n\n# group two — deliberately separated\ndist/\n";
    const applied = applyManagedBlock(original, ["/start-*.sh"]);
    expect(applied.content).toContain("coordination managed block");
    expect(removeManagedBlock(applied.content).content).toBe(original);
  });

  it("is idempotent and refreshes in place", () => {
    const original = "build/\n";
    const once = applyManagedBlock(original, ["/start-*.sh"]).content;
    expect(applyManagedBlock(once, ["/start-*.sh"])).toMatchObject({ changed: false, content: once });
    const refreshed = applyManagedBlock(once, ["/start-*.sh", "tags"]).content;
    expect(removeManagedBlock(refreshed).content).toBe(original);
  });

  it("refuses an unterminated block instead of deleting the rest of the file", () => {
    const truncated =
      "keep me\n# >>> coordination managed block — coord install >>>\n/start-*.sh\nIMPORTANT-PRODUCT-RULE\n";
    expect(() => removeManagedBlock(truncated)).toThrow(ManagedBlockError);
    expect(() => applyManagedBlock(truncated, ["/start-*.sh"])).toThrow(/end marker/);
  });
});

describe("guided project checks", () => {
  const tree = (files: Record<string, string>, run: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), "coord-check-discovery-"));
    try {
      for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
      run(root);
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  it("labels native evidence, resolves preset inheritance, and requires a choice among plans without execution", () => {
    tree({
      "scripts/check.sh": "#!/bin/sh\ntouch SHOULD-NOT-EXIST\n",
      "tests/MusicDocumentTests.cpp": "// tests",
      "CMakePresets.json": JSON.stringify({ version: 4, include: ["cmake/base.json"],
        configurePresets: [{ name: "dev", inherits: "base" }], buildPresets: [{ name: "build", configurePreset: "dev" }],
        testPresets: [{ name: "test", configurePreset: "dev" }] }),
      "cmake/base.json": JSON.stringify({ configurePresets: [{ name: "base", hidden: true, binaryDir: "${sourceDir}/build/dev" }] })
    }, (root) => {
      const discovery = discoverProjectChecks(root);
      expect(discovery.evidence.join("\n")).toContain("tests/MusicDocumentTests.cpp");
      expect(discovery.plans[1]?.commands.map((command) => command.argv)).toEqual([
        ["cmake", "--preset", "dev"], ["cmake", "--build", "--preset", "build"],
        ["ctest", "--preset", "test", "--output-on-failure", "--no-tests=error"]
      ]);
      expect(() => resolveProjectChecks(root, null, null)).toThrow(/Ambiguous/);
      expect(readdirSync(root)).not.toContain("SHOULD-NOT-EXIST");
    });
  });
  it("requires Xcode destination and preserves project/scheme arguments with spaces", () => {
    tree({ "My App.xcodeproj/xcshareddata/xcschemes/My Tests.xcscheme": '<Scheme><TestAction buildConfiguration="Debug"><Testables><TestableReference skipped="NO"/></Testables></TestAction></Scheme>' }, (root) => {
      const plan = discoverProjectChecks(root).plans[0]!;
      expect(plan.source).toContain("My Tests.xcscheme");
      expect(plan.commands[0]?.argv).toContain("My Tests");
      expect(plan.unresolved).toEqual(["destination"]);
      expect(() => resolveProjectChecks(root, null, null)).toThrow(/destination/);
    });
  });
  it("distinguishes build-only, no checks, saved empty settings and malformed metadata", () => {
    tree({ "Package.swift": "let package = Package(name: \"Empty\")" }, (root) => {
      expect(resolveProjectChecks(root, null, null).checks).toEqual([{ name: "build", argv: ["swift", "build"] }]);
      const saved = config({ checks: [], verify: { precommit: [], prepush: [] } });
      expect(resolveProjectChecks(root, null, saved).checks).toEqual([]);
    });
    tree({}, (root) => expect(resolveProjectChecks(root, null, null)).toEqual({ checks: [], verify: { precommit: [], prepush: [] } }));
    tree({ "package.json": "{" }, (root) => expect(() => resolveProjectChecks(root, null, null)).toThrow(/Invalid project metadata/));
  });
  it("tokenizes arguments without expansion and rejects incomplete commands", () => {
    expect(parseCheckCommand('tool "two words" \'\' path\\ with\\ spaces')).toEqual(["tool", "two words", "", "path with spaces"]);
    for (const text of ["echo $(touch bad)", "a | b", "a; b", 'a "unterminated', "a\\"]) expect(() => parseCheckCommand(text)).toThrow();
    expect(parseCheckCommand("sh -c 'echo hello | cat'")).toEqual(["sh", "-c", "echo hello | cat"]);
    expect(parseCheckCommand(String.raw`python3 -c "import re; assert re.fullmatch(r'\d+', '123')"`))
      .toEqual(["python3", "-c", String.raw`import re; assert re.fullmatch(r'\d+', '123')`]);
    expect(parseCheckCommand(String.raw`tool "a\"b" "a\\b" "\$literal"`))
      .toEqual(["tool", 'a"b', "a\\b", "$literal"]);
  });
  it.each(["Before each agent commit", "Before opening a pull request", "Both"])("maps %s without adding a push gate", (timing) => {
    const commands = [{ name: "build", argv: ["tool", "two words"] }];
    const settings = settingsForChecks(commands, timing);
    expect(settings.verify?.prepush).toEqual([]);
    expect(settings.verify?.precommit.length).toBe(timing === "Before opening a pull request" ? 0 : 1);
    expect(settings.checks.length).toBe(timing === "Before each agent commit" ? 0 : 1);
  });
  it("skips timing for intentional no checks and preserves saved settings on cancel", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-check-menu-"));
    try {
      let questions = 0;
      const result = await chooseProjectChecks(root, null, null, { choose: async () => { questions++; return "Continue without automated checks for now"; }, ask: async () => null, print: () => {} });
      expect(questions).toBe(1); expect(result.checks).toEqual([]);
      await expect(chooseProjectChecks(root, null, config(), { choose: async () => null, ask: async () => null, print: () => {} })).rejects.toThrow(/cancelled/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

it("keeps saved choices and explicitly changes commands with quoted arguments", async () => {
  const root = mkdtempSync(join(tmpdir(), "coord-check-edit-"));
  const saved = config({ checks: [], verify: { precommit: [], prepush: [] } });
  try {
    const kept = await chooseProjectChecks(root, null, saved, { choose: async () => "Keep these settings", ask: async () => { throw new Error("unexpected command question"); }, print: () => {} });
    expect(kept).toMatchObject({ checks: [], changed: false });
    const answers = ["Change settings", "Enter another build or test command", "Both"];
    const commands = ['tool "two words"', ""];
    const changed = await chooseProjectChecks(root, null, saved, { choose: async () => answers.shift()!, ask: async () => commands.shift()!, print: () => {} });
    expect(changed).toMatchObject({ changed: true, checks: [{ name: "check-1", argv: ["tool", "two words"] }], verify: { precommit: [{ name: "check-1", argv: ["tool", "two words"] }], prepush: [] } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe("dependency installation discovery, approval, final-check composition, and receipt outputs", () => {
  const withTree = (files: Record<string, string>, run: (root: string) => void | Promise<void>) => {
    const root = mkdtempSync(join(tmpdir(), "coord-dep-detect-"));
    try {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
      }
      return run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it.each([
    ["pnpm root", { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, ["pnpm", "install", "--frozen-lockfile"]],
    ["npm root", { "package-lock.json": '{"lockfileVersion":3}\n' }, ["npm", "ci"]],
    ["Yarn Classic header", { "yarn.lock": "# yarn lockfile v1\n" }, ["yarn", "install", "--frozen-lockfile"]],
    ["Yarn Classic packageManager", { "package.json": '{"packageManager":"yarn@1.22.22"}', "yarn.lock": "" }, ["yarn", "install", "--frozen-lockfile"]],
    ["modern Yarn __metadata", { "yarn.lock": "__metadata:\n  version: 8\n" }, ["yarn", "install", "--immutable"]],
    ["modern Yarn packageManager", { "package.json": '{"packageManager":"yarn@4.2.0"}', "yarn.lock": "" }, ["yarn", "install", "--immutable"]],
    ["modern Yarn .yarnrc.yml alone with lock", { ".yarnrc.yml": "nodeLinker: node-modules\n", "yarn.lock": "" }, ["yarn", "install", "--immutable"]],
    ["uv root", { "uv.lock": "version = 1\n" }, ["uv", "sync", "--locked"]],
    ["Flutter pubspec", { "pubspec.yaml": "dependencies:\n  flutter:\n    sdk: flutter\n" }, ["flutter", "pub", "get"]],
    ["plain Dart pubspec", { "pubspec.yaml": "environment:\n  sdk: '^3.0.0'\n" }, null],
    ["Cargo only", { "Cargo.toml": "[package]\nname = 'x'\n" }, null],
    ["Go only", { "go.mod": "module example.com/x\n" }, null],
    ["unlocked package.json", { "package.json": '{"name":"x"}' }, null],
    ["nested-only lockfile", { "client/pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, null],
    ["conflicting Yarn signals", { "package.json": '{"packageManager":"yarn@1.22.22"}', "yarn.lock": "__metadata:\n  version: 8\n" }, null],
    ["inconclusive yarn.lock", { "yarn.lock": "# empty\n" }, null],
    ["competing root lockfiles", { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n", "uv.lock": "version = 1\n" }, null]
  ])("detects root locked installs without running any executable (%s)", (_label, files, expected) => {
    const sentinelDir = mkdtempSync(join(tmpdir(), "coord-sentinel-bin-"));
    const marker = join(sentinelDir, "ran");
    for (const bin of ["pnpm", "npm", "yarn", "uv", "flutter"]) {
      writeFileSync(join(sentinelDir, bin), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\nexit 99\n`, { mode: 0o755 });
    }
    vi.stubEnv("PATH", `${sentinelDir}:${process.env.PATH ?? ""}`);
    try {
      withTree(files, (root) => {
        const result = detectDependencyInstall(root);
        expect(result.proposal?.argv ?? null).toEqual(expected);
        expect(existsSync(marker)).toBe(false);
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(sentinelDir, { recursive: true, force: true });
    }
  });

  it("handles interactive approval, custom subfolder entry, cancellation, keep/change, partial declarations, and origin mismatch", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-dep-menu-"));
    try {
      mkdirSync(join(root, "client"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", scripts: { test: "true" } }));
      writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

      // Noninteractive with no declaration or saved answer leaves dependencyInstall unanswered.
      const noninteractive = await chooseOnboardingSettings({ root, declared: null, saved: null });
      expect(noninteractive.dependencyInstall).toBeUndefined();
      expect(noninteractive.dependencyInstallSource).toBe("unanswered");

      // Interactive approval of proposed command.
      const approveAnswers = ["Approve pnpm install --frozen-lockfile in .", "pnpm checks — package.json", "Both"];
      const approved = await chooseOnboardingSettings({
        root, declared: null, saved: null,
        prompts: { choose: async () => approveAnswers.shift() ?? null, ask: async () => null, print: () => undefined }
      });
      expect(approved.dependencyInstall).toEqual({ argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." });
      expect(approved.dependencyInstallSource).toBe("selected");

      // Interactive custom quoted command, subfolder, and outputPath + confirmation.
      const customChoices = ["Enter another install command and folder", "Approve", "Continue without automated checks for now"];
      const customAsks = ['./setup "two words"', "client", "vendor"];
      const custom = await chooseOnboardingSettings({
        root, declared: null, saved: null,
        prompts: {
          choose: async () => customChoices.shift() ?? null,
          ask: async () => customAsks.shift() ?? null,
          print: () => undefined
        }
      });
      expect(custom.dependencyInstall).toEqual({ argv: ["./setup", "two words"], cwd: "client", outputPath: "vendor" });

      // Cancellation aborts cleanly before writes.
      await expect(chooseOnboardingSettings({
        root, declared: null, saved: null,
        prompts: { choose: async () => null, ask: async () => null, print: () => undefined }
      })).rejects.toThrow(/cancelled/);

      // Saved Keep retains both approved command and explicit null without a second install prompt.
      const savedApproved = config({
        dependencyInstall: { argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." },
        verify: { precommit: [{ name: "test", argv: ["pnpm", "run", "test"] }], prepush: [] },
        checks: [{ name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "." }, { name: "test", argv: ["pnpm", "run", "test"] }]
      });
      let keptPrompts = 0;
      const kept = await chooseOnboardingSettings({
        root, declared: null, saved: savedApproved, sameOrigin: true,
        prompts: {
          choose: async () => { keptPrompts += 1; return "Keep these settings"; },
          ask: async () => { throw new Error("unexpected prompt"); },
          print: () => undefined
        }
      });
      expect(keptPrompts).toBe(1);
      expect(kept).toMatchObject({ changed: false, dependencyInstall: savedApproved.dependencyInstall, dependencyInstallSource: "saved" });

      const savedDeclined = config({ dependencyInstall: null, checks: [{ name: "test", argv: ["pnpm", "run", "test"] }] });
      let keptNullPrompts = 0;
      const keptNull = await chooseOnboardingSettings({
        root, declared: null, saved: savedDeclined, sameOrigin: true,
        prompts: {
          choose: async () => { keptNullPrompts += 1; return "Keep these settings"; },
          ask: async () => { throw new Error("unexpected prompt"); },
          print: () => undefined
        }
      });
      expect(keptNullPrompts).toBe(1);
      expect(keptNull).toMatchObject({ changed: false, dependencyInstall: null, dependencyInstallSource: "saved" });

      // Change from null -> enable -> keep build commands preserves changed: false (no verification/docs reset).
      const enableChoices = ["Change settings", "Approve pnpm install --frozen-lockfile in .", "Keep build and test commands"];
      const enabled = await chooseOnboardingSettings({
        root, declared: null, saved: savedDeclined, sameOrigin: true,
        prompts: { choose: async () => enableChoices.shift() ?? null, ask: async () => null, print: () => undefined }
      });
      expect(enabled).toMatchObject({
        changed: false,
        dependencyInstall: { argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." },
        checks: savedDeclined.checks
      });

      // Change -> revoke to null -> keep build commands.
      const revokeChoices = ["Change settings", "Do not install dependencies", "Keep build and test commands"];
      const revoked = await chooseOnboardingSettings({
        root, declared: null, saved: savedApproved, sameOrigin: true,
        prompts: { choose: async () => revokeChoices.shift() ?? null, ask: async () => null, print: () => undefined }
      });
      expect(revoked).toMatchObject({ changed: false, dependencyInstall: null });

      // Different origin with same project name never inherits saved approval and strips generated prerequisite.
      const foreign = await chooseOnboardingSettings({ root, declared: null, saved: savedApproved, sameOrigin: false });
      expect(foreign.dependencyInstall).toBeUndefined();
      expect(foreign.checks).toEqual([{ name: "test", argv: ["pnpm", "run", "test"] }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("validates generated installCwd across config, start state, amendments, and reconciles final checks cleanly", () => {
    // Reject unsafe paths, cached/misnamed generated entries, and owner-supplied installCwd.
    for (const badCwd of ["../escape", "/abs", "C:drive", "a//b", "a\\b", ".git", "client/.git", "client/."]) {
      expect(workspaceDeclarationSchema.safeParse({ dependencyInstall: { argv: ["pnpm", "install"], cwd: badCwd } }).success).toBe(false);
    }
    expect(workspaceDeclarationSchema.safeParse({ dependencyInstall: { argv: ["pnpm", "install"], outputPath: "." } }).success).toBe(false);
    expect(workspaceDeclarationSchema.safeParse({ checks: [{ name: "install", argv: ["pnpm", "install"], installCwd: "." }] }).success).toBe(false);
    expect(() => config({ checks: [{ name: "setup", argv: ["pnpm", "install"], installCwd: "." }] })).toThrow(/named 'install'/);
    expect(() => config({
      checks: [{ name: "install", argv: ["pnpm", "install"], installCwd: ".", cache: { inputs: "tree" } }]
    })).toThrow(/must not be cached/);
    // Candidate vs final cwd conflict when same name is used.
    expect(() => config({
      checks: [{ name: "install", argv: ["pnpm", "install"], installCwd: "client" }],
      verification: {
        mode: "coordinator",
        coordinated: { precommit: [], prepush: [] },
        candidate: { checks: [{ name: "install", argv: ["pnpm", "install"] }], covers: { prefixes: ["src/"] }, rules: [] }
      }
    })).toThrow(/names a different command/);

    // Round-trip generated root and nested entries through config, start state, and amendments.
    const nestedInstall = { name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "client" };
    const parsedConfig = config({
      dependencyInstall: { argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "client" },
      checks: [nestedInstall, { name: "test", argv: ["pnpm", "test"] }]
    });
    expect(parsedConfig.checks[0]).toEqual(nestedInstall);
    const sha = "a".repeat(40);
    const digest = "b".repeat(64);
    expect(startStateSchema.parse({
      formatVersion: 4, issue: 1, issueSessionId: `issue-1:${sha}`, baselineSha: sha, profile: "solo",
      originalRoster: ["claude"], branchTemplate: "issue-{issue}/{agent}", baseBranch: "main",
      maxRevisionRounds: 3, prPolicy: "coord-open-unmerged", automationDigest: digest,
      automationDigestScheme: "sha256-length-prefixed-v1", automationDigestSources: [{ id: "s", sha256: digest }],
      trustedSourceCommit: sha, origin: "https://github.com/acme/app.git", coordRoot: "/tmp/rt",
      configPath: "/tmp/rt/config.json", agents: parsedConfig.agents, checks: parsedConfig.checks,
      pollIntervalMs: 1000, createdAt: new Date().toISOString()
    }).checks[0]).toEqual(nestedInstall);
    expect(checkAmendmentSchema.parse({
      id: digest, authorizedPin: sha, additions: [], commands: parsedConfig.checks,
      policyDigest: digest, recordedAt: new Date().toISOString()
    }).commands[0]).toEqual(nestedInstall);

    // Reconciliation: first approval, keep, replacement, revocation to null, owner overrides, and empty lists.
    const tests = [{ name: "test", argv: ["pnpm", "test"] }];
    const pnpmInstall = { argv: ["pnpm", "install", "--frozen-lockfile"], cwd: "." };
    const added = reconcileFinalChecks(tests, pnpmInstall);
    expect(added).toEqual({
      checks: [{ name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "." }, ...tests],
      overriddenByOwner: false
    });
    const replaced = reconcileFinalChecks(added.checks, { argv: ["npm", "ci"], cwd: "client" });
    expect(replaced.checks).toEqual([{ name: "install", argv: ["npm", "ci"], installCwd: "client" }, ...tests]);
    expect(reconcileFinalChecks(replaced.checks, null).checks).toEqual(tests);
    expect(reconcileFinalChecks([], pnpmInstall).checks).toEqual([]);

    // Owner overrides: by name, identical argv, or recognized manager with different flags.
    for (const ownerCheck of [
      { name: "Install", argv: ["./custom-deps.sh"] },
      { name: "deps", argv: ["pnpm", "install", "--frozen-lockfile"] },
      { name: "deps", argv: ["pnpm", "install", "--prefer-offline"] },
      { name: "deps", argv: ["npm", "ci", "--offline"] },
      { name: "deps", argv: ["yarn", "install", "--check-files"] },
      { name: "deps", argv: ["uv", "sync", "--frozen"] },
      { name: "deps", argv: ["flutter", "pub", "get", "--offline"] }
    ]) {
      const result = reconcileFinalChecks([ownerCheck, ...tests], pnpmInstall);
      expect(result).toEqual({ checks: [ownerCheck, ...tests], overriddenByOwner: true });
    }

    // buildWorkspaceConfig reconciles on partial declaration setting dependencyInstall: null.
    const savedWithGenerated = buildWorkspaceConfig({
      project: "app", origin: "https://github.com/acme/app.git", baseBranch: "main",
      agents: ["claude"], profile: "solo", cloneRoot: "/clones", workspaceDir: "/rt", completesRoot: "/c",
      declared: workspaceDeclarationSchema.parse({ dependencyInstall: pnpmInstall, checks: tests }),
      proposal: { workflowCriticalPrefixes: [], workflowCriticalFiles: [] }
    }, undefined);
    expect(savedWithGenerated.checks[0]).toEqual({ name: "install", argv: ["pnpm", "install", "--frozen-lockfile"], installCwd: "." });
    const revokedConfig = buildWorkspaceConfig({
      project: "app", origin: "https://github.com/acme/app.git", baseBranch: "main",
      agents: ["claude"], profile: "solo", cloneRoot: "/clones", workspaceDir: "/rt", completesRoot: "/c",
      declared: workspaceDeclarationSchema.parse({ dependencyInstall: null }),
      saved: savedWithGenerated,
      proposal: { workflowCriticalPrefixes: [], workflowCriticalFiles: [] }
    }, undefined);
    expect(revokedConfig.dependencyInstall).toBeNull();
    expect(revokedConfig.checks).toEqual(tests);
  });

  it("verifies receipt output observations across zero-dep, empty, PnP, uv, Flutter, and custom layouts", () => {
    const runCase = (
      setupFiles: (dir: string) => void,
      outputPath?: string,
      mutateAfter?: (dir: string) => void,
      expectedIntact = true
    ) => {
      const dir = mkdtempSync(join(tmpdir(), "coord-dep-out-"));
      try {
        setupFiles(dir);
        const observed = observeInstallOutputs(dir, outputPath);
        if (mutateAfter) mutateAfter(dir);
        expect(receiptOutputsIntact(dir, observed, outputPath).intact).toBe(expectedIntact);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    // Zero-dependency install (no outputs created) stays intact.
    runCase(() => undefined, undefined, undefined, true);
    // Empty directory recorded as empty stays intact; populated directory emptied becomes stale.
    runCase((dir) => mkdirSync(join(dir, "node_modules")), undefined, undefined, true);
    runCase(
      (dir) => { mkdirSync(join(dir, "node_modules")); writeFileSync(join(dir, "node_modules/a"), "1"); },
      undefined,
      (dir) => rmSync(join(dir, "node_modules/a")),
      false
    );
    // Yarn PnP (.pnp.cjs, .pnp.mjs, .yarn/install-state.gz), uv (.venv), Flutter (.dart_tool/package_config.json).
    for (const file of [".pnp.cjs", ".pnp.mjs", ".yarn/install-state.gz", ".dart_tool/package_config.json"]) {
      runCase(
        (dir) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), "x"); },
        undefined,
        (dir) => rmSync(join(dir, file)),
        false
      );
    }
    runCase(
      (dir) => { mkdirSync(join(dir, ".venv")); writeFileSync(join(dir, ".venv/pyvenv.cfg"), "x"); },
      undefined,
      (dir) => rmSync(join(dir, ".venv"), { recursive: true }),
      false
    );
    // Custom outputPath: intact when present, stale when deleted, throws when absent at observe time.
    runCase(
      (dir) => { mkdirSync(join(dir, "vendor")); writeFileSync(join(dir, "vendor/ok"), "1"); },
      "vendor",
      (dir) => rmSync(join(dir, "vendor"), { recursive: true }),
      false
    );
    const missingDir = mkdtempSync(join(tmpdir(), "coord-dep-missing-"));
    try {
      expect(() => observeInstallOutputs(missingDir, "vendor")).toThrow(/was not found/);
    } finally {
      rmSync(missingDir, { recursive: true, force: true });
    }
  });
});

describe("test Git isolation", () => {
  it("keeps every suite's fixtures off the index of a path-limited commit", async () => {
    for (const suite of [fastConfig, systemConfig, e2eConfig]) {
      expect(suite.test!.setupFiles).toContain("./test/support/isolateGitEnvironment.ts");
    }
    const outer = makeLocalProduct();
    let inner: ReturnType<typeof makeLocalProduct> | undefined;
    try {
      const index = join(outer.productRoot, ".git/index");
      const before = readFileSync(index);
      vi.stubEnv("GIT_INDEX_FILE", index);
      vi.stubEnv("GIT_DIR", join(outer.productRoot, ".git"));
      vi.stubEnv("GIT_WORK_TREE", outer.productRoot);
      vi.stubEnv("GIT_SHALLOW_FILE", join(outer.productRoot, ".git/shallow"));
      vi.resetModules();
      await import("./support/isolateGitEnvironment.js");
      expect(process.env.GIT_SHALLOW_FILE).toBeUndefined();
      inner = makeLocalProduct("plain", "inner");
      expect(git(inner.productRoot, "ls-files")).toBe("README.md");
      expect(readFileSync(index)).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
      inner?.cleanup();
      outer.cleanup();
    }
  });
});
