-- 在 003 后运行。保留成员主键、审批记录及所有历史通知；旧版本 worker 不能再领取任务。
begin;

create table mr_private.wecom_identities (
  corp_id text not null check (length(corp_id) between 1 and 128 and corp_id !~ '[[:space:][:cntrl:]]'),
  wecom_userid text not null check (length(wecom_userid) between 1 and 128 and
    wecom_userid !~ '[|/[:space:][:cntrl:]]' and strpos(wecom_userid,chr(92))=0 and lower(wecom_userid)<>'@all'),
  member_id text not null references mr_private.members(userid) check (member_id not like '/guest/%'),
  primary key (corp_id,member_id)
);
-- 自建应用通讯录的明文帐号不可仅靠大小写区分。保留原始拼写用于发卡和 OAuth 精确比对。
create unique index mr_wecom_userid_unique on mr_private.wecom_identities(corp_id,lower(wecom_userid collate "C"));

create function public.mr_wecom_actor(p_corp text,p_userid text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor text;
begin
  select i.member_id into actor from mr_private.wecom_identities i
    join mr_private.members m on m.userid=i.member_id and m.active
    where i.corp_id=p_corp and lower(i.wecom_userid collate "C")=lower(p_userid collate "C")
      and i.wecom_userid=p_userid;
  if not found then raise sqlstate 'PT403' using message='此企微身份尚未绑定已启用的预约成员，请联系管理员'; end if;
  return to_jsonb(actor);
end;
$$;

-- 独立邮箱已有的 UUID 优先。仅为老部署兼容管理员设置的 app_metadata。
create function public.mr_password_actor(p_auth_id uuid,p_legacy text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor text;
begin
  if exists(select 1 from mr_private.members where userid=p_auth_id::text) then
    actor:=p_auth_id::text;
    if p_legacy is distinct from actor and exists(select 1 from mr_private.members where userid=p_legacy) then
      raise sqlstate 'PT403' using message='邮箱对应两个成员编号，请管理员核对历史绑定';
    end if;
  else
    actor:=p_legacy;
  end if;
  if p_auth_id is null or actor like '/guest/%' then
    raise sqlstate 'PT403' using message='无效的成员身份';
  end if;
  perform mr_private.member_name(actor);
  return to_jsonb(actor);
end;
$$;

-- 旧行自然保留 NULL。独立邮箱事件、未绑定的目标不会因日后补充绑定而进入外发队列。
alter table mr_private.notifications add column delivery_corp text, add column delivery_userid text;
create function mr_private.set_notification_recipient() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  select i.corp_id,i.wecom_userid into new.delivery_corp,new.delivery_userid
    from mr_private.wecom_identities i
    where i.corp_id=nullif(current_setting('meeting_room.wecom_corp',true),'') and i.member_id=new.recipient;
  return new;
end;
$$;
create trigger mr_notification_recipient before insert on mr_private.notifications
  for each row execute function mr_private.set_notification_recipient();

create function public.mr_mutate_with_channel(p_actor text,p_id text,p_payload jsonb,p_wecom_corp text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_prev text:=nullif(current_setting('meeting_room.wecom_corp',true),'');
  v_out jsonb;
begin
  perform set_config('meeting_room.wecom_corp',coalesce(p_wecom_corp,''),true);
  v_out:=public.mr_mutate(p_actor,p_id,p_payload);
  perform set_config('meeting_room.wecom_corp',coalesce(v_prev,''),true);
  return v_out;
end;
$$;
create function public.mr_admin_mutate_with_channel(p_actor text,p_payload jsonb,p_wecom_corp text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_prev text:=nullif(current_setting('meeting_room.wecom_corp',true),'');
  v_out jsonb;
begin
  perform set_config('meeting_room.wecom_corp',coalesce(p_wecom_corp,''),true);
  v_out:=public.mr_admin_mutate(p_actor,p_payload);
  perform set_config('meeting_room.wecom_corp',coalesce(v_prev,''),true);
  return v_out;
end;
$$;

-- 滚动发布时旧 worker 仍可能存在。让旧签名只返回空数组，禁止它绕过绑定或读取历史积压。
create or replace function public.mr_claim_notifications(p_limit integer) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$ select '[]'::jsonb $$;

create function public.mr_claim_wecom_notifications(p_corp text,p_limit integer) returns jsonb
language sql volatile security definer set search_path=pg_catalog as $$
  with ready as (
    select n.id from mr_private.notifications n
      join mr_private.members m on m.userid=n.recipient and m.active
      join mr_private.wecom_identities i on i.corp_id=n.delivery_corp and i.wecom_userid=n.delivery_userid and i.member_id=n.recipient
      join mr_private.bookings b on b.id=n.booking_id
    where n.delivery_corp=p_corp and n.sent_at is null and n.available_at<=clock_timestamp()
      and (n.recipient=b.owner_id or exists (select 1 from mr_private.room_managers rm
        where rm.room_id=b.room_id and rm.userid=n.recipient))
      and b.version=n.version and coalesce(b.proposed_start,b.start_at)>timezone('Asia/Shanghai',clock_timestamp())
      and (n.lease_until is null or n.lease_until<=clock_timestamp())
    order by n.available_at,n.id limit greatest(0,least(coalesce(p_limit,0),100))
    for update of n skip locked
  ), claimed as (
    update mr_private.notifications n set lease_token=gen_random_uuid()::text,
      lease_until=clock_timestamp()+interval '5 minutes',attempts=n.attempts+1
    from ready where ready.id=n.id returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'token',lease_token,'recipient',delivery_userid,
    'bookingId',booking_id,'text',message) order by available_at,id),'[]') from claimed;
$$;
drop index mr_private.mr_notifications_ready_idx;
create index mr_notifications_ready_idx on mr_private.notifications(delivery_corp,available_at,id)
  where sent_at is null and delivery_corp is not null;

revoke all on mr_private.wecom_identities from public,anon,authenticated,service_role;
revoke all on function mr_private.set_notification_recipient() from public,anon,authenticated,service_role;
revoke all on function public.mr_wecom_actor(text,text),public.mr_password_actor(uuid,text),
  public.mr_mutate_with_channel(text,text,jsonb,text),public.mr_admin_mutate_with_channel(text,jsonb,text),
  public.mr_claim_wecom_notifications(text,integer) from public,anon,authenticated;
grant execute on function public.mr_wecom_actor(text,text),public.mr_password_actor(uuid,text),
  public.mr_mutate_with_channel(text,text,jsonb,text),public.mr_admin_mutate_with_channel(text,jsonb,text),
  public.mr_claim_wecom_notifications(text,integer) to service_role;
notify pgrst,'reload schema';
commit;
