-- 在同一分支完成 004 后，用 SQL Editor 执行。邮箱模式填写 Auth 用户 UUID 或此前已采用的可信内部编号。
-- 纯企微首建时选择 wecom，填入人工核对的成员编号，随后用 wecom-binding.example.sql 登记企业和通讯录 UserID。
begin;
do $$
declare
  admin_provider constant text := 'email';
  admin_userid constant text := 'REPLACE_WITH_MEMBER_ID';
  admin_name constant text := 'REPLACE_WITH_DISPLAY_NAME';
  auth_id uuid;
  legacy_id text;
begin
  if admin_userid in ('REPLACE_WITH_MEMBER_ID','REPLACE_WITH_WECOM_USERID') or admin_name='REPLACE_WITH_DISPLAY_NAME'
    or length(admin_userid) not between 1 and 128 or length(btrim(admin_name))=0
    or admin_userid ~ '[|/[:space:][:cntrl:]]' or strpos(admin_userid,chr(92))>0 or lower(admin_userid)='@all' then
    raise exception '请先填写有效的管理员成员标识与显示名';
  end if;
  if admin_provider='email' then
    begin
      select u.id,u.raw_app_meta_data->>'wecom_userid' into strict auth_id,legacy_id from auth.users u
        where nullif(btrim(u.email),'') is not null and
          (u.id::text=admin_userid or u.raw_app_meta_data->>'wecom_userid'=admin_userid);
    exception when no_data_found or too_many_rows then
      raise exception '请确认该编号唯一对应本工作区分支的已登记邮箱账号';
    end;
    -- 已有旧企微主键时误填 Auth UUID 不应创建一个空白管理员成员。
    if legacy_id is not null and legacy_id<>admin_userid and exists(
      select 1 from mr_private.members where userid=legacy_id
    ) then
      raise exception '该邮箱已有其他内部成员编号，请核对原有绑定';
    end if;
  elsif admin_provider<>'wecom' then
    raise exception '请选择 email 或 wecom 作为管理员登录来源';
  end if;

  insert into mr_private.members(userid,display_name) values(admin_userid,admin_name)
    on conflict(userid) do nothing;
  perform mr_private.member_name(admin_userid);
  if admin_provider='email' and public.mr_password_actor(auth_id,legacy_id)<>to_jsonb(admin_userid) then
    raise exception '登录后对应的成员与待授权管理员不一致';
  end if;
  insert into mr_private.admins(userid) values(admin_userid) on conflict do nothing;
end;
$$;
commit;
