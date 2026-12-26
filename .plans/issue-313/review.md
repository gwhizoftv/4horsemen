# Plan review: issue 313

Plans reviewed:

- codex `cd51a57c1652a2f538e79e0115494909a0144f56`
- antigravity `e2cf239e6fab02a93145c03d2429e6339921fda2`
- claude `712f75dc1f07db6e849b4cb544ee042d582642cc` (my own)

## Findings

### Evidence used

The plans disagree on how many tests need a real remote, so I tested it. In a
scratch clone of the baseline I made `makeProduct` write
`refs/remotes/origin/main` with `git update-ref` instead of creating and pushing to
a bare origin, and did the same for the extra push in `onboard.test.ts`. I then
ran the 15 files that use the product fixture: 380 of 408 tests passed and 28
failed.

`ensureAgentClone` (`src/setupWorkspace.ts:401-412`) explains this: when the
product has an `origin/<base>` tip, it clones from the local product, not from the
remote. Of the 28 failures, 18 are `hookSync` tests and 4 are `install.clones`
tests. The rest are one each in `cli`, `install.configuration`,
`install.mailbox`, `onboard`, `vendor` and `verify-config`.

A pass in this probe does not prove a remote is unused. `syncAgentClone` logs a
failed fetch and carries on (`src/setupWorkspace.ts:462-466`), so a reinstall test
can pass without exercising the fetch.

### Claude plan

**C1 (major). Audit table: "Install, onboard, uninstall, doctor, vendor, hook
installation ... Keep: installs clones from the remote".**
Rule: the audit must state the fixture each test actually requires.
Failure: the stated reason is false. All `doctor` and `install.uninstall` tests
passed in the probe with no bare origin. Following this plan leaves well over 100
unused remotes in place and publishes an inventory saying they are needed.
Correction: adopt the tracking-ref level, and keep real remotes where a test
pushes, fetches or clones from one.

**C2 (major). Audit coverage: purpose-built setups marked Keep as a group.**
Rule: Phase 1 asks for every test that creates a repository to be reviewed.
Failure: the plan misses unused repositories in the `install.launchers` check-mode
test (its Git is a fake script), the partial Node pin test in `verificationRunner`,
the local-mode test in `runLoop.verification`, the pre-clone failure cases in
`bootstrap`, and the local cases in `prepareAgentBranch`. Both peers found these.
Correction: add them, subject to A1 and A2.

### Antigravity plan

**A1 (major). `test/prepareAgentBranch.test.ts`: move the offline fallback case to
`seedLocalClone()`, which has no bare remote.**
Rule: a replacement fixture must meet the test's own setup steps.
Failure: "uses and reports the local base when origin is unavailable" runs
`git remote remove origin`. In a repository without that remote the command exits
2 with "No such remote", and the `git` helper throws before the behavior is
tested. Dropping the line would also lose the transition the test sets up.
Correction: keep `seedClone()` here, or configure an origin URL in the local clone.

