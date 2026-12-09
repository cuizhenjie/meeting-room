-- 在已执行 001、002 的隔离库中运行，测试数据随事务回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name,active) values
 ('at-owner','申请人',true),('at-manager','负责人',true),('at-other','其他成员',true),('at-inactive','停用成员',false);
insert into mr_private.rooms(id,name,site,location,capacity) values ('at-room','会议室','试点','一楼',8);
insert into mr_private.room_managers(room_id,userid) values ('at-room','at-manager');
do $$
declare
  bid text; a jsonb; replay jsonb; req text:=gen_random_uuid()::text; fileid text; i integer; other jsonb;
  key1 text; jobs jsonb;
begin
  bid:=public.mr_mutate('at-owner',null,jsonb_build_object('roomId','at-room','requestId','at-test',
    'date',to_char(current_date+3,'YYYY-MM-DD'),'start','09:00','end','10:00','purpose','试点',
    'people',3,'needs','无','contactName','联系人','contactInfo','分机 602')) ->> 'id';
  assert not has_function_privilege('anon','public.mr_attachment_read(text,text,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.mr_attachment_reserve(text,text,text,text,text,integer,text)','EXECUTE');
  assert has_function_privilege('service_role','public.mr_attachment_commit(text,text,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.mr_attachment_cleanup_claim(integer)','EXECUTE');
  assert exists(select 1 from pg_policy where polname='mr_private_attachment_objects' and not polpermissive);
  assert public.mr_attachment_read('at-manager',bid,null)='{"attachments":[]}'::jsonb;
  begin
    perform public.mr_attachment_read('at-other',bid,null); assert false;
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_attachment_read('at-inactive',bid,null); assert false;
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_attachment_reserve('at-manager',bid,req,'a.pdf','application/pdf',10,repeat('1',64)); assert false;
  exception when sqlstate 'PT403' then null; end;

  a:=public.mr_attachment_reserve('at-owner',bid,req,'a.pdf','application/pdf',10,repeat('1',64));
  fileid:=a->>'id'; key1:=a->>'key';
  assert a->>'ready'='false';
  assert public.mr_attachment_read('at-owner',bid,null)='{"attachments":[]}'::jsonb;
  begin
    perform public.mr_attachment_read('at-manager',bid,fileid); assert false;
  exception when sqlstate 'PT404' then null; end;
  replay:=public.mr_attachment_reserve('at-owner',bid,req,'a.pdf','application/pdf',10,repeat('1',64));
  assert replay->>'key'=key1;
  begin
    perform public.mr_attachment_reserve('at-owner',bid,req,'a.pdf','application/pdf',10,repeat('2',64)); assert false;
  exception when sqlstate 'PT409' then null; end;
  perform public.mr_attachment_commit('at-owner',bid,fileid);
  perform public.mr_attachment_commit('at-owner',bid,fileid);
  assert public.mr_attachment_read('at-manager',bid,fileid)->>'key'=key1;
  assert jsonb_array_length(public.mr_attachment_read('at-owner',bid,null)->'attachments')=1;
  assert not ((public.mr_attachment_read('at-owner',bid,null)->'attachments'->0) ? 'key');
  replay:=public.mr_attachment_reserve('at-owner',bid,req,'a.pdf','application/pdf',10,repeat('1',64));
  assert replay->>'ready'='true' and replay->>'id'=fileid;

  for i in 1..4 loop
    other:=public.mr_attachment_reserve('at-owner',bid,gen_random_uuid()::text,'b.png','image/png',10,repeat('2',64));
  end loop;
  begin
    perform public.mr_attachment_reserve('at-owner',bid,gen_random_uuid()::text,'c.png','image/png',10,repeat('3',64)); assert false;
  exception when sqlstate 'PT409' then null; end;
  update mr_private.attachments set touched_at=now()-interval '25 hours' where id::text=other->>'id';
  jobs:=public.mr_attachment_cleanup_claim(50);
  assert jobs @> jsonb_build_array(jsonb_build_object('id',other->>'id'));
  assert not (jobs @> jsonb_build_array(jsonb_build_object('id',fileid)));
  perform public.mr_attachment_cleanup_done(other->>'id');
  assert not exists (select 1 from mr_private.attachments where id::text=other->>'id');
  other:=public.mr_attachment_reserve('at-owner',bid,gen_random_uuid()::text,'race.jpg','image/jpeg',12,repeat('0',64));

  perform public.mr_mutate('at-manager',bid,'{"action":"approve","version":1}');
  begin
    perform public.mr_attachment_commit('at-owner',bid,other->>'id'); assert false;
  exception when sqlstate 'PT409' then null; end;
  assert jsonb_array_length(public.mr_attachment_read('at-manager',bid,null)->'attachments')=1;
  begin
    perform public.mr_attachment_reserve('at-owner',bid,gen_random_uuid()::text,'x.pdf','application/pdf',10,repeat('1',64)); assert false;
  exception when sqlstate 'PT409' then null; end;
  assert public.mr_attachment_reserve('at-owner',bid,req,'a.pdf','application/pdf',10,repeat('1',64))->>'ready'='true';
end;
$$;
rollback;
