#!/bin/bash
# usage: test/run.sh <work dir>   (needs PostgreSQL 16 and the postgrest binary in the work dir)
W=$1; H=$(cd "$(dirname "$0")/.." && pwd); B=/usr/lib/postgresql/16/bin; rm -rf /tmp/pgt; mkdir /tmp/pgt; chown postgres /tmp/pgt
pg() { su postgres -c "$1"; }
pg "$B/initdb -D /tmp/pgt/d -A trust >/dev/null && $B/pg_ctl -D /tmp/pgt/d -o '-p 5544 -k /tmp/pgt' -w -l /tmp/pgt/log start >/dev/null"
P="psql -h /tmp/pgt -p 5544 -U postgres -v ON_ERROR_STOP=1 -qAt"
# the roles and default grants Supabase projects start with
$P -c "create role anon; create role authenticated; create role service_role bypassrls; create role web login noinherit; grant anon,authenticated,service_role to web;
 grant usage on schema public to anon,authenticated,service_role; alter default privileges in schema public grant all on tables to anon,authenticated,service_role; alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;"
K=$($P -f $H/setup/setup.sql 2>/dev/null | tail -1); K2=$($P -f $H/setup/setup.sql 2>/dev/null | tail -1); [ "$K" = "$K2" ] && [ ${#K} = 67 ] && echo "setup OK"
for r in anon authenticated; do for q in "select * from team_tasks" "select team_api('state','$K','{}')"; do $P -c "set role $r; $q" >/dev/null 2>&1 && echo "LEAK: $r can run $q"; done; done
printf 'db-uri="postgres://web@127.0.0.1:5544/postgres"\ndb-schemas="public"\ndb-anon-role="anon"\njwt-secret="%s"\nserver-port=3055\n' "$(printf 'x%.0s' {1..40})" > /tmp/pgt/c.conf
$W/postgrest /tmp/pgt/c.conf >/tmp/pgt/rest.log 2>&1 & R=$!
sleep 2; NODE_NO_WARNINGS=1 node $H/test/e2e.mjs http://127.0.0.1:3055 $K $W; X=$?
kill $R; pg "$B/pg_ctl -D /tmp/pgt/d -m fast stop >/dev/null"; exit $X
