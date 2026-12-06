-- 在同一工作区依次完成 001、002 后执行一次。所有台账操作均由服务端 RPC 代入企微成员身份。
begin;

create table mr_private.admins (
  userid text primary key references mr_private.members(userid)
);
create table mr_private.sites (
  id text primary key default gen_random_uuid()::text,
  name text not null unique,
  version integer not null default 1
);
create table mr_private.admin_audit (
  id bigint generated always as identity primary key,
  actor text not null references mr_private.members(userid),
  action text not null,
  target_id text not null,
  target_name text not null,
  changes jsonb not null,
  version integer not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table mr_private.members add column version integer not null default 1;
alter table mr_private.rooms add column active boolean not null default true,
  add column version integer not null default 1;

-- 保留旧数据、房间编号和原有 rooms.site 导入格式。地点更名时，既有房间一并更新。
insert into mr_private.sites(name) select distinct site from mr_private.rooms;
alter table mr_private.rooms add constraint mr_room_site_fk foreign key(site)
  references mr_private.sites(name) on update cascade;
create function mr_private.sync_legacy_site() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  insert into mr_private.sites(name) select new.site where not exists (
    select 1 from mr_private.sites where name=new.site
  ) on conflict(name) do nothing;
  return new;
end;
$$;
create trigger mr_import_site before insert or update of site on mr_private.rooms
  for each row execute function mr_private.sync_legacy_site();

-- 旧函数迁入私有 schema，外层沿用原公开签名、参数及幂等逻辑。
alter function public.mr_bootstrap(text) set schema mr_private;
create function public.mr_bootstrap(p_actor text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  snapshot jsonb := mr_private.mr_bootstrap(p_actor);
  rooms jsonb;
begin
  select coalesce(jsonb_agg(x.item || jsonb_build_object('active',r.active) order by x.ord),'[]')
    into rooms from jsonb_array_elements(snapshot->'rooms') with ordinality x(item,ord)
    join mr_private.rooms r on r.id=x.item->>'id';
  return jsonb_set(jsonb_set(snapshot,'{rooms}',rooms),'{user,isAdmin}',to_jsonb(exists (
    select 1 from mr_private.admins where userid=p_actor
  )));
end;
$$;

-- 业务请求并行持共享事务锁，短暂的台账修改持互斥锁。检查在最新已提交的角色、
-- 容量及排期上进行，房间/成员编辑与审批、建单无法互相穿过检查。
alter function public.mr_mutate(text,text,jsonb) set schema mr_private;
create function public.mr_mutate(p_actor text,p_id text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform pg_advisory_xact_lock_shared(1836216941,3);
  return mr_private.mr_mutate(p_actor,p_id,p_payload);
end;
$$;
create function mr_private.require_bookable_room() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare enabled boolean;
begin
  select active into enabled from mr_private.rooms where id=new.room_id for share;
  if enabled is false then
    raise sqlstate 'PT409' using message='会议室已停用，请重新选择会议室';
  end if;
  return new;
end;
$$;
create trigger mr_new_booking_room before insert on mr_private.bookings
  for each row execute function mr_private.require_bookable_room();

create function mr_private.require_admin(p_actor text) returns text
language plpgsql stable set search_path=pg_catalog as $$
declare actor_name text := mr_private.member_name(p_actor);
begin
  if not exists (select 1 from mr_private.admins where userid=p_actor) then
    raise sqlstate 'PT403' using message='仅系统管理员可进入管理端';
  end if;
  return actor_name;
end;
$$;

create function public.mr_admin_snapshot(p_actor text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_name text := mr_private.require_admin(p_actor);
begin
  return jsonb_build_object(
    'user',jsonb_build_object('id',p_actor,'name',actor_name,'isAdmin',true),
    'sites',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'name',name,'version',version) order by name,id) from mr_private.sites),'[]'::jsonb),
    'rooms',coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'name',r.name,'siteId',s.id,'site',s.name,'location',r.location,'capacity',r.capacity,
      'equipment',r.equipment,'managerIds',coalesce(x.ids,'[]'),'managerNames',coalesce(x.names,'[]'),
      'active',r.active,'version',r.version) order by s.name,r.name,r.id)
      from mr_private.rooms r join mr_private.sites s on s.name=r.site
      left join lateral (
        select jsonb_agg(m.userid order by m.userid) as ids,jsonb_agg(m.display_name order by m.userid) as names
        from mr_private.room_managers rm join mr_private.members m on m.userid=rm.userid where rm.room_id=r.id
      ) x on true),'[]'::jsonb),
    'members',coalesce((select jsonb_agg(jsonb_build_object(
      'id',m.userid,'name',m.display_name,'active',m.active,'isAdmin',a.userid is not null,
      'version',m.version) order by m.display_name,m.userid)
      from mr_private.members m left join mr_private.admins a using(userid)),'[]'::jsonb),
    'bookings',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'roomId',room_id,'date',to_char(t0,'YYYY-MM-DD'),'start',to_char(t0,'HH24:MI'),
      'end',to_char(t1,'HH24:MI'),'status',status,'people',people) order by t0 desc,id)
      from (select id,room_id,status,people,coalesce(proposed_start,start_at) t0,
        coalesce(proposed_end,end_at) t1 from mr_private.bookings) b),'[]'::jsonb),
    'audit',coalesce((select jsonb_agg(jsonb_build_object(
      'id',l.id,'actor',l.actor,'actorName',m.display_name,'action',l.action,'targetId',l.target_id,
      'targetName',l.target_name,'createdAt',l.created_at,'version',l.version,'changes',l.changes) order by l.id desc)
      from (select * from mr_private.admin_audit order by id desc limit 100) l
      join mr_private.members m on m.userid=l.actor),'[]'::jsonb)
  );
