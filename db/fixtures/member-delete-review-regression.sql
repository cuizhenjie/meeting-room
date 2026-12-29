-- 仅供已执行 001–013 和 rooms.example.sql 的临时库使用。所有测试写入均回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name) values
  ('del-root','操作超管'),('del-peer','其他超管'),('del-editor','场地管理员'),
  ('del-owner','启用成员'),('del-next','接替人'),('del-grant','即将授权的成员');
insert into mr_private.members(userid,display_name,active) values('del-inactive','停用成员',false);
insert into mr_private.admins(userid,is_super_admin) values
  ('del-root',true),('del-peer',true),('del-editor',false);
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id) values
  ('del-corp','root','del-root'),('del-corp','owner','del-owner'),
  ('del-corp','next','del-next'),('del-corp','grant','del-grant');

do $$
declare
  fn text;
  target text;
  preview jsonb;
begin
  foreach fn in array array['public.mr_delete_member(text,text,integer,text,boolean,text,text)',
    'public.mr_delete_disabled_member(text,text,integer,text,boolean,text,text)',
    'public.mr_admin_dashboard(text,text)'] loop
    assert has_function_privilege('service_role',fn,'execute');
    assert not has_function_privilege('anon',fn,'execute');
    assert not has_function_privilege('authenticated',fn,'execute');
  end loop;
  assert not has_function_privilege('service_role','mr_private.lock_member_action(text,text,integer,text)','execute');
  perform public.mr_set_admin_menus('del-root','del-editor',1,'["members","bookings"]');
  begin
    perform public.mr_delete_member('del-editor','del-owner',1,'del-corp',false,null,null);
    raise exception '普通管理员凭菜单权限删除成员';
  exception when sqlstate 'PT403' then null; end;
  foreach target in array array['del-root','del-peer','del-editor','/guest/system'] loop
    begin
      perform public.mr_delete_member('del-root',target,1,'del-corp',false,null,null);
      raise exception '允许删除受保护身份 %',target;
    exception when sqlstate 'PT403' then null; end;
  end loop;
  preview:=public.mr_delete_member('del-root','del-grant',1,'del-corp',false,null,null);
  perform public.mr_grant_admin('del-root','del-grant','del-corp',null,null);
  begin
    perform public.mr_delete_member('del-root','del-grant',1,'del-corp',true,preview->>'stamp',null);
    raise exception '授权后的旧确认仍有效';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.mr_delete_member('del-root','del-grant',2,'del-corp',true,preview->>'stamp',null);
    raise exception '授权后替换版本可绕过角色保护';
  exception when sqlstate 'PT403' then null; end;
  assert exists(select from mr_private.admins where userid='del-grant');

  preview:=public.mr_delete_member('del-root','del-inactive',1,null,false,null,null);
  assert preview=public.mr_delete_disabled_member('del-root','del-inactive',1,null,false,null,null);
  assert public.mr_delete_member('del-root','del-inactive',1,null,true,preview->>'stamp',null) @> '{"ok":true}';
  assert not exists(select from mr_private.members where userid='del-inactive');
end;
$$;

do $$
declare
  op constant text:='del-root';
  subject constant text:='del-owner';
  corp constant text:='del-corp';
  form jsonb:=jsonb_build_object('date',timezone('Asia/Shanghai',now())::date+8,
    'start','11:00','end','11:30','people',2,'purpose','删除与审核回归','needs','无',
    'contactName','联系人','contactInfo','测试分机','requestId',gen_random_uuid());
  mine text;
  other text;
  expired text;
  file_id uuid:=gen_random_uuid();
  snapshot jsonb;
  preview jsonb;
  result jsonb;
