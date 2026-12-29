-- 仅限已安装 001–012 和 rooms.example.sql 的隔离测试库。样例与清理任务均回滚。
begin;
set local plpgsql.check_asserts=on;

insert into mr_private.members(userid,display_name) values
  ('life-root','超管甲'),('life-peer','超管乙'),('life-editor','成员编辑员'),
  ('life-admin','原管理员'),('life-helper','接替人'),('life-user','普通成员');
insert into mr_private.admins(userid,is_super_admin) values
  ('life-root',true),('life-peer',true),('life-editor',false),('life-admin',false);
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id) values
  ('life-corp','root','life-root'),('life-corp','admin','life-admin'),('life-corp','helper','life-helper');

do $$
declare
  fn text;
  target text;
begin
  foreach fn in array array['public.mr_disable_member(text,text,integer,text,text,text)',
    'public.mr_delete_disabled_member(text,text,integer,text,boolean,text,text)'] loop
    assert not has_function_privilege('anon',fn,'execute');
    assert not has_function_privilege('authenticated',fn,'execute');
    assert has_function_privilege('service_role',fn,'execute');
  end loop;
  perform public.mr_set_admin_menus('life-root','life-editor',1,'["members"]');
  foreach target in array array['life-root','life-peer','/guest/system'] loop
    begin
      perform public.mr_disable_member('life-root',target,1,null,null,null);
      raise exception '允许停用受保护身份 %',target;
    exception when sqlstate 'PT403' then null; end;
  end loop;
  begin
    perform public.mr_disable_member('life-editor','life-admin',1,null,null,null);
    raise exception '有成员菜单的普通管理员越权停用另一位管理员';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_disable_member('life-root','life-admin',2,null,null,null);
    raise exception '过期版本被接受';
  exception when sqlstate 'PT409' then null; end;
  foreach target in array array['life-root','life-peer','life-user','life-admin','/guest/system'] loop
    begin
      perform public.mr_delete_disabled_member('life-root',target,1,null,false,null,null);
      raise exception '错误地允许删除 %',target;
    exception when sqlstate 'PT403' then null; end;
  end loop;
end;
$$;

-- 交接时超管本人有待审预约。若必须指定另一名负责人，首个请求不得写入任何状态。
do $$
declare
  actor constant text:='life-root';
  subject constant text:='life-admin';
  uid uuid:=gen_random_uuid();
  sid uuid:=gen_random_uuid();
  form jsonb:=jsonb_build_object('date',timezone('Asia/Shanghai',now())::date+7,
    'start','10:00','end','10:30','purpose','停用回归','needs','无','people',2,
    'contactName','测试人','contactInfo','分机123','requestId',gen_random_uuid());
  owned text;
  pending text;
  result jsonb;
  preview jsonb;
  batch uuid;
begin
  insert into auth.users(id,email,raw_app_meta_data)
    values(uid,'life-admin@example.test',jsonb_build_object('wecom_userid',subject));
  insert into auth.sessions(id,user_id) values(sid,uid);
  assert public.mr_password_session(uid,sid)=to_jsonb(subject);
  assert public.mr_wecom_actor('life-corp','admin')=to_jsonb(subject);
  insert into mr_private.room_managers(room_id,userid) values('a-201',subject);
  owned:=public.mr_mutate(subject,null,form||'{"roomId":"b-301"}')->>'id';
  pending:=public.mr_mutate(actor,null,form||'{"roomId":"a-201"}')->>'id';
  insert into mr_private.attachments(id,booking_id,request_id,file_name,mime,byte_size,sha256,state)
    values(gen_random_uuid(),owned,gen_random_uuid(),'test.pdf','application/pdf',100,repeat('a',64),'ready');
  result:=public.mr_disable_member(actor,subject,1,'life-corp','停用改名',null);
  assert result @> '{"ok":false,"requiresReplacement":true,"replacementIds":["life-helper"]}';
  assert jsonb_array_length(result->'replacementIds')=1;
  begin
    perform public.mr_disable_member(actor,subject,1,'life-corp',null,actor);
    raise exception '允许用申请人本人作为接替人';
  exception when sqlstate 'PT400' then null; end;
  assert exists(select from mr_private.members where userid=subject and active and version=1 and display_name='原管理员');
  assert exists(select from mr_private.admins where userid=subject);
  assert exists(select from mr_private.room_managers where userid=subject and room_id='a-201');
  assert not exists(select from mr_private.admin_audit where target_id=subject);

  result:=public.mr_disable_member(actor,subject,1,'life-corp','停用改名','life-helper');
  assert result @> '{"ok":true,"id":"life-admin","version":2,"revoked":true,"transferCount":1,"bookingCount":1}';
  assert exists(select from mr_private.members where userid=subject and not active and version=2 and display_name='停用改名');
  assert not exists(select from mr_private.admins where userid=subject);
  assert not exists(select from mr_private.room_managers where userid=subject);
  assert exists(select from mr_private.room_managers where userid=actor and room_id='a-201');
  assert exists(select from mr_private.notifications where booking_id=pending and recipient='life-helper'
    and delivery_corp='life-corp' and delivery_userid='helper');
  assert not exists(select from mr_private.notifications where booking_id=pending and recipient=actor);
  assert exists(select from mr_private.admin_audit a where a.target_id=subject and a.actor='life-root' and action='member.disable');
  assert exists(select from mr_private.wecom_identities where member_id=subject);
  assert exists(select from mr_private.bookings where id=owned and status='pending');
  assert exists(select from mr_private.slots where booking_id=owned);
  assert exists(select from mr_private.attachments where booking_id=owned);
  assert not exists(select from mr_private.admin_cleanup);
  begin
    perform public.mr_password_session(uid,sid);
    raise exception '停用后仍可使用旧邮箱会话';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_wecom_actor('life-corp','admin');
    raise exception '停用后仍可登录企微';
  exception when sqlstate 'PT403' then null; end;
  perform public.mr_mutate('life-helper',pending,'{"action":"approve","version":1}');

  -- 撤权后的成员必须走停用成员删除流程，不能冒用旧的管理员删除入口。
  begin
    perform public.mr_delete_admin(actor,subject,2,null,false,null,null);
    raise exception '撤权成员进入管理员删除接口';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_delete_disabled_member('life-editor',subject,2,null,false,null,null);
    raise exception '普通管理员越权删除成员';
  exception when sqlstate 'PT403' then null; end;
  preview:=public.mr_delete_disabled_member(actor,subject,2,null,false,null,null);
  assert preview->'impact' @> '{"bookingCount":1,"attachmentCount":1,"bindingCount":1,
    "roomCount":0,"email":"life-admin@example.test","authRetained":false}';
  assert not exists(select from mr_private.admin_cleanup);
  begin
    perform public.mr_delete_disabled_member(actor,subject,2,null,true,null,null);
    raise exception '未核对删除影响';
  exception when sqlstate 'PT409' then null; end;
  result:=public.mr_delete_disabled_member(actor,subject,2,null,true,preview->>'stamp',null);
  batch:=(result->>'batchId')::uuid;
  assert result @> '{"ok":true,"authRetained":false}' and batch is not null;
  assert exists(select from mr_private.admin_cleanup where batch_id=batch and kind='auth' and object_key=uid::text);
  assert exists(select from mr_private.admin_cleanup where batch_id=batch and kind='attachment');
  assert not exists(select from mr_private.members where userid=subject);
  assert not exists(select from mr_private.bookings where id=owned);
  assert not exists(select from mr_private.slots where booking_id=owned);
  assert not exists(select from mr_private.wecom_identities where member_id=subject);
  assert exists(select from mr_private.bookings where id=pending and status='approved');
  assert exists(select from mr_private.admin_audit where action='member.delete' and target_id=subject);
  begin
    insert into mr_private.members(userid,display_name) values(subject,'复用旧编号');
    raise exception '已注销的成员编号仍可复用';
  exception when sqlstate 'PT409' then null; end;
