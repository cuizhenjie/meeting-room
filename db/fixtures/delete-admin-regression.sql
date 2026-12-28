-- 仅在隔离库完成 001–010 和 rooms.example.sql 后运行，事务结束时回滚所有样例。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name) values
  ('del-super','超管甲'),('del-other','超管乙'),('del-normal','普通管理员'),('del-corp','企微管理员');
insert into mr_private.admins(userid,is_super_admin) values
  ('del-super',true),('del-other',true),('del-normal',false),('del-corp',false),('replace_manager_a',false);
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id) values
  ('del-test','account-a','replace_manager_a'),('del-test','account-b','del-corp'),('del-test','account-c','del-super'),
  ('del-test','account-d','replace_manager_b');
insert into auth.users(id,email,raw_app_meta_data) values
  (gen_random_uuid(),'super@example.test','{"wecom_userid":"del-super"}'),
  (gen_random_uuid(),'employee@example.test','{"wecom_userid":"replace_employee_a"}');
-- 这个负责人虽然启用，但在当前邮箱模式没有登录身份，不能承担独立审核。
insert into mr_private.room_managers(room_id,userid) values('a-201','del-other');
update mr_private.rooms set location='' where id='a-201';

create function pg_temp.fail_handover() returns trigger language plpgsql as $$
begin
  raise sqlstate 'PT400' using message='测试房间交接失败';
end;
$$;
create trigger qa_fail_handover before update of version on mr_private.rooms
  for each row execute function pg_temp.fail_handover();

create function pg_temp.expect_delete_error(actor text,subject text,version integer,confirm boolean,
  stamp text,replacement text,expected text) returns void language plpgsql as $$
begin
  perform public.mr_delete_admin(actor,subject,version,null,confirm,stamp,replacement);
  raise exception 'expected % for % -> %',expected,actor,subject;
exception when others then
  if sqlstate<>expected then raise; end if;
end;
$$;

do $$
declare
  fn text;
  x text;
  admin constant text:='del-super';
  target constant text:='replace_manager_a';
  uid uuid:=gen_random_uuid();
  d text:=to_char(timezone('Asia/Shanghai',now())::date+10,'YYYY-MM-DD');
  form jsonb:=jsonb_build_object('roomId','a-201','date',d,'start','10:00','end','10:30',
    'purpose','回归','people',2,'needs','无','contactName','测试','contactInfo','分机123','requestId',gen_random_uuid());
  owned text;
  pending text;
  approved text;
  ready uuid:=gen_random_uuid();
  retry_key text:=gen_random_uuid()::text;
  retry_file text;
  preview jsonb;
  result jsonb;
  batch uuid;
  claim jsonb;
  old_ids jsonb;
