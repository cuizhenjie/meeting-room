-- 完成 009 后执行一次。删除须由超管逐次预览和确认，外部对象由服务端按任务清理。
begin;

-- 审批和管理记录引用永久编号，成员离开后保留既有操作的归属。
-- 禁止复用已删除编号，以免企微旧会话在重新绑定同一身份后恢复。
create table mr_private.audit_actors (
  userid text primary key,
  retired boolean not null default false
);
insert into mr_private.audit_actors(userid) select userid from mr_private.members;
alter table mr_private.audit drop constraint audit_actor_fkey,
  add foreign key(actor) references mr_private.audit_actors;
alter table mr_private.admin_audit drop constraint admin_audit_actor_fkey,
  add foreign key(actor) references mr_private.audit_actors;

create table mr_private.admin_cleanup (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  kind text not null check (kind in ('auth','attachment')),
  object_key text not null,
  auth_stamp text,
  claimed boolean not null default false,
  available_at timestamptz not null default clock_timestamp(),
  unique(kind,object_key)
);
create index mr_admin_cleanup_due on mr_private.admin_cleanup(available_at);
create index mr_admin_cleanup_batch on mr_private.admin_cleanup(batch_id);
revoke all on mr_private.audit_actors,mr_private.admin_cleanup from public,anon,authenticated,service_role;

-- 同一请求在 staged 期间重试会再次写入同一对象。先提交成功的那次不能证明其他上传已结束。
alter table mr_private.attachments add column upload_retried boolean not null default false;
update mr_private.attachments set upload_retried=true
  where state='staged' or (state='ready' and touched_at>clock_timestamp()-interval '10 minutes');
create function mr_private.mark_upload_retry() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  new.upload_retried:=true;
  return new;
end;
$$;
create trigger mr_upload_retry before update of touched_at on mr_private.attachments
  for each row when (old.state='staged' and new.state='staged') execute function mr_private.mark_upload_retry();

create function mr_private.register_audit_actor() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  insert into mr_private.audit_actors(userid) values(new.userid) on conflict do nothing;
  if exists(select 1 from mr_private.audit_actors where userid=new.userid and retired)
    or exists(select 1 from mr_private.admin_cleanup where kind='auth' and object_key=new.userid) then
    raise sqlstate 'PT409' using message='该成员编号已注销或正在清理，请使用新编号';
  end if;
  return new;
end;
$$;
create trigger mr_register_audit_actor before insert or update of userid on mr_private.members
  for each row execute function mr_private.register_audit_actor();

-- 历史邮箱的 UUID 和旧编号若曾对应不同成员，删除其中一个不能解除另一个的登录冲突。
alter view mr_private.password_accounts rename to current_password_accounts;
create view mr_private.password_accounts as
  select a.* from mr_private.current_password_accounts a join auth.users u on u.id=a.auth_id
  where not exists(select 1 from mr_private.audit_actors x
    where x.retired and x.userid in (u.id::text,u.raw_app_meta_data->>'wecom_userid'))
  and not exists(select 1 from mr_private.admin_cleanup q where q.kind='auth' and q.object_key=u.id::text);
revoke all on mr_private.password_accounts from public,anon,authenticated,service_role;

-- 保留 003 的台账投影，仅在操作者已删除时使用历史编号兜底，避免内连接过滤整条日志。
create or replace function mr_private.mr_admin_snapshot(p_actor text) returns jsonb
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
      'id',l.id,'actor',l.actor,'actorName',coalesce(m.display_name,'已删除管理员（'||l.actor||'）'),'action',l.action,'targetId',l.target_id,
      'targetName',l.target_name,'createdAt',l.created_at,'version',l.version,'changes',l.changes) order by l.id desc)
      from (select * from mr_private.admin_audit order by id desc limit 100) l
      left join mr_private.members m on m.userid=l.actor),'[]'::jsonb)
  );
end;
$$;

