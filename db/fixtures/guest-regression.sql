-- 仅在隔离库、005 后运行，包含合成数据，事务回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name) values ('guest-test-reviewer','测试负责人'),('guest-test-employee','测试成员');
insert into mr_private.admins(userid) values ('guest-test-reviewer');
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id)
  values ('guest-test-corp','reviewer-on-wecom','guest-test-reviewer');
insert into mr_private.rooms(id,name,site,location,capacity) values ('guest-test-room','访客测试会议室','访客测试点','101',3);
insert into mr_private.room_managers(room_id,userid) values ('guest-test-room','guest-test-reviewer');

do $$
declare
  key_a text:=repeat('a',64);
  key_b text:=repeat('b',64);
  d text:=to_char(timezone('Asia/Shanghai',now())::date+2,'YYYY-MM-DD');
  form jsonb:=jsonb_build_object('roomId','guest-test-room','people',2,'purpose','内部策划会','needs','白板',
    'contactName','访客甲','contactInfo','分机 139','date',d,'start','09:30','end','10:00','requestId',gen_random_uuid());
  response jsonb;
  bean jsonb;
  bid text;
begin
  assert not has_function_privilege('anon','public.mr_guest_bootstrap(text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.mr_guest_mutate(text,text,jsonb,text)','EXECUTE');
  assert has_function_privilege('service_role','public.mr_guest_mutate(text,text,jsonb,text)','EXECUTE');
  assert not exists(select 1 from jsonb_array_elements(public.mr_admin_snapshot('guest-test-reviewer')->'members') x where x->>'id'='/guest/system');
  begin
    insert into mr_private.room_managers(room_id,userid) values ('guest-test-room','/guest/system');
    raise exception 'guest could become reviewer';
  exception when check_violation then null; end;
  begin
    insert into mr_private.admins(userid) values ('/guest/system');
    raise exception 'guest could become administrator';
  exception when check_violation then null; end;
  begin
    perform public.mr_guest_bootstrap(null);
    raise exception 'empty ticket accepted';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_guest_mutate(key_a,null,form-'contactName',null);
    raise exception 'missing name accepted';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.mr_guest_mutate(key_a,null,form||jsonb_build_object('contactName',chr(12288)),null);
    raise exception 'blank name accepted';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.mr_guest_mutate(key_a,null,form||jsonb_build_object('contactInfo',E'\t'),null);
    raise exception 'blank contact accepted';
  exception when sqlstate 'PT400' then null; end;

  response:=public.mr_guest_mutate(key_a,null,form,null);
  bid:=response->>'id';
  assert bid is not null and response->>'status'='pending';
  assert public.mr_guest_mutate(key_a,null,form,null)=response;
  assert not exists(select 1 from mr_private.notifications where booking_id=bid and delivery_userid is not null);
  begin
    perform public.mr_guest_mutate(key_a,null,form||'{"people":3}',null);
    raise exception 'modified retry accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.mr_mutate('guest-test-employee',null,form);
    raise exception 'member booked occupied guest slot';
  exception when sqlstate 'PT409' then null; end;
  select x into bean from jsonb_array_elements(public.mr_guest_bootstrap(key_b)->'bookings') x where x->>'roomId'='guest-test-room';
  assert bean->>'status'='busy' and bean->>'id'<>bid and
    bean-array['id','roomId','date','start','end','status']='{}'::jsonb;
  select x into bean from jsonb_array_elements(public.mr_guest_bootstrap(key_b)->'rooms') x where x->>'id'='guest-test-room';
  assert bean->'hasReviewer'='true'::jsonb and bean->'managerIds'='[]'::jsonb and bean->'managerNames'='[]'::jsonb;
  select x into bean from jsonb_array_elements(public.mr_guest_bootstrap(key_a)->'bookings') x where x->>'id'=bid;
  assert bean->>'contactInfo'=form->>'contactInfo' and bean->>'ownerId'='guest-self';
  select x into bean from jsonb_array_elements(public.mr_bootstrap('guest-test-reviewer')->'bookings') x where x->>'id'=bid;
  assert bean->>'contactName'=form->>'contactName';
  begin
    perform public.mr_guest_mutate(key_b,bid,'{"action":"cancel","version":1}',null);
    raise exception 'foreign receipt cancelled';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_guest_mutate(key_a,bid,'{"action":"approve","version":1}',null);
    raise exception 'guest approved own booking';
  exception when sqlstate 'PT403' then null; end;
  perform public.mr_mutate('guest-test-reviewer',bid,jsonb_build_object(
    'action','propose','version',1,'date',d,'start','11:00','end','12:00','note','测试改期'));
  select x into bean from jsonb_array_elements(public.mr_guest_bootstrap(key_b)->'bookings') x where x->>'roomId'='guest-test-room';
  assert bean->>'start'='11:00' and bean->>'status'='busy' and not bean?'proposal';
  assert public.mr_guest_mutate(key_a,bid,'{"action":"accept","version":2}',null)->>'status'='approved';
  assert public.mr_guest_mutate(key_a,bid,'{"action":"cancel","version":3}',null)->>'status'='cancelled';
  assert not exists(select 1 from mr_private.slots where booking_id=bid);
  assert not exists(select 1 from jsonb_array_elements(public.mr_guest_bootstrap(key_b)->'bookings') x where x->>'roomId'='guest-test-room');
  response:=public.mr_guest_mutate(key_a,null,form||jsonb_build_object('requestId',gen_random_uuid()),'guest-test-corp');
  bid:=response->>'id';
  assert exists(select 1 from jsonb_array_elements(public.mr_claim_wecom_notifications('guest-test-corp',8)) x
    where x->>'bookingId'=bid and x->>'recipient'='reviewer-on-wecom');
  perform public.mr_mutate_with_channel('guest-test-reviewer',bid,'{"action":"approve","version":1}','guest-test-corp');
  assert not exists(select 1 from mr_private.notifications where booking_id=bid and recipient='/guest/system'
    and delivery_userid is not null);
end;
$$;
rollback;
