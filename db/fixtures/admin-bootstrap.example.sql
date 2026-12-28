-- 在同一分支完成 008 后，用 SQL Editor 执行。邮箱模式填写 Auth 用户 UUID 或此前已采用的可信内部编号。
-- 也可改填 admin_email，由脚本按邮箱从 Auth 自动定位成员编号（优先 app_metadata.wecom_userid，否则 Auth UUID）。
-- 纯企微首建时选择 wecom，填入人工核对的成员编号，随后用 wecom-binding.example.sql 登记企业和通讯录 UserID。
-- 首位管理员自动成为超管，后续默认只授予普通管理员。已有多名管理员时，核实目标身份后将
-- promote_existing_admin 改为 true，仅允许提升已启用的既有管理员。重复执行不会降级或增加其他人权限。
-- 提升前须确认账号由本人控制，确认近期密码重置结果并请本人更换临时密码。发起重置后两分钟内禁止提权。
begin;
do $$
declare
  admin_provider constant text := 'email';
  admin_email constant text := '';              -- 可选：填写后按邮箱自动定位成员编号，此时忽略 admin_userid
  admin_userid constant text := 'REPLACE_WITH_MEMBER_ID';
  admin_name constant text := 'REPLACE_WITH_DISPLAY_NAME';
  promote_existing_admin constant boolean := false;
  v_userid text;
begin
  perform pg_advisory_xact_lock(1836216941,3);
  if admin_provider is null or admin_provider not in ('email','wecom') then
    raise exception '请选择 email 或 wecom 作为管理员登录来源';
  end if;
  if admin_email is not null and length(btrim(admin_email))>0 then
    if admin_provider<>'email' then
      raise exception '企微模式请清空 admin_email，并填写已核对的成员编号';
    end if;
    begin
      select coalesce(nullif(btrim(u.raw_app_meta_data->>'wecom_userid'),''),u.id::text)
        into strict v_userid from auth.users u where lower(u.email)=lower(btrim(admin_email));
    exception when no_data_found or too_many_rows then
      raise exception '请确认该邮箱唯一对应本工作区分支的 Auth 账号';
    end;
  else
    v_userid:=admin_userid;
  end if;

  if not promote_existing_admin and (admin_name is null or admin_name='REPLACE_WITH_DISPLAY_NAME'
    or length(btrim(admin_name)) not between 1 and 128) then
    raise exception '请先填写有效的管理员成员标识与显示名';
  end if;
  if v_userid is null or v_userid in ('REPLACE_WITH_MEMBER_ID','REPLACE_WITH_WECOM_USERID')
    or length(v_userid) not between 1 and 128
    or v_userid ~ '[|/[:space:][:cntrl:]]' or strpos(v_userid,chr(92))>0 or lower(v_userid)='@all' then
    raise exception '请先填写有效的管理员成员标识与显示名';
  end if;
  if promote_existing_admin then
    if not exists(select 1 from mr_private.admins where userid=v_userid) then
      raise exception '提升超管仅限已登记的管理员，请先核对成员编号';
    end if;
  else
    insert into mr_private.members(userid,display_name) values(v_userid,btrim(admin_name))
      on conflict(userid) do nothing;
  end if;
  perform mr_private.member_name(v_userid);
  if admin_provider='email' and not exists (
    select 1 from mr_private.password_accounts where userid=v_userid
      and (nullif(btrim(admin_email),'') is null or lower(email)=lower(btrim(admin_email)))
  ) then
    raise exception '请确认该编号唯一对应本工作区分支的已登记邮箱账号';
  end if;
  if promote_existing_admin then
    update mr_private.admins set is_super_admin=true where userid=v_userid;
  else
    insert into mr_private.admins(userid,is_super_admin)
      values(v_userid,not exists(select 1 from mr_private.admins)) on conflict do nothing;
  end if;
end;
$$;
commit;
