#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Rajan Agarwal
# scripts/migration-probe/run.sh <tree> [migration] [--keep] [--product <slug>]
#
# Applies a product's migration to a throwaway Postgres cluster reached only
# over its own unix socket (listen_addresses='') and runs assert.sql (plus the
# product's spec file) against it. Never touches the host's 5432 server.
#
# `--product <slug>` (any position, like `--keep`) selects which product this
# probe stands over. `slug` must match `^[a-z][a-z0-9-]*$` and `apps/<slug>`
# must exist in `tree`, else `REFUSED` exit 2. Default is `ims-desk`, which
# keeps every default below identical to before this flag existed:
# `migration` defaults to `apps/<slug>/supabase/migrations`, the SQL-test
# directory is `apps/<slug>/supabase/tests`, and the product's spec rows come
# from `spec/<slug>.sql` next to this script — REQUIRED; a product with no
# spec rows here cannot go red on its own behaviour, so a missing spec file
# is refused rather than silently skipped.
#
# `migration` defaults to the migrations DIRECTORY (D-047: from S6 on there is
# a 0002); every `*.sql` file in it is applied in lexical order and the
# expected lists (RLS, grants, functions, kernel block) are derived from
# their concatenation, in that same order. A single-file arg still works —
# it applies just that one file, as before.
#
# After the assertions it runs apps/<slug>/supabase/tests/*.sql (S13: the
# RLS proof suite and the kernel tests) against the same cluster and prints
# one `SQLTEST <file> PASS|FAIL` line each; a failing file turns the probe
# RED. Skipped under --keep or MIGRATION_PROBE_SQL_TESTS=0.
#
# `--keep` (any position) leaves the cluster running on exit instead of
# stopping and destroying it, and prints `KEPT D=<socket dir>` once it is up
# — for scripts/db-types/gen.mjs, which reuses this cluster rather than
# standing up a second one. The caller that passes --keep owns tearing the
# cluster down (pg_ctl -D <dir> stop -m fast; rm -rf <dir>).
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

keep=0
product=""
positional=()
args=("$@")
i=0
while [ "$i" -lt "${#args[@]}" ]; do
  a="${args[$i]}"
  if [ "$a" = "--keep" ]; then
    keep=1
  elif [ "$a" = "--product" ]; then
    i=$((i + 1))
    product="${args[$i]:-}"
  else
    positional+=("$a")
  fi
  i=$((i + 1))
done

product="${product:-ims-desk}"
if ! printf '%s' "$product" | grep -qE '^[a-z][a-z0-9-]*$'; then
  echo "REFUSED invalid --product slug: $product" >&2
  exit 2
fi

tree="${positional[0]:-}"
if [ -z "$tree" ]; then
  echo "usage: run.sh <tree> [migration] [--keep] [--product <slug>]" >&2
  exit 2
fi

if [ ! -d "$tree/apps/$product" ]; then
  echo "REFUSED apps/$product not found in tree: $tree" >&2
  exit 2
fi

spec_file="$SCRIPT_DIR/spec/$product.sql"
if [ ! -f "$spec_file" ]; then
  echo "REFUSED no spec rows for $product: scripts/migration-probe/spec/$product.sql" >&2
  exit 2
fi

echo "PRODUCT $product"

migration_arg="${positional[1]:-$tree/apps/$product/supabase/migrations}"

migration_files=()
if [ -d "$migration_arg" ]; then
  while IFS= read -r f; do
    migration_files+=("$f")
  done < <(find "$migration_arg" -maxdepth 1 -type f -name '*.sql' | sort)
  if [ "${#migration_files[@]}" -eq 0 ]; then
    echo "REFUSED no *.sql files in migration dir: $migration_arg" >&2
    exit 2
  fi
elif [ -f "$migration_arg" ]; then
  migration_files=("$migration_arg")
else
  echo "REFUSED migration not found: $migration_arg" >&2
  exit 2
fi

echo "MIGRATIONS $(printf '%s\n' "${migration_files[@]}" | xargs -n1 basename | paste -sd, -)"

migration="/tmp/migration-probe-concat.$$.sql"
: > "$migration"
for f in "${migration_files[@]}"; do
  cat "$f" >> "$migration"
  echo "" >> "$migration"
done

if ! command -v initdb >/dev/null 2>&1; then
  echo "PARK: initdb absent"
  echo "RESULT: PARK"
  exit 4
fi

D="$HOME/.cache/newideas/pg-$$"
PREFIX="$HOME/.cache/newideas/pg-"

cluster_started=0

