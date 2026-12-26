# Issue 313: use the least expensive test fixture that exercises the behavior

The audit is done (see Tests, "Audit"). Most tests that build a repository depend
on it. 33 `makeProduct` calls do not need all of it: 15 need only a directory and
18 need a local repository but never its bare remote. The plan splits the
existing fixture into levels, moves those 33 calls, records the inventory, and
adds the instruction to the agent protocol. No product source changes.

## Exact File List to be changed or deleted

Nothing is deleted.

Shared fixtures:

- `test/support/workspaceFixture.ts`
  - Add `makeTempDirectory()`, returning `{ root, cleanup }`. `root` is the
    `realpathSync` of a new `mkdtempSync` directory. No Git process runs.
  - Extract the first half of `makeProduct` as `makeLocalProduct(kind, name)`:
    workspace root, coord root, `git init`, identity, files, initial commit,
    cleanup. Its type is `Omit<ProductFixture, "originPath">`, so a test that
    needs the remote fails typecheck instead of silently using a missing path.
  - `makeProduct` calls `makeLocalProduct`, then adds the bare origin, the remote
    and the push exactly as today. Its signature and result do not change.
- `test/support/installFixture.ts`
  - Widen `fixtures` to `Pick<ProductFixture, "cleanup">[]` and add
    `tempDirectory()`, which registers cleanup and returns the root. It does not
    call `ensureBuilt`. `product()` and `installOnce()` are unchanged.

Full product to temporary directory (15 calls):

- `test/install.terminalProfiles.test.ts`: "reads saved names, distinguishes
  errors..." (1). This is the example in the issue.
- `test/install.mailbox.test.ts`: "withdraws the peer-clone trust..." (1).
- `test/install.setup.test.ts` (11):
  - "uses the selected pnpm in setup helpers..." (1); the test creates its own
    empty project directory.
  - "persists parent trust for all vendors...": only the second `product()`, used
    as an outside home (1). The installed product stays.
  - "does not use %s as the shared trusted parent" (4 cases).
  - "adds Codex trust when the same path appears..." (2): project parent and home.
  - "refuses malformed %s trust settings..." (3 cases).
- `test/hookSync.test.ts`: "includes the shared Node selector in the canonical
  hook digest" (1). Widen the local cleanup array.
- `test/onboard.test.ts`: "applies the happy-path defaults...": only the
  `product("home-owner")` used as an outside home (1). Widen the cleanup array.

Full product to local repository (18 calls):

- `test/install.setup.test.ts`: "explains setup trust failure for a %s" (2
  cases). These read and write local Git config only.
- `test/shellGuard.test.ts`: the file's `fixture()` helper (11 calls). The one
  use of `originPath` is an opaque config string; replace it with a literal URL.
- `test/workspace.test.ts`: "uses a safe owner-only locator..." (1) and "keeps
  same-named products registered..." (2).
- `test/verify-config.test.ts`: "proposes an exact tracked prose allowlist..."
  (1). It reads the index only.
- `test/cli.test.ts`: "activates adopted commands from code evidence..." (1). It
  uses local commits only.

In these files, change cleanup array types only where the new type requires it.

Instruction and inventory:

- `templates/product/AGENTS.protocol.md`: add to "Implementation discipline":
  "Use the least expensive test fixture that exercises the behavior under test.
  Create real Git repositories, remotes and agent clones only when that behavior
  depends on them, and preserve realistic integration coverage."
- `test/action.test.ts`: assert that instruction (see Tests).
- `docs/repo-map.md`: beside the existing `test/support/` sentence, add the
  fixture levels and the audit inventory below, so authors can choose a level.
- `CONTRIBUTING.md`: one sentence beside "Extend existing tests and fixtures",
  pointing to that section.

## Exact file list to be created

None. The helpers belong in the two existing support files, the assertion in an
existing test, and the inventory in the existing repository map.

## Reuse and Scope

Reused: `makeProduct`, `git`, `ProductFixture`, `product`, `installOnce`, each
file's `afterEach` cleanup, and `isolateGitEnvironment.ts`. `makeLocalProduct` is
extracted code, not a second implementation. `makeTempDirectory` is the only new
behavior; existing direct `mkdtempSync` uses stay as they are.

Out of scope:

- Tests that already use a plain directory or a purpose-built repository.
- Installer, onboard, doctor, hook, wipe, mirror and branch-preparation tests
  whose behavior reads the remote, clones from it or pushes to it.
- Product source, hooks, Vitest configuration, suite membership and timeouts.
- The root `AGENTS.md`, whose local index state agents must not change. The
  protocol template is what the coordinator delivers with every action.

## Tests

### Audit

Method: a logging `git` wrapper on `PATH` counted commands per test file at
baseline `fcd7080380ea070a89f844027c6661165beef351`. I read each `makeProduct`
call site, then traced the candidate tests on their own. In the temporary-directory
candidates that could be traced alone, the only Git calls were the eight that
`makeProduct` itself makes. The two outside-home calls were classified by reading:
their only use is `join(workspaceRoot, "home")`.

