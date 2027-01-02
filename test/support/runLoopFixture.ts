import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { syncAgentLifecycleHooks } from "../../src/agentHookSync.js";
import { containmentPolicy } from "../../src/shellGuard.js";
import { effectOptions, writeGitWrapper } from "../../src/setupWorkspace.js";
import { repoRoot } from "./workspaceFixture.js";
import { initialAgentLifecycle, observeAgentLifecycle, readAgentLifecycle } from "../../src/agentLifecycle.js";
import { createIssueRuntime, issueRuntimePaths } from "../../src/paths.js";
import { CoordinatorRunLoop } from "../../src/runLoop.js";
import { cursorsStateSchema, initializeOperationalState, readCursorsState, readStartState, writeCursorsState } from "../../src/state.js";
import { TmuxController, withCursor } from "../../src/tmux.js";
import type { RunLoopDependencies } from "../../src/runLoop.js";

export const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export const actionIdFor = (agent: string, index = 0): string => {
  const nibble = (agent.charCodeAt(0) % 10).toString();
  const suffix = `${nibble}${index}`.padStart(12, "0").slice(-12);
  return `10000000-0000-4000-8000-${suffix}`;
};

export const minimalPlan = ["Exact File List to be changed or deleted", "Exact file list to be created", "Reuse and Scope", "Tests",
  "Alternatives Rejected", "Risks and Mitigations", "Conclusion"].map((heading) => `## ${heading}\n\n\`src/main.ts\`\n`).join("\n");

export const seedLegacyJoin = (paths: ReturnType<typeof issueRuntimePaths>) => {
  const current = readCursorsState(paths);
  writeCursorsState(paths, { ...current, issueCursor: { stepId: "R1.join", gateId: "gate-1-join", round: null } });
};

/** Startup and live status both compare the saved result with the installed guard. */
export const seedGuardReuse = (paths: ReturnType<typeof issueRuntimePaths>) => {
  const start = readStartState(paths);
  const clone = join(paths.coordRoot, "..", "clone-codex");
  mkdirSync(clone);
  const options = effectOptions(() => undefined, false);
  writeGitWrapper({ installRoot: repoRoot, clone, options });
  syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry: join(repoRoot, "dist/main.js"), options });
  const binding = containmentPolicy(clone, "codex")!.binding;
  start.agents.find(agent => agent.id === "codex")!.root = clone;
  start.guardReuse = { codex: { issue: 313, version: "v1", binding, verifiedAt: start.createdAt } };
  writeFileSync(paths.start, JSON.stringify(start));
  return { start, clone };
};

export const fixture = (options: { prPolicy?: "owner-only" | "coord-open-unmerged" | "coord-merged"; origin?: string; roster?: string[] } = {}) => {
  const workspace = mkdtempSync(join(tmpdir(), "coord-loop-"));
  roots.push(workspace);
  // Coord root and mailbox both inside the fixture's own directory, so the
  // receipts this test writes and clears cannot be seen by a parallel worker
  // and are removed with the rest of the fixture.
  const root = join(workspace, "coord-runtime");
  mkdirSync(root, { recursive: true });
  const paths = issueRuntimePaths(root, 1, join(workspace, "completes"));
  const originalRoster = options.roster ?? ["claude", "codex"];
  createIssueRuntime(paths, originalRoster);
  initializeOperationalState(paths, {
    issue: 1,
    issueSessionId: `issue-1:${"a".repeat(40)}`,
    baselineSha: "a".repeat(40),
    profile: "consensus",
    originalRoster,
    branchTemplate: "issue-{issue}/{agent}",
    baseBranch: "main",
    maxRevisionRounds: 3,
    prPolicy: options.prPolicy ?? "owner-only",
    automationDigest: "b".repeat(64),
    automationDigestScheme: "sha256-length-prefixed-v1",
    automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
    trustedSourceCommit: "c".repeat(40),
    origin: options.origin ?? "/origin.git",
    coordRoot: root,
    configPath: join(root, "config.json"),
    agents: originalRoster.map((id) => ({ id, root: `/clones/${id}`, launcher: `start-${id}.sh`, delivery: "pull" })),
    checks: [{ name: "check", argv: ["node", "-e", "process.exit(0)"] }],
    pollIntervalMs: 100
  });
  return { root, paths };
};

