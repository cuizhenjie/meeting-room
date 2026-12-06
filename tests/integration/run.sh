#!/usr/bin/env bash
# Start a disposable loopback-only PostgreSQL cluster and a real next start process.
set -euo pipefail
cd "$(dirname "$0")/../.."
for cmd in initdb pg_ctl psql openssl node; do command -v "$cmd" >/dev/null || { echo "$cmd is required" >&2; exit 1; }; done
test -f .next/BUILD_ID || { echo 'Run npm ci and npm run build first.' >&2; exit 1; }
work="$(mktemp -d)"
export TEST_WORK="$work" PGHOST=127.0.0.1 PGDATABASE=postgres
export PGPORT="${TEST_PG_PORT:-$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")}"
cleanup() {
  pg_ctl -D "$work/db" -m fast stop >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
initdb -D "$work/db" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$work/db" -l "$work/postgres.log" -o "-c unix_socket_directories='' -p $PGPORT -c listen_addresses=127.0.0.1" start >/dev/null
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
create role anon; create role authenticated; create role service_role;
create schema storage;
create table storage.objects (bucket_id text);
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
SQL
psql -Xq -v ON_ERROR_STOP=1 -f db/001-bookings.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/rooms.example.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/002-attachments.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/003-admin.sql
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin
  assert (select count(*)=2 from mr_private.sites);
  assert (select count(*)=2 from mr_private.rooms r join mr_private.sites s on s.name=r.site);
end $$;
insert into mr_private.members(userid,display_name) values ('test_admin','方宁'),('test_admin_b','周宜');
insert into mr_private.admins(userid) values ('test_admin'),('test_admin_b');
SQL
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' -keyout "$work/key.pem" -out "$work/cert.pem" >/dev/null 2>&1
node tests/integration/run.mjs
node tests/integration/run.mjs --password
