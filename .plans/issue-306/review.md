# Review of the issue 306 plans

Reviewed pins:

- codex `808f5e3b81e19139d046662b98df7dfcb43e84e1`
- grok `acbd1a8c4273bc9162a5e24b1503d097e1ae8722`
- claude `fec2bb9459263df03aff2205afd5da777c4d634c` (my own)

All three find the same cause, keep production code and hooks unchanged, and leave `inspectStagedChanges` reading the real
index. They differ in where the scrub happens. Experiments cited below ran in a disposable clone with `GIT_INDEX_FILE`
set to the absolute path of a copied index.

## Findings

### 1. Claude and Codex: no planned test proves that the setup file performs the scrub (change required)

- **Claim.** Claude, Tests: the case checks the config entries, then calls `isolateGitEnvironment()` directly. Codex,
  Tests: the case exercises `git` and `tryGit`, which clean their own copies, and a second check requires the setup entry
  in every suite.
- **Rule.** The regression test must fail when the mechanism that fixes the issue stops working. In both plans that
  mechanism is the setup file's effect when Vitest evaluates it.
- **Failure.** Remove the call at the end of the setup file. The config entry and the function still exist, so the test
  passes in an ordinary run while direct Git calls leak again under `git commit --only`. I confirmed this for Claude's
  test: it passed with the call removed. Codex's planned tests have the same gap by reading. Its manual poisoned-index
  commands would catch the fault once, but they are not kept as a regression test.
- **Smallest correction.** After setting the three variables, call `vi.resetModules()` and `await import(...)` the setup
  module, then build the fixture with raw or shared Git. For Codex, the check must use a raw Git call, because its helpers
  would hide the fault. In Claude's prototype this version failed with the call removed and passed with it present.

### 2. Codex: a new static variable list duplicates `hermeticGitEnv` (change recommended)

- **Claim.** Reuse and Scope, items 1 and 3: define a static list in the fixture, because applying `hermeticGitEnv`
  "across the worker would change unrelated tests".
- **Rule.** Reuse an existing helper unless it demonstrably does not fit. `src/mirror.ts` and `src/pinValidation.ts`
  already hold two copies of this list.
- **Failure.** A redirector added later to the production list would not reach the test list, so fixtures would inherit a
  variable production already rejects. The stated reason did not hold in practice: using `hermeticGitEnv` only to choose
  which keys to delete passed all 1009 fast, 367 system and 2 e2e tests with an inherited index. That approach does not
  set `GIT_TERMINAL_PROMPT`.
- **Smallest correction.** Derive the deletions from `hermeticGitEnv`. If ambient identity must be preserved, name the
  test that needs it.

### 3. Codex: the helper refactor is a second layer that the fix does not need (non-blocking)

- **Claim.** Reuse and Scope, item 2: factor `git` and `tryGit` around a cleaning factory and reroute the bare init in
  `makeProduct`, in addition to the setup file.
- **Rule.** Make the smallest change that fully solves the issue.
- **Failure.** Once the worker environment is clean, these helpers already inherit a clean environment. The extra layer
  matters only when a test sets a redirector after setup and then calls a shared helper. The plan names no existing test
  that does so, and the layer creates the masking described in finding 1.
- **Smallest correction.** Drop item 2. It is defensible as the literal location the issue recommends, so I would not
  block on it.

### 4. Grok: isolation at each call site leaves the next direct call exposed (change required)

- **Claim.** File list and Risks: pass `fixtureGitEnv()` at every current Git call and copied child environment across
  16 existing files under `test/`. A search plus one-time poisoned commands show that the list is complete.
- **Rule.** The fix should benefit every test automatically, as the issue asks, and stay fixed without each author
  remembering a convention.
- **Failure.** A later test calls `execFileSync("git", ["init", "-q", dir])`, as many do today. It passes review and an
  ordinary staged commit, then fails for the next agent that uses `git commit --only`. The planned regression case covers
  only `makeProduct` and `git`, so nothing in the suite detects the new call.
- **Smallest correction.** Scrub once in a setup file loaded by all three suite configs. The per-file edits then become
  unnecessary.

For fairness, I tested the plan's coverage claims, and they appear sound for an inherited index:

- With only the shared helper isolated, the files it leaves unchanged passed. The one failure in that run was the
  `verify-config` inspector case that the plan handles explicitly.
- With its call-site edits emulated in eleven more files, those files passed. My emulation did not cover `install.test.ts`,
  whose one failure came through `shimEnv`, which the plan does list. I did not test `agentLanguage` or `integration`.

The objection is to durability and diff size, not to a missed current call.

### 5. Grok: the reason given for rejecting setup files is incorrect (change required with finding 4)

- **Claim.** Alternatives Rejected: a setup scrub would change the environment seen by production hook inspectors and by
  tests that set those variables on purpose.
- **Rule.** An alternative must be rejected for a failure that actually occurs.
- **Failure.** Setup runs before the test file loads, so later deliberate assignments survive. The `mirror`,
  `shellGuard` and `ballotPublication` suites passed under a setup scrub. It changes only the Vitest worker; the real hook
  runs in the outer process and still sees Git's index. The plan itself removes the same variables from `process.env`
  around the inspector calls in `test/verify-config.test.ts`, so rejecting the simpler option adds a save-and-restore
  block that a setup scrub makes unnecessary.
- **Smallest correction.** Adopt the setup file and drop that block.

### Scope, reuse and new files

| Plan | Existing files changed | New files | Reuse | Tests |
| -- | -- | -- | -- | -- |
| Claude | 4 | 1, justified | `hermeticGitEnv`, `setupFiles`, `makeProduct` | one focused case, needs finding 1 |
| Codex | 5 | 1, justified | `setupFiles`, fixtures; duplicates the variable list | one case plus one extended check, needs finding 1 |
| Grok | 16 | none besides the plan | `hermeticGitEnv`, fixtures | one focused case, helper only |

None of the plans adds a dependency or changes production behaviour.

## Conclusion

Use the setup-file approach shared by Claude and Codex. I recommend Claude's plan as the base, because it is the smallest
and reuses `hermeticGitEnv`, provided its regression test is corrected as in finding 1. Codex's plan is also sound with
findings 1 and 2 addressed. Grok's plan would probably fix today's failures, but it should not be selected as written: it
needs a much larger diff and does not protect tests added later.