cleanup() {
  case "$D" in
    "$PREFIX"*) ;;
    *)
      echo "REFUSED unsafe cluster dir" >&2
      exit 5
      ;;
  esac
  if [ "$keep" -eq 0 ]; then
    if [ "$cluster_started" -eq 1 ]; then
      pg_ctl -D "$D" stop -m fast >/dev/null 2>&1 || true
    fi
    rm -rf "$D"
  fi
  rm -f "$migration"
}
trap cleanup EXIT

mkdir -p "$HOME/.cache/newideas"

set +e
LC_ALL=C initdb -D "$D" >/dev/null 2>&1
initdb_rc=$?
set -e
if [ "$initdb_rc" -ne 0 ]; then
  echo "PARK: initdb failed rc=$initdb_rc"
  echo "RESULT: PARK"
  exit 4
fi

set +e
LC_ALL=C pg_ctl -D "$D" -o "-c listen_addresses='' -k $D" -w start >/dev/null 2>&1
start_rc=$?
set -e
if [ "$start_rc" -ne 0 ]; then
  echo "PARK: pg_ctl start failed rc=$start_rc"
  echo "RESULT: PARK"
  exit 4
fi
cluster_started=1
if [ "$keep" -eq 1 ]; then
  echo "KEPT D=$D"
fi

# The migration is written for a Supabase project, which always provisions a
# populated `auth` schema (auth.users, auth.uid()) before any product
# migration runs. A bare `initdb` cluster has neither. Stub the two symbols
# the migration actually references so the probe can reach the RLS/grant/
# kernel statements it exists to check, without editing the migration file
# itself (0001_init.sql is never touched by this script).
#
# The stub also reproduces the two Supabase behaviours the S0b assertions
# stand over: (a) the shipped default privileges in `public` (every new
# table/function/sequence arrives granted to anon + authenticated), so
# DEFAULT_PRIVS and the revoke-before-grant rule are tested against the real
# starting state, not an empty pg_default_acl; (b) `auth.uid()` reads the
# request's JWT `sub` GUC, as Supabase's does, so assert.sql can act as a
# seeded member inside a rolled-back transaction. `auth.users.email` exists
# on every Supabase project; the stub carries it for actor snapshots.
psql -h "$D" -d postgres -v ON_ERROR_STOP=1 -q >/dev/null 2>&1 <<'SQL'
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
SQL

set +e
psql -h "$D" -d postgres -v ON_ERROR_STOP=1 -f "$migration" >/tmp/migration-probe-apply.$$.log 2>&1
apply_rc=$?
set -e
echo "APPLY rc=$apply_rc"
cat /tmp/migration-probe-apply.$$.log
rm -f /tmp/migration-probe-apply.$$.log

# --- derive expected lists from the migration itself (law 5: never hardcode) ---

rls_expected="$(
  grep -iE '^[[:space:]]*alter table [a-zA-Z_]+[[:space:]]+enable row level security' "$migration" \
    | sed -E 's/^[[:space:]]*alter table ([a-zA-Z_]+)[[:space:]]+enable row level security.*/\1/I' \
    | sort | paste -sd, -
)"

# Any table grant whose privilege list names insert, update or delete (in any
# combination) to authenticated — S0b's periods (insert, update) and members
# (update, delete) are partial grants the original all-three pattern missed.
# The privilege list is anchored to `grant` and ends at ` on `, so
# `grant execute on function delete_period(...)` is never captured.
auth_grants_block="$(
  awk '
    BEGIN { capturing=0; buf="" }
    capturing==0 && /^[ \t]*grant[ \t]+((insert|update|delete|select)[ \t]*,[ \t]*)*(insert|update|delete)([ \t]*,[ \t]*(insert|update|delete|select))*[ \t]+on[ \t]/ {
      capturing=1; buf=$0
      if ($0 ~ /;/) { print buf; capturing=0; buf="" }
      next
    }
    capturing==1 {
      buf=buf" "$0
      if ($0 ~ /;/) { print buf; capturing=0; buf="" }
    }
  ' "$migration"
)"

auth_writes_expected="$(
  printf '%s\n' "$auth_grants_block" \
    | sed -E 's/.*on (.*) to authenticated;.*/\1/I' \
    | tr ',' '\n' \
    | sed -E 's/^[[:space:]]+|[[:space:]]+$//g' \
    | sed '/^$/d' \
    | sort -u | paste -sd, -  # a table granted by two statements is one table
)"

functions_expected="$(
  grep -iE '^create function ' "$migration" \
    | sed -E 's/^create function ([a-zA-Z_]+)\(.*/\1/I' \
    | sort | paste -sd, -
)"