| Tests | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| Terminal profile commands; Antigravity settings; pnpm setup helper; trust parent, Codex and malformed-settings cases; hook digest | Full product and remote | Temporary directory | Reduce (13) |
| Outside homes in trust and onboard tests | Full product and remote | Temporary directory | Reduce (2) |
| Setup trust failure; shell guard; owner locator; prose allowlist; adopted checks | Full product and remote | Local repository | Reduce (18) |
| Outgoing-change inspection in `verify-config` | Full product and remote | Full product and remote | Keep: fetches `origin` |
| Git isolation in `verify-config` | Two full products | Same | Keep: tests the fixture itself |
| Install, onboard, uninstall, doctor, vendor, hook installation | Full product, remote and clones | Same | Keep: installs clones from the remote |
| Install refusals and dry runs | Full product and remote | Same | Keep: must prove that a real, installable product is refused or left untouched |
| Wipe, branch preparation, mirror, ballot publication, bootstrap, CLI reset | Purpose-built remotes and clones | Same | Keep |
| Verification runner, run loop, finalization, pin validation, agent events, native hooks | Purpose-built local or bare repositories | Same | Keep |
| Config parsing and policy selection | In memory | In memory | Keep: already minimal |

Not measured: `test/integration.test.ts` (e2e). By reading, its repositories,
remote and clones are the behavior under test, so it is a Keep.

Measured cost, median of 15 on this machine under other load: full product 260
ms, local repository 123 ms, temporary directory 0.1 ms. The 33 changes should
therefore save about 6 seconds of summed test time (15 x 260 ms + 18 x 137 ms).
Running one file at a time, the system suite took about 9 minutes, dominated by
real installs. The gain is modest; most of the value is in clear fixture levels
and the instruction.

### Tests to change

1. `test/action.test.ts`, existing case "round trips an atomically written
   action": assert that the delivered protocol contains "least expensive test
   fixture that exercises the behavior under test". It fails before the template
   change and passes after. The same case already checks agent language.
2. The migrated tests keep every existing assertion and title, and must pass
   unchanged. No test of the helpers is added: `makeProduct`'s callers cover the
   extraction, and `Omit` makes misuse a type error.

### Commands

During implementation, run the affected files, with the two groups in parallel:

- `pnpm exec vitest run --config vitest.config.ts test/action.test.ts
  test/shellGuard.test.ts test/verify-config.test.ts test/doctor.test.ts
  test/vendor.test.ts`
- `pnpm exec vitest run --config vitest.system.config.ts
  test/install.terminalProfiles.test.ts test/install.mailbox.test.ts
  test/install.setup.test.ts test/hookSync.test.ts test/onboard.test.ts
  test/workspace.test.ts test/cli.test.ts`

The commit hook owns `pnpm check:fast`; the coordinator owns the final checks.

Acceptance: a repeat of the wrapper count shows no Git calls from the 13 reduced
temporary-directory cases, no bare `init` or `push` from the 18 local cases, and
the same number of tests as before.

### Baseline results

- System suite under the wrapper: 370 passed, 2 failed. The failures were the
  Python and Flutter onboard cases, which replace `PATH`. Both pass without it.
- `shellGuard` under the wrapper: 9 passed, 2 failed; without it, 11 passed.
- The 16 other Git-using fast files passed under the wrapper.

I did not run the full fast suite to completion, the e2e suite or `pnpm check`.

## Alternatives Rejected

- **All five helpers named in the issue.** The issue asks for helpers based on
  the audit. No audited test needs a new in-memory config helper, and
  `installOnce` with the existing per-file `installed` helpers already covers
  installed workspaces.
- **Share one repository across tests, or copy a cached template.** This could
  save more, but it changes isolation, which the issue says to preserve.
- **Make the remote lazy inside `makeProduct`.** The cost would stay hidden at the
  call site, and tests that change `origin` would depend on access order.
- **Convert install refusal tests to directories.** They could then pass because
  the directory is not a repository, not because of the refusal under test.
- **Merge the purpose-built repository setups.** They differ in history and
  remotes, and merging them saves no Git work.
- **A lint rule or fixture-count test.** It cannot tell whether a repository is
  needed, and would break on legitimate new integration tests.

## Risks and Mitigations

- **A reduced test loses meaning.** Only calls whose Git state is never read are
  reduced. Assertions stay the same, and reviewers can check each named case.
- **macOS path aliases.** Trust code resolves existing paths, so a missing child
  of `/var/...` would not match `/private/var/...`. `makeTempDirectory` returns a
  resolved root.
- **Trust depth rules.** Shared trust needs a parent at least three levels deep
  and outside the home. The new roots sit at the same depth as today's, and the
  Codex case keeps two separate roots.
- **Lost implicit build.** `product()` also calls `ensureBuilt`. The converted
  `install.setup` and Terminal cases either use source modules or fail before
  reaching `dist`; the others already use fixtures that do not build.
- **Leaked directories.** Every new root is registered with the file's existing
  `afterEach`.
- **Extraction changes `makeProduct`.** The Git commands, their order and the
  returned fields stay identical; the isolation test and all installer suites
  exercise it.

## Conclusion

Split `makeProduct` into a temporary directory, a local repository and the full
product; move the 33 calls the audit identified; document the levels; and deliver
the instruction through the agent protocol. Integration coverage, isolation and
product behavior stay the same, with no new files or dependencies.
