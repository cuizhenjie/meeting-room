-- 在目标 Supabase 项目的 SQL Editor 中执行一次。首次执行全部成功后再配置试点成员和房间。
begin;
create schema mr_private;
revoke all on schema mr_private from public, anon, authenticated, service_role;

create table mr_private.members (
  userid text primary key check (length(btrim(userid)) > 0),
  display_name text not null check (length(btrim(display_name)) > 0),
  active boolean not null default true
);
create table mr_private.rooms (
  id text primary key,
  name text not null,
  site text not null,
  location text not null,
  capacity integer not null check (capacity > 0),
  equipment text[] not null default '{}'
);
create table mr_private.room_managers (
  room_id text not null references mr_private.rooms,
  userid text not null references mr_private.members,
  primary key (room_id, userid)
);
create table mr_private.bookings (
  id text primary key default gen_random_uuid()::text,
  room_id text not null references mr_private.rooms,
  owner_id text not null references mr_private.members,
  request_id text not null,
  original_payload jsonb not null,
  start_at timestamp not null,
  end_at timestamp not null,
  proposed_start timestamp,
  proposed_end timestamp,
  purpose text not null,
  people integer not null check (people > 0),
  needs text not null,
  contact_name text not null,
  contact_info text not null,
  status text not null default 'pending'
    check (status in ('pending','approved','proposed','rejected','cancelled')),
  note text not null default '',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id,request_id),
  check (end_at > start_at),
  check ((status = 'proposed') = (proposed_start is not null)),
  check ((proposed_end is null) = (proposed_start is null)),
  check (proposed_end > proposed_start)
);

-- 业务统一使用北京时间，无需依赖实例的默认时区。每个已占用的半小时只能归属一张预约单。
create table mr_private.slots (
  room_id text not null references mr_private.rooms,
  slot_at timestamp not null,
  booking_id text not null references mr_private.bookings on delete cascade,
  primary key (room_id,slot_at)
);
create index mr_slots_booking_idx on mr_private.slots (booking_id);

create table mr_private.audit (
  id bigint generated always as identity primary key,
  booking_id text not null references mr_private.bookings,
  actor text not null references mr_private.members,
  action text not null,
  status text not null,
  version integer not null,
  note text not null,
  effective_start timestamp not null,
  effective_end timestamp not null,
  created_at timestamptz not null default now()
);
create table mr_private.notifications (
  id text primary key default gen_random_uuid()::text,
  booking_id text not null references mr_private.bookings,
  version integer not null,
  recipient text not null references mr_private.members,
  message text not null,
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  lease_token text,
  lease_until timestamptz,
  sent_at timestamptz,
  last_error text,
  unique (booking_id,version,recipient)
);
create index mr_notifications_ready_idx on mr_private.notifications (available_at) where sent_at is null;

create function mr_private.refresh_slots() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  held_start timestamp := coalesce(new.proposed_start,new.start_at);
  held_end timestamp := coalesce(new.proposed_end,new.end_at);
begin
  delete from mr_private.slots where booking_id = new.id;
  if new.status in ('pending','approved','proposed') then
    insert into mr_private.slots(room_id,slot_at,booking_id)
      select new.room_id,s,new.id from generate_series(held_start,held_end - interval '30 minutes',interval '30 minutes') s
      order by s;
  end if;
  return new;
exception when unique_violation then
  raise sqlstate 'PT409' using message = '所选会议室时段已被占用，请刷新日历后重选';
end;
$$;
create trigger mr_booking_hold after insert or update of start_at,end_at,proposed_start,proposed_end,status,room_id
on mr_private.bookings for each row execute function mr_private.refresh_slots();

create function mr_private.member_name(p_actor text) returns text
language plpgsql stable set search_path = pg_catalog as $$
declare member_name text;
begin
  select m.display_name into member_name from mr_private.members m where m.userid=p_actor and m.active;
  if not found then raise sqlstate 'PT403' using message='此账号尚未加入预约试点或已停用'; end if;
  return member_name;
end;
$$;

create function mr_private.parse_slot(p jsonb, out begin_at timestamp, out finish_at timestamp)
language plpgsql set search_path = pg_catalog as $$
declare
  booking_date date;
  begins time;
  ends time;
