#!/usr/bin/env bash
# Migration proof (docs/32 Stage 10): a season-sized store on v0.6.2, the version client boxes run,
# updated by this release's `db:deploy`. The figures' fingerprints before and after must be equal,
# and each data step must do exactly its job.
#
#   scripts/migration-proof.sh postgresql://user:password@localhost:5432
#
# Local throwaway databases only. Needs coldchain_perf (filled by scripts/perf-seed.sql). Recreates
# coldchain_v062proof and leaves it updated, for running the new code against.
set -euo pipefail
BASE=${1:?usage: scripts/migration-proof.sh <postgres url without a database name>}
PSQL=${PSQL:-psql}
SRC=$BASE/coldchain_perf
DB=$BASE/coldchain_v062proof
ROOT=$(git rev-parse --show-toplevel)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
q() { "$PSQL" -At -v ON_ERROR_STOP=1 "$@"; }
v() { q "$@" | tr -d '\r'; }  # a value read back (psql on Windows ends lines with CR)

echo "== An empty store on v0.6.2's own migrations"
git -C "$ROOT" archive v0.6.2 packages/db/prisma | tar -x -C "$TMP"
q -q -c "DROP DATABASE IF EXISTS coldchain_v062proof" -c "CREATE DATABASE coldchain_v062proof" "$BASE/postgres"
(cd "$ROOT/packages/db" && DATABASE_URL="$DB?schema=public" pnpm exec prisma migrate deploy \
  --schema "$(win "$TMP/packages/db/prisma/schema.prisma")" >/dev/null)
echo "   $(v -c 'select count(*) from _prisma_migrations' "$DB") migrations"

echo "== The generated season copied in, v0.6.2's columns only"
# Foreign keys and the financial guards stay on (no superuser here, and nothing is switched off),
# so a table refused for a missing parent row waits for the next round. Entries travel with their
# lines in one transaction, as the app writes them: v0.6.2 takes a posted entry's lines only then,
# and checks at commit that they balance.
declare -A COLS
while IFS='|' read -r t c; do COLS[$t]=$c; done < <(v -c "select table_name, string_agg(quote_ident(column_name), ','
  order by ordinal_position) from information_schema.columns where table_schema = 'public'
  and table_name not in ('_prisma_migrations', 'audit_log', 'deploy_runs') group by 1 order by 1" "$DB")
out() { q -q -c "\copy (select ${COLS[$1]} from $1) to '$(win "$TMP/$1")'" "$SRC"; }
copy() {
  if [ "$1" = journal_entries ]; then
    out journal_entries && out journal_entry_lines &&
      q -1 -q -c "\copy journal_entries (${COLS[journal_entries]}) from '$(win "$TMP/journal_entries")'" \
        -c "\copy journal_entry_lines (${COLS[journal_entry_lines]}) from '$(win "$TMP/journal_entry_lines")'" "$DB"
  else
    q -c "\copy (select ${COLS[$1]} from $1) to stdout" "$SRC" | q -q -c "\copy $1 (${COLS[$1]}) from pstdin" "$DB"
  fi
}
pending=$(printf '%s\n' "${!COLS[@]}" | grep -vx journal_entry_lines | sort | tr '\n' ' ')
while [ -n "$pending" ]; do
  left=""
  for t in $pending; do copy "$t" 2>/dev/null || left="$left $t"; done
  if [ "$(echo $left | wc -w)" = "$(echo $pending | wc -w)" ]; then
    set -- $left; echo "   no progress; $1 refused:"; copy "$1" || true; exit 1
  fi
  pending=${left# }
done
v -c "select '   ' || (select count(*) from lots) || ' lots, ' || (select count(*) from invoices) || ' bills, '
  || (select count(*) from journal_entry_lines) || ' ledger lines, ' || (select count(*) from parties) || ' parties'" "$DB"

echo "== Rows only an update meets (changes of owner, tax-registered stores)"
q -q -f "$ROOT/scripts/migration-proof-rows.sql" "$DB"

echo "== Update with this release's db:deploy"
q -f "$ROOT/scripts/migration-snapshot.sql" "$DB" > "$TMP/before.txt"
(cd "$ROOT/packages/db" && DATABASE_URL="$DB?schema=public" pnpm db:deploy | tail -3)
q -f "$ROOT/scripts/migration-snapshot.sql" "$DB" > "$TMP/after.txt"

echo "== Checks"
fails=0
check() {
  if [ "$(v -c "$2" "$DB")" = t ]; then echo "   ok    $1"; else echo "   FAIL  $1"; fails=$((fails + 1)); fi
}
if diff "$TMP/before.txt" "$TMP/after.txt" > "$TMP/diff.txt"; then
  echo "   ok    figures unchanged: $(wc -l < "$TMP/after.txt") fingerprints equal (stock, owed, ledger, bills, payments)"
else
  echo "   FAIL  figures changed:"; cat "$TMP/diff.txt"; fails=$((fails + 1))
fi
check "0047: only LOT-MP-A (seasonal, full change of owner, seller's bill standing) is marked season-billed" \
  "select coalesce(string_agg(lot_number, ',' order by lot_number), '') = 'LOT-MP-A' from lots where season_fee_billed"
check "0050: every good has its single unit, in Urdu too ($(v -c "select string_agg(name || ' ' || unit_name || '/' || unit_name_urdu, ', ' order by name) from commodities" "$DB"))" \
  "select bool_and(unit_name is not null and unit_name_urdu is not null) from commodities"
check "0054: a registered store with no saved rate gets 18%" \
  "select settings ->> 'gst_default_rate' = '18' from facilities where name = 'MP-TAX-1'"
check "0054: a registered store keeps its saved 17%" \
  "select settings ->> 'gst_default_rate' = '17' from facilities where name = 'MP-TAX-2'"
check "0054: the unregistered season store gets no rate" \
  "select not (settings ? 'gst_default_rate') from facilities where id = '00000000-0000-0000-0000-000000000001'"
check "0038: no lot below zero, so the balance check is validated" \
  "select convalidated from pg_constraint where conname = 'lots_current_balance_nonnegative'"
check "all $(ls -d "$ROOT"/packages/db/prisma/migrations/*/ | wc -l) migrations applied, none failed" \
  "select count(*) = $(ls -d "$ROOT"/packages/db/prisma/migrations/*/ | wc -l)
     and count(*) filter (where finished_at is null or rolled_back_at is not null) = 0 from _prisma_migrations"
check "the update is recorded as succeeded" "select succeeded from deploy_runs order by id desc limit 1"

echo "== The new code on the updated store: the general ledger, a page at a time"
if (cd "$ROOT/apps/api" && DATABASE_URL="$DB?schema=public" pnpm exec tsx "$(win "$ROOT/scripts/gl-paging-check.mts")" | sed 's/^/   /'); then :; else
  fails=$((fails + 1))
fi
[ "$fails" = 0 ] && echo "== Proof holds" || { echo "== $fails check(s) failed"; exit 1; }
