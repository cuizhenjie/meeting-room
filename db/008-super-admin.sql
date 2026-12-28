-- 完成 001–007 后执行一次。多人管理的存量工作区由负责人在首位管理员模板中明确指定超管。
begin;
-- 在修改台账前确认当前工作区支持所需的 Auth 字段，执行角色有读取权限。不会返回账号数据。
select id,user_id,not_after from auth.sessions where false;
select id,email,raw_app_meta_data,banned_until,deleted_at from auth.users where false;
select user_id,status from auth.mfa_factors where false;

alter table mr_private.admins add column is_super_admin boolean not null default false;
alter table mr_private.members add column last_password_reset_at timestamptz;

-- 重置密码通过独立的 Auth HTTP 请求执行。记录发起时刻，避免在请求途中把目标升为超管。
-- 首次插入、模板提升和直接 SQL 提升均经过这里。此前的重置结果仍须由工作区负责人核实。
create function mr_private.guard_super_promotion() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare reset_at timestamptz;
begin
  if tg_op='UPDATE' and old.is_super_admin and old.userid=new.userid then return new; end if;
  perform pg_advisory_xact_lock(1836216941,3);
  select last_password_reset_at into reset_at from mr_private.members where userid=new.userid for update;
  if reset_at>clock_timestamp()-interval '2 minutes' then
    raise sqlstate 'PT409' using message='该成员近期发起过密码重置，请在两分钟后核实账号归属及重置结果再提升权限';
  end if;
  return new;
end;
$$;
revoke all on function mr_private.guard_super_promotion() from public,anon,authenticated,service_role;
create trigger mr_super_promotion before insert or update of userid,is_super_admin on mr_private.admins
  for each row when (new.is_super_admin) execute function mr_private.guard_super_promotion();

update mr_private.admins a set is_super_admin=true
  where (select count(*) from mr_private.admins)=1
    and exists (select 1 from mr_private.members m where m.userid=a.userid and m.active);