**A2 (medium). Same file: "11 in `prepareAgentIssueBranches` and `start-time dirty
refusal advice`".**
Rule: a case that reaches `git fetch origin` needs a working origin.
Failure: that count includes "leaves instructions intact if branch preparation
fails". Its baseline SHA is absent, so `startPoint` fetches before failing
(`src/prepareAgentBranch.ts:43-52`). Without an origin the fetch itself fails and
the test still passes, but it no longer covers a reachable origin that lacks the
baseline.
Correction: keep `seedClone()` for this case, as the codex plan does.

**A3 (medium). `test/agentLanguage.test.ts`: assert the new sentence in
`AGENTS.md`, which risk 2 says is read from `HEAD:AGENTS.md`.**
Rule: a test must be able to pass in the commit that introduces it.
Failure: if the assertion reuses that `HEAD` read, `HEAD` is still the parent
commit while the pre-commit hook runs. The sentence is absent, the test fails, and
any hook that runs the fast suite blocks the commit adding it.
Correction: read the working file for this assertion, or leave `AGENTS.md` alone
and assert only the protocol and the rendered actions.

**A4 (medium). `templates/product/AGENTS.protocol.md` and `src/steps.ts` get only a
shortened sentence.**
Rule: the issue asks for the instruction in the agent workflow, including when to
create real repositories, remotes and clones.
Failure: automated agents are told to read `action.md` and `protocol.md`. Those
would say "least expensive fixture" but omit the concrete rule about Git
repositories and remotes, the waste the issue reports. The stated reason, that
products have no agent-clone fixtures, does not apply: the rule is conditional.
Correction: use the full instruction on both surfaces.

**A5 (medium). Audit: `install.clones`, `install.configuration`,
`install.uninstall` and `vendor` "create Git repositories only where required
(Keep)".**
Rule: as C1, the inventory must be accurate.
Failure: every `install.uninstall` test, and most in the other two install files,
passed without a bare origin. The new document would record those remotes as
required and its total of 117 unused remotes would be too low. Alternative 3 gives
a sound reason for reinstall and human-clone tests, but not for single installs.
Correction: classify by test, as the codex table does.

**A6 (minor). `makeTestConfig`, and unit tests for all the helpers.**
Rule: justify each new abstraction and add the fewest focused tests.
Failure: the helper serves one existing file-local `config()` and one inline
parse in `verificationRunner`. Neither creates a repository, so it removes no
unused fixture. The option-by-option tests of `makeGitRepo` add
repository creation to check setup code that the migrated suites already exercise.
Correction: drop `makeTestConfig` and the helper test block.

**A7 (minor). Line references.**
Rule: file-map references must identify baseline code.
Failure: several do not. The outgoing-ref test in `verify-config` is given as line
374, but its fixture is at 468; the local-mode test in `runLoop.verification` is
given as 312, but is at 287. An implementer following the numbers lands in
unrelated tests.
Correction: rely on the test titles, which are correct where given.

Checked and sound: the `realpathSync` handling for trust tests. The config-read
case in `doctor` also passed in my probe with only a temporary directory.

### Codex plan

**X1 (minor). Tests, item 2: assert in the healthy `doctor` case that "the former
bare path is absent".**
Rule: a test should check behavior or a stable contract.
Failure: after migration nothing creates or names that path, so the assertion must
rebuild an obsolete naming convention. It then passes whatever the fixture does,
unless someone restores that exact name.
Correction: drop that half. The tracking-tip check and the no-origin check in
`workspace` are enough.

**X2 (minor). File map: about 170 fixture changes plus `prepareAgentBranch`,
`bootstrap`, `runLoop` and CLI host cases in one change.**
Rule: reductions must preserve coverage, and a failed fetch is silent on reinstall.
Failure: if one reinstall test is moved to a tracking ref by mistake, it stays
green while its fetch no longer runs. In a change this size, a reviewer could miss
it.
Correction: the plan already says to check for unexpected fetch failures. Make
that an explicit acceptance step: no migrated test may log "could not fetch
origin/" unless it did so at baseline.

Checked and sound:

- The before counts match my logged Git commands for `hookSync` (39), `doctor`
  (30), `onboard` (17), `install.clones` (12), `install.configuration` (21),
  `install.uninstall` (13), `install.mailbox` (11), `install.launchers` (14),
  `install.setup` (21), `shellGuard` (11) and `workspace` (3).
- None of the `hookSync` tests it moves to tracking refs failed in the probe,
  and every test that did fail in the installer files is one it keeps on a remote.
- The nine Grok host failures passed in my probe without the extra repository.
- The new audit document is justified: the issue asks for an inventory, and plan
  files are removed at finalization.

### Scope and reuse across the plans

All three extend the existing support modules, add no dependencies and leave
product behavior alone. My plan is the smallest, but only because its audit is
incomplete. Antigravity adds abstractions the audit does not call for. Codex
covers the most and classifies test by test.

### Checks run

The probe above; focused probes of the `doctor` config case and the Grok host
cases; and the baseline measurements listed in my plan. I did not run
`pnpm check`, the full fast suite or e2e for this review.

## Conclusion

The codex plan is the strongest basis. Its counts match measurement, its reductions
held up in every case I probed, and its remaining issues are small: X1 and an
explicit fetch check for X2.

The antigravity plan has the right idea for `doctor`, `onboard` and `cli`, but A1
would break a test as written. A2 to A5 also need correcting before implementation.

My own plan should not be implemented as written. Its 33 reductions are valid but
its audit is wrong about installs (C1) and incomplete elsewhere (C2). If it is
revised, it should adopt the tracking-ref level and the per-test classification.
