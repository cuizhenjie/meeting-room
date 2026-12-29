-- 013 后执行一次。Auth 在服务端创建，普通成员登记与登录身份核验在同一事务内完成。
begin;

create function public.mr_create_member_account(p_actor text,p_target text,p_name text,p_email text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  saved jsonb;
begin
  perform public.mr_require_super(p_actor);
  perform pg_advisory_xact_lock(1836216941,3);
  perform public.mr_require_super(p_actor);

  -- 强制只新增。复用台账的版本、注销编号保护与 member.create 审计，不写管理员表。
  saved:=public.mr_admin_mutate(p_actor,jsonb_build_object(
    'action','member.save','version',0,'id',p_target,'name',p_name,'active',true
  ));

  -- 先登记才能按登录时的视图核对双向唯一绑定。历史编号不能代替本次开户的 UUID。
  if not exists (
    select 1 from mr_private.password_accounts a
    where a.userid=p_target and a.auth_id::text=p_target and lower(a.email)=lower(p_email)
      and not exists (
        select 1 from auth.users u
        where u.id<>a.auth_id and u.deleted_at is null and lower(u.email)=lower(a.email)
      )
  ) then
    raise sqlstate 'PT409' using message='请核对新建账号的登录邮箱和成员绑定';
  end if;
  return saved;
end;
$$;

revoke all on function public.mr_create_member_account(text,text,text,text) from public,anon,authenticated;
grant execute on function public.mr_create_member_account(text,text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
