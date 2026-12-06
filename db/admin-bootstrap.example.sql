-- 管理员在方舟目标分支的 SQL Editor 中执行。本文件需要手工替换两项内容。
-- 第一个管理员通过企业微信自建应用授权取得身份，请同步配置应用可见范围。
begin;
do $$
declare
  admin_userid constant text := 'REPLACE_WITH_WECOM_USERID';
  admin_name constant text := 'REPLACE_WITH_DISPLAY_NAME';
begin
  if admin_userid='REPLACE_WITH_WECOM_USERID' or admin_name='REPLACE_WITH_DISPLAY_NAME'
    or length(btrim(admin_userid))=0 or length(btrim(admin_name))=0 then
    raise exception '请先填写真正的企微 UserID 与成员显示名';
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
