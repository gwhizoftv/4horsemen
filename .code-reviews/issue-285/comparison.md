# Issue 285 implementation comparison

Pins compared:

- claude: `dfbb1e6f7f0df17cd8f43c732691a0bc8ef59d07`
- codex: `3375d8a5d5eab8512ec4bece2dad16a0b8a8dc69`

I wrote the claude implementation.

## Comparison

Both implement the selected plan with nearly the same structure: one shell
function that offers Homebrew, up to three separate prompts, answers read only
from the terminal, a recheck after installation, a pnpm 12 gate, and no ready
line while `gh` or tmux is missing. Each has one confirmed defect with a small fix.

### Claude, `dfbb1e6f7f0df17cd8f43c732691a0bc8ef59d07`

**A1 (should fix). `scripts/bootstrap.sh:173`: `pnpm --version` inherits stdin.**
- Rule: under `curl | sh`, no added child process may read stdin, because stdin
  is the rest of the script.
- Failure: with a pnpm that reads stdin during `--version`, the shell runs out of
  script. I reproduced this with a fake pnpm: bootstrap **exited 0 with nothing
  built and no error or ready line**. I have not seen a real pnpm do this; a
  wrapper or shim would be the likely trigger. The later `pnpm install` and
  `pnpm build` calls inherit stdin too, but that predates this issue in both pins.
- Test: in the piped consent case, make the fake pnpm run `cat >/dev/null` for
  `--version`, and expect `dist/main.js`. Fix: add `</dev/null`, as codex does.

**A2 (minor). `test/bootstrap.test.ts:129`: the successful `COORD_NODE` override is no longer tested here.**
- Rule: extending a case should keep its existing coverage.
- Failure: the first run now uses nvm discovery instead of the override, so a
  bootstrap change that broke valid overrides would pass this file. Codex keeps
  the override run and adds discovery as a second run.

### Codex, `3375d8a5d5eab8512ec4bece2dad16a0b8a8dc69`

**B1 (should fix). `scripts/bootstrap.sh:151`: the selector's stderr is merged into the Node path.**
- Rule: on success, only the selector's stdout is the executable path.
- Failure: if anything writes to stderr while the selector succeeds, the text
  becomes part of `coord_node_bin`, and the PATH entry built at line 168 is
  invalid. I reproduced this with a selector that emits a locale warning, Node 24
  on PATH and Node 26 under nvm: bootstrap **installed and built with Node 24** and
  reported ready. A realistic trigger is a host where `sh` is a recent bash and
  `LC_ALL` names an uninstalled locale; Homebrew's bash printed that warning here.
  The macOS `/bin/sh` did not.
- Test: add a stderr line to the fixture's selector and set `EXPECT_NODE` to the
  nvm version. Fix: capture stdout alone, and collect the diagnostic only on failure.

**B2 (minor). `scripts/bootstrap.sh:160`: the Node warning is printed before checking for Homebrew.**
- Rule: messages should describe an action that is available.
- Failure: on a host without Homebrew, the owner reads that Homebrew may change
  their Node, followed by "Homebrew unavailable".

**B3 (minor). `test/bootstrap.test.ts:180`: only a missing selector is tested.**
- Rule: the selected plan asks for a missing or non-executable selector.
- Failure: dropping the `-x` check at line 150 would pass this suite.

### Other differences

| Area | claude | codex |
| --- | --- | --- |
| Final message with tools missing | stdout; gives Homebrew or manual advice to suit the host | stderr; always mentions both |
| Test delivery | every run is piped, like `curl \| sh` | one piped run; the others use a file with `yes` on stdin, which shows stdin is never taken as consent |
| Test environment | inherits the host environment, with an isolated PATH | clean environment and isolated PATH, so more hermetic |
| Host tools in tests | found on the host PATH | fixed `/usr/bin` and `/bin` paths, like the existing wrapper tests |
| Docs | separate "Missing tools" section after the bootstrap details | similar section placed earlier; also rewords some nearby text |

### Scope and reuse

Both change only the four approved product files, add no files or dependencies,
reuse the Node selector and existing fixture, and keep the clone, update,
ownership and launcher behavior. Test additions are focused in both.

### Assessment

The two are close, and either is acceptable once its "should fix" item is
corrected. I lean slightly toward claude: B1 has a more realistic trigger than A1
and still reports success, and claude covers both selector states. If claude is
selected, take codex's `</dev/null` on the version probe and its override
coverage. If codex is selected, separate the selector's stdout from its stderr.

### Evidence

On scratch copies of the two pins, the bootstrap test file passed for claude
(14 tests) and codex (13 tests), and ESLint passed on both test files. The A1 and
B1 failures were reproduced against the pinned scripts with fake tools; each pin
passed the probe that the other failed. I did not run the full product suite or a
real Homebrew installation. B2, B3 and A2 come from reading the code.
