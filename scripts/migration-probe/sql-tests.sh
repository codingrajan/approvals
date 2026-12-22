#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Rajan Agarwal
# scripts/migration-probe/sql-tests.sh <tree> [--product <slug>]
#
# Runs a product's SQL tests (D-051: Supabase semantics are proven in
# Postgres, not through a local Supabase). Boots the migration-probe
# throwaway cluster with `run.sh <tree> --keep --product <slug>` — the same
# auth stub and the same migrations directory, applied in lexical order —
# then runs every apps/<slug>/supabase/tests/*.sql against it in lexical
# order with ON_ERROR_STOP. Each test file raises on its first failed check
# and prints `NOTICE:  PASS <check>` for every check that holds; a file
# passes iff psql exits 0. Destroys the cluster it booted on every exit path.
#
# `--product <slug>` (any position) defaults to `ims-desk`, keeping today's
# CI invocation (`sql-tests.sh "$GITHUB_WORKSPACE"`) unchanged.
#
# Prints TEST lines, each file's output verbatim, the conditions block and
# RESULT: GREEN|RED|PARK. Exit 0 green, 1 red, 2 usage, 4 park.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

product=""
positional=()
args=("$@")
i=0
while [ "$i" -lt "${#args[@]}" ]; do
  a="${args[$i]}"
  if [ "$a" = "--product" ]; then
    i=$((i + 1))
    product="${args[$i]:-}"
  else
    positional+=("$a")
  fi
  i=$((i + 1))
done
product="${product:-ims-desk}"

tree="${positional[0]:-}"
if [ -z "$tree" ]; then
  echo "usage: sql-tests.sh <tree> [--product <slug>]" >&2
  exit 2
fi

tests_dir="$tree/apps/$product/supabase/tests"
test_files=()
if [ -d "$tests_dir" ]; then
  while IFS= read -r f; do
    test_files+=("$f")
  done < <(find "$tests_dir" -maxdepth 1 -type f -name '*.sql' | sort)
fi
if [ "${#test_files[@]}" -eq 0 ]; then
  echo "REFUSED no *.sql files in $tests_dir" >&2
  exit 2
fi

PREFIX="$HOME/.cache/newideas/pg-"
D=""

cleanup() {
  if [ -n "$D" ]; then
    case "$D" in
      "$PREFIX"*)
        pg_ctl -D "$D" stop -m fast >/dev/null 2>&1 || true
        rm -rf "$D"
        ;;
      *)
        echo "REFUSED unsafe cluster dir: $D" >&2
        ;;
    esac
  fi
}
trap cleanup EXIT

boot_log="$(mktemp "${TMPDIR:-/tmp}/sql-tests-boot.XXXXXX")"
bash "$SCRIPT_DIR/run.sh" "$tree" --keep --product "$product" >"$boot_log" 2>&1
probe_rc=$?
D="$(sed -n 's/^KEPT D=//p' "$boot_log" | head -n 1)"
grep -E '^(MIGRATIONS|APPLY rc=|KERNEL|RESULT:)' "$boot_log" | sed 's/^/PROBE /'
rm -f "$boot_log"
echo "PROBE rc=$probe_rc"

if [ -z "$D" ]; then
  echo "PARK: cluster never started"
  echo "RESULT: PARK"
  exit 4
fi

fail=0
for f in "${test_files[@]}"; do
  log="$(mktemp "${TMPDIR:-/tmp}/sql-tests-run.XXXXXX")"
  psql -h "$D" -d postgres -X -q -t -A -v ON_ERROR_STOP=1 -f "$f" >"$log" 2>&1
  rc=$?
  passes="$(grep -c 'NOTICE:  PASS ' "$log")"
  if [ "$rc" -eq 0 ]; then
    echo "TEST $(basename "$f") PASS rc=$rc checks=$passes"
  else
    echo "TEST $(basename "$f") FAIL rc=$rc checks_passed_before_failure=$passes"
    fail=1
  fi
  sed -e '/^[[:space:]]*$/d' -e 's/^psql:[^ ]*\.sql:\([0-9]*\): /L\1 /' "$log" | sed 's/^/  /'
  rm -f "$log"
done

echo ""
bash "$SCRIPT_DIR/../lib/conditions.sh" "$tree"

# The probe's own RED is the probe's verdict, reported above; a test file
# stands or falls on its own checks.
if [ "$fail" -ne 0 ]; then
  echo "RESULT: RED"
  exit 1
fi
echo "RESULT: GREEN"
exit 0
