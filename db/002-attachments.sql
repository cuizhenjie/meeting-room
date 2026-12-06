-- 在启用 Storage 的同一 Supabase Workspace，先执行 001 预约迁移，再执行本增量一次。
begin;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('meeting-attachments','meeting-attachments',false,4194304,
        array['image/png','image/jpeg','application/pdf'])
on conflict(id) do nothing;

do $$
begin
  if not exists (
    select 1 from storage.buckets where id='meeting-attachments' and public is false
      and file_size_limit=4194304 and allowed_mime_types @> array['image/png','image/jpeg','application/pdf']
      and allowed_mime_types <@ array['image/png','image/jpeg','application/pdf']
  ) then raise exception '已存在的 meeting-attachments 存储桶配置不同，请先核对私有属性、4 MiB 大小及允许类型后重试'; end if;
end;
$$;

-- 保留 Workspace 已有其他桶的策略。此专用桶只允许服务端以 service_role 读写。
create policy mr_private_attachment_objects on storage.objects
as restrictive for all to anon, authenticated
using (bucket_id <> 'meeting-attachments') with check (bucket_id <> 'meeting-attachments');

create table mr_private.attachments (
  id uuid primary key default gen_random_uuid(),
  booking_id text not null references mr_private.bookings,
  request_id uuid not null,
  file_name text not null check (length(file_name) between 1 and 180),
  mime text not null check (mime in ('image/png','image/jpeg','application/pdf')),
  byte_size integer not null check (byte_size between 1 and 4194304),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  state text not null default 'staged' check (state in ('staged','ready','deleting')),
  touched_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default now(),
  unique(booking_id,request_id)
);
create index mr_staged_attachment_age on mr_private.attachments(touched_at) where state<>'ready';
revoke all on mr_private.attachments from public,anon,authenticated,service_role;

create function mr_private.attachment_json(a mr_private.attachments) returns jsonb
language sql immutable set search_path=pg_catalog as $$
  select jsonb_build_object('id',a.id,'name',a.file_name,'mime',a.mime,'size',a.byte_size);
$$;

