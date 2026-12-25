# Issue 306 implementation comparison

Pins compared:

- claude `aac0b3c6ff8dcaa94f90a23827514708ede48acd` (my own)
- codex `0700a04321ce0481571948691469cfbc049efa48`
- grok `57f8d4913cb81a2fa4301c2bba755b434b39d4a8`

## Comparison

### Result

I found no defect in any of the three. They implement the same plan with the same runtime behaviour, so any of them would
fix the issue. The differences are style and test placement.

| | claude | codex | grok |
| -- | -- | -- | -- |
| Setup module | reference | same logic, other names and comments | byte-identical to claude |
| Fast and system configs | reference | byte-identical | byte-identical |
| E2e config | reference | same entry, different key order | byte-identical |
| Location of the new test | own describe block at the end | first case in "declared verification" | after the suite partition case |
| Product files changed | the 5 approved | the 5 approved | the 5 approved |

### What I checked

I ran each pin's five files in its own disposable clone. The poisoned run set GIT_INDEX_FILE to the absolute path of a
copied index, as a path-limited commit does.

| Check | claude | codex | grok |
| -- | -- | -- | -- |
| `verify-config`, `pinValidation` and `mirror` tests, poisoned | 77 of 77 pass | 77 of 77 pass | 77 of 77 pass |
| Inherited index afterwards | unchanged | unchanged | unchanged |
| Lint of the changed test files; test typecheck | pass | pass | pass |
| New test with the setup module's deletion disabled | fails, as it should | fails, as it should | fails, as it should |

For the claude pin only, I also ran the full suites with a poisoned index before publishing readiness:

- Fast: 1010 of 1010 passed. E2e: 2 of 2 passed.
- System: 366 of 367 passed. One Terminal profiles case in `test/install.test.ts` hit its 15-second timeout while several
  suites ran at once. It then passed three reruns at about 11 seconds each.

I did not run the full suites for the codex and grok pins. The commit and push hooks ran no product checks on the claude
pin, because none are configured for this issue, so the coordinator's final check matters for whichever pin is chosen.

### Differences, all non-blocking

1. **codex, `test/support/isolateGitEnvironment.ts`.** The variable names are listed one per line, and the comment explains
   why an absolute index path defeats the fixture's working directory. This is slightly easier to read than the single long
   line in claude and grok.
2. **codex, `test/verify-config.test.ts:42`.** The case sits first in the "declared verification" block, although it tests
   fixture isolation. It resets the module cache before the rest of the file runs. The later cases still pass, so this is
   only a matter of placement.
3. **grok, `test/verify-config.test.ts:416`.** The case normalises `setupFiles` to an array before checking it. All three
   configs already use arrays, so those lines are unnecessary but harmless. The position beside the suite partition check
   is a good fit.
4. **claude, `test/verify-config.test.ts:721`.** The case has its own describe block for one test. This names the subject
   clearly, at the cost of a small wrapper.

### Scope and reuse

All three reuse `hermeticGitEnv`, the existing `setupFiles` mechanism, `makeProduct` and `git`. Each adds one justified file
and one focused test. None changes production code, hooks, dependencies, concurrency or verification requirements.

### Recommendation

I slightly prefer claude `aac0b3c6ff8dcaa94f90a23827514708ede48acd`, because its test is clearly separated and it is the pin
for which I have full-suite results. This is a weak preference for my own work between equivalent implementations. No
changes are required for any pin.