-- 队列只用原始 UUID / 精确对象路径。延迟重试前再次校验邮箱和可信旧编号，防止误删已改绑账户。
create function mr_private.auth_stamp(p_id uuid,p_email text,p_legacy text) returns text
language sql immutable set search_path=pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(p_id,p_email,p_legacy)::text,'UTF8')),'hex');
$$;
create function public.mr_admin_cleanup_claim(p_batch uuid) returns jsonb
language sql volatile security definer set search_path=pg_catalog as $$
  with ready as (
    select q.id from mr_private.admin_cleanup q
    where (p_batch is null or q.batch_id=p_batch) and q.available_at<=clock_timestamp()
      and (q.kind='attachment' or not exists(
        select 1 from auth.users u where u.id::text=q.object_key
          and (q.auth_stamp is distinct from mr_private.auth_stamp(u.id,u.email,u.raw_app_meta_data->>'wecom_userid')
            or u.deleted_at is not null or u.banned_until>now()
            or exists(select 1 from auth.mfa_factors f where f.user_id=u.id and f.status='verified')
            or exists(select 1 from mr_private.members m
              where m.userid in (u.id::text,u.raw_app_meta_data->>'wecom_userid')))
      ))
    order by q.available_at,q.id limit 50 for update skip locked
  ), claimed as (
    update mr_private.admin_cleanup q set id=gen_random_uuid(),claimed=true,available_at=clock_timestamp()+interval '2 minutes'
    from ready where q.id=ready.id returning q.id,q.kind,q.object_key
  )
  select jsonb_build_object(
    'jobs',coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'key',object_key)),'[]'::jsonb),
    'pending',(select count(*) from mr_private.admin_cleanup where p_batch is null or batch_id=p_batch))
  from claimed;
$$;

-- 每次领取都会更换任务编号，超时的旧进程不能确认新租约。
create function public.mr_admin_cleanup_done(p_ids jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  delete from mr_private.admin_cleanup where claimed and available_at>clock_timestamp()
    and id in (select value::uuid from jsonb_array_elements_text(p_ids));
  return 'true'::jsonb;
end;
$$;

-- 保留所有已启用的负责人，只有当前登录方式可用的人才计入独立审批人。
create function mr_private.admin_handover(p_actor text,p_target text,p_eligible text[]) returns jsonb
language sql stable set search_path=pg_catalog as $$
  with rooms as (
    select r.id,r.version,r.active,
      roster.managers,roster.reviewers,
      array(select distinct b.owner_id from mr_private.bookings b
        where b.room_id=r.id and b.owner_id<>p_target and b.status='pending'
          and b.start_at>timezone('Asia/Shanghai',statement_timestamp()) order by b.owner_id) applicants
    from mr_private.rooms r join mr_private.room_managers d on d.room_id=r.id and d.userid=p_target
    cross join lateral (
      select coalesce(array_agg(m.userid order by m.userid),'{}') managers,
        coalesce(array_agg(m.userid order by m.userid) filter(where m.userid=any(p_eligible)),'{}') reviewers
      from mr_private.room_managers rm join mr_private.members m on m.userid=rm.userid
      where rm.room_id=r.id and rm.userid<>p_target
    ) roster
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'version',version,'managers',managers,'reviewers',reviewers,'applicants',applicants,
    'transfer',active and (cardinality(reviewers)=0 or
      (cardinality(reviewers)=1 and reviewers[1]=any(applicants))),
    'replace',active and p_actor=any(applicants) and (cardinality(reviewers)=0 or reviewers=array[p_actor])
  ) order by id),'[]'::jsonb) from rooms;
$$;

-- 仅交接职责。旧房间可能仍有空位置或旧设备格式，删除管理员不能要求重新录入整张房间表单。
create function mr_private.apply_admin_handover(p_actor text,p_target text,p_corp text,p_rooms jsonb,p_replacement text)
returns void language plpgsql set search_path=pg_catalog as $$
declare
  previous_corp text:=current_setting('meeting_room.wecom_corp',true);
  room jsonb;
  room_key text;
  label text;
  revision integer;
  before_ids jsonb;
  after_ids jsonb;
  added text[];
