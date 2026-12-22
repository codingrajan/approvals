#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Rajan Agarwal
# kill-own.sh <pid>
# Kills a process only if <pid> matches the pid recorded in the host lock.
set -euo pipefail

pid="${1:-}"

if [ -z "$pid" ]; then
  echo "usage: kill-own.sh <pid>" >&2
  exit 2
fi

lock_file="${HOME}/.cache/newideas/host.lock"

if [ ! -f "$lock_file" ]; then
  echo "KILL REFUSED pid=${pid} not-in-lock"
  exit 3
fi

recorded_pid="$(awk -F= '/^pid=/{print $2}' "$lock_file")"

if [ "$pid" != "$recorded_pid" ]; then
  echo "KILL REFUSED pid=${pid} not-in-lock"
  exit 3
fi

set +e
kill "$pid"
rc=$?
set -e

if [ "$rc" -ne 0 ]; then
  exit "$rc"
fi

echo "KILL OWN pid=${pid}"
exit 0
