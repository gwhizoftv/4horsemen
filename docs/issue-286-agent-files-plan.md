# Issue 286 — Design and Implementation Plan: Communicating Coordinator Instructions and Hooks Without Overwriting Tracked Agent Files

> **Scope notice:** Issue #286 requests a design and proposed file list only ("No changes to the code base are to be made yet, just write the plan, including the proposed list of files to be changed"). This document is the sole deliverable of issue #286. All code, script, template, hook, and test modifications specified below belong to a subsequent owner-approved implementation issue.
>
> **Baseline pin:** Every repository citation below is verified against commit `2007c574a66db7ca519fc129fb57d1278e6ba120` (v0.0.105).

## Executive Summary & Hard Invariant

Today, `coord` communicates its coordination protocol and wires vendor lifecycle hooks by writing directly into well-known repository paths (`CLAUDE.md`, `AGENTS.md`, `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`, plus `GEMINI.md` and vendor configs in legacy `scripts/setup_*.sh`). Because `.git/info/exclude` cannot hide files that Git already tracks, onboarding a repository that tracks any of these files corrupts or dirties agent clones, deadlocks branch preparation and fast-forward sync, leaks machine-local hook paths into `git add -A`, or deletes product-owned files on `coord uninstall`.

**Hard Invariant for the follow-up implementation:** Default `coord install`, `coord onboard`, branch preparation, fast-forward sync, and `coord uninstall` write **zero bytes** to any tracked (or case-aliased tracked, in index or `HEAD`) `CLAUDE.md`, `AGENTS.md`, `AGENTS.MD`, `GEMINI.md`, `GEMINI.MD`, `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`, sidecar, launcher, or other product-owned agent path, and **never** set `skip-worktree` on tracked instruction or hook files.

**Recommended design in brief:**

1. **Move coordination instructions out of clones onto the existing action channel (Mandatory Phase 1):** Retire clone `AGENTS.md` overlays, `skip-worktree` choreography, and `CLAUDE.md` shims completely. Embed short digest-bound core invariants directly inside rendered `action.md`, write the full rendered protocol atomically to `protocol.md` beside `action.md` in each agent's existing runtime directory, and emit a concise owner-facing first-message example for `coord manual`.
2. **Preserve working untracked clone-local hooks with per-path ownership checks; keep tracked hook files read-only under an explicit Reduced Mode default (Mandatory Phase 1):** Keep existing marker-based merge and cleanup for **untracked** hook JSON files (preserving owner and vendor CLI edits), add per-path ownership proofs for sidecars, launchers, `.coord/` targets, and JSON deletion (with one-time first-upgrade adoption for pre-286 clones), and never touch **tracked** hook JSON files — running in a visibly reported Reduced Mode with fixed `src/shellGuard.ts` and `src/tmux.ts` behavior and documented scoped hold recovery.
3. **Gate isolated hook alternatives on live verification (Optional Phase 2):** Offer Claude `--settings <clone>/.coord/claude-settings.json` as an opt-in, live-verified path to regain full hooks/telemetry on tracked `.claude/settings.local.json` repos; document user-global dispatchers for Codex/Antigravity/Cursor strictly as unverified future options with explicit cross-workspace risks, canonical payload-agreement guardrails, and Reduced Mode fallback for all four vendors.

---

## 1. Baseline Failure Inventory

Every path named in issue #286 (`CLAUDE.md`, `AGENTS.MD`, `GEMINI.MD`, `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`), plus `.cursor/hooks.json` and related clone writers, was audited at baseline `2007c574a66db7ca519fc129fb57d1278e6ba120`:

| Target Path(s) | Baseline Writer / Cleaner | Concrete Failure When Product Tracks or Owns the File |
| --- | --- | --- |
| `CLAUDE.md` / `CLAUDE.MD` | `writeClaudeAgentsShim` (`src/agentsProtocol.ts:182–197`, called at `src/install.ts:523`), `clearClaudeAgentsShim` (`src/agentsProtocol.ts:199–210`, called at `src/install.ts:768`), `scripts/setup_claude.sh:37` | Unconditionally overwrites `<clone>/CLAUDE.md` with a 5-line `@AGENTS.md` shim, destroying product prose and dirtying the clone (`.git/info/exclude` cannot hide tracked files). `blockingDirtyPaths` (`src/prepareAgentBranch.ts:135–142`) then refuses branch checkout, `syncAgentClone` (`src/setupWorkspace.ts:420–459`) refuses fast-forward, and `coord uninstall` unconditionally calls `rmSync` (`src/agentsProtocol.ts:208`), **deleting** the tracked file. On case-insensitive volumes (macOS APFS / Windows NTFS), a tracked `CLAUDE.MD` is aliased and corrupted/deleted the same way. |
| `AGENTS.md` / `AGENTS.MD` (clone) | `writeCloneAgentsProtocol` (`src/agentsProtocol.ts:124–140`, called at `src/install.ts:522`), `agentsMdTracked` (`src/agentsProtocol.ts:38`), `liftCloneAgentsProtocol` (`src/agentsProtocol.ts:41–46`), `ensureAgentsMdSkipWorktree` (`src/agentsProtocol.ts:54–57`), `blockingDirtyPaths` (`src/prepareAgentBranch.ts:135–142`) | Appends a ~10 KB protocol block to `<clone>/AGENTS.md` and hides it with `skip-worktree`. On case-insensitive volumes, `git ls-files -- AGENTS.md` (`src/agentsProtocol.ts:38`) is case-sensitive and returns empty for tracked `AGENTS.MD`, so `AGENTS.MD` is mutated **without** `skip-worktree` and `blockingDirtyPaths` (exempting only exact `"AGENTS.md"`) deadlocks `coord start`. Even for exact `AGENTS.md`, `skip-worktree` breaks raw `git checkout`, requires lift/capture/restore across seven modules, hides legitimate issue edits to `AGENTS.md`, and can push large product files over Antigravity's 24 KB per-file rule cap. |
| `AGENTS.md` (product `--write-product`) | `writeProductAgentsProtocol` (`src/agentsProtocol.ts:142–179`), `uninstall` (`src/install.ts:802–818`) | Two unsafe uninstall paths: (1) `src/install.ts:802–808` unconditionally runs `rmSync` on product `AGENTS.md` whenever `stamp.wroteAgentsMd === true`, contradicting its comment at lines 799–801 and deleting human edits committed after install; (2) `src/install.ts:809–818` unconditionally runs `clearAgentsProtocolFile` whenever `stamp.wroteProductIgnore === true`, stripping a committed protocol block from a tracked product `AGENTS.md`. |
| `GEMINI.md` / `GEMINI.MD` | `scripts/setup_antigravity.sh:77–78` (`AGENT_IDENTITY.md` and `GEMINI.md`); `proposeProjectPolicy` (`src/setupWorkspace.ts:158–174`) | `scripts/setup_antigravity.sh:78` unconditionally overwrites `<clone>/GEMINI.md` (aliasing `GEMINI.MD` on case-insensitive volumes). *Note on policy classification:* `proposeProjectPolicy` (`src/setupWorkspace.ts:168–169`) already rejects uppercase `.MD` at `!path.endsWith(".md")` before checking basenames, so no policy change is needed for uppercase `AGENTS.MD` or `GEMINI.MD`. |
| `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json` | `agentLifecycleHookPath` (`src/agentHookSync.ts:17–30`), `syncAgentLifecycleHooks` (`src/agentHookSync.ts:206–225`, writing via `atomicWriteJson` at line 222; called at `src/install.ts:540`), `removeAgentLifecycleHooks` (`src/agentHookSync.ts:229–290`, `rmSync` at line 286; called at `src/install.ts:746`), `syncClaudeStatusLine` / `removeClaudeStatusLine` (`src/claudeStatusLine.ts:203–246`, called at `src/install.ts:547, 747`) | Writes merged coord lifecycle hooks and Claude status-line overrides directly into clone dot-directories. When tracked by the product, even a preserving JSON merge dirties Git's worktree (refusing `prepareAgentIssueBranches`, `syncAgentClone`, and `makeManualClonesBaseReady`), risks leaking machine-local paths (`/…/dist/main.js`, `--clone /…`) via `git add -A`, and risks `rmSync` deleting or reformatting tracked JSON on uninstall. Even for untracked shared JSON, stripping coord markers to `{}` triggers `rmSync` (`src/agentHookSync.ts:286`, `src/claudeStatusLine.ts:238`), which can delete an owner-created `{}` or `{"hooks":{}}` container. |
| `.claude/coord-statusline.{sh,json,lock}` & `start-<agent>.sh` | `claudeStatusLinePaths` (`src/claudeStatusLine.ts:34–43`), `syncClaudeStatusLine` (`src/claudeStatusLine.ts:217–220`), `removeClaudeStatusLine` (`src/claudeStatusLine.ts:240–242`), `writeAgentLauncher` (`src/setupWorkspace.ts:469–511`), `uninstall` (`src/install.ts:769–774`) | Even when `.claude/settings.local.json` is untracked, `src/claudeStatusLine.ts:217–220, 240–242` can overwrite, `chmod`, or `rmSync` tracked or owner-edited `.claude/coord-statusline.sh` / `.json` sidecars and recursively `rmSync` `.claude/coord-statusline.lock`. Similarly, `writeAgentLauncher` and `uninstall` (`src/install.ts:769–774`) rewrite or delete `start-<agent>.sh` without tracked-file or ownership checks. |
| `.coord/bin/git`, `.coord/containment-observation.json`, `.coord/verification/*.json` | `writeGitWrapper` (`src/setupWorkspace.ts:562–610`), `githooks/post-merge:55–79`, `recordContainmentProbe` / `ingestContainmentProbe` (`src/shellGuard.ts:20, 320–365`, write at line 338), `hookVerificationRecorder` / `createVerificationIngestor` (`src/verificationLog.ts:42, 51–129`, `unlinkSync` at lines 99, 103, 106, 113, 122) | `.coord/containment-observation.json` is written without tracked/owner collision checks and remains on disk after ingestion (becoming visible if `.coord/` exclude is removed on uninstall). `createVerificationIngestor` unlinks even invalid or foreign UUID-named JSON files inside `.coord/verification/`. Checking incoming conflicts only in `githooks/post-merge` runs too late to protect ignored files from a `git merge --ff-only` in `syncAgentClone` whose target commit begins tracking a generated path. |
| Legacy vendor configs | `scripts/setup_claude.sh:106` (`.claude/settings.json`), `scripts/setup_codex.sh:92, 102, 112` (`.codex/config.toml`, `.codex/rules/git.rules`, `.codex/codex-instructions.md`), `scripts/setup_cursor.sh:46, 74` (`.cursor/rules/coordination.mdc`, `working-style.mdc`) | Unconditionally overwrite clone files with `cat >` / `printf >` without checking tracked status, case aliases, or symlinks. |
| Clone exclude rules | `DEFAULT_CLONE_IGNORES` (`src/productIgnore.ts:35–52`), `scripts/setup_*.sh` (`AGENT_IGNORES`) | Excludes `/AGENTS.md` (line 39) and unanchored `CLAUDE.md` (line 40, hiding `CLAUDE.md` at any depth), plus blanket vendor directories (`.claude/`, `.codex/`, `.cursor/`, `.agents/`), hiding newly authored product files (such as `.codex/rules/project.rules` or a new `CLAUDE.md`) from ordinary `git add`. |