end;
$$;

-- 恢复成员身份与再次授权相互独立，旧的删除预览和菜单草稿都应失效。
do $$
declare
  actor constant text:='life-root';
  subject constant text:='life-user';
  revive constant jsonb:='{"action":"member.save","id":"life-user","name":"普通成员","version":2,"active":true}';
  result jsonb;
  preview jsonb;
begin
  insert into mr_private.wecom_identities values('life-corp','user',subject);
  insert into mr_private.admins(userid) values(subject);
  perform public.mr_set_admin_menus(actor,subject,1,'["members"]');
  perform public.mr_disable_member(actor,subject,1,'life-corp',null,null);
  preview:=public.mr_delete_disabled_member(actor,subject,2,'life-corp',false,null,null);
  begin
    perform public.mr_admin_mutate_with_channel('life-editor',revive,'life-corp');
    raise exception '普通管理员可恢复超管停用的成员';
  exception when sqlstate 'PT403' then null; end;
  perform public.mr_admin_mutate(actor,revive);
  assert exists(select from mr_private.members where userid=subject and active and version=3);
  assert not exists(select from mr_private.admins where userid=subject);
  begin
    perform public.mr_delete_disabled_member(actor,subject,2,'life-corp',true,preview->>'stamp',null);
    raise exception '重新启用后旧预览仍能删除';
  exception when sqlstate 'PT403' or sqlstate 'PT409' then null; end;
  perform public.mr_grant_admin(actor,subject,'life-corp',null,null);
  assert exists(select from mr_private.admins where userid=subject and menu_version>2
    and menu_keys=array['overview','bookings'] and not is_super_admin);
  begin
    perform public.mr_set_admin_menus(actor,subject,2,'["audit"]');
    raise exception '旧授权菜单草稿覆盖新权限';
  exception when sqlstate 'PT409' then null; end;
  result:=public.mr_disable_member(actor,'life-helper',1,'life-corp',null,null);
  assert result @> '{"ok":true,"revoked":false,"version":2}';
end;
$$;

-- 身份冲突、已验证的多因素认证或企微模式下，删除本地成员不能派发 Auth 清理任务。
do $$
declare
  subject text;
  uid uuid;
  corp text;
  preview jsonb;
  result jsonb;
begin
  foreach subject in array array['life-conflict','life-mfa','life-wecom'] loop
    uid:=gen_random_uuid();
    corp:=case when subject='life-wecom' then 'life-corp' end;
    insert into mr_private.members(userid,display_name,active) values(subject,'停用成员',false);
    insert into auth.users(id,email,raw_app_meta_data)
      values(uid,subject||'@example.test',jsonb_build_object('wecom_userid',subject));
    if subject='life-conflict' then
      insert into mr_private.members(userid,display_name) values(uid::text,'另一位成员');
    elsif subject='life-mfa' then
      insert into auth.mfa_factors(user_id,status) values(uid,'verified');
    end if;
    preview:=public.mr_delete_disabled_member('life-root',subject,1,corp,false,null,null);
    assert preview#>>'{impact,email}' is null and preview#>>'{impact,authRetained}'='true';
    result:=public.mr_delete_disabled_member('life-root',subject,1,corp,true,preview->>'stamp',null);
    assert result->>'batchId' is null and result @> '{"ok":true,"authRetained":true}';
    assert not exists(select from mr_private.admin_cleanup where object_key=uid::text);
  end loop;
end;
$$;
rollback;
