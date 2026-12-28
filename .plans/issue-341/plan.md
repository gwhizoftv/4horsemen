# Plan for issue 341: Ubuntu specific issues

This revision keeps the selected design. It narrows the file map to three files, makes the
Ubuntu run required, and states exactly what the new unit case checks.

## Findings

I reproduced the issue on the baseline `b3a87072` in an Ubuntu 24.04 arm64 container
with tmux 3.4 and Node 26. The same seven cases fail: three in the tmux test file, three in
the install setup test file and one in the onboard test file. The four trust cases pass
there when `TMPDIR` is in the home folder.

### 1. tmux: a product bug on every tmux before 3.6

The tmux 3.6 changelog says it extended `&&` and `||` to any number of arguments and
added `!`. Direct checks agree:

| Format | 3.3a, 3.4 and 3.5a | 3.7b |
| --- | --- | --- |
| `#{&&:1,1,0}` | `1` | `0` |
| `#{!:0}` | empty | `1` |
| `#{&&:#{&&:1,1},0}` | `0` | `0` |

Before 3.6 everything after the first comma is one operand. Text such as `1,0` is not
empty or `0`, so it counts as true. This breaks two places in `src/tmux.ts`:

- **Clipboard permission (line 815).** The four-part condition becomes "this window is
  active". The `control` window then gets `COORD_COPY_TO_CLIPBOARD=1`, which the code
  exists to prevent. This is the test failure at line 3071. From the code, a Mac with tmux
  older than 3.6 would let `control` text reach the clipboard; I did not test that on a Mac.
  On Linux coord sets no clipboard command, so the wrong permission is recorded but nothing
  is copied.
- **Mouse wheel (lines 1781 and 1794).** coord translates the wheel for Antigravity only
  if the stock `WheelUpPane` binding matches the 3.7 text. tmux 3.3a, 3.4 and 3.5a have no
  `alternate_on` in that binding, so coord leaves the `root` table in place and the
  wheel opens tmux copy mode instead. This is the test failure at line 2796, for both the
  issue and manual cases. The translated condition also uses three operands and `!`, so
  accepting the older binding alone would not be enough.

### 2. Trust: the test folder is too shallow

`syncAgentTrust` shares trust with a parent folder only if it is at least three levels
deep. That is a deliberate safety rule. `/tmp/coord-product-x` has two levels, so the
parent is correctly not trusted, but the tests expect it to be. macOS temp folders are
deeper, which hid this. The product is right and the fixture needs to change.

### 3. Issue 340 has a different cause

Issue 340 concerns a browser tab. In a pane whose application does not use the mouse, a
plain drag becomes a tmux selection, which tmux clears on release. I saw this on both 3.4
and 3.7b. The page's **Copy selection** button reads only the xterm.js selection, and browser
links deliberately get no clipboard permission. When the application tracks the mouse
itself, tmux passes the drag through, which fits Grok behaving differently. So 340 does not
depend on the tmux version, and this change will not fix it. It stays open as separate work.

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Add one private helper beside the clipboard constants:
    `allOf(...tests)`, which reduces to nested two-operand `#{&&:a,b}` formats. Its comment
    states the pre-3.6 limit.
  - `sessionClipboardSyncOptions`: build `condition` with `allOf` from four tests: the window
    is active, it is an agent window, no unmarked pane has a pending selection, and the
    existing `eligible` check.
  - `configureAntigravityWheel`: accept either stock `WheelUpPane` test, the one with
    `alternate_on` (seen on 3.7b; the changelog dates that wheel change to 3.6) or the one
    without it (seen on 3.3a, 3.4 and 3.5a). Reuse the matched command unchanged as the
    fallback action, so each version keeps its own stock behavior. Build `translate` with
    `allOf`, and replace `#{!:x}` with `#{?x,,1}`.
  - `restartPane` (line 2119): call `allOf` in place of its identical inline reduction. The
    generated string does not change.
- `test/support/workspaceFixture.ts`
  - `makeTempDirectory`: return one `workspace` folder inside the `mkdtemp` folder. Cleanup
    still removes the outer folder, including when construction fails.
- `test/tmux.test.ts`
  - Add the unit case and the three real-drag corrections described under Tests.

No other file changes and no files are deleted.

## Exact file list to be created

None.

## Reuse and Scope

- The pairwise reduction already exists in `restartPane`, and its two-operand form already
  works on old tmux. The plan names it and uses it in three places.
- Reused as they are: `configureSessionOptions`, `sessionScrollOptions`, `noClipboard`, the
  private wheel table, the numbered hook slots and `scopedCopyCommand`.
