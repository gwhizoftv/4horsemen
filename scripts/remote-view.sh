#!/usr/bin/env bash
# Run this on your desktop to open the browser page of a coord that is running
# on another machine, such as an EC2 instance.
#
# The page can type into your agents' terminals, so it travels only through an
# SSH tunnel between the two loopback addresses. Never publish the port.
set -euo pipefail
umask 077

die() {
  printf 'remote-view: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: remote-view.sh <ssh-host> <issue|manual> <repository>

  <ssh-host>    a host you can already reach with ssh, such as coord-aws
  <issue>       the issue coord is running there, or 'manual'
  <repository>  the onboarded repository on that host, such as ~/work/my-app

Example: remote-view.sh coord-aws 42 ~/work/my-app

Keep it running while you use the page. Ctrl-C closes the tunnel; coord and
the agents keep running. Run it again to reopen the page.
EOF
}

case "${1:-}" in -h | --help) usage; exit 0 ;; esac
[ "$#" -eq 3 ] || { usage >&2; exit 2; }
host=$1
key=$2
# Your shell expands ~ to this machine's home. SSH commands start in the
# remote home, so a path relative to it names the same place there.
repository=${3#"$HOME"/}
case "$host" in '' | -*) die "'$host' is not an SSH host" ;; esac
case "$key" in
  manual) ;;
  '' | 0* | *[!0-9]*) die "expected an issue number or 'manual', got '$key'" ;;
esac
case "$(uname -s)" in Darwin) opener=open ;; *) opener=xdg-open ;; esac

work=$(mktemp -d "${TMPDIR:-/tmp}/coord-view.XXXXXX")
socket=$work/ssh
cleanup() {
  ssh -S "$socket" -O exit "$host" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 129' HUP
trap 'exit 143' TERM

# One background connection carries the command and the tunnel, so SSH signs in
# once. It notices a dead network in about 30 seconds.
connect() {
  ssh -f -N -M -S "$socket" -o ControlPersist=no -o ConnectTimeout=10 \
    -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes "$@" "$host"
}
connect || die "cannot connect to $host with ssh"

# coord's installed command links to its checkout, which holds the other script.
remote='script=$(dirname "$(readlink -f "$HOME/.local/bin/coord")")/scripts/remote-view-host.sh
[ -x "$script" ] || { echo "remote-view: coord is missing or too old on $(uname -n). Install or update it there." >&2; exit 1; }
exec "$script"'
exec 3< <(ssh -S "$socket" "$host" "$remote $key $(printf '%q' "$repository")" </dev/null)
IFS= read -r link <&3 || link=
[ -n "$link" ] || die "no page to open from $host"
# The link decides what your browser opens, so accept only coord's own form.
[[ "$link" =~ ^http://127\.0\.0\.1:([0-9]{1,5})/launch/[a-f0-9]{64}$ ]] || die "$host sent an unexpected link"

# Coord checks the address the browser used, so both ends need the same port.
port=${BASH_REMATCH[1]}
tunnel=127.0.0.1:$port:127.0.0.1:$port
ssh -S "$socket" -O forward -L "$tunnel" "$host" ||
  die "cannot use port $port on this computer. Close any other remote-view for $host, or the program using that port, and retry."

# Pass the browser a private file. A link in its arguments would be visible to
# other users of this computer.
page=$work/open.html
printf '%s\n' '<!doctype html><meta name="referrer" content="no-referrer">' \
  "<meta http-equiv=\"refresh\" content=\"0;url=$link\"><title>Opening Coord</title>" >"$page"
"$opener" "$page" || die "cannot open a browser"
cat <&3 >/dev/null

printf 'Tunnel open to %s on port %s. Keep this running while you use the page; Ctrl-C closes it.\n' "$host" "$port"
lost=false
while sleep 3; do
  if ssh -S "$socket" -O check "$host" 2>/dev/null; then continue; fi
  [ "$lost" = true ] || printf 'Lost the connection to %s. Reconnecting; the page recovers by itself.\n' "$host"
  lost=true
  rm -f "$socket"
  if connect -o BatchMode=yes -L "$tunnel" 2>/dev/null; then
    printf 'Reconnected to %s.\n' "$host"
    lost=false
  fi
done
