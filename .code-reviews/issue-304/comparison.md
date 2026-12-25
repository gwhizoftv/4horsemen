# Issue 304 implementation comparison

## Comparison

Pins compared:

- Claude: `d8921ab0795d24a7a22e21eda0c350df416770a8`
- Grok: `e5f26e7f9038373f06e44e47af968eb72f406c93`
- Codex: `56414b7013ed7e767177819791e4eea193ee4d03`

**Recommendation: Codex.** It has no behavioural defect that I found, passes the
selected backend whole to every command, and repairs the stale Terminal profile
test. Claude's is behaviourally equivalent but leaves that test failing. Grok's
has one confirmed crash and two messages that name the wrong transport.

| | Claude | Grok | Codex |
| --- | --- | --- | --- |
| Product files | the 12 approved | the 12 approved | the 12 approved |
| One backend from probe to uninstall | yes | yes, but passes two methods unbound | yes |
| Class-based backend survives `coord uninstall` | yes (probe passed) | **no (probe failed)** | yes (probe passed) |
| Generic messages avoid naming tmux | yes | partly | yes |
| Stale `pgrep` test expectation | not fixed | fixed | fixed |
| `runLoop.ts` diff | field renamed, about 50 lines | about 12 lines | field renamed, about 56 lines |

All three keep the tmux delivery code (`injectionGate`, `grokRefusal`,
`deliverGrok`, `typeAndSubmit`) and `src/detachIssue.ts` unchanged, keep launcher
checks and Terminal profile import outside the backend, document the delivery
guarantees, and let an explicit `terminal: null` disable terminal effects.

### Grok `e5f26e7f9038373f06e44e47af968eb72f406c93`

1. **Blocking. `src/cli.ts:1697` and `src/cli.ts:1904`** (received at
   `src/install.ts:891` and `src/wipeIssue.ts:466`).
   Rule: a selected backend must keep working when its methods use its own state.
   Failure: `backend.detachAllOwnerUiSync` and `backend.detachIssue` are passed as
   bare functions, so `this` is lost. A backend written as a class, as
   `TmuxController` already is and a node-pty session host is likely to be, throws
   during uninstall. I confirmed it: `coord uninstall` exits 2 with
   `Cannot read properties of undefined (reading 'seen')`. The wipe path has the
   same shape; I did not run that one. TypeScript does not report it, and Grok's
   tests miss it because their substitutes are closures.
   Smallest test: give `runCli(["uninstall", ...])` a class backend whose
   `detachAllOwnerUiSync` pushes to `this.seen`, and expect exit 0 and one call.
   Passing the backend object, as the other two pins do, satisfies it.

2. **Minor. `src/runLoop.ts:1271` and `src/install.ts:903`.**
   Rule: shared code must not name tmux when another backend is selected.
   Failure: with a substitute backend, `coord attach` that opens windows logs "one
   per agent tmux client", and uninstall reports "tmux session(s)". The CLI
   messages were made conditional, so one run can describe both transports.

3. **Minor. `src/cli.ts:978`.**
   Rule: callers should not branch on which backend is selected.
   Failure: `shipped = backend === defaultTerminalBackend` drives wording in
   several places and a third parameter on `reportOwnerAgentClients`. A wrapper
   around the tmux backend is then described as not tmux. Neutral wording needs
   none of this. In its favour, this pin keeps today's tmux messages verbatim.

Strengths: the smallest run-loop diff, and the fullest guarantee text.

### Claude `d8921ab0795d24a7a22e21eda0c350df416770a8`

1. **Minor, but it affects the final check. `test/install.test.ts:198`.**
   Rule: a test in an approved, already edited file should match the shipped
   command.
   Failure: the fake `pgrep` still expects `-u <uid> -x Terminal`, while the
   product has passed `-a` since `fcb5f5d8`. "reads saved names, distinguishes
   errors, and passes import arguments outside AppleScript" fails at this pin. It
   fails on the untouched baseline too, so this is not a regression, but both
   peers fixed it with one token and this pin did not.

2. **Minor. `src/runLoop.ts`, field rename.**
   Rule: avoid refactoring the issue does not need.
   Failure: renaming the private `tmux` field to `terminal` touches about twenty
   delivery and observation lines with no behaviour change, which enlarges review
   and conflicts with other run-loop work. Codex's pin does the same. The gain is
   that the field no longer claims a transport.

Strengths: exact assertions on ordered events and full detach requests, and a
check that the reservation is absent before and present after `reserveSend`.

### Codex `56414b7013ed7e767177819791e4eea193ee4d03`

1. **Minor. `src/runLoop.ts:2210`.**
   Rule: keep comments that explain why existing safety code works.
   Failure: the rewritten stall-watchdog comment drops the reason a blank capture
   counts as failed (tmux returns blank on a nonzero exit) and that this prevents
   a resend. A later reader could treat a blank pane as quiet. The code itself is
   unchanged. `capturePane` in `src/terminal.ts` does say that empty means
   unavailable, which partly covers it.

2. **Minor. `test/cli.test.ts:183`.**
   Rule: add focused coverage without reworking unrelated tests.
   Failure: the existing attach test was refactored onto a new `pausedSoloIssue`
   helper. It keeps its assertions and avoids copied setup, so this costs only
   some review time.

Strengths: `terminalWorkspace` holds the one mapping from `tmuxNamespace` to the
backend's `namespace`, so the detach and create calls cannot drift apart. Wipe and
uninstall take the backend itself, narrowed with `Pick`. Its substitutes throw on
any operation a command should not use.

### Checks behind this comparison

- Read the source and test changes of all three pins against the baseline.
- Ran one added probe (class-based backend, `coord uninstall`) in a scratch copy
  of each pin: Claude and Codex passed, Grok failed as described.
- Ran the Terminal profile test at each pin: Grok and Codex passed, Claude failed.
- I did not run the full product suites at the peer pins.

### Conclusion

Select Codex. Nothing in it needs to change before approval; restoring the
stall-watchdog comment is optional. Grok's pin needs finding 1 fixed first.
