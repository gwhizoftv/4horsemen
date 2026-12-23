# Plan review: issue 285

Reviewed pins:

- claude: `8657d3418c05452ebf27a3d7dac0cadcf209f5d4`
- codex: `c6c977c518e72ecc5d9f8b498bfc71db90761179`

I wrote the claude plan; its findings below are a self-review.

## Findings

### Codex plan (`c6c977c518e72ecc5d9f8b498bfc71db90761179`)

**X1 (blocking). Installation sequence, step 5: "Only offer Node when ... Node is absent from PATH. Treat an existing incompatible runtime as a manual repair."**
- Rule: when a required dependency is unsatisfied, the script asks and then
  installs it. For Node, "satisfied" means `scripts/lib/node-runtime.sh` can
  select a version >= 26.
- Failure: an owner has Homebrew and Node 24 on PATH for their product. The
  selector rejects 24, and because some Node is on PATH the script makes no offer
  and stops, after cloning. This is an ordinary machine: the setup guide
  explicitly supports a product keeping an older Node. The outcome is the same as
  today's, so the issue is not fixed for that owner.
- Correction: with `COORD_NODE` unset, offer Node whenever the selector fails to
  find a usable runtime. Keep the plan's rule that an explicit `COORD_NODE`
  suppresses the offer. Test with an old Node on PATH.

**X2 (blocking). Installation sequence, step 2: apt-get support, with sudo, for git, bash, gh and tmux.**
- Rule: make the smallest change that fully solves the issue; an installer branch
  must be able to supply what it offers.
- Failure: this route never offers Node or pnpm. On an apt-only host missing all
  tools, the owner approves sudo installs and bootstrap still stops for pnpm.
  In addition, the plan does not run or mention `apt-get update`; on a host with
  no package lists the approved command fails to locate the packages. If a
  configured repository lacks `gh`, the combined gh/tmux command fails, and step 4
  makes that a hard error, so approving optional tools blocks a driver build that
  succeeds today.
- Cost: root detection, sudo handling, a second package mapping and extra tests.
- Correction: support Homebrew only, and print the missing names with manual
  instructions elsewhere.

**X3 (minor). Tests: three broad groups that each cover several scenarios.**
- Rule: propose the fewest focused tests, each with one clear cause of failure.
- Failure: "Consent and rerun" combines piped input, four missing tools, a rerun,
  the apt mapping and Git/Bash link exposure. A failure there does not identify
  which behavior broke, and apt accounts for a large part of the fixture work.
- Correction: removing apt (X2) removes most of this. Keep consent, refusal/no
  terminal, and failed recovery as separate cases.

Strengths to keep: it rechecks each tool after installation (step 4), replaces
the unconditional ready message when tools are outstanding, separates required
from optional offers, checks for Bash, and redirects the terminal path in a test
copy of the script instead of adding a production override. It creates no files
and reuses the existing selector and fixture. The pnpm 12 check is stricter than
today, but it matches the documented requirement.

### Claude plan (`8657d3418c05452ebf27a3d7dac0cadcf209f5d4`)

**C1 (blocking). Design, step 1: `brew install` is trusted if it exits 0.**
- Rule: after an approved install, each requested tool must be verified before
  bootstrap reports success.
- Failure: brew exits 0 but the command is not reachable on PATH. git and pnpm are
  caught by the retained checks and Node by the second resolve, but tmux and gh are
  not. I ran the plan's scratch prototype with a fake brew that exits 0 and
  installs nothing, with tmux and gh missing: bootstrap exited 0 and printed
  `ready; next run: coord onboard`.
- Correction: run `command -v` on each requested command after installation and
  stop, naming any still missing. Add a test for it.

**C2 (blocking). Design, step 2: missing tmux or gh is "nonfatal ... but is now reported".**
- Rule: the final message must not claim readiness while a required tool is missing.
- Failure: the owner declines. The warning appears before the clone, install and
  build output, and the last line is still `ready; next run: coord onboard ...`.
  The owner follows it and meets the missing tool later, which is the problem the
  issue reports.
- Correction: when tmux or gh is still missing, end with the outstanding tools and
  the install command in place of the ready line. Assert this in test 2.

**C3 (moderate). Design, step 2: one offer covers git, pnpm, tmux and gh.**
- Rule: declining optional runtime tools must not block tools the build requires.
- Failure: pnpm and tmux are missing, and the owner wants only pnpm. The sole
  choice is all or nothing; answering `n` stops the installation for lack of pnpm.
- Correction: make two calls to `offer_install`, one for git and pnpm and one for
  tmux and gh. No new mechanism is needed.

**C4 (minor). Dependency review: bash is not checked because "Homebrew itself needs bash".**
- Rule: a utility coord requires must be reported when absent.
- Failure: a Linux host without Homebrew or bash, but with the other tools, gets a
  successful bootstrap. The installed `coord` wrapper then cannot start, because it
  uses `#!/usr/bin/env bash`. The Homebrew argument does not apply to that host.
- Correction: include bash in the required group.

**C5 (minor). Design, step 1: `COORD_BOOTSTRAP_TTY` in the shipped script.**
- Rule: production code should not carry an override used only by tests,
  especially one that supplies consent.
- Failure: if the variable is inherited and names a file starting with `y`,
  packages are installed with nobody answering at a terminal.
- Correction: adopt codex's approach of a test copy with the literal `/dev/tty`
  replaced, and have the helper assert that the replacement happened.

### Scope, reuse and tests

Both plans change the same four files, create none, keep the clone, update and
ownership behavior, and leave harness CLIs and GitHub sign-in to the owner. Both
correctly take consent and brew's input from the terminal, since stdin is the
script under `curl | sh`. Only X2 goes beyond the issue.

## Conclusion

Both plans need revision. I recommend the claude plan as the base: Homebrew only,
and Node offered whenever the selector finds nothing usable. It should adopt
codex's post-install recheck, accurate final message, separate required and
optional offers, Bash check, and test-copy terminal redirection (C1 to C5). If the
codex plan is chosen instead, X1 and X2 must be fixed first.

Evidence: I read both bound plans and the baseline code, and ran the scratch
prototype described in C1. I ran no repository tests and no real package manager.
The apt and Bash-less host failures are reasoned from the plans and scripts, not
reproduced.
