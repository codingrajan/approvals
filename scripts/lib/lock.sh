#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Rajan Agarwal
# lock.sh take <workflow-name> [caller-pid]
# lock.sh release <workflow-name>
set -euo pipefail

action="${1:-}"
name="${2:-}"

if [ -z "$action" ] || [ -z "$name" ]; then
  echo "usage: lock.sh take|release <workflow-name> [caller-pid]" >&2
  exit 2
fi

cache_dir="${HOME}/.cache/newideas"
lock_file="${cache_dir}/host.lock"

take() {
  local caller_pid="${3:-${PPID}}"
  mkdir -p "$cache_dir"

  if [ -f "$lock_file" ]; then
    local existing_pid existing_workflow
    existing_pid="$(awk -F= '/^pid=/{print $2}' "$lock_file")"
    existing_workflow="$(awk -F= '/^workflow=/{print $2}' "$lock_file")"
    if [ -n "$existing_pid" ] && kill -0 "$existing_pid" 2>/dev/null; then
      # The park reason names the HOLDER, not the requester (law 3 / law 10).
      echo "LOCK BUSY pid=${existing_pid} workflow=${existing_workflow} requested-by=${name}"
      exit 4
    else
      echo "LOCK STALE pid=${existing_pid} reclaimed"
    fi
  fi

  {
    echo "pid=${caller_pid}"
    echo "workflow=${name}"
  } > "$lock_file"

  echo "LOCK TAKEN pid=${caller_pid} workflow=${name}"
  exit 0
}

release() {
  if [ ! -f "$lock_file" ]; then
    echo "LOCK NOT-OURS"
    exit 3
  fi

  local recorded_workflow
  recorded_workflow="$(awk -F= '/^workflow=/{print $2}' "$lock_file")"

  if [ "$recorded_workflow" != "$name" ]; then
    echo "LOCK NOT-OURS"
    exit 3
  fi

  rm -f "$lock_file"
  echo "LOCK RELEASED"
  exit 0
}

case "$action" in
  take)
    take "$@"
    ;;
  release)
    release
    ;;
  *)
    echo "usage: lock.sh take|release <workflow-name> [caller-pid]" >&2
    exit 2
    ;;
esac
