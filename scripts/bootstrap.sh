#!/bin/sh
# Install or update a complete Four Horsemen checkout and optionally link
# ~/.local/bin/coord.
#
# Public install: curl -fsSL <public-raw-bootstrap-url> | sh
# Or inspect a Git clone first, then run:
#   sh /path/to/clone/scripts/bootstrap.sh --source /path/to/clone
# For private forks, authenticate Git and supply the local clone as --source.
set -eu

die() {
  printf '%s\n' "coord bootstrap: $*" >&2
  exit 1
}

say() {
  printf '%s\n' "coord bootstrap: $*" >&2
}

# Set $missing to the named commands that are not on PATH.
find_missing() {
  missing=
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing${missing:+ }$tool"
  done
}

# offer_install <purpose> <tool>...: ask, install with Homebrew, then verify.
# Each tool's command and Homebrew formula share a name. Returns 1 if skipped.
# Under `curl | sh` stdin is this script, so both the answer and Homebrew's
# input come from the terminal.
offer_install() {
  purpose=$1
  shift
  say "missing: $* ($purpose)"
  if ! command -v brew >/dev/null 2>&1; then
    say "Homebrew was not found. Install these with your package manager (coord needs Node >= 26 and pnpm 12), then rerun this command: $*"
    return 1
  fi
  if [ "$*" = node ]; then
    say "warning: this may upgrade or link Homebrew's Node and change which Node your products use. To avoid that, decline, install Node >= 26 separately and set COORD_NODE to its bin/node."
  fi
  printf '%s' "coord bootstrap: run 'brew install $*' now? [y/N] " >&2
  answer=
  if ! { IFS= read -r answer </dev/tty; } 2>/dev/null; then
    answer=
    printf '\n' >&2
  fi
  case "$answer" in
    [Yy]|[Yy][Ee][Ss]) ;;
    *)
      say "skipped; to install manually, run: brew install $*"
      return 1
      ;;
  esac
  brew install "$@" </dev/tty || die "Homebrew could not install: $*; resolve the error above, then rerun this command"
  hash -r
  find_missing "$@"
  [ -z "$missing" ] ||
    die "still not on PATH after installation: $missing; check PATH and 'brew link', then rerun this command"
}

default_root=${COORD_INSTALL_ROOT:-"$HOME/.local/share/coordination"}
root=$default_root
source_repo=${COORD_SOURCE:-https://github.com/gwhizoftv/4horsemen.git}
install_path=true

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      [ "$#" -ge 2 ] || die "--root requires a path"
      root=$2
      shift 2
      ;;
    --source)
      [ "$#" -ge 2 ] || die "--source requires a Git URL or local repository"
      source_repo=$2
      shift 2
      ;;
    --no-path)
      install_path=false
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: bootstrap.sh [--root <path>] [--source <git-url-or-path>] [--no-path]

Defaults:
  --root   $COORD_INSTALL_ROOT or ~/.local/share/coordination
  --source $COORD_SOURCE or https://github.com/gwhizoftv/4horsemen.git
  PATH     install ~/.local/bin/coord unless --no-path is supplied

Public install: curl -fsSL <public-raw-bootstrap-url> | sh
Inspect-first alternative: clone with Git, then pass --source <local-path>.
For private forks, authenticate Git before cloning; bootstrap itself needs no gh.
Dependencies still require registry access unless already cached locally.

Missing git, bash, pnpm, gh, tmux or Node >= 26 are offered through an existing
Homebrew. Each install command is shown first and runs only if you answer yes
at the terminal; otherwise you get manual instructions.
EOF
      exit 0
      ;;
    *) die "unknown option $1" ;;
  esac
done

# $missing holds fixed command names, so splitting it into arguments is intended.
find_missing git bash pnpm
if [ -n "$missing" ] && ! offer_install "needed to install and run coord" $missing; then
  die "cannot continue without: $missing. Git, Bash, Node 26 and pnpm 12 are required; install them, then rerun this command"
fi
find_missing gh tmux
if [ -n "$missing" ]; then
  offer_install "needed to run issues, not to build coord" $missing || :
fi

