## Findings

### 1. Muse plan (`fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`), Fix and Risks sections: suppressing the local attach unconditionally strands the owner when the browser is not confirmed

Claim: in xterm mode the console-follow attach is never passed, the caller
stays as a log follower regardless of whether any browser page opened, and
the attach command remains the recovery if the page is unavailable. Rule:
the launching terminal may be left without an interactive console only once
a browser console is known to be showing the coordinator; otherwise the
existing local console fallback must remain, because the control pane is
where numbered owner questions are answered. Failure: on a headless or SSH
host whose workspace selects xterm, the browser open can fail (the codebase
itself reports that case and offers manual commands), yet under this plan
the caller still loses its attach. Its keystrokes then reach no prompt — the
no-attach follower only streams the log and forwards SIGINT/SIGTERM, so
Ctrl-C stops the coordinator instead of leaving it — and the named attach
recovery only reopens browser views, it does not restore a local console.
The owner has no surface that can answer a pending question. Smallest
correction: carry the existing opened/viewer result into this decision,
suppress the attach only for a confirmed xterm opening, and keep the
current attach as the fallback for failed, unsupported, or missing results.

### 2. Muse plan (`fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`), Tests section: the named test command runs the wrong suite, and the fail-before ordering is unspecified

Claim: both new cases live in the CLI test file, each fails before the
change, and the implementer runs that file through the fast Vitest config.
Rule: a plan must name a real command that actually executes the tests it
adds, and a fail-before case must hold the coordinator live at the moment
the attach decision is made. Failure: the fast config explicitly excludes
the CLI test file (the system config owns it), so the named command
executes none of the new cases and can report success over an empty run.
Separately, if the fixture lets the coordinator finish before the follower
starts, the follower already skips its attach once the exit trailer is
drained, so the xterm case passes at baseline and proves nothing.
Smallest correction: run the CLI file under the system config, and specify
that the claim stays live while the attach decision is observed, with the
log finished only afterwards to collect the exit code.

### 3. Codex plan (`b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`), Risks section: the promised completion-during-restore drain has no mechanism in the change list

Claim: if completion begins during restore, attachment is skipped and the
caller drains through teardown even when restoration throws, and its tests
exercise that race including a restore conflict. Rule: every behavior the
tests assert must follow from a specified change; today the follower
rethrows a restore error whenever the run is still alive and not yet
counted as completing (for example while post-completion hooks are
outstanding), before any handoff callback is evaluated. Failure: followed
as written, that race still exits with the restore error instead of the
coordinator's final output and code, and the proposed test cannot pass for
the hooks-outstanding case. Smallest correction: specify the one place
that changes this — for instance a restore wrapper that swallows only the
same run's completion error after re-reading its state, or a follower
change that treats saved completion as completing for this drain — and
keep all other restore errors propagating.

### 4. Grok plan (`3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`), runIssue steps 3–4: the handoff decision is placed before the follower has pinned the joined run's log

Claim: a live join runs restore before the handoff decision and then, on a
completion or exit race, drains the final status through the follower.
Rule: the follower must open the selected run's two log files before any
asynchronous restoration, which is why the current code passes restore
into it; that pinning is what lets a run that finishes, is wiped, or is
replaced during a multi-second browser check still report its own output
and exit code instead of a successor's. Failure: if restore is awaited
first, as the steps read, the restore's own completion throw arrives with
no descriptor pinned, and the later drain either fails with a changed-run
error or reads the replacement run — exactly the outcome the step promises
to avoid. Smallest correction: keep restore inside the follower for joined
callers and make the handoff decision in the attach callback after the
post-restore drain, where exit, liveness, and completing are already
checked; only fresh hosted runs need the separate early check, and there
the claim loop has already pinned the pane.

### 5. Antigravity plan (`fc42b2341c2164fb7e24ce3370e723853093db39`), runIssue step: the fresh-start and stopped-resume branch returns success without re-checking the coordinator after it claims

Claim: for a fresh start or stopped resume, a confirmed viewer plus TTY
prints the handoff line and returns 0 without calling the follower, while
the plan's race protections (exit trailer, liveness, completing) are
described inside the follower for the live-rejoin branch. Rule: a handoff
may report "running in the browser" only at a point where the coordinator
is still live; an exit that lands after the ownership claim must be
reported with its own output and code, as the existing follower does.
Failure: a coordinator that claims its pane and then crashes or finishes
before this branch runs is reported as running with exit 0, its crash
output is never drained, and scripts see success for a dead run — the
branch as labelled also relies on the restore variable having been cleared
by the earlier pre-host restore, which the step does not state. Smallest
correction: route these callers through the same follower attach callback
as a live rejoin (or re-check liveness, the exit trailer, and completion
immediately before printing), so the handoff and the crash report share
one gate.

### 6. Antigravity plan (`fc42b2341c2164fb7e24ce3370e723853093db39`), Tests section: the named test command does not select the CLI suite

Claim: implementation runs both modified test files with one bare Vitest
command and no config. Rule: the named command must execute every file it
claims, under the config that includes it. Failure: bare Vitest resolves
the default fast config, which excludes the CLI test file, so all of the
plan's fresh-start, resume, rejoin, fallback, and crash cases can be
skipped while the run still passes on the runner file alone. Smallest
correction: name the system config for the CLI file and the fast config
for the runner file, as two commands.

### 7. Claude plan (`d8b8638fbcd1aad7ebe978307a7719739977a621`): no blocking finding

This plan states the plan claim, the governing rules, and the races
correctly: it gates the exit on the already-computed opened-with-xterm
result (including reused pages), keeps the fallback attach, keeps restore
inside the follower so the joined log stays pinned, drops the handoff
message when the run has exited or is completing, and names the system
config for the CLI tests. Its remaining items are implementation detail
within the listed files, not corrections a reviewer must require.

## Conclusion

Do not approve the muse plan (`fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`) as
written: findings 1–2 remove the only console on an unconfirmed browser
and leave its tests unexecuted. The codex (`b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`),
grok (`3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`), and antigravity
(`fc42b2341c2164fb7e24ce3370e723853093db39`) plans share the right
confirmed-handoff direction but each needs its stated correction (findings
3–6) before it can be followed mechanically. The claude plan
(`d8b8638fbcd1aad7ebe978307a7719739977a621`) is approvable as written and
is the plan to select if one is chosen without revision.
