-- 在 012 之后执行一次。普通成员可直接预览删除，管理员须先单独撤权。
begin;

-- 延续停用和删除共用的锁顺序。预览与确认均在锁内核对最新的账号角色与版本。
create or replace function mr_private.lock_member_action(p_actor text,p_target text,p_version integer,p_action text)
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
      if menu_revision is not null then raise sqlstate 'PT403' using message='只能删除普通成员'; end if;
    when 'admin.delete' then
      if menu_revision is null then raise sqlstate 'PT403' using message='只能删除其他普通管理员'; end if;
    else raise sqlstate 'PT400' using message='未知成员操作';
  end case;
  return next;
end;
$$;

-- 沿用 012 的确认戳、负责人交接、审计和外部清理队列。预览不改变启用状态。
create function public.mr_delete_member(p_actor text,p_target text,p_version integer,p_corp text,
  p_confirm boolean,p_stamp text,p_replacement text) returns jsonb
language sql security definer set search_path=pg_catalog as $$
  select mr_private.delete_member(p_actor,p_target,p_version,p_corp,p_confirm,p_stamp,p_replacement,'member.delete');
$$;
revoke all on function public.mr_delete_member(text,text,integer,text,boolean,text,text) from public,anon,authenticated;
grant execute on function public.mr_delete_member(text,text,integer,text,boolean,text,text) to service_role;

-- 旧版调用者仍只能删除已停用成员。锁持有至事务结束，状态检查和删除之间不能重新启用。
create or replace function public.mr_delete_disabled_member(p_actor text,p_target text,p_version integer,p_corp text,
  p_confirm boolean,p_stamp text,p_replacement text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare is_active boolean;
begin
  select enabled into strict is_active from mr_private.lock_member_action(p_actor,p_target,p_version,'member.delete');
  if is_active then
    raise sqlstate 'PT403' using message='只能删除已停用的普通成员';
  end if;
  return public.mr_delete_member(p_actor,p_target,p_version,p_corp,p_confirm,p_stamp,p_replacement);
end;
$$;

-- 先应用菜单裁剪，仅为超管补充本人标记和当前审核资格。预约列表不披露申请人编号。
create or replace function public.mr_admin_dashboard(p_actor text,p_corp text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  snapshot jsonb:=public.mr_admin_snapshot(p_actor);
  directory jsonb;
  reservations jsonb;
begin
  snapshot:=snapshot||jsonb_build_object('passwordMode',p_corp is null);
  if snapshot#>'{user,isSuperAdmin}' is distinct from 'true'::jsonb then return snapshot; end if;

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
      'isOwn',b.owner_id=p_actor,
      'canReview',b.status='pending' and b.owner_id<>p_actor
        and b.start_at>timezone('Asia/Shanghai',statement_timestamp())
    ) order by x.ord),'[]'::jsonb) into reservations
    from jsonb_array_elements(snapshot->'bookings') with ordinality x(item,ord)
    join mr_private.bookings b on b.id=x.item->>'id';
  return snapshot||jsonb_build_object('members',directory,'bookings',reservations);
end;
$$;

notify pgrst,'reload schema';
commit;
