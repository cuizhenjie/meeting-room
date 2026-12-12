-- 仅在隔离库执行 001–007 后运行。故障注入逐段回滚，不调用业务变更或外部接口。
begin read only;
set local plpgsql.check_asserts=on;
do $$ begin
  assert not has_function_privilege('anon','public.mr_workspace_check()','EXECUTE');
  assert not has_function_privilege('authenticated','public.mr_workspace_check()','EXECUTE');
  assert has_function_privilege('service_role','public.mr_workspace_check()','EXECUTE');
  assert not has_schema_privilege('service_role','mr_private','USAGE');
  assert not has_table_privilege('service_role','mr_private.bookings','SELECT');
end $$;
set local role anon;
do $$ begin
  perform public.mr_workspace_check();
  raise exception 'anon 调用了工作区预检';
exception when insufficient_privilege then null;
end $$;
set local role authenticated;
do $$ begin
  perform public.mr_workspace_check();
  raise exception 'authenticated 调用了工作区预检';
exception when insufficient_privilege then null;
end $$;
set local role service_role;
do $$
declare result jsonb := public.mr_workspace_check();
begin
  assert result->>'contractVersion'='1' and result->>'ok'='true';
  assert result->'capabilities'='{"bookings":true,"administration":true,"attachments":true,"identities":true,"guestBookings":true,"notifications":true}'::jsonb;
  assert result->'missingRpcs'='[]'::jsonb;
  assert result#>'{businessHours,checks}'='{"beforeOpenRejected":true,"openingAccepted":true,"closingAccepted":true,"afterCloseRejected":true}'::jsonb;
  assert result#>'{businessHours,errors}'='[]'::jsonb;
  assert (result#>>'{businessHours,probeDate}')::date>timezone('Asia/Shanghai',statement_timestamp())::date;
  assert result-array['contractVersion','ok','capabilities','missingRpcs','businessHours']='{}'::jsonb;
end $$;
rollback;

-- 007 的契约存在，但数据库仍使用旧的 08:00 开始规则时，不能误报成功。
begin;
set local plpgsql.check_asserts=on;
do $$
declare
  current_definition text := pg_get_functiondef('mr_private.parse_slot(jsonb)'::regprocedure);
  legacy_definition text := replace(current_definition,'09:30','08:00');
begin
  assert legacy_definition<>current_definition;
  execute legacy_definition;
end $$;
do $$
declare result jsonb := public.mr_workspace_check();
begin
  assert result->>'contractVersion'='1';
  assert result->>'ok'='false';
  assert result#>>'{businessHours,ok}'='false';
  assert result#>>'{businessHours,checks,beforeOpenRejected}'='false';
  assert result#>>'{businessHours,checks,openingAccepted}'='true';
  assert result#>>'{businessHours,checks,closingAccepted}'='true';
  assert result#>>'{businessHours,checks,afterCloseRejected}'='true';
  assert result->'missingRpcs'='[]'::jsonb;
end $$;
rollback;

-- 只有拒绝非法时段还不够：合法开店、闭店边界也必须实际通过解析。
begin;
set local plpgsql.check_asserts=on;
create or replace function mr_private.parse_slot(p jsonb,out begin_at timestamp,out finish_at timestamp)
language plpgsql set search_path=pg_catalog as $$
begin
  raise sqlstate 'PT400' using message='隔离故障注入：解析器拒绝所有时段';
end $$;
do $$
declare result jsonb := public.mr_workspace_check();
begin
  assert result->>'ok'='false';
  assert result#>>'{businessHours,checks,beforeOpenRejected}'='true';
  assert result#>>'{businessHours,checks,afterCloseRejected}'='true';
  assert result#>>'{businessHours,checks,openingAccepted}'='false';
  assert result#>>'{businessHours,checks,closingAccepted}'='false';
end $$;
rollback;

-- 函数存在但服务端角色不可执行时，能力预检必须失败。
begin;
set local plpgsql.check_asserts=on;
revoke execute on function public.mr_guest_mutate(text,text,jsonb,text) from service_role;
do $$
declare result jsonb := public.mr_workspace_check();
begin
  assert result->>'ok'='false';
  assert result#>>'{capabilities,guestBookings}'='false';
  assert result->'missingRpcs' @> '["public.mr_guest_mutate(text,text,jsonb,text)"]'::jsonb;
  assert result#>>'{businessHours,ok}'='true';
end $$;
rollback;

-- 缺少 RPC 与缺少权限都应被识别，不能靠其他可达 RPC 掩盖。
begin;
set local plpgsql.check_asserts=on;
alter function public.mr_guest_bootstrap(text) rename to mr_guest_bootstrap_qa_missing;
do $$
declare result jsonb := public.mr_workspace_check();
begin
  assert result->>'ok'='false';
  assert result#>>'{capabilities,guestBookings}'='false';
  assert result->'missingRpcs' @> '["public.mr_guest_bootstrap(text)"]'::jsonb;
end $$;
rollback;