- Repair needs no new code. `ensureSession` already rewrites hook slot 275 and the wheel
  table, so sessions started by an older coord are corrected on the next resume.
- Tests reuse `commandsIn`, `noopSleep`, `ok`, `roots` and the existing isolated tmux servers.
- An unrecognized or customized wheel binding still falls back to `root`, as today.
- Files that are run or read but not changed: `test/install.setup.test.ts`,
  `test/onboard.test.ts`, `test/support/installFixture.ts`, `src/agentTrust.ts` and
  `templates/xterm/client.js`.
- Out of scope: issue 340, the trust depth rule, a tmux version check, and CI on Ubuntu.

## Tests

1. **One new unit case in `test/tmux.test.ts`**, beside the other fake-runner cases and run
   once for each stock binding. It starts a session with Antigravity and needs no tmux
   server. It makes two separate checks:
   - **Conditions coord writes.** These are the five commands that can grant clipboard
     permission (four hooks and the first sync) and the two wheel translations. The case
     first confirms that all of them were generated. Each `&&` and `||` in them must
     have exactly two operands, and none may contain `#{!`.
   - **The stock command copied from the server.** The case checks that the wheel-up binding ends
     with the matched command, unchanged, for both versions. This text is left out of the
     operand check, because the 3.7 command itself has a three-operand `||`.

   This case matters because a developer on tmux 3.6 or later cannot see the bug through the
   real-server tests. The unmodified baseline passes the whole file on 3.7b.
2. **Existing real tmux cases in `test/tmux.test.ts`.** The two "attaches and recovers"
   cases need no edits. The "copies real drags" case needs three corrections, because old
   tmux reaches later steps for the first time once the bug is fixed:
   - Use `scopedCopyCommand(sink)` for `installedCopy`. tmux 3.4 adds a backslash before
     `$` in `show-options -v`, so reading the value and setting it again corrupts it. The
     later "nothing was copied" checks would then prove nothing.
   - Set `assume-paste-time` to 0 on the isolated test server only. The test sends a drag and
     `C-b l` in one burst on purpose, and 3.4 treats such fast keys as pasted text. The burst
     itself stays, so the race is still tested.
   - Keep drag presses at least 350 ms apart, waiting only for the time still needed. tmux
     reads a second press within 300 ms as a double click and copies something else.
3. **Existing trust cases** in the install setup and onboard test files need no edits. They
   fail before the fixture change and pass after it with `TMPDIR=/tmp` on Linux.

### Required runs

The implementer runs these in full:

| Where | Files | Temp folder |
| --- | --- | --- |
| Ubuntu 24.04 arm64 with its stock tmux 3.4 | tmux, install setup, onboard | `TMPDIR=/tmp` |
| macOS with its installed tmux | tmux, install setup, onboard | the normal one |

- tmux file: `node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/tmux.test.ts`
- Trust files: `node node_modules/vitest/vitest.mjs run --config vitest.system.config.ts test/install.setup.test.ts test/onboard.test.ts`
- Also `pnpm lint` and `pnpm typecheck`.

The Ubuntu run is not optional, because a Mac on tmux 3.6 or later shows neither the bug nor
the three later test problems. Record `tmux -V` for each run, and confirm that the two
"attaches and recovers" cases and the "copies real drags" case ran and were not skipped. If a
run is missing or a case is skipped, report it as an open gap, not as a pass.

### Prototype results

These come from scratch copies outside this clone, not from an implementation:

| Check | Ubuntu, tmux 3.4 | macOS, tmux 3.7b |
| --- | --- | --- |
| tmux file, baseline | 3 failed, 372 passed | 375 passed |
| tmux file, prototype | 377 passed, none skipped | 377 passed |
| New unit case, baseline source | 2 of 2 failed | not run |
| Install setup file under `/tmp` | 3 failed before, 18 passed after | not run |
| Onboard file under `/tmp` | 1 failed before, 16 passed after | not run |

I also put one fault at a time back into the fixed source: the four-operand clipboard
condition, a third wheel operand, `#{!:x}`, and a changed fallback. The unit case failed each
time. ESLint and both type checks passed on the prototype.

I ran the other test files that use the changed fixture on Ubuntu as well. Five failures
remained there, two in the hook sync file, one in the verify config file and two in the CLI
file. All five also occur on the unmodified baseline. The hook sync pair passes once the
container has a Git identity. I did not find the cause of the other three, and the issue
does not list them.

## Alternatives Rejected