end;
$$;

-- 各字段只接受合约定义的 JSON 类型；数组中的文本统一去首尾空格，重复项保留首次顺序。
create function mr_private.admin_text(p jsonb,k text,max_length integer) returns text
language plpgsql immutable set search_path=pg_catalog as $$
declare v text:=btrim(p->>k);
begin
  if jsonb_typeof(p->k) is distinct from 'string' or length(v) not between 1 and max_length then
    raise sqlstate 'PT400' using message='请填写有效的字段：'||k;
  end if;
  return v;
end;
$$;
create function mr_private.admin_list(p jsonb,k text,max_length integer,max_count integer) returns text[]
language plpgsql immutable set search_path=pg_catalog as $$
declare vals text[];
begin
  if jsonb_typeof(p->k) is distinct from 'array' then
    raise sqlstate 'PT400' using message='字段须为列表：'||k;
  end if;
  if jsonb_array_length(p->k)>max_count or exists(
    select 1 from jsonb_array_elements(p->k) t(v) where jsonb_typeof(v)<>'string'
      or length(btrim(v#>>'{}')) not between 1 and max_length) then
    raise sqlstate 'PT400' using message='列表数量或内容无效：'||k;
  end if;
  select coalesce(array_agg(v order by pos),'{}'::text[]) into vals from (
    select btrim(value) as v,min(ord) as pos from jsonb_array_elements_text(p->k)
      with ordinality t(value,ord) group by btrim(value)
  ) x;
  return vals;
end;
$$;
create function mr_private.admin_version(current_version integer,expected integer) returns void
language plpgsql immutable set search_path=pg_catalog as $$
begin
  if current_version is null and expected<>0 then
    raise sqlstate 'PT404' using message='记录不存在，请刷新后重试';
  end if;
  if current_version is not null and expected<>current_version then
    raise sqlstate 'PT409' using message='记录已存在或已被其他管理员更新，请刷新后重试';
  end if;
end;
$$;

-- 操作日志只收集台账字段。负责人按稳定编号排序，避免纯勾选顺序的变化产生记录。
create function mr_private.admin_fields(op text,key_id text) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select case op
    when 'site.save' then (select jsonb_build_object('name',name) from mr_private.sites where id=key_id)
    when 'member.save' then (select jsonb_build_object('name',display_name,'active',active)
      from mr_private.members where userid=key_id)
    when 'room.save' then (select jsonb_build_object('name',r.name,'siteId',s.id,'location',r.location,
      'capacity',r.capacity,'equipment',r.equipment,'active',r.active,'managerIds',coalesce((
        select jsonb_agg(m.userid order by m.userid) from mr_private.room_managers m
        where m.room_id=r.id),'[]'::jsonb))
      from mr_private.rooms r join mr_private.sites s on s.name=r.site where r.id=key_id)
  end;
$$;

create function public.mr_admin_mutate(p_actor text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  op text;
  key_id text;
  label text;
  expected integer;
  old_version integer;
  new_version integer;
  allowed text[];
  enabled boolean;
  site_name text;
  physical_location text;
  headcount integer;
  gear text[];
  managers text[];
  cutoff timestamp;
  before_fields jsonb;
  after_fields jsonb;
  delta jsonb;
begin
  perform mr_private.require_admin(p_actor);
  perform pg_advisory_xact_lock(1836216941,3);
  perform mr_private.require_admin(p_actor);
  cutoff:=timezone('Asia/Shanghai',clock_timestamp());
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise sqlstate 'PT400' using message='管理操作须为对象';
  end if;
  op:=p_payload->>'action';
  allowed:=case op
    when 'site.save' then array['action','id','name','version']
    when 'member.save' then array['action','id','name','active','version']
    when 'room.save' then array['action','id','name','siteId','location','capacity','equipment','managerIds','active','version']
  end;
  if allowed is null or (p_payload-allowed)<>'{}'::jsonb then
    raise sqlstate 'PT400' using message='未知管理操作或包含未开放字段';
  end if;
  if jsonb_typeof(p_payload->'version') is distinct from 'number' or
    (p_payload->>'version') !~ '^(0|[1-9][0-9]{0,8})$' then
    raise sqlstate 'PT400' using message='请提交有效的记录版本';
  end if;
  expected:=(p_payload->>'version')::integer;
  key_id:=mr_private.admin_text(p_payload,'id',128);
  if key_id ~ '[[:cntrl:]/?#]' or strpos(key_id,chr(92))>0 or key_id in ('.','..') then
    raise sqlstate 'PT400' using message='记录编号不能包含路径字符';
  end if;
  label:=mr_private.admin_text(p_payload,'name',128);
  if op<>'site.save' then
    if jsonb_typeof(p_payload->'active') is distinct from 'boolean' then
      raise sqlstate 'PT400' using message='请指定有效的启用状态';
    end if;
    enabled:=(p_payload->>'active')::boolean;
  end if;

  before_fields:=mr_private.admin_fields(op,key_id);
  if op='site.save' then
    select version into old_version from mr_private.sites where id=key_id for update;
    perform mr_private.admin_version(old_version,expected);
    if exists(select 1 from mr_private.sites where name=label and id<>key_id) then
      raise sqlstate 'PT409' using message='办公地点名称已存在';
    end if;
    after_fields:=jsonb_build_object('name',label);
    if before_fields=after_fields then return jsonb_build_object('id',key_id,'version',old_version); end if;
    if expected=0 then
      insert into mr_private.sites(id,name) values(key_id,label) returning version into new_version;
    else
      update mr_private.sites set name=label,version=version+1 where id=key_id returning version into new_version;
    end if;
  elsif op='member.save' then
    select version into old_version from mr_private.members where userid=key_id for update;
    perform mr_private.admin_version(old_version,expected);
    if not enabled then
      if exists(select 1 from mr_private.admins where userid=key_id) then
        raise sqlstate 'PT409' using message='管理员成员须先由工作区管理员交接权限';
      end if;
      if exists(select 1 from mr_private.room_managers where userid=key_id) then
        raise sqlstate 'PT409' using message='请先交接该成员负责的会议室';
      end if;
      if exists(select 1 from mr_private.bookings where owner_id=key_id and
        status in ('pending','approved','proposed') and coalesce(proposed_end,end_at)>cutoff) then
        raise sqlstate 'PT409' using message='该成员仍有未结束的有效预约，请先处理';
      end if;
    end if;
    after_fields:=jsonb_build_object('name',label,'active',enabled);
    if before_fields=after_fields then return jsonb_build_object('id',key_id,'version',old_version); end if;
    if expected=0 then
      insert into mr_private.members(userid,display_name,active) values(key_id,label,enabled)
        returning version into new_version;
    else
      update mr_private.members set display_name=label,active=enabled,version=version+1
        where userid=key_id returning version into new_version;
    end if;
  else
    select version into old_version from mr_private.rooms where id=key_id for update;
    perform mr_private.admin_version(old_version,expected);
    select name into site_name from mr_private.sites where id=mr_private.admin_text(p_payload,'siteId',128);
    if not found then raise sqlstate 'PT400' using message='请选择已有办公地点'; end if;
    physical_location:=mr_private.admin_text(p_payload,'location',256);
    if jsonb_typeof(p_payload->'capacity') is distinct from 'number' or
      (p_payload->>'capacity') !~ '^[1-9][0-9]{0,8}$' then
      raise sqlstate 'PT400' using message='会议室容量须为正整数';
    end if;
    headcount:=(p_payload->>'capacity')::integer;
    gear:=mr_private.admin_list(p_payload,'equipment',80,64);
    managers:=mr_private.admin_list(p_payload,'managerIds',128,100);
    if enabled and cardinality(managers)=0 then
      raise sqlstate 'PT400' using message='启用的会议室至少需要一位负责人';
    end if;
    if exists(select 1 from unnest(managers) x(userid) where not exists(
      select 1 from mr_private.members m where m.userid=x.userid and m.active)) then
      raise sqlstate 'PT400' using message='负责人必须为已启用的成员';
    end if;
    if exists(select 1 from mr_private.bookings where room_id=key_id and
      status in ('pending','approved','proposed') and coalesce(proposed_end,end_at)>cutoff
      and (not enabled or people>headcount)) then
      raise sqlstate 'PT409' using message='已有尚未结束的预约，请保留房间启用状态及所需容量';
    end if;
    if exists(select 1 from mr_private.bookings b where b.room_id=key_id and b.status='pending'
      and b.start_at>cutoff and not exists(select 1 from unnest(managers) u(userid) where u.userid<>b.owner_id)) then
      raise sqlstate 'PT409' using message='待审批预约需要保留一位不同于申请人的负责人';
    end if;
    after_fields:=jsonb_build_object('name',label,'siteId',btrim(p_payload->>'siteId'),
      'location',physical_location,'capacity',headcount,'equipment',gear,'active',enabled,
      'managerIds',coalesce((select jsonb_agg(userid order by userid) from unnest(managers) u(userid)),'[]'::jsonb));
    if before_fields=after_fields then return jsonb_build_object('id',key_id,'version',old_version); end if;
    if expected=0 then
      insert into mr_private.rooms(id,name,site,location,capacity,equipment,active)
        values(key_id,label,site_name,physical_location,headcount,gear,enabled)
        returning version into new_version;
    else
      update mr_private.rooms set name=label,site=site_name,location=physical_location,
        capacity=headcount,equipment=gear,active=enabled,version=version+1
        where id=key_id returning version into new_version;
    end if;
    delete from mr_private.room_managers where room_id=key_id and not(userid=any(managers));
    insert into mr_private.room_managers(room_id,userid)
      select key_id,userid from unnest(managers) u(userid) on conflict do nothing;

    -- 清除旧负责人尚未送达的房间通知，申请人自己的办理结果仍予保留。
    -- 已送达及已在外部 HTTP 请求中的消息不可撤回，卡片详情会再次检查当前权限。
    delete from mr_private.notifications n using mr_private.bookings b where n.booking_id=b.id
      and b.room_id=key_id and n.sent_at is null and n.recipient<>b.owner_id
      and not(n.recipient=any(managers));
    insert into mr_private.notifications(booking_id,version,recipient,message)
      select b.id,b.version,m.userid,format('预约待审批 · %s · %s %s–%s',label,
        to_char(b.start_at,'YYYY-MM-DD'),to_char(b.start_at,'HH24:MI'),to_char(b.end_at,'HH24:MI'))
      from mr_private.bookings b cross join unnest(managers) m(userid)
      where b.room_id=key_id and b.status='pending' and b.start_at>cutoff and m.userid<>b.owner_id
      on conflict(booking_id,version,recipient) do nothing;
  end if;

  select jsonb_object_agg(k,jsonb_build_object('before',before_fields->k,'after',v)) into delta
    from jsonb_each(after_fields) f(k,v) where (before_fields->k) is distinct from v;
  insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
    values(p_actor,split_part(op,'.',1)||case when expected=0 then '.create' else '.update' end,
      key_id,label,new_version,delta);
  return jsonb_build_object('id',key_id,'version',new_version);
exception when unique_violation then
  raise sqlstate 'PT409' using message='记录编号或地点名称已被占用，请刷新后重试';
end;
$$;

revoke all on all functions in schema mr_private from public,anon,authenticated,service_role;
revoke all on mr_private.admins,mr_private.sites,mr_private.admin_audit from public,anon,authenticated,service_role;
revoke all on function public.mr_bootstrap(text),public.mr_mutate(text,text,jsonb),
  public.mr_admin_snapshot(text),public.mr_admin_mutate(text,jsonb) from public,anon,authenticated;
grant execute on function public.mr_bootstrap(text),public.mr_mutate(text,text,jsonb),
  public.mr_admin_snapshot(text),public.mr_admin_mutate(text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