---

## 2. Verified Harness Capabilities vs. Pre-Implementation Live-Verification Gates

Mandatory Phase 1 depends **only** on existing verified coordinator mechanisms (action files, Git hooks, `.coord/bin/git`, `ready` receipts, and existing untracked clone-local hooks). Every optional Phase 2 isolated-hook or session-injection mechanism is explicitly separated below into verified local facts versus required live-verification gates:

| Harness | Locally Verified Facts (Planning Host) | Required Live-Verification Gate Before Optional Phase 2 |
| --- | --- | --- |
| **Claude Code** (`2.1.356`) | Reads `AGENTS.md` natively since 2.1.277; supports `--settings <file-or-json>`, `--append-system-prompt <prompt>` (`--append-system-prompt-file` referenced under `--bare` help), `--plugin-dir <path>`, and `SessionStart` hooks. Codebase coupling: `src/claudeStatusLine.ts:107–108` currently marks any launcher passing `--settings` as `"ambiguous"` and disables status-line telemetry; `src/tmux.ts:384–390, 406–413, 464–465` reads `editorMode` only from `.claude/settings.local.json` and falls back to Vim prelude `a` when no mode indicator is shown. | Live-verify `--settings <clone>/.coord/claude-settings.json` hook merging with a tracked `.claude/settings.local.json`, plus `statusLine` and `editorMode` precedence against project/local/user settings. Live-verify `--append-system-prompt-file` in interactive mode if session injection is ever pursued. |
| **OpenAI Codex CLI** (`0.179.0`) | Discovers `$CODEX_HOME/hooks.json` alongside project `.codex/hooks.json`; supports `SessionStart` hooks and `-p <profile>` layering `$CODEX_HOME/<name>.config.toml` (for `developer_instructions`; must **not** use `model_instructions_file`, which replaces rather than appends to the base prompt). | Live-verify hook merging between `$CODEX_HOME/hooks.json` and a tracked `.codex/hooks.json`, plus `SessionStart` `additionalContext` injection if ever pursued. |
| **Antigravity CLI (`agy`)** (`1.6.2` + built-in `agy-customizations` docs) | Discovers global customizations under `~/.gemini/config/` (including `hooks.json` and `plugins/`); supports `SessionStart` (`{"injectSteps": [{"systemMessage": {"systemMessage": "..."}}]}`) and `PreToolUse` (`{"decision": "allow"|"deny", "reason": "..."}`). Critical constraint (`agy-customizations/docs/hooks.md`): hook process `PWD` is the directory containing `hooks.json`, not the clone; workspace path arrives in stdin `cwd` and `workspacePaths`. | Live-verify `~/.gemini/config/plugins/` vs `~/.gemini/config/hooks.json` discovery and merging alongside a tracked `.agents/hooks.json`. |
| **Cursor CLI (`agent`)** | Documented to support `~/.cursor/hooks.json` alongside project `.cursor/hooks.json` and native `AGENTS.md`. **Host limitation:** on the planning host, `~/.local/bin/agent` and `~/.local/bin/cursor-agent` were symlinked to Grok Build TUI (`grok 2.0.21`), so **zero** Cursor CLI flags or global hook behaviors were live-verified here. | Live-verify on an actual Cursor CLI binary whether `~/.cursor/hooks.json` merges with a tracked `.cursor/hooks.json`, inspect `sessionStart` payload fields, and verify any prompt/rule flags before considering isolated Cursor hooks. |
| **Muse (`1.4.25`), OpenCode (`2.2.2`), Gemini** | No lifecycle hook sync in `src/agentHookSync.ts`; automated work uses `action.md` directly. | None required for Phase 1. |

---

## 3. Recommended Architecture

### Part A — Instruction Delivery (Mandatory Phase 1)

