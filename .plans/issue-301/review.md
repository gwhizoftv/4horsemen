# Plan review: issue 301

Reviewer: claude. Plans reviewed:

- codex `2e3ba6fd53da7c88091f72c28c70858970eb5ac9`
- claude `eb2fbc6c79e598576ddb0265f38e760c266d1881` (my own; findings 5 to 8)

"Measured" means I ran the installed `grok 2.0.25 [unified]` with an isolated
`HOME`, a disposable repository outside temp directories, and a localhost stub
model. The CLI, TUI, hooks and Seatbelt sandbox were real. No signed-in model run
has happened, and an owner's shell startup files could change the PATH result in
finding 1. I ran no product tests for this review.

## Findings

### Codex plan

1. **Section 4, "Skip Cursor trust and lifecycle installation for both IDs", with
   the Git shim as the only guard.**
   - Rule: issue requirement 4 says to keep the existing guard active for Grok.
   - Failure: Grok's shell tool resolved `git` to `/usr/bin/git`, ahead of
     `.coord/bin/git`, although the shim was first on the launch PATH (measured).
     With no native guard installed, `git status` runs. Section 3 also requires the
     shim to refuse in Grok's own shell, so the plan's own check fails with no
     alternative, and its rule is then to refuse the launch.
   - Correction: install only the `PreToolUse` guard in `.grok/hooks/`. With matcher
     `Bash`, Grok sends `tool_input.command`, and the Claude-shaped denial blocked
     `git status` (measured). Lifecycle hooks should still be skipped: hooks run
     inside the sandbox and cannot write the owner runtime (measured). Add
     `src/agentHookSync.ts`, `src/shellGuard.ts` and their tests to the file map.

2. **Section 4 and `src/agentTrust.ts`, which retire trust writes without a
   replacement.**
   - Rule: Grok must join automatically, and coordination must not type into a trust
     prompt.
   - Failure: a clone with project hooks and `AGENTS.md` opened on "Do you trust the
     contents of this directory?". Under the sandbox, answering yes made Grok quit
     because its trust file is read-only (measured). The plan correctly defers on
     that screen, so the first action is never delivered, and the owner cannot fix
     it from the pane.
   - Correction: launch with `--trust`, which saved trust before the profile applied
     (measured). Do not probe for it in help output, where it is not listed.

3. **Section 3, "Keep the selected GitHub account", and the file map.**
   - Rule: Grok must publish a real Git submission from inside the sandbox.
   - Failure: `gh auth token` succeeds outside the profile and fails inside it because
     the Keychain is unavailable (measured). `resolveGitHubToken` strips ambient
     tokens and reads that storage, so `gitCredentialResponse` returns `quit=1` and
     the push fails. `src/githubAuth.ts` is not in the file map, so the first live
     push would need a plan amendment.
   - Correction: add `src/githubAuth.ts` and `test/githubAuth.test.ts`. Permit the
     launcher's `GH_TOKEN` only when the launcher has bound it to the same account.

4. **Section 3, the profile prepared by the coordinator, passed by name and digest,
   and revalidated before exec, in a new `src/grokSandbox.ts`.**
   - Rule: use the smallest change and preserve working mechanisms. The comment above
     `write_launcher` explains that launchers resolve their own grants at exec so
     the coordinator does not write inside agent clones.
   - Failure: the plan adds a second grant path. An owner who reruns `start-grok.sh`
     with `COORD_ISSUE` set, which works for other agents, is refused for lacking a
     digest. An undefined profile already makes Grok refuse to start (measured), so
     the digest handshake mostly repeats an existing fail-closed result.
   - Correction: have the launcher write the profile from the paths it already
     derives. The plan has one valid reason for its approach: frozen issue paths can
     differ from the clone's current settings. If that is kept, pass only the two
     frozen paths and drop the digest.

### Claude plan

5. **Design 6, "existing single tmux batch".**
   - Rule: never type into a login, trust or permission prompt.
   - Failure: text plus Enter on a permission prompt approved it (measured). The plan
     rechecks before the batch but not between text and Enter, so a screen that
     appears in that gap receives Enter. The plan lists this as an accepted risk,
     although the split send path already exists.
   - Correction: adopt the Codex plan's recheck of the composer immediately before
     Enter, and require it to hold exactly the pending prompt.

6. **Design 6, which covers automatic delivery only.**
   - Rule: the same prohibition applies to every coordinator send.
   - Failure: explicit owner reminders go ahead despite pane refusals; the existing
     test "sends to %s despite automatic configuration and pane vetoes" covers
     `cursor`. A reminder sent to Grok during a permission prompt could approve it.
   - Correction: use the Codex plan's rule that explicit Grok reminders pass the same
     checks, and take Grok and its alias out of that test's bypass.

7. **Design 6 and the `src/tmux.ts` entry, "process match".**
   - Rule: an upgraded workspace must be able to resume a saved issue.
   - Failure: older `start.json` files hold `harnessProcess: "agent"`, while the pane
     reports `agent-host-2.0.` (measured). The plan does not say that the saved value
     is reinterpreted. If only new configs match, every delivery on a resumed issue
     reports `foreground-mismatch`.
   - Correction: state that both IDs use the Grok process rule at dispatch, whatever
     value was saved, and add a resumed-issue case.

8. **File creation list: `scripts/setup_grok.sh` and `docs/issue-301-smoke.md`.**
   - Rule: every new file must be justified.
   - Failure: the script adds another copy of a setup path that `coord onboard`
     already covers, and the document splits live results from the setup guidance
     they support. Both must then be maintained.
   - Correction: follow the Codex plan. Point the legacy script to onboarding and put
     the redacted record in `docs/setup-workspace.md`.

### Scope, reuse and tests

Both plans stay within the issue, keep saved `cursor` identities, preserve voting
and receipts, replace the date check, and extend existing test files without new
dependencies. Both correctly drop all four `--add-dir` grants for this seat: with
`--sandbox enabled`, Grok exits at startup on them (measured). The Codex plan is
stronger on alias coverage for recovery commands and on input safety. Its fixtures
should include Grok's suggested reply, which appears in the composer after a turn
in italic RGB 88,88,88; read as a draft, it would block every later action.

## Conclusion

Neither plan should be implemented unchanged. The Codex plan needs findings 1 to 3
resolved, because each one prevents an unattended Grok seat from working as the
issue requires; finding 4 is a simplification. My plan needs findings 5 to 7
resolved for input safety and resumed issues; finding 8 reduces its scope.

I recommend the Claude plan's measured launch strategy (generated profile,
`--trust`, native guard, account-bound token) combined with the Codex plan's
input checks before Enter and on owner reminders. The signed-in consensus run
remains open under either plan because the owner has not signed in to Grok.