begin
  insert into mr_private.room_managers(room_id,userid) values('a-201',subject);
  mine:=public.mr_mutate(op,null,form||'{"roomId":"a-201"}')->>'id';
  other:=public.mr_mutate(subject,null,form||'{"roomId":"b-301"}')->>'id';
  insert into mr_private.bookings(room_id,owner_id,request_id,original_payload,start_at,end_at,
    purpose,people,needs,contact_name,contact_info)
    values('b-301','del-next',gen_random_uuid(),'{}',timezone('Asia/Shanghai',now())::date-1+time '10:00',
      timezone('Asia/Shanghai',now())::date-1+time '10:30','已过期',2,'无','联系人','分机') returning id into expired;
  snapshot:=public.mr_admin_dashboard(op,corp);
  assert snapshot->'bookings' @> jsonb_build_array(
    jsonb_build_object('id',mine,'isOwn',true,'canReview',false),
    jsonb_build_object('id',other,'isOwn',false,'canReview',true),
    jsonb_build_object('id',expired,'isOwn',false,'canReview',false));
  assert not exists(select from jsonb_array_elements(snapshot->'bookings') b
    where b ?| array['ownerId','ownerName','contactInfo','purpose']);
  assert public.mr_review_detail(op,other)->>'ownerId'=subject;
  snapshot:=public.mr_admin_dashboard('del-editor',corp);
  assert jsonb_array_length(snapshot->'bookings')>=3;
  assert not exists(select from jsonb_array_elements(snapshot->'bookings') b where b ?| array['isOwn','canReview']);

  preview:=public.mr_delete_member(op,subject,1,corp,false,null,null);
  assert preview->'impact' @> '{"bookingCount":1,"attachmentCount":0,"bindingCount":1,
    "roomCount":1,"transferCount":1,"requiresReplacement":true,"replacementIds":["del-next"]}';
  assert exists(select from mr_private.members where userid=subject and active and version=1);
  assert exists(select from mr_private.room_managers where room_id='a-201' and userid=subject);
  assert public.mr_wecom_actor(corp,'owner')=to_jsonb(subject);
  assert not exists(select from mr_private.admin_audit where target_id=subject);
  assert not exists(select from mr_private.admin_cleanup);
  begin
    perform public.mr_delete_disabled_member(op,subject,1,corp,false,null,null);
    raise exception '旧入口允许预览删除启用成员';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_delete_disabled_member(op,subject,1,corp,true,preview->>'stamp','del-next');
    raise exception '旧入口允许确认删除启用成员';
  exception when sqlstate 'PT403' then null; end;
  insert into mr_private.attachments(id,booking_id,request_id,file_name,mime,byte_size,sha256,state)
    values(file_id,other,gen_random_uuid(),'test.pdf','application/pdf',100,repeat('a',64),'ready');
  begin
    perform public.mr_delete_member(op,subject,1,corp,true,preview->>'stamp','del-next');
    raise exception '附件变化后旧确认仍有效';
  exception when sqlstate 'PT409' then null; end;
  preview:=public.mr_delete_member(op,subject,1,corp,false,null,null);
  assert preview->'impact' @> '{"attachmentCount":1}';
  begin
    perform public.mr_delete_member(op,subject,1,corp,true,preview->>'stamp',null);
    raise exception '未指定独立接替人就完成删除';
  exception when sqlstate 'PT400' then null; end;
  result:=public.mr_delete_member(op,subject,1,corp,true,preview->>'stamp','del-next');
  assert result @> '{"ok":true}';
  assert exists(select from mr_private.admin_cleanup where batch_id=(result->>'batchId')::uuid
    and kind='attachment' and object_key=other||'/'||file_id);
  assert not exists(select from mr_private.members where userid=subject);
  assert not exists(select from mr_private.wecom_identities where member_id=subject);
  assert not exists(select from mr_private.bookings where id=other);
  assert not exists(select from mr_private.slots where booking_id=other);
  assert exists(select from mr_private.bookings where id=mine and status='pending');
  assert exists(select from mr_private.room_managers where room_id='a-201' and userid=op);
  assert exists(select from mr_private.room_managers where room_id='a-201' and userid='del-next');
  assert exists(select from mr_private.notifications where booking_id=mine and recipient='del-next'
    and delivery_corp=corp and delivery_userid='next');
  assert exists(select from mr_private.admin_audit where target_id=subject and actor=op and action='member.delete');
  assert not exists(select from mr_private.admin_audit where target_id=subject and action='member.disable');
end;
$$;
rollback;
