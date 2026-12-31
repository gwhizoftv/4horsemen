## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `a2e06d71b3b7fff8e9172adcc8fd8723486fcb85` | 4 | 4 | 3 | 3 | 4 | 4 | 92.5 | 0 | 92.5 | none |
| codex | `aba279f14dbcba42f1ac67f6ad70cf9dbecad112` | 4 | 4 | 3 | 3 | 4 | 4 | 92.5 | 0 | 92.5 | none |
| antigravity | `5a65c4fb2d83c81d0ac14dae6ce45e38e04cf4cb` | 4 | 4 | 3 | 4 | 3 | 4 | 93.75 | 0 | 93.75 | none |

- selected-plan from claude: `de750ed2f585cadc84e51c236d571a647423fb8e`

- claude / Regression / observed: src/cli.ts:1888
  Finding: Explicit server repository arguments should retain their positional meaning. The shared parser consumes a final `--archive` as an option requiring a value, so `coord remote server 42 --archive` can no longer open that relative directory. Spelling it `./--archive` works.
- codex / Regression / observed: src/cli.ts:1888
  Finding: Explicit server repository arguments should retain their positional meaning. The parser treats the last argument of `coord remote server 42 --archive` as an option missing a value. The previously valid directory now requires `./--archive`.
- antigravity / Regression / observed: src/cli.ts:1915
  Finding: Explicit server repository arguments should retain their positional meaning. Parsing options before dispatch rejects `coord remote server 42 --archive` for lack of an option value even though `--archive` was a valid relative repository path. The equivalent `./--archive` still works.
- claude / Test quality / risk: test/cli.test.ts:4324
  Finding: A named issue launch should prove the saved destination and selected agents travel together. The successful lookup exercises --product but omits --agents and extracts only one word. Dropping agents from the saved branch would leave this assertion and the separate explicit-host tests green.
- codex / Test quality / risk: test/cli.test.ts:4255
  Finding: A named issue launch should verify the selected roster at the SSH boundary. The saved issue call supplies no list and the matcher captures only the repository word. Losing the list on that branch would escape both this test and the explicit-host forwarding case.
- antigravity / Simplicity / risk: src/cli.ts:1923
  Finding: Workspace lookup should consume the configuration belonging to the returned location. The callback retains the last config read and skips the final read whenever any load occurred. This avoids a read today but couples the result to internal lookup order. A later locator that inspects another candidate last could supply that candidate's SSH destination.
- claude / Correctness / observed: src/remote.ts:45
  Finding: Explicit selections must survive transport or prevent startup. The separate encoded list forces a legacy one-word decoder to reject the invocation, including an explicit empty string. Omitting the flag preserves the original wire format.
- codex / Correctness / observed: src/remote.ts:38
  Finding: Saved absolute paths must identify the same server directory regardless of desktop HOME. The saved flag bypasses desktop prefix removal and retains tilde handling, so a matching desktop prefix cannot redirect the launch.
- antigravity / Test quality / observed: test/cli.test.ts:4335
  Finding: The named form must preserve both the server path and the selected roster. Decoding both captured words checks that combination, and the separate --product call checks tilde resolution from outside the checkout.

All three deliver issue 386 and the approved plan's file map. Each defaults remotes to an empty array, preserves settings on rebuild, checks duplicate names and NULs, distinguishes missing configuration from an unknown name, and rejects manual selection before SSH. Each reuses the numeric issue command for roster and resume checks. The tunnel, fallback, reconnect and link handling retain their existing lifecycle. All three update the examples and guides and reuse existing test files without new dependencies or unrelated refactors.

The tests exercise the nondefault solo seat through the host command, both login routes through fake SSH, legacy refusal guidance and config persistence. The additional named launch in Antigravity exercises a distinct path conversion. The action supplies no coordinator check results for any pin. These ratings use the pinned source and tests. No implementation suite was run for this comparison.

An isolated Node check transpiled each pinned parseArgs function and called it with ["server", "42", "--archive"]. All three returned the same error, "Option --archive requires a value."
