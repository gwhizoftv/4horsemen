# Issue 290 implementation comparison

Pins compared:

- claude `f57c157725ab3ef5be7c24de0c97888f7aba5825`
- antigravity `ac2192bccf5e9b6aef54a9618cd33321ccd53468`
- codex `904f2278d12a83d650ba5a5655a98716da45523d`

## Comparison

### Recommendation

Use **claude** (`f57c1577`) as the base and fix C1 and C2 below, both small.
All three fix the reported bug the same way. The deciding difference is X1:
codex and antigravity cannot open or resume any view when the coordinator has
no UTF-8 locale. If codex is chosen instead, X1, D1 and D2 must be fixed.
I wrote the claude pin, so weigh this against the evidence rather than my word.

### What is equivalent

In all three pins the coordinator prepares the link through tmux, `do script`
types only `tmux attach-session -t '=<link>'`, and success requires a client
from the new tab's TTY on the expected link, session ID, group and window.
Each turns on `destroy-unattached` only after that match, removes a link by ID
only when this call created it and it is unattached, ignores Terminal titles
when judging health, disables host Terminal defaults under Vitest, and passes
the run loop's authority check into opening. `src/runLoop.ts` is identical in
all three.

### How the findings were checked

I ran one probe file against scratch copies of all three pins, using real tmux
on isolated servers with real PTY clients. Findings marked "probed" were
observed there. The others come from reading the code. The probes stand in for
Terminal.app; none of this verifies real Terminal.app behaviour.

### Findings: codex and antigravity

**X1 (blocking, probed).** codex `src/tmux.ts:1030` and `src/tmux.ts:1042`;
antigravity `src/tmux.ts:1113` and `src/tmux.ts:1135`.
Rule: listings must parse whatever locale the coordinator runs in.
Failure: without a UTF-8 locale, tmux prints the tab separators in these list
formats as `_`. With `LC_ALL=C`, and also with `LC_ALL`, `LC_CTYPE` and `LANG`
all empty, `openOwnerAgentClients` failed for every agent on both pins, and
`ensureSession` threw ("Invalid tmux session listing" / "unusable tmux session
listing"). Resume therefore aborts before opening anything. A coordinator
started over SSH or by a service manager can have such an environment. The
claude pin uses `:` separators, which session names cannot contain, and opened
both views in both environments.
Test: run the existing real-tmux attach test with `LC_ALL=C` in the runner's
environment and expect `ensureSession` to resolve and the open to report
`opened`.

**X2 (minor, probed).** codex `src/tmux.ts:1174`; antigravity
`src/tmux.ts:1159`.
Rule: a link created by this call must get its normal lifetime even if its tab
attaches just before cleanup.
Failure: when the opener failed after its tab had attached, cleanup correctly
kept the link but left `destroy-unattached off`. After the tab closed, the
linked session remained on both pins. On the claude pin it was removed.
Test: attach a client, make the opener throw, close the client, and expect the
link to be gone.

### Findings: codex

**D1 (important, probed).** `src/tmux.ts:1404`.
Rule: repair must not start a second set of agents while the first is running.
Failure: `ensureSession` changed its primary lookup from a prefix match to an
exact match. If the primary session is killed while an agent link survives,
the shared windows and their processes are still alive in the link. Codex then
created a new, ungrouped primary with a full set of new agent windows beside
the surviving ones, so two harnesses run in each clone. The surviving link was
afterwards rejected as unrelated. The other two pins stop with an error here.
Test: open one view, `kill-session -t =<primary>`, call `ensureSession`, and
expect no new agent window to be created.

**D2 (important, probed).** `src/tmux.ts:1137`.
Rule: one failed client query must not end verification while time remains.
Failure: a single nonzero `list-clients` during polling throws out of the loop.
In the probe one transient failure made both agents fail and removed both
links, although both tabs were about to attach. The claude and antigravity pins
retried within the same deadline and reported `opened`, count 2.
Test: fail only the first poll, return both clients on the second, and expect
`{ status: "opened", count: 2 }`.

### Findings: antigravity

**A1 (important, probed).** `src/tmux.ts:1226` and `src/tmux.ts:1235`.
Rule: fallback commands may be offered only for views known to be missing and
safe to attach.
Failure: when the initial `onlyMissing` inspection fails, commands are returned
for every agent, including healthy ones. With both views attached and Claude's
owner on the `control` window, resume returned two commands. Running the first
attached a second client to the live link and moved the owner's view from
`control` to `claude`. The other two pins return no commands here.
Test: extend the failed-listing case to expect `commands: []`.

**A2 (minor).** `src/tmux.ts:1543`.
Rule: as A1, for a tab that attaches late.
Failure: `cleanupUnusedLinkById` does not report whether it kept an attached
link, so the failure is still recorded as safe to retry. The late probe
returned a fallback for a view that was already attached.
Test: in the late-attach case, expect `commands: []`.

### Findings: claude

**C1 (important, probed).** `src/tmux.ts:1274`, with cleanup at
`src/tmux.ts:1208`.
Rule: same as A2.
Failure: if the opener throws after its tab attached, `offerCommand` stays
true. The late probe returned a fallback for the attached view; pasting it
would add a second client and reselect the window, as shown for A1. Codex
handles this correctly by having the cleanup command report that it kept the
link.
Test: in the late-attach case, expect `commands: []`.

**C2 (minor).** `src/tmux.ts:1253`.
Rule: a message must not promise commands that are not there.
Failure: an inspection failure returns no commands, but the reporters at
`src/runLoop.ts:1278` and `src/cli.ts:769` still end with "Attach manually:"
followed by nothing. Codex has the same behaviour. `src/runLoop.ts` is in the
approved map; `src/cli.ts` is not, so that half needs an amendment or a
follow-up.
Test: make the resume listing fail and expect no "Attach manually:" line.

**C3 (minor).** `src/tmux.ts:1099`. `prepareView`'s creation and configuration commands are not
bounded, as in codex, so a stalled tmux server can still hang opening there.
Rule: opening must not wait forever. Failure: a `new-session` that never
returns blocks startup. Antigravity bounds these calls and is better here.
Test: return a never-settling promise for `new-session` and expect a named
failure.

### Scope, reuse and tests

| | claude | antigravity | codex |
| --- | --- | --- | --- |
| Files changed outside the approved map | none | none | none |
| `src/tmux.ts` lines | 1,856 | 2,167 | 1,749 |
| `test/tmux.test.ts` lines | 2,388 | 2,861 | 2,345 |
| Real slow-shell test, issue and manual | yes | yes | yes |
| Printed fallback executed in a real shell | no | no | yes |

- **codex** is the smallest and has the best fallback: it checks the primary,
  the group and occupancy before attaching, and a real test runs it.
- **antigravity** is the largest. It repeats cleanup and error formatting at
  nine call sites, exports `timeoutMs` and `pollMs` options that no production
  caller needs, and copies an in-memory tmux fake into several run-loop tests.
- **claude** sits between them. Its fake-server test helper is larger than
  codex's row helper.

### Checks I ran

- The probe file on each pin, one pin at a time. An earlier parallel run hit
  "Device not configured" when creating terminals; I discarded it.
- `test/tmux.test.ts` on scratch copies of the codex and antigravity pins:
  150 of 150 and 148 of 148 passed.
- I did not run the peers' run-loop, lint, typecheck or end-to-end checks, and
  the action supplied no recorded results for any pin.

A manual macOS Terminal.app check is still required before release, whichever
pin is selected.
