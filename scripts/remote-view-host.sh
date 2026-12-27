#!/usr/bin/env bash
# Runs on the Ubuntu machine where coord runs. scripts/remote-view.sh starts it
# over SSH from your desktop; you do not normally run it yourself.
#
# Coord opens its browser page through xdg-open, which a server does not have.
# This puts a stand-in for xdg-open on PATH, reopens the issue's page, and
# prints the page's one-time link on stdout. Messages go to stderr.
set -euo pipefail
umask 077

die() {
  printf 'remote-view: %s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 2 ] || die "usage: remote-view-host.sh <issue|manual> <repository>"
key=$1
product=$2
case "$key" in
  manual) command=(manual) ;;
  '' | 0* | *[!0-9]*) die "expected an issue number or 'manual', got '$key'" ;;
  *) command=(attach "$key") ;;
esac
[ -d "$product" ] || die "no directory '$product' on $(uname -n)"
product=$(cd "$product" && pwd)
root=$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

# A command run over SSH gets a shorter PATH than a login terminal. Use the
# running tmux server's, so an agent pane coord repairs still finds its tools.
server_path=$(tmux show-environment -g PATH 2>/dev/null) ||
  die "tmux is not running on $(uname -n). Start coord there first."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
cat >"$work/bin/xdg-open" <<'EOF'
#!/usr/bin/env bash
# $1 is the file:// address of the private launch page coord just wrote.
set -euo pipefail
page=${1#file://}
printf -v page '%b' "${page//%/\\x}"
link=$(sed -n 's/.*url=\(http:[^"]*\)".*/\1/p' "$page")
[ -n "$link" ]
printf '%s\n' "$link" >"$REMOTE_VIEW_LINK.new"
mv "$REMOTE_VIEW_LINK.new" "$REMOTE_VIEW_LINK"
EOF
chmod 700 "$work/bin/xdg-open"
export REMOTE_VIEW_LINK=$work/link
export PATH="$work/bin:${server_path#PATH=}"

"$root/coord" "${command[@]}" --product "$product" --owner-ui xterm >&2 &
coord=$!
while [ ! -s "$REMOTE_VIEW_LINK" ] && kill -0 "$coord" 2>/dev/null; do sleep 0.1; done
if [ -s "$REMOTE_VIEW_LINK" ]; then
  # Coord keeps waiting for the page to connect, so hand the link over now.
  cat "$REMOTE_VIEW_LINK"
  wait "$coord"
  exit
fi
wait "$coord" || exit
die "coord made no new link. If the page is already open in a browser, close it, wait a few seconds and retry."
