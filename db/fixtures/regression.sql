-- 仅在已执行 init.sql 的隔离测试库运行；整个事务会回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name,active) values
  ('qa-owner','申请人',true),('qa-other','另一位员工',true),('qa-manager','会议室负责人',true),
  ('qa-deputy','代理负责人',true),('qa-other-manager','其他房间负责人',true),('qa-inactive','停用成员',false);
insert into mr_private.rooms(id,name,site,location,capacity) values
  ('qa-room','会议室 A','试点','2 层',8),('qa-room-b','会议室 B','试点','3 层',12);
insert into mr_private.room_managers(room_id,userid) values
  ('qa-room','qa-manager'),('qa-room','qa-deputy'),('qa-room-b','qa-other-manager');

create function pg_temp.expect_error(p_actor text,p_id text,p_payload jsonb,p_code text) returns void
language plpgsql as $$
begin
  begin
    perform public.mr_mutate(p_actor,p_id,p_payload);
  exception when others then
    if sqlstate=p_code then return; end if;
    raise;
  end;
  raise exception '意外成功；预期 SQLSTATE %，参数 %',p_code,p_payload;
end;
$$;
do $$
declare
  date_text text:=to_char(timezone('Asia/Shanghai',now())::date+7,'YYYY-MM-DD');
  form jsonb;
  item jsonb;
  response jsonb;
  other jsonb;
  mine text;
  notifications jsonb;
  notice jsonb;
