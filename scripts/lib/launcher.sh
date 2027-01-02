#!/usr/bin/env bash
# scripts/lib/launcher.sh — the single source of truth for start-<agent>.sh.
#
# The launcher is generated per clone and never tracked: it carries that clone's
# vendor flags, and setup rewrites it on every run, so a tracked copy guarantees
# a dirty worktree (see docs/launcher-untracking-migration.md).
#
# Two callers generate it, which is exactly why the template lives here rather
# than in either of them:
#
#   src/setupWorkspace.ts     writes it during `coord install`
#   githooks/post-merge       rewrites it when a pull removes it
#
# A second copy of this template drifted from the first within a day of being
# written. Keep both callers on these functions.

# launcher_environment <agent> <executable> [fallback-node-selector]
# Bind the vendor before product nvm setup, but keep the product PATH for the
# harness's children. Maintenance alone prepends coord_agent_node afterward.
launcher_environment() {
  local owner_path="$PATH" entry selector="${3:-}" search bin
  coord_agent_node=""
  entry="$(git config --local --get coord.cliEntry 2>/dev/null || true)"
  if [[ -n "$entry" ]]; then
    selector="$(dirname "$entry")/../scripts/lib/node-runtime.sh"
  fi
  if [[ -n "$selector" ]]; then
    # Use the existing validation, including rejection of an invalid override.
    # Never silently fall back to an old Node after a configured selector fails.
    coord_agent_node="$("$selector" --resolve)" || return 1
  else
    echo "WARNING: coord.cliEntry is unset; resolving $2 from PATH. Re-run coord install to select coordination's Node." >&2
  fi

  search="$owner_path"
  if [[ -n "$coord_agent_node" ]]; then
    search="$(dirname "$coord_agent_node"):$search"
  fi
  if [[ "$1" == claude || "$1" == antigravity || "$1" == muse || "$1" == copilot ]]; then
    search="$HOME/.local/bin:$search"
  fi
  if [[ "$1" == opencode ]]; then
    search="$search:$HOME/.opencode/bin"
    export OPENCODE_DISABLE_AUTOUPDATE=1
  fi
  if [[ "$1" == copilot ]]; then
    export COPILOT_AUTO_UPDATE=false
    export COPILOT_DISABLE_LOGIN_SHELL_ENV=1
  fi
  if [[ "$1" == cursor || "$1" == grok ]]; then
    coord_grok_found=()
    launcher_find_grok "$search"
  else
    bin="$(PATH="$search" type -P "$2" || true)"
  fi

  if [[ -f .nvmrc ]]; then
    export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
    if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
      echo "ERROR: this repo pins a Node version in .nvmrc, but nvm was not found at $NVM_DIR/nvm.sh" >&2
      return 1
    fi
    . "$NVM_DIR/nvm.sh"
    nvm use
    echo "Node: $(node --version)"
  fi
  if [[ "$1" == antigravity || "$1" == muse || "$1" == copilot ]]; then
    export PATH="$HOME/.local/bin:$PATH"
  fi
  if [[ "$1" == muse ]]; then
    export MUSE_NO_AUTO_UPDATE=1
  fi

  # Keep installations reachable only through the product pin as a final
  # fallback, without allowing that pin to shadow the preferred vendor.
  if [[ "$1" == cursor || "$1" == grok ]]; then
    launcher_find_grok "$PATH"
    launcher_select_grok
    return
  fi
  if [[ -z "$bin" ]]; then
    bin="$(type -P "$2" || true)"
  fi
  if [[ -z "$bin" ]]; then
    echo "ERROR: $2 was not found beside coordination's Node or on PATH (including the product pin)." >&2
    return 1
  fi
  case "$bin" in /*) ;; *) bin="$PWD/$bin" ;; esac
  launcher_vendor_command "$bin"
}

# launcher_vendor_command <absolute-path>
# Set coord_agent_cmd, running a Node script with coordination's selected Node.
launcher_vendor_command() {
  local bin="$1" first_line
  coord_agent_cmd=("$bin")
  if [[ -n "$coord_agent_node" && -r "$bin" ]]; then
    # Bound reads of native binaries, but do not truncate interpreter arguments.
    # Leave unrelated interpreters intact, including paths that contain "node".
    first_line=""
    IFS= read -r -n 1024 first_line < "$bin" || true
    local node_shebang='^#![[:space:]]*[^[:space:]]*/node([[:space:]]+(.*))?$'
    local env_node_shebang='^#![[:space:]]*/usr/bin/env[[:space:]]+node[[:space:]]*$'
    local split_node_shebang='^#![[:space:]]*/usr/bin/env[[:space:]]+-S[[:space:]]+node([[:space:]].*)?$'
    if [[ "$first_line" == '#!'* && ${#first_line} -ge 1024 ]]; then
      echo "ERROR: vendor interpreter line exceeds 1023 characters: $bin" >&2
      return 1
    elif [[ "$first_line" =~ $node_shebang ]]; then
      local node_options="${BASH_REMATCH[2]:-}"
      node_options="${node_options%"${node_options##*[![:space:]]}"}"
      coord_agent_cmd=("$coord_agent_node")
      # A direct interpreter shebang has one optional argument, not shell words.
      if [[ -n "$node_options" ]]; then
        coord_agent_cmd+=("$node_options")
      fi
      coord_agent_cmd+=("$bin")
    elif [[ "$first_line" =~ $env_node_shebang ]]; then
      coord_agent_cmd=("$coord_agent_node" "$bin")
    elif [[ "$first_line" =~ $split_node_shebang ]]; then
      local node_options="${BASH_REMATCH[1]:-}" quoted_node="$coord_agent_node"
      # Let env retain its own -S quoting/expansion rules; never eval the shebang.
      # Quote only the replacement executable so its path remains literal.
      quoted_node="${quoted_node//\\/\\\\}"
      quoted_node="${quoted_node//\"/\\\"}"
      quoted_node="${quoted_node//\$/\\\$}"
      coord_agent_cmd=(/usr/bin/env -S "\"$quoted_node\"$node_options" "$bin")
    fi
  fi
}

# The unified Grok host can be installed under any of these names. Older Cursor
# builds also used the last two, so every candidate must prove its identity.
launcher_find_grok() {
  local name bin known
  for name in grok agent cursor-agent; do
    bin="$(PATH="$1" type -P "$name" || true)"
    [[ -n "$bin" ]] || continue
    case "$bin" in /*) ;; *) bin="$PWD/$bin" ;; esac
    for known in ${coord_grok_found[@]+"${coord_grok_found[@]}"}; do
      if [[ "$known" == "$bin" ]]; then continue 2; fi
    done
    coord_grok_found+=("$bin")
  done
}

launcher_select_grok() {
  local bin
  for bin in ${coord_grok_found[@]+"${coord_grok_found[@]}"}; do
    if launcher_vendor_command "$bin" && launcher_check_grok "$bin"; then return 0; fi
  done
  if [[ ${#coord_grok_found[@]} -eq 0 ]]; then
    echo "ERROR: none of grok, agent or cursor-agent was found beside coordination's Node or on PATH (including the product pin)." >&2
  fi
  echo "ERROR: no compatible Grok Build 2.x CLI. Install Grok Build, or run 'grok update' if it is installed, then retry." >&2
  return 1
}

# Run one probe for at most five seconds. Job control gives it its own process
# group, so a helper it started cannot hold the output open. Bash 3.2 and stock
# macOS have no timeout command.
launcher_probe() (
  # Keep the shell's own job notices out of the owner's terminal.
  exec 3>&2 2>/dev/null
  set +e -m
  "$@" </dev/null 2>&3 3>&- &
  probe=$!
  ( sleep 5; kill -KILL -- "-$probe" ) >/dev/null 2>&1 &
  watcher=$!
  wait "$probe"
  status=$?
  kill -KILL -- "-$watcher" 2>/dev/null
  exit "$status"
)

# Match option declarations at line starts, including aliases and --sandbox[=<mode>].
# Descriptions such as "Use with --sandbox" do not declare an option.
launcher_help_lists() {
  local start=$'(^|\n)[[:blank:]]*([Oo]ptions:?[[:blank:]]+)?'
  local value='(<[^>]+>|\[[^]]+\]|[A-Z][A-Z0-9_-]*)'
  local option="(--[[:alnum:]-]+|-[[:alnum:]])(([[:blank:]]+|=)?$value)?"
  local token="$start($option[[:blank:],]+)*$2([[:space:],=<[]|$)"
  [[ "$1" =~ $token ]]
}

# Help and version prove identity and options, never sandbox enforcement.
launcher_check_grok() {
  local bin="$1" output line flag version_status=0
  local build='^grok 2\.[0-9]+\.[0-9]+[^[:space:]]* .*\[unified\]$'
  printf 'Grok executable: %s' "$bin" >&2
  if [[ -L "$bin" ]]; then
    printf ' -> %s' "$(readlink "$bin")" >&2
  fi
  printf '\n' >&2
  output="$(launcher_probe "${coord_agent_cmd[@]}" --version)" || version_status=$?
  coord_grok_version=""
  while IFS=$' \t\r' read -r line; do
    if [[ -n "$line" ]]; then coord_grok_version="$line"; break; fi
  done <<< "$output"
  echo "Grok version: ${coord_grok_version:-unavailable}" >&2
  if (( version_status != 0 )); then
    echo "ERROR: Grok --version failed or timed out (status $version_status)." >&2
    return 1
  fi
  if [[ ! "$coord_grok_version" =~ $build ]]; then
    echo "ERROR: expected a unified Grok 2.x version such as 'grok 2.0.25 (...) [unified]'." >&2
    return 1
  fi
  if ! output="$(launcher_probe "${coord_agent_cmd[@]}" --help)"; then
    echo "ERROR: Grok --help failed or timed out." >&2
    return 1
  fi
  for flag in --sandbox --model; do
    if ! launcher_help_lists "$output" "$flag"; then
      echo "ERROR: Grok --help is missing the required $flag option." >&2
      return 1
    fi
  done
}

# OpenCode 2.2.2 only accepts --model in its minimal interactive interface.
# Older versions treat "mini" as a project path. Leave ambiguous launches alone.
launcher_prepare_opencode() {
  local output warning
  # Scan only this function's copy of argv. A prompt can itself be "mini" or "run".
  while (( $# )); do
    case "$1" in
      --) return 0 ;;
      --prompt|--session|-s|--server|--log-level|--completions|--agent|--replay-limit)
        [[ $# -gt 1 && "$2" != -- ]] || return 0
        shift
        ;;
      --model|--model=*|-m)
        if ! output="$(launcher_probe "${coord_agent_cmd[@]}" --help)"; then
          warning="opencode --help failed or timed out"
        elif launcher_help_lists "$output" --model; then
          return 0
        elif ! output="$(launcher_probe "${coord_agent_cmd[@]}" mini --help)"; then
          warning="opencode mini --help failed or timed out"
        elif launcher_help_lists "$output" --model; then
          coord_agent_cmd+=(mini)
          return 0
        else
          warning="neither opencode nor opencode mini lists --model"
        fi
        echo "WARNING: $warning. Passing the model option to opencode unchanged." >&2
        return 0
        ;;
      -*) ;;
      *) return 0 ;; # Explicit subcommand or directory.
    esac
    shift
  done
}

# Accept only literal values, whether from tmux, a direct launch or saved
# settings from the coordinator. The effort token also goes into a TOML string.
launcher_settings() {
  local model_pattern='^[A-Za-z0-9][^[:space:][:cntrl:]]*$' effort_pattern='^[A-Za-z][A-Za-z0-9_-]*$'
  coord_model=""
  coord_effort=""
  while (( $# )); do
    if [[ "$1" == --model && -z "$coord_model" && "${2:-}" =~ $model_pattern ]]; then
      coord_model="$2"
    elif [[ "$1" == --effort && -z "$coord_effort" && "${2:-}" =~ $effort_pattern ]]; then
      coord_effort="$2"
    else
      echo "ERROR: expected --model <id> or --effort <level>, each at most once with a valid value." >&2
      return 1
    fi
    shift 2
  done
}

launcher_executable() {
  case "$1" in
    cursor|grok) printf 'grok\n' ;;
    antigravity) printf 'agy\n' ;;
    claude|codex|copilot|gemini|muse|opencode) printf '%s\n' "$1" ;;
    *) return 1 ;;
  esac
}

# launcher_command <agent>
#
# Emits the shell lines that launch one agent. This is the only place a vendor's
# flags are recorded; setup scripts and the post-merge hook both read them here.
#
# Claude, Codex and Antigravity accept --add-dir for extra roots; Grok's writes
# come from its sandbox profile instead, because its --add-dir grants no write
# access and stops startup. Muse, Gemini and OpenCode receive neither. The coord_grant array is
# computed by the generated launcher at exec time
# (see write_launcher); it is empty when there is no current issue. The
# expansion is written as ${a[@]+"${a[@]}"} because macOS /bin/bash is 3.2,
# where a plain "${a[@]}" on an empty array aborts under `set -u`.
launcher_command() {
  local settings='${coord_model:+--model "$coord_model"}'
  case "$1" in
    claude|antigravity) settings+=' ${coord_effort:+--effort "$coord_effort"}' ;;
    codex) settings+=' ${coord_effort:+-c "model_reasoning_effort=\"$coord_effort\""}' ;;
    muse|grok|cursor|copilot) settings+=' ${coord_effort:+--reasoning-effort "$coord_effort"}' ;;
  esac
  case "$1" in
    claude)
      printf 'exec "${coord_agent_cmd[@]}" --permission-mode auto ${coord_grant[@]+"${coord_grant[@]}"} %s\n' "$settings"
      ;;
    codex)
      # Keep the workspace sandbox and review required escalations automatically:
      # Git metadata writes need approval even with the mailbox grants below.
      # --no-daemon: hooks run in the shared app-server otherwise, with the
      # COORD_ISSUE of whichever launch started it, not this pane's (issue 186).
      # coord start updates before launch; never self-update inside the pane.
      # Inline mode keeps output in tmux history for mouse scrolling.
      printf 'exec "${coord_agent_cmd[@]}" -c check_for_update_on_startup=false -c tui.vim_mode_default=false --approve-for-me --no-alt-screen --no-daemon ${coord_grant[@]+"${coord_grant[@]}"} %s\n' "$settings"
      ;;
    antigravity)
      # agy installs into ~/.local/bin, which a login shell does not always
      # have on PATH; launcher_environment adds it before resolving the CLI.
      #
      # --mode accept-edits sets the execution mode; it does not grant tool
      # permissions, so every out-of-whitelist call became an owner prompt and
      # showed up in analytics as agent wait rather than work (median ~7 min,
      # max ~2.3 h on a product run). --dangerously-skip-permissions is a
      # separate flag, so keep the mode and add the grant. Codex already
      # launches unattended for the same reason.
      #
      # Deliberately NOT given `agy --sandbox`, which its own --help describes as
      # "Run in a sandbox with terminal restrictions enabled". This agent has to
      # run `git push` and the project's declared checks from its terminal; a
      # restriction there would stop it publishing the very commit whose SHA it
      # must then write, which is worse than the write refusal being fixed. It
      # also contradicts --dangerously-skip-permissions on the same line. The
      # add-dir below is therefore advisory for this vendor until the sandbox
      # can be verified against a real agy run that pushes.
      printf 'exec "${coord_agent_cmd[@]}" --mode accept-edits --dangerously-skip-permissions ${coord_grant[@]+"${coord_grant[@]}"} %s\n' "$settings"
      ;;
    gemini)
      # No mailbox grant: gemini is not a configured coordination harness and
      # has no completion receipt to write.
      printf 'exec "${coord_agent_cmd[@]}"\n'
      ;;
    opencode)
      # Interactive, pull-only participant. --model is supplied by tmux or the
      # owner as argv; preserve native permission configuration and prompts for
      # external receipt/input paths. No --add-dir or native hook integration.
      printf 'launcher_prepare_opencode "$@"\nexec "${coord_agent_cmd[@]}" "$@"\n'
      ;;
    muse)
      # Automatic participant without lifecycle hooks: Muse's sandbox protects .git, blocking the
      # commits required by Git actions. Explicitly disable it and approvals,
      # and trust the clone for this run so Muse loads the AGENTS.md overlay.
      # This permits writes anywhere the owner can write, including receipts;
      # Muse has no --add-dir, so do not pass coord_grant. The PATH Git shim is
      # still installed, but native hooks and live containment are unverified.
      printf 'exec "${coord_agent_cmd[@]}" --approval-mode never --disable-sandbox --trust-workspace %s\n' "$settings"
      ;;
    cursor|grok)
      # launcher_prepare_grok set the arguments. An issue gets --trust and its
      # own sandbox profile; manual mode gets neither. Permission review stays
      # with Grok and the owner's settings: never add an approval override.
      # Inline mode is the terminal layout src/tmux.ts recognizes.
      printf 'exec "${coord_agent_cmd[@]}" ${coord_grok_args[@]+"${coord_grok_args[@]}"} --no-alt-screen %s\n' "$settings"
      ;;
    copilot)
      # launcher_prepare_copilot sets narrow least-privilege rules and the OS
      # child-process sandbox in automated issue mode, and leaves manual mode
      # interactive. Never pass --allow-all or blanket shell grants.
      printf 'exec "${coord_agent_cmd[@]}" --no-auto-update ${coord_copilot_args[@]+"${coord_copilot_args[@]}"} %s\n' "$settings"
      ;;
    *)
      return 1
      ;;
  esac
}

# launcher_prepare_grok [--model <id>] [--effort <level>]
#
# Ask the installed coordinator to validate this launch and, for an issue, write
# the clone's sandbox profile. It resolves the saved issue state itself, so the
# generated script holds no machine paths. An issue that cannot be verified
# never falls back to manual mode or to wider access.
launcher_prepare_grok() {
  local entry plan line profile="" saved=()
  coord_grok_args=()
  launcher_settings "$@" || return 1
  local supplied_model="$coord_model" supplied_effort="$coord_effort"
  if [[ "${COORD_MANUAL:-}" == 1 ]]; then
    unset COORD_ISSUE COORD_GROK_RUNTIME COORD_GROK_COMPLETE COORD_GROK_RESPONSES
  fi
  entry="$(git config --local --get coord.cliEntry 2>/dev/null || true)"
  if [[ -z "$entry" || -z "$coord_agent_node" ]]; then
    if [[ -n "${COORD_ISSUE:-}${COORD_GROK_RUNTIME:-}" ]]; then
      echo "ERROR: this clone has no coordinator installation, so issue ${COORD_ISSUE:-?} cannot be verified. Re-run coord install." >&2
      return 1
    fi
  else
    if ! plan="$("$coord_agent_node" "$entry" grok-launch --clone "$PWD")"; then
      echo "ERROR: Grok was not started. Resolve the problem above, then run coord <issue> or coord attach <issue> in the owner checkout." >&2
      return 1
    fi
    while IFS= read -r line; do
      case "$line" in
        profile=*) profile="${line#profile=}" ;;
        model=*|effort=*) saved+=("--${line%%=*}" "${line#*=}") ;;
        manual) ;;
        *) echo "ERROR: unexpected launch preparation output." >&2; return 1 ;;
      esac
    done <<< "$plan"
    launcher_settings ${saved[@]+"${saved[@]}"} || return 1
    if [[ ( -n "$supplied_model" && "$supplied_model" != "$coord_model" ) ||
          ( -n "$supplied_effort" && "$supplied_effort" != "$coord_effort" ) ]]; then
      echo "ERROR: the supplied model or effort does not match the saved Grok settings." >&2
      return 1
    fi
    if [[ -n "${COORD_ISSUE:-}" && -z "$profile" ]]; then
      echo "ERROR: no sandbox profile was prepared for issue $COORD_ISSUE." >&2
      return 1
    fi
  fi
  if [[ -n "$profile" ]]; then coord_grok_args=(--trust --sandbox "$profile"); fi
  unset COORD_GROK_RUNTIME COORD_GROK_COMPLETE COORD_GROK_RESPONSES COORD_GROK_GITHUB_ACCOUNT
  # Routing hint for the credential helper: the sandbox cannot read gh's stored
  # login. The helper still verifies the exact token before giving it to Git.
  if [[ "${coord_github_status:-}" == 0 ]]; then
    export COORD_GROK_GITHUB_ACCOUNT="$coord_github_account"
  fi
}

# Escape *, ? and [ for Copilot's path-rule glob syntax (portable to Bash 3.2).
launcher_copilot_glob_escape() {
  local s="$1" out="" i ch
  for (( i = 0; i < ${#s}; i++ )); do
    ch="${s:i:1}"
    case "$ch" in
      '['|'*'|'?') out+="[$ch]" ;;
      *) out+="$ch" ;;
    esac
  done
  printf '%s' "$out"
}

# launcher_prepare_copilot [--model <id>] [--effort <level>]
#
# Validate launch readiness, strip workspace repo GitHub tokens so Copilot uses
# its own login, and configure least-privilege tool rules + OS child sandboxing
# for automated issues. Fails closed on any verification error.
launcher_prepare_copilot() {
  local entry plan line saved=()
  local clone="" coord_root="" completes_root="" workspace_config="" issue_root=""
  local agent_dir="" inputs="" worktrees="" responses="" drop="" sandbox_tmp="" sandbox_profile="" launcher_path=""
  local allow_shells=() cmd
  coord_copilot_args=()
  launcher_settings "$@" || return 1
  local supplied_model="$coord_model" supplied_effort="$coord_effort"
  unset COPILOT_ALLOW_ALL
  # Clear inherited outer Copilot shell markers so copilot-bash's hook bypass
  # reflects only the Copilot process this launcher starts.
  unset COPILOT_AGENT_SESSION_ID COPILOT_HOOK_DEPTH
  # Sign-in isolation: Copilot uses its own `copilot login` (or explicit
  # COPILOT_GITHUB_TOKEN), never the workspace's repo GitHub account token.
  unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
  if [[ "${COORD_MANUAL:-}" == 1 ]]; then
    unset COORD_ISSUE COORD_COPILOT_RUNTIME COORD_COPILOT_COMPLETE COORD_COPILOT_RESPONSES
  fi
  entry="$(git config --local --get coord.cliEntry 2>/dev/null || true)"
  if [[ -z "$entry" || -z "$coord_agent_node" ]]; then
    if [[ "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ || -n "${COORD_COPILOT_RUNTIME:-}${COORD_COPILOT_COMPLETE:-}${COORD_COPILOT_RESPONSES:-}" ]]; then
      echo "ERROR: this clone has no coordinator installation, so issue ${COORD_ISSUE:-?} cannot be verified. Re-run coord install." >&2
      return 1
    fi
  else
    if ! plan="$("$coord_agent_node" "$entry" copilot-launch --clone "$PWD")"; then
      echo "ERROR: Copilot was not started. Resolve the problem above, then run coord <issue> or coord attach <issue> in the owner checkout." >&2
      return 1
    fi
    while IFS= read -r line; do
      [[ -z "$line" ]] && continue
      case "$line" in
        manual) ;;
        model=*|effort=*) saved+=("--${line%%=*}" "${line#*=}") ;;
        clone=*) clone="${line#clone=}" ;;
        coord_root=*) coord_root="${line#coord_root=}" ;;
        completes_root=*) completes_root="${line#completes_root=}" ;;
        workspace_config=*) workspace_config="${line#workspace_config=}" ;;
        issue_root=*) issue_root="${line#issue_root=}" ;;
        agent_dir=*) agent_dir="${line#agent_dir=}" ;;
        inputs=*) inputs="${line#inputs=}" ;;
        worktrees=*) worktrees="${line#worktrees=}" ;;
        responses=*) responses="${line#responses=}" ;;
        drop=*) drop="${line#drop=}" ;;
        tmp=*) sandbox_tmp="${line#tmp=}" ;;
        launcher=*) launcher_path="${line#launcher=}" ;;
        sandbox_profile=*) sandbox_profile="${line#sandbox_profile=}" ;;
        allow_shell=*) allow_shells+=("${line#allow_shell=}") ;;
        *) echo "ERROR: unexpected Copilot launch preparation output." >&2; return 1 ;;
      esac
    done <<< "$plan"
    launcher_settings ${saved[@]+"${saved[@]}"} || return 1
    if [[ -z "${COORD_ISSUE:-}" ]]; then
      coord_model="${coord_model:-$supplied_model}"
      coord_effort="${coord_effort:-$supplied_effort}"
    fi
    if [[ ( -n "$supplied_model" && "$supplied_model" != "$coord_model" ) ||
          ( -n "$supplied_effort" && "$supplied_effort" != "$coord_effort" ) ]]; then
      echo "ERROR: the supplied model or effort does not match the saved Copilot settings." >&2
      return 1
    fi
  fi
  unset COORD_COPILOT_RUNTIME COORD_COPILOT_COMPLETE COORD_COPILOT_RESPONSES

  if [[ "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ && "${COORD_MANUAL:-}" != 1 ]]; then
    if [[ -z "$coord_model" || -z "$clone" || -z "$coord_root" || -z "$completes_root" || -z "$workspace_config" || \
          -z "$issue_root" || -z "$agent_dir" || -z "$inputs" || -z "$worktrees" || -z "$responses" || -z "$drop" || -z "$sandbox_tmp" ]]; then
      echo "ERROR: Copilot launch preparation returned incomplete issue context for issue $COORD_ISSUE." >&2
      return 1
    fi
    if [[ -z "$launcher_path" ]]; then
      launcher_path="$clone/start-copilot.sh"
    fi
    if [[ "$(uname -s)" == Darwin && -z "$sandbox_profile" ]]; then
      echo "ERROR: no macOS sandbox profile was prepared for Copilot issue $COORD_ISSUE." >&2
      return 1
    fi
    export COPILOT_BASH_PATH="$clone/.coord/bin/copilot-bash"
    export COORD_COPILOT_SANDBOX_CLONE="$clone"
    export COORD_COPILOT_SANDBOX_COORD_ROOT="$coord_root"
    export COORD_COPILOT_SANDBOX_COMPLETES_ROOT="$completes_root"
    export COORD_COPILOT_SANDBOX_WORKSPACE_CONFIG="$workspace_config"
    export COORD_COPILOT_SANDBOX_ISSUE_ROOT="$issue_root"
    export COORD_COPILOT_SANDBOX_AGENT_DIR="$agent_dir"
    export COORD_COPILOT_SANDBOX_INPUTS="$inputs"
    export COORD_COPILOT_SANDBOX_WORKTREES="$worktrees"
    export COORD_COPILOT_SANDBOX_RESPONSES="$responses"
    export COORD_COPILOT_SANDBOX_DROP="$drop"
    export COORD_COPILOT_SANDBOX_TMP="$sandbox_tmp"
    export COORD_COPILOT_SANDBOX_LAUNCHER="$launcher_path"
    if [[ -n "$sandbox_profile" ]]; then
      export COORD_COPILOT_SANDBOX_PROFILE="$sandbox_profile"
    else
      unset COORD_COPILOT_SANDBOX_PROFILE
    fi

    local esc_clone esc_drop esc_responses esc_inputs esc_worktrees esc_agent_dir esc_launcher
    esc_clone="$(launcher_copilot_glob_escape "$clone")"
    esc_drop="$(launcher_copilot_glob_escape "$drop")"
    esc_responses="$(launcher_copilot_glob_escape "$responses")"
    esc_inputs="$(launcher_copilot_glob_escape "$inputs")"
    esc_worktrees="$(launcher_copilot_glob_escape "$worktrees")"
    esc_agent_dir="$(launcher_copilot_glob_escape "$agent_dir")"
    esc_launcher="$(launcher_copilot_glob_escape "$launcher_path")"

    coord_copilot_args=(
      --add-dir "$drop"
      --add-dir "$responses"
      --add-dir "$inputs"
      --add-dir "$worktrees"
      "--allow-tool=read(${esc_clone}/**)"
      "--allow-tool=read(${esc_drop}/**)"
      "--allow-tool=read(${esc_responses}/**)"
      "--allow-tool=read(${esc_inputs}/**)"
      "--allow-tool=read(${esc_worktrees}/**)"
      "--allow-tool=read(${esc_agent_dir}/action.md)"
      "--allow-tool=read(${esc_agent_dir}/protocol.md)"
      "--allow-tool=write(${esc_clone}/**)"
      "--allow-tool=write(${esc_drop}/**)"
      "--allow-tool=write(${esc_responses}/**)"
      "--deny-tool=write(${esc_inputs}/**)"
      "--deny-tool=write(${esc_worktrees}/**)"
      "--deny-tool=write(${esc_agent_dir}/action.md)"
      "--deny-tool=write(${esc_agent_dir}/protocol.md)"
      "--deny-tool=write(${esc_agent_dir}/hook-seat.json)"
      "--deny-tool=write(${esc_agent_dir}/owner-observation.json)"
      "--deny-tool=write(${esc_clone}/.coord/bin/**)"
      "--deny-tool=write(${esc_clone}/.coord/copilot-sandbox.sb)"
      "--deny-tool=write(${esc_clone}/.github/copilot/settings.local.json)"
      "--deny-tool=write(${esc_launcher})"
      "--deny-tool=write(${esc_clone}/.git/hooks/**)"
      "--allow-tool=shell(git:*)"
      "--allow-tool=shell(coord:*)"
      "--allow-tool=shell(gh:*)"
    )
    for cmd in ${allow_shells[@]+"${allow_shells[@]}"}; do
      [[ -n "$cmd" ]] && coord_copilot_args+=("--allow-tool=shell(${cmd}:*)")
    done
  else
    unset COPILOT_BASH_PATH \
      COORD_COPILOT_SANDBOX_CLONE \
      COORD_COPILOT_SANDBOX_COORD_ROOT \
      COORD_COPILOT_SANDBOX_COMPLETES_ROOT \
      COORD_COPILOT_SANDBOX_WORKSPACE_CONFIG \
      COORD_COPILOT_SANDBOX_ISSUE_ROOT \
      COORD_COPILOT_SANDBOX_AGENT_DIR \
      COORD_COPILOT_SANDBOX_INPUTS \
      COORD_COPILOT_SANDBOX_WORKTREES \
      COORD_COPILOT_SANDBOX_RESPONSES \
      COORD_COPILOT_SANDBOX_DROP \
      COORD_COPILOT_SANDBOX_TMP \
      COORD_COPILOT_SANDBOX_LAUNCHER \
      COORD_COPILOT_SANDBOX_PROFILE
  fi
}

# write_gh_wrapper <path> <real-git> <clone-root>
#
# Emits `.coord/bin/gh` for Copilot clones so repo `gh` commands use the
# workspace's selected GitHub account on demand while Copilot's own process
# environment remains free of GH_TOKEN/GITHUB_TOKEN.
write_gh_wrapper() {
  local path="$1" real_git="$2" clone="$3" dir

  dir="$(dirname "$path")"
  mkdir -p "$dir" || return 1

  cat > "$path" <<EOF
#!/usr/bin/env bash
# coord-managed-gh-wrapper
# Generated per clone and never tracked. Template: scripts/lib/launcher.sh.
# Regenerated by \`coord install\`; edits are overwritten.
set -uo pipefail
REAL_GIT="$real_git"
COORD_CLONE="$clone"
EOF

  cat >> "$path" <<'COORD_GH_WRAPPER'

clean_path=""
IFS=: read -r -a path_parts <<< "${PATH:-}"
for entry in ${path_parts[@]+"${path_parts[@]}"}; do
  [[ -z "$entry" ]] && continue
  case "$entry" in
    */.coord/bin|*/.coord/bin/) continue ;;
  esac
  clean_path="${clean_path:+$clean_path:}$entry"
done
REAL_GH="$(PATH="$clean_path" type -P gh 2>/dev/null || true)"
if [[ -z "$REAL_GH" || ! -x "$REAL_GH" ]]; then
  echo "coord: real gh was not found on PATH." >&2
  exit 127
fi

if [[ "${COORD_GH_DELEGATE:-}" == 1 ]]; then
  exec "$REAL_GH" "$@"
fi

# Pass `gh auth` through untouched so credential management stays direct.
sub=""
for arg in "$@"; do
  case "$arg" in
    -*) ;;
    *) sub="$arg"; break ;;
  esac
done
if [[ "$sub" == auth ]]; then
  exec env COORD_GH_DELEGATE=1 "$REAL_GH" "$@"
fi

account=""
if [[ -x "$REAL_GIT" ]]; then
  account="$("$REAL_GIT" -C "$COORD_CLONE" config --local --get coord.githubAccount 2>/dev/null || true)"
fi
if [[ -z "$account" ]]; then
  exec env COORD_GH_DELEGATE=1 "$REAL_GH" "$@"
fi

if ! token="$(env -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN \
    COORD_GH_DELEGATE=1 "$REAL_GH" auth token --hostname github.com --user "$account" 2>/dev/null)" || [[ -z "$token" ]]; then
  echo "GitHub authentication for $account is unavailable." >&2
  echo "Run: coord auth login" >&2
  exit 1
fi
exec env COORD_GH_DELEGATE=1 GH_TOKEN="$token" GH_PROMPT_DISABLED=1 "$REAL_GH" "$@"
COORD_GH_WRAPPER

  chmod +x "$path"
}

# write_copilot_bash_wrapper <path> <real-bash>
#
# Emits `.coord/bin/copilot-bash` used via COPILOT_BASH_PATH during automated
# Copilot issues. Command hooks (COPILOT_HOOK_DEPTH set, COPILOT_AGENT_SESSION_ID
# unset) run directly so hooks can record lifecycle state; every agent shell
# invocation and all its children run inside an OS-enforced least-privilege
# sandbox (bwrap on Linux, sandbox-exec on macOS).
write_copilot_bash_wrapper() {
  local path="$1" real_bash="$2" dir

  dir="$(dirname "$path")"
  mkdir -p "$dir" || return 1

  cat > "$path" <<EOF
#!/usr/bin/env bash
# coord-managed-copilot-bash-wrapper
# Generated per clone and never tracked. Template: scripts/lib/launcher.sh.
# Regenerated by \`coord install\`; edits are overwritten.
set -uo pipefail
REAL_BASH="$real_bash"
EOF

  cat >> "$path" <<'COORD_COPILOT_BASH_WRAPPER'

if [[ ! -x "$REAL_BASH" ]]; then
  echo "coord: real bash is missing at $REAL_BASH; re-run coord install for this clone." >&2
  exit 127
fi

# Genuine Copilot command hook invocation: allow lifecycle and git-guard hooks
# to update coordinator state directly.
if [[ -n "${COPILOT_HOOK_DEPTH:-}" && -z "${COPILOT_AGENT_SESSION_ID:-}" ]]; then
  exec "$REAL_BASH" "$@"
fi

clone="${COORD_COPILOT_SANDBOX_CLONE:-}"
coord_root="${COORD_COPILOT_SANDBOX_COORD_ROOT:-}"
completes_root="${COORD_COPILOT_SANDBOX_COMPLETES_ROOT:-}"
workspace_config="${COORD_COPILOT_SANDBOX_WORKSPACE_CONFIG:-}"
issue_root="${COORD_COPILOT_SANDBOX_ISSUE_ROOT:-}"
agent_dir="${COORD_COPILOT_SANDBOX_AGENT_DIR:-}"
inputs="${COORD_COPILOT_SANDBOX_INPUTS:-}"
worktrees="${COORD_COPILOT_SANDBOX_WORKTREES:-}"
responses="${COORD_COPILOT_SANDBOX_RESPONSES:-}"
drop="${COORD_COPILOT_SANDBOX_DROP:-}"
tmp="${COORD_COPILOT_SANDBOX_TMP:-}"
launcher_path="${COORD_COPILOT_SANDBOX_LAUNCHER:-$clone/start-copilot.sh}"
sandbox_profile="${COORD_COPILOT_SANDBOX_PROFILE:-}"

if [[ -z "$clone" || -z "$coord_root" || -z "$completes_root" || -z "$workspace_config" || \
      -z "$issue_root" || -z "$agent_dir" || -z "$inputs" || -z "$worktrees" || \
      -z "$responses" || -z "$drop" || -z "$tmp" ]]; then
  echo "coord: Copilot sandbox environment is incomplete; refusing uncontained shell execution." >&2
  exit 126
fi

coord_path_overlaps() {
  local a="${1%/}" b="${2%/}"
  [[ "$a" == "$b" || "$a" == "$b/"* || "$b" == "$a/"* ]]
}

if [[ "$tmp" != /* ]] || \
   coord_path_overlaps "$tmp" "$clone" || \
   coord_path_overlaps "$tmp" "$coord_root" || \
   coord_path_overlaps "$tmp" "$completes_root"; then
  echo "coord: Copilot temporary directory $tmp is invalid or overlaps a protected root; refusing execution." >&2
  exit 126
fi

tmp_record="$clone/.coord/bin/copilot-tmp"
tmp_heading="# coord-managed-copilot-tmp-v1"
tmp_token_re='^[a-f0-9]{32}$'
record_token=""

read_tmp_record() {
  local h="" p="" t="" extra=""
  if [[ -L "$clone/.coord" || -L "$clone/.coord/bin" || -L "$tmp_record" || ! -f "$tmp_record" ]]; then
    return 1
  fi
  {
    IFS= read -r h || return 1
    IFS= read -r p || return 1
    IFS= read -r t || return 1
    if IFS= read -r extra; then return 1; fi
  } < "$tmp_record" || return 1
  [[ "$h" == "$tmp_heading" && "$p" == "$tmp" && "$t" =~ $tmp_token_re ]] || return 1
  record_token="$t"
}

if ! read_tmp_record; then
  echo "coord: Copilot temporary directory record $tmp_record is missing, invalid, or does not match $tmp." >&2
  exit 126
fi

if [[ ! -e "$tmp" && ! -L "$tmp" ]]; then
  mkdir -m 0700 "$tmp" 2>/dev/null || true
fi
if [[ -L "$tmp" || ! -d "$tmp" || ! -O "$tmp" ]]; then
  echo "coord: Copilot temporary directory $tmp is not a real directory owned by this user; move it aside and retry." >&2
  exit 126
fi
tmp_mode="$(ls -ld "$tmp" 2>/dev/null | awk '{print $1}')"
case "$tmp_mode" in
  drwx------|drwx------.|drwx------@) ;;
  *)
    echo "coord: Copilot temporary directory $tmp is not private (mode 0700); move it aside and retry." >&2
    exit 126
    ;;
esac

marker="$tmp/.coord-owner"
marker_token=""
if [[ -L "$marker" ]]; then
  marker_token="$(readlink "$marker" 2>/dev/null || true)"
fi
if [[ "$marker_token" != "$record_token" ]]; then
  entries="$(ls -A "$tmp" 2>/dev/null)" || {
    echo "coord: cannot inspect Copilot temporary directory $tmp." >&2
    exit 126
  }
  if ! read_tmp_record; then
    echo "coord: Copilot temporary directory record $tmp_record became unreadable or invalid." >&2
    exit 126
  fi
  marker_token=""
  if [[ -L "$marker" ]]; then
    marker_token="$(readlink "$marker" 2>/dev/null || true)"
  fi
  if [[ "$marker_token" != "$record_token" ]]; then
    if [[ -n "$entries" ]]; then
      if [[ "$entries" != ".coord-owner" || ! -L "$marker" || ! "$marker_token" =~ $tmp_token_re ]]; then
        echo "coord: Copilot temporary directory $tmp has unverified contents; move it aside and retry." >&2
        exit 126
      fi
    fi
    if [[ ! -L "$marker" ]]; then
      new_token="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \t\n')"
      if [[ ! "$new_token" =~ $tmp_token_re ]]; then
        echo "coord: cannot generate ownership marker for $tmp." >&2
        exit 126
      fi
      ln -s "$new_token" "$marker" 2>/dev/null || true
    fi
    if [[ ! -L "$marker" ]]; then
      echo "coord: Copilot temporary directory $tmp ownership marker is not a symbolic link; move it aside and retry." >&2
      exit 126
    fi
    marker_token="$(readlink "$marker" 2>/dev/null || true)"
    if [[ ! "$marker_token" =~ $tmp_token_re ]]; then
      echo "coord: Copilot temporary directory $tmp has an invalid ownership marker; move it aside and retry." >&2
      exit 126
    fi
    if ! read_tmp_record; then
      echo "coord: refusing to replace unverified Copilot temporary directory record $tmp_record." >&2
      exit 126
    fi
    staged="$(mktemp "$clone/.coord/bin/copilot-tmp.XXXXXX" 2>/dev/null)" || {
      echo "coord: cannot stage updated Copilot temporary directory record." >&2
      exit 126
    }
    if ! printf '%s\n%s\n%s\n' "$tmp_heading" "$tmp" "$marker_token" > "$staged"; then
      rm -f "$staged"
      exit 126
    fi
    chmod 0600 "$staged" 2>/dev/null || true
    if ! mv -f "$staged" "$tmp_record"; then
      rm -f "$staged"
      echo "coord: cannot update Copilot temporary directory record $tmp_record." >&2
      exit 126
    fi
  fi
fi

os_name="$(uname -s)"
if [[ "$os_name" == Linux ]]; then
  bwrap_bin="$(command -v bwrap 2>/dev/null || true)"
  if [[ -z "$bwrap_bin" && -x /usr/bin/bwrap ]]; then
    bwrap_bin="/usr/bin/bwrap"
  fi
  if [[ -z "$bwrap_bin" || ! -x "$bwrap_bin" ]]; then
    echo "coord: bubblewrap (bwrap) is unavailable; refusing uncontained Copilot shell execution." >&2
    exit 126
  fi

  bwrap_args=(--ro-bind / / --dev /dev --proc /proc)
  case "$clone:$coord_root:$completes_root" in
    /tmp/*|*:/tmp/*) ;;
    *) bwrap_args+=(--tmpfs /tmp) ;;
  esac
  bwrap_args+=(--tmpfs "$coord_root" --tmpfs "$completes_root")

  # Authorized read-only files/directories under coord_root.
  for ro_path in \
    "$workspace_config" \
    "$issue_root/start.json" \
    "$issue_root/agent-lifecycle.json" \
    "$inputs" \
    "$worktrees" \
    "$agent_dir/action.md" \
    "$agent_dir/protocol.md" \
    "$agent_dir/hook-seat.json"; do
    if [[ -e "$ro_path" ]]; then
      bwrap_args+=(--ro-bind "$ro_path" "$ro_path")
    fi
  done

  # Authorized writable directories: own responses, own drop, own clone, and own tmp.
  bwrap_args+=(
    --bind "$responses" "$responses"
    --bind "$drop" "$drop"
    --bind "$clone" "$clone"
    --bind "$tmp" "$tmp"
  )

  # A read-only child mount does not prevent renaming its parent. Make
  # each ancestor a mount point before mounting the protected children.
  # Keep ordinary writes (Git index, containment observations) working.
  for parent in "$clone/.coord" "$clone/.github" "$clone/.github/copilot" "$clone/.git"; do
    if [[ -d "$parent" ]]; then
      bwrap_args+=(--bind "$parent" "$parent")
    fi
  done

  # Protect enforcement files inside the writable clone from child modification.
  for ro_clone_path in \
    "$clone/.coord/bin" \
    "$clone/.coord/copilot-sandbox.sb" \
    "$clone/.github/copilot/settings.local.json" \
    "$launcher_path" \
    "$clone/.git/hooks"; do
    if [[ -e "$ro_clone_path" ]]; then
      bwrap_args+=(--ro-bind "$ro_clone_path" "$ro_clone_path")
    fi
  done

  bwrap_args+=(
    --remount-ro "$coord_root"
    --remount-ro "$completes_root"
    --setenv TMPDIR "$tmp"
  )
  exec "$bwrap_bin" "${bwrap_args[@]}" -- "$REAL_BASH" "$@"
elif [[ "$os_name" == Darwin ]]; then
  if [[ ! -x /usr/bin/sandbox-exec || -z "$sandbox_profile" || ! -f "$sandbox_profile" ]]; then
    echo "coord: macOS sandbox-exec or Copilot sandbox profile is unavailable; refusing uncontained shell execution." >&2
    exit 126
  fi
  exec /usr/bin/sandbox-exec -f "$sandbox_profile" env TMPDIR="$tmp" "$REAL_BASH" "$@"
else
  echo "coord: unsupported platform '$os_name' for Copilot OS shell sandbox; refusing uncontained execution." >&2
  exit 126
fi
COORD_COPILOT_BASH_WRAPPER

  chmod +x "$path"
}

# write_git_wrapper <path> <real-git> <clone-root>
#
# Emits the untracked `.coord/bin/git` shim that the generated launcher puts on
# PATH. It exists to stop an agent re-deriving checkout state the coordinator
# already owns: during an automated issue `git status` and `git diff` against
# *this clone* are refused, and `git show` is narrowed to the exact peer-pin
# form. Everything else — add, commit, push, fetch, checkout, rev-parse, config,
# log — is delegated untouched.
#
# Two properties keep the shim from becoming a liability:
#
#   1. It refuses only when the invocation actually targets this clone. A
#      product's own tooling and test suite legitimately shell out to git
#      against fixture repositories, and this repository's fast suite does
#      exactly that (`git status --porcelain` in src/gitExec.ts, `git -C <dir>
#      diff` in src/pinValidation.ts). Blocking on the subcommand alone breaks
#      `pnpm check:fast` — the very check an agent must pass before it can
#      commit. So `-C`, `--git-dir`, `--work-tree`, GIT_DIR, and GIT_WORK_TREE
#      are resolved to a path and compared against the clone rather than being
#      treated as an automatic bypass: `git -C . status` inside the clone is
#      still refused, `git -C /tmp/fixture status` is not.
#
#   2. Global options are parsed before the subcommand is chosen, so
#      `git --no-pager diff` cannot slip past a naive `$1` test.
#
# REAL_GIT is absolute and resolved once at install from a PATH without
# .coord/bin, so the shim can never re-enter itself.
write_git_wrapper() {
  local path="$1" real_git="$2" clone="$3" dir

  dir="$(dirname "$path")"
  mkdir -p "$dir" || return 1

  cat > "$path" <<EOF
#!/usr/bin/env bash
# coord-managed-git-wrapper
# Generated per clone and never tracked. Template: scripts/lib/launcher.sh.
# Regenerated by \`coord install\` and by githooks/post-merge; edits are overwritten.
set -uo pipefail
REAL_GIT="$real_git"
COORD_CLONE="$clone"
EOF

  cat >> "$path" <<'COORD_GIT_WRAPPER'

if [[ ! -x "$REAL_GIT" ]]; then
  echo "coord: real git is missing at $REAL_GIT; re-run coord install for this clone." >&2
  exit 127
fi

delegate() {
  # The native tool guard asks this same policy without executing the command.
  if [[ "${COORD_GIT_POLICY_CHECK:-}" == 1 ]]; then exit 0; fi
  exec env COORD_GIT_DELEGATE=1 "$REAL_GIT" "$@"
}

# Anything git itself spawned (hooks, and coordination's own subprocesses) is
# already inside a delegated call and must never be second-guessed.
if [[ "${COORD_GIT_DELEGATE:-}" == 1 ]]; then
  if [[ "${COORD_GIT_POLICY_CHECK:-}" == 1 ]]; then exit 0; fi
  exec "$REAL_GIT" "$@"
fi

# Owner-driven manual mode: no automated issue, no restrictions. A manual tmux
# session sets COORD_MANUAL=1 and automated sessions remove it, so an issue
# number inherited into a manual pane is not mistaken for automation.
if [[ ! "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ || "${COORD_MANUAL:-}" == 1 ]]; then
  delegate "$@"
fi

# Resolve the repository this invocation targets, and the subcommand, reading
# the global options exactly as git does.
coord_target="${GIT_WORK_TREE:-${GIT_DIR:-$PWD}}"
coord_sub=""
coord_argv=("$@")
coord_i=0
while (( coord_i < $# )); do
  case "${coord_argv[coord_i]}" in
    -C)             coord_target="${coord_argv[coord_i+1]:-}"; coord_i=$(( coord_i + 2 )) ;;
    --git-dir)      coord_target="${coord_argv[coord_i+1]:-}"; coord_i=$(( coord_i + 2 )) ;;
    --work-tree)    coord_target="${coord_argv[coord_i+1]:-}"; coord_i=$(( coord_i + 2 )) ;;
    --git-dir=*)    coord_target="${coord_argv[coord_i]#--git-dir=}"; coord_i=$(( coord_i + 1 )) ;;
    --work-tree=*)  coord_target="${coord_argv[coord_i]#--work-tree=}"; coord_i=$(( coord_i + 1 )) ;;
    -c|--namespace) coord_i=$(( coord_i + 2 )) ;;
    -*)             coord_i=$(( coord_i + 1 )) ;;
    *)              coord_sub="${coord_argv[coord_i]}"; break ;;
  esac
done

# A bare repository or a `--git-dir` points at `<worktree>/.git`; compare the
# worktree either way.
case "$coord_target" in
  /*) ;;
  *)  coord_target="$PWD/$coord_target" ;;
esac
coord_target="${coord_target%/}"
coord_target="${coord_target%/.git}"
if [[ -d "$coord_target" ]]; then
  coord_resolved="$(cd -- "$coord_target" 2>/dev/null && pwd -P)" || coord_resolved=""
  [[ -n "$coord_resolved" ]] && coord_target="$coord_resolved"
fi

if [[ "$coord_target" != "$COORD_CLONE" ]]; then
  delegate "$@"
fi

# The runtime directory that holds this clone's issues, from the clone's own
# identity keys and the nested-vs-flat topology, through $REAL_GIT so this never
# re-enters the shim. Prints the workspace directory and, for a nested layout,
# the outer runtime directory too (issue state may live under either).
coord_runtime_roots() {
  local config dir parent
  config="$("$REAL_GIT" config --local --get coord.workspaceConfig 2>/dev/null)" || return 1
  [[ -n "$config" && -f "$config" ]] || return 1
  dir="$(dirname "$config")"
  parent="$(dirname "$dir")"
  echo "$dir"
  if [[ "$(basename "$parent")" == "workspaces" ]]; then dirname "$parent"; fi
}

# A stale binding: the inherited issue number names no runtime, or one whose
# workflow already completed or was abandoned. Only this positive evidence
# relaxes the guard; an unresolvable workspace keeps the refusal below.
# cursors.json is written by JSON.stringify(value, null, 2), so top-level keys
# sit on two-space-indented lines.
# The runtime directory of the inherited issue: the first root that has one.
coord_issue_dir() {
  local roots root
  roots="$(coord_runtime_roots)" || return 1
  while IFS= read -r root; do
    [[ -d "$root/issue-$COORD_ISSUE" ]] || continue
    echo "$root/issue-$COORD_ISSUE"
    return 0
  done <<< "$roots"
  return 2
}

coord_issue_is_stale() {
  local found status
  found="$(coord_issue_dir)"
  status=$?
  [[ $status -ne 2 ]] || return 0
  [[ $status -eq 0 && -n "$found" ]] || return 1
  grep -Eq '^  "(completed|abandoned)": true,?$' "$found/cursors.json" 2>/dev/null
}

if coord_issue_is_stale; then
  delegate "$@"
fi

coord_refuse() {
  echo "coord: 'git $1' is blocked in this clone during automated issue $COORD_ISSUE." >&2
  echo "  Coordination owns this checkout and already resolved what changed." >&2
  echo "  Read bound peer artifacts from the paths listed under" >&2
  echo "  '## Bound input files' in your action.md, and read your own files directly." >&2
  exit 2
}

# Whether the action in front of this agent already lists the files a `git show`
# would be duplicating. Resolved from the clone's own identity keys and the
# nested-vs-flat topology, exactly as the launcher resolves its grants, and
# through $REAL_GIT so this never re-enters the shim.
#
# Fails open on purpose: every unreadable config, missing action, or absent
# section leaves the pinned read allowed. The documented fallback for a packet
# the coordinator could not produce must survive anything going wrong here.
coord_action_lists_files() {
  local agent issue_dir action
  agent="$("$REAL_GIT" config --local --get consensus.agentId 2>/dev/null)" || return 1
  [[ -n "$agent" ]] || return 1
  # The action of the runtime actually being guarded: beside a nested config
  # for current issues, the outer root for legacy ones.
  issue_dir="$(coord_issue_dir)" || return 1
  action="$issue_dir/agents/$agent/action.md"
  [[ -f "$action" ]] || return 1
  grep -q '^## Bound input files$' "$action" 2>/dev/null || return 1
  # A partly exported action keeps the fallback: the input that is missing from
  # disk is reachable only through its pin. See INCOMPLETE_MATERIALIZATION_NOTE
  # in src/action.ts, which is the line this matches.
  ! grep -q '^Not every bound input could be exported' "$action" 2>/dev/null
}

case "$coord_sub" in
  status|diff)
    coord_refuse "$coord_sub"
    ;;
  show)
    # Two different things wear this name. `git show <rev>` prints a commit and
    # its full diff, which is the reconnaissance `diff` is blocked for. But
    # `git show <rev>:<path>` is an ordinary file read, and a product's own
    # tooling does it against its own history — this repository's language test
    # reads `HEAD:AGENTS.md` that way. Refusing every `show` breaks the suite an
    # agent has to pass; refusing only the peer-pin read does not.
    coord_operand="${coord_argv[coord_i+1]:-}"
    case "$coord_operand" in
      *:*)
        if [[ "$coord_operand" =~ ^[0-9a-f]{40}: ]] && coord_action_lists_files; then
          # A pinned peer read the coordinator has already exported: the same
          # bytes by the expensive route, which is the repetition this change
          # exists to stop. Without the packet it stays allowed as the fallback.
          echo "coord: 'git show' is blocked in this clone during automated issue $COORD_ISSUE." >&2
          echo "  The coordinator already exported this content. Read the paths listed" >&2
          echo "  under '## Bound input files' in your action.md instead." >&2
          exit 2
        fi
        ;;
      *)
        coord_refuse "show"
        ;;
    esac
    ;;
esac

delegate "$@"
COORD_GIT_WRAPPER

  chmod +x "$path"
}

launcher_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 | awk '{print $NF}'
  else
    return 1
  fi
}

# write_launcher <path> <agent> <label> <shared-branch>
#
# Writes an executable launcher, or returns 1 for an agent with no known launch
# command rather than emitting a truncated script.
#
# The signature stays at four arguments on purpose. The mailbox grant is
# per-issue, and neither caller knows an issue number: `coord install` runs
# before any issue exists, and `githooks/post-merge` has only the clone's
# identity. Baking a drop directory in here would need a fifth argument the hook
# cannot supply, and re-rendering the file at `coord start` would make the
# coordinator write inside agent clones and give the hook a second, disagreeing
# template. So the generated launcher stays path-independent and resolves the
# current drop itself, from the clone-local coord.completesRoot key plus
# COORD_ISSUE, which coordination exports on the tmux session before the harness
# starts.
write_launcher() {
  local path="$1" agent="$2" label="$3" shared="$4" command executable setup prepare=""

  command="$(launcher_command "$agent")" || return 1
  executable="$(launcher_executable "$agent")" || return 1
  setup="launcher_environment \"$agent\" \"$executable\""
  if [[ "$agent" == cursor || "$agent" == grok ]]; then
    setup="# coord-grok-launcher-v1
$(declare -f launcher_find_grok launcher_select_grok launcher_probe launcher_help_lists launcher_check_grok launcher_prepare_grok)
$setup"
    prepare='launcher_prepare_grok "$@"'
  elif [[ "$agent" == copilot ]]; then
    setup="$(declare -f launcher_copilot_glob_escape launcher_prepare_copilot)
$setup"
    prepare='launcher_prepare_copilot "$@"'
  elif [[ "$agent" == opencode ]]; then
    setup="$(declare -f launcher_probe launcher_help_lists launcher_prepare_opencode)
$setup"
  elif [[ "$agent" != gemini ]]; then
    setup='launcher_settings "$@"
'"$setup"
  fi

  # cd by script location, not by a baked-in absolute path: a clone that moves
  # keeps working, and the file stays free of machine-specific state.
  #
  # The toolchain setup below is conditional on what the clone actually
  # contains. Coordination onboards products in any language; a launcher that
  # demanded .nvmrc and pnpm would fail on a Rust or Go repo for reasons that
  # have nothing to do with the product. Where a repo does pin Node, the pin is
  # honoured and failing to honour it is fatal — starting an agent on a fallback
  # version only defers the failure to its first commit, with a confusing error.
  cat > "$path" <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd "\$(dirname "\${BASH_SOURCE[0]}")"

# coord-start-settings-v1
$(declare -f launcher_environment launcher_vendor_command launcher_settings)
$setup

# Use the selected pnpm directly; enabling Corepack can replace native pnpm
# with an incompatible shim. Starting an agent must not change the toolchain.
if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null; then
  echo "pnpm: \$(pnpm --version)"
fi
EOF

  # Grok's grants come from launcher_prepare_grok below.
  if [[ -z "$prepare" ]]; then
    cat >> "$path" <<EOF

# Grant this harness two narrow writable directories for an automated issue:
# 1) the completion mailbox drop (Git SHA / response markers)
# 2) this agent's ballot response directory under the issue runtime
# Never grant the issue root, peer directories, or the accepted-response archive.
coord_grant=()
coord_completes_root="\$(git config --local --get coord.completesRoot 2>/dev/null || true)"
coord_workspace_config="\$(git config --local --get coord.workspaceConfig 2>/dev/null || true)"
if [[ -n "\$coord_completes_root" && "\${COORD_ISSUE:-}" =~ ^[1-9][0-9]*\$ ]]; then
  coord_drop="\$coord_completes_root/issue-\$COORD_ISSUE/$agent"
  if [[ -d "\$coord_drop" ]]; then
    coord_grant+=(--add-dir "\$coord_drop")
    echo "Completion mailbox: \$coord_drop"
  else
    echo "WARNING: completion mailbox \$coord_drop does not exist; this harness cannot publish its receipt." >&2
    echo "  Fix: coord doctor, or restart the issue so coord start recreates it." >&2
  fi
elif [[ -z "\$coord_completes_root" ]]; then
  echo "WARNING: coord.completesRoot is unset in this clone; no completion mailbox will be granted." >&2
  echo "  Fix: re-run coord install for this workspace." >&2
fi
# Response dir: derive runtime directory from coord.workspaceConfig path topology
# (nested: …/workspaces/<project>/config.json → outer runtime directory; flat: config
# dir is the runtime directory). Never read a coordRoot field from the JSON.
if [[ -n "\$coord_workspace_config" && -f "\$coord_workspace_config" && "\${COORD_ISSUE:-}" =~ ^[1-9][0-9]*\$ ]]; then
  coord_config_dir="\$(dirname "\$coord_workspace_config")"
  coord_config_parent="\$(dirname "\$coord_config_dir")"
  if [[ "\$(basename "\$coord_config_parent")" == "workspaces" ]]; then
    coord_root="\$(dirname "\$coord_config_parent")"
  else
    coord_root="\$coord_config_dir"
  fi
  coord_responses="\$coord_root/issue-\$COORD_ISSUE/agents/$agent/responses"
  if [[ -d "\$coord_responses" ]]; then
    coord_grant+=(--add-dir "\$coord_responses")
    echo "Ballot responses: \$coord_responses"
  else
    echo "WARNING: response directory \$coord_responses does not exist; ballot response actions cannot write." >&2
    echo "  Fix: coord doctor, or restart the issue so coord start recreates it." >&2
  fi
  # Bound peer artifacts the coordinator materialized for this issue. Granted as
  # the two per-issue parents, not per action: this file is regenerated by
  # githooks/post-merge with no issue and no action in hand, and the harness is
  # launched once per pane, so a grant naming a directory that only exists later
  # could never reach the running process. Both parents are created before any
  # harness starts and hold nothing but copies of artifacts already bound into
  # this agent's own action; cursors.json, the journal, peer orders, and peer
  # mailboxes all stay outside them.
  for coord_materialized in "\$coord_root/issue-\$COORD_ISSUE/inputs" "\$coord_root/issue-\$COORD_ISSUE/worktrees"; do
    if [[ -d "\$coord_materialized" ]]; then
      coord_grant+=(--add-dir "\$coord_materialized")
      echo "Bound input files: \$coord_materialized"
    fi
  done
fi
EOF
  fi

  cat >> "$path" <<EOF

# The workspace's selected GitHub account (#227): gh in this harness uses its
# token, read now from gh's credential storage by account name (never the
# active account, never an inherited token). Nothing is written to this file;
# every launch and restart re-reads it. Git uses the clone's credential helper.
# A revoked token or another login refuses the launch; an unreachable GitHub
# only warns, so an outage cannot leave the agent unable to restart.
coord_github_account="\$(git config --local --get coord.githubAccount 2>/dev/null || true)"
if [[ -n "\$coord_github_account" ]]; then
  if ! GH_TOKEN="\$(env -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN \\
      gh auth token --hostname github.com --user "\$coord_github_account" 2>/dev/null)" || [[ -z "\$GH_TOKEN" ]]; then
    echo "GitHub authentication for \$coord_github_account is unavailable." >&2
    echo "Run: coord auth login" >&2
    exit 1
  fi
  export GH_TOKEN GH_PROMPT_DISABLED=1
  unset GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
  coord_github_login="\$(gh api user --jq .login 2>&1)" && coord_github_status=0 || coord_github_status=\$?
  coord_github_expired='HTTP 401|Bad credentials'
  if [[ \$coord_github_status -eq 0 ]]; then
    if [[ "\$(printf '%s' "\$coord_github_login" | tr '[:upper:]' '[:lower:]')" != \\
          "\$(printf '%s' "\$coord_github_account" | tr '[:upper:]' '[:lower:]')" ]]; then
      echo "The saved GitHub credential for \$coord_github_account authenticates as \$coord_github_login." >&2
      echo "Run: coord auth login" >&2
      exit 1
    fi
  elif [[ "\$coord_github_login" =~ \$coord_github_expired ]]; then
    echo "GitHub authentication for \$coord_github_account has expired or been revoked." >&2
    echo "Run: coord auth login" >&2
    exit 1
  else
    echo "WARNING: could not verify GitHub account \$coord_github_account (\$(printf '%s\\n' "\$coord_github_login" | head -n 1)); continuing with its saved credential." >&2
  fi
  echo "GitHub account: \$coord_github_account"
fi

echo "=== $label agent | branches issue-<n>/$agent or $agent/<name> | shared: $shared ==="
echo "Automated issue mode: fetch your coordinator action with:"
echo "  coord next --issue <n>"
echo "  coord next --issue <n> --protocol   (if direct file reads of protocol.md are unavailable)"
echo "(uses this clone's coord.workspaceConfig + consensus.agentId)."
echo "Owner-driven manual mode: wait for the owner's chat task, then work on"
echo "  $agent/<name>"
echo "Do not fabricate coordinator actions or evidence in manual mode."
${prepare:+
$prepare
}
# Last, so every git read above this line runs unmodified: the shim refuses the
# checkout reads coordination already owns once COORD_ISSUE names an issue.
if [[ -x .coord/bin/git ]]; then
  export PATH="\$(pwd)/.coord/bin:\$PATH"
fi

$command
EOF

  if [[ "$agent" == copilot ]]; then
    local body_file="${path}.body.$$" digest
    mv "$path" "$body_file" || return 1
    digest="$(launcher_sha256 < "$body_file")" || { rm -f "$body_file"; return 1; }
    {
      head -n 1 "$body_file"
      printf '# coord-copilot-launcher-v1 sha256=%s\n' "$digest"
      tail -n +2 "$body_file"
    } > "$path" || { rm -f "$body_file"; return 1; }
    rm -f "$body_file"
  fi

  chmod +x "$path"
}
