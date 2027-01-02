# Plan review — issue 404

Plans reviewed:

- codex `4a03d6e282860cd7b5853c1f2bbdc924f9363551`
- antigravity `6dfc31a29b6b8835dfe66e1f6860c6192b94bd3d`
- claude `16cef32e8199a41ace9b17f2cb91239d0c0e4760` (my own; corrections only)

All three split the issue the same way, add the same two kinds of module, and harden the
same two functions in branch preparation. They differ in how they decide that a process is
gone, where the temporary directory lives, and how they ask Copilot for its models. The
findings are about those differences.

"Measured" means I ran it on macOS 26 arm64 with Node 26.12.1 and Copilot CLI 1.0.129.
Copilot ran signed out, in an empty home. I ran nothing on Linux and no product tests.

One measurement matters to both peer plans. `proc_pidinfo` returns 0 in three cases:

| Process | `proc_pidinfo` error | `kill(pid, 0)` |
| --- | --- | --- |
| Does not exist | `ESRCH` | `ESRCH` |
| Belongs to another user (PID 1) | `EPERM` | `EPERM` |
| Ours and alive, but hidden by a sandbox rule | `EPERM` | succeeds |

## Findings

### Codex

**C1. Must fix: a stale claim can block an issue indefinitely on macOS.**

- Claim: section 2 says "A denied call or missing capability is unavailable" and "Unknown
  inspection of a present PID keeps the claim occupied".
- Rule: a PID now used by another user's process must not count as the old coordinator.
  `src/coordinatorRunner.ts` says so beside its `EPERM` check, and the test
  "distinguishes an invisible PID from an unavailable ps" requires it.
- Failure: the Mac restarts during a run, so the claim file survives. A root daemon gets
  the old PID. `proc_pidinfo` returns `EPERM` (measured for PID 1), so the claim stays
  occupied. Every start of that issue is refused, and the suggested `coord detach` also
  refuses because the target is unverified. Today `ps` shows a different command and the
  claim is cleared.
- Correction: when `kill(pid, 0)` also gives `EPERM`, treat the process as not ours.

**C2. Must fix: claims written before the upgrade can no longer be stopped or cleared.**

- Claim: section 2 stores a versioned identity in `RunnerRecord.command`, treats older
  records as "unverified while present", and refuses to signal an unverified target.
- Rule: the issue requires existing failure semantics to be preserved. An exact command
  match proves ownership today, and a mismatch disproves it.
- Failure: coord is upgraded while a coordinator is running. `coord detach` then refuses
  to stop it, though today it would. If that coordinator has crashed and another process
  of the same user has its PID, the claim is never cleared.
- Correction: compare older records by command text. `KERN_PROCARGS2` is readable inside
  Seatbelt and, with `ps`'s escaping applied, matched `ps` byte for byte (measured).

**C3. Must fix: routine `/tmp` cleaning makes Copilot refuse to launch.**

- Claim: section 3 puts an ownership marker beside the writable directory, requires
  "exclusive creation or verified reuse", and fails closed otherwise.
- Rule: a directory in `/tmp` must recover from being partly cleaned.
- Failure: every midnight macOS runs `/usr/libexec/tmp_cleaner`. It deletes `/tmp` files
  untouched for more than three days, then empty directories unmodified for that long.
  After several idle days the marker is gone, but its parent remains because deleting
  the marker just modified it. The next launch can neither create nor verify the
  directory, so it refuses. Uninstall also preserves it as unverifiable. The plan gives no
  recovery step.
- Correction: drop the marker and its device and inode record. A fixed path with owner,
  mode and link checks is enough. Let the wrapper recreate a missing directory.

**C4. Should fix: two macOS readers where one would do.**

- Claim: section 2 uses `node:ffi`, and `/usr/bin/python3` only for versions without it.
- Rule: each added mechanism needs a reason and a test that runs it.
- Failure: Node added `node:ffi` in 26.1.0, so Python serves only 26.0.x. The repository
  pins 26.12.1, so its tests never use that path. Loading `node:ffi` also prints an
  `ExperimentalWarning` to stderr (measured), and the plan does not say how coord commands
  would avoid showing it.
- Correction: use one child-process reader on every supported version.

**C5. Should fix: the custom-provider check is not defined.**

- Claim: section 1 requires "positive provider-specific availability" for a custom
  provider and blocks success without it.
- Rule: a required check must name the call that can satisfy it.
- Failure: the plan names only GitHub's model list, which it correctly says must not be
  used here. As written, an owner with `COPILOT_PROVIDER_BASE_URL` set can never finish
  onboarding.
- Correction: name the provider query, or state that this setup cannot be onboarded.

**Scope and tests.** Both new files are justified, and the tests extend existing cases with
cheap fixtures. Two parts go beyond the issue: the new claim format with its signal rules
(C2), and the marker protocol, which is repeated in shell (C3). The model query is sound.
I confirmed that `connect`, `auth.getStatus` and `models.list` all answer over one connection.

### Antigravity

**A1. Must fix: older claims are not addressed, which could allow two coordinators.**

- Claim: `publishClaim`, `liveRunner` and `inspectRunner` use `runnerProcessFingerprint`
  and `matchesRunnerProcess`.
- Rule: a claim written by a running older version must still match its process.
- Failure: the plan never defines the fingerprint or mentions existing records. If the
  format is anything but today's `ps` text, a live coordinator from before the upgrade
  looks dead. `publishClaim` deletes its claim and a second coordinator starts on the same
  issue.
