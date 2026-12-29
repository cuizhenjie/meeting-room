-- 仅在完成 001–014 的隔离测试库执行。包括模拟的 Auth 数据，结束后全部回滚。
begin;
set local plpgsql.check_asserts=on;
insert into mr_private.members(userid,display_name) values
  ('account-root','开户超管'),('account-editor','成员管理员');
insert into mr_private.admins(userid,is_super_admin,menu_keys) values
  ('account-root',true,'{}'),('account-editor',false,'{members}');

do $$
declare
  fn constant text:='public.mr_create_member_account(text,text,text,text)';
  root_id constant text:='account-root';
  email_address constant text:='new-member@example.test';
  account_id uuid:=gen_random_uuid();
  target text:=account_id::text;
  session_id uuid:=gen_random_uuid();
  other_id uuid:=gen_random_uuid();
  saved jsonb;
  attempt text;
begin
  assert has_function_privilege('service_role',fn,'execute');
  assert not has_function_privilege('anon',fn,'execute');
  assert not has_function_privilege('authenticated',fn,'execute');
  begin
    perform public.mr_create_member_account(null,null,null,null);
    raise exception '空参预检应在写入前拒绝';
  exception when sqlstate 'PT403' then null; end;

  insert into auth.users(id,email) values(account_id,email_address);
  begin
    perform public.mr_create_member_account('account-editor',target,'成员',email_address);
    raise exception '成员菜单权限不能用于开户';
  exception when sqlstate 'PT403' then null; end;

  -- 每次失败都应撤销成员、编号和审计写入，已在 Auth 建立的账号原样保留。
  foreach attempt in array array['wrong-email','ambiguous-email','legacy','banned','retired'] loop
    begin
      if attempt='ambiguous-email' then
        insert into auth.users(id,email) values(other_id,upper(email_address));
      elsif attempt='legacy' then
        update auth.users set raw_app_meta_data='{"wecom_userid":"account-editor"}' where id=account_id;
      elsif attempt='banned' then
        update auth.users set banned_until=now()+interval '1 hour' where id=account_id;
      elsif attempt='retired' then
        insert into mr_private.audit_actors(userid,retired) values(target,true);
      end if;
      perform public.mr_create_member_account(root_id,target,'不应保留',
        case when attempt='wrong-email' then 'wrong@example.test' else email_address end);
      raise exception '错误接受无效账号 %',attempt;
    exception when sqlstate 'PT409' then null; end;
    assert not exists(select from mr_private.members where userid=target);
    assert not exists(select from mr_private.audit_actors where userid=target);
    assert not exists(select from mr_private.admin_audit where target_id=target);
    assert exists(select from auth.users where id=account_id and email=email_address);
  end loop;

  saved:=public.mr_create_member_account(root_id,target,'普通成员',upper(email_address));
  assert saved=jsonb_build_object('id',target,'version',1);
  assert not exists(select from mr_private.admins where userid=target);
  insert into auth.sessions(id,user_id) values(session_id,account_id);
  assert public.mr_password_session(account_id,session_id)=to_jsonb(target);
  assert public.mr_bootstrap(target)#>'{user,isAdmin}'='false'::jsonb;
  begin
    perform public.mr_admin_dashboard(target,null);
    raise exception '普通成员获得了后台访问权';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.mr_create_member_account(root_id,target,'重复开户',email_address);
    raise exception '重复开户覆盖了已有成员';
  exception when sqlstate 'PT409' then null; end;
  assert exists(select from mr_private.members where userid=target and display_name='普通成员' and active and version=1);
  assert (select count(*)=1 from mr_private.admin_audit
    where target_id=target and actor=root_id and action='member.create' and version=1);
end;
$$;
rollback;
