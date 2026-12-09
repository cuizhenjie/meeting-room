-- 隔离测试库完成 001/002/003 后执行；所有固定样例随事务回滚。
begin;
insert into mr_private.members(userid,display_name) values
  ('adm-qa-admin','行政'),('adm-qa-owner','申请人甲'),('adm-qa-lead','原负责人'),('adm-qa-next','接替负责人');
insert into mr_private.admins values('adm-qa-admin');

create function pg_temp.expect_admin_error(actor text,p jsonb,wanted text) returns void
language plpgsql as $$
begin
  perform public.mr_admin_mutate(actor,p);
  raise exception '应返回 %，但操作已成功：%',wanted,p;
exception when others then
  if sqlstate<>wanted then raise; end if;
end;
$$;
do $$
declare
  admin_id constant text:='adm-qa-admin';
  bid text;
  item jsonb;
  result jsonb;
  site jsonb:='{"action":"site.save","version":0,"id":"adm-qa-site","name":"回归办公点"}';
  room jsonb:='{"action":"room.save","version":0,"id":"adm-qa-room","siteId":"adm-qa-site","name":"回归会议室","location":"二层","capacity":6,"active":true,"equipment":["白板","白板"],"managerIds":["adm-qa-lead"]}';
  member jsonb:='{"action":"member.save","version":0,"id":"adm-qa-new","name":"新同事","active":true}';
  form jsonb:=jsonb_build_object('requestId','adm-qa-booking','roomId','adm-qa-room',
    'date',to_char(current_date+10,'YYYY-MM-DD'),'start','10:00','end','11:00',
    'purpose','保密事由','contactName','保密姓名','contactInfo','private-contact','needs','无','people',4);
begin
  assert not has_function_privilege('anon','public.mr_admin_snapshot(text)','execute');
  assert not has_function_privilege('authenticated','public.mr_admin_mutate(text,jsonb)','execute');
  assert not has_schema_privilege('service_role','mr_private','usage');
  assert not has_function_privilege('service_role','mr_private.mr_mutate(text,text,jsonb)','execute');
  assert has_function_privilege('service_role','public.mr_admin_snapshot(text)','execute');
  assert public.mr_bootstrap(admin_id)#>'{user,isAdmin}'='true';
  assert public.mr_bootstrap('adm-qa-lead')#>'{user,isAdmin}'='false';
  begin
    perform public.mr_admin_snapshot('adm-qa-owner');
    raise exception '普通成员读取了管理端数据';
  exception when sqlstate 'PT403' then null; end;
  perform pg_temp.expect_admin_error('adm-qa-lead',site,'PT403');
  perform pg_temp.expect_admin_error(admin_id,member||'{"isAdmin":true}','PT400');
  assert (public.mr_admin_mutate(admin_id,site)->>'version')='1';
  assert (public.mr_admin_mutate(admin_id,member)->>'version')='1';
  assert (public.mr_admin_mutate(admin_id,room)->>'version')='1';
  perform pg_temp.expect_admin_error(admin_id,site,'PT409');
  perform pg_temp.expect_admin_error(admin_id,site||'{"id":"adm-qa-duplicate"}','PT409');
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"managerIds":[]}','PT400');
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"managerIds":["unknown"]}','PT400');
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"capacity":"7"}','PT400');
  assert (public.mr_admin_mutate(admin_id,site||'{"version":1,"name":"新办公点"}')->>'version')='2';
  assert (select r.site='新办公点' and r.equipment=array['白板'] from mr_private.rooms r where r.id='adm-qa-room');
  assert (select count(*)=1 from mr_private.sites where name='新办公点');
  perform pg_temp.expect_admin_error(admin_id,site||'{"version":1,"name":"过期编辑"}','PT409');
  assert (public.mr_admin_mutate(admin_id,member||'{"version":1,"active":false}')->>'version')='2';
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"managerIds":["adm-qa-new"]}','PT400');
  perform pg_temp.expect_admin_error(admin_id,member||'{"id":"adm-qa-lead","version":1,"active":false}','PT409');
  perform pg_temp.expect_admin_error(admin_id,member||'{"id":"adm-qa-admin","version":1,"active":false}','PT409');
  bid:=public.mr_mutate('adm-qa-owner',null,form)->>'id';
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"active":false}','PT409');
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"capacity":3}','PT409');
  perform pg_temp.expect_admin_error(admin_id,room||'{"version":1,"managerIds":["adm-qa-owner"]}','PT409');
  perform pg_temp.expect_admin_error(admin_id,member||'{"id":"adm-qa-owner","version":1,"active":false}','PT409');
  result:=public.mr_admin_mutate(admin_id,room||'{"version":1,"managerIds":["adm-qa-next"]}');
  assert result->>'version'='2';
  assert (select changes='{"managerIds":{"before":["adm-qa-lead"],"after":["adm-qa-next"]}}'
    from mr_private.admin_audit where target_id='adm-qa-room' and version=2);
  assert (public.mr_admin_mutate(admin_id,room||'{"version":2,"managerIds":["adm-qa-next"]}')->>'version')='2';
  assert not exists(select 1 from mr_private.notifications where booking_id=bid and recipient='adm-qa-lead');
  assert exists(select 1 from mr_private.notifications where booking_id=bid and recipient='adm-qa-next' and sent_at is null);
  select b into item from jsonb_array_elements(public.mr_admin_snapshot(admin_id)->'bookings') b where b->>'id'=bid;
  assert item is not null and item-'id'-'roomId'-'date'-'start'-'end'-'status'-'people'='{}';
  select b into item from jsonb_array_elements(public.mr_bootstrap('adm-qa-lead')->'bookings') b where b->>'id'=bid;
  assert item is not null and not item?'purpose';
  begin
    perform public.mr_mutate('adm-qa-lead',bid,'{"action":"approve","version":1}');
    raise exception '原负责人仍有审批权限';
  exception when sqlstate 'PT403' then null; end;
  assert public.mr_mutate('adm-qa-next',bid,'{"action":"approve","version":1}')->>'status'='approved';
  assert public.mr_mutate('adm-qa-owner',bid,'{"action":"cancel","version":2}')->>'status'='cancelled';
  assert (public.mr_admin_mutate(admin_id,room||'{"version":2,"active":false,"managerIds":[]}')->>'version')='3';
  select r into item from jsonb_array_elements(public.mr_bootstrap('adm-qa-owner')->'rooms') r where r->>'id'='adm-qa-room';
  assert item is not null and item->>'active'='false';
  assert public.mr_mutate('adm-qa-owner',null,form)->>'id'=bid;
  begin
    perform public.mr_mutate('adm-qa-owner',null,form||'{"requestId":"disabled"}');
    raise exception '停用的房间仍可建单';
  exception when sqlstate 'PT409' then null; end;
  assert (select count(*)=7 from mr_private.admin_audit where actor=admin_id);
  select b into item from jsonb_array_elements(public.mr_bootstrap('adm-qa-owner')->'bookings') b where b->>'id'=bid;
  assert item->>'status'='cancelled';
end;
$$;
rollback;