create function public.mr_require_super(p_actor text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform mr_private.require_admin(p_actor);
  if not exists (select 1 from mr_private.admins where userid=p_actor and is_super_admin) then
    raise sqlstate 'PT403' using message='仅超级管理员可执行此操作';
  end if;
  return 'true'::jsonb;
end;
$$;

-- Auth UUID 和可信旧编号须双向唯一。按 userid 统计允许会话查询下推单个成员条件。
-- 反向用成员主键核查，停用成员仍参与冲突判断。忽略用户可编辑的资料。
create view mr_private.password_accounts as
  select userid,auth_id,email from (
    select m.userid,m.active,u.id as auth_id,u.email,u.raw_app_meta_data->'wecom_userid' as legacy,
      u.banned_until,u.deleted_at,
      count(*) over (partition by m.userid) as account_count
    from auth.users u join mr_private.members m
      on m.userid in (u.id::text,u.raw_app_meta_data->>'wecom_userid')
  ) links
  where active and userid not like '/guest/%' and account_count=1
    and deleted_at is null and (banned_until is null or banned_until<=now())
    and not exists (select 1 from auth.mfa_factors f where f.user_id=links.auth_id and f.status='verified')
    and not exists (select 1 from mr_private.members other
      where other.userid<>links.userid and other.userid in (links.auth_id::text,links.legacy#>>'{}'))
    and nullif(btrim(email),'') is not null
    and (legacy is null or legacy='null'::jsonb or (
      jsonb_typeof(legacy)='string' and length(legacy#>>'{}') between 1 and 128
      and (legacy#>>'{}') !~ '[|/[:space:][:cntrl:]]'
      and strpos(legacy#>>'{}',chr(92))=0 and lower(legacy#>>'{}')<>'@all'
    ));
revoke all on mr_private.password_accounts from public,anon,authenticated,service_role;

-- 登录和后续请求使用同一校验。Auth 撤销会话后，即使本地票据尚未到期也须重新登录。
create function public.mr_password_session(p_auth_id uuid,p_session_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor text;
begin
  select public.mr_password_actor(u.id,u.raw_app_meta_data->>'wecom_userid') #>> '{}'
    into actor from auth.sessions s join auth.users u on u.id=s.user_id
    where s.id=p_session_id and u.id=p_auth_id and (s.not_after is null or s.not_after>now());
  if actor is null or not exists (
    select 1 from mr_private.password_accounts where userid=actor and auth_id=p_auth_id
  ) then
    raise sqlstate 'PT403' using message='登录已失效或账号不可用，请重新登录或联系管理员';
  end if;
  return to_jsonb(actor);
end;
$$;

-- 登录模式由服务端配置传入。常规列表只增加操作资格，不返回预约私密字段。
create function public.mr_admin_dashboard(p_actor text,p_corp text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  snapshot jsonb:=public.mr_admin_snapshot(p_actor);
  elevated boolean:=exists(select 1 from mr_private.admins where userid=p_actor and is_super_admin);
  directory jsonb;
  reservations jsonb;
begin
  snapshot:=jsonb_set(snapshot,'{user,isSuperAdmin}',to_jsonb(elevated))
    ||jsonb_build_object('passwordMode',p_corp is null);
  if not elevated then return snapshot; end if;

  select coalesce(jsonb_agg(x.item||jsonb_build_object(
      'isSuperAdmin',coalesce(a.is_super_admin,false),'email',e.email,
      'canGrant',a.userid is null and (x.item->>'active')::boolean and
        case when p_corp is null then e.auth_id is not null else i.member_id is not null end
    ) order by x.ord),'[]'::jsonb) into directory
    from jsonb_array_elements(snapshot->'members') with ordinality x(item,ord)
    left join mr_private.admins a on a.userid=x.item->>'id'
    left join mr_private.password_accounts e on p_corp is null and e.userid=x.item->>'id'
    left join mr_private.wecom_identities i on i.corp_id=p_corp and i.member_id=x.item->>'id';
  select coalesce(jsonb_agg(x.item||jsonb_build_object(
      'canReview',b.status='pending' and b.owner_id<>p_actor and b.start_at>timezone('Asia/Shanghai',now())
    ) order by x.ord),'[]'::jsonb) into reservations
    from jsonb_array_elements(snapshot->'bookings') with ordinality x(item,ord)
    join mr_private.bookings b on b.id=x.item->>'id';
  return snapshot||jsonb_build_object('members',directory,'bookings',reservations);
end;
$$;

-- 新邮箱账号由服务端先在 Auth 创建，随后在本事务建立成员、普通管理员和操作记录。
-- 已有成员仅授予普通管理员资格，不修改其姓名、密码、启用状态或房间职责。
create function public.mr_grant_admin(p_actor text,p_target text,p_corp text,p_name text,p_email text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  label text;
  revision integer;
  op text:='admin.grant';
begin
  perform public.mr_require_super(p_actor);
  perform pg_advisory_xact_lock(1836216941,3);
  perform public.mr_require_super(p_actor);
  if p_target is null or p_target like '/guest/%' then
    raise sqlstate 'PT403' using message='该成员不能成为管理员';
  end if;
  if p_name is not null then
    if p_corp is not null or length(btrim(p_name)) not between 1 and 128 then
      raise sqlstate 'PT400' using message='仅邮箱模式可新建账号，请填写有效姓名';
    end if;
    if not exists(select 1 from auth.users where id::text=p_target and lower(email)=lower(p_email)) then
      raise sqlstate 'PT409' using message='请核对新建账号的邮箱和成员编号';
    end if;
    insert into mr_private.members(userid,display_name) values(p_target,btrim(p_name))
      returning version into revision;
    op:='admin.create';
  end if;
  label:=mr_private.member_name(p_target);
  if p_corp is null then
    if not exists(select 1 from mr_private.password_accounts
      where userid=p_target and lower(email)=lower(p_email)) then
      raise sqlstate 'PT409' using message='邮箱绑定无效或已变更，请核对后重试';
    end if;
  elsif not exists(select 1 from mr_private.wecom_identities where corp_id=p_corp and member_id=p_target) then
    raise sqlstate 'PT409' using message='请先为该成员绑定本企业的企微账号';
  end if;
  insert into mr_private.admins(userid) values(p_target);
  if p_name is null then
    update mr_private.members set version=version+1 where userid=p_target returning version into revision;
  end if;
  insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
    values(p_actor,op,p_target,label,revision,'{}'::jsonb);
  return jsonb_build_object('id',p_target);
exception when unique_violation then
  raise sqlstate 'PT409' using message='成员已存在或已是管理员，请刷新后核对';
end;
$$;

-- 服务端只传成员编号，Auth 用户标识由数据库解析，不能用“重置”绕过本人旧密码校验。
create function mr_private.resolve_password_target(p_actor text,p_target text,p_action text) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare account jsonb;
begin
  perform public.mr_require_super(p_actor);
  if p_target is null or p_target like '/guest/%' or p_action is null or
    p_action not in ('change','reset') or
    (p_action='change' and p_target<>p_actor) or
    (p_action='reset' and exists(select 1 from mr_private.admins where userid=p_target and is_super_admin)) then
    raise sqlstate 'PT403' using message='不能为该账号执行此密码操作';
  end if;
  perform mr_private.member_name(p_target);
  select jsonb_build_object('authId',auth_id,'email',email) into account
    from mr_private.password_accounts where userid=p_target;
  if account is null then
    raise sqlstate 'PT409' using message='该成员未唯一绑定可用的邮箱密码账号，请先核对登录信息';
  end if;
  return account;
end;
$$;
revoke all on function mr_private.resolve_password_target(text,text,text) from public,anon,authenticated,service_role;

create function public.mr_password_target(p_actor text,p_target text,p_action text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare account jsonb;
begin
  if p_action='reset' then
    perform public.mr_require_super(p_actor);
    perform pg_advisory_xact_lock(1836216941,3);
  end if;
  account:=mr_private.resolve_password_target(p_actor,p_target,p_action);
  if p_action='reset' then
    update mr_private.members set last_password_reset_at=clock_timestamp() where userid=p_target;
  end if;
  return account;
end;
$$;

create function public.mr_record_password_action(p_actor text,p_target text,p_action text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform mr_private.resolve_password_target(p_actor,p_target,p_action);
  insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
    select p_actor,'password.'||p_action,userid,display_name,version,'{}'::jsonb
    from mr_private.members where userid=p_target;
  return 'true'::jsonb;
end;
$$;

revoke all on function public.mr_require_super(text),public.mr_password_session(uuid,uuid),
  public.mr_admin_dashboard(text,text),public.mr_grant_admin(text,text,text,text,text),
  public.mr_password_target(text,text,text),public.mr_record_password_action(text,text,text)
  from public,anon,authenticated;
grant execute on function public.mr_require_super(text),public.mr_password_session(uuid,uuid),
  public.mr_admin_dashboard(text,text),public.mr_grant_admin(text,text,text,text,text),
  public.mr_password_target(text,text,text),public.mr_record_password_action(text,text,text)
  to service_role;
notify pgrst,'reload schema';
commit;
