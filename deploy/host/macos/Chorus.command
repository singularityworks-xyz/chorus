#!/bin/bash
set -eu
umask 077
cd -P "$(dirname "$0")"
exec /usr/bin/env -i HOME="$HOME" PATH="$PWD/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin" LANG=en_US.UTF-8 "$PWD/bin/node" "$PWD/start.mjs"
