# Implementation comparison — issue 299: macOS Terminal profile provisioning

Bound implementation pins reviewed (complete worktrees, not diffs):

- grok: `44bf69a55b85d182faf400420c135bce5e7e0923`
- claude: `28174034d8353205c2d6388d4c6b9616b8c5248d`
- antigravity: `610a2be7e4ff932ccde8db7978c226243eb09df5`
- codex: `61b2bd7597bb51ce66d9253c54ec011d1080c75`
- muse: `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4`

## Comparison

All five implement the selected plan (`d6278487`) inside the identical 21-path product set (4 docs, 5 `src/` files plus new `src/terminalProfiles.ts`, 7 templates, 3 test files) with no extra files, no `Coordinator 1`, and no profiles-command surface. All five keep doctor reporting warnings-only, preserve saved `terminalProfile` values with the grok/muse/opencode `Basic` migration, gate live imports on a running Terminal, and extend the same three test files. They differ only in import mechanics and two edge behaviors below.

| Implementation | Import trigger | Doctor on opt-out | Custom-name handling |
| --- | --- | --- | --- |
| grok `44bf69a55b85d182faf400420c135bce5e7e0923` | pgrep-gated osascript, `close saving no` | warns | first-agent default donor |
| claude `28174034d8353205c2d6388d4c6b9616b8c5248d` | stdin script, in-script running check | warns | first-agent default donor |
| antigravity `610a2be7e4ff932ccde8db7978c226243eb09df5` | stdin script, `profileExists` loop | warns | first-agent default donor |
| codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75` | pgrep `-u` osascript, temp-profile rename | silent | temp file renamed in Terminal |
| muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` | pgrep-gated, `open -g` via shell | warns | first-agent default donor |

**F1 — codex (`61b2bd7597bb51ce66d9253c54ec011dd1080c75`) `src/install.ts:1049`: opting out silences the doctor.** The onboard path forwards `terminalProfileHost: options.terminalProfiles === false ? null : options.terminalProfileHost` to `doctor()`. Rule: `--no-terminal-profiles` governs writes; read-only `doctor` must still report drift. Concrete failure: a workspace installed with the flag never warns about missing profiles, so the owner learns nothing until agent windows open with the wrong look — the other four implementations warn in exactly this case. Smallest check: install with `terminalProfiles: false` and a host missing `Claude 1`, then assert `doctor()` still warns. Sketch of the fix: forward `options.terminalProfileHost` unchanged and let the null-host default decide.

**F2 — grok (`44bf69a55b85d182faf400420c135bce5e7e0923`) `src/terminalProfiles.ts:240`: stock profiles bypass the missing check.** `missingTerminalProfiles` filters configured names only against `host.installed()`; the stock-settings merge lives solely in `readInstalled`, not in the shared predicate. Rule: stock Terminal profiles (`Basic`, `Grass`, …) are always available and must never be reported missing, regardless of which host backs the check. Concrete failure: any host reporting only saved preferences — every test fake built to the documented `TerminalProfileHost` contract — makes `Basic` (the default for unknown agent ids, and any explicit choice) come back as missing, so `install` logs "no bundled Terminal profile for Basic" and `doctor` (`doctor.ts:554`) warns about a profile that needs no action. Smallest check: `missingTerminalProfiles({ installed: () => new Set() }, configWithBasicAgent)` must return `[]`. Sketch of the fix: consult the stock-settings directory inside `missingTerminalProfiles`, as the other four implementations do.

Template fidelity is equivalent across all five: every file carries `SFMono-Regular` 18pt, 80×70, only allowlisted keys, and a matching `<key>name</key>`. Grok and muse use the plan-table sRGB values (min pairwise distance 0.236); claude, antigravity, and codex use the owner's device-space values (min pairwise distance 0.193, Grok 1 vs Muse 1 closest). Both palettes satisfy the distinct-color guidance. The one open question shared by all five except codex is whether Terminal names a custom import from the file's contents or the filename (their temp files are all `profile.terminal`); codex alone renames the temp settings set after import. The plan-mandated real-macOS acceptance check must import a custom name and confirm which behavior holds.
