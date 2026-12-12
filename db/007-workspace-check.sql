-- 在 006 之后执行一次。提供仅服务端可调用的只读部署预检；不创建预约、通知或其他业务记录。
begin;

create function public.mr_workspace_check() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  requirement record;
  probe record;
  routine regprocedure;
  available boolean;
  rpc_ok boolean := true;
  capabilities jsonb := '{}'::jsonb;
  missing_rpcs jsonb := '[]'::jsonb;
  checks jsonb := '{}'::jsonb;
  errors jsonb := '[]'::jsonb;
  hours_ok boolean := true;
  probe_date date := timezone('Asia/Shanghai',statement_timestamp())::date + 2;
  actual_start timestamp;
  actual_end timestamp;
  accepted boolean;
  exact_times boolean;
  probe_ok boolean;
  probe_error text;
begin
  -- 契约编号只说明本 RPC 的响应格式。能力取决于当前函数及服务端权限，
  -- 营业边界取决于实际 parse_slot 行为，不能用静态迁移编号代替检查。
  for requirement in select * from (values
    ('bookings','public.mr_bootstrap(text)'),
    ('bookings','public.mr_mutate_with_channel(text,text,jsonb,text)'),
    ('administration','public.mr_admin_snapshot(text)'),
    ('administration','public.mr_admin_mutate_with_channel(text,jsonb,text)'),
    ('attachments','public.mr_attachment_read(text,text,text)'),
    ('attachments','public.mr_attachment_reserve(text,text,text,text,text,integer,text)'),
    ('attachments','public.mr_attachment_commit(text,text,text)'),
    ('attachments','public.mr_attachment_cleanup_claim(integer)'),
    ('attachments','public.mr_attachment_cleanup_done(text)'),
    ('identities','public.mr_wecom_actor(text,text)'),
    ('identities','public.mr_password_actor(uuid,text)'),
    ('guestBookings','public.mr_guest_bootstrap(text)'),
    ('guestBookings','public.mr_guest_mutate(text,text,jsonb,text)'),
    ('notifications','public.mr_claim_wecom_notifications(text,integer)'),
    ('notifications','public.mr_finish_notification(text,text,text)')
  ) as required(capability,signature) loop
    routine := to_regprocedure(requirement.signature);
    available := coalesce(has_function_privilege('service_role',routine::oid,'EXECUTE'),false);
    capabilities := jsonb_set(capabilities,array[requirement.capability],to_jsonb(
      available and coalesce((capabilities->>requirement.capability)::boolean,true)
    ));
    if not available then
      rpc_ok := false;
      missing_rpcs := missing_rpcs || to_jsonb(requirement.signature);
    end if;
  end loop;

  for probe in select * from (values
    ('beforeOpenRejected','09:00','09:30',false),
    ('openingAccepted','09:30','10:00',true),
    ('closingAccepted','17:30','18:00',true),
    ('afterCloseRejected','17:30','18:30',false)
  ) as boundary(check_name,starts,ends,should_accept) loop
    accepted := false;
    exact_times := false;
    probe_error := null;
    begin
      -- 仅调用解析函数；不进入业务变更 RPC，也不领取通知或清理任务。
      select begin_at,finish_at into actual_start,actual_end
      from mr_private.parse_slot(jsonb_build_object(
        'date',probe_date,'start',probe.starts,'end',probe.ends
      ));
      accepted := true;
      exact_times := coalesce(actual_start=probe_date+probe.starts::time
        and actual_end=probe_date+probe.ends::time,false);
    exception
      when sqlstate 'PT400' then null;
      when others then probe_error := sqlstate;
    end;
    probe_ok := probe_error is null and accepted=probe.should_accept
      and (not accepted or exact_times);
    checks := jsonb_set(checks,array[probe.check_name],to_jsonb(probe_ok));
    hours_ok := hours_ok and probe_ok;
    if probe_error is not null then
      -- 不返回底层错误文本、数据库定义、成员或预约内容。
      errors := errors || jsonb_build_object('check',probe.check_name,'code',probe_error);
    end if;
  end loop;

  return jsonb_build_object(
    'contractVersion',1,'ok',rpc_ok and hours_ok,
    'capabilities',capabilities,'missingRpcs',missing_rpcs,
    'businessHours',jsonb_build_object('expectedOpen','09:30','expectedClose','18:00',
      'probeDate',probe_date,'ok',hours_ok,'checks',checks,'errors',errors)
  );
end;
$$;

revoke all on function public.mr_workspace_check() from public,anon,authenticated;
grant execute on function public.mr_workspace_check() to service_role;
notify pgrst,'reload schema';
commit;