- **Skip these cases on old tmux.** This would hide a real clipboard permission bug.
- **Require tmux 3.6.** Ubuntu 24.04 ships 3.4 and Debian 13 ships 3.5a. The nested form works
  on every version checked, so there is no reason to drop them.
- **Detect the tmux version and choose a format.** Two code paths for one condition, when a
  single form works everywhere.
- **Replace the stock binding whatever its text.** This would override an owner's own wheel
  binding, which coord promises to keep.
- **Use the 3.7 stock command as the fallback everywhere.** Its three-operand `||` is always true
  on old tmux, so the wheel would stop opening copy mode there.
- **Lower the trust depth to two levels.** This would let coord trust broad folders such as
  `/home/user` or `/srv/repos` in order to satisfy a test.
- **Set `TMPDIR` in the test configuration or in each trust case.** The first changes every
  suite and depends on the home folder. The second repeats one fact four times.

## Risks and Mitigations

- **The clipboard condition changes meaning on new tmux.** Nested and flat forms are
  equivalent there. The full real-drag case passes on 3.7b with the change.
- **Another old-tmux format slips into these conditions later.** The unit case fails on any
  machine, whatever its tmux version.
- **A tmux version has a third stock wheel text.** coord then keeps the `root` table, which is
  today's behavior and leaves the owner's keys alone.
- **The deeper fixture path affects other tests.** The fixture's users were run on Ubuntu
  under `/tmp` with no new failures. The required macOS run covers the trust files there.
- **The real-drag case gets slower.** Spacing the presses adds some waiting. The whole case
  takes about six seconds on 3.4, against a 15 second limit.

## Conclusion

The tmux failures expose a real bug: before tmux 3.6, coord's clipboard rule grants access
to the control window, and Antigravity's wheel is not translated. Writing conditions with two
operands and recognizing the older stock binding fixes both. The trust failures come from a
shallow test folder, and a one-place fixture change fixes all four. Three files change and
none are added. Issue 340 is a separate problem.

## Review Dispositions

### Required changes

The three ballots ask for the same three changes.

| Change | IDs | Disposition |
| --- | --- | --- |
| Limit the file map to three files | [ballot:antigravity#1] [ballot:claude#1] [ballot:codex#1] | Incorporated in both file-list sections. Other files are named in plain text or only in Reuse and Scope. I ran the coordinator's `extractApprovedPaths` on this plan, and it returns only `src/tmux.ts`, `test/support/workspaceFixture.ts` and `test/tmux.test.ts`. |
| Separate the operand check from the copied fallback | [ballot:antigravity#2] [ballot:claude#3] [ballot:codex#2] | Incorporated in Tests item 1. The operand check covers only conditions coord writes. The copied command is checked for exact preservation on both versions. |
| Require the Ubuntu run and report gaps | [ballot:antigravity#3] [ballot:claude#2] [ballot:codex#3] | Incorporated in Tests, under Required runs, with the environment, the cases that must run, and how to report a gap. The macOS run that [ballot:claude#2] also asks for is in the same table. |

### Review from codex, `7417782726a6e20d1f83abb54c7fb0fa515c6ba5`

- **Effective file maps:** incorporated, as above.
- **Clarify the format assertion:** incorporated in Tests item 1.
- **Clipboard test after repair, and synthetic input timing:** these findings are about the
  other two plans. This plan already had the corrections. I added codex's two points: the paste
  setting applies only to the isolated server, and the release and switch stay in one burst.
- **Fixture scope and helper reuse:** about antigravity's plan. This plan already uses one nested
  folder and names `restartPane`.

### Review from claude, `92775acee30a579964813136cd6b6b860397f746`

- **Finding 6, the Ubuntu run is optional:** incorporated under Required runs.
- **Finding 7, the "ancestor" trust case:** deferred. On Ubuntu the depth rule rejects that
  case's parent before the ancestor check is reached, so the case would not notice if the
  ancestor check were removed. The weakness is the same on the baseline and causes none of the
  seven failures. Fixing it means editing `test/install.setup.test.ts`, which all three
  ballots keep out of the file map. The boundary is that macOS temp folders are deep
  enough to exercise the check, and the required macOS run includes that file.
- **Findings 1 to 5:** about the other two plans. This plan already has the corrections that
  apply to it.

### Review from antigravity, `60e2e6bfe5dec281f706263df90ccb1646e27a4d`

- No blocking findings about this plan. Its findings on the other two plans ask for the drag
  corrections, the operand check and the `restartPane` name, which this plan already has.
- Its ballot's three changes are incorporated, as above.
