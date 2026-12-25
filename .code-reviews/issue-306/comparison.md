## Comparison

I recommend **Codex**. Claude is functionally equivalent. Both keep the new regression out of the documentation profile. Codex explains the absolute index problem at the point of cleanup and has direct verification evidence for this pin.

### Shared behavior

All three pins stay within the five approved product paths. Each adds one setup module so the fast, system and e2e workers clear inherited Git variables before fixtures, raw Git calls, launchers and in-process hook inspection run. All reuse `hermeticGitEnv` and remove the same five additional Git-local keys, including `GIT_SHALLOW_FILE`. The filter also drops inherited Git identity and config overrides in the worker, as the plan anticipates. The outer hook retains its own index. No pin changes production code, dependencies, suite membership, timeouts or the existing event-loop hook.

Each adds one case to the existing verification tests. It checks all three registrations, stubs the outer repository paths, resets the module cache and imports the actual setup. The unchanged `makeProduct` and `git` helpers then exercise a plain inner product. Each checks the shallow override, README-only inner index and byte-identical outer index, restores the stubs and cleans up both products.

### Pins and differences

- **Codex** `0700a04321ce0481571948691469cfbc049efa48` — `test/support/isolateGitEnvironment.ts:3–15` lists the extra names individually and explains why changing directories alone fails. `test/verify-config.test.ts:42–71` reuses the existing declared verification group and exported `ProductFixture` type. No blocking finding.
- **Claude** `aac0b3c6ff8dcaa94f90a23827514708ede48acd` — `test/verify-config.test.ts:721–747` places the case in a dedicated group at the end of the file and derives the product type from the factory. This keeps the module reset after existing cases in normal declaration order. The setup logic and assertions provide the same coverage. No blocking finding.
- **Grok** `57f8d4913cb81a2fa4301c2bba755b434b39d4a8` — the setup and three config files are byte-identical to Claude's. The test normalizes single and multiple setup entries before checking membership. The current configs all use arrays.

### Grok finding — documentation checks

`test/verify-config.test.ts:416` — The new Git isolation regression should stay in ordinary verification without expanding the focused documentation profile. Nesting it under `shipped examples` at line 347 makes its full name match the `check:docs` filter in `package.json:18`. A documentation-only check now initializes, commits and pushes two local fixtures, adding avoidable work and a failure path if a fixture push fails. The same case outside that group retains fast-suite coverage. I checked the declared filter against the three full test names. Only Grok's matches.

### Verification evidence

The action supplies no coordinator test results for these pins. During implementation I reproduced the inherited-index failure before the fix. On the Codex implementation, typechecking and lint of the five changed files passed. With a disposable inherited index, 1,010 fast tests, the focused system case for the large index and both e2e tests passed, leaving its bytes unchanged. The issue hooks reported no configured commands. I did not run the entire system suite or infer results for the peer pins from the plan prototype. This comparison required no suite rerun.
