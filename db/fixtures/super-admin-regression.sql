-- 只在隔离测试库完成 001–009 和 rooms.example.sql 后运行，所有测试记录随事务回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name) values
  ('qa-super','超管'),('qa-other-super','第二位超管'),('qa-admin','场地管理员');
insert into mr_private.admins(userid,is_super_admin) values
  ('qa-super',true),('qa-other-super',true),('qa-admin',false);
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id) values
  ('qa-corp','qa-owner','replace_employee_a'),('qa-corp','qa-manager','replace_manager_a');

do $$
declare
  fn text;
  target text;
  restriction text;
  reset_started timestamptz;
  uid uuid:=gen_random_uuid();
  sid uuid:=gen_random_uuid();
  fresh uuid:=gen_random_uuid();
  snapshot jsonb;
begin
  foreach fn in array array['mr_require_super(text)','mr_password_session(uuid,uuid)',
    'mr_admin_dashboard(text,text)','mr_grant_admin(text,text,text,text,text)',
    'mr_password_target(text,text,text)','mr_record_password_action(text,text,text)',
    'mr_review_detail(text,text)'] loop
    assert not has_function_privilege('anon','public.'||fn,'execute');
    assert not has_function_privilege('authenticated','public.'||fn,'execute');
    assert has_function_privilege('service_role','public.'||fn,'execute');
  end loop;
  assert not has_function_privilege('service_role','mr_private.mr_mutate(text,text,jsonb)','execute');
  insert into auth.users(id,email,raw_app_meta_data) values
    (uid,'qa-owner@example.test','{"wecom_userid":"replace_employee_a"}'),(fresh,'qa-new@example.test','{}');
  insert into auth.sessions(id,user_id,not_after) values(sid,uid,clock_timestamp()+interval '1 hour');
  assert public.mr_password_session(uid,sid)='"replace_employee_a"'::jsonb;
  update auth.sessions set not_after=now()-interval '1 second' where id=sid;
  begin
    perform public.mr_password_session(uid,sid);
    raise exception 'expired session accepted';
  exception when sqlstate 'PT403' then null; end;
  update auth.sessions set not_after=null where id=sid;
  begin
    perform public.mr_password_session(fresh,sid);
    raise exception 'accepted a session belonging to another account';
  exception when sqlstate 'PT403' then null; end;
  delete from auth.sessions where id=sid;
  begin
    perform public.mr_password_session(uid,sid);
    raise exception 'revoked session accepted';
  exception when sqlstate 'PT403' then null; end;
  insert into auth.sessions(id,user_id) values(sid,uid);
  -- 仅未完成登记的 MFA 因子和已到期的封禁不应阻止正常操作。
  insert into auth.mfa_factors(user_id,status) values(uid,'unverified');
  update auth.users set banned_until=clock_timestamp()-interval '1 minute' where id=uid;
  assert public.mr_password_session(uid,sid)='"replace_employee_a"'::jsonb;
  assert exists(select 1 from jsonb_array_elements(public.mr_admin_dashboard('qa-super',null)->'members') m
    where m->>'id'='replace_employee_a' and m->>'canGrant'='true');
  foreach restriction in array array['banned','deleted','mfa'] loop
    update auth.users set
      banned_until=case when restriction='banned' then clock_timestamp()+interval '1 hour' end,
      deleted_at=case when restriction='deleted' then clock_timestamp() end
      where id=uid;
    if restriction='mfa' then
      update auth.mfa_factors set status='verified' where user_id=uid;
    end if;
    begin
      perform public.mr_password_session(uid,sid);
      raise exception 'accepted login for restricted account %',restriction;
    exception when sqlstate 'PT403' then null; end;
    assert exists(select 1 from jsonb_array_elements(public.mr_admin_dashboard('qa-super',null)->'members') m
      where m->>'id'='replace_employee_a' and m->>'canGrant'='false' and m->>'email' is null);
    begin
      perform public.mr_grant_admin('qa-super','replace_employee_a',null,null,'qa-owner@example.test');
      raise exception 'granted admin to restricted account %',restriction;
    exception when sqlstate 'PT409' then null; end;
    begin
      perform public.mr_password_target('qa-super','replace_employee_a','reset');
      raise exception 'reset allowed for restricted account %',restriction;
    exception when sqlstate 'PT409' then null; end;
  end loop;
  delete from auth.mfa_factors where user_id=uid;
  assert public.mr_password_session(uid,sid)='"replace_employee_a"'::jsonb;
  begin
    perform public.mr_grant_admin('qa-admin','replace_employee_a',null,null,'qa-owner@example.test');
    raise exception 'ordinary admin granted access';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_grant_admin('qa-super','replace_employee_a','other-corp',null,null);
    raise exception 'accepted a binding from another corporation';
  exception when sqlstate 'PT409' then null; end;
  perform public.mr_grant_admin('qa-super','replace_employee_a','qa-corp',null,null);
  perform public.mr_grant_admin('qa-super',fresh::text,null,'新管理员','qa-new@example.test');
  assert (select count(*)=2 from mr_private.admins
    where userid in ('replace_employee_a',fresh::text) and not is_super_admin);
  assert public.mr_password_target('qa-super','replace_employee_a','reset')->>'authId'=uid::text;
  select last_password_reset_at into reset_started from mr_private.members where userid='replace_employee_a';
  assert reset_started is not null;
  begin
    update mr_private.admins set is_super_admin=true where userid='replace_employee_a';
    raise exception 'promotion accepted during a password reset';
  exception when sqlstate 'PT409' then null; end;
  begin
    delete from mr_private.admins where userid='replace_employee_a';
    insert into mr_private.admins(userid,is_super_admin) values('replace_employee_a',true);
    raise exception 're-inserting an admin bypassed the password reset guard';
  exception when sqlstate 'PT409' then null; end;
  perform public.mr_record_password_action('qa-super','replace_employee_a','reset');
  assert (select last_password_reset_at=reset_started from mr_private.members where userid='replace_employee_a');
  -- 模拟重置保护期结束，先提权后再次发起重置依然要被拒绝。
  update mr_private.members set last_password_reset_at=clock_timestamp()-interval '3 minutes'
    where userid='replace_employee_a';
  update mr_private.admins set is_super_admin=true where userid='replace_employee_a';
  assert public.mr_require_super('replace_employee_a')='true'::jsonb;
  begin
    perform public.mr_password_target('qa-super','replace_employee_a','reset');
    raise exception 'reset accepted after promotion';
  exception when sqlstate 'PT403' then null; end;
  update mr_private.admins set is_super_admin=false where userid='replace_employee_a';
  foreach target in array array['qa-super','qa-other-super','/guest/system'] loop
    begin
      perform public.mr_password_target('qa-super',target,'reset');
      raise exception 'reset permitted for %',target;
    exception when sqlstate 'PT403' then null; end;
  end loop;
  begin
    perform public.mr_password_target('qa-super','replace_employee_a','change');
    raise exception 'self-service password change targeted another member';
  exception when sqlstate 'PT403' then null; end;
  snapshot:=public.mr_admin_dashboard('qa-admin',null);
  assert snapshot#>>'{user,isSuperAdmin}'='false' and snapshot::text not like '%@example.test%';
  -- 同一内部编号对应两个邮箱时，既不能登录也不能任选一个邮箱重置。
  insert into auth.users(id,email,raw_app_meta_data)
    values(gen_random_uuid(),'qa-conflict@example.test','{"wecom_userid":"replace_employee_a"}');
  begin
    perform public.mr_password_session(uid,sid);
    raise exception 'ambiguous session accepted';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_password_target('qa-super','replace_employee_a','reset');
    raise exception 'ambiguous password target accepted';
  exception when sqlstate 'PT409' then null; end;