set +e
psql -h "$D" -d postgres -X -v ON_ERROR_STOP=1 \
  -v rls_expected="$rls_expected" \
  -v auth_writes_expected="$auth_writes_expected" \
  -v functions_expected="$functions_expected" \
  -f "$SCRIPT_DIR/assert.sql" -f "$spec_file" -A -F' | ' -t >/tmp/migration-probe-assert.$$.log 2>&1
assert_rc=$?
set -e
cat /tmp/migration-probe-assert.$$.log

assert_fail=0
if [ "$assert_rc" -ne 0 ]; then
  assert_fail=1
fi
if grep -qE '^\s*\S+\s*\|\s*FAIL\s*\|' /tmp/migration-probe-assert.$$.log; then
  assert_fail=1
fi
rm -f /tmp/migration-probe-assert.$$.log

# --- KERNEL assertion: audit_events DDL, whitespace-normalised, vs the
# frozen block in docs/shared/kernel-approvals.md. Done here (shell), not SQL.
kernel_doc="$tree/docs/shared/kernel-approvals.md"

extract_block() {
  awk '
    /^create table audit_events \(/ { on=1 }
    on==1 { print }
    on==1 && /^create unique index on audit_events \(subject_id, seq\);/ { on=0 }
  ' "$1"
}

normalise() {
  sed -E 's/[[:space:]]+/ /g; s/^ +//; s/ +$//' | sed '/^$/d'
}

mig_block_file="/tmp/migration-probe-mig-kernel.$$.sql"
doc_block_file="/tmp/migration-probe-doc-kernel.$$.sql"
extract_block "$migration" | normalise > "$mig_block_file"
if [ -f "$kernel_doc" ]; then
  extract_block "$kernel_doc" | normalise > "$doc_block_file"
else
  : > "$doc_block_file"
fi

set +e
kernel_diff="$(diff -u "$doc_block_file" "$mig_block_file")"
kernel_rc=$?
set -e
rm -f "$mig_block_file" "$doc_block_file"

if [ "$kernel_rc" -eq 0 ] && [ -n "$(extract_block "$migration")" ]; then
  echo "KERNEL PASS"
else
  echo "KERNEL FAIL"
  echo "$kernel_diff"
  assert_fail=1
fi

# --- SQL tests (S13): apps/ims-desk/supabase/tests/*.sql against this same
# cluster, each in its own rolled-back transaction, so the RLS proof suite is
# part of what this probe stands over (and what mutation-ring's `migration`
# rows can bite through). Skipped under --keep — the caller owns the cluster
# and runs its own tests (sql-tests.sh, db-types/gen.mjs) — and when
# MIGRATION_PROBE_SQL_TESTS=0, which isolates the assertions above.
sql_tests_dir="$tree/apps/$product/supabase/tests"
if [ "$keep" -eq 0 ] && [ "${MIGRATION_PROBE_SQL_TESTS:-1}" != "0" ] && [ -d "$sql_tests_dir" ]; then
  while IFS= read -r f; do
    set +e
    psql -h "$D" -d postgres -X -q -t -A -v ON_ERROR_STOP=1 -f "$f" >/tmp/migration-probe-sqltest.$$.log 2>&1
    t_rc=$?
    set -e
    t_passes="$(grep -c 'NOTICE:  PASS ' /tmp/migration-probe-sqltest.$$.log || true)"
    if [ "$t_rc" -eq 0 ]; then
      echo "SQLTEST $(basename "$f") PASS rc=$t_rc checks=$t_passes"
    else
      echo "SQLTEST $(basename "$f") FAIL rc=$t_rc checks_passed_before_failure=$t_passes"
      { grep -E 'ERROR|FAIL' /tmp/migration-probe-sqltest.$$.log | head -n 5 | sed 's/^/  /'; } || true
      assert_fail=1
    fi
    rm -f /tmp/migration-probe-sqltest.$$.log
  done < <(find "$sql_tests_dir" -maxdepth 1 -type f -name '*.sql' | sort)
else
  echo "SQLTEST skipped (keep=$keep MIGRATION_PROBE_SQL_TESTS=${MIGRATION_PROBE_SQL_TESTS:-1})"
fi

echo ""
bash "$SCRIPT_DIR/../lib/conditions.sh" "$tree"

if [ "$apply_rc" -ne 0 ]; then
  assert_fail=1
fi

if [ "$assert_fail" -ne 0 ]; then
  echo "RESULT: RED"
  exit 1
fi

echo "RESULT: GREEN"
exit 0
