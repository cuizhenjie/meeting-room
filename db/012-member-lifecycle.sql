-- 在 011 后执行一次。停用可恢复，删除须另行预览并确认。
begin;

-- 仅超管可解除自己或其他超管发起的停用。成员重新授权时旧的菜单编辑版本必须失效。
alter table mr_private.members
  add column disabled_by_super boolean not null default false,
  add column last_menu_version integer not null default 0 check(last_menu_version>=0);

create function mr_private.start_menu_version() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare last_version integer;
begin
  select last_menu_version into last_version from mr_private.members where userid=new.userid;
  if new.menu_version<=last_version then new.menu_version:=last_version+1; end if;
  return new;
end;
$$;
create trigger mr_start_menu_version before insert on mr_private.admins
  for each row execute function mr_private.start_menu_version();

-- 保留 011 的台账白名单与事务锁，防止普通管理员通过 member.save 重新启用受保护成员。
create or replace function public.mr_admin_mutate(p_actor text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  required_menu text:=case p_payload->>'action'
    when 'site.save' then 'sites' when 'room.save' then 'rooms' when 'member.save' then 'members' end;
begin
  perform mr_private.require_admin(p_actor);
  perform pg_advisory_xact_lock(1836216941,3);
  perform mr_private.require_admin(p_actor);
  if required_menu is null then
    raise sqlstate 'PT400' using message='未知管理操作';
  end if;
  if not exists(select 1 from mr_private.admins
    where userid=p_actor and (is_super_admin or required_menu=any(menu_keys))) then
    raise sqlstate 'PT403' using message='没有该菜单的操作权限，请刷新后重试';
  end if;
  if required_menu='members' and p_payload->'active'='true'::jsonb and exists (
    select 1 from mr_private.members where userid=btrim(p_payload->>'id') and disabled_by_super
  ) then
    perform public.mr_require_super(p_actor);
    -- 原台账函数对姓名、编号和版本的任何拒绝都会回滚本次标记清除。
    update mr_private.members set disabled_by_super=false where userid=btrim(p_payload->>'id');
  end if;
  return mr_private.mr_admin_mutate(p_actor,p_payload);
end;
$$;

-- 锁内重新确认操作者、目标角色和成员版本。普通成员没有对应的管理员行。
create function mr_private.lock_member_action(p_actor text,p_target text,p_version integer,p_action text)
returns table (label text,enabled boolean,menu_revision integer)
language plpgsql set search_path=pg_catalog as $$
declare
  revision integer;
  elevated boolean;
begin
  perform public.mr_require_super(p_actor);
  perform pg_advisory_xact_lock(1836216941,3);
  perform public.mr_require_super(p_actor);
  select m.display_name,m.active,m.version into label,enabled,revision
    from mr_private.members m where m.userid=p_target and m.userid<>p_actor
      and m.userid not like '/guest/%' for update;
  if not found then
    raise sqlstate 'PT403' using message='只能操作其他普通成员或场地管理员';
  end if;
  select a.is_super_admin,a.menu_version into elevated,menu_revision
    from mr_private.admins a where a.userid=p_target for update;
  if elevated then
    raise sqlstate 'PT403' using message='不能停用或删除超级管理员';
  end if;
  if revision is distinct from p_version then
    raise sqlstate 'PT409' using message='记录已存在或已被其他管理员更新，请刷新后重试';
  end if;
  case p_action
    when 'member.disable' then
      if not enabled then raise sqlstate 'PT409' using message='该成员已停用，请刷新列表'; end if;
    when 'member.delete' then
      if enabled or menu_revision is not null then
        raise sqlstate 'PT403' using message='只能删除已停用的普通成员';
      end if;
    when 'admin.delete' then
      if menu_revision is null then raise sqlstate 'PT403' using message='只能删除其他普通管理员'; end if;
    else raise sqlstate 'PT400' using message='未知成员操作';
  end case;
  return next;
end;
$$;

-- 复用 010 的交接规则。仅可选择当前登录方式下能独立审批的启用成员。
create function mr_private.member_handover_plan(p_actor text,p_target text,p_corp text)
returns table (rooms jsonb,transfers integer,needs_replacement boolean,replacements text[])
language plpgsql stable set search_path=pg_catalog as $$
declare eligible text[];
begin
  replacements:='{}';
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
  return next;
end;
$$;

create function mr_private.check_member_replacement(p_needed boolean,p_candidates text[],p_replacement text)
returns void language plpgsql immutable set search_path=pg_catalog as $$
begin
  if p_needed then
    if p_replacement is null or not p_replacement=any(p_candidates) then
      raise sqlstate 'PT400' using message='您的待审预约需要另一位能登录的负责人';
    end if;
  elsif p_replacement is not null then
    raise sqlstate 'PT400' using message='当前无需指定接替人';
  end if;
end;
$$;

create function public.mr_disable_member(p_actor text,p_target text,p_version integer,p_corp text,
  p_name text,p_replacement text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  target record;
  plan record;
  label text;
  revision integer;
  delta jsonb;
begin
  select * into strict target from mr_private.lock_member_action(p_actor,p_target,p_version,'member.disable');
  label:=coalesce(btrim(p_name),target.label);
  if p_name is not null and (length(label) not between 1 and 128 or label ~ '[[:cntrl:]]') then
    raise sqlstate 'PT400' using message='请输入不超过 128 个字符的成员姓名';
  end if;
  select * into strict plan from mr_private.member_handover_plan(p_actor,p_target,p_corp);
  if plan.needs_replacement and p_replacement is null then
    return jsonb_build_object('ok',false,'requiresReplacement',true,'replacementIds',plan.replacements);
  end if;
  perform mr_private.check_member_replacement(plan.needs_replacement,plan.replacements,p_replacement);
  perform mr_private.apply_admin_handover(p_actor,p_target,p_corp,plan.rooms,p_replacement);

  -- 仅清理不再负责的待发审批通知。保留本人的所有预约、附件、办理结果和身份绑定。
  delete from mr_private.notifications n using mr_private.bookings b
    where n.booking_id=b.id and n.recipient=p_target and b.owner_id<>p_target and n.sent_at is null;
  delete from mr_private.admins where userid=p_target;
  update mr_private.members set display_name=label,active=false,disabled_by_super=true,
    last_menu_version=coalesce(target.menu_revision,last_menu_version),version=version+1
    where userid=p_target returning version into revision;

  delta:=jsonb_build_object('active',jsonb_build_object('before',true,'after',false));
  if target.menu_revision is not null then
    delta:=delta||jsonb_build_object('isAdmin',jsonb_build_object('before',true,'after',false));
  end if;
  if target.label<>label then
    delta:=delta||jsonb_build_object('name',jsonb_build_object('before',target.label,'after',label));
  end if;
  insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
    values(p_actor,'member.disable',p_target,label,revision,delta);
  return jsonb_build_object('ok',true,'id',p_target,'version',revision,
    'revoked',target.menu_revision is not null,'transferCount',plan.transfers,
    'bookingCount',(select count(*) from mr_private.bookings where owner_id=p_target));
end;
$$;

-- 登录视图只认启用成员。为停用成员单独核对 008/010 的 UUID、旧编号、账号状态及清理保护。
-- 同一查询计算全部候选的指纹和可清理的唯一账号，避免读取两次 Auth 得到不同的绑定。
create function mr_private.member_delete_account(p_target text,p_corp text)
returns table (accounts jsonb,auth_id uuid,login_email text)
language sql stable set search_path=pg_catalog as $$
  with links as materialized (
    select u.id,u.email,u.raw_app_meta_data->'wecom_userid' as legacy,u.deleted_at,u.banned_until
      from auth.users u where p_target in (u.id::text,u.raw_app_meta_data->>'wecom_userid')
  ), fingerprints as (
    select coalesce(jsonb_agg(mr_private.auth_stamp(id,email,legacy#>>'{}') order by id),'[]') as stamps
      from links
  )
  select f.stamps,l.id,l.email from fingerprints f left join links l on
    p_corp is null and jsonb_array_length(f.stamps)=1
    and l.deleted_at is null and (l.banned_until is null or l.banned_until<=now())
    and nullif(btrim(l.email),'') is not null
    and (l.legacy is null or l.legacy='null'::jsonb or (
      jsonb_typeof(l.legacy)='string' and length(l.legacy#>>'{}') between 1 and 128
      and (l.legacy#>>'{}') !~ '[|/[:space:][:cntrl:]]'
      and strpos(l.legacy#>>'{}',chr(92))=0 and lower(l.legacy#>>'{}')<>'@all'
    ))
    and not exists(select 1 from auth.mfa_factors a where a.user_id=l.id and a.status='verified')
    and not exists(select 1 from mr_private.members m
      where m.userid<>p_target and m.userid in (l.id::text,l.legacy#>>'{}'))
    and not exists(select 1 from mr_private.audit_actors a
      where a.retired and a.userid in (l.id::text,l.legacy#>>'{}'))
    and not exists(select 1 from mr_private.admin_cleanup q where q.kind='auth' and q.object_key=l.id::text);
$$;

-- 删除共用同一套预览、确认和清理流程。两个公开入口各自指定操作，确认凭据不能跨入口使用。
create function mr_private.delete_member(p_actor text,p_target text,p_version integer,p_corp text,
  p_confirm boolean,p_stamp text,p_replacement text,p_action text) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare
  target record;
  rooms jsonb;
  bindings jsonb;
  accounts jsonb;
  reservations jsonb;
  files jsonb;
  auth_id uuid;
  login_email text;
  retained boolean;
  needs_replacement boolean;
  replacements text[];
  transfers integer;
  stamp text;
  batch uuid:=gen_random_uuid();
begin
  select * into strict target from mr_private.lock_member_action(p_actor,p_target,p_version,p_action);
  if p_confirm is null or (not p_confirm and (p_stamp is not null or p_replacement is not null)) then
    raise sqlstate 'PT400' using message='请先预览删除影响，再明确确认';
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
  select * into strict accounts,auth_id,login_email from mr_private.member_delete_account(p_target,p_corp);
  retained:=auth_id is null and jsonb_array_length(accounts)>0;
  select * into strict rooms,transfers,needs_replacement,replacements
    from mr_private.member_handover_plan(p_actor,p_target,p_corp);
  stamp:=encode(sha256(convert_to(jsonb_build_array(p_action,p_actor,p_target,p_corp,p_version,target.label,
    target.enabled,bindings,auth_id,accounts,reservations,files,rooms,replacements)::text,'UTF8')),'hex');
  if not p_confirm then
    return jsonb_build_object('stamp',stamp,'impact',jsonb_build_object(
      'bookingCount',jsonb_array_length(reservations),'attachmentCount',jsonb_array_length(files),
      'roomCount',jsonb_array_length(rooms),'transferCount',transfers,'bindingCount',jsonb_array_length(bindings),
      'requiresReplacement',needs_replacement,'replacementIds',replacements,'email',login_email,'authRetained',retained));
  end if;
  if p_stamp is distinct from stamp then
    raise sqlstate 'PT409' using message='成员或关联数据已变更，请重新核对删除范围';
  end if;
  perform mr_private.check_member_replacement(needs_replacement,replacements,p_replacement);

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
    values(p_actor,p_action,p_target,target.label,p_version+1,'{}');
  return jsonb_build_object('ok',true,'batchId',batch,'authRetained',retained);
end;
$$;

create or replace function public.mr_delete_admin(p_actor text,p_target text,p_version integer,p_corp text,
  p_confirm boolean,p_stamp text,p_replacement text) returns jsonb
language sql security definer set search_path=pg_catalog as $$
  select mr_private.delete_member(p_actor,p_target,p_version,p_corp,p_confirm,p_stamp,p_replacement,'admin.delete');
$$;
create function public.mr_delete_disabled_member(p_actor text,p_target text,p_version integer,p_corp text,
  p_confirm boolean,p_stamp text,p_replacement text) returns jsonb
language sql security definer set search_path=pg_catalog as $$
  select mr_private.delete_member(p_actor,p_target,p_version,p_corp,p_confirm,p_stamp,p_replacement,'member.delete');
$$;

revoke all on function mr_private.start_menu_version(),mr_private.lock_member_action(text,text,integer,text),
  mr_private.member_handover_plan(text,text,text),mr_private.check_member_replacement(boolean,text[],text),
  mr_private.member_delete_account(text,text),mr_private.delete_member(text,text,integer,text,boolean,text,text,text)
  from public,anon,authenticated,service_role;
revoke all on function public.mr_disable_member(text,text,integer,text,text,text),
  public.mr_delete_disabled_member(text,text,integer,text,boolean,text,text),
  public.mr_delete_admin(text,text,integer,text,boolean,text,text) from public,anon,authenticated;
grant execute on function public.mr_disable_member(text,text,integer,text,text,text),
  public.mr_delete_disabled_member(text,text,integer,text,boolean,text,text),
  public.mr_delete_admin(text,text,integer,text,boolean,text,text) to service_role;
notify pgrst,'reload schema';
commit;
