#!/usr/bin/env bash
# Start a disposable loopback-only PostgreSQL cluster and a real next start process.
set -euo pipefail
cd "$(dirname "$0")/../.."
for cmd in initdb pg_ctl psql openssl node; do command -v "$cmd" >/dev/null || { echo "$cmd is required" >&2; exit 1; }; done
test -f .next/BUILD_ID || { echo 'Run pnpm install and pnpm run build first.' >&2; exit 1; }
work="$(mktemp -d)"
export TEST_WORK="$work" PGHOST=127.0.0.1 PGDATABASE=postgres
export PGPORT="${TEST_PG_PORT:-$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")}"
cleanup() {
  local result=$?
  pg_ctl -D "$work/db" -m fast stop >/dev/null 2>&1 || true
  if [[ -n "${TEST_ARTIFACT_DIR:-}" ]]; then
    mkdir -p "$TEST_ARTIFACT_DIR" || true
    cp "$work/postgres.log" "$TEST_ARTIFACT_DIR/postgres.log" 2>/dev/null || true
    printf '{"exitCode":%s}\n' "$result" > "$TEST_ARTIFACT_DIR/runner-result.json" || true
  fi
  rm -rf "$work"
  return "$result"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
initdb -D "$work/db" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$work/db" -l "$work/postgres.log" -o "-c unix_socket_directories='' -p $PGPORT -c listen_addresses=127.0.0.1" start >/dev/null
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users (
  id uuid primary key, email text, raw_app_meta_data jsonb not null default '{}',
  banned_until timestamptz, deleted_at timestamptz
);
create table auth.sessions (
  id uuid primary key, user_id uuid not null references auth.users, not_after timestamptz
);
create table auth.mfa_factors (user_id uuid, status text);
insert into auth.users(id,email,raw_app_meta_data) values
  ('40000000-0000-4000-9000-000000000001','admin@example.test','{"wecom_userid":"test_admin_b"}'),
  ('40000000-0000-4000-9000-000000000002','uuid-admin@example.test','{}');
create schema storage;
create table storage.objects (bucket_id text);
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
SQL
psql -Xq -v ON_ERROR_STOP=1 -f db/001-bookings.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/rooms.example.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/002-attachments.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/attachments-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/003-admin.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/admin-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/004-wecom-identity.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/wecom-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/005-guest-bookings.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/guest-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/006-business-hours.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/007-workspace-check.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/workspace-check-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/008-super-admin.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/009-super-review.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/super-admin-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/010-delete-admin.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/delete-admin-regression.sql
bootstrap_admin() {
  sed -e "/admin_userid constant/s/REPLACE_WITH_MEMBER_ID/$1/" \
    -e "/admin_name constant/s/REPLACE_WITH_DISPLAY_NAME/测试管理员/" \
    -e "/admin_provider constant/s/'email'/'$2'/" db/fixtures/admin-bootstrap.example.sql |
    psql -Xq -v ON_ERROR_STOP=1
}
# Exercise the real SQL Editor template, including a UUID copied from the wrong branch.
if bootstrap_admin '40000000-0000-4000-9000-000000000099' email > "$work/bootstrap-error" 2>&1; then
  echo 'Administrator bootstrap accepted an unknown Auth UUID' >&2
  exit 1
fi
grep -q '本工作区分支' "$work/bootstrap-error"
bootstrap_admin test_admin_b email
bootstrap_admin test_admin_b email
bootstrap_admin '40000000-0000-4000-9000-000000000002' email
bootstrap_admin '40000000-0000-4000-9000-000000000002' email
bootstrap_admin test_admin wecom
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin
  assert (select count(*)=1 from mr_private.admins where userid='40000000-0000-4000-9000-000000000002');
  assert (select count(*)=1 from mr_private.admins where is_super_admin);
  assert exists(select 1 from mr_private.admins where userid='test_admin_b' and is_super_admin);
  assert exists(select 1 from mr_private.admins where userid='test_admin' and not is_super_admin);
  assert not exists(select 1 from mr_private.members where userid='40000000-0000-4000-9000-000000000099');
  assert (select count(*)=2 from mr_private.sites);
  assert (select count(*)=2 from mr_private.rooms r join mr_private.sites s on s.name=r.site);
end $$;
update mr_private.members set display_name='方宁' where userid='test_admin';
update mr_private.members set display_name='周宜' where userid='test_admin_b';
delete from mr_private.admins where userid='40000000-0000-4000-9000-000000000002';
delete from mr_private.members where userid='40000000-0000-4000-9000-000000000002';
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id)
  select 'fake-enterprise',userid,userid from mr_private.members where userid in
  ('replace_manager_a','replace_manager_b','replace_employee_a','replace_employee_b','test_admin','test_admin_b');
SQL
# Upgrade an existing ordinary administrator before testing new grants in both login modes.
psql -Xq -v ON_ERROR_STOP=1 -f db/011-admin-menu-permissions.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/admin-menu-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/012-member-lifecycle.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/member-lifecycle-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/013-member-delete-review.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/member-delete-review-regression.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/014-member-account.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/fixtures/member-account-regression.sql
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' -keyout "$work/key.pem" -out "$work/cert.pem" >/dev/null 2>&1
node tests/integration/run.mjs
node tests/integration/run.mjs --password
node tests/integration/run.mjs --cutover
