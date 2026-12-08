-- 在 004 身份与通知迁移之后执行一次。访客不占用企业成员目录中的可分配身份。
begin;

-- 已有同名成员时让主键冲突终止迁移，避免把历史成员用作访客主体。
insert into mr_private.members(userid,display_name) values ('/guest/system','访客预约');
alter table mr_private.room_managers add constraint mr_guest_cannot_manage
  check (userid <> '/guest/system');
alter table mr_private.admins add constraint mr_guest_cannot_administer
  check (userid <> '/guest/system');

-- 系统主体仅用于复用外键、审计和状态机，在管理端的成员/负责人选择器中隐藏。
alter function public.mr_admin_snapshot(text) set schema mr_private;
revoke all on function mr_private.mr_admin_snapshot(text) from public, anon, authenticated, service_role;
create function public.mr_admin_snapshot(p_actor text) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  with snap as materialized (select mr_private.mr_admin_snapshot(p_actor) as data)
  select jsonb_set(data,'{members}',coalesce((
    select jsonb_agg(x.item order by x.ord)
    from jsonb_array_elements(data->'members') with ordinality x(item,ord)
    where x.item->>'id' <> '/guest/system'
  ),'[]'::jsonb)) from snap;
$$;

-- 001 已检查类型及长度。新增时补充制表符、换行和全角空格等空白检测，
-- 保留历史预约，旧记录可以继续审批或取消。
create function mr_private.require_contact() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare
  whitespace constant text := E' \t\n\r\f' || chr(11) ||
    U&'\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
begin
  new.contact_name := btrim(new.contact_name,whitespace);
  new.contact_info := btrim(new.contact_info,whitespace);
  if new.contact_name = '' or new.contact_info = '' then
    raise sqlstate 'PT400' using message='请填写预约人姓名和联系方式';
  end if;
  return new;
end;
$$;
create trigger mr_booking_contact before insert or update of contact_name,contact_info on mr_private.bookings
  for each row execute function mr_private.require_contact();

create function mr_private.require_guest(p_guest text) returns void
language plpgsql immutable set search_path=pg_catalog as $$
begin
  if p_guest is null or p_guest !~ '^[a-f0-9]{64}$' then
    raise sqlstate 'PT403' using message='访客凭证无效';
  end if;
end;
$$;

-- request_id 的格式是“服务端从访客票据推导的摘要.UUID”。此列不出现在任何页面投影内。
create function public.mr_guest_mutate(p_guest text,p_id text,p_payload jsonb,p_wecom_corp text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform mr_private.require_guest(p_guest);
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise sqlstate 'PT400' using message='预约表单无效';
  end if;
  if p_id is null then
    if (p_payload-array['roomId','date','start','end','purpose','needs','contactName','contactInfo','people','requestId']) <> '{}'::jsonb
      or jsonb_typeof(p_payload->'requestId') is distinct from 'string'
      or (p_payload->>'requestId') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
      raise sqlstate 'PT400' using message='预约表单包含无效字段或请求编号';
    end if;
    p_payload := jsonb_set(p_payload,'{requestId}',to_jsonb(p_guest || '.' || lower(p_payload->>'requestId')));
  else
    if not exists(select 1 from mr_private.bookings where id=p_id and owner_id='/guest/system'
        and split_part(request_id,'.',1)=p_guest) then
      raise sqlstate 'PT403' using message='仅能办理本浏览器提交的访客预约';
    end if;
    if coalesce(p_payload->>'action','') not in ('accept','decline','cancel')
      or (p_payload-array['action','version','note']) <> '{}'::jsonb then
      raise sqlstate 'PT403' using message='访客仅可确认改期或取消本人的预约';
    end if;
  end if;
  return public.mr_mutate_with_channel('/guest/system',p_id,p_payload,p_wecom_corp);
end;
$$;

create function public.mr_guest_bootstrap(p_guest text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare snapshot jsonb;
begin
  perform mr_private.require_guest(p_guest);
  with mine as (
    select b.* from mr_private.bookings b where b.owner_id='/guest/system' and split_part(b.request_id,'.',1)=p_guest
  ), rooms as (
    select r.* from mr_private.rooms r where r.active or exists (select 1 from mine b where b.room_id=r.id)
  ), entries as (
    select b.start_at as sort_at,jsonb_build_object(
      'id',b.id,'roomId',b.room_id,'date',to_char(b.start_at,'YYYY-MM-DD'),
      'start',to_char(b.start_at,'HH24:MI'),'end',to_char(b.end_at,'HH24:MI'),'status',b.status,
      'ownerId','guest-self','ownerName',b.contact_name,'contactName',b.contact_name,'contactInfo',b.contact_info,
      'purpose',b.purpose,'needs',b.needs,'people',b.people,'note',b.note,'version',b.version
    ) || case when b.status='proposed' then jsonb_build_object('proposal',jsonb_build_object(
      'date',to_char(b.proposed_start,'YYYY-MM-DD'),'start',to_char(b.proposed_start,'HH24:MI'),
      'end',to_char(b.proposed_end,'HH24:MI')
    )) else '{}'::jsonb end as item from mine b
    union all
    select t.t0,jsonb_build_object(
      'id','busy:' || b.room_id || ':' || to_char(t.t0,'YYYYMMDDHH24MI'),'roomId',b.room_id,
      'date',to_char(t.t0,'YYYY-MM-DD'),'start',to_char(t.t0,'HH24:MI'),'end',to_char(t.t1,'HH24:MI'),'status','busy'
    ) from mr_private.bookings b join rooms r on r.id=b.room_id and r.active
    cross join lateral (select coalesce(b.proposed_start,b.start_at) t0,coalesce(b.proposed_end,b.end_at) t1) t
    where b.status in ('pending','approved','proposed') and t.t1 > timezone('Asia/Shanghai',now())
      and not exists(select 1 from mine g where g.id=b.id)
  )
  select jsonb_build_object(
    'user',jsonb_build_object('id','guest-self','name','访客','isGuest',true,'isAdmin',false),
    'rooms',coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'name',r.name,'site',r.site,'location',r.location,'capacity',r.capacity,'equipment',r.equipment,
      'active',r.active,'managerIds','[]'::jsonb,'managerNames','[]'::jsonb,'hasReviewer',exists(
        select 1 from mr_private.room_managers rm join mr_private.members m on m.userid=rm.userid and m.active
        where rm.room_id=r.id
      )) order by r.site,r.location,r.name,r.id) from rooms r),'[]'::jsonb),
    'bookings',coalesce((select jsonb_agg(item order by sort_at,item->>'id') from entries),'[]'::jsonb)
  ) into snapshot;
  return snapshot;
end;
$$;

revoke all on function mr_private.require_contact(),mr_private.require_guest(text)
  from public, anon, authenticated, service_role;
revoke all on function public.mr_guest_bootstrap(text),public.mr_guest_mutate(text,text,jsonb,text),public.mr_admin_snapshot(text)
  from public, anon, authenticated;
grant execute on function public.mr_guest_bootstrap(text),public.mr_guest_mutate(text,text,jsonb,text),public.mr_admin_snapshot(text)
  to service_role;
notify pgrst,'reload schema';
commit;
