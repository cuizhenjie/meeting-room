-- 完成 010 后执行一次。菜单只控制管理台，预约端的负责人、超管代审和附件规则保持独立。
begin;

-- 以固定顺序取白名单交集。空数组代表关闭全部普通菜单，NULL 仅供内部取完整列表。
create function mr_private.admin_menu_keys(p_selected text[] default null) returns text[]
language sql immutable set search_path=pg_catalog as $$
  select array(
    select k from unnest(array['overview','sites','rooms','members','bookings','audit'])
      with ordinality t(k,ord)
    where p_selected is null or k=any(p_selected) order by ord
  );
$$;
revoke all on function mr_private.admin_menu_keys(text[]) from public,anon,authenticated,service_role;

-- 已有管理员保留原有权限。随后新授权的普通管理员只读总览和预约台账。
alter table mr_private.admins
  add column menu_keys text[] not null default mr_private.admin_menu_keys(),
  add column menu_version integer not null default 1 check(menu_version>0),
  add constraint mr_admin_menu_keys_valid check(menu_keys=mr_private.admin_menu_keys(menu_keys));
alter table mr_private.admins alter column menu_keys set default array['overview','bookings'];

create or replace function public.mr_bootstrap(p_actor text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  snapshot jsonb:=mr_private.mr_bootstrap(p_actor);
  rooms jsonb;
  elevated boolean;
  menus text[];
begin
  select coalesce(jsonb_agg(x.item||jsonb_build_object('active',r.active) order by x.ord),'[]')
    into rooms from jsonb_array_elements(snapshot->'rooms') with ordinality x(item,ord)
    join mr_private.rooms r on r.id=x.item->>'id';
  select is_super_admin,case when is_super_admin then mr_private.admin_menu_keys() else menu_keys end
    into elevated,menus from mr_private.admins where userid=p_actor;
  return snapshot||jsonb_build_object('rooms',rooms,'user',(snapshot->'user')||jsonb_build_object(
    'isAdmin',elevated is not null,'isSuperAdmin',coalesce(elevated,false))||
    case when elevated is not null then jsonb_build_object('menuKeys',menus) else '{}'::jsonb end);
end;
$$;

-- 008 的 dashboard 先读该快照，再仅为超管补充账号和代审字段。两个公开入口共用一次裁剪。
create or replace function public.mr_admin_snapshot(p_actor text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  snapshot jsonb:=mr_private.mr_admin_snapshot(p_actor);
  elevated boolean;
  menus text[];
  sites jsonb:='[]';
  rooms jsonb:='[]';
  members jsonb:='[]';
  audit jsonb:='[]';
begin
  select is_super_admin,case when is_super_admin then mr_private.admin_menu_keys() else menu_keys end
    into strict elevated,menus from mr_private.admins where userid=p_actor;

  if 'sites'=any(menus) then
    sites:=snapshot->'sites';
  elsif menus && array['rooms','bookings'] then
    select coalesce(jsonb_agg(jsonb_build_object('id',item->'id','name',item->'name') order by ord),'[]')
      into sites from jsonb_array_elements(snapshot->'sites') with ordinality x(item,ord);
  end if;
  if 'rooms'=any(menus) then
    rooms:=snapshot->'rooms';
  elsif 'bookings'=any(menus) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',item->'id','name',item->'name','siteId',item->'siteId','site',item->'site') order by ord),'[]')
      into rooms from jsonb_array_elements(snapshot->'rooms') with ordinality x(item,ord);
  end if;
  if 'members'=any(menus) then
    select coalesce(jsonb_agg(x.item||case when elevated and a.userid is not null then
        jsonb_build_object('menuKeys',case when a.is_super_admin then mr_private.admin_menu_keys() else a.menu_keys end,
          'menuVersion',a.menu_version)
        else '{}'::jsonb end order by x.ord),'[]')
      into members from jsonb_array_elements(snapshot->'members') with ordinality x(item,ord)
      left join mr_private.admins a on a.userid=x.item->>'id'
      where x.item->>'id'<>'/guest/system';
  elsif 'rooms'=any(menus) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',item->'id','name',item->'name','active',true) order by ord),'[]')
      into members from jsonb_array_elements(snapshot->'members') with ordinality x(item,ord)
      where item->>'id'<>'/guest/system' and (item->>'active')::boolean;
  end if;
  if 'audit'=any(menus) then
    -- 负责人交接记录同样不能向没有会议室权限的人返回负责人清单。
    select coalesce(jsonb_agg(case when 'rooms'=any(menus) then item
      else item #- '{changes,managerIds}' end order by ord),'[]')
      into audit from jsonb_array_elements(snapshot->'audit') with ordinality x(item,ord);
  end if;
  return jsonb_build_object(
    'user',(snapshot->'user')||jsonb_build_object('menuKeys',menus,'isSuperAdmin',elevated),
    'sites',sites,'rooms',rooms,'members',members,'audit',audit,
    'bookings',case when 'bookings'=any(menus) then snapshot->'bookings' else '[]'::jsonb end);
end;
$$;

-- 原台账写入函数移入私有 schema。004 的 with_channel 仍调用下面的公共入口。
alter function public.mr_admin_mutate(text,jsonb) set schema mr_private;
revoke all on function mr_private.mr_admin_mutate(text,jsonb) from public,anon,authenticated,service_role;
create function public.mr_admin_mutate(p_actor text,p_payload jsonb) returns jsonb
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
  return mr_private.mr_admin_mutate(p_actor,p_payload);
end;
$$;

create function public.mr_set_admin_menus(p_actor text,p_target text,p_version integer,p_menus jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  label text;
  revision integer;
  previous text[];
  requested text[];
begin
  perform public.mr_require_super(p_actor);
  if p_version is null or p_version<1 or jsonb_typeof(p_menus) is distinct from 'array' then
    raise sqlstate 'PT400' using message='请提交有效的菜单列表和权限版本';
  end if;
  if jsonb_array_length(p_menus)>cardinality(mr_private.admin_menu_keys()) then
    raise sqlstate 'PT400' using message='菜单列表包含未知或重复项';
  end if;
  requested:=mr_private.admin_menu_keys(array(select jsonb_array_elements_text(p_menus)));
  if cardinality(requested)<>jsonb_array_length(p_menus) then
    raise sqlstate 'PT400' using message='菜单列表包含未知或重复项';
  end if;

  perform pg_advisory_xact_lock(1836216941,3);
  perform public.mr_require_super(p_actor);
  select m.display_name,a.menu_version,a.menu_keys into label,revision,previous
    from mr_private.admins a join mr_private.members m using(userid)
    where a.userid=p_target and a.userid<>p_actor and not a.is_super_admin and m.active
    for update of a;
  if not found then
    raise sqlstate 'PT403' using message='仅可配置其他已启用的普通管理员';
  end if;
  if revision<>p_version then
    raise sqlstate 'PT409' using message='菜单权限已被其他管理员更新，请刷新后重试';
  end if;
  if previous<>requested then
    update mr_private.admins set menu_keys=requested,menu_version=menu_version+1
      where userid=p_target returning menu_version into revision;
    insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
      values(p_actor,'admin.menus',p_target,label,revision,
        jsonb_build_object('menuKeys',jsonb_build_object('before',previous,'after',requested)));
  end if;
  return jsonb_build_object('id',p_target,'menuKeys',requested,'menuVersion',revision);
end;
$$;

revoke all on function public.mr_admin_mutate(text,jsonb),public.mr_set_admin_menus(text,text,integer,jsonb)
  from public,anon,authenticated;
grant execute on function public.mr_admin_mutate(text,jsonb),public.mr_set_admin_menus(text,text,integer,jsonb)
  to service_role;
notify pgrst,'reload schema';
commit;
