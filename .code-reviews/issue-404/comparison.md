# Issue 404 implementations

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `601de39aee98d0d531e5e160038918ae75fee100` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `0a9f6284db088b020cce6ef53deb8639c9b773c0` | 3 | 3 | 3 | 3 | 2 | 4 | 73.75 | 0 | 73.75 | none |
| claude | `52d1f4ca8913832e98f3113064886a476a7f0292` | 3 | 3 | 4 | 3 | 3 | 4 | 80 | 0 | 80 | none |

- selected-plan from claude: `014cbfbed72de9f267de3d5535920a1337e7fa3b`

I read the code and tests of all three. No implementation's test file was run for this
comparison, and no recorded results were supplied. I compiled each pin in a scratch folder and
ran the same small script against each on macOS, with a stub `copilot` and an empty home.

All three gave the same command text as `ps` for a child with UTF-8, control-character and
empty arguments, and all three reported an exited child and another user's process as not ours.
All three use the plan's ownership marker, move `TMPDIR` out of the clone, fail closed when
`onboard` is called without a check, and save `mai-code-2` only after every check passes.

### codex

- codex / Correctness / risk: src/copilotAccess.ts:20
  Finding: A model whose policy is absent must count as usable. The schema accepts a missing policy but not `policy: null`, and one such entry rejects the whole reply. With that stub reply, codex returned "Copilot sent an invalid response" while the other two accepted the model. Whether the real CLI ever sends null is not known.
- codex / Coverage / observed: src/copilotAccess.ts:138
  Finding: Sign-in and model problems must be reported together where possible. With `COPILOT_PROVIDER_BASE_URL` set, the reader is skipped, so a signed-out owner sees only the provider finding, unsets it, reruns, and only then learns to run `copilot login`. My check gave one finding here and two for each of the others.
- codex / Coverage / risk: requirement verify mai-code-2 against the authenticated account
  Finding: The model list must be confirmed for a signed-in account. The guide marks this as pending, so the exact id and reply shape remain unconfirmed.
- codex / Regression / observed: src/gitExec.ts:123
  Finding: A real clone must still be prepared. A clone whose `.git` is a symbolic link to its Git directory was accepted before. It is now rejected, so branch preparation would skip it as missing. My check returned false for such a repository.
- codex / Test quality / observed: test/install.uninstall.test.ts:471
  Finding: A test that owner files survive uninstall must run a real uninstall. The swapped, mismatched and unrecorded cases use `dryRun: true`, which never deletes, so the file assertion cannot fail there. Only the reported-path assertion can. The tracked-record case does run a real uninstall.
- codex / Simplicity / observed: src/copilotAccess.ts:109
  Finding: Strength. It reuses `withoutAmbientTokens`, the launcher lookup and zod schemas, and its two new modules total 339 lines. Its macOS reader also never returns the process environment to Node.

### antigravity

- antigravity / Correctness / observed: src/copilotAccess.ts:247
  Finding: Once both replies arrive, the check must end promptly and stop what it started. Only the direct child is signalled, and the result waits for its pipes to close. When the stub left a six-second child holding stdout, the answer took 6.3 seconds, against under 0.3 for the others. The wait is bounded by the 15-second limit, but the leftover child is not stopped.
- antigravity / Correctness / observed: src/cli.ts:2811
  Finding: Output must not claim a save that has not happened. "coord default, saved in <path>" is printed before `setup.onboard` at line 2817. If installation then throws, the owner has been told that a model was saved when it was not.
- antigravity / Coverage / risk: requirement verify mai-code-2 against the authenticated account
  Finding: The model list must be confirmed for a signed-in account. The guide marks this as pending, so the exact id and reply shape remain unconfirmed.
- antigravity / Regression / observed: src/gitExec.ts:122
  Finding: A real clone must still be prepared. It explicitly rejects a symbolic-link `.git`, so a clone laid out that way, accepted before, would be skipped as missing. My check returned false for such a repository.
- antigravity / Test quality / risk: test/install.launchers.test.ts:677
  Finding: The plan says the sandbox cases also work inside Copilot's sandbox. macOS refuses to start a second sandbox under a restrictive one, so this case would fail there instead of reporting that it cannot run. The same applies to codex. Strength: its uninstall cases run a real uninstall for every ownership state.
- antigravity / Simplicity / observed: src/copilotAccess.ts:66
  Finding: New code should reuse what exists and stay in proportion. The two new modules total 1,140 lines, against about 340 in each of the others. They include a separate blocking launcher lookup, their own token list, and a shell script with a second Linux reply parser. `copilotSandboxProbe` is also added to doctor's options only for tests.

### claude

- claude / Correctness / observed: src/agentTrust.ts:76
  Finding: Settings that cannot be read must not count as "no model". `existsSync` is false for a dangling `settings.json` link, so onboarding would treat it as unset and could save the default. The other two use `lstatSync` and report the file.
- claude / Coverage / risk: requirement verify mai-code-2 against the authenticated account
  Finding: The model list must be confirmed for a signed-in account. The guide marks this as pending, so the exact id and reply shape remain unconfirmed.
- claude / Regression / observed: src/gitExec.ts:128
  Finding: Strength. It rejects a plain subfolder but still accepts linked worktrees and a symbolic-link `.git`. It was the only one to accept that repository in my check.
- claude / Test quality / observed: test/install.launchers.test.ts:678
  Finding: The plan says the sandbox cases also run inside Copilot's sandbox. Four cases that start a sandbox are skipped there on macOS, including the runner-claim and post-complete case, so a run inside that sandbox does not cover them.
- claude / Simplicity / observed: src/copilotAccess.ts:70
  Finding: Existing helpers should be reused. It repeats the token list instead of calling `withoutAmbientTokens`, and the replacement home is passed as a positional shell argument, so the launch contract is split between this file and `src/cli.ts`.

No implementation has shown the Linux `bwrap` path working in evidence supplied to this action.
