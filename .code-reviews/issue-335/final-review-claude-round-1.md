Action: 3662f68a-c0aa-4007-af9f-715eb7cd432a
Round: 1
Input set hash: 75a7b36b9e7722b4314867fb50c8e220af57ac2e9c6cb2413e1e07b1141f0f68
Reviewed commit: 550c460c0c7c1a505bb4f7c0ae38d77cfa5a7202

## Findings

### uninstall-empty-workspace
Severity: blocking
Location: src/install.ts:971
Rule: Uninstall without a runtime wipe must still remove a nested workspace directory that is otherwise empty, as it did at the baseline and as the unchanged test at test/install.uninstall.test.ts:208-226 requires.
Failure: The uninstall claim taken at line 796 is a file in `<workspace>/coordinators/`, and it is released only after `uninstallClaimed` returns. At line 971 the directory therefore always contains `coordinators`, so the emptiness check is never true. The release then removes `coordinators` and leaves an empty workspace directory. I ran one script on scratch copies of both commits: install into a nested workspace, then uninstall. Afterwards the directory was gone at the baseline d25b4885 and still existed, empty, at the reviewed commit. The existing test asserts `existsSync(nested)` is false after the same steps, so by reading it will fail; I did not run that test file. The smallest correction is to repeat the empty-directory removal after the claim is released, or to ignore the claim directory in this check.

### claim-depends-on-locale
Severity: blocking
Location: src/coordinatorRunner.ts:18
Rule: A live coordinator's claim must be recognized by every caller, and nobody may remove another process's live record.
Failure: Liveness compares the saved `ps -o command=` text with new `ps` output, but `ps` inherits each caller's locale. On macOS a path containing `é` prints as UTF-8 under en_US.UTF-8 and as `M-CM-)` under LC_ALL=C or with no locale set. The coordinator's command line contains the coord entry path and the runtime path, so any non-ASCII directory triggers this when callers' locales differ, such as Terminal and an SSH session or a scheduled job. I ran the real module with a runtime under a directory named `josé`. A coordinator claimed under en_US.UTF-8. A `wipe` claim under LC_ALL=C then saw no runner, deleted the live record at line 86 and became owner while the coordinator was still running. With both in the same locale it was refused correctly. So wipe or uninstall can delete state under a live coordinator, detach skips its graceful stop, and `coord N` can no longer join. Smallest test: claim with one locale, then claim from a child process with LC_ALL=C and expect Occupied. Running `ps` with a fixed LC_ALL fixes it.

### opener-keeps-command-alive
Severity: minor
Location: src/xtermOwnerUi.ts:231
Rule: A browser opener that stays in the foreground must not hold the coord command open or disable Ctrl-C.
Failure: The baseline called `child.unref()`; this change removed it, and `main.ts` ends by setting `process.exitCode`. With an opener that ran for 5 seconds, the process ended at once with `unref` restored and after 5 seconds without it. `xdg-open` can stay in the foreground on Linux desktops where it starts the browser directly, so `coord attach` or `coord manual` would then hang until the browser closes. `coord remote` also awaits the opener at src/remote.ts:98 without its abort signal. With a 12-second opener, Ctrl-C at 2 seconds had no effect until 12 seconds, and the tunnel message and reconnect loop did not start before then. macOS `open` returns promptly, so the Mac path is not affected.

### detach-interrupts-clone-cleanup
Severity: minor
Location: src/cli.ts:2148
Rule: Detach may stop a coordinator only between steps, and must not report success after interrupting a clone change.
Failure: `runForeground` closes the interactive session at line 1382, which removes the SIGTERM handler (src/interactive.ts:273), before `detachCompletedIssue` cleans the clones at line 1388. If `coord detach N` runs during that cleanup, SIGTERM has its default action and kills the coordinator at once, possibly between the reset and the clean of a clone. Detach then sees the process gone, closes everything and returns 0. The exit line is never written to the log, so the waiting caller loses the result code. Running `coord N` again repeats the cleanup, which is why this is minor. This is from reading the code; I did not reproduce it.

### slow-shell-blocks-hosting
Severity: minor
Location: src/tmux.ts:1437
Rule: A control window that coord has just created must accept the coordinator even if the owner's shell startup file is still running.
Failure: The idle test samples the pane once and accepts only a shell name. While a startup file runs a foreground command, tmux reports that command instead. On an isolated tmux server with a `.zshrc` that runs `sleep 4`, `hostConsole` failed immediately and again after 1.3 seconds with "Cannot host coordinator in coord-42:control (sleep)", then worked once the shell was ready. A new issue has by then already launched its agents, so `coord N` or `coord remote` exits with an error although nothing is wrong. A retry works. Waiting briefly for an idle shell in a window coord created would avoid it.

### repeated-reconnect-message
Severity: minor
Location: src/remote.ts:103
Rule: One lost connection should be reported once, as the replaced script did with its `lost` flag.
Failure: The message is printed on every pass of the loop. With a fake ssh that stayed down, "Lost the connection to srv. Reconnecting." appeared at 3, 6, 9 and 12 seconds. A desktop offline for an hour fills the terminal with hundreds of identical lines.

## Verdict

Outcome: blockers found
Two defects block. Uninstall no longer removes an otherwise empty nested workspace, which an unchanged existing test requires. The coordinator claim can be deleted while its owner is alive when callers use different locales and a path is not ASCII, which breaks the single-coordinator guarantee. Both have small fixes. The four minor findings do not block. The rest of the change follows the plan on reading: hosting in the control window, handover, the bounded log, the finished page, page takeover and the strict one-time link. I ran only the small checks described above, on macOS with tmux 3.7b. I did not run the implementation's test files, and the Mac-to-Ubuntu path and tmux 3.4 remain unchecked.
