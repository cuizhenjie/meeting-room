-- 邮箱模式：按邮箱自动定位 Supabase Auth 用户，授为首位管理员。
-- 使用前：
--   1) 在 Supabase 控制台 Authentication → Users 创建邮箱密码账号（或见文件末尾的 Admin API 命令）。
--   2) 替换下方两个占位符，在目标工作区 SQL Editor 执行。
begin;
do $$
declare
  admin_email constant text := 'REPLACE_WITH_ADMIN_EMAIL';
  admin_name  constant text := 'REPLACE_WITH_DISPLAY_NAME';
  admin_userid text;
begin
  if admin_email = 'REPLACE_WITH_ADMIN_EMAIL' or admin_name = 'REPLACE_WITH_DISPLAY_NAME'
    or length(btrim(admin_email)) = 0 or length(btrim(admin_name)) = 0 then
    raise exception '请先填写管理员邮箱与显示名';
  end if;

  -- 与应用 lib/password.mjs 的 memberId 规则一致：优先 app_metadata.wecom_userid，否则用 Auth UUID。
  select coalesce(nullif(btrim(u.raw_app_meta_data->>'wecom_userid'), ''), u.id::text)
    into admin_userid
    from auth.users u
   where lower(u.email) = lower(btrim(admin_email))
   limit 1;

  if admin_userid is null then
    raise exception 'Supabase Auth 中不存在邮箱为 % 的账号，请先在 Authentication → Users 创建', admin_email;
  end if;

  insert into mr_private.members(userid, display_name) values(admin_userid, btrim(admin_name))
    on conflict(userid) do nothing;

  if not exists(select 1 from mr_private.members where userid = admin_userid and active) then
    raise exception '该成员已停用，请先确认身份并恢复成员状态';
  end if;

  insert into mr_private.admins(userid) values(admin_userid) on conflict do nothing;

  raise notice '管理员授权完成：%（userid=%）', btrim(admin_name), admin_userid;
end;
$$;
commit;

-- 核对当前管理员（可选）：
-- select a.userid, m.display_name, m.active
--   from mr_private.admins a join mr_private.members m using(userid)
--  order by m.display_name;

-- 撤销某管理员（可选）：
-- delete from mr_private.admins where userid = '<userid>';

-- 备选：用 Admin API 直接创建 Auth 账号（service_role 只在服务端/本地使用，勿外泄）：
-- curl -X POST "$NEXT_PUBLIC_SUPABASE_URL/auth/v1/admin/users" \
--   -H "apikey: $NEXT_PUBLIC_SUPABASE_SERVICE_ROLE" \
--   -H "Authorization: Bearer $NEXT_PUBLIC_SUPABASE_SERVICE_ROLE" \
--   -H "Content-Type: application/json" \
--   -d '{"email":"admin@your-domain.com","password":"自定义密码","email_confirm":true}'
