-- 管理员在方舟目标分支的 SQL Editor 中执行。本文件需要手工替换两项内容。
-- 邮箱登录使用 Supabase Auth 用户 UUID。绑定了 app_metadata.wecom_userid 的账户和企微登录使用企微 UserID。
begin;
do $$
declare
  admin_userid constant text := 'REPLACE_WITH_MEMBER_ID';
  admin_name constant text := 'REPLACE_WITH_DISPLAY_NAME';
begin
  if admin_userid in ('REPLACE_WITH_MEMBER_ID','REPLACE_WITH_WECOM_USERID') or admin_name='REPLACE_WITH_DISPLAY_NAME'
    or length(btrim(admin_userid))=0 or length(btrim(admin_name))=0 then
    raise exception '请先填写管理员的成员标识与显示名';
  end if;
  insert into mr_private.members(userid,display_name) values(admin_userid,admin_name)
    on conflict(userid) do nothing;
  if not exists(select 1 from mr_private.members where userid=admin_userid and active) then
    raise exception '该成员已停用，请先确认身份并恢复成员状态';
  end if;
  insert into mr_private.admins(userid) values(admin_userid) on conflict do nothing;
end;
$$;
commit;
