# Issue 285 — Bootstrap dependency plans

## Findings

### Claude · `8657d3418c05452ebf27a3d7dac0cadcf209f5d4`

1. **Design step 1 and consent test 1.** Each package installation needs an affirmative answer from the operator to the command just displayed. The proposed `COORD_BOOTSTRAP_TTY` lets an inherited environment variable select a regular file. The plan's own test opens one file containing a single `y` twice, approving both the tool group and the later Node installation even without a terminal. Keep the production input fixed to `/dev/tty`. Supply simulated input only in the fixture and cover accepting the first offer and declining the second.

2. **Design step 2 and Tests.** After an accepted installation, every requested tool must resolve in the environment coord will use. The plan rechecks only Git and pnpm in the first group. If brew exits zero but tmux or gh is still outside PATH, bootstrap prints its normal ready message and the next issue launch or GitHub operation fails. Recheck the requested names after success and report any unresolved tools. Extend the fake brew case to return zero while leaving tmux absent. A deliberate skip can still permit an anonymous build with a clear warning.

3. **Dependency review, Bash row.** A dependency shared across products must be accounted for on hosts where the shell installer runs. On a machine with `sh`, Git, pnpm, compatible Node, gh and tmux but no Bash on PATH, the proposed checks all pass. The installed `coord` launcher then fails at its `#!/usr/bin/env bash` line before onboarding. Check for Bash and give manual recovery on hosts where the installer itself requires Bash. This does not require adding another package manager.

4. **Design step 3.** A Node offer must follow a failed search for a compatible runtime. A local `--source` checkout with a missing or non-executable selector produces a shell execution error even with Node 26 installed. The proposed catch-all offers a host Node installation and retries the same broken file. Distinguish selector execution errors from missing Node and preserve the existing explicit override failure.

5. **Exact File List, Dependency review and Tests.** The approved file map must match the four declared edits. In `src/evidence.ts`, `extractApprovedPaths` scans backticks outside Reuse and Scope and Review Dispositions, and `matchesApprovedPath` accepts descendants of directory entries. The audit consequently authorizes all of `src/`, `scripts/`, `githooks/` and `templates/hooks/`. For example, an unrelated hook edit would pass the path check. Test references also admit `vitest.system.config.ts` and `test/verify-config.test.ts`. Move reference-only paths under Reuse and Scope or remove their backticks. Verify the extracted map contains exactly the four intended files.

### Scope and reuse

Claude's Homebrew approach is a reasonable limited installer with a manual fallback. It keeps the existing selector, checkout safeguards and local Git fixture. The proposed tests target the right behaviors, with the consent and post-install gaps above. No new files or dependencies are needed.

The Codex plan at `c6c977c518e72ecc5d9f8b498bfc71db90761179` covers the same four files, keeps the input substitution in tests and verifies requested tools. Its extra apt branch addresses hosts without Homebrew and limits automation to four named packages. It displays any privilege requirement before consent. The tests reuse the local origin, fake bin and build log and target only the new decisions. The existing Node selector and public bootstrap lifecycle stay in place. I found no blocking issue in that plan.

## Conclusion

Prefer the Codex plan as submitted. If Claude's plan is selected, revise the consent source, tool verification, Bash check, selector failure handling and extracted file map before implementation. Both plans correctly leave authentication, agent selection and product toolchains to the operator.
