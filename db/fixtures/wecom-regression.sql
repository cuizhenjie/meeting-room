-- 在隔离库执行 001–004 后运行；不调用外部接口，测试数据在结尾回滚。
begin;
set local plpgsql.check_asserts=on;
do $$
declare
  corp constant text := 'qa-corp';
  owner constant text := 'def6cb01-2277-4f82-bc6c-16770ed5b1c9';
  mgr constant text := 'qa-identity-manager';
  form jsonb := jsonb_build_object('requestId','identity-1','roomId','qa-identity-room',
    'date',timezone('Asia/Shanghai',clock_timestamp())::date+7,'start','09:30','end','10:00',
    'purpose','验证预约','people',2,'needs','无','contactName','测试联系人','contactInfo','测试分机');
  booking text;
  results jsonb;
  job jsonb;
begin
  insert into mr_private.members(userid,display_name) values(owner,'同名员工'),(mgr,'同名员工'),('qa-unbound','未绑定员工');
  insert into mr_private.admins(userid) values(owner);
  insert into mr_private.rooms(id,name,site,location,capacity) values('qa-identity-room','测试','测试','一楼',3);
  insert into mr_private.room_managers(room_id,userid) values('qa-identity-room',mgr);
  insert into mr_private.wecom_identities values(corp,'wx-manager',mgr);
  assert not has_function_privilege('anon','public.mr_wecom_actor(text,text)','execute');
  assert not has_function_privilege('authenticated','public.mr_claim_wecom_notifications(text,integer)','execute');
  assert not has_function_privilege('authenticated','public.mr_mutate_with_channel(text,text,jsonb,text)','execute');
  assert not has_table_privilege('service_role','mr_private.wecom_identities','INSERT');
  assert public.mr_password_actor(owner::uuid,null)=to_jsonb(owner);
  assert public.mr_password_actor(owner::uuid,'wx-owner')=to_jsonb(owner);
  assert public.mr_password_actor(gen_random_uuid(),mgr)=to_jsonb(mgr);
  begin
    perform public.mr_password_actor(owner::uuid,mgr);
    raise exception '两个成员被静默合并';
  exception when sqlstate 'PT403' then null;
  end;
  booking:=public.mr_mutate_with_channel(owner,null,form,null)->>'id';
  assert exists(select 1 from mr_private.notifications where booking_id=booking and delivery_userid is null);
  insert into mr_private.wecom_identities values(corp,'wx-owner',owner);
  assert public.mr_wecom_actor(corp,'wx-owner')=to_jsonb(owner);
  assert public.mr_admin_snapshot(owner)#>>'{user,id}'=owner;
  assert exists(select 1 from mr_private.bookings where id=booking and owner_id=owner);
  begin
    perform public.mr_wecom_actor(corp,owner);
    raise exception '误用内部 UUID 作为企微凭据';
  exception when sqlstate 'PT403' then null;
  end;
  begin
    perform public.mr_wecom_actor('other-corp','wx-owner');
    raise exception '跨企业身份解析成功';
  exception when sqlstate 'PT403' then null;
  end;
  begin
    insert into mr_private.wecom_identities values(corp,'WX-owner','qa-unbound');
    raise exception '大小写变体绑定到两人';
  exception when unique_violation then null;
  end;
  begin
    insert into mr_private.wecom_identities values(corp,'wx-new',owner);
    raise exception '同一内部成员绑定到两个企微身份';
  exception when unique_violation then null;
  end;
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  perform public.mr_mutate_with_channel(mgr,booking,'{"action":"approve","version":1}',corp);
  assert coalesce(current_setting('meeting_room.wecom_corp',true),'')='';
  assert public.mr_claim_notifications(100)='[]'::jsonb;
  assert public.mr_claim_wecom_notifications('wrong',100)='[]'::jsonb;
  update mr_private.members set active=false where userid=owner;
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  begin
    perform public.mr_wecom_actor(corp,'wx-owner');
    raise exception '停用成员登录成功';
  exception when sqlstate 'PT403' then null;
  end;
  update mr_private.members set active=true where userid=owner;
  update mr_private.wecom_identities set wecom_userid='replacement' where member_id=owner and corp_id=corp;
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  update mr_private.wecom_identities set wecom_userid='wx-owner' where member_id=owner and corp_id=corp;
  results:=public.mr_claim_wecom_notifications(corp,100);
  assert jsonb_array_length(results)=1;
  job:=results->0;
  assert job->>'recipient'='wx-owner' and job->>'bookingId'=booking;
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  assert public.mr_finish_notification(job->>'id',job->>'token',null)->>'ok'='true';

  -- 切回邮箱后创建的新通知永久静默；未绑定时入队，随后再补绑定同样静默。
  perform public.mr_mutate_with_channel(owner,booking,'{"action":"cancel","version":2}',null);
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  delete from mr_private.wecom_identities where member_id=mgr and corp_id=corp;
  perform public.mr_mutate_with_channel(owner,null,form||'{"requestId":"unmapped"}',corp);
  insert into mr_private.wecom_identities values(corp,'wx-manager',mgr);
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  booking:=public.mr_mutate_with_channel(owner,null,form||'{"requestId":"handover","start":"10:00","end":"10:30"}',corp)->>'id';
  delete from mr_private.room_managers where room_id='qa-identity-room' and userid=mgr;
  assert public.mr_claim_wecom_notifications(corp,100)='[]'::jsonb;
  insert into mr_private.room_managers values('qa-identity-room',mgr);
  assert public.mr_claim_wecom_notifications(corp,100)->0->>'bookingId'=booking;
end;
$$;
rollback;
