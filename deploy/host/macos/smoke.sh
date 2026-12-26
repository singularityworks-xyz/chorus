#!/bin/bash
# Only run against a package built from trusted inputs. No system installation.
set -eu
umask 077
pkg=$(realpath "$1")
work=$(mktemp -d /private/tmp/chorus-package.XXXXXX)
cleanup() {
  if [[ -n ${pid:-} ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
pkgutil --expand-full "$pkg" "$work/expanded"
cd "$work/expanded/Payload"
export HOME="$work/home"
mkdir "$HOME"
# Relocate only the extracted connector path for this rehearsal.
sed -i '' "s|/Library/Application Support/Chorus Host/connectors|$PWD/connectors|" installation.json

probe() {
  ./Chorus.command >"$work/host.log" 2>&1 &
  pid=$!
  for ((i=0;i<200;i++)); do
    grep -q 'Press Control-C' "$work/host.log" && break
    kill -0 "$pid" || { tail -20 "$work/host.log" >&2; exit 1; }
    sleep 0.25
  done
  grep -q 'Press Control-C' "$work/host.log"
  curl -qfsS --noproxy '*' --max-time 5 http://127.0.0.1:3000/ -o /dev/null
  local status
  status=$(curl -qsS --noproxy '*' --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:2000/workspace)
  [[ $status == 401 || $status == 403 ]]
  if [[ ! -f $work/cookies ]]; then
    curl -qfsS --noproxy '*' --max-time 5 -X POST http://127.0.0.1:2001/auth/local-session \
      -H 'Origin: http://127.0.0.1:3000' -H 'x-chorus-local-bootstrap: 1' -c "$work/cookies" -o /dev/null
  fi
  curl -qfsS --noproxy '*' --max-time 5 -b "$work/cookies" http://127.0.0.1:2000/workspace -o /dev/null
  if ./Chorus.command >"$work/conflict.log" 2>&1; then exit 1; fi
  grep -q 'needs loopback port' "$work/conflict.log"
  kill -TERM "$pid"
  wait "$pid"
  unset pid
  grep -q shutdown-complete "$work/host.log"
}
probe
probe
echo "Host authentication, port conflict, restart and shutdown passed."
