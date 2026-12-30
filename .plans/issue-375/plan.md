# Issue 375 — Recognize Grok behind Bubblewrap in tmux

On Ubuntu, tmux can report Bubblewrap (`bwrap`) as the foreground command for Grok. Today both that name and literal `grok` fail the versioned host check. Launch confirmation can warn about an unconfirmed prompt, and automatic delivery stops at `foreground-mismatch` before reading a valid Grok composer.

## Exact File List to be changed or deleted

- `src/tmux.ts` — Extend the Grok foreground check shared by launch confirmation and automatic delivery.
- `test/tmux.test.ts` — Extend the existing launch and delivery cases with the new foreground names and refusal checks.
- `docs/coord-driver.md` — Correct the paragraph requiring a versioned foreground name. Describe the two additional names, why Linux can show Bubblewrap, and the continuing requirement for a recognizable Grok prompt.

No deletions.

## Exact file list to be created

None. The matcher, fixtures and operator guidance already exist.

## Reuse and Scope

1. Keep `configuredHarness` and `agentHarnessProcess` as the source of the expected `agent-host` value for both `grok` and the retained `cursor` ID, including configurations that still specify `agent`. Pass the existing `AgentConfig.id` as an optional third argument to `harnessLooksReady` from `TmuxController.confirmLaunch` and `injectionGate`. Preserve their distinct defaults for agents with no configured process.
2. In the existing `expected === "agent-host"` branch, keep the current versioned 2.x expression unchanged, including truncated `agent-host-2.0.`. Also return true for exact, case-sensitive `grok` or `bwrap` when the supplied ID satisfies `isGrokSeat`. Match the command tmux reports without an OS check. Leave two-argument calls, other vendors, restart checks and hook-based overrides unchanged.
3. Continue to use `harnessPromptReadiness` for launch confirmation and `deliverGrok` with `grokRefusal` for automatic sends. Preserve the checks before each key, including focus, turn status, empty composer before typing and exact message before Enter. Keep owner reminders, launcher selection, Grok Build 2.x preflight, sandbox and saved settings unchanged.

Reuse the upgraded-launcher test with `fakeOwnerServer`, `ownerAgents` and `grokPane`, and the existing Grok delivery suite with its `deliver` helper, `message`, simulated `TmuxRunner` and `noopSleep`. No new dependency, process inspection or test harness is needed.

## Tests

Extend `test/tmux.test.ts` and run the entire file with `pnpm test:fast test/tmux.test.ts` during implementation.

- Add a wrapped launch row to the existing upgraded-launcher cases. With foreground `bwrap` and a valid Grok prompt, require no failures, no pending warning and the normal 3,000 ms simulated wait. The current matcher takes the full wait and warns. Retain the existing versioned host rows.
- In the delivery suite for both saved IDs, exercise `foreground` values `grok` and `bwrap` with the normal empty composer. Require one reservation, exactly the rendered action text followed by one Enter, and a sent result. With `bwrap` and a nonempty shell screen lacking the Grok box, require `grok-no-prompt`, zero reservations and no keys. All three inputs currently stop at the foreground gate.
- Extend the existing matcher or refusal assertions to reject near matches such as `bwrap-helper` and `grok-old` for Grok, and reject both aliases for a Codex seat even with a custom `agent-host` expectation. Retain existing rejection of shells, bare host names and unsupported major versions.

## Alternatives Rejected

Changing only the saved process name would have no effect because Grok overrides that setting. Accepting Bubblewrap globally would weaken checks for unrelated agents. Looking through the wrapper's process tree adds platform-specific work on every delivery without improving the composer check.

## Risks and Mitigations

Bubblewrap can run many programs. The seat check limits the aliases to Grok even if another agent sets the same expected process. A matching name only permits screen inspection. The shell-screen case checks that automatic delivery still refuses an unrelated program, and the existing draft, running-turn and mid-send cases protect the remaining checks.

## Conclusion

Both saved Grok identities can confirm launch and receive actions when tmux shows the direct CLI, its Linux wrapper or the existing versioned host. Existing launchers and workspace settings continue to work.
