#!/usr/bin/env bash
# setup_claude.sh — set up the Claude Code agent clone.
# Run from the root of your MASTER repo:
#   ./scripts/setup_claude.sh [-n|--dry-run] [--force] [shared_branch] [remote_name]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ----------------------------------------------------- vendor parameters ---
AGENT_NAME="claude"
AGENT_LABEL="Claude"
AGENT_IGNORES=(".claude/" "CLAUDE.local.md")

# shellcheck source=setup_common.sh
source "$SCRIPT_DIR/setup_common.sh"

common_parse_args "$@"
common_detect_repo
common_ensure_agents_md
common_clone_agent
common_sync_clone
common_detect_project
common_write_gitignore
common_install_hooks
common_write_start_sh
common_configure_trust

# ======================= Claude-specific setup below =======================

if $DRY_RUN; then
  echo "DRY-RUN: would write .claude/settings.json, PreToolUse guard, MCP servers."
  exit 0
fi

mkdir -p "$CLONE_DIR/.claude/tmp" "$CLONE_DIR/.claude/hooks"

# --- PreToolUse guard: hard enforcement inside Claude Code itself, so even a
#     confused model can't bypass the git hooks. Exit code 2 blocks the tool
#     call and feeds stderr back to Claude.
cat > "$CLONE_DIR/.claude/hooks/git-guard.sh" <<EOF
#!/usr/bin/env bash
# PreToolUse guard for Bash tool calls. Reads the tool-call JSON on stdin.
SHARED_BRANCH="$SHARED_BRANCH"
EOF
cat >> "$CLONE_DIR/.claude/hooks/git-guard.sh" <<'GUARD'
input=$(cat)

block() { echo "BLOCKED by git-guard: $1" >&2; exit 2; }

if grep -qE -- '--no-verify' <<<"$input"; then
  block "--no-verify is forbidden. Fix what the hook complained about instead."
fi
if grep -qE 'hooksPath' <<<"$input"; then
  block "modifying git hook configuration is forbidden."
fi
if grep -qE 'git[^;|&]*push[^;|&]*(--force|--force-with-lease|-f([[:space:]]|\\\\|$))' <<<"$input"; then
  block "force-push is forbidden."
fi
# End boundary includes \" and \\ because the command arrives JSON-encoded.
if grep -qE "git[^;|&]*push[^;|&]*[[:space:]]($SHARED_BRANCH|issue-[0-9]+/final)([[:space:]\"\\\\:]|$)" <<<"$input"; then
  block "pushing '$SHARED_BRANCH' or an issue-*/final branch is forbidden; only the human merges those."
fi
# Automated issues only. settings.json cannot express this because it is static
# per clone, and a blanket deny would also cover owner-driven manual sessions,
# which stay unrestricted by design. .coord/bin/git is the hard enforcement; this
# refuses earlier, with a message that says where to read instead.
if [[ "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ ]]; then
  if grep -qE '"command"[^"]*"[^"]*\bgit([[:space:]]+-[^[:space:]]+)*[[:space:]]+(status|diff)\b' <<<"$input"; then
    block "git status and git diff are blocked during an automated issue. Coordination owns this checkout; read bound peer artifacts from the paths under '## Bound input files' in your action.md."
  fi
fi
exit 0
GUARD
chmod +x "$CLONE_DIR/.claude/hooks/git-guard.sh"
echo "Wrote PreToolUse guard: .claude/hooks/git-guard.sh"

# --- settings.json: permissions + wire up the PreToolUse hook.
cat > "$CLONE_DIR/.claude/settings.json" <<EOF
{
  "permissions": {
    "allow": [
      "Bash(git log:*)",
      "Bash(git fetch:*)", "Bash(git pull:*)", "Bash(git checkout:*)",
      "Bash(git add:*)", "Bash(git commit:*)", "Bash(git push:*)",
      "Bash(git branch:*)", "Bash(git merge-base:*)",
      "Bash(npm install:*)", "Bash(npm run lint:*)", "Bash(npm test:*)",
      "Bash(npx tsc:*)", "Bash(ctags:*)", "Bash(mkdir:*)", "Bash(ls:*)",
      "Bash(corepack enable pnpm:*)",
      "Bash(pnpm install:*)",
      "Bash(pnpm lint:*)",
      "Bash(pnpm typecheck:*)",
      "Bash(pnpm test:*)",
      "Bash(pnpm depcruise:*)",
      "Bash(pnpm check:*)",
      "Bash(pnpm build:*)"
    ],
    "deny": [
      "Bash(git push --force:*)",
      "Bash(git push -f:*)",
      "Bash(git config core.hooksPath:*)",
      "Bash(git reset --hard:*)"
    ]
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command",
            "command": "\$CLAUDE_PROJECT_DIR/.claude/hooks/git-guard.sh" }
        ]
      }
    ]
  }
}
EOF
echo "Wrote .claude/settings.json (permissions + PreToolUse guard)."

# --- Optional MCP servers (skip silently if claude CLI isn't installed here).
if command -v claude >/dev/null 2>&1; then
  ( cd "$CLONE_DIR" && claude mcp add --transport sse context7 https://mcp.context7.com/sse ) \
    2>/dev/null || echo "NOTE: context7 MCP add skipped/failed (may already exist)."
else
  echo "NOTE: 'claude' CLI not found on PATH — skipped MCP setup. Install Claude Code, then re-run."
fi

echo ""
echo "=== Claude agent ready ==============================================="
echo "Clone   : $CLONE_DIR"
echo "Launch  : $CLONE_DIR/start-claude.sh   (or use start_isolated_claude_agents.sh)"
echo "Reminder: push AGENTS.md from the master repo if this script just created it."
echo "======================================================================"