const IDLE_RULE = "─".repeat(40);
/** An idle prompt with closed boxes for Claude, Antigravity and Codex (cursor on Codex's box for direct Codex fixtures). */
export const IDLE_PANE = withCursor(
  `${IDLE_RULE}\n❯ \n${IDLE_RULE}\n${IDLE_RULE}\n> \n${IDLE_RULE}\n${IDLE_RULE}\n› \n${IDLE_RULE}\n`,
  7,
  { shape: "bar" }
);
const CLAUDE_IDLE_PANE = withCursor(`${IDLE_RULE}\n❯ \n${IDLE_RULE}\n`, 1, { shape: "default" });
const AGY_IDLE_PANE = withCursor(`${IDLE_RULE}\n> \n${IDLE_RULE}\n`, 1, { shape: "default" });
/** Measured Muse Code 1.4.10 idle tail: voice-input rule, empty composer, rule and status footer. */
const MUSE_IDLE_PANE = withCursor(
  "── Voice input (alt(option)+v to start) ────\n❯\n────────────────\n  muse-wonder-1.0 · high · /clone · Launch overrides",
  1,
  { shape: "default" }
);

/** Measured Grok 2.0.25 composer box and footer, with a live focused cursor inside the box. */
const grokBox = (draft: string) => withCursor(
  `╭${"─".repeat(40)}╮\n│ ❯ ${draft} │\n╰${"─".repeat(20)} stub · always-approve ─╯\n\n  Shift+Tab:mode  │  Ctrl+x:shortcuts   [unified]`,
  1,
  { shape: "default" }
);

export const safetyFixture = (vendor = "codex", dependencies: RunLoopDependencies = {}) => {
  const { paths } = fixture();
  let nowMs = Date.parse("2026-09-22T12:00:00.000Z");
  const now = () => new Date(nowMs).toISOString();
  const start = readStartState(paths);
  writeFileSync(paths.start, JSON.stringify({ ...start, profile: "solo", originalRoster: [vendor],
    agents: [{ ...start.agents[0], id: vendor, delivery: "both", harnessProcess: "harness", nudgePrelude: [], nudgeSubmit: ["Enter"] }] }));
  createIssueRuntime(paths, [vendor]);
  const current = readCursorsState(paths);
  writeCursorsState(paths, cursorsStateSchema.parse({ ...current, activeRoster: [vendor], agents: { [vendor]: current.agents.codex } }));
  writeFileSync(paths.agentLifecycle, JSON.stringify(initialAgentLifecycle([vendor], now())));
  // `quiet: false` repaints a line above the composer on every capture, as a working harness does.
  const grok = vendor === "grok" || vendor === "cursor";
  let draft = "";
  const ui = { foreground: grok ? "agent-host-2.0." : "harness", busy: false, dead: false, text: vendor === "muse" ? MUSE_IDLE_PANE : IDLE_PANE, quiet: false, failSubmit: false,
    failInspect: false, failCapture: false, waitAtCapture: Infinity, sends: 0, inspections: 0, captures: 0,
    sentTexts: [] as string[],
    onCapture: undefined as (() => void) | undefined, onSend: undefined as (() => void) | undefined };
  const messages: string[] = [];
  const tmux = new TmuxController(async (args) => {
    if (args[0] === "list-windows") return { exitCode: 0, stdout: `${vendor}\n`, stderr: "" };
    if (args[0] === "display-message") {
      ui.inspections++;
      if (ui.failInspect) throw new Error("inspection unavailable");
      return { exitCode: 0, stdout: `${ui.dead ? 1 : 0}\t${ui.foreground}\t${ui.busy ? 1 : 0}\t0\n`, stderr: "" };
    }
    if (args[0] === "capture-pane") {
      ui.captures++;
      ui.onCapture?.();
      if (ui.failCapture) throw new Error("capture unavailable");
      const baseText = ui.text === IDLE_PANE
        ? (grok ? "" : vendor === "claude" ? CLAUDE_IDLE_PANE : vendor === "antigravity" ? AGY_IDLE_PANE : IDLE_PANE)
        : ui.text;
      return { exitCode: 0, stdout: ui.captures >= ui.waitAtCapture ? "Usage limit reset · continuing automatically\n❯"
        : grok ? `${baseText ? `${baseText}\n` : ""}${grokBox(draft)}` : ui.quiet ? baseText : `· ${ui.captures}\n${baseText}`, stderr: "" };
    }
    if (args[0] === "send-keys" && args.includes("-l")) { ui.sends++; draft = args[args.indexOf("-l") + 3]!; ui.sentTexts.push(draft); ui.onSend?.(); }
    if (args[0] === "send-keys" && args.includes("Enter") && ui.sends > 0 && ui.failSubmit) throw new Error("connection lost");
    if (args[0] === "send-keys" && args.includes("Enter")) draft = "";
    return { exitCode: 0, stdout: "", stderr: "" };
  }, undefined, undefined, undefined, async () => undefined);
  // Every tick uses a new coordinator: all protections must be durable.
  const makeLoop = (extra: RunLoopDependencies = {}) => new CoordinatorRunLoop(paths, { tmux, now, log: (message) => messages.push(message), ...dependencies, ...extra });
  const tick = () => makeLoop().runTick();
  let turn = 0;
  const working = () => {
    const action = readAgentLifecycle(paths).agents[vendor]!.action!;
    observeAgentLifecycle(paths, vendor, { kind: "prompt-submitted", eventName: "prompt", sessionId: "session", turnId: `turn-${++turn}`,
      actionId: action.actionId, actionDigest: action.actionDigest }, now());
  };
  const stop = () => observeAgentLifecycle(paths, vendor, { kind: "stopped", eventName: "stop", sessionId: "session",
    turnId: `turn-${turn}` }, now());
  return { paths, ui, messages, now, tick, makeLoop, working, stop, advance: (ms: number) => { nowMs += ms; } };
};