create function public.mr_attachment_read(p_actor text,p_booking text,p_attachment text default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  result jsonb;
begin
  perform mr_private.member_name(p_actor);
  if not exists (
    select 1 from mr_private.bookings b where b.id=p_booking and
    (b.owner_id=p_actor or exists (select 1 from mr_private.room_managers m
       where m.room_id=b.room_id and m.userid=p_actor))
  ) then raise sqlstate 'PT403' using message='仅申请人和本会议室负责人可查看附件'; end if;
  if p_attachment is null then
    select jsonb_build_object('attachments',coalesce(jsonb_agg(mr_private.attachment_json(a)
        order by a.created_at,a.id),'[]'::jsonb)) into result
    from mr_private.attachments a where a.booking_id=p_booking and a.state='ready';
  else
    select mr_private.attachment_json(a) || jsonb_build_object('key',a.booking_id||'/'||a.id)
    into result from mr_private.attachments a
    where a.booking_id=p_booking and a.id::text=p_attachment and a.state='ready';
    if result is null then raise sqlstate 'PT404' using message='附件不存在或尚未上传完成'; end if;
  end if;
  return result;
end;
$$;

create function public.mr_attachment_reserve(p_actor text,p_booking text,p_request text,
  p_name text,p_mime text,p_size integer,p_sha text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  b mr_private.bookings%rowtype;
  a mr_private.attachments%rowtype;
begin
  perform mr_private.member_name(p_actor);
  select * into b from mr_private.bookings where id=p_booking for update;
  if not found or b.owner_id<>p_actor then
    raise sqlstate 'PT403' using message='仅申请人可上传本次预约的附件';
  end if;
  if p_request is null or p_request !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or p_name is null or length(btrim(p_name)) not between 1 and 180
    or p_name ~ '[[:cntrl:]/]' or strpos(p_name,chr(92))>0
    or p_mime is null or p_mime not in ('image/png','image/jpeg','application/pdf')
    or p_size is null or p_size not between 1 and 4194304
    or p_sha is null or p_sha !~ '^[0-9a-f]{64}$' then
    raise sqlstate 'PT400' using message='附件信息不合法';
  end if;
  select * into a from mr_private.attachments where booking_id=p_booking and request_id=p_request::uuid for update;
  if a.id is not null then
    if (a.file_name,a.mime,a.byte_size,a.sha256) is distinct from (p_name,p_mime,p_size,p_sha) then
      raise sqlstate 'PT409' using message='上传编号已关联其他文件，请重新选择文件';
    end if;
    -- 若上次已成功，仅回放结果。申请随后进入审批也无需再传文件。
    if a.state='ready' then return mr_private.attachment_json(a)||'{"ready":true}'::jsonb; end if;
    if a.state='deleting' then raise sqlstate 'PT409' using message='暂存附件正在回收，请稍后重试'; end if;
  end if;
  if b.status<>'pending' or b.start_at<=timezone('Asia/Shanghai',clock_timestamp()) then
    raise sqlstate 'PT409' using message='仅能为尚未开始、待审批的预约上传附件';
  end if;
  if (select count(*) from mr_private.attachments x where x.booking_id=p_booking
     and x.id is distinct from a.id and (x.state='ready' or
        (x.state='staged' and x.touched_at>clock_timestamp()-interval '10 minutes'))) >= 5 then
    raise sqlstate 'PT409' using message='每单最多五个附件，上传中的文件也占用名额';
  end if;
  if a.id is null then
    insert into mr_private.attachments(booking_id,request_id,file_name,mime,byte_size,sha256)
    values(p_booking,p_request::uuid,p_name,p_mime,p_size,p_sha) returning * into a;
  else
    update mr_private.attachments set touched_at=clock_timestamp() where id=a.id;
  end if;
  return mr_private.attachment_json(a)||jsonb_build_object('ready',false,'key',p_booking||'/'||a.id);
end;
$$;

create function public.mr_attachment_commit(p_actor text,p_booking text,p_attachment text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  b mr_private.bookings%rowtype;
  a mr_private.attachments%rowtype;
begin
  perform mr_private.member_name(p_actor);
  -- 与预约通过、取消、改期的状态事务串行。两阶段之间发生状态变化时不发布附件。
  select * into b from mr_private.bookings where id=p_booking for update;
  if not found or b.owner_id<>p_actor then raise sqlstate 'PT403' using message='仅申请人可确认上传'; end if;
  select * into a from mr_private.attachments where booking_id=p_booking and id::text=p_attachment for update;
  if not found then raise sqlstate 'PT404' using message='上传记录不存在'; end if;
  if a.state='ready' then return mr_private.attachment_json(a); end if;
  if b.status<>'pending' or b.start_at<=timezone('Asia/Shanghai',clock_timestamp()) then
    raise sqlstate 'PT409' using message='预约已变更，本次附件未加入预约'; end if;
  if a.state<>'staged' or a.touched_at<=clock_timestamp()-interval '10 minutes' then
    raise sqlstate 'PT409' using message='上传确认已过期，请重试'; end if;
  update mr_private.attachments set state='ready',touched_at=clock_timestamp() where id=a.id;
  return mr_private.attachment_json(a);
end;
$$;

-- 回收任务采用独立对象编号。回收中的记录禁止重传；若进程退出，之后可重新领取删除。
create function public.mr_attachment_cleanup_claim(p_limit integer) returns jsonb
language sql volatile security definer set search_path=pg_catalog as $$
  with stale as (
    select id from mr_private.attachments where
        (state='staged' and touched_at<clock_timestamp()-interval '24 hours') or
        (state='deleting' and touched_at<clock_timestamp()-interval '10 minutes')
    order by touched_at limit least(greatest(coalesce(p_limit,0),0),50)
    for update skip locked
  ), claimed as (
    update mr_private.attachments a set state='deleting',touched_at=clock_timestamp()
    from stale where a.id=stale.id returning a.id,a.booking_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'key',booking_id||'/'||id)),'[]'::jsonb) from claimed;
$$;

create function public.mr_attachment_cleanup_done(p_attachment text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  delete from mr_private.attachments where id::text=p_attachment and state='deleting';
  return jsonb_build_object('ok',found);
end;
$$;

revoke all on function mr_private.attachment_json(mr_private.attachments) from public,anon,authenticated,service_role;
revoke all on function public.mr_attachment_read(text,text,text),public.mr_attachment_reserve(text,text,text,text,text,integer,text),
  public.mr_attachment_commit(text,text,text),public.mr_attachment_cleanup_claim(integer),
  public.mr_attachment_cleanup_done(text) from public,anon,authenticated;
grant execute on function public.mr_attachment_read(text,text,text),public.mr_attachment_reserve(text,text,text,text,text,integer,text),
  public.mr_attachment_commit(text,text,text),public.mr_attachment_cleanup_claim(integer),
  public.mr_attachment_cleanup_done(text) to service_role;
notify pgrst,'reload schema';
commit;
