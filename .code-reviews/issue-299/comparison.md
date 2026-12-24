# Issue 299 implementation comparison

## Comparison

Reviewer: claude. One of the five implementations is mine.

| Agent | Pin | Result |
| --- | --- | --- |
| codex | `61b2bd7597bb51ce66d9253c54ec011dd1080c75` | **Recommended.** Valid templates, and the only one that handles Terminal naming imports after the file. One small fix. |
| antigravity | `610a2be7e4ff932ccde8db7978c226243eb09df5` | Valid templates. Custom names likely fail. Largest module (461 lines). |
| claude | `28174034d8353205c2d6388d4c6b9616b8c5248d` | Valid templates, smallest module (226 lines). Custom names likely fail. |
| muse | `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` | Blocking: every profile decodes to black text on a black background. |
| grok | `44bf69a55b85d182faf400420c135bce5e7e0923` | Blocking: no profile color can be decoded. |

### Evidence and limits

- I decoded all 35 templates with macOS `NSKeyedUnarchiver`, and each agent's Codex 1
  again with the secure `unarchivedObjectOfClass` API. Both agree.
- I compiled the import scripts of the four peers with `osacompile`; all compile. I ran none of them.
- I read every module, the wiring diffs and most of the added tests. I did not run the
  peers' test suites, and I found no recorded results for them in the bound inputs.
- I imported nothing into Terminal. Statements about live imports are marked as such.
- All five change the same approved product files and add no dependency.

### Findings

1. **grok, `templates/terminal-profiles/Codex 1.terminal:5` and `:72`, and the same keys in
   all seven files.** Rule: a bundled color must be an archive macOS can decode, because
   the owner requires a different color per profile. `NSRGB` is stored as a string, not
   data. Decoding fails with "value for key (NSRGB) is not a blob of bytes"; the secure
   API returns nil. The intended colors therefore cannot be loaded. The test at
   `test/install.test.ts:1764` passes because it reads the string with a regular
   expression. Smallest test: decode each color with `NSKeyedUnarchiver` on macOS.

2. **muse, `templates/terminal-profiles/Codex 1.terminal:5` and `:92`, and the same keys in
   all seven files.** Rule: colors must be distinct and text readable. The archives use
   `NSRed`, `NSGreen` and `NSBlue`, which the decoder ignores. Background, text and bold
   text all decode to `0 0 0 1`, so all seven profiles are identical and unreadable:
   black on black. The test at `test/install.test.ts:1966` reads those ignored keys, so
   it passes. Same smallest test as finding 1.

3. **claude `src/terminalProfiles.ts:173`, antigravity `:430`, grok `:251`, muse `:258`.**
   Rule (plan, "Real macOS check"): a missing custom name imports under its exact name.
   All four write the renamed copy as `profile.terminal` and rely on the plist `name`.
   Codex reports that Terminal names an import after its file (`src/terminalProfiles.ts:35`,
   `docs/setup-workspace.md:609`). If so, a custom name such as `Night Shift` arrives as
   `profile`: the script waits 5 seconds, reports the name missing, stops the remaining
   imports, and leaves a stray `profile` and its window behind. Each rerun repeats this.
   I did not verify the naming behavior myself. Apple's guide does not describe it. The
   owner's Terminal now has a correctly named `Coord 299 Codex Check` profile, which fits
   Codex having tested its rename step live, but I cannot confirm its origin. Bundled names
   are unaffected, because their filenames match. Smallest check: import a file whose
   filename and `name` differ, with the owner's approval.

4. **muse, `src/setupWorkspace.ts:231`.** Rule (plan, Design): a saved `Basic` migrates only
   for grok, muse and opencode. The check uses `agentSeat(agent)`, which maps `cursor` to
   `grok`. An owner who chose `Basic` for Cursor loses it on reinstall and gets `Cursor 1`.
   Smallest test: reinstall with a saved cursor `Basic` and expect `Basic`, as Codex tests.

5. **muse, `src/terminalProfiles.ts:156`.** Rule: an unreadable profile list means import
   nothing and stay silent in doctor. Any `plutil` failure or timeout returns an empty
   set, so doctor reports every non-stock profile missing and install tries to import them all.
   Smallest test: a fake `plutil` that fails with another message must give null.

6. **grok, `src/terminalProfiles.ts:312-332`; muse, `:298-324`.** Rule: a profile problem must
   never fail setup. Creating the temporary copy is not caught, only cleaned up. A full
   or unwritable temporary directory makes `install()` throw after the config is written,
   and onboarding never records the workspace. Smallest test: a custom name with an
   unwritable `TMPDIR` must still exit 0.

7. **grok, `src/terminalProfiles.ts:122` and `:155-168`.** Rule (plan, test 5): the tested
   window rule is the one the import uses. The live script has its own copy of the rule
   and never calls `chooseImportWindow`, so a regression that closes the wrong window
   would pass the test. The other four share one handler.

8. **codex, `src/terminalProfiles.ts:110`.** Rule: a readable profile list must not be reported
   as unreadable. The child processes use Node's default 1 MiB output limit. Terminal
   preferences embed fonts and images; the owner's export is already about 270 KB. Past
   1 MiB, every install warns and imports nothing. Fix: set `maxBuffer`, as the others do.

### Scope, reuse and coverage

- **codex** (229 lines, about 220 added test lines): the rename step adds script
  complexity, but finding 3 justifies it. If an import is interrupted, `Coord Temporary
  Import` can remain and block the next custom name; the script reports this and the docs
  explain it. With `--no-terminal-profiles`, onboarding also skips the doctor check.
- **claude** (226 lines, about 193 added test lines): the smallest change, with one shared
  handler and one catch around the whole step. It has finding 3.
- **antigravity** (461 lines, about 399 added test lines): sound behavior apart from
  finding 3, but it hard-codes the stock profile list on top of reading it, and adds a
  separate doctor message formatter. That is more than the issue needs.
- **grok** (337 lines, about 334 added test lines) and **muse** (327 lines, about 424 added
  test lines): both add more tests than codex or claude, yet neither decodes a color the
  way macOS does.

The codex, claude and antigravity templates decode to the same seven backgrounds, all
with white text, SF Mono 18pt and 80x70. They are equally good, so the choice between
them rests on the import code.

### Recommendation

Select codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75`, with finding 8 fixed. I prefer it to my
own because mine probably fails for custom names, which the plan requires. If a live
check shows Terminal does use the plist `name`, finding 3 falls away and claude
`28174034d8353205c2d6388d4c6b9616b8c5248d` becomes the simpler choice.

Whichever is selected, the plan's real macOS check still needs recorded results: exact
names, window closing, unchanged default and startup profiles, a repeat run, persistence
after relaunch, and two attached tmux windows.
