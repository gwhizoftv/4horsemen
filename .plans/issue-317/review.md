# Issue 317 plan review

Bound plans:

- grok `24d5d9a54f1075797aa5f1b1e104e82714d0ece7`
- codex `9b6d418349cd8cc862fe5fbe48d07d307d3f7fa6`
- claude `9cb7740cdc28d9692f0e43ea3020f52aed408a50`

## Findings

### Grok — `24d5d9a54f1075797aa5f1b1e104e82714d0ece7`

1. **Permission attention uses only `trust-dialog`.** Reuse and Scope maps `harnessPromptReadiness` reason `trust-dialog` to `blocked-permission`, and the attention tests never cover a vendor approval menu. The issue requires that while the owner views agent A, agent B's permission prompt changes B's chip and the header count, using coordinator evidence first and the existing pane classification second. On the baseline, Claude readiness returns ready when the pane contains `❯`, so a Claude `❯ 1. Yes` menu is not a blocked reason. Codex is ready unless turn chrome is showing. Grok's permission fixture is `grok-no-prompt`, which this plan maps to `unknown`. Followed as written, B's chip stays idle, working, or unknown, and the acceptance example never lights up. Add coordinator permission evidence, or an observation-only classifier that does not change nudge readiness, and test a hidden-tab permission prompt.

2. **The plan keeps `src/tmux.ts` unchanged and treats any live client as already open.** The changed-file list says `TmuxController` already accepts an injected opener, closer, title probe, and clipboard command, and Reuse and Scope says `onlyMissing` continues to use live tmux clients so Terminal and browser views do not steal each other's session. The issue requires several viewers to attach at once during migration, each running today's attach command against that agent's linked session. `attachedLinks` records every client on the link, whatever its terminal. `prepareView` then marks an occupied link attached and skips opening. If Terminal already holds `coord-N-<agent>`, an xterm attach filters that launch out and never creates a browser PTY. The page stays empty even though the issue requires both viewers. Change only the owner-view occupancy check so a Terminal client does not count as the selected UI already being open, and let the second viewer join the same link.

3. **A null clipboard command does not stop `pbcopy`.** Reuse and Scope says xterm and none pass a null clipboard command so `pbcopy` is not configured. Under `ownerUi: xterm`, the issue forbids executing `osascript`, `defaults`, `plutil`, or `pbcopy`. `configureServerCopyCommand` returns when the sink is null, but `linkedSessionOptions` still installs `sessionClipboardSyncOptions`, which sets `COORD_COPY_TO_CLIPBOARD` on managed links. `configureServerCopyCommand` also leaves an existing server `copy-command` untouched. After an earlier Terminal session has installed the scoped `pbcopy` command, an xterm copy can still run `pbcopy`. Skip the copy-grant hooks when the selected UI has no clipboard sink.

4. **Detach, wipe, and uninstall still resolve the Darwin Terminal closer.** Reuse and Scope assigns closer selection to `terminalBackendFor` when constructing `TmuxController`. The issue requires `coord detach` to close xterm views and their PTYs, and forbids `osascript` under `ownerUi: xterm`. `defaultTerminalBackend.detachIssue` and `detachAllOwnerUiSync` call `detachIssue` without that factory. `resolveTerminalCloser` then uses `closeDarwinTerminalWindows` on Darwin whenever the caller did not inject a closer. Wipe and uninstall use those backend methods. A Mac xterm detach would still run `osascript`, and it would not close daemon PTYs unless the detach path itself selects the xterm closer. Pass the selected UI closer through backend detach and detach-all, and keep the Darwin closer only for `terminal`.

5. **`node-pty` is a required dependency, and `pnpm-workspace.yaml` is absent from the file map.** Reuse and Scope adds `node-pty` with the other runtime packages. The issue requires coord to keep running with the manual-attach fallback when `node-pty` is unavailable, and an implementation may change only approved paths. A required native dependency makes `pnpm install` fail when the build fails, which breaks Terminal users too. The baseline `pnpm-workspace.yaml` approves only the `esbuild` build; pnpm 12 refuses an unapproved package build. The implementation pin would then be unable to approve the `node-pty` build without an out-of-map edit. Make `node-pty` optional, list `pnpm-workspace.yaml`, and approve that build there.

### Codex — `9b6d418349cd8cc862fe5fbe48d07d307d3f7fa6`

6. **Browser views use a second linked session.** Reuse and Scope gives the browser its own link name, for example `coord-42-_xterm-codex`, and keeps ordinary names unchanged. The issue requires each browser terminal to run the same tmux attach command coord uses today against that agent's linked session, and it allows Terminal and browser viewers to attach at once during migration. Today's attach command targets `agentLinkName(session, agentId)`, which is `coord-N-<agent>`. A PTY that attaches to `coord-N-_xterm-codex` is not that linked session. Simultaneous viewing would also put the two UIs on different links, so a Terminal resize or window selection would not be the same client session the issue describes. Keep one link per agent and distinguish viewers on that link.

### Claude — `9cb7740cdc28d9692f0e43ea3020f52aed408a50`

7. **Attention maps every owner-released hold to `needs-decision`.** The attention table's second `needs-decision` row is "Any other hold the owner must release, or the watchdog's waiting report with no later activity." The issue defines `needs-decision` as a pending owner decision, and it requires unavailable evidence to render as `unknown` rather than a guess. Hold reasons on the baseline are `nudge-loop`, `delivery-uncertain`, `harness-gone`, `unobservable`, `vendor-wait`, and `vendor-failure`. A `nudge-loop` or `delivery-uncertain` hold is not an owner question. Followed as written, that chip would tell the owner a decision is waiting when the coordinator is only holding delivery. Map `needs-decision` from a pending `ownerQuestion` only, and send other holds to the matching listed state or to `unknown`.

Claude otherwise stays inside the issue: tmux remains the agent backend, Terminal stays the macOS default, the daemon is local and token-authenticated, and missing `node-pty` is a warning with manual fallback. The plan reuses the opener/closer/probe seam, existing readiness helpers, lock and path helpers, and current fixtures. New files are justified. The owner-view occupancy, clipboard-grant, detach-closer, optional native dependency, and permission-evidence changes match baseline failures that would otherwise break the acceptance examples. The PermissionRequest hooks are display evidence only and do not change nudge decisions.

## Conclusion

None of the three plans is ready to implement unchanged.

Claude is the closest. It records the baseline permission, occupancy, clipboard, detach, and packaging failures, and its file map can carry those repairs. It still needs `needs-decision` limited to a pending owner question.

Grok needs the permission path, same-link simultaneous viewers, clipboard-grant suppression, detach closer selection, and optional `node-pty` packaging before implementation.

Codex needs browser views to attach to the agent's existing linked session rather than a second `_xterm-` link.

All three plans keep workflow, nudges, and pane capture as the issue requires, and none replaces tmux. Grok's reuse claim is the one that leaves required owner-view behavior unimplemented.