end;
$$;

create function pg_temp.expect_denied(actor text,bid text,payload jsonb,expected text) returns void
language plpgsql as $$
begin
  if payload is null then perform public.mr_review_detail(actor,bid);
  else perform public.mr_mutate(actor,bid,payload); end if;
  raise exception 'expected % for % on %',expected,actor,payload;
exception when others then
  if sqlstate<>expected then raise; end if;
end;
$$;

do $$
declare
  reviewer constant text:='qa-super';
  owner_id constant text:='replace_employee_a';
  ticket constant text:=repeat('b',64);
  d text:=to_char(timezone('Asia/Shanghai',now())::date+5,'YYYY-MM-DD');
  form jsonb:=jsonb_build_object('roomId','a-201','date',d,'start','10:00','end','10:30',
    'purpose','代审隐私事由','people',3,'needs','白板','contactName','测试联系人','contactInfo','隐私分机',
    'requestId',gen_random_uuid());
  approve constant jsonb:='{"action":"approve","version":1}';
  bid text;
  detail jsonb;
  summary jsonb;
  op text;
begin
  bid:=public.mr_mutate(owner_id,null,form)->>'id';
  summary:=public.mr_admin_dashboard(reviewer,'qa-corp');
  assert exists(select 1 from jsonb_array_elements(summary->'bookings') b
    where b->>'id'=bid and b->>'canReview'='true' and not b?'purpose');
  perform pg_temp.expect_denied('qa-admin',bid,null,'PT403');
  perform pg_temp.expect_denied('replace_manager_a',bid,null,'PT403');
  perform pg_temp.expect_denied('qa-admin',bid,approve,'PT403');
  perform pg_temp.expect_denied('replace_manager_b',bid,approve,'PT403');
  perform pg_temp.expect_denied(reviewer,bid,'{"action":"reject","version":1}','PT400');
  perform pg_temp.expect_denied(reviewer,bid,'{"action":"cancel","version":1}','PT403');
  begin
    perform public.mr_attachment_read(reviewer,bid,null);
    raise exception 'super admin gained unrelated attachment access';
  exception when sqlstate 'PT403' then null; end;
  detail:=public.mr_review_detail(reviewer,bid);
  assert detail->>'ownerId'=owner_id and detail->>'purpose'=form->>'purpose'
    and detail->>'contactInfo'=form->>'contactInfo' and detail->>'version'='1';
  -- 已打开的详情不能让权限撤回前的操作继续生效。
  update mr_private.admins set is_super_admin=false where userid=reviewer;
  perform pg_temp.expect_denied(reviewer,bid,null,'PT403');
  perform pg_temp.expect_denied(reviewer,bid,approve||'{"isSuperAdmin":true}','PT403');
  update mr_private.admins set is_super_admin=true where userid=reviewer;
  assert public.mr_mutate_with_channel(reviewer,bid,approve,'qa-corp')->>'status'='approved';
  assert exists(select 1 from mr_private.audit where booking_id=bid and actor=reviewer and action='approve');
  assert exists(select 1 from mr_private.admin_audit where target_id=bid and actor=reviewer
    and action='booking.approve' and version=2);
  assert exists(select 1 from mr_private.notifications where booking_id=bid and version=2
    and recipient=owner_id and delivery_userid='qa-owner' and delivery_corp='qa-corp');
  assert not exists(select 1 from mr_private.room_managers where userid=reviewer);
  perform pg_temp.expect_denied('replace_manager_a',bid,approve,'PT409');
  perform pg_temp.expect_denied(reviewer,bid,null,'PT409');

  bid:=public.mr_mutate(reviewer,null,form||'{"start":"11:00","end":"11:30"}')->>'id';
  perform pg_temp.expect_denied(reviewer,bid,null,'PT409');
  perform pg_temp.expect_denied(reviewer,bid,approve,'PT403');
  assert public.mr_mutate('replace_manager_a',bid,approve)->>'status'='approved';
  assert not exists(select 1 from mr_private.admin_audit where target_id=bid);

  form:=form||jsonb_build_object('start','12:00','end','12:30','requestId',gen_random_uuid());
  bid:=public.mr_guest_mutate(ticket,null,form,null)->>'id';
  detail:=public.mr_review_detail(reviewer,bid);
  assert detail->>'ownerId'='/guest/system' and detail->>'contactName'=form->>'contactName'
    and not detail?'requestId' and detail::text not like '%'||ticket||'%';
  assert public.mr_mutate(reviewer,bid,jsonb_build_object('action','propose','version',1,'date',d,
    'start','13:00','end','13:30','note','私密调时说明'))->>'status'='proposed';
  foreach op in array array['accept','decline','cancel'] loop
    perform pg_temp.expect_denied(reviewer,bid,jsonb_build_object('action',op,'version',2),'PT403');
  end loop;
  assert public.mr_guest_mutate(ticket,bid,'{"action":"accept","version":2}',null)->>'status'='approved';
  bid:=public.mr_guest_mutate(ticket,null,form||jsonb_build_object('requestId',gen_random_uuid()),null)->>'id';
  assert public.mr_mutate(reviewer,bid,'{"action":"reject","version":1,"note":"私密驳回原因"}')->>'status'='rejected';
  assert not exists(select 1 from mr_private.slots where booking_id=bid);
  summary:=public.mr_admin_dashboard('qa-admin',null);
  assert summary::text not like '%私密%' and summary::text not like '%隐私%' and summary::text not like '%canReview%';

  bid:=public.mr_mutate(owner_id,null,form)->>'id';
  update mr_private.bookings set start_at=start_at-interval '7 days',end_at=end_at-interval '7 days' where id=bid;
  perform pg_temp.expect_denied(reviewer,bid,null,'PT409');
  perform pg_temp.expect_denied(reviewer,bid,approve,'PT409');
end;
$$;
rollback;
