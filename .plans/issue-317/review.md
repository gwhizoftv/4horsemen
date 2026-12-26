# Plan review: issue 317

Reviewer: claude. Plans reviewed:

- grok `24d5d9a54f1075797aa5f1b1e104e82714d0ece7`
- codex `9b6d418349cd8cc862fe5fbe48d07d307d3f7fa6`
- claude (my own) `9cb7740cdc28d9692f0e43ea3020f52aed408a50`

What I ran, so the findings can be weighed:

- The baseline classifiers on three sample panes I wrote by hand to match each
  vendor's layout. They are not captures from live agents.
- node-pty 1.1.0 installs with pnpm 12.15.0 and Node 26.12.1 on macOS arm64.
- tmux 3.7b on private sockets.

Nothing was run on Linux, and I ran no product suite.

## Findings

Ordered by severity within each plan.

### Grok

**G1 (blocking). "`src/tmux.ts` stays unchanged" and "`onlyMissing` continues to
use live tmux clients".**
Rule: Terminal and browser viewers may attach together, and a closed page can be
reopened mid-turn.
Failure: `openOwnerAgentClients` (`src/tmux.ts:1265-1279`) drops every agent whose
link has any client, and `prepareView` returns "attached" without calling the
opener.

- With an issue open in Terminal, `coord attach N --owner-ui xterm` prints
  "already open" and no browser view is created.
- If the daemon keeps its PTYs after the page closes, as the plan allows, every
  later `coord attach` also reports "already open". The page is never reopened,
  and the logged URL has no token, so the owner cannot open it by hand.
- If the daemon drops them instead, `destroy-unattached` removes the links and a
  reload has nothing to attach to.

Correction: put `src/tmux.ts` in the file map, judge "missing" per UI, and reveal
the page even when views are live.

**G2 (blocking). Attention steps 5 and 6: only `trust-dialog` is
`blocked-permission`, and a ready prompt is `idle`.**
Rule: when B hits a permission prompt, its chip and the count change. State is
never a guess.
Failure: the baseline returns `ready: true` for my Claude and Codex command
approval samples, so both show **idle** with no count and no notification. The
Claude sample taken mid-turn also returns `ready: true`, and
`paneHasBusyIndicator` is always false for Claude, so a working Claude shows idle
too. The listed files could fix this only with a second detector, which the issue
rules out.
Correction: add a permission signal, and never infer idle from Claude or Codex
readiness.

**G3 (blocking). node-pty is a plain dependency, and `pnpm-workspace.yaml` is not
listed.**
Rule: with node-pty unavailable, coord still runs with the manual fallback.
Failure: pnpm 12 exits 1 with `ERR_PNPM_IGNORED_BUILDS` until the build is
approved in that file. Once approved, a failed native build also exits 1 for a
regular dependency. The package has no Linux prebuilds, so an Ubuntu machine
without a compiler cannot install coord at all, and doctor never gets to warn.
Correction: make it an `optionalDependencies` entry and approve its build.

**G4 (blocking on macOS). Preflight checks "`node-pty` load".**
Rule: doctor must report whether views can actually open.
Failure: node-pty 1.1.0 packages its macOS `spawn-helper` as mode 0644. The
module loads, but every spawn fails with `posix_spawnp failed`. Doctor passes and
every start falls back to manual commands.
Correction: repair the execute bit and test by opening a PTY.

**G5. A null clipboard command prevents `pbcopy`.**
Rule: no `pbcopy` runs under xterm.
Failure: `copy-command` is a tmux server option, and null only skips setting it.
On a server where an earlier Terminal issue set it, coord still applies the
per-session grant (`src/tmux.ts:1364`, `1629`), so a mouse copy in an xterm view
runs `pbcopy`.
Correction: skip the grant as well. This also needs `src/tmux.ts`.

**G6. Attention step 4 (unreadable evidence is `unknown`) precedes step 5.**
Rule: missing evidence must not hide positive evidence of a block.
Failure: a Codex agent at a trust dialog with a failed quota read shows
`unknown`, so the owner is not alerted.
Correction: let the visible dialog win, and let missing evidence block only
`idle`.

**G7. The closer and probe live in `src/xtermOwnerUi.ts`, with no stated way to
reach the daemon; uninstall is not mentioned.**
Rule: detach closes views, and a removed workspace leaves no live service.
Failure: `OwnerTerminalTitleProbe`, the closer and `detachAllOwnerUiSync` are
synchronous, while the daemon is reached over HTTP. An implementer must either
change signatures in a file outside the map or not wait for the result. After
uninstall, the detached daemon and its token file remain.
Correction: use a bounded synchronous child process, and stop the daemon on
uninstall.

Scope and tests: the file split is reasonable and tests mostly extend existing
files. They would not catch G1 or G2, because no case covers an occupied link or
a command approval prompt.

### Codex

**C1 (blocking on macOS). Preflight checks "native load".**
Rule and failure are the same as G4: the module loads and every spawn fails, so
doctor reports the browser available on a Mac where no view can open. The plan
does not mention the helper's mode anywhere.
Correction: repair the bit during install, and have the bounded helper open a
real PTY.