1. **Retire all clone instruction writes and `skip-worktree` machinery:**
   - Remove `writeCloneAgentsProtocol`, `writeClaudeAgentsShim`, `clearClaudeAgentsShim`, `liftCloneAgentsProtocol`, `ensureAgentsMdSkipWorktree`, `captureCloneAgentsProtocol`, `restoreCapturedAgentsProtocol`, `agentsMdDiffersOnlyByProtocol`, and `cloneAgentsProtocolState` from active install, branch preparation, sync, doctor, and run-loop paths (retaining only the bounded one-time migration helper in Part C.4 and `renderAgentsProtocolBlock` for `protocol.md` and opt-in `--write-product`).
   - Stop writing `AGENTS.md`, `CLAUDE.md`, or `GEMINI.md` into agent clones regardless of whether those files exist or are tracked.
2. **Deliver coordination instructions through the existing action channel:**
   - **Digest-bound core invariants inline in `action.md`** (`src/steps.ts`, `src/runLoop.ts:buildOrder`, `src/orderScaffold.ts`): replace the obsolete `skip-worktree` claim in `BRANCH_PREPARED_NOTE` (`src/steps.ts:62–66`) with a compact common instruction block rendered for every `InternalOrder` (including response ballots, reissues, and regenerated orders) using `agentLabel` (`src/setupWorkspace.ts`). State the actual agent label, prepared branch, commit prefix (for Git actions), no shared or peer commits, no hook bypasses (`--no-verify`, force-push, `core.hooksPath`), the exact scope of automated Git read restrictions (`git status`/`diff` and exported peer `git show`), the bound-input file rule and partial-export exception, and an instruction to read applicable project guidance (including root `AGENTS.md` if the harness did not auto-load it) and escalate conflicting branch/safety/submission rules before acting. Keep `CONTAINMENT_PROBE_NOTE` (`src/steps.ts:92–100`) on initial participation and conditional on harness restart or policy change thereafter.
   - **Canonical full reference protocol at `protocol.md` beside `action.md`** (`src/paths.ts:agentRuntimePaths`, `src/action.ts:writeAction`): add `protocol` to `AgentRuntimePaths` (`<issue>/agents/<agent>/protocol.md`) and optional `protocolPath` to `InternalOrder` (optional so previously saved orders still load). Have `writeAction` (`src/action.ts:402–414`) atomically write the rendered `templates/product/AGENTS.protocol.md` to `protocol.md` *before* atomically renaming `action.md` into place, so no published action can reference a missing file. Have `renderGitAction` (`src/action.ts:194–229`) and `renderResponseAction` (`src/action.ts:231–273`) open with a reference to `protocol.md` (read once per session and re-read after restart or context compaction).
   - *Why `protocol.md` beside `action.md` (rather than clone-local `.coord/PROTOCOL.md`):* Avoids adding another clone file to protect/exclude/clean up, requires no `githooks/post-merge` regeneration or new `--add-dir` grants, covers every participant identically (including Muse, OpenCode, and Gemini), keeps `action.md` concise while keeping core invariants digest-covered, and is scanned by `src/agentLanguage.ts` / `test/agentLanguage.test.ts`.
3. **Manual-mode instructions (`coord manual`):**
   - Because manual mode has no `action.md` and alternate-screen TUIs clear the bash launcher stdout banner before turn 1, print a short owner-facing first-message example in `src/cli.ts` and `scripts/lib/launcher.sh` using the actual agent label and branch pattern (for example: `"Use <agent>/<name> with the '<Label>: ' commit prefix, follow project checks, and do not create coordination evidence."`). Keep manual launch idle (never auto-start a turn) and retain `.git/hooks/` enforcement of branch ownership, commit prefix, and declared verification.
4. **Optional later session-level instruction injection (deferred out of Phase 1):**
   - Per-vendor session-level instruction injection (Claude `--append-system-prompt` / `--append-system-prompt-file`, Codex `SessionStart` `additionalContext` or `-p` profile `developer_instructions`, Antigravity `SessionStart` `injectSteps`) is explicitly deferred as an optional follow-up for manual sessions, gated on live CLI probes.
5. **Safe `--write-product` opt-in (fixing both uninstall data-loss paths):**
   - Keep `--write-product` strictly opt-in. Create a starter `AGENTS.md` only when the target path is absent, untracked, and non-case-aliased (skipping existing tracked or untracked product instructions instead of mutating them).
   - Guard **both** uninstall branches in `src/install.ts`:
     - `stamp.wroteAgentsMd === true` (`src/install.ts:802–808`): delete product `AGENTS.md` **only** if it is still untracked (case-insensitively) **and** byte-identical to the generated starter text; otherwise preserve it and report it in `kept`.
     - `stamp.wroteProductIgnore === true` (`src/install.ts:809–818`): **never** strip a committed protocol block from a tracked product `AGENTS.md`; strip only when untracked/uncommitted and unambiguously coord-added, otherwise preserve and report in `kept`.

---

### Part B — Lifecycle Hooks, Settings, Sidecars, Launchers & Shell Guard

#### B.1 Untracked Hook Files, Sidecars, and Launchers (Ordinary Repositories — Preserved + Hardened)

