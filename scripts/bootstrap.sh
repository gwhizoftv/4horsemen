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

default_root=${COORD_INSTALL_ROOT:-"$HOME/.local/share/coordination"}
root=$default_root
source_repo=${COORD_SOURCE:-https://github.com/gwhizoftv/4horsemen.git}
source_given=false
update_from=
update_from_given=false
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
      source_given=true
      shift 2
      ;;
    --update-from)
      [ "$#" -ge 2 ] || die "--update-from requires an absolute local checkout directory"
      update_from=$2
      update_from_given=true
      shift 2
      ;;
    --no-path)
      install_path=false
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: bootstrap.sh [--root <path>] [--source <git-url-or-path> | --update-from <absolute-local-checkout>] [--no-path]

Defaults:
  --root   $COORD_INSTALL_ROOT or ~/.local/share/coordination
  --source $COORD_SOURCE or https://github.com/gwhizoftv/4horsemen.git
  --update-from fetch main from an absolute local checkout into an existing install without changing origin
  PATH     install ~/.local/bin/coord unless --no-path is supplied

Public install: curl -fsSL <public-raw-bootstrap-url> | sh
Inspect-first alternative: clone with Git, then pass --source <local-path>.
For private forks, authenticate Git before cloning; bootstrap itself needs no gh.
Bootstrap offers to install missing Git, Bash and pnpm 12, then gh and tmux,
then Node >=26 if needed after checkout. Each brew install needs a yes from
the terminal. Without Homebrew or a terminal, install missing tools manually.
You can skip gh and tmux and still build coord.
Dependencies still require registry access unless already cached locally.
EOF
      exit 0
      ;;
    *) die "unknown option $1" ;;
  esac
done

if [ "$source_given" = true ]; then
  case "$source_repo" in
    ""|-*) die "--source must be a non-empty Git URL or local repository not starting with '-'" ;;
  esac
fi
if [ "$update_from_given" = true ]; then
  [ "$source_given" = false ] || die "--update-from cannot be combined with --source"
  case "$update_from" in
    /*) ;;
    *) die "--update-from requires an absolute local checkout directory" ;;
  esac
  [ -d "$update_from" ] || die "--update-from directory does not exist: $update_from"
fi

missing_tools() {
  missing=
  for tool do
    if ! command -v "$tool" >/dev/null 2>&1; then
      missing="${missing:+$missing }$tool"
    fi
  done
  printf '%s' "$missing"
}

# A skipped offer returns 1. A failed installation always stops bootstrap.
offer_install() {
  purpose=$1
  shift
  printf 'coord bootstrap: missing %s (%s)\n' "$*" "$purpose" >&2
  if ! command -v brew >/dev/null 2>&1; then
    printf 'Homebrew unavailable. Install %s with your package manager and rerun bootstrap.\n' "$*" >&2
    return 1
  fi
  if [ "$1" = node ]; then
    printf '%s\n' "Homebrew may upgrade or link Node and change which Node your product uses." >&2
  fi

  # Under curl | sh, stdin still contains the rest of this script.
  printf 'Run "brew install %s" now? [y/N] ' "$*" >&2
  answer=
  if ! IFS= read -r answer 2>/dev/null </dev/tty; then
    printf '\nNo terminal answer. ' >&2
    answer=
  fi
  case "$answer" in
    [yY]|[yY][eE][sS]) ;;
    *)
      printf 'Skipped. Run "brew install %s" manually and rerun bootstrap.\n' "$*" >&2
      return 1
      ;;
  esac

  brew install "$@" </dev/tty || die "brew install $* failed. Resolve the error and rerun bootstrap."
  hash -r
  unresolved=$(missing_tools "$@")
  [ -z "$unresolved" ] || die "still missing $unresolved after installation. Check Homebrew links and PATH, then rerun bootstrap."
}

# Split only the fixed command names returned by missing_tools.
required=$(missing_tools git bash pnpm)
if [ -n "$required" ]; then
  offer_install "building and running coord requires Git, Bash and pnpm 12" $required || exit 1
fi
runtime=$(missing_tools gh tmux)
if [ -n "$runtime" ]; then
  offer_install "gh for GitHub operations, tmux for agent sessions" $runtime ||
    printf '%s\n' "coord bootstrap: continuing with the driver build." >&2
fi

case "$root" in
  /*) ;;
  *) root=$(pwd)/$root ;;
esac

created=false
if [ ! -e "$root" ]; then
  [ "$update_from_given" = false ] || die "--update-from requires an existing install root: $root"
  case "$source_repo" in
    ""|-*) die "source must be a non-empty Git URL or local repository not starting with '-'" ;;
  esac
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
  if [ "$update_from_given" = true ]; then
    git -C "$root" fetch "$update_from" refs/heads/main
    git -C "$root" merge --ff-only FETCH_HEAD ||
      die "install root cannot fast-forward to main from update checkout; reconcile it without reset or force"
  else
    git -C "$root" fetch origin main
    git -C "$root" merge --ff-only origin/main ||
      die "install root cannot fast-forward to origin/main; reconcile it without reset or force"
  fi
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

selector=$root/scripts/lib/node-runtime.sh
[ -f "$selector" ] && [ -x "$selector" ] || die "checkout is missing an executable $selector"
coord_node_bin=$(
  # Send the path straight to the outer capture on fd 3. Only stderr goes
  # into the diagnostic, even if the selector succeeds with a warning.
  exec 3>&1
  status=0
  diagnostic=$("$selector" --resolve 2>&1 >&3) || status=$?
  [ -z "$diagnostic" ] || printf '%s\n' "$diagnostic" >&2
  [ "$status" -ne 0 ] || exit 0

  # Only automatic discovery exhausting both PATH and nvm warrants an offer.
  [ "${COORD_NODE+x}" != x ] && [ "$status" -eq 1 ] || exit "$status"
  case "$diagnostic" in
    (*"no compatible installed Node found."*) ;;
    (*) exit "$status" ;;
  esac
  offer_install "coord requires Node >= 26" node >&2 || exit 1
  "$selector" --resolve
)

printf '%s\n' "coord bootstrap: installing dependencies in $root"
(
  cd "$root"
  export PATH="$(dirname "$coord_node_bin"):$PATH"
  # A pnpm shim may read stdin. Keep the terminal for interactive builds,
  # but never let it consume the remaining script under curl | sh.
  if [ ! -t 0 ]; then exec </dev/null; fi
  pnpm_version=$(pnpm --version </dev/null) || die "cannot run pnpm. Check for a broken shim and install pnpm 12."
  printf '%s\n' "$pnpm_version" | grep -Eq '^12\.[0-9]+\.[0-9]+$' ||
    die "pnpm 12 is required (found $pnpm_version). Install pnpm 12 and rerun bootstrap."
  pnpm install --frozen-lockfile
  pnpm build
)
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

runtime=$(missing_tools gh tmux)
if [ -n "$runtime" ]; then
  printf 'coord bootstrap: built coord. Still missing %s (gh for GitHub operations, tmux for agent sessions). Install with your package manager or Homebrew: brew install %s\n' "$runtime" "$runtime" >&2
else
  printf '%s\n' "coord bootstrap: ready; next run: coord onboard /path/to/product"
fi