begin
  if coalesce(p->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(p->>'start','') !~ '^([01][0-9]|2[0-3]):(00|30)$'
     or coalesce(p->>'end','') !~ '^([01][0-9]|2[0-3]):(00|30)$' then
    raise sqlstate 'PT400' using message='预约须提供有效日期和整点或半点的起止时间';
  end if;
  begin
    booking_date := (p->>'date')::date;
    begins := (p->>'start')::time;
    ends := (p->>'end')::time;
  exception when datetime_field_overflow or invalid_datetime_format then
    raise sqlstate 'PT400' using message='预约日期无效';
  end;
  begin_at := booking_date + begins;
  finish_at := booking_date + ends;
  if begins < time '08:00' or ends > time '20:00' or ends <= begins then
    raise sqlstate 'PT400' using message='预约时段须在同日 08:00 至 20:00，结束时间应晚于开始时间';
  end if;
  if begin_at <= timezone('Asia/Shanghai',clock_timestamp()) then
    raise sqlstate 'PT400' using message='请选择尚未开始的时段';
  end if;
end;
$$;

create function public.mr_bootstrap(p_actor text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  actor_name text := mr_private.member_name(p_actor);
  room_list jsonb;
  booking_list jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'name',r.name,'site',r.site,'location',r.location,'capacity',r.capacity,
    'equipment',r.equipment,'managerIds',coalesce(man.ids,'[]'::jsonb),'managerNames',coalesce(man.names,'[]'::jsonb)
  ) order by r.site,r.location,r.name,r.id),'[]') into room_list
  from mr_private.rooms r
  left join lateral (
    select jsonb_agg(m.userid order by m.userid) as ids,jsonb_agg(m.display_name order by m.userid) as names
    from mr_private.room_managers rm join mr_private.members m on m.userid=rm.userid and m.active
    where rm.room_id=r.id
  ) man on true;

  with visible as (
    select b.*, (b.owner_id=p_actor or exists (
      select 1 from mr_private.room_managers rm where rm.room_id=b.room_id and rm.userid=p_actor
    )) as show_details from mr_private.bookings b
  ), entries as (
    select b.*,m.display_name,
      case when b.show_details then b.start_at else coalesce(b.proposed_start,b.start_at) end as view_start,
      case when b.show_details then b.end_at else coalesce(b.proposed_end,b.end_at) end as view_end
    from visible b join mr_private.members m on m.userid=b.owner_id
    where b.show_details or b.status in ('pending','approved','proposed')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'roomId',room_id,'date',to_char(view_start,'YYYY-MM-DD'),
    'start',to_char(view_start,'HH24:MI'),'end',to_char(view_end,'HH24:MI'),'status',status
  ) || case when show_details then jsonb_build_object(
    'ownerId',owner_id,'ownerName',display_name,'purpose',purpose,'people',people,'needs',needs,
    'contactName',contact_name,'contactInfo',contact_info,'note',note,'version',version
  ) || case when status='proposed' then jsonb_build_object('proposal',jsonb_build_object(
    'date',to_char(proposed_start,'YYYY-MM-DD'),'start',to_char(proposed_start,'HH24:MI'),
    'end',to_char(proposed_end,'HH24:MI')
  )) else '{}'::jsonb end else '{}'::jsonb end order by view_start,id),'[]')
    into booking_list from entries;
  return jsonb_build_object('user',jsonb_build_object('id',p_actor,'name',actor_name),'rooms',room_list,'bookings',booking_list);
end;
$$;