- **Preserve working marker-based merge/removal for untracked shared JSON:** When `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, or `.cursor/hooks.json` is **untracked** (case-insensitively against index and `HEAD`), keep existing `AGENT_LIFECYCLE_HOOK_MARKER`-based JSON merging and removal in `src/agentHookSync.ts` and `src/claudeStatusLine.ts`. Owner and vendor CLI additions to the same untracked file (e.g., Claude permission rules, custom handlers, `editorMode`, prior `statusLine`) remain preserved and never block future refreshes or uninstall cleanup.
- **Per-path ownership proofs for sidecars and launchers:** Independently check case-insensitive tracked status and `assertNoSymlink` for **every** generated file before write, `chmod`, or removal:
  - `.claude/coord-statusline.sh` and `.claude/coord-statusline.json` (`src/claudeStatusLine.ts:217–220, 240–242`) even when `.claude/settings.local.json` is untracked.
  - `start-<agent>.sh` (`writeAgentLauncher` in `src/setupWorkspace.ts:469–511` and `uninstall` in `src/install.ts:769–774`). Add a managed launcher marker comment (e.g., `# coord-managed-launcher`) in `scripts/lib/launcher.sh` going forward.
  - Use exclusive initial creation (`wx`) for absent files and record `{ path, sha256, mode, createdByCoord }` in private Git metadata (`.git/coord-owned.json`, inside the clone's `.git/` directory, never in the worktree). Once a record exists for a path, enforce its recorded digest and marker before replacing, `chmod`-ing, or deleting; if the path is tracked or edited after recording, skip mutation and report it in `kept`. For pre-286 clones lacking `.git/coord-owned.json`, apply the one-time first-upgrade adoption rule in Part C.4.
- **Relocate Claude's transient status-line lock:** Move `.claude/coord-statusline.lock` into private Git metadata (e.g., `<git-dir>/coord-claude-statusline.lock`) so `rmSync(..., { recursive: true })` never targets a directory inside `.claude/`.
- **Safe deletion of emptied untracked shared JSON:** Stripping coord markers down to `{}` (or Cursor's `{ version: 1 }`) does **not** prove coord originally created that file (the owner may have created `{}` or `{"hooks":{}}`). Delete an emptied untracked shared JSON file on uninstall **only** when `.git/coord-owned.json` records `createdByCoord: true` for that path; otherwise write back the owner's preserved container (or leave `{}` / `{"hooks":{}}` intact) without deleting it.

#### B.2 Tracked (or Case-Aliased Tracked) Hook Files — Default: Explicit Visible Reduced Mode

- **Zero mutation:** When a vendor's hook or settings file is present in the index or `HEAD` (including staged deletion, missing worktree copy, merge conflict, or case-equivalent spelling), coord **never** writes, merges, reformats, `chmod`s, hides with `skip-worktree`, untracks, or deletes it. Working bytes, file mode, and index entry remain 100% untouched. (For Claude, also skip writing `.claude/coord-statusline.{sh,json}` when `.claude/settings.local.json` is protected.)
- **Visible reporting distinct from drift:** Emit an explicit reduced-mode warning at `coord install`, `coord doctor` (as a distinct non-blocking advisory class separate from drift findings, so `coord onboard` still records its locator while genuine drift on untracked files or malformed JSON remains a blocking finding), and `coord run` startup (`inspectStartupAgent` in `src/doctor.ts:435–454`).
- **Exact Reduced Mode capability & recovery contract (presented clearly to the owner):**

| Category | Inactive / Lost in Reduced Mode | Retained & Active in Reduced Mode |
| --- | --- | --- |
| **Shell containment** | Native `PreToolUse` (Codex, Claude, Antigravity) / `beforeShellExecution` (Cursor) shell guard | `.git/hooks/` branch/prefix/verification enforcement; PATH `.coord/bin/git` wrapper |
| **Session & turn lifecycle** | `SessionStart` (fresh-session restart recovery), `SessionEnd`, `UserPromptSubmit` / `beforeSubmitPrompt` (prompt acknowledgment & automatic `delivery-uncertain` hold release), **turn-end & failure signals** (`Stop` for Codex/Claude/Cursor/Antigravity; Claude `StopFailure` failure/quota classification), tool-hook watchdog signals (`PreToolUse`/`PostToolUse`/`PreInvocation`/`PostInvocation`) | Terminal action delivery + `ready` receipts + pane/transcript stall watchdog; `coord next --issue <n>` pull reading |
| **Telemetry & composer** | Claude `statusLine` rate-limit telemetry & managed `editorMode: "normal"`; Cursor `afterAgentResponse` / `postToolUse` token-usage telemetry | Antigravity user-global status line (`~/.gemini/antigravity-cli/settings.json`, unaffected); `codexQuota` reads; workflow truth via `complete` + Git pins / response receipts |

- **Recovering from an existing `delivery-uncertain` hold without prompt-submit callbacks:**
  - `coord next --issue <n>` **only reads/prints** the current assignment (ordinary pull delivery) and **cannot release a hold**.
  - When a `delivery-uncertain` hold is raised in Reduced Mode (where `UserPromptSubmit` / `beforeSubmitPrompt` cannot auto-release it), the owner:
    1. Inspects the agent's terminal/pane and runs `coord status --issue <n>` to confirm whether the prompt landed and identify the exact `HOLD_ID`.
    2. Releases only that hold with the scoped command `coord resume --issue <n> --hold <HOLD_ID>` (or `--agent <agent>` when unambiguous, per `src/cli.ts:335, 1960`), separately from ordinary `coord next --issue <n>` pull reading.
- **Required dependent code updates for safe Reduced Mode:**
  - **`src/shellGuard.ts` (`containmentPolicy` lines 21–28; `recordContainmentProbe` lines 320–341):** `containmentPolicy` must bind **only** to active coord-managed hook policy, never hashing a foreign tracked hook file as coord policy. When native hooks are skipped in Reduced Mode (or `entry.sessionId` is absent because `SessionStart` never fired), `recordContainmentProbe` must record/report honest `unverified` coverage (binding against `.coord/bin/git` shim state only, without inventing hook coverage, throwing an unhandled error, or blocking `R1.join` / action completion), surfaced clearly in `coord status`, `coord doctor`, and startup diagnostics.
  - **`src/tmux.ts` (`readClaudeEditorMode` lines 406–413; `resolveNudgeKeys` lines 442–466):** When `.claude/settings.local.json` is tracked/protected without an explicit `editorMode` (and no Vim mode indicator is visible on screen), `resolveNudgeKeys` must **not** blindly fall back to `vimInsertPrelude` sending literal `a` (`src/tmux.ts:389, 465`), which types a stray `a` into a plain normal-mode composer. Read explicit `editorMode` read-only across settings layers (`.claude/settings.local.json` → `.claude/settings.json` → `~/.claude/settings.json` with `VITEST` home isolation) when present, suppress blind `a` fallback when editor mode is undetermined, and document safe `delivery: "pull"` (`coord next`) when interactive mode cannot be determined safely.

#### B.3 Optional Phase 2 Owner-Selectable Isolated Alternatives (Tracked Hook Files Only; Live-Gated)

Only if an owner explicitly wants full hooks/telemetry restored on a repository that tracks a hook file — **never** used on untracked hook files and **never** enabled before passing its live CLI verification gate:

1. **Claude Code (`--settings` — primary Phase 2 candidate):**
   - Write coord-managed hooks, `statusLine` tee, and `editorMode` into clone-local `.coord/claude-settings.json` (protected under Part C.2) and pass `--settings "$PWD/.coord/claude-settings.json"` in `scripts/lib/launcher.sh`.
   - Update `src/claudeStatusLine.ts:107` to recognize coord's own managed `--settings` path (still returning `"ambiguous"` if an unknown foreign `--settings` flag appears in the launcher) and update `src/tmux.ts:readClaudeEditorMode` to inspect `.coord/claude-settings.json` ahead of `.claude/settings.local.json`.
   - *Gate:* Live verification of hook merging with tracked `.claude/settings.local.json`, `statusLine` precedence, and `editorMode` precedence on real Claude Code.
2. **Codex, Antigravity, and Cursor (unverified optional alternatives — NOT default recommendation):**
   - Document optional clone-scoped user-global hook dispatchers (`$CODEX_HOME/hooks.json`, `~/.gemini/config/plugins/coord-lifecycle/hooks.json` or `~/.gemini/config/hooks.json`, `~/.cursor/hooks.json`) strictly as unverified options alongside their cross-workspace risks (host-wide `/bin/sh` pre-filter on unrelated sessions, shared registry concurrency/locking, alternate `CODEX_HOME` mismatches, and unverified Cursor CLI binary).
   - **Mandatory guardrails if ever implemented:**
     - Require **unambiguous canonical agreement** between the stdin payload's `cwd`/`workspacePaths` and a registered clone root before dispatching (never allowing a stale inherited `COORD_CLONE` environment variable to override payload workspace identity, and rejecting conflicting env vs payload with zero callbacks or injections).
     - Respect `home?: string | null` / `CODEX_HOME` overrides identically to `src/agentTrust.ts`.
     - Retain **Reduced Mode** as the guaranteed per-vendor fallback for **all four vendors** (Claude, Codex, Antigravity, **and Cursor**) whenever live verification fails, global hooks are unavailable, or the owner declines host-global hook edits.

---

### Part C — Case-Insensitive Tracked Checks, Complete `.coord/` Protection, Scoped Excludes, Exact-Proof Migration & Legacy Scripts

#### C.1 Shared Case-Insensitive Tracked-Path & Incoming-Tree Helpers (`src/gitExec.ts`)

Add focused helpers in `src/gitExec.ts` (avoiding a new module):
- `trackedPathInfo(repo, relativePath)`: inspects NUL-delimited `git ls-files -z` (index) and `git ls-tree -r -z --name-only HEAD` (`HEAD`) comparing normalized path components **case-insensitively** (catching `AGENTS.MD`, `CLAUDE.MD`, `GEMINI.MD`, and case-aliased dot-paths even on case-sensitive volumes), returning `{ inIndex, inHead, exactIndexPath, exactHeadPath, indexMatchesHead }`.
- `incomingTrackedCollisions(repo, targetRef, localPaths)`: compares `git ls-tree -r -z --name-only <targetRef>` case-insensitively against local ignored/generated paths **before** `git merge --ff-only` or `git checkout`.

#### C.2 Complete `.coord/` Ownership, Pre-Fast-Forward Checks, and Uninstall Cleanup

Cover **every** writer under `.coord/` — not only `.coord/bin/git` (`src/setupWorkspace.ts:562–610`, `githooks/post-merge:55–79`) and optional Phase 2 `.coord/claude-settings.json`, but also:
- `.coord/containment-observation.json` (`src/shellGuard.ts:20, 338, 346`), and
- `.coord/verification/*.json` (`src/verificationLog.ts:42, 68–73, 88–122`).

Required rules:
1. **At-use guards:** Before creating, writing, or unlinking any file under `.coord/`, run case-insensitive `trackedPathInfo`, `assertNoSymlink`, and ownership checks.
   - In `src/verificationLog.ts` (`createVerificationIngestor`, lines 99–122): **never** `unlinkSync` a tracked path, symlink outside coord ownership, or foreign/invalid UUID-named JSON file that fails coordinator envelope validation; warn and skip instead of deleting unknown files.
   - In `src/shellGuard.ts` (`recordContainmentProbe` / `ingestContainmentProbe`): verify `.coord/containment-observation.json` is untracked, non-symlink, and either absent (exclusive create) or previously owned by coord before writing, and record ownership so uninstall can remove it cleanly even after ingestion leaves it on disk.
2. **Pre-fast-forward & pre-checkout incoming-tree checks:** Run `incomingTrackedCollisions` **before** `git merge --ff-only` in `syncAgentClone` (`src/setupWorkspace.ts:420–459`) and before checkout in `src/prepareAgentBranch.ts` (never waiting for `githooks/post-merge`, which runs after a fast-forward has already collided with or overwritten ignored files). If an incoming commit starts tracking a local generated file, remove the local copy first only if its ownership proof matches; otherwise refuse before mutating.
3. **Uninstall ordering:** During `coord uninstall`, remove all coord-owned `.coord/` files (`.coord/bin/git`, genuine coord-owned `.coord/containment-observation.json`, drained coord `.coord/verification/` files, optional `.coord/claude-settings.json`, removing `.coord/` only if empty) **before** calling `clearCloneExclude` (`src/install.ts:766`) so no generated or probe file becomes visible as untracked after `.coord/` leaves `.git/info/exclude`. Preserve any foreign/owner file inside `.coord/` and report it in `kept`.

#### C.3 Scoped Clone Excludes (`src/productIgnore.ts`)

- Drop `/AGENTS.md` and `CLAUDE.md` from `DEFAULT_CLONE_IGNORES` (`src/productIgnore.ts:35–52`).
- Narrow vendor directory excludes from blanket `.claude/`, `.codex/`, `.cursor/`, `.agents/` to exact coordinator-generated local files plus vendor scratch/cache directories:
  - Keep `/start-*.sh`, `.coord/`, `.pnpm-store/`, `tags`, `directory_tree.md`.
  - Use targeted vendor paths: `/.claude/settings.local.json`, `/.claude/coord-statusline.sh`, `/.claude/coord-statusline.json`, `/.claude/tmp/`, `/.codex/hooks.json`, `/.codex/tmp/`, `/.cursor/hooks.json`, `/.cursor/tmp/`, `/.agents/hooks.json`, `/.agents/tmp/`.
- *Result:* Tool caches such as `.codex/tmp/` remain ignored (never blocking `prepareAgentIssueBranches`), while newly authored sibling product files (such as `.codex/rules/project.rules`, `.claude/settings.json`, or root `CLAUDE.md`/`AGENTS.md`) remain directly stageable via ordinary `git add` (noting that owners who prefer coarse vendor-directory ignores outside the managed block remain unaffected and can use `git add -f`).

#### C.4 Safe, Repeatable In-Place Migration & First-Upgrade Ownership Adoption

Run before sync, branch checkout, or exclude removal during `coord install`, `prepareAgentBranch`, and `coord uninstall` (idempotent on repeated runs):

1. **Legacy `AGENTS.md` overlay:** Check case-insensitively (`trackedPathInfo`), check `assertNoSymlink`, require **index matching `HEAD`** and file mode matching `HEAD`:
   - If working bytes **already equal `HEAD:AGENTS.md` byte-for-byte** (even if `HEAD` itself holds a committed protocol block from `--write-product`), clear **only** the `skip-worktree` bit and leave bytes untouched.
   - Otherwise, because `templates/product/AGENTS.protocol.md` will change in the follow-up issue, recognize the old pre-286 protocol by requiring **both**: (a) stripping `AGENTS_PROTOCOL_MARKERS` yields exact byte equality with `HEAD:AGENTS.md`, **and** (b) the stripped block's SHA-256 matches a frozen known legacy pre-286 protocol digest set stored in `src/agentsProtocol.ts`. Only then clear `skip-worktree` and restore `HEAD:AGENTS.md`.
   - If staged edits, hidden non-protocol edits, mode mismatch, unrecognized protocol bytes, or incomplete markers exist: change nothing, name the file, stop before conflicting sync/checkout, and print actionable recovery steps.
   - Delete an untracked `AGENTS.md` only if its entire bytes match a known legacy protocol block.
2. **Legacy `CLAUDE.md` shim:** Check case-insensitively against index and `HEAD`; act **only** when working bytes equal the exact 5-line legacy shim (`src/agentsProtocol.ts:185`):
   - If **untracked** (case-insensitively): delete it (preventing it from becoming an untracked dirty file after `CLAUDE.md` leaves `DEFAULT_CLONE_IGNORES`).
   - If **tracked** (including `CLAUDE.MD`), index matches `HEAD`, mode matches `HEAD`, and `HEAD`'s bytes differ from the shim: restore `HEAD`'s exact copy.
   - Otherwise leave untouched and report.
3. **Legacy coord handlers already merged into tracked hook files:** Inspect read-only. Do **not** rely solely on parsed-JSON handler filtering (which would silently discard a formatting-only edit or an owner-edited managed command). Instead, require index matching `HEAD`, mode matching `HEAD`, and **exact raw byte equality** between the working file and the known legacy serialized render (`plannedDocument` applied to `HEAD`'s parsed JSON with `atomicWriteJson` serialization — plus legacy Claude `statusLine` tee render when present — using the clone's recorded `coord.cliEntry`) before restoring `HEAD`'s exact bytes. On any byte mismatch (formatting-only diff, edited command, or ambiguous copy), refuse without mutating and instruct owner recovery.
4. **One-time first-upgrade ownership adoption for generated files in pre-286 clones (when no `.git/coord-owned.json` record exists yet):** Applies strictly to untracked, non-case-aliased, non-symlink regular files so upgrading an established workspace continues refreshing launchers, Claude telemetry, and Git shims and cleans them on uninstall:
   - **`start-<agent>.sh`**: replace with the newly rendered template (carrying `# coord-managed-launcher`) as today; if prior bytes differed from the rendered template, save and log a private backup under `<git-dir>/coord-backups/` (outside the worktree) before writing, then record the new digest in `.git/coord-owned.json`.
   - **`.claude/coord-statusline.sh` and `.claude/coord-statusline.json`**: adopt and record their digests in `.git/coord-owned.json` when the manifest parses as a valid coordinator manifest (`version: 1`, `marker: AGENT_LIFECYCLE_HOOK_MARKER`) **and** the wrapper carries `AGENT_LIFECYCLE_HOOK_MARKER`; otherwise leave untouched and report in `kept`.
   - **`.coord/bin/git`**: accept the existing `# coord-managed-git-wrapper` marker (`GIT_WRAPPER_MARKER`) as adoption proof and record its digest in `.git/coord-owned.json`.
   - **Post-adoption enforcement**: once a `.git/coord-owned.json` entry exists for a path, enforce its recorded digest + marker strictly on every subsequent refresh and uninstall (preserving owner edits made after adoption).

#### C.5 Legacy Standalone Setup Scripts

Update `scripts/setup_common.sh`, `scripts/setup_claude.sh`, `scripts/setup_codex.sh`, `scripts/setup_cursor.sh`, and `scripts/setup_antigravity.sh`:
- Remove unconditional writes to `CLAUDE.md`, `GEMINI.md`, and `AGENT_IDENTITY.md`, and remove outdated shared-branch startup checklists.
- Align `AGENT_IGNORES` with Part C.3 (no root instruction ignores; keep scratch `tmp/` paths).
- Add one shared case-insensitive tracked-file and symlink preflight in `scripts/setup_common.sh` (reusing the built coordinator CLI helper pattern already used by `common_configure_trust`) that refuses to overwrite any tracked or foreign `.claude/settings.json`, `.claude/hooks/git-guard.sh`, `.codex/config.toml`, `.codex/rules/git.rules`, `.codex/codex-instructions.md`, or `.cursor/rules/*.mdc` (skipping dependent groups atomically when any target is protected and keeping `--dry-run` inert).

---

## 4. Alternatives Evaluated and Rejected

| Alternative | Why Rejected |
| --- | --- |
| **1. `skip-worktree` overlays on tracked hook files** (`.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`) | Can discard staged or formatting-only edits during lift/checkout; produces false-dirty refusals on valid minimal inputs like `{"hooks":{}}` (where `removeAgentLifecycleHooks` strips empty `hooks`); lacks `home`/`launcher` plumbing for Claude status-line restoration in `prepareAgentBranch.ts`; breaks raw `git checkout`/`git pull`; prevents agents from committing legitimate issue edits to tracked hook files. |
| **2. Whole-file byte-digest ownership on untracked shared settings JSON** | Adding an unrelated permission rule or owner handler to an untracked `.claude/settings.local.json` or `.codex/hooks.json` changes the digest and permanently revokes coord's ability to refresh or uninstall its own marked handlers, regressing existing behavior (`test/agentHookSync.test.ts`). Keep marker-based merge/removal for untracked shared JSON and limit strict digest/creation proofs to sidecars, launchers, exclusive `.coord/` files, and JSON deletion. |
| **3. Unconditionally moving hooks to user-global config for every install** | Untracked clone-local hooks already work without cross-workspace state, shared-registry write races, alternate `CODEX_HOME` mismatches, or running a shell pre-filter on every unrelated session on the host. Retained only as an unverified optional Phase 2 alternative with strict canonical payload-agreement guardrails. |
| **4. Refusing in-place migration of pre-286 clones (requiring fresh clone roots & runtimes)** | Forces every existing operator to rebuild clones and runtimes when index-matches-`HEAD` + mode + frozen legacy digest / exact serialized render checks prove lossless in-place migration. |
| **5. Per-clone ephemeral vendor homes (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `CURSOR_CONFIG_DIR`, `HOME` under `.coord/`)** | Breaks or races with OAuth token refresh, Keychain/session history, `codexQuota` bindings, `~/.claude.json` trust/transcripts, Antigravity's shared local server and user status-line wrapper, and Cursor workspace trust markers. |
| **6. In-place vendor override files (`CLAUDE.local.md`, `AGENTS.override.md`, `.agents/rules/coord.md`, `.cursor/rules/coord.mdc`)** | Codex's `AGENTS.override.md` **replaces** rather than merges with `AGENTS.md` (silently dropping product instructions); repos can still track those filenames; markdown overrides do not solve tracked hook JSON files. |
| **7. Mandatory per-vendor `SessionStart` / CLI-flag instruction injection in Phase 1** | Adds unverified per-vendor flag/schema dependencies in Phase 1 when action-delivered invariants + `protocol.md` + manual-mode owner guidance already work uniformly across all harnesses. Deferred as an optional follow-up. |
| **8. Implementing code changes directly inside issue #286** | Explicitly forbidden by issue #286 ("No changes to the code base are to be made yet, just write the plan, including the proposed list of files to be changed"). |

---

## 5. Exact Proposed File Map for the Follow-Up Implementation

> **Reminder:** None of the files below are changed in issue #286. This is the proposed file list for the follow-up implementation issue, organized into two phases. Zero new modules are required in `src/` (tracked-path, incoming-tree, and private `.git/coord-owned.json` helpers join `src/gitExec.ts` and `src/productIgnore.ts`).

### Phase 1 — Core Non-Destructive Delivery, Protection, Migration & Reduced Mode

#### Source files to modify (`src/`)

- `src/gitExec.ts` — add case-insensitive `trackedPathInfo` (`git ls-files -z` + `git ls-tree -r -z --name-only HEAD` + index-matches-`HEAD` + mode) and `incomingTrackedCollisions` helpers.
- `src/productIgnore.ts` — drop `/AGENTS.md` and `CLAUDE.md` from `DEFAULT_CLONE_IGNORES`; narrow vendor directory ignores to coordinator-generated local files and `tmp/` scratch paths; add private `.git/coord-owned.json` read/write ownership-record helper (reusing `atomicWriteJson` / `sha256`).
- `src/paths.ts` — add `protocol` (`<issue>/agents/<agent>/protocol.md`) to `AgentRuntimePaths` in `agentRuntimePaths`.
- `src/action.ts` — update `writeAction` to atomically write `protocol.md` before renaming `action.md`; update `renderGitAction` and `renderResponseAction` to announce `protocol.md` with reread-after-restart/compaction guidance.
- `src/steps.ts`, `src/orderScaffold.ts`, `src/runLoop.ts` — replace `skip-worktree` claims in `BRANCH_PREPARED_NOTE` and scaffolds with compact digest-bound core invariants rendered in `buildOrder` (reusing `agentLabel`), optional `protocolPath` on `InternalOrder`, and project-guidance/escalation reminders; remove obsolete `AGENTS.md` overlay recovery logs in `src/runLoop.ts:1231`.
- `src/agentsProtocol.ts` — retire clone overlay and `CLAUDE.md` shim writers; keep `renderAgentsProtocolBlock` for `protocol.md` and safe opt-in `--write-product`; add frozen known pre-286 legacy protocol SHA-256 digests and idempotent in-place migration for legacy `AGENTS.md` overlays and `CLAUDE.md` shims.
- `src/agentHookSync.ts` — add case-insensitive tracked-file and symlink preflights leaving tracked hook files strictly read-only (returning a distinct reduced-mode skipped outcome); keep marker-based merge/removal for untracked shared JSON; require creation proof in `.git/coord-owned.json` before deleting an emptied shared JSON file; add exact raw-byte legacy-render migration helper for tracked hook files; report reduced mode distinctly in `inspectAgentLifecycleHooks`.
- `src/claudeStatusLine.ts` — skip tee installation when `.claude/settings.local.json` is tracked; enforce per-path tracked/symlink/ownership checks and first-upgrade adoption on `.claude/coord-statusline.{sh,json}`; relocate transient lock into private Git metadata; require creation proof before deleting emptied `.claude/settings.local.json`.
- `src/shellGuard.ts` — update `containmentPolicy` to bind only to active coord-managed policy (never hashing a foreign tracked hook file); update `recordContainmentProbe` to report honest unverified coverage without failing when hooks or `sessionId` are absent in Reduced Mode; add tracked/symlink/ownership checks on `.coord/containment-observation.json`.
- `src/verificationLog.ts` — enforce at-use tracked/symlink/ownership checks before writing or unlinking files in `.coord/verification/`; stop unlinking invalid or foreign UUID-named files in `createVerificationIngestor`.
- `src/tmux.ts` — update `readClaudeEditorMode` and `resolveNudgeKeys` to read explicit `editorMode` read-only across settings layers and avoid blind Vim `a` prelude injection into plain normal-mode composers when `.claude/settings.local.json` is protected without `editorMode` and no screen mode indicator is shown.
- `src/prepareAgentBranch.ts` — remove `AGENTS.md` lift/capture/restore/`skip-worktree` assertions and the `AGENTS.md` exception in `blockingDirtyPaths`; run safe legacy migration and `incomingTrackedCollisions` checks before checkout/base reset/manual cleanup.
- `src/setupWorkspace.ts` — remove `liftCloneAgentsProtocol` before `syncAgentClone`; run `incomingTrackedCollisions` before `git merge --ff-only`; enforce per-path tracked/symlink/ownership + first-upgrade adoption (with private `<git-dir>/coord-backups/` backup) in `writeAgentLauncher` and `writeGitWrapper`. Leave `proposeProjectPolicy` unchanged for `.MD`.
- `src/install.ts` — stop calling clone overlay / `CLAUDE.md` shim writers; run safe legacy migration and first-upgrade adoption; guard `start-<agent>.sh` removal (`lines 769–774`) and **both** `--write-product` uninstall branches (`wroteAgentsMd` at lines 802–808 and `wroteProductIgnore` at lines 809–818); remove coord-owned `.coord/` files (including genuine probe files) **before** removing `.coord/` from `.git/info/exclude`; report skipped tracked hook integrations distinctly from drift.
- `src/doctor.ts` — distinguish reduced-mode skipped tracked hook integrations (non-blocking warning) from drift findings; report leftover legacy `AGENTS.md` overlays, `CLAUDE.md` shims, or `.coord/` ownership conflicts; surface reduced-mode coverage in `inspectStartupAgent`.
- `src/cli.ts` — replace obsolete `AGENTS.md` `skip-worktree` recovery messages (`lines 867–868, 1839–1840`); emit the concise owner first-message example for `coord manual`; document scoped `coord resume --issue <n> --hold <HOLD_ID>` recovery alongside reduced-mode status output.
- `src/agentLanguage.ts` — include rendered `protocol.md` in agent-facing language checks; retire `AGENTS.md` overlay-stripping assumptions once clones migrate.

#### Scripts, Hooks & Templates to modify

- `scripts/lib/launcher.sh` — add `# coord-managed-launcher` marker in `write_launcher`; print the concise manual-mode first-message hint; enforce tracked/ownership check before refreshing `.coord/bin/git`.
- `githooks/post-merge` — honor tracked/ownership checks before regenerating `start-<agent>.sh` or `.coord/bin/git`.
- `templates/product/AGENTS.protocol.md` & `templates/product/AGENTS.md` — remove `skip-worktree` rules and align wording with action-delivered `protocol.md` and manual-mode guidance.

#### Existing Test Files to extend (`test/`)

- `test/install.test.ts`, `test/onboard.test.ts`, `test/agentHookSync.test.ts`, `test/prepareAgentBranch.test.ts`, `test/wipeIssue.test.ts`, `test/doctor.test.ts`, `test/shellGuard.test.ts`, `test/verificationRunner.test.ts`, `test/tmux.test.ts`, `test/action.test.ts`, `test/orderScaffold.test.ts`, `test/runLoop.test.ts`, `test/agentLanguage.test.ts`, `test/cli.test.ts`, `test/verify-config.test.ts`.

### Phase 2 — Optional Verified Claude `--settings` Isolation, Legacy Setup Scripts & Docs

- `src/claudeStatusLine.ts`, `src/agentHookSync.ts`, `src/tmux.ts`, `src/shellGuard.ts`, `scripts/lib/launcher.sh` — **only after passing the live Claude Code `--settings` gate**, add opt-in `.coord/claude-settings.json` support for tracked `.claude/settings.local.json` repos (recognizing coord's managed `--settings` path while still rejecting foreign `--settings` flags).
- `scripts/setup_common.sh`, `scripts/setup_claude.sh`, `scripts/setup_codex.sh`, `scripts/setup_cursor.sh`, `scripts/setup_antigravity.sh` — remove unconditional `CLAUDE.md`/`GEMINI.md`/`AGENT_IDENTITY.md` overwrites, align excludes, and add the shared case-insensitive tracked-file preflight.
- `docs/setup-workspace.md`, `docs/coord-driver.md`, `docs/repo-map.md`, `docs/analytics.md` — document action-delivered `protocol.md`, Reduced Mode + scoped hold recovery, migration/adoption behavior, and manual-mode guidance.

### Existing Code & Fixtures Reused

Reuses `git`/`gitDir` (`src/gitExec.ts`), `sha256` (`src/hash.ts`), `assertNoSymlink`/`containedPath`/`agentRuntimePaths` (`src/paths.ts`), `applyDelimitedBlock`/`removeManagedBlock`/`writeManagedIgnoreFile`/`clearManagedIgnoreFile` (`src/productIgnore.ts`), `atomicWriteJson` (`src/state.ts`), `readDocument`/`isObject`/`shellQuote`/`AGENT_LIFECYCLE_HOOK_MARKER` (`src/agentHookSync.ts`), `renderAction`/`writeAction` (`src/action.ts`), `agentLabel` (`src/setupWorkspace.ts`), `makeProduct`/`git` (`test/support/workspaceFixture.ts`), and existing `home` isolation patterns (`src/agentTrust.ts`).

---

## 6. Follow-Up Verification & Test Strategy

### Focused Automated Tests (All Extending Existing Test Files)

Each test group below exposes a concrete baseline failure today and must pass after the follow-up implementation:

1. **Clean tracked collision matrix (`test/install.test.ts`, `test/onboard.test.ts`):**
   - Separate fixtures for case variants that cannot coexist on case-insensitive volumes (`CLAUDE.md` vs `CLAUDE.MD`, `AGENTS.md` vs `AGENTS.MD`, `GEMINI.md` vs `GEMINI.MD`), plus tracked `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`, minimal `{"hooks":{}}` containers, and tracked `start-<agent>.sh`.
   - Assert every tracked file stays byte-, mode-, and index-identical through dry-run, install, reinstall, and uninstall with **clean** `git status --porcelain`, and assert `coord onboard` still records its locator while warning visibly about skipped tracked hook integrations.
2. **Pre-dirtied tracked collision matrix (`test/install.test.ts`, `test/prepareAgentBranch.test.ts`):**
   - Separate fixture with staged edits and formatting-only working-tree diffs on tracked instruction and hook files.
   - Compare against the fixture's **initial** porcelain status, index entries, modes, and working bytes before and after dry-run, install, reinstall, and uninstall (asserting zero mutation, not empty status), and assert `prepareAgentIssueBranches` refuses before a conflicting checkout.
3. **Safe `--write-product` lifecycle (`test/install.test.ts`):**
   - Cover both uninstall branches: (a) `wroteAgentsMd === true` preserves an owner-edited/committed product `AGENTS.md` and deletes only an unchanged untracked starter; (b) `wroteProductIgnore === true` (`src/install.ts:809–818`) never strips a committed protocol block from a tracked product `AGENTS.md`.
4. **Repeatable in-place legacy migration & first-upgrade adoption (`test/install.test.ts`, `test/agentHookSync.test.ts`):**
   - Exact-match legacy `skip-worktree` `AGENTS.md` (matching frozen pre-286 digest, index == `HEAD`, mode == `HEAD`) lifts cleanly; a clone whose `AGENTS.md` index and working bytes already match `HEAD` (including a committed protocol block) clears only the `skip-worktree` bit; staged/hidden edits refuse and preserve.
   - Untracked exact-match `CLAUDE.md` shim is deleted; tracked `CLAUDE.MD` overwritten by the old shim is restored from `HEAD`.
   - Genuine legacy merged tracked hook file matching exact legacy serialized `plannedDocument` bytes is restored to `HEAD`; a formatting-only edit or edited managed command on that file is refused and preserved.
   - Pre-286 clone with no `.git/coord-owned.json` record adopts untracked `start-<agent>.sh` (saving and reporting a private backup under `<git-dir>/coord-backups/` when prior bytes differed), valid legacy Claude sidecars (valid manifest + marked wrapper), and marked `.coord/bin/git`; a second install is a no-op with strict digest enforcement active; uninstall removes adopted files with zero untracked leftovers; a second migration run is a no-op.
5. **Untracked shared JSON, sidecars & launchers (`test/agentHookSync.test.ts`, `test/install.test.ts`):**
   - Preserve an owner handler, Claude permission rule, `editorMode`, and prior `statusLine` across CLI path refresh and uninstall.
   - Preserve an owner-created `{}` or `{"hooks":{}}` container on uninstall (delete only with creation proof in `.git/coord-owned.json`).
   - Collision test with **untracked** `.claude/settings.local.json` paired with a tracked or owner-edited `.claude/coord-statusline.sh` or `.claude/coord-statusline.json` sidecar (and tracked/edited `start-<agent>.sh`), plus symlinked parent refusal.
   - If optional Phase 2 global dispatchers are ever implemented: conflicting `COORD_CLONE` env vs stdin `cwd`/`workspacePaths` produces zero callbacks or injections.
6. **Complete `.coord/` protection, fast-forward checks & post-probe uninstall (`test/install.test.ts`, `test/shellGuard.test.ts`, `test/verificationRunner.test.ts`):**
   - Owner collisions on `.coord/bin/git`, `.coord/containment-observation.json`, and `.coord/verification/<uuid>.json` (assert `createVerificationIngestor` preserves invalid/foreign UUID files instead of unlinking them).
   - Uninstall after a real containment probe removes owned `.coord/` artifacts before removing `.coord/` from `.git/info/exclude`, leaving clean porcelain status.
   - `syncAgentClone` checks incoming paths before `git merge --ff-only` and refuses/protects when `origin/<base>` begins tracking a generated path.
7. **Scoped excludes (`test/install.test.ts`, `test/verify-config.test.ts`):**
   - Assert generated local hook files and `.codex/tmp/` remain ignored while newly authored sibling files (e.g., `.codex/rules/project.rules`) and root `CLAUDE.md`/`AGENTS.md` remain visible and stageable, preserving owner exclude lines.
8. **Clean branch switches & wipe (`test/prepareAgentBranch.test.ts`, `test/wipeIssue.test.ts`):**
   - Clean switches between commits with differing tracked `AGENTS.md` / `CLAUDE.md` / hook JSON match the destination commit's tree without `skip-worktree`; same-branch WIP survives; incoming collisions refuse before destructive work.
9. **Reduced Mode dependent behavior (`test/doctor.test.ts`, `test/shellGuard.test.ts`, `test/tmux.test.ts`, `test/runLoop.test.ts`, `test/cli.test.ts`):**
   - `doctor` distinguishes reduced-mode skipped tracked hook integrations from drift findings; `containmentPolicy` never hashes foreign tracked hook bytes; `recordContainmentProbe` records unverified coverage cleanly without hooks/`sessionId`.
   - `readClaudeEditorMode` / `resolveNudgeKeys` do not emit literal Vim `a` into a plain normal-mode composer when `.claude/settings.local.json` is protected without `editorMode` and no screen indicator exists, while honoring explicit modes.
   - Two-action handoff succeeds via `ready` receipts with zero native lifecycle callbacks; CLI output covers manual-mode owner first-message guidance and scoped `coord resume --issue <n> --hold <HOLD_ID>` hold recovery.
10. **Action delivery & agent-facing language (`test/action.test.ts`, `test/orderScaffold.test.ts`, `test/agentLanguage.test.ts`):**
    - `writeAction` writes `protocol.md` atomically before `action.md` for both Git and response actions; core invariants appear with no `skip-worktree` overlay claims; `protocol.md` and updated templates pass `test/agentLanguage.test.ts`.

### Focused Follow-Up Commands

```sh
pnpm test:fast test/prepareAgentBranch.test.ts test/doctor.test.ts test/shellGuard.test.ts test/verificationRunner.test.ts test/tmux.test.ts test/action.test.ts test/orderScaffold.test.ts test/runLoop.test.ts test/agentLanguage.test.ts test/verify-config.test.ts
pnpm test:system test/install.test.ts test/onboard.test.ts test/agentHookSync.test.ts test/wipeIssue.test.ts test/cli.test.ts
```

Final acceptance uses the repository's declared `pnpm check:fast` (commit hook) and `pnpm check` (build + `check:fast` + `test:e2e`), plus live CLI smoke tests against a throwaway repository tracking all six issue-named files before enabling any Phase 2 isolated-hook option.

---

## 7. Risks, Mitigations, and Open Pre-Implementation Checks

- **Reduced hook coverage on tracked hook files:** Leaving tracked `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, or `.cursor/hooks.json` untouched trades away native shell guards, `SessionStart`/`UserPromptSubmit`/`Stop`/`StopFailure` callbacks, and Claude/Cursor telemetry in default Reduced Mode. *Mitigation:* Surface Reduced Mode visibly in install, doctor, and startup (distinct from drift), fix `src/shellGuard.ts` and `src/tmux.ts`, keep Git hooks + `.coord/bin/git` + `ready`-receipt delivery + `coord next` pull intact, document `coord status --issue <n>` + scoped `coord resume --issue <n> --hold <HOLD_ID>` for `delivery-uncertain` hold recovery, and offer live-verified Phase 2 Claude `--settings` isolation as an explicit owner choice.
- **Agents skipping external `protocol.md` or missing manual-mode rules:** Moving rules out of root `AGENTS.md` removes automatic harness loading. *Mitigation:* Put compact critical invariants inline inside every digest-bound `action.md` (with `protocol.md` beside it for full reference and post-compaction reread), enforce branch/prefix/check rules deterministically in Git hooks and `.coord/bin/git`, and print a ready-to-paste owner first-message example for `coord manual`.
- **Data loss during migration, adoption, fast-forward, or uninstall:** Blindly lifting `skip-worktree`, deleting `CLAUDE.md`, stripping product `AGENTS.md`, unlinking unknown UUID files in `.coord/verification/`, or deleting empty shared JSON containers can destroy owner or tracked data. *Mitigation:* Require case-insensitive `git ls-files -z` + `HEAD` checks, symlink checks, index-matches-`HEAD` + mode checks, exact frozen-legacy-render equality for migration, per-path ownership proofs and private `<git-dir>/coord-backups/` backups on first-upgrade adoption, pre-fast-forward incoming-tree checks, and uninstall cleanup of owned `.coord/` files before removing `.coord/` from `.git/info/exclude`.
- **Scoped vendor excludes exposing unignored tool caches:** Narrowing `.codex/`/`.claude/` excludes could expose a future vendor cache outside `tmp/`. *Mitigation:* Explicitly keep all known scratch `tmp/` paths and generated hook/settings paths excluded while keeping sibling product files stageable, and test both together.
- **Unverified vendor behavior for optional Phase 2 options:** Claude `--settings` precedence and Codex/Antigravity/Cursor user-global hook merging (especially Cursor, whose `agent` binary was shadowed by Grok on this planning host) are not yet live-verified. *Mitigation:* Keep Phase 1 100% free of unverified vendor behavior, gate Phase 2 behind live probes, require canonical stdin `cwd`/`workspacePaths` agreement for any global dispatcher, and preserve Reduced Mode as the fallback for all four vendors.
- **This repository's own tracked `AGENTS.md`:** Once the follow-up implementation lands, the owner should separately trim the legacy duplicated `skip-worktree` prose from this repository's tracked `AGENTS.md` outside an active `skip-worktree` clone.
