# Implementation comparison for issue 341

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `8857d3feac6ec0d6f038bae0fd7a5e350877bbdd` | 4 | 3 | 4 | 3 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| codex | `55d3a53b3ec3b874ed9ecf964c0190d267869bff` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| antigravity | `b496e537c92e4d97aee42502eb232b2e6c2b866c` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |

Judged against issue #341 and the bound plan:

- selected-plan from claude: `43fa2a7a45a006ddccece2f8c3835407d26cb4f7`

One of these implementations is mine. I applied the same questions and the same checks to all three.

### The product change is the same in all three

I wrote one check and ran it unchanged against the baseline and each pin. It did not use any
implementation's tests.

- **Generated commands.** With a fake runner, I recorded every tmux command sent by a session start
  and a pane restart, once for each stock wheel binding. The three pins produced identical
  commands. The baseline's were different.
- **Real sessions on tmux 3.4 (Ubuntu 24.04) and 3.7b (macOS).** All three pins gave the same
  results on both versions:

| Behavior | Baseline on 3.4 | All three pins, 3.4 and 3.7b |
| --- | --- | --- |
| Old clipboard permission on a link showing `control` | kept | removed |
| Antigravity wheel table | `root` | coord's private table |
| Wheel up and down on the alternate screen | nothing sent | Up and Down sent |
| Wheel up on the normal screen | opens copy mode | opens copy mode |
| Drag in an agent window | copied | copied |
| Owner's own wheel binding on repair | kept | kept |

The fixture change is also equivalent. Each adds one `workspace` folder inside the temporary
folder, inside the protected block, and cleanup still removes the outer folder. The ratings
therefore differ only for the tests, their size and the recorded evidence.

### Notes

- claude / Correctness / observed: src/tmux.ts:818
  Finding: Strength. The clipboard condition holds only when all four tests hold on every tmux
  version, and the old permission on a `control` link is removed on tmux 3.4 and 3.7b.
- claude / Coverage / observed: requirement the approved plan says to record the tmux version of each run and confirm that the real-server cases ran
  Finding: A reader of the pinned work must be able to see the required Ubuntu and macOS runs.
  Neither the commit message nor any file at this pin mentions them, so a reviewer cannot tell
  that they were done. I ran them before committing and reported them only to the owner.
- claude / Test quality / observed: test/tmux.test.ts:933
  Finding: A bad condition must make the unit case fail. The loop that counts operands stops only
  when the braces balance and never checks for the end of the text. I gave the same condition
  with a missing closing brace to each implementation's counting logic. This one was still
  running after 3 seconds, while the other two reported a failure at once. Such a mistake would
  hang the test run instead of naming the fault.
- claude / Test quality / risk: test/tmux.test.ts:3080
  Finding: Two presses must reach tmux more than 300 ms apart. The clock starts before the drag is
  sent, so a slow send uses up the 50 ms margin. On a busy machine a first send delayed by more
  than 50 ms, followed by a fast one, could still count as a double click and make the real-drag
  case fail at random. The other two start the clock after the send returns.
- codex / Correctness / observed: src/tmux.ts:818
  Finding: Strength. It generates the same commands as the other two pins, and the baseline
  failures on tmux 3.4 are gone.
- codex / Coverage / observed: requirement the approved plan says to record the tmux version of each run and confirm that the real-server cases ran
  Finding: Strength. The commit message lists both platforms, tmux versions, temp folder and test
  counts, and says that the two recovery cases and the seven-agent drag ran on both.
- codex / Test quality / observed: test/tmux.test.ts:839
  Finding: Strength. It requires the four hooks and the first sync by name, checks each generated
  condition for two operands and no `!`, and compares the copied stock command separately. It
  fails cleanly on unbalanced braces. The drag clock starts after the send and cannot
  be moved by a system clock change.
- antigravity / Correctness / observed: src/tmux.ts:817
  Finding: Strength. It generates the same commands as the other two pins, and the baseline
  failures on tmux 3.4 are gone.
- antigravity / Test quality / observed: test/tmux.test.ts:909
  Finding: Strength. It covers the same conditions, reports unbalanced braces clearly, and is the
  only unit case that also checks that an owner's other root binding is copied to the
  private table.
- antigravity / Simplicity / observed: test/tmux.test.ts:909
  Finding: Added coverage should be as small as the behavior needs. The unit case is about 86
  lines, roughly twice the size of the other two, for the same main guarantees. It contains a
  hand-written format parser with nested scanning loops and long patterns that match whole
  binding lines, so a harmless wording change in a generated binding means editing several of them.

### Scope and reuse

All three change only the three approved files, add no file or dependency, and leave the trust
rule, hook slots, start order and repair order alone. Each adds one private helper and uses it for
the existing reduction in `restartPane`. All three include the same corrections to the
real-drag case: the copy command is no longer read back, paste detection is off on the isolated
server only, and presses are spaced out. All keep the release and the window switch in one burst.
Issue 340 is left as separate work in each.

### Limits of this comparison

I did not run any implementation's test files for this comparison, including mine. The
coordinator lists no recorded results for these pins, so I treat that evidence as missing, not as
a pass. The test runs that codex and antigravity describe are their own reports. The random
failure described for claude's drag spacing is an inference from the code; I have not seen it
happen.
