# Plan for issue 341: Ubuntu specific issues

## Findings

I reproduced the issue on the baseline `b3a87072` in an Ubuntu 24.04 arm64 container
with tmux 3.4 and Node 26. The same seven cases fail: three in `test/tmux.test.ts`,
three in `test/install.setup.test.ts` and one in `test/onboard.test.ts`. The four trust
cases pass there when `TMPDIR` is in the home folder.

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
  exists to prevent. This is the failure at `test/tmux.test.ts:3071`. From the code, a Mac
  with tmux older than 3.6 would let `control` text reach the clipboard; I did not test that
  on a Mac. On Linux coord sets no clipboard command, so the wrong permission is recorded
  but nothing is copied.
- **Mouse wheel (lines 1781 and 1794).** coord translates the wheel for Antigravity only
  if the stock `WheelUpPane` binding matches the 3.7 text. tmux 3.3a, 3.4 and 3.5a have no
  `alternate_on` in that binding, so coord leaves the `root` table in place and the
  wheel opens tmux copy mode instead. This is the failure at line 2796, for both the issue
  and manual cases. The translated condition also uses three operands and `!`, so
  accepting the older binding alone would not be enough.

### 2. Trust: the test folder is too shallow

`syncAgentTrust` shares trust with a parent folder only if it is at least three levels
deep. That is a deliberate safety rule. `/tmp/coord-product-x` has two levels, so the
parent is correctly not trusted, but the tests expect it to be. macOS temp folders are
deeper, which hid this. The product is right and the fixture needs to change.

### 3. Issue 340 has a different cause

Issue 340 concerns a browser tab. In a pane whose application does not use the mouse, a
plain drag becomes a tmux selection, which tmux clears on release. I saw this on both 3.4
and 3.7b. The page's **Copy selection** button reads only the xterm.js selection
(`templates/xterm/client.js:61`), and browser links deliberately get no clipboard
permission (`noClipboard`). When the application tracks the mouse itself, tmux passes the
drag through, which fits Grok behaving differently. So 340 does not depend on the tmux
version, and this change will not fix it. It stays open as separate work.

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Add one private helper beside the clipboard constants:
    `allOf(...tests)`, which reduces to nested two-operand `#{&&:a,b}` formats. Its comment
    states the pre-3.6 limit.
  - `sessionClipboardSyncOptions`: build `condition` with
    `allOf("#{window_active}", agent, pending is empty, eligible)`.
  - `configureAntigravityWheel`: accept either stock `WheelUpPane` test, the one with
    `alternate_on` (seen on 3.7b; the changelog dates that wheel change to 3.6) or the one
    without it (seen on 3.3a, 3.4 and 3.5a). Reuse the matched text as the
    fallback action, so each version keeps its own stock behavior. Build `translate` with
    `allOf`, and replace `#{!:x}` with `#{?x,,1}`.
  - `restartPane` (line 2119): call `allOf` in place of its identical inline reduction. The
    generated string does not change.
- `test/support/workspaceFixture.ts`
  - `makeTempDirectory`: return a `workspace` folder inside the `mkdtemp` folder. Cleanup
    still removes the outer folder.
- `test/tmux.test.ts`
  - Add the unit case and the three real-drag corrections described under Tests.

No files are deleted.

## Exact file list to be created

None.

## Reuse and Scope

- The pairwise reduction already exists in the restart check, and its two-operand form
  already works on old tmux. The plan names it and uses it in three places.
- Reused as they are: `configureSessionOptions`, `sessionScrollOptions`, `noClipboard`, the
  private wheel table, the numbered hook slots and `scopedCopyCommand`.
- Repair needs no new code. `ensureSession` already rewrites hook slot 275 and the wheel
  table, so sessions started by an older coord are corrected on the next resume.
- Tests reuse `commandsIn`-style fake runners, `noopSleep`, `ok`, `roots` and the existing
  isolated tmux servers. No new test file or fixture is needed.
- An unrecognized or customized wheel binding still falls back to `root`, as today.
- Out of scope: issue 340, the trust depth rule, a tmux version check, and CI on Ubuntu.

## Tests

All cases join existing files.

1. **New unit case in `test/tmux.test.ts`**, beside the other fake-runner cases and run for
   both stock bindings. It starts a session with Antigravity and checks that the wheel is
   translated, that no generated format contains `#{!:`, and that every `&&` and `||` that
   coord writes has exactly two operands. It needs no tmux server. This matters because a
   developer on tmux 3.6 or later cannot see this bug through the real-server tests.