export const seedPendingPublication = (paths: ReturnType<typeof fixture>["paths"], finalSha = "f".repeat(40)) => {
  const now = "2026-08-11T17:00:00.000Z";
  writeFileSync(
    paths.issueSnapshot,
    `${JSON.stringify(
      {
        repository: "example/project",
        number: 1,
        title: "Improve coordinator PR text",
        body: "Make the PR useful.",
        url: "https://github.com/example/project/issues/1"
      },
      null,
      2
    )}\n`
  );
  const current = readCursorsState(paths);
  writeCursorsState(
    paths,
    cursorsStateSchema.parse({
      ...current,
      issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
      derived: {
        planSelection: null,
        implementationSelection: {
          kind: "implementation-selection",
          algorithm: "plurality-active-roster-v1",
          inputSetHash: "b".repeat(64),
          activeRoster: current.activeRoster,
          inputs: [
            {
              kind: "implementation",
              agent: "codex",
              submissionSha: "d".repeat(40),
              path: ".signals/issue-1/implementation-ready-codex.json",
              productPin: "e".repeat(40)
            }
          ],
          decisionId: `implementation-selection:${"b".repeat(64)}`,
          supersedes: null,
          decidedAt: now,
          winner: "codex",
          implementationPin: "e".repeat(40),
          reviser: "codex"
        },
        consensus: null
      },
      accepted: [
        {
          stepId: "R7.finalize",
          agent: "codex",
          round: null,
          submissionSha: "e".repeat(40),
          productPin: finalSha,
          checkResults: [{ name: "check", argv: ["pnpm", "check"], exitCode: 0 }],
          path: ".signals/issue-1/finalization-ready-codex.json",
          acceptedAt: now
        }
      ],
      publication: {
        status: "pending",
        finalSha,
        branch: "issue-1/codex-final",
        url: null,
        error: null,
        attempts: 0
      },
      updatedAt: now
    })
  );
  return { finalSha, now };
};
