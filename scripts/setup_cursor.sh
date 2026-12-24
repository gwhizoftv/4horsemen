#!/usr/bin/env bash
# setup_cursor.sh — retired. The Cursor CLI participant now runs Grok Build.
#
# coord onboard writes the launcher, Git guard and per-issue sandbox that Grok
# needs, and keeps an existing Cursor clone, its branches and its commit prefix.
set -euo pipefail

cat >&2 <<'EOF2'
setup_cursor.sh no longer sets up an agent. From the owner checkout, run:
  coord onboard <repository> --agents codex,claude,grok
An existing <project>-cursor clone is kept under its current name.
See docs/setup-workspace.md.
EOF2
exit 1