2. **Existing real tmux cases in `test/tmux.test.ts`.** The two "attaches and recovers"
   cases need no edits. The "copies real drags" case needs three corrections, because old
   tmux reaches later steps for the first time once the bug is fixed:
   - Use `scopedCopyCommand(sink)` for `installedCopy`. tmux 3.4 adds a backslash before
     `$` in `show-options -v`, so reading the value and setting it again corrupts it. The
     later "nothing was copied" checks would then prove nothing.
   - Set `assume-paste-time` to 0 on the test server. The test sends a drag and `C-b l` in
     one burst on purpose, and 3.4 treats such fast keys as pasted text.
   - Keep drag presses at least 350 ms apart, waiting only for the time still needed. tmux
     reads a second press within 300 ms as a double click and copies a second word.
3. **Existing trust cases** in `test/install.setup.test.ts` and `test/onboard.test.ts` need
   no edits. They fail before the fixture change and pass after it with `TMPDIR=/tmp` on
   Linux.

Prototype results, from scratch copies outside this clone:

| Check | Ubuntu, tmux 3.4 | macOS, tmux 3.7b |
| --- | --- | --- |
| `test/tmux.test.ts`, baseline | 3 failed, 372 passed | not run |
| `test/tmux.test.ts`, prototype | 377 passed | 377 passed |
| New unit case on baseline source | 2 of 2 failed | not run |
| `test/install.setup.test.ts` under `/tmp` | 3 failed before, 18 passed after | not run |
| `test/onboard.test.ts` under `/tmp` | 1 failed before, 16 passed after | not run |

ESLint and both type checks passed on the prototype's `src/tmux.ts` and
`test/tmux.test.ts`. I also ran the other test files that use the changed fixture on Ubuntu.
The remaining failures there, two in `test/hookSync.test.ts`, one in
`test/verify-config.test.ts` and two in `test/cli.test.ts`, also occur on the unmodified
baseline. The `hookSync` pair passes once the container has a Git identity. I did not find
the cause of the other three, and the issue does not list them.

The implementer runs, in their own clone:

- `node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/tmux.test.ts`
- `pnpm lint` and `pnpm typecheck`
- `node node_modules/vitest/vitest.mjs run --config vitest.system.config.ts test/install.setup.test.ts test/onboard.test.ts`,
  because the shared fixture changes under them

Where Docker is available, also run the three files on Ubuntu 24.04 with `TMPDIR=/tmp`.
If it is not, report that check as not run.

## Alternatives Rejected

- **Skip these cases on old tmux.** This would hide a real clipboard permission bug.
- **Require tmux 3.6.** Ubuntu 24.04 ships 3.4 and Debian 13 ships 3.5a. The nested form works
  on every version checked, so there is no reason to drop them.
- **Detect the tmux version and choose a format.** Two code paths for one condition, when a
  single form works everywhere.
- **Replace the stock binding whatever its text.** This would override an owner's own wheel
  binding, which coord promises to keep.
- **Lower the trust depth to two levels.** This would let coord trust broad folders such as
  `/home/user` or `/srv/repos` in order to satisfy a test.
- **Set `TMPDIR` in the test configuration or in each trust case.** The first changes every
  suite and depends on the home folder. The second repeats one fact four times.

## Risks and Mitigations

- **The clipboard condition changes meaning on new tmux.** Nested and flat forms are
  equivalent there. The full real-drag case passes on 3.7b with the change.
- **Another old-tmux format slips in later.** The unit case counts operands in everything a
  session start generates, on any machine.
- **A tmux version has a third stock wheel text.** coord then keeps the `root` table, which is
  today's behavior and leaves the owner's keys alone.
- **The deeper fixture path affects other tests.** The fixture's users were run on Ubuntu
  under `/tmp` with no new failures. The macOS run is assigned above.
- **The real-drag case gets slower.** Spacing the presses adds some waiting. The whole case
  takes about six seconds on 3.4, against a 15 second limit.

## Conclusion

The tmux failures expose a real bug: before tmux 3.6, coord's clipboard rule grants access
to the control window, and Antigravity's wheel is not translated. Writing conditions with two
operands and recognizing the older stock binding fixes both. The trust failures come from a
shallow test folder, and a one-place fixture change fixes all four. Three files change and
none are added. Issue 340 is a separate problem.