- Correction: define the stored text and how older records compare. On Linux, use the boot
  id rather than `btime` from `/proc/stat`, which I expect to move when the clock is
  corrected (not tested).

**A2. Must fix: a hidden live process is reported as gone.**

- Claim: the macOS reader returns `not-found` whenever `proc_pidinfo` does not return 136.
- Rule: a refused lookup cannot disprove ownership. The plan itself promises this for
  `unavailable`.
- Failure: under a Seatbelt rule that hides other processes, both `osascript` and
  `node:ffi` returned 0 for a live process (measured). Coord would call a running
  coordinator dead. Copilot's current profile has no such rule, so this affects coord run
  from a stricter sandbox.
- Correction: after a 0, return `unavailable` if `kill(pid, 0)` succeeds.

**A3. Should fix: the temporary directory depends on the caller's `TMPDIR`.**

- Claim: the base is the first usable of the caller's `TMPDIR`, `tmpdir()` and `/tmp`, and
  the result is saved in the clone's `coord.copilotSandboxTmp`.
- Rule: the path must be short enough for tools that use it, and uninstall must find every
  directory coord created.
- Failure, length: on this Mac the path is 95 bytes. A Unix socket path of 104 bytes works
  and 110 fails with `EINVAL` (measured), leaving about 8 characters for any socket under
  `$TMPDIR`. The current location for a sibling clone is 74 bytes.
- Failure, cleanup: launch once with the usual `TMPDIR`, then relaunch and uninstall with
  it unset. The saved value and the recomputed path both name the `/tmp` directory, so the
  first one is never removed.
- Failure, trust: Copilot's sandboxed shell can write the clone's `.git/config`. It could
  save another clone's directory there, which passes the prefix and owner checks, and
  uninstall would delete it.
- Correction: always use the real path of `/tmp` and save nothing.

**A4. Should fix: the model query copies credentials and opens a session.**

- Claim: `probeCopilotCatalog` copies `config.json` into a temporary home and calls
  `session/new`.
- Rule: a read-only check should not duplicate secrets.
- Failure: with `storeTokenPlaintext`, that file contains `copilot_tokens`, as
  `inspectCopilotAuth` shows. If coord is killed during the check, `finally` does not run
  and a second copy of the token stays on disk.
- Correction: use `models.list` in headless mode, which needs no session or copy. Run
  against a home with existing settings, it left `settings.json` unchanged and added only
  `firstLaunchAt` to `config.json` (measured, signed out).

**A5. Should fix: a cleaned temporary directory breaks the running session.**

- Claim: the wrapper drops its `mkdir -p` and exits 126 unless the directory exists.
- Rule: a long-lived session must survive normal temporary-file cleaning.
- Failure: a cleaner removes the idle directory while Copilot's pane is open. Every shell
  command then fails until the owner relaunches. Today the wrapper recreates it.
- Correction: recreate the directory in the wrapper, then apply the same checks.

**A6. Should fix: the setup guide is missing from the file map.**

- Claim: the file map lists no documentation.
- Rule: only listed paths may change.
- Failure: `docs/setup-workspace.md` would still tell owners to configure a model by hand
  before starting an issue, and would not describe the new check or how to retry it.
- Correction: add that file.

**Scope and tests.** Both new files are justified. Keeping a `ps` fallback for other
systems is outside the issue and has no planned test. The branch test runs three manual
modes and adds a bogus `.git` case; one manual mode would prove the same guard. The
`osascript` reader works inside Seatbelt in about 60 ms (measured), and the plan's reason
for avoiding Python is sound.

### Claude (corrections to my own plan)

**S1. Must fix: a custom provider can pass with its model unchecked.**

- Claim: with `COPILOT_PROVIDER_BASE_URL` set, print that the model was not verified and
  let onboarding succeed.
- Rule: the issue forbids reporting success while a required check is unresolved.
- Failure: an owner with a mistyped provider model sees "Onboarded", and the first issue
  launch fails.
- Correction: report it as an unresolved finding unless the provider can be queried.

**S2. Should fix: `unconfigured` is accepted without evidence.**

- Claim: any listed model whose policy is not `disabled` counts as available.
- Rule: success needs positive evidence of access.
- Failure: the SDK says only "No explicit policy is configured". If such a model must first
  be enabled, onboarding saves a default that cannot run. Codex's plan rejects this state,
  which would wrongly block the owner if it is usable. Neither plan has evidence.
- Correction: settle it with one signed-in `models.list` reply before choosing.

## Conclusion

No plan is ready to implement unchanged.

- **Codex** has the best model query and careful tests. C1 to C3 can each leave an owner
  blocked with no working recovery command, and removing the marker and the new claim
  format would fix most of that while making the change smaller.
- **Antigravity** covers the issue, but A1 and A2 can let coord discard a live
  coordinator's claim, which is the more dangerous direction to fail.
- **Claude** needs S1 corrected and S2 settled.

Whichever plan is chosen should:

1. Keep runner claims in today's command format.
2. Use `kill(pid, 0)` to tell another user's process from a hidden one.
3. Use a fixed private directory under `/tmp` that the wrapper can recreate.
4. Query models with `models.list` in headless mode.

None of the plans has seen a signed-in model list. That check, including the exact
`mai-code-2` id, needs the owner's account and should happen before the work is accepted.