create function public.mr_mutate(p_actor text,p_id text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  b mr_private.bookings%rowtype;
  r mr_private.rooms%rowtype;
  previous mr_private.bookings%rowtype;
  t0 timestamp;
  t1 timestamp;
  num_people integer;
  request_key text;
  act text;
  is_manager boolean;
  memo text := btrim(coalesce(p_payload->>'note',''));
  label text;
begin
  perform mr_private.member_name(p_actor);
  if p_payload is null or jsonb_typeof(p_payload)<>'object' then
    raise sqlstate 'PT400' using message='申请内容须为对象';
  end if;
  if p_payload ? 'note' and jsonb_typeof(p_payload->'note')<>'string' then
    raise sqlstate 'PT400' using message='处理意见须为文本';
  end if;
  if length(memo)>1000 then raise sqlstate 'PT400' using message='处理意见请控制在 1000 字以内'; end if;

  if p_id is null then
    act := 'create';
    request_key := btrim(coalesce(p_payload->>'requestId',''));
    if length(request_key) not between 1 and 128 then
      raise sqlstate 'PT400' using message='请求标识无效';
    end if;
    -- 同一成员的重试在此串行；表的唯一键提供第二层约束。
    perform pg_advisory_xact_lock(hashtext(p_actor),hashtext(request_key));
    select * into previous from mr_private.bookings where owner_id=p_actor and request_id=request_key;
    if found then
      if previous.original_payload <> p_payload then
        raise sqlstate 'PT409' using message='相同请求标识已用于另一份申请';
      end if;
      return jsonb_build_object('id',previous.id,'status',previous.status,'version',previous.version);
    end if;
    select * into r from mr_private.rooms where id=p_payload->>'roomId' for share;
    if not found then raise sqlstate 'PT404' using message='未找到会议室'; end if;
    if not exists (
      select 1 from mr_private.room_managers rm join mr_private.members m on m.userid=rm.userid and m.active
      where rm.room_id=r.id and rm.userid<>p_actor
    ) then raise sqlstate 'PT409' using message='该会议室缺少可处理此申请的负责人，请联系管理员'; end if;
    select begin_at,finish_at into t0,t1 from mr_private.parse_slot(p_payload);
    if coalesce(p_payload->>'people','') !~ '^[1-9][0-9]{0,8}$' then
      raise sqlstate 'PT400' using message='参会人数须为正整数';
    end if;
    num_people := (p_payload->>'people')::integer;
    if num_people>r.capacity then raise sqlstate 'PT400' using message='参会人数超过该会议室容量'; end if;
    if exists (select 1 from unnest(array['purpose','needs','contactName','contactInfo']) k
       where jsonb_typeof(p_payload->k) is distinct from 'string')
       or length(btrim(coalesce(p_payload->>'purpose',''))) not between 1 and 500
       or length(btrim(coalesce(p_payload->>'needs',''))) not between 1 and 1000
       or length(btrim(coalesce(p_payload->>'contactName',''))) not between 1 and 100
       or length(btrim(coalesce(p_payload->>'contactInfo',''))) not between 1 and 200 then
      raise sqlstate 'PT400' using message='请填写事由、需求、联系人姓名和联系方式；无特殊需求可填“无”';
    end if;
    insert into mr_private.bookings(room_id,owner_id,request_id,original_payload,start_at,end_at,purpose,people,
      needs,contact_name,contact_info)
    values(r.id,p_actor,request_key,p_payload,t0,t1,btrim(p_payload->>'purpose'),num_people,
      btrim(p_payload->>'needs'),btrim(p_payload->>'contactName'),btrim(p_payload->>'contactInfo'))
    returning * into b;
  else
    select * into b from mr_private.bookings where id=p_id for update;
    if not found then raise sqlstate 'PT404' using message='未找到预约'; end if;
    select * into r from mr_private.rooms where id=b.room_id;
    is_manager := exists (select 1 from mr_private.room_managers where room_id=b.room_id and userid=p_actor);
    act := p_payload->>'action';
    if act is null or act not in ('approve','reject','propose','accept','decline','cancel') then
      raise sqlstate 'PT400' using message='未知操作';
    end if;
    if act in ('approve','reject','propose') and (not is_manager or b.owner_id=p_actor) then
      raise sqlstate 'PT403' using message='仅该会议室的其他负责人可处理审批';
    elsif act in ('accept','decline','cancel') and b.owner_id<>p_actor then
      raise sqlstate 'PT403' using message='仅申请人可确认改期或取消预约';
    end if;
    if coalesce(p_payload->>'version','') !~ '^[1-9][0-9]{0,8}$' then
      raise sqlstate 'PT400' using message='请刷新后携带有效预约版本';
    end if;
    if b.version<>(p_payload->>'version')::integer then
      raise sqlstate 'PT409' using message='预约已更新，请刷新后重试';
    end if;
    if (act in ('approve','reject','propose') and b.status<>'pending')
       or (act in ('accept','decline') and b.status<>'proposed')
       or (act='cancel' and b.status not in ('pending','approved','proposed')) then
      raise sqlstate 'PT409' using message='当前状态不支持该操作';
    end if;
    if coalesce(b.proposed_start,b.start_at)<=timezone('Asia/Shanghai',clock_timestamp()) then
      raise sqlstate 'PT409' using message='预约时段已经开始';
    end if;
    if act in ('reject','propose') and memo='' then raise sqlstate 'PT400' using message='请填写驳回或调整时段的原因'; end if;
    -- 保留原占用时段，以便拒绝改期或撤销协商后仍能记录正确的释放时段。
    t0:=coalesce(b.proposed_start,b.start_at); t1:=coalesce(b.proposed_end,b.end_at);
    case act
      when 'approve' then b.status := 'approved';
      when 'reject' then b.status := 'rejected';
      when 'cancel' then b.status := 'cancelled';
      when 'decline' then b.status := 'cancelled';
      when 'propose' then
        select begin_at,finish_at into t0,t1 from mr_private.parse_slot(p_payload);
        if (t0,t1)=(b.start_at,b.end_at) then
          raise sqlstate 'PT400' using message='建议时段和原申请相同';
        end if;
        b.proposed_start:=t0; b.proposed_end:=t1; b.status:='proposed';
      when 'accept' then
        b.start_at:=b.proposed_start; b.end_at:=b.proposed_end; b.status:='approved';
    end case;
    if b.status='cancelled' then b.start_at:=t0; b.end_at:=t1; end if;
    if b.status<>'proposed' then b.proposed_start:=null; b.proposed_end:=null; end if;
    update mr_private.bookings set start_at=b.start_at,end_at=b.end_at,proposed_start=b.proposed_start,
      proposed_end=b.proposed_end,status=b.status,note=memo,version=version+1,updated_at=now()
    where id=b.id returning * into b;
  end if;

  if act not in ('decline','cancel') then
    t0:=coalesce(b.proposed_start,b.start_at); t1:=coalesce(b.proposed_end,b.end_at);
  end if;
  insert into mr_private.audit(booking_id,actor,action,status,version,note,effective_start,effective_end)
    values(b.id,p_actor,act,b.status,b.version,memo,t0,t1);

  label := case act when 'create' then '预约待审批' when 'approve' then '预约已通过' when 'reject' then '预约已驳回'
    when 'propose' then '负责人建议改期，请确认' when 'accept' then '申请人已确认改期'
    when 'decline' then '申请人已拒绝改期，预约已取消' when 'cancel' then '预约已取消' end;
  -- 申请人动作通知该房间的负责人；负责人动作通知申请人。
  insert into mr_private.notifications(booking_id,version,recipient,message)
    select b.id,b.version,m.userid,format('%s · %s · %s %s–%s',label,r.name,to_char(t0,'YYYY-MM-DD'),
      to_char(t0,'HH24:MI'),to_char(t1,'HH24:MI'))
    from mr_private.members m where m.active and m.userid<>p_actor and (
      (act in ('approve','reject','propose') and m.userid=b.owner_id) or
      (act in ('create','accept','decline','cancel') and exists (
        select 1 from mr_private.room_managers rm where rm.room_id=b.room_id and rm.userid=m.userid
      ))
    );
  return jsonb_build_object('id',b.id,'status',b.status,'version',b.version);
end;
$$;

create function public.mr_claim_notifications(p_limit integer) returns jsonb
language sql volatile security definer set search_path = pg_catalog as $$
  with ready as (
    select n.id from mr_private.notifications n join mr_private.members m on m.userid=n.recipient and m.active
    where n.sent_at is null and n.available_at<=clock_timestamp()
      and (n.lease_until is null or n.lease_until<=clock_timestamp())
    order by n.available_at,n.id limit greatest(0,least(coalesce(p_limit,0),100))
    for update of n skip locked
  ), claimed as (
    update mr_private.notifications n set lease_token=gen_random_uuid()::text,
      lease_until=clock_timestamp()+interval '5 minutes',attempts=n.attempts+1
    from ready where ready.id=n.id returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'token',lease_token,'recipient',recipient,
    'bookingId',booking_id,'text',message) order by available_at,id),'[]') from claimed;
$$;
create function public.mr_finish_notification(p_id text,p_token text,p_error text) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update mr_private.notifications set
    sent_at=case when p_error is null then clock_timestamp() end,
    last_error=left(p_error,500),
    available_at=case when p_error is null then available_at
      else clock_timestamp()+make_interval(secs => least(3600,30*(1<<least(attempts-1,7)))) end,
    lease_until=null,lease_token=null
  where id=p_id and lease_token=p_token and sent_at is null and lease_until>clock_timestamp();
  return jsonb_build_object('ok',found);
end;
$$;

-- RPC 仅通过服务端使用 service_role 调用。每次从可信会话取 p_actor。
revoke all on all functions in schema mr_private from public,anon,authenticated,service_role;
revoke all on all tables in schema mr_private from public,anon,authenticated,service_role;
revoke all on function public.mr_bootstrap(text),public.mr_mutate(text,text,jsonb),
  public.mr_claim_notifications(integer),public.mr_finish_notification(text,text,text) from public,anon,authenticated;
grant execute on function public.mr_bootstrap(text),public.mr_mutate(text,text,jsonb),
  public.mr_claim_notifications(integer),public.mr_finish_notification(text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