begin
  foreach fn in array array['mr_delete_admin(text,text,integer,text,boolean,text,text)',
    'mr_admin_cleanup_claim(uuid)','mr_admin_cleanup_done(jsonb)'] loop
    assert not has_function_privilege('anon','public.'||fn,'execute');
    assert not has_function_privilege('authenticated','public.'||fn,'execute');
    assert has_function_privilege('service_role','public.'||fn,'execute');
  end loop;
  assert not has_table_privilege('service_role','mr_private.admin_cleanup','select');
  foreach x in array array[admin,'del-other','replace_employee_a','/guest/system'] loop
    perform pg_temp.expect_delete_error(admin,x,1,false,null,null,'PT403');
  end loop;
  perform pg_temp.expect_delete_error('del-normal',target,1,false,null,null,'PT403');
  perform pg_temp.expect_delete_error(admin,target,2,false,null,null,'PT409');
  perform pg_temp.expect_delete_error(admin,target,1,null,null,null,'PT400');
  perform pg_temp.expect_delete_error(admin,target,1,true,null,null,'PT409');

  insert into auth.users(id,email,raw_app_meta_data) values
    (uid,'manager-a@example.test',jsonb_build_object('wecom_userid',target));
  perform public.mr_admin_mutate(target,'{"action":"site.save","id":"del-site","name":"新增地点","version":0}');
  owned:=public.mr_mutate(target,null,form||'{"roomId":"b-301"}')->>'id';
  pending:=public.mr_mutate('replace_employee_a',null,form)->>'id';
  approved:=public.mr_mutate('replace_employee_a',null,form||jsonb_build_object(
    'requestId',gen_random_uuid(),'start','11:00','end','11:30'))->>'id';
  perform public.mr_mutate(target,approved,'{"action":"approve","version":1}');
  insert into mr_private.attachments(id,booking_id,request_id,file_name,mime,byte_size,sha256,state) values
    (ready,owned,gen_random_uuid(),'file.pdf','application/pdf',222,repeat('a',64),'ready'),
    (gen_random_uuid(),owned,gen_random_uuid(),'upload.pdf','application/pdf',333,repeat('b',64),'staged'),
    (gen_random_uuid(),pending,gen_random_uuid(),'other.pdf','application/pdf',444,repeat('c',64),'ready');
  retry_file:=public.mr_attachment_reserve(target,owned,retry_key,'retry.pdf','application/pdf',40,repeat('d',64))->>'id';
  perform public.mr_attachment_reserve(target,owned,retry_key,'retry.pdf','application/pdf',40,repeat('d',64));
  perform public.mr_attachment_commit(target,owned,retry_file);
  assert exists(select 1 from mr_private.attachments where id::text=retry_file and upload_retried and state='ready');
  preview:=public.mr_delete_admin(admin,target,1,null,false,null,null);
  assert preview->'impact'='{"bookingCount":1,"attachmentCount":3,"roomCount":1,"transferCount":1,
    "bindingCount":1,"requiresReplacement":false,"replacementIds":[],"email":"manager-a@example.test","authRetained":false}'::jsonb;
  assert not exists(select 1 from mr_private.admin_cleanup);
  assert exists(select 1 from mr_private.members where userid=target);
  perform pg_temp.expect_delete_error('del-other',target,1,true,preview->>'stamp',null,'PT409');
  update mr_private.attachments set id=gen_random_uuid() where id=ready;
  perform pg_temp.expect_delete_error(admin,target,1,true,preview->>'stamp',null,'PT409');
  select id into ready from mr_private.attachments where booking_id=owned and state='ready' and not upload_retried;
  preview:=public.mr_delete_admin(admin,target,1,null,false,null,null);
  update mr_private.admins set is_super_admin=true where userid=target;
  perform pg_temp.expect_delete_error(admin,target,1,true,preview->>'stamp',null,'PT403');
  update mr_private.admins set is_super_admin=false where userid=target;
  update mr_private.admins set is_super_admin=false where userid=admin;
  perform pg_temp.expect_delete_error(admin,target,1,true,preview->>'stamp',null,'PT403');
  update mr_private.admins set is_super_admin=true where userid=admin;

  -- 房间交接在队列写入及预约清理后执行，交接失败必须撤销前面的所有修改。
  perform pg_temp.expect_delete_error(admin,target,1,true,preview->>'stamp',null,'PT400');
  assert exists(select 1 from mr_private.bookings where id=owned);
  assert exists(select 1 from mr_private.attachments where id=ready);
  assert not exists(select 1 from mr_private.admin_cleanup);
  drop trigger qa_fail_handover on mr_private.rooms;
  result:=public.mr_delete_admin(admin,target,1,null,true,preview->>'stamp',null);
  batch:=(result->>'batchId')::uuid;
  assert result->>'ok'='true' and batch is not null and result->>'authRetained'='false';
  assert not exists(select 1 from mr_private.members where userid=target);
  assert not exists(select 1 from mr_private.admins where userid=target);
  assert not exists(select 1 from mr_private.room_managers where userid=target);
  assert not exists(select 1 from mr_private.wecom_identities where member_id=target);
  assert not exists(select 1 from mr_private.bookings where id=owned);
  assert not exists(select 1 from mr_private.slots where booking_id=owned);
  assert not exists(select 1 from mr_private.attachments where booking_id=owned);
  assert not exists(select 1 from mr_private.notifications where recipient=target or booking_id=owned);
  assert exists(select 1 from mr_private.attachments where booking_id=pending);
  assert exists(select 1 from mr_private.notifications where recipient=admin and booking_id=pending);
  assert exists(select 1 from mr_private.room_managers where room_id='a-201' and userid=admin);
  assert exists(select 1 from mr_private.room_managers where room_id='a-201' and userid='del-other');
  assert exists(select 1 from mr_private.rooms where id='a-201' and version=2 and location='');
  assert exists(select 1 from mr_private.audit where actor=target and booking_id=approved and action='approve');
  assert exists(select 1 from jsonb_array_elements(public.mr_admin_snapshot(admin)->'audit') a
    where a->>'actor'=target and a->>'action'='site.create');
  assert exists(select 1 from mr_private.admin_audit where actor=admin and action='admin.delete' and target_id=target);
  perform pg_temp.expect_delete_error(admin,target,1,true,preview->>'stamp',null,'PT403');
  begin
    insert into mr_private.members(userid,display_name) values(target,'新账号');
    raise exception 'deleted member ID reused';
  exception when sqlstate 'PT409' then null; end;

  perform public.mr_admin_cleanup_done((select jsonb_agg(id) from mr_private.admin_cleanup));
  claim:=public.mr_admin_cleanup_claim(batch);
  assert claim->>'pending'='4' and jsonb_array_length(claim->'jobs')=2;
  assert exists(select 1 from jsonb_array_elements(claim->'jobs') j where j->>'kind'='auth' and j->>'key'=uid::text);
  assert exists(select 1 from jsonb_array_elements(claim->'jobs') j where j->>'key'=owned||'/'||ready);
  select jsonb_agg(j->'id') into old_ids from jsonb_array_elements(claim->'jobs') j;
  assert public.mr_admin_cleanup_claim(null)->'jobs'='[]'::jsonb;
  update mr_private.admin_cleanup set available_at=now()-interval '1 minute';
  update auth.users set raw_app_meta_data='{"wecom_userid":"del-super"}' where id=uid;
  claim:=public.mr_admin_cleanup_claim(null);
  assert jsonb_array_length(claim->'jobs')=3 and not exists(
    select 1 from jsonb_array_elements(claim->'jobs') j where j->>'kind'='auth');
  assert public.mr_admin_cleanup_done(old_ids)='true'::jsonb;
  assert (select count(*)=4 from mr_private.admin_cleanup);
  perform public.mr_admin_cleanup_done((select jsonb_agg(j->'id') from jsonb_array_elements(claim->'jobs') j));
  assert (select count(*)=1 from mr_private.admin_cleanup);
  update auth.users set raw_app_meta_data=jsonb_build_object('wecom_userid',target) where id=uid;
  claim:=public.mr_admin_cleanup_claim(batch);
  assert claim->>'pending'='1' and claim#>>'{jobs,0,key}'=uid::text;
  perform public.mr_admin_cleanup_done(jsonb_build_array(claim#>'{jobs,0,id}'));
  assert public.mr_admin_cleanup_claim(batch)->>'pending'='0';
end;
$$;

do $$
declare
  actor constant text:='del-super';
  day text:=to_char(timezone('Asia/Shanghai',now())::date+11,'YYYY-MM-DD');
  bid text;
  p jsonb;
  result jsonb;
  uid uuid:=gen_random_uuid();
begin
  -- 仅剩超管本人可以接管且该房间有其待审预约，额外接替人必须是第三人。
  insert into mr_private.room_managers(room_id,userid) values('a-201','del-normal');
  bid:=public.mr_mutate(actor,null,jsonb_build_object('roomId','a-201','date',day,'start','10:00','end','10:30',
    'purpose','交接','people',2,'needs','无','contactName','测试','contactInfo','分机123','requestId',gen_random_uuid()))->>'id';
  -- 同一邮箱的 UUID 和旧编号分别指向两名成员。不能任选一个作为可删除的账号。
  insert into auth.users(id,email,raw_app_meta_data) values(uid,'collide@example.test','{"wecom_userid":"del-normal"}');
  insert into mr_private.members(userid,display_name) values(uid::text,'另一名已有成员');
  p:=public.mr_delete_admin(actor,'del-normal',1,null,false,null,null);
  assert p#>>'{impact,requiresReplacement}'='true' and p#>>'{impact,authRetained}'='true'
    and p#>>'{impact,email}' is null;
  assert p#>'{impact,replacementIds}'='["replace_employee_a"]'::jsonb;
  perform pg_temp.expect_delete_error(actor,'del-normal',1,true,p->>'stamp',null,'PT400');
  perform pg_temp.expect_delete_error(actor,'del-normal',1,true,p->>'stamp',actor,'PT400');
  perform pg_temp.expect_delete_error(actor,'del-normal',1,true,p->>'stamp','/guest/system','PT400');
  perform pg_temp.expect_delete_error(actor,'del-normal',1,true,p->>'stamp','del-other','PT400');
  result:=public.mr_delete_admin(actor,'del-normal',1,null,true,p->>'stamp','replace_employee_a');
  assert result->>'authRetained'='true' and result->>'batchId' is null;
  assert not exists(select 1 from mr_private.password_accounts where auth_id=uid);
  assert exists(select 1 from mr_private.room_managers where room_id='a-201' and userid='replace_employee_a');
  assert exists(select 1 from mr_private.notifications where booking_id=bid and recipient='replace_employee_a');
  assert not exists(select 1 from mr_private.notifications where booking_id=bid and recipient=actor);
  perform public.mr_mutate('replace_employee_a',bid,'{"action":"approve","version":1}');

  -- 企微模式只注销本系统身份，现有其他负责人继续负责，不能删除邮箱身份。
  insert into auth.users(id,email,raw_app_meta_data) values
    (gen_random_uuid(),'corp@example.test','{"wecom_userid":"del-corp"}');
  insert into mr_private.room_managers(room_id,userid) values('b-301','del-corp');
  p:=public.mr_delete_admin(actor,'del-corp',1,'del-test',false,null,null);
  assert p#>>'{impact,transferCount}'='0' and p#>>'{impact,email}' is null;
  result:=public.mr_delete_admin(actor,'del-corp',1,'del-test',true,p->>'stamp',null);
  assert result->>'batchId' is null and result->>'authRetained'='true';
  assert (select array_agg(userid)=array['replace_manager_b'] from mr_private.room_managers where room_id='b-301');
  assert not exists(select 1 from mr_private.admin_cleanup);
  begin
    perform public.mr_wecom_actor('del-test','account-b');
    raise exception 'WeCom member still bound';
  exception when sqlstate 'PT403' then null; end;
end;
$$;
rollback;