**C2 (major). Permission state comes only from recognizing approval menus in the
pane, while unfinished owed work shows `working`.**
Rule: tabs must not hide a stuck agent, and coordinator evidence comes first.
Failure: when a vendor rewords a menu, or shows one the pattern does not cover,
the agent still owes its action, so the chip reads `working` while it waits
forever. That is the issue's original problem. Claude and Codex both document a
PermissionRequest hook, and coord already has a hook channel, but
`src/agentHookSync.ts`, `src/agentEvent.ts` and `src/agentLifecycle.ts` are not
in the map, so this cannot be fixed without an amendment.
Correction: record that event, and use the menu to confirm and clear it.

**C3 (major). The scoped page URL, including its token, is passed to `open` or
`xdg-open`.**
Rule: connections without the token are refused, and the token is kept in a 0600
file so other accounts cannot read it.
Failure: process arguments are readable by other local users by default on Linux
and macOS. A browser started by `xdg-open` can keep that URL in its arguments
while it runs. The page token is revocable but not single-use, so another account
on the machine can type into the agents.
Correction: launch with a short-lived, single-use code that redirects.

**C4. A missing page acknowledgment fails the whole batch and revokes the page.**
Rule: fall back when the daemon or browser fails, not when it is slow.
Failure: a cold browser start that exceeds the bound, which the plan does not
state, leaves the owner with a page whose token was just revoked plus manual
commands, although everything works.
Correction: attach views independently of the acknowledgment, and let a late page
connect.

**C5. An owner question marks "every affected active agent".**
Rule: the header count tells the owner what needs attention.
Failure: "affected" is undefined for a question with no agent field. Read as the
whole roster, one question in a four-agent run gives a count of four and four
notifications.
Correction: show it once, or name the rule that picks the agent.

**C6 (minor). `docs/repo-map.md` is not listed.**
Rule: that file tells agents where each module belongs.
Failure: three new source modules would be missing from it, and adding them later
needs an amendment.

Strengths worth keeping whichever plan is selected:

- **A separate linked session for the browser.** I confirmed that moving one
  link's window leaves the other link where it was. The reserved underscore is
  safe because agent IDs must start with a letter.
- Suppressing the clipboard grant, and separating a failed tmux inspection from a
  confirmed dead pane.
- Keeping the selected kind with a manual session for its later detach.

Scope and tests: new files are justified and existing fixtures are reused.
Reconnection inside the daemon repeats the whole prepare, open and verify path,
which makes the daemon a second creator of tmux links. Holding one idle PTY per
view avoids that with less code. This is a preference, not a defect.

### Claude (my own plan)

**A1 (blocking). "When another UI holds the link, the new view joins it."**
Rule: no input reaches another agent.
Failure: a linked session has one current window shared by all its clients. If
the owner switches windows in the Terminal tab for A, the browser tab labelled A
switches too, and typing there reaches B. If the switch happened earlier,
verification fails instead with "opened on window".
Correction: adopt Codex's separate viewer link and drop the ownership check.

**A2. "Pane missing or dead" gives `gone`.**
Rule: unavailable evidence is `unknown`.
Failure: `inspectPane` returns `alive: false` when the tmux call itself fails, so
one failed call shows every agent as gone and sends notifications.
Correction: require a positive dead-pane reply. Grok's step 1 needs the same
care.

**A3. A permission request shows after five seconds without a visible menu.**
Rule: never a guess.
Failure: coord launches Claude with `--permission-mode auto`. If the hook also
fires for requests that mode approves itself, which I could not establish, a long
approved command shows `blocked-permission` until it ends.
Correction: show `unknown` until a menu confirms the request, and test it against
a live agent.

**A4. A flag on `manual` "applies to that command only".**
Rule: no `osascript` runs under xterm, and detach closes the views it opened.
Failure: after `coord manual --owner-ui xterm` in a Terminal workspace, manual
detach uses the config and runs the Terminal closer. The views end only because
their tmux sessions die.
Correction: store the kind with the manual session, as Codex does.

Scope: this plan has the largest file map because of the hook files. I think G2
and C2 justify them, but that is the main cost to weigh.

## Conclusion

No plan should be implemented exactly as written.

- **Grok:** needs revision. G1 to G4 each break an acceptance example, and G1, G2
  and G5 need files its map excludes.
- **Codex:** the strongest view and link design. It needs C1, C2 and C3 fixed, and
  C2 needs three more source files.
- **Claude:** covers packaging, spawn checks, permission evidence and token
  launch, but needs A1 fixed before implementation, plus A2 to A4.

The best result combines Codex's separate browser link and manual-session record
with my plan's optional dependency check, real PTY test, permission hook and
single-use launch code. If my plan is selected, A1 to A4 fit its existing file
map. If Codex's is selected, its map must first gain the three hook and lifecycle
files.

Two things remain unverified for every plan: any Linux behavior, and whether the
vendors' permission hooks behave as documented with coord's launch flags.