begin
  perform set_config('meeting_room.wecom_corp',coalesce(p_corp,''),true);
  for room in select value from jsonb_array_elements(p_rooms) loop
    room_key:=room->>'id';
    before_ids:=mr_private.admin_fields('room.save',room_key)->'managerIds';
    added:='{}';
    if (room->>'transfer')::boolean and not ((room->'managers') ? p_actor) then
      added:=array_append(added,p_actor);
    end if;
    if (room->>'replace')::boolean then added:=array_append(added,p_replacement); end if;
    update mr_private.rooms set version=version+1 where id=room_key and version=(room->>'version')::integer
      returning name,version into label,revision;
    if not found then raise sqlstate 'PT409' using message='会议室已变更，请重新确认'; end if;
    delete from mr_private.room_managers where room_id=room_key and userid=p_target;
    insert into mr_private.room_managers(room_id,userid) select room_key,userid from unnest(added) a(userid);
    after_ids:=mr_private.admin_fields('room.save',room_key)->'managerIds';
    insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
      values(p_actor,'room.update',room_key,label,revision,
        jsonb_build_object('managerIds',jsonb_build_object('before',before_ids,'after',after_ids)));
    insert into mr_private.notifications(booking_id,version,recipient,message)
      select b.id,b.version,a.userid,format('预约待审批 · %s · %s %s–%s',label,
        to_char(b.start_at,'YYYY-MM-DD'),to_char(b.start_at,'HH24:MI'),to_char(b.end_at,'HH24:MI'))
      from mr_private.bookings b cross join unnest(added) a(userid)
      where b.room_id=room_key and b.status='pending' and b.start_at>timezone('Asia/Shanghai',clock_timestamp())
        and b.owner_id<>a.userid on conflict(booking_id,version,recipient) do nothing;
  end loop;
  perform set_config('meeting_room.wecom_corp',coalesce(previous_corp,''),true);
end;
$$;

