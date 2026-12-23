## Comparison

I recommend revising the Codex implementation before acceptance. The pins reviewed were Codex `3375d8a5d5eab8512ec4bece2dad16a0b8a8dc69` and Claude `dfbb1e6f7f0df17cd8f43c732691a0bc8ef59d07`.

### Findings

1. **Codex `scripts/bootstrap.sh:172–173` and Claude `scripts/bootstrap.sh:173–180`.** The public piped installer must retain its input through the output check, launcher creation and final readiness report. Both pins let pnpm install and build inherit the script stream. Claude also passes it to the new version probe. In an isolated `/bin/sh -s` run, a fake pnpm that drained stdin on install caused both scripts to exit zero without creating the managed link. Codex built the driver and missed the final steps. Claude skipped the build too. Draining only on the version probe reproduced the false success on Claude alone. The install input problem predates this work, but it also loses the new outstanding-tools report. Extend the piped fixture with a pnpm stub that drains stdin, and require the build, default link and final message to survive. Keep direct interactive use available.

2. **Codex `scripts/bootstrap.sh:151` and `scripts/bootstrap.sh:168`.** Only the selector's stdout supplies the executable path on success. Combining stderr with stdout includes any tracing or diagnostic text in the path. I reproduced this with Node 24 first on PATH, a valid Node 26 override and shell tracing enabled. The pnpm probe saw Node 24 and bootstrap blamed the pnpm shim. Claude built with Node 26. In the existing Node selection test, have the selector write a diagnostic to stderr before returning the correct path and verify that the probe, install and build all see the selected runtime. Preserve the distinction between discovery failure and selector errors.

3. **Claude `scripts/bootstrap.sh:173–177`.** Repair instructions must identify the executable that failed under the selected Node PATH. The error message resolves pnpm back in the caller's environment. With pnpm 12 on the caller's PATH and pnpm 11 beside the selected Node, I observed the message attribute version 11 to the working pnpm 12 executable. The owner could replace the wrong installation. Use those two fixture executables and assert the diagnostic names the selected one or omits the path.

4. **Claude `test/bootstrap.test.ts:114`.** The fixture must keep a terminal filename intact regardless of spaces in the temporary directory. Substituting an unquoted absolute path into shell redirections splits the filename. With a temporary directory containing a space, the Claude substitution skipped a recorded yes and never invoked fake brew. The Codex substitution delivered the answer. Exercise the consent case under a temporary root containing a space.

### Scope and verification

Both pins stay within the four approved product files, reuse the existing selector and bootstrap fixture, and preserve checkout, ownership, fast-forward and link guards. Both limit installation to existing Homebrew, separate build and runtime consent, recheck installed tools and keep sign-in and product dependencies out of bootstrap. Their focused tests cover refusal, absent tools, recovery, wrong pnpm major and incomplete installations without adding dependencies or new test entry points.

Claude covers both missing and non-executable selectors and runs the full fixture through a pipe. Codex retains explicit valid override coverage alongside nvm discovery, uses an isolated environment and protects the pnpm version probe from stdin. Its single build environment and smaller fixture make it the better starting point once findings 1 and 2 are addressed.

The action supplied no coordinator verification results for either pin. My development checks on the Codex content passed shell syntax, 13 bootstrap tests, 31 selected documentation checks, focused ESLint and test-project type checking. I checked the exported files against that content. For comparison I ran only the targeted reproductions above using disposable fixtures and stand-ins for external tools. I did not run a real Homebrew installation or either full suite.
