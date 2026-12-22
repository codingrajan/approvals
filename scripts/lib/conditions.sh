#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Rajan Agarwal
# conditions.sh [tree] [port]
# Prints a conditions block to stdout as "COND KEY=value" lines.
set -euo pipefail

tree="${1:-.}"
port="${2:-}"

set +e
sha="$(git -C "$tree" rev-parse --short HEAD 2>/dev/null)"
rc=$?
set -e
if [ "$rc" -ne 0 ] || [ -z "$sha" ]; then
  sha="unknown"
fi

set +e
uptime_out="$(uptime)"
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  load1="unknown"; load5="unknown"; load15="unknown"
else
  loads="$(printf '%s\n' "$uptime_out" | sed -E 's/.*load averages?:? *//')"
  load1="$(printf '%s\n' "$loads" | awk -F'[, ]+' '{print $1}')"
  load5="$(printf '%s\n' "$loads" | awk -F'[, ]+' '{print $2}')"
  load15="$(printf '%s\n' "$loads" | awk -F'[, ]+' '{print $3}')"
fi

set +e
page_size="$(sysctl -n hw.pagesize 2>/dev/null)"
rc=$?
set -e
if [ "$rc" -ne 0 ] || [ -z "$page_size" ]; then
  page_size=4096
fi

set +e
vmstat_out="$(vm_stat 2>/dev/null)"
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  free_mb="unknown"
else
  free_pages="$(printf '%s\n' "$vmstat_out" | awk '/^Pages free:/ {gsub("\\.","",$3); print $3}')"
  inactive_pages="$(printf '%s\n' "$vmstat_out" | awk '/^Pages inactive:/ {gsub("\\.","",$3); print $3}')"
  free_pages="${free_pages:-0}"
  inactive_pages="${inactive_pages:-0}"
  free_mb=$(( (free_pages + inactive_pages) * page_size / 1024 / 1024 ))
fi

if [ -n "$port" ]; then
  set +e
  port_holder="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n1)"
  set -e
  if [ -z "$port_holder" ]; then
    port_holder="none"
  fi
else
  port_holder="none"
fi

set +e
node_version="$(node --version 2>/dev/null)"
rc=$?
set -e
if [ "$rc" -ne 0 ] || [ -z "$node_version" ]; then
  node_version="unknown"
fi

set +e
pnpm_version="$(pnpm --version 2>/dev/null)"
rc=$?
set -e
if [ "$rc" -ne 0 ] || [ -z "$pnpm_version" ]; then
  pnpm_version="unknown"
fi

ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "COND sha=${sha}"
echo "COND load1=${load1}"
echo "COND load5=${load5}"
echo "COND load15=${load15}"
echo "COND free_mb=${free_mb}"
echo "COND port_holder=${port_holder}"
echo "COND node=${node_version}"
echo "COND pnpm=${pnpm_version}"
echo "COND ts=${ts}"
