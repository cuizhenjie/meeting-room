-- 仅隔离测试库。001–011 与 rooms.example.sql 完成后运行，全部测试数据回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name) values
  ('menu-super','菜单超管'),('menu-peer','另一位超管'),('menu-admin','菜单管理员'),
  ('menu-other','另一位普通管理员');
insert into mr_private.admins(userid,is_super_admin) values
  ('menu-super',true),('menu-peer',true),('menu-other',false);
insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id)
  values ('menu-corp','new-manager','menu-admin');

do $$
declare
  root_id constant text:='menu-super';
  admin_id constant text:='menu-admin';
  every_menu constant jsonb:='["overview","sites","rooms","members","bookings","audit"]';
  site_form constant jsonb:='{"action":"site.save","id":"qa-menu-site","name":"权限测试地点","version":0}';
  fn text;
  target text;
  section text;
  payload jsonb;
  snapshot jsonb;
  result jsonb;
  member_version integer;
  bid text;
begin
  foreach fn in array array['public.mr_set_admin_menus(text,text,integer,jsonb)',
    'public.mr_admin_mutate(text,jsonb)','public.mr_admin_snapshot(text)'] loop
    assert not has_function_privilege('anon',fn,'execute');
    assert not has_function_privilege('authenticated',fn,'execute');
    assert has_function_privilege('service_role',fn,'execute');
  end loop;
  assert not has_function_privilege('service_role','mr_private.mr_admin_mutate(text,jsonb)','execute');
  assert not has_function_privilege('service_role','mr_private.mr_admin_snapshot(text)','execute');

  perform public.mr_grant_admin(root_id,admin_id,'menu-corp',null,null);
  select version into strict member_version from mr_private.members where userid=admin_id;
  bid:=public.mr_mutate('replace_employee_a',null,jsonb_build_object(
    'roomId','a-201','date',timezone('Asia/Shanghai',now())::date+4,'start','10:00','end','10:30',
    'purpose','菜单测试预约','people',2,'needs','无','contactName','联系人','contactInfo','分机',
    'requestId',gen_random_uuid()))->>'id';
  assert public.mr_bootstrap(root_id)#>'{user,isSuperAdmin}'='true'::jsonb;
  assert public.mr_bootstrap(root_id)#>'{user,menuKeys}'=every_menu;
  assert public.mr_bootstrap(admin_id)#>'{user,isSuperAdmin}'='false'::jsonb;
  assert public.mr_bootstrap('replace_employee_a')#>'{user,isAdmin}'='false'::jsonb;
  assert not (public.mr_bootstrap('replace_employee_a')->'user'?'menuKeys');
  snapshot:=public.mr_admin_dashboard(root_id,null);
  assert snapshot#>'{user,menuKeys}'=every_menu;
  assert not exists(select from jsonb_array_elements(snapshot->'members') m where m->>'id'='/guest/system');
  assert exists(select from jsonb_array_elements(snapshot->'members') m where m->>'id'=admin_id
    and m->'menuKeys'='["overview","bookings"]' and m->'menuVersion'='1');
  assert exists(select from jsonb_array_elements(snapshot->'members') m where m->>'id'=root_id
    and m->'menuKeys'=every_menu and m->>'isSuperAdmin'='true');
  assert exists(select from jsonb_array_elements(snapshot->'bookings') b
    where b->>'id'=bid and b->>'canReview'='true');

  snapshot:=public.mr_admin_snapshot(admin_id);
  assert snapshot#>'{user,menuKeys}'='["overview","bookings"]';
  assert public.mr_bootstrap(admin_id)#>'{user,menuKeys}'=snapshot#>'{user,menuKeys}';
  assert snapshot->'members'='[]' and snapshot->'audit'='[]';
  assert jsonb_array_length(snapshot->'sites')>0 and jsonb_array_length(snapshot->'rooms')>0;
  assert not exists(select from jsonb_array_elements(snapshot->'sites') s where s-array['id','name']<>'{}');
  assert not exists(select from jsonb_array_elements(snapshot->'rooms') r
    where r-array['id','name','site','siteId']<>'{}');
  assert exists(select from jsonb_array_elements(snapshot->'bookings') b
    where b->>'id'=bid and not b?'canReview' and not b?'purpose');
  assert snapshot=public.mr_admin_dashboard(admin_id,null)-'passwordMode';

  begin
    perform public.mr_set_admin_menus(admin_id,admin_id,1,every_menu);
    raise exception '普通管理员自行授权';
  exception when sqlstate 'PT403' then null; end;
  -- 目标和参数都符合要求，只有调用人缺少超管权限。
  begin
    perform public.mr_set_admin_menus(admin_id,'menu-other',1,every_menu);
    raise exception '普通管理员可修改另一位普通管理员的菜单';
  exception when sqlstate 'PT403' then null; end;
  result:=public.mr_set_admin_menus(root_id,'menu-other',1,every_menu);
  assert result->'menuKeys'=every_menu and result->'menuVersion'='2';
  foreach target in array array[root_id,'menu-peer','replace_employee_a','/guest/system','unknown'] loop
    begin
      perform public.mr_set_admin_menus(root_id,target,1,'[]');
      raise exception '允许配置无效对象 %',target;
    exception when sqlstate 'PT403' then null; end;
  end loop;
  foreach payload in array array[null::jsonb,'null','{}','["sites","sites"]','["Rooms"]',
      '["review"]','["menus"]','[1]','[null]','[true]','[["sites"]]','["sites",{}]'] loop
    begin
      perform public.mr_set_admin_menus(root_id,admin_id,1,payload);
      raise exception '接受无效菜单 %',payload;
    exception when sqlstate 'PT400' then null; end;
  end loop;
  result:=public.mr_set_admin_menus(root_id,admin_id,1,'["bookings","overview"]');
  assert result='{"id":"menu-admin","menuKeys":["overview","bookings"],"menuVersion":1}';
  assert not exists(select from mr_private.admin_audit where target_id=admin_id and action='admin.menus');

  result:=public.mr_set_admin_menus(root_id,admin_id,1,'["sites"]');
  assert result='{"id":"menu-admin","menuKeys":["sites"],"menuVersion":2}';
  assert exists(select from mr_private.admin_audit where actor=root_id and action='admin.menus'
    and target_id=admin_id and version=2 and changes='{"menuKeys":{"before":["overview","bookings"],"after":["sites"]}}');
  begin
    perform public.mr_set_admin_menus('menu-peer',admin_id,1,'[]');
    raise exception '接受过期权限版本';
  exception when sqlstate 'PT409' then null; end;
  snapshot:=public.mr_admin_dashboard(admin_id,null);
  assert snapshot#>'{sites,0,version}' is not null and snapshot->'rooms'='[]'
    and snapshot->'members'='[]' and snapshot->'bookings'='[]' and snapshot->'audit'='[]';
  assert public.mr_admin_mutate_with_channel(admin_id,site_form,'menu-corp')->>'id'='qa-menu-site';

  -- 先分配房间，再清空后台菜单，既有负责人仍可从预约端审批。
  begin
    perform public.mr_mutate_with_channel(admin_id,bid,'{"action":"approve","version":1}','menu-corp');
    raise exception '非负责人获得房间审批权';
  exception when sqlstate 'PT403' then null; end;
  insert into mr_private.room_managers(room_id,userid) values('a-201',admin_id);
  perform public.mr_set_admin_menus(root_id,admin_id,2,'[]');
  assert exists(select from mr_private.room_managers where room_id='a-201' and userid=admin_id);
  assert exists(select from jsonb_array_elements(public.mr_bootstrap(admin_id)->'bookings') b
    where b->>'id'=bid and b->>'ownerId'='replace_employee_a' and b->>'status'='pending');
  begin
    perform public.mr_review_detail(admin_id,bid);
    raise exception '房间负责人获得超管代审入口';
  exception when sqlstate 'PT403' then null; end;
  result:=public.mr_mutate_with_channel(admin_id,bid,'{"action":"approve","version":1}','menu-corp');
  assert result->>'status'='approved';
  assert exists(select from mr_private.audit where booking_id=bid and actor=admin_id and action='approve');
  assert not exists(select from mr_private.admin_audit where target_id=bid);

  snapshot:=public.mr_admin_dashboard(admin_id,'menu-corp');
  assert snapshot#>'{user,menuKeys}'='[]' and snapshot#>'{user,isAdmin}'='true';
  assert public.mr_bootstrap(admin_id)->'user' @> '{"isAdmin":true,"isSuperAdmin":false,"menuKeys":[]}';
  assert public.mr_bootstrap(admin_id)#>'{user,menuKeys}'=snapshot#>'{user,menuKeys}';
  foreach section in array array['sites','rooms','members','bookings','audit'] loop
    assert snapshot->section='[]';
  end loop;
  foreach payload in array array[site_form||'{"name":"撤权后地点","version":1}',
    '{"action":"member.save"}','{"action":"room.save"}'] loop
    begin
      perform public.mr_admin_mutate(admin_id,payload);
      raise exception '撤权后仍可直写 %',payload;
    exception when sqlstate 'PT403' then null; end;
    begin
      perform public.mr_admin_mutate_with_channel(admin_id,payload,'menu-corp');
      raise exception '撤权后仍可通过企微通道写入 %',payload;
    exception when sqlstate 'PT403' then null; end;
  end loop;
  assert (select name='权限测试地点' from mr_private.sites where id='qa-menu-site');

  perform public.mr_set_admin_menus(root_id,admin_id,3,'["rooms"]');
  snapshot:=public.mr_admin_dashboard(admin_id,null);
  assert public.mr_bootstrap(admin_id)#>'{user,menuKeys}'='["rooms"]';
  assert snapshot#>'{rooms,0,managerIds}' is not null and snapshot->'bookings'='[]';
  assert jsonb_array_length(snapshot->'members')>0 and snapshot#>'{sites,0,version}' is null;
  assert not exists(select from jsonb_array_elements(snapshot->'members') m
    where m-array['id','name','active']<>'{}' or m->>'id'='/guest/system' or m->>'active'<>'true');

  insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
    values(root_id,'room.update','a-201','测试房间',2,'{"managerIds":{"before":[],"after":["replace_manager_a"]}}');
  perform public.mr_set_admin_menus(root_id,admin_id,4,'["members","audit"]');
  snapshot:=public.mr_admin_dashboard(admin_id,null);
  assert snapshot->'rooms'='[]' and snapshot->'sites'='[]' and snapshot->'bookings'='[]';
  assert jsonb_array_length(snapshot->'audit')>0 and snapshot#>'{members,0,version}' is not null;
  assert not exists(select from jsonb_array_elements(snapshot->'audit') a where a->'changes'?'managerIds');
  assert not exists(select from jsonb_array_elements(snapshot->'members') m
    where m ?| array['menuKeys','menuVersion','email','canGrant'] or m->>'id'='/guest/system');

  perform public.mr_set_admin_menus(root_id,admin_id,5,'["overview"]');
  snapshot:=public.mr_admin_snapshot(admin_id);
  foreach section in array array['sites','rooms','members','bookings','audit'] loop
    assert snapshot->section='[]';
  end loop;
  assert (select version=member_version from mr_private.members where userid=admin_id);
  assert exists(select from jsonb_array_elements(public.mr_admin_dashboard(root_id,null)->'members') m
    where m->>'id'=admin_id and m->'menuKeys'='["overview"]' and m->'menuVersion'='6');
end;
$$;
rollback;