case "$root" in
  /*) ;;
  *) root=$(pwd)/$root ;;
esac

created=false
if [ ! -e "$root" ]; then
  mkdir -p "$(dirname "$root")"
  git clone --branch main "$source_repo" "$root"
  created=true
else
  [ -d "$root" ] || die "install root exists but is not a directory: $root"
  top=$(git -C "$root" rev-parse --show-toplevel 2>/dev/null) ||
    die "install root is not a Git worktree: $root"
  physical_root=$(cd "$root" && pwd -P)
  [ "$top" = "$physical_root" ] || die "install root must be the worktree root: $root"
  [ "$(git -C "$root" status --porcelain)" = "" ] ||
    die "install root is dirty; commit, stash, or remove local changes before updating $root"
  branch=$(git -C "$root" branch --show-current)
  [ "$branch" = "main" ] || die "install root is on '$branch', not main; switch it deliberately before updating"
  git -C "$root" fetch origin main
  git -C "$root" merge --ff-only origin/main ||
    die "install root cannot fast-forward to origin/main; reconcile it without reset or force"
fi

git_dir=$(git -C "$root" rev-parse --absolute-git-dir)
metadata=$git_dir/coord-bootstrap.json
if [ "$created" = true ]; then
  cat >"$metadata" <<'EOF'
{
  "version": 1,
  "ownsInstallRoot": true
}
EOF
fi

printf '%s\n' "coord bootstrap: installing dependencies in $root"
node_selector=$root/scripts/lib/node-runtime.sh
[ -f "$node_selector" ] && [ -x "$node_selector" ] ||
  die "checkout is incomplete: $node_selector is missing or not executable"
if ! coord_node_bin=$("$node_selector" --resolve 2>/dev/null); then
  selector_status=0
  selector_error=$("$node_selector" --resolve 2>&1) || selector_status=$?
  printf '%s\n' "$selector_error" >&2
  # Offer Node only when discovery itself came up empty. An explicit COORD_NODE
  # is authoritative, and any other failure is not fixed by installing Node.
  [ "${COORD_NODE+x}" != x ] && [ "$selector_status" -eq 1 ] || exit 1
  case "$selector_error" in
    *"no compatible installed Node found."*) ;;
    *) exit 1 ;;
  esac
  offer_install "coord needs Node >= 26" node ||
    die "Node >= 26 is required; install it, then rerun this command to resume from $root"
  coord_node_bin=$("$node_selector" --resolve)
fi
pnpm_version=$(cd "$root" && PATH="$(dirname "$coord_node_bin"):$PATH" pnpm --version) ||
  die "pnpm --version failed; repair or replace the pnpm at $(command -v pnpm), then rerun this command"
case "$pnpm_version" in
  12.*) ;;
  *) die "pnpm 12 is required, but $(command -v pnpm) reports $pnpm_version; install pnpm 12, then rerun this command" ;;
esac
(cd "$root" && PATH="$(dirname "$coord_node_bin"):$PATH" pnpm install --frozen-lockfile)
(cd "$root" && PATH="$(dirname "$coord_node_bin"):$PATH" pnpm build)
[ -f "$root/dist/main.js" ] || die "build completed without dist/main.js; inspect the pnpm output above"

if [ "$install_path" = true ]; then
  bin_dir=$HOME/.local/bin
  launcher=$bin_dir/coord
  mkdir -p "$bin_dir"
  if [ -e "$launcher" ] || [ -L "$launcher" ]; then
    if [ -L "$launcher" ] && [ "$(readlink "$launcher")" = "$root/coord" ]; then
      :
    else
      die "$launcher already exists and is not the managed link to $root/coord; move it aside or use --no-path"
    fi
  else
    ln -s "$root/coord" "$launcher"
  fi
  case :${PATH:-}: in
    *:"$bin_dir":*) ;;
    *) printf '%s\n' "coord bootstrap: add $bin_dir to PATH" >&2 ;;
  esac
  printf '%s\n' "coord bootstrap: installed $launcher"
fi

find_missing gh tmux
if [ -z "$missing" ]; then
  printf '%s\n' "coord bootstrap: ready; next run: coord onboard /path/to/product"
else
  if command -v brew >/dev/null 2>&1; then
    remedy="with Homebrew, run: brew install $missing"
  else
    remedy="install with your package manager: $missing"
  fi
  printf '%s\n' "coord bootstrap: built, but coord cannot run issues yet (gh: GitHub issues and pull requests; tmux: agent sessions); missing: $missing; $remedy"
fi
