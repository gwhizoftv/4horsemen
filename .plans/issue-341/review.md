# Plan review for issue 341

Plans reviewed:

- codex `758a64d36dde52dfd00cf43491d10890b98e6a5e`
- claude `1f7f35bd2e0657b5151204dae42792056e988557`
- antigravity `0e4ea6c63e5d88f4730c329257966acdf39e437b`

All three agree on the causes and the product fix: write tmux conditions with two operands,
accept the older stock wheel binding, nest the test workspace one level deeper, and leave
issue 340 alone. I checked the peers' formats by building each into the baseline source and
running it on Ubuntu 24.04 arm64 with tmux 3.4.

| Source under test on tmux 3.4 | Drag case unedited | Drag case with the edits in finding 1 |
| --- | --- | --- |
| codex's formats | fails at line 3117 | passes |
| antigravity's formats | fails at line 3117 | passes |

The two "attaches and recovers" cases pass with either plan's formats and need no edits.

## Findings

### Codex and Antigravity

**1. Both plans expect the seven-agent drag case to pass on tmux 3.4 without fixing the test
(blocking).**

- Claim: codex's Tests section says to run the drag case on Ubuntu and names no edits to it.
  Antigravity only adds a wheel check to it.
- Rule: the three tmux cases named in the issue must pass on Ubuntu's tmux 3.4.
- Failure: with the product fix in place, `test/tmux.test.ts` still fails there. The
  baseline stops at line 3071, which hides three later problems in the test itself:
  - Line 3117: the test reads `copy-command` with `show-options -sv` and sets it again. tmux
    3.4 adds a backslash before `$`, so the restored command no longer works. The later
    "nothing was copied" checks would then pass without proving anything.
  - Line 3127: the drag and `C-b l` arrive in one burst. tmux 3.4 treats the fast keys as
    pasted text, so the window does not switch.
  - Line 3177 or 3184, varying by run: drags that start within 300 ms count as a double or
    triple click, so a different word or the whole line is copied.
- Smallest correction: use `scopedCopyCommand(sink)` for `installedCopy`, set
  `assume-paste-time` to 0 on that test server, and space drag presses by at least 300 ms.
  With all three the case passes on 3.4, and the whole file passes on both 3.4 and 3.7b.

### Codex

**2. The new unit case does not cover the clipboard fix or the format rule.**

- Claim: the Tests section adds one fake-runner case, which checks that the wheel gets a private
  table, both directions and the original fallback.
- Rule: a focused test should fail before the change and pass after it for each product
  fix, including the clipboard permission.
- Failure: the unmodified baseline passes all 375 cases on macOS with tmux 3.7b. If someone
  later restores the four-operand clipboard condition, or puts a third operand or `#{!:x}`
  back into the wheel condition, the planned unit case and the real-server cases all still
  pass on that machine. On tmux 3.4 the control window gets clipboard permission again.
- Smallest correction: in the same case, assert that every `&&` and `||` coord generates has
  exactly two operands and that no `#{!:` appears.

### Antigravity

**3. The plan assigns no run on Ubuntu or on tmux 3.4.**

- Claim: "Commands to run during implementation" lists two commands with no platform, tmux
  version or `TMPDIR`.
- Rule: an Ubuntu-only failure must be checked where it happens, or reported as not checked.
- Failure: an implementer on a Mac runs both commands and sees them pass, as the baseline
  already does for the tmux file. The failure in finding 1 then ships unnoticed. The trust cases
  also pass on a Mac before the fixture change.
- Smallest correction: require the three affected files on Ubuntu 24.04 with tmux 3.4 and
  `TMPDIR=/tmp`, as codex's plan does.

**4. Some of the added test and fixture work goes beyond the issue.**

- Claim: `makeTempDirectory` adds segments in a loop until the path has three levels, and
  `"two-component folder"` is listed under cases that each fail before the change.
- Rule: make the smallest change that solves the issue and add only focused tests.
- Failure: one nested folder already gives `/tmp/<name>/workspace` three levels. The loop
  matters only when the temp folder is `/`, which nobody reported and no test covers. The
  `/repos/group` case passes on the baseline because the depth rule is unchanged, so it
  cannot show that this work did anything.
- Smallest correction: create one nested folder and drop the `/repos/group` case.

**5. The plan names a function that does not exist (minor).**

- Claim: the file list and the reuse section say to reuse `formatAll` in `relaunchPane`.
- Rule: a plan must name the real code to change.
- Failure: `src/tmux.ts` has no `relaunchPane`, so the implementer must guess, and
  `launchAgent` is a plausible wrong choice. The two-operand reduction is in `restartPane`
  (line 2098).

### Claude (my own plan)

**6. The Ubuntu run is optional.**

- Claim: the Tests section asks for the Ubuntu run only "where Docker is available".
- Rule: as in finding 3, an Ubuntu-only failure must be checked where it happens.
- Failure: an implementer without Docker could finish having seen only tmux 3.7b, where
  neither the original bug nor the three later test problems appear.
- Smallest correction: require the run, as codex does, and treat a missing run as an open gap.

**7. The plan misses a weak spot in the "ancestor" trust case, as does codex's (minor).**

- Claim: both plans leave the existing trust cases unchanged.
- Rule: the "ancestor" case should fail if the check that excludes the home folder's
  ancestors is removed.
- Failure: with one nested folder under `/tmp`, that case's parent is `/tmp/<name>`, which has two
  levels. The depth rule rejects it first, so on Ubuntu the case passes even without the
  ancestor check. It still works on macOS. This weakness exists today and does not block
  the issue.
- Smallest correction: antigravity's `home` subfolder inside the workspace fixes it in one line.

### Scope and reuse

- No plan adds a file or a dependency, and none changes the trust rule, the hook slots, the
  private wheel table or the start and repair order.
- All three keep an owner's custom wheel binding and reuse the matched stock command as the
  fallback.
- Codex writes the nested conditions inline. Claude and antigravity share one small helper
  with the existing reduction in `restartPane`. Both approaches are sound.
- Antigravity's real-server check binds the 3.4 wheel text on a newer tmux. It overlaps the unit
  case, but it proves the translation with real input on a Mac, so it is worth keeping if the
  case stays within its 15 second limit.

## Conclusion

The product design is sound in all three plans, and the peers' formats work on tmux 3.4.

- **Codex:** needs the three test corrections in finding 1 and the operand check in finding 2.
- **Antigravity:** needs the corrections in finding 1 and a required Ubuntu run. It should also
  drop the extra loop and the `/repos/group` case, and name `restartPane`.
- **Claude:** already includes the three test corrections and the operand check. It should
  make the Ubuntu run mandatory and can adopt antigravity's one-line "ancestor" fix.

Checks I ran for this review: the three affected tmux cases on tmux 3.4 for each peer's
formats, with and without the test corrections; the drag case with only the first one and
two corrections applied; and the unmodified `test/tmux.test.ts` on macOS with tmux 3.7b.
The formats were my own build of each written plan, not a peer's implementation.
