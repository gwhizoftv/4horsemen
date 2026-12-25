# Issue 306 plan review

## Findings

### Grok — `acbd1a8c4273bc9162a5e24b1503d097e1ae8722`

1. **File list and coverage of hook inspection.** The plan cleans explicit subprocess calls and temporarily removes redirectors around the inspectors in the verification config test. Every fixture invocation of the hook inspector must see the fixture's own index. The in-process `runCli(["hook-verify", ...])` in `test/cli.test.ts:2909` also calls `inspectStagedChanges` through `src/cli.ts:1774`. Its `hookGit` inherits the worker environment regardless of the environment supplied to fixture commands or CLI I/O. With an absolute outer index, it can write a tree from foreign entries or classify the wrong staged changes while the test still returns zero. Clean the inherited variables before test modules load in all three suites. This also avoids maintaining separate edits in sixteen files.
2. **Tests, step 4.** The top-level assertion must compare filesystem identities. Here the temporary directory uses the macOS `/var` alias and Git returned the physical `/private/var` path in a disposable probe. Direct string equality with the fixture root fails even when isolation works. Compare canonical paths as the shell guard test does, and clean up both the decoy and product in finally.

The proposed fixture factory reuses the two helper contracts and preserves the fixture identity. The one new case fits the issue and needs no new product file. The per-call inventory is broader than necessary and misses the in-process path above.

### Claude — `fec2bb9459263df03aff2205afd5da777c4d634c`

1. **Exact file list and references elsewhere in the plan.** The effective implementation scope must be the five listed test and config files. Running `extractApprovedPaths` on the exported plan returned 17 entries, including `githooks/`, `src/mirror.ts` and `src/grokSandbox.ts`. The coordinator accepts descendants of directory entries, so the plan would authorize edits anywhere under production hooks despite explicitly excluding them. Put incidental path references in Reuse and Scope or remove their code spans, then check the extracted set. Grok's plan has the same formatting issue for one extra entry, `process.env`.
2. **Tests, steps 2–3.** The inner fixture must have the asserted tracked files. A default `makeProduct()` creates a Go module and main program. Repeating that call for the second product fails the README-only assertion on an isolated run. Specify `makeProduct("plain")` for the inner fixture and keep the outer Go fixture distinct.

The setup entry has a clear purpose. It shares the existing Vitest mechanism across raw commands, helper calls and child scripts without changing e2e scheduling. Reuse of the existing configs and one focused regression is appropriate.

### Both peer plans — repository variables

**Reuse of the production environment filter.** Both plans rely on `hermeticGitEnv` for the set of repository variables to remove. A temporary repository must use its own metadata, including its history boundaries. The filter retains `GIT_SHALLOW_FILE`, which Git lists among its repository-local variables. I created a disposable two-commit clone and pointed that variable at the outer repository's shallow file naming the common tip. After filtering, `git rev-list --count HEAD` in the clone returned 1 instead of 2. Cover Git's local names in test support, including the shallow file, without changing the production runner. A check for that key in the existing regression is enough.

### Codex — `808f5e3b81e19139d046662b98df7dfcb43e84e1`

No blocking finding. The parser returns exactly the six declared files. The dedicated setup entry covers direct calls, including the CLI bridge, while the same cleanup on copies protects the existing `git` and `tryGit` helpers after deliberate environment changes. The latter adds work beyond startup isolation, but the regression specifically exercises that boundary. The static list needs maintenance against Git's local names. The existing test file, partition check and disposable index probes keep validation focused.

## Conclusion

Prefer the Codex plan as written. Claude's shared setup is a smaller viable approach with the scope, fixture and repository-variable corrections above. Grok's coverage gap makes the per-call approach less reliable. Preserve the outer hook's index, the verification policy and the current worker lifecycle in every implementation.