create function public.mr_delete_admin(p_actor text,p_target text,p_version integer,p_corp text,
  p_confirm boolean,p_stamp text,p_replacement text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  target mr_private.members%rowtype;
  rooms jsonb;
  bindings jsonb;
  accounts jsonb;
  reservations jsonb;
  files jsonb;
  auth_id uuid;
  login_email text;
  retained boolean;
  needs_replacement boolean;
  eligible text[];
  replacements text[]:='{}';
  transfers integer;
  stamp text;
  batch uuid:=gen_random_uuid();
begin
  perform public.mr_require_super(p_actor);
  if p_confirm is null or (not p_confirm and (p_stamp is not null or p_replacement is not null)) then
    raise sqlstate 'PT400' using message='请先预览删除影响，再明确确认';
  end if;
  perform pg_advisory_xact_lock(1836216941,3);
  perform public.mr_require_super(p_actor);
  select m.* into target from mr_private.members m join mr_private.admins a using(userid)
    where m.userid=p_target and m.userid<>p_actor and m.userid not like '/guest/%' and not a.is_super_admin
    for update of m,a;
  if not found then
    raise sqlstate 'PT403' using message='只能删除其他普通管理员';
  end if;
  if target.version is distinct from p_version then
    raise sqlstate 'PT409' using message='该管理员已变更，请刷新后重新确认';
  end if;

  -- 上传预留和提交不取台账锁，先按其顺序锁预约再锁附件；外部回收器也只能逐个领取。
  perform 1 from mr_private.bookings where owner_id=p_target order by id for update;
  perform 1 from mr_private.attachments f join mr_private.bookings b on b.id=f.booking_id
    where b.owner_id=p_target order by f.id for update of f;
  select coalesce(jsonb_agg(jsonb_build_array(id,version) order by id),'[]') into reservations
    from mr_private.bookings where owner_id=p_target;
  select coalesce(jsonb_agg(jsonb_build_array(f.booking_id,f.id,f.state,f.upload_retried) order by f.id),'[]') into files
    from mr_private.attachments f join mr_private.bookings b on b.id=f.booking_id where b.owner_id=p_target;
  select coalesce(jsonb_agg(jsonb_build_array(corp_id,wecom_userid) order by corp_id),'[]') into bindings
    from mr_private.wecom_identities where member_id=p_target;
  select coalesce(jsonb_agg(mr_private.auth_stamp(id,email,raw_app_meta_data->>'wecom_userid') order by id),'[]')
    into accounts from auth.users where p_target in (id::text,raw_app_meta_data->>'wecom_userid');
  if p_corp is null then
    select a.auth_id,a.email into auth_id,login_email from mr_private.password_accounts a where a.userid=p_target;
  end if;
  retained:=auth_id is null and jsonb_array_length(accounts)>0;

  select array(
    select m.userid from mr_private.members m
    where m.active and m.userid<>p_target and m.userid not like '/guest/%' and
      case when p_corp is null then exists(select 1 from mr_private.password_accounts a where a.userid=m.userid)
        else exists(select 1 from mr_private.wecom_identities i where i.corp_id=p_corp and i.member_id=m.userid)
      end
    order by m.userid
  ) into eligible;
  rooms:=mr_private.admin_handover(p_actor,p_target,eligible);
  select count(*) filter(where (x->>'transfer')::boolean),coalesce(bool_or((x->>'replace')::boolean),false)
    into transfers,needs_replacement from jsonb_array_elements(rooms) x;
  if transfers>0 and not p_actor=any(eligible) then
    raise sqlstate 'PT409' using message='当前账号的登录绑定已变化，请重新登录后再交接';
  end if;
  if needs_replacement then replacements:=array_remove(eligible,p_actor); end if;
  stamp:=encode(sha256(convert_to(jsonb_build_array(p_actor,p_target,p_corp,p_version,target.display_name,
    target.active,bindings,auth_id,accounts,reservations,files,rooms,replacements)::text,'UTF8')),'hex');
  if not p_confirm then
    return jsonb_build_object('stamp',stamp,'impact',jsonb_build_object(
      'bookingCount',jsonb_array_length(reservations),'attachmentCount',jsonb_array_length(files),
      'roomCount',jsonb_array_length(rooms),'transferCount',transfers,'bindingCount',jsonb_array_length(bindings),
      'requiresReplacement',needs_replacement,'replacementIds',replacements,'email',login_email,'authRetained',retained));
  end if;
  if p_stamp is distinct from stamp then
    raise sqlstate 'PT409' using message='管理员或关联数据已变更，请重新核对删除范围';
  end if;
  if needs_replacement then
    if p_replacement is null or not p_replacement=any(replacements) then
      raise sqlstate 'PT400' using message='您的待审预约需要另一位能登录的负责人';
    end if;
  elsif p_replacement is not null then
    raise sqlstate 'PT400' using message='当前无需指定接替人';
  end if;

  if auth_id is not null then
    insert into mr_private.admin_cleanup(batch_id,kind,object_key,auth_stamp)
      values(batch,'auth',auth_id::text,accounts->>0);
  end if;
  -- 暂存上传可能仍在写出，使用与上传确认相同的十分钟保护期。
  insert into mr_private.admin_cleanup(batch_id,kind,object_key,available_at)
    select batch,'attachment',f.booking_id||'/'||f.id,
      case when f.state='staged' or f.upload_retried then f.touched_at+interval '10 minutes' else clock_timestamp() end
    from mr_private.attachments f join mr_private.bookings b on b.id=f.booking_id where b.owner_id=p_target;
  if auth_id is null and jsonb_array_length(files)=0 then batch:=null; end if;

  delete from mr_private.notifications where recipient=p_target
    or booking_id in (select id from mr_private.bookings where owner_id=p_target);
  delete from mr_private.attachments f using mr_private.bookings b where b.owner_id=p_target and f.booking_id=b.id;
  delete from mr_private.audit a using mr_private.bookings b where b.owner_id=p_target and a.booking_id=b.id;
  delete from mr_private.bookings where owner_id=p_target;

  perform mr_private.apply_admin_handover(p_actor,p_target,p_corp,rooms,p_replacement);
  delete from mr_private.wecom_identities where member_id=p_target;
  delete from mr_private.admins where userid=p_target;
  update mr_private.audit_actors set retired=true where userid=p_target;
  delete from mr_private.members where userid=p_target;
  insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
    values(p_actor,'admin.delete',p_target,target.display_name,target.version+1,'{}');
  return jsonb_build_object('ok',true,'batchId',batch,'authRetained',retained);
end;
$$;

revoke all on function mr_private.auth_stamp(uuid,text,text),mr_private.admin_handover(text,text,text[]),
  mr_private.apply_admin_handover(text,text,text,jsonb,text),mr_private.mark_upload_retry(),
  mr_private.register_audit_actor() from public,anon,authenticated,service_role;
revoke all on function public.mr_delete_admin(text,text,integer,text,boolean,text,text),
  public.mr_admin_cleanup_claim(uuid),public.mr_admin_cleanup_done(jsonb) from public,anon,authenticated;
grant execute on function public.mr_delete_admin(text,text,integer,text,boolean,text,text),
  public.mr_admin_cleanup_claim(uuid),public.mr_admin_cleanup_done(jsonb) to service_role;
notify pgrst,'reload schema';
commit;
