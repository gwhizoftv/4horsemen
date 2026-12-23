#!/usr/bin/env bash
# setup_antigravity.sh — set up the Google Antigravity CLI (agy) agent clone.
# Run from the root of your MASTER repo:
#   ./scripts/setup_antigravity.sh [-n|--dry-run] [--force] [shared_branch] [remote_name]
#
# Antigravity specifics (agy replaced Gemini CLI in June 2026):
#   - Binary is `agy`, installed to ~/.local/bin/agy by Google's installer:
#       curl -fsSL https://antigravity.google/cli/install.sh | bash
#   - Reads the repo-root AGENTS.md natively (also legacy GEMINI.md).
#   - Workspace config lives in .agents/ (skills, mcp_config.json, rules).
#   - User settings live under ~/.gemini/antigravity-cli/.
#   - Auth is OAuth on first interactive run (no API key needed for personal use).
#   - Automated coordination instructions are delivered beside action.md in the
#     issue runtime (protocol.md); this script does not write clone instruction
#     files (GEMINI.md / AGENT_IDENTITY.md).
#   - Enforcement: git hooks are the hard layer; tune agy's own permission rules
#     in-session with /permissions.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ----------------------------------------------------- vendor parameters ---
AGENT_NAME="antigravity"
AGENT_LABEL="Antigravity"
AGENT_IGNORES=(".agents/" ".antigravityignore")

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

# ==================== Antigravity-specific setup below ======================

if $DRY_RUN; then
  echo "DRY-RUN: would create .agents/tmp/ and update ~/.gemini/antigravity-cli/settings.json."
  exit 0
fi

mkdir -p "$CLONE_DIR/.agents/tmp"

# --- Set up user settings.json under ~/.gemini/antigravity-cli/
SETTINGS_DIR="$HOME/.gemini/antigravity-cli"
SETTINGS_FILE="$SETTINGS_DIR/settings.json"
mkdir -p "$SETTINGS_DIR"

echo "Configuring permissions and trusted workspaces in settings.json..."

# Use node (available in this environment) to merge rules cleanly
node - "$SETTINGS_FILE" "$CLONE_DIR" <<'EOF'
const fs = require('fs');
const path = require('path');
const [,, settingsPath, cloneDir] = process.argv;

// common_configure_trust writes the product parent, or just this clone when
// the parent is home, an ancestor of home, or too shallow. Keep the legacy
// clone entry while preserving the owner's other trusted workspaces.
const agentClones = [cloneDir];

// Paths an earlier version of THIS script derived and trusted: the sibling
// clones of the other agents it knew about. They are this script's own output,
// not owner-authored entries. Remove these legacy records; parent trust may
// still cover the peer clones, so this cleanup does not isolate them.
// Anything else in trustedWorkspaces is left alone.
const parentDir = path.dirname(cloneDir);
const projectName = path.basename(cloneDir).replace(/-antigravity$/, '');
const managedPeerClones = ['claude', 'codex']
  .map(agent => path.join(parentDir, `${projectName}-${agent}`))
  .filter(clone => clone !== cloneDir);

let settings = {
  // Keep blanket non-workspace access disabled. This setting does not establish
  // a separate boundary for runtime/mailbox paths under the trusted parent.
  allowNonWorkspaceAccess: false,
  colorScheme: "tokyo night",
  enableTelemetry: false,
  model: "Gemini 3.5 Flash (High)",
  permissions: { allow: [] },
  trustedWorkspaces: []
};

// Load existing settings if they exist
if (fs.existsSync(settingsPath)) {
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    console.warn("Warning: Could not parse existing settings.json, starting fresh.");
  }
}

// Guarantee expected object structures exist
settings.permissions = settings.permissions || {};
settings.permissions.allow = settings.permissions.allow || [];
settings.trustedWorkspaces = settings.trustedWorkspaces || [];

// The list of canonical commands to allow without prompt
const requiredCommands = [
  "command(git)",
  "command(git checkout)",
  "command(git pull)",
  "command(git branch)",
  "command(git log)",
  "command(git add)",
  "command(git commit)",
  "command(git diff)",
  "command(git push)",
  "command(git fetch)",
  "command(pnpm install)",
  "command(pnpm lint)",
  "command(pnpm depcruise)",
  "command(pnpm typecheck)",
  "command(pnpm build)",
  "command(pnpm check)",
  "command(pnpm test)",
  "command(pnpm --filter @multi-agent/core typecheck)",
  "command(pnpm --filter @multi-agent/core test)",
  "command(pnpm --filter @multi-agent/core build)",
  "command(pnpm --filter @multi-agent/storage typecheck)",
  "command(pnpm --filter @multi-agent/storage build)",
  "command(node --input-type=module -e \"import * as z from 'zod'; console.log(z.toJSONSchema.toString())\")",
  "command(node -e \"import('zod').then(z => console.log(typeof z.toJSONSchema))\")",
  "command(node -e \"import('./dist/schemas/records.js').then(m => import('zod').then(z => console.log(JSON.stringify(z.toJSONSchema(m.responseRecordSchema), null, 2))))\")",
  "command(node -e \"import('zod').then(z => console.log(JSON.stringify(z.toJSONSchema(z.object({ a: z.string().nullable() })), null, 2)))\")",
  "command(./scripts/wait.sh)",
  "command(scripts/wait.sh)",
  "command(grep)",
  "command(npx)",
  "command(mkdir)",
  "command(echo)",
  "command(head)",
  "command(sed)",
  "command(find)"
];

// Merge command allowances
for (const cmd of requiredCommands) {
  if (!settings.permissions.allow.includes(cmd)) {
    settings.permissions.allow.push(cmd);
  }
}

// Merge workspace paths
for (const clone of agentClones) {
  if (!settings.trustedWorkspaces.includes(clone)) {
    settings.trustedWorkspaces.push(clone);
  }
}

// Repair installs that predate the mailbox: disable blanket non-workspace
// access and remove the legacy per-peer records described above.
if (settings.allowNonWorkspaceAccess !== false) {
  settings.allowNonWorkspaceAccess = false;
}
settings.trustedWorkspaces = settings.trustedWorkspaces.filter(
  clone => !managedPeerClones.includes(clone)
);

fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n",
'utf8');
console.log("Updated settings.json successfully.");
EOF

# --- The ~/.local/bin PATH export that agy needs is emitted by launcher_command()
#     in scripts/lib/launcher.sh, so that githooks/post-merge produces the same
#     launcher this setup does. No post-hoc patch of the generated file remains.

# --- Sanity note if agy isn't installed yet.
if ! command -v agy >/dev/null 2>&1 && [[ ! -x "$HOME/.local/bin/agy" ]]; then
  echo "NOTE: 'agy' not found. Install Antigravity CLI:"
  echo "      curl -fsSL https://antigravity.google/cli/install.sh | bash"
  echo "      Then run 'agy' once to complete Google OAuth sign-in."
fi

echo ""
echo "=== Antigravity agent ready =========================================="
echo "Clone   : $CLONE_DIR"
echo "Launch  : $CLONE_DIR/start-antigravity.sh   (or use start_isolated_antigravity_agents.sh)"
echo "Protocol: automated issues deliver action.md + protocol.md in coord-runtime"
echo "First run: agy walks you through theme + Google OAuth. Then check"
echo "           /permissions (keep request-review)."
echo "======================================================================"