begin
  assert not has_schema_privilege('authenticated','mr_private','USAGE');
  assert not has_function_privilege('anon','public.mr_mutate(text,text,jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','public.mr_claim_notifications(integer)','EXECUTE');
  assert has_function_privilege('service_role','public.mr_mutate(text,text,jsonb)','EXECUTE');
  begin
    perform public.mr_bootstrap('qa-inactive');
    raise exception '停用账号仍可访问';
  exception when sqlstate 'PT403' then null;
  end;
  form:=jsonb_build_object('roomId','qa-room','date',date_text,'start','09:30','end','10:30','purpose','保密事由',
    'people',4,'needs','视频','contactName','联系人','contactInfo','联系人企微号','requestId','test-1');
  perform pg_temp.expect_error('qa-owner',null,form-'contactInfo','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"purpose":{}}','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"people":9}','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"date":"2025-02-30"}','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"date":"2000-01-01"}','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"start":"07:30"}','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"start":"09:15"}','PT400');
  perform pg_temp.expect_error('qa-owner',null,form||'{"start":"11:00"}','PT400');
  perform pg_temp.expect_error('qa-other-manager',null,form||'{"roomId":"qa-room-b"}','PT409');
  response:=public.mr_mutate('qa-owner',null,form);
  mine:=response->>'id';
  assert response->>'status'='pending';
  assert public.mr_mutate('qa-owner',null,form)=response;
  perform pg_temp.expect_error('qa-owner',null,form||'{"people":5}','PT409');
  perform pg_temp.expect_error('qa-other',null,form,'PT409');
  other:=public.mr_mutate('qa-other',null,form||'{"start":"10:30","end":"11:00"}');
  assert other->>'status'='pending';
  select x into item from jsonb_array_elements(public.mr_bootstrap('qa-other-manager')->'bookings') x where x->>'id'=mine;
  assert item is not null and not (item ?| array['ownerId','ownerName','purpose','contactInfo','contactName','needs','people','note']);
  select x into item from jsonb_array_elements(public.mr_bootstrap('qa-manager')->'bookings') x where x->>'id'=mine;
  assert item->>'purpose'='保密事由';
  perform pg_temp.expect_error('qa-other-manager',mine,'{"action":"approve","version":1}','PT403');
  perform pg_temp.expect_error('qa-owner',mine,'{"action":"approve","version":1}','PT403');
  perform pg_temp.expect_error('qa-manager',mine,jsonb_build_object('action','propose','version',1,'date',date_text,
    'start','10:00','end','11:00','note','尝试改期'),'PT409');
  assert (select count(*)=2 from mr_private.slots where booking_id=mine);
  response:=public.mr_mutate('qa-manager',mine,jsonb_build_object('action','propose','version',1,'date',date_text,
    'start','11:00','end','12:00','note','视频设备午前可用'));
  assert response->>'status'='proposed';
  select x into item from jsonb_array_elements(public.mr_bootstrap('qa-other-manager')->'bookings') x where x->>'id'=mine;
  assert item->>'start'='11:00' and not item?'proposal';
  select x into item from jsonb_array_elements(public.mr_bootstrap('qa-owner')->'bookings') x where x->>'id'=mine;
  assert item->>'start'='09:30' and item->'proposal'->>'start'='11:00';
  response:=public.mr_mutate('qa-deputy',null,form||'{"requestId":"reuse-released"}');
  perform pg_temp.expect_error('qa-deputy',response->>'id','{"action":"approve","version":1}','PT403');
  perform pg_temp.expect_error('qa-deputy',mine,'{"action":"accept","version":2}','PT403');
  perform pg_temp.expect_error('qa-owner',mine,'{"action":"accept","version":1}','PT409');
  assert public.mr_mutate('qa-owner',mine,'{"action":"accept","version":2}')->>'status'='approved';
  perform pg_temp.expect_error('qa-manager',mine,'{"action":"reject","version":3}','PT409');
  assert public.mr_mutate('qa-owner',mine,'{"action":"cancel","version":3}')->>'status'='cancelled';
  assert (select count(*)=0 from mr_private.slots where booking_id=mine);
  assert (select count(*)=4 from mr_private.audit where booking_id=mine);
  assert not exists (select 1 from jsonb_array_elements(public.mr_bootstrap('qa-other-manager')->'bookings') x where x->>'id'=mine);
  assert public.mr_mutate('qa-manager',other->>'id','{"action":"approve","version":1}')->>'status'='approved';
  perform pg_temp.expect_error('qa-manager',response->>'id','{"action":"reject","version":1}','PT400');
  assert public.mr_mutate('qa-manager',response->>'id','{"action":"reject","version":1,"note":"需布场"}')->>'status'='rejected';
  response:=public.mr_mutate('qa-owner',null,form||'{"requestId":"decline-case"}');
  perform public.mr_mutate('qa-manager',response->>'id',jsonb_build_object('action','propose','version',1,'date',date_text,
    'start','14:30','end','15:30','note','请确认'));
  assert public.mr_mutate('qa-owner',response->>'id','{"action":"decline","version":2}')->>'status'='cancelled';
  assert (select count(*)=0 from mr_private.slots where booking_id=response->>'id');
  assert (select to_char(start_at,'HH24:MI')='14:30' from mr_private.bookings where id=response->>'id');
  -- 即使原时段已经过去，仍可确认尚未开始的建议时段。所有操作在有效时段开始后锁定。
  response:=public.mr_mutate('qa-owner',null,form||'{"requestId":"start-boundaries"}');
  perform public.mr_mutate('qa-manager',response->>'id',jsonb_build_object('action','propose','version',1,'date',date_text,'start','12:00','end','12:30','note','改期'));
  update mr_private.bookings set start_at=start_at-interval '1 year',end_at=end_at-interval '1 year' where id=response->>'id';
  assert public.mr_mutate('qa-owner',response->>'id','{"action":"accept","version":2}')->>'status'='approved';
  response:=public.mr_mutate('qa-owner',null,form||'{"requestId":"started"}');
  update mr_private.bookings set start_at=start_at-interval '1 year',end_at=end_at-interval '1 year' where id=response->>'id';
  perform pg_temp.expect_error('qa-manager',response->>'id','{"action":"reject","version":1,"note":"已过期"}','PT409');
  perform pg_temp.expect_error('qa-manager',response->>'id',jsonb_build_object('action','propose','version',1,'date',date_text,'start','13:00','end','14:00'),'PT409');
  notifications:=public.mr_claim_notifications(100);
  assert jsonb_array_length(notifications)>0;
  assert public.mr_claim_notifications(100)='[]'::jsonb;
  notice:=notifications->0;
  assert public.mr_finish_notification(notice->>'id','错误令牌',null)->>'ok'='false';
  assert public.mr_finish_notification(notice->>'id',notice->>'token','试点失败')->>'ok'='true';
  assert (select available_at>now() and sent_at is null from mr_private.notifications where id=notice->>'id');
  notice:=notifications->1;
  assert public.mr_finish_notification(notice->>'id',notice->>'token',null)->>'ok'='true';
  assert (select sent_at is not null from mr_private.notifications where id=notice->>'id');
  notice:=notifications->2;
  update mr_private.notifications set lease_until=now()-interval '1 minute' where id=notice->>'id';
  assert public.mr_finish_notification(notice->>'id',notice->>'token',null)->>'ok'='false';
  notifications:=public.mr_claim_notifications(1);
  assert notifications->0->>'id'=notice->>'id' and notifications->0->>'token'<>notice->>'token';
end;
$$;
rollback;
