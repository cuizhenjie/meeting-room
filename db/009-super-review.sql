-- 在 008 后执行。代审仅扩展待审批操作，不授予房间负责人身份或附件访问权。
begin;

-- 全站列表继续只提供摘要。打开一条申请时再校验超管和当前可审批状态。
create or replace function public.mr_review_detail(p_actor text,p_id text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare detail jsonb;
begin
  perform public.mr_require_super(p_actor);
  select jsonb_build_object(
    'id',b.id,'roomId',b.room_id,'status',b.status,'version',b.version,
    'date',to_char(b.start_at,'YYYY-MM-DD'),'start',to_char(b.start_at,'HH24:MI'),'end',to_char(b.end_at,'HH24:MI'),
    'ownerId',b.owner_id,'ownerName',m.display_name,'purpose',b.purpose,'needs',b.needs,'people',b.people,
    'contactName',b.contact_name,'contactInfo',b.contact_info,'note',b.note
  ) into detail from mr_private.bookings b join mr_private.members m on m.userid=b.owner_id
    where b.id=p_id and b.owner_id<>p_actor and b.status='pending'
      and b.start_at>timezone('Asia/Shanghai',statement_timestamp());
  if not found then
    raise sqlstate 'PT409' using message='该预约当前不可代审，请刷新列表';
  end if;
  return detail;
end;
$$;
revoke all on function public.mr_review_detail(text,text) from public,anon,authenticated;
grant execute on function public.mr_review_detail(text,text) to service_role;

-- 003 将 001 的状态机移入私有 schema。保留外层的台账共享锁和 004 的通知渠道。
create or replace function mr_private.mr_mutate(p_actor text,p_id text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  b mr_private.bookings%rowtype;
  r mr_private.rooms%rowtype;
  previous mr_private.bookings%rowtype;
  t0 timestamp;
  t1 timestamp;
  num_people integer;
  request_key text;
  act text;
  delegated boolean := false;
  memo text := btrim(coalesce(p_payload->>'note',''));
  label text;
begin
  perform mr_private.member_name(p_actor);
  if p_payload is null or jsonb_typeof(p_payload)<>'object' then
    raise sqlstate 'PT400' using message='申请内容须为对象';
  end if;
  if p_payload ? 'note' and jsonb_typeof(p_payload->'note')<>'string' then
    raise sqlstate 'PT400' using message='处理意见须为文本';
  end if;
  if length(memo)>1000 then raise sqlstate 'PT400' using message='处理意见请控制在 1000 字以内'; end if;

  if p_id is null then
    act := 'create';
    request_key := btrim(coalesce(p_payload->>'requestId',''));
    if length(request_key) not between 1 and 128 then
      raise sqlstate 'PT400' using message='请求标识无效';
    end if;
    -- 同一成员的重试在此串行；表的唯一键提供第二层约束。
    perform pg_advisory_xact_lock(hashtext(p_actor),hashtext(request_key));
    select * into previous from mr_private.bookings where owner_id=p_actor and request_id=request_key;
    if found then
      if previous.original_payload <> p_payload then
        raise sqlstate 'PT409' using message='相同请求标识已用于另一份申请';
      end if;
      return jsonb_build_object('id',previous.id,'status',previous.status,'version',previous.version);
    end if;
    select * into r from mr_private.rooms where id=p_payload->>'roomId' for share;
    if not found then raise sqlstate 'PT404' using message='未找到会议室'; end if;
    if not exists (
      select 1 from mr_private.room_managers rm join mr_private.members m on m.userid=rm.userid and m.active
      where rm.room_id=r.id and rm.userid<>p_actor
    ) then raise sqlstate 'PT409' using message='该会议室缺少可处理此申请的负责人，请联系管理员'; end if;
    select begin_at,finish_at into t0,t1 from mr_private.parse_slot(p_payload);
    if coalesce(p_payload->>'people','') !~ '^[1-9][0-9]{0,8}$' then
      raise sqlstate 'PT400' using message='参会人数须为正整数';
    end if;
    num_people := (p_payload->>'people')::integer;
    if num_people>r.capacity then raise sqlstate 'PT400' using message='参会人数超过该会议室容量'; end if;
    if exists (select 1 from unnest(array['purpose','needs','contactName','contactInfo']) k
       where jsonb_typeof(p_payload->k) is distinct from 'string')
       or length(btrim(coalesce(p_payload->>'purpose',''))) not between 1 and 500
       or length(btrim(coalesce(p_payload->>'needs',''))) not between 1 and 1000
       or length(btrim(coalesce(p_payload->>'contactName',''))) not between 1 and 100
       or length(btrim(coalesce(p_payload->>'contactInfo',''))) not between 1 and 200 then
      raise sqlstate 'PT400' using message='请填写事由、需求、联系人姓名和联系方式；无特殊需求可填“无”';
    end if;
    insert into mr_private.bookings(room_id,owner_id,request_id,original_payload,start_at,end_at,purpose,people,
      needs,contact_name,contact_info)
    values(r.id,p_actor,request_key,p_payload,t0,t1,btrim(p_payload->>'purpose'),num_people,
      btrim(p_payload->>'needs'),btrim(p_payload->>'contactName'),btrim(p_payload->>'contactInfo'))
    returning * into b;
  else
    select * into b from mr_private.bookings where id=p_id for update;
    if not found then raise sqlstate 'PT404' using message='未找到预约'; end if;
    select * into r from mr_private.rooms where id=b.room_id;
    act := p_payload->>'action';
    if act is null or act not in ('approve','reject','propose','accept','decline','cancel') then
      raise sqlstate 'PT400' using message='未知操作';
    end if;
    if act in ('approve','reject','propose') then
      if b.owner_id=p_actor then
        raise sqlstate 'PT403' using message='不能审批自己的预约';
      end if;
      if not exists(select 1 from mr_private.room_managers where room_id=b.room_id and userid=p_actor) then
        perform public.mr_require_super(p_actor);
        delegated:=true;
      end if;
    elsif act in ('accept','decline','cancel') and b.owner_id<>p_actor then
      raise sqlstate 'PT403' using message='仅申请人可确认改期或取消预约';
    end if;
    if coalesce(p_payload->>'version','') !~ '^[1-9][0-9]{0,8}$' then
      raise sqlstate 'PT400' using message='请刷新后携带有效预约版本';
    end if;
    if b.version<>(p_payload->>'version')::integer then
      raise sqlstate 'PT409' using message='预约已更新，请刷新后重试';
    end if;
    if (act in ('approve','reject','propose') and b.status<>'pending')
       or (act in ('accept','decline') and b.status<>'proposed')
       or (act='cancel' and b.status not in ('pending','approved','proposed')) then
      raise sqlstate 'PT409' using message='当前状态不支持该操作';
    end if;
    if coalesce(b.proposed_start,b.start_at)<=timezone('Asia/Shanghai',clock_timestamp()) then
      raise sqlstate 'PT409' using message='预约时段已经开始';
    end if;
    if act in ('reject','propose') and memo='' then raise sqlstate 'PT400' using message='请填写驳回或调整时段的原因'; end if;
    -- 保留原占用时段，以便拒绝改期或撤销协商后仍能记录正确的释放时段。
    t0:=coalesce(b.proposed_start,b.start_at); t1:=coalesce(b.proposed_end,b.end_at);
    case act
      when 'approve' then b.status := 'approved';
      when 'reject' then b.status := 'rejected';
      when 'cancel' then b.status := 'cancelled';
      when 'decline' then b.status := 'cancelled';
      when 'propose' then
        select begin_at,finish_at into t0,t1 from mr_private.parse_slot(p_payload);
        if (t0,t1)=(b.start_at,b.end_at) then
          raise sqlstate 'PT400' using message='建议时段和原申请相同';
        end if;
        b.proposed_start:=t0; b.proposed_end:=t1; b.status:='proposed';
      when 'accept' then
        b.start_at:=b.proposed_start; b.end_at:=b.proposed_end; b.status:='approved';
    end case;
    if b.status='cancelled' then b.start_at:=t0; b.end_at:=t1; end if;
    if b.status<>'proposed' then b.proposed_start:=null; b.proposed_end:=null; end if;
    update mr_private.bookings set start_at=b.start_at,end_at=b.end_at,proposed_start=b.proposed_start,
      proposed_end=b.proposed_end,status=b.status,note=memo,version=version+1,updated_at=now()
    where id=b.id returning * into b;
  end if;

  if act not in ('decline','cancel') then
    t0:=coalesce(b.proposed_start,b.start_at); t1:=coalesce(b.proposed_end,b.end_at);
  end if;
  insert into mr_private.audit(booking_id,actor,action,status,version,note,effective_start,effective_end)
    values(b.id,p_actor,act,b.status,b.version,memo,t0,t1);
  if delegated then
    -- 普通管理员也能看到管理日志，审批意见和联系方式只留在原有私密记录中。
    insert into mr_private.admin_audit(actor,action,target_id,target_name,version,changes)
      values(p_actor,'booking.'||act,b.id,format('%s · %s–%s',r.name,
        to_char(t0,'YYYY-MM-DD HH24:MI'),to_char(t1,'HH24:MI')),b.version,'{}');
  end if;

  label := case act when 'create' then '预约待审批' when 'approve' then '预约已通过' when 'reject' then '预约已驳回'
    when 'propose' then '负责人建议改期，请确认' when 'accept' then '申请人已确认改期'
    when 'decline' then '申请人已拒绝改期，预约已取消' when 'cancel' then '预约已取消' end;
  -- 申请人动作通知该房间的负责人；负责人动作通知申请人。
  insert into mr_private.notifications(booking_id,version,recipient,message)
    select b.id,b.version,m.userid,format('%s · %s · %s %s–%s',label,r.name,to_char(t0,'YYYY-MM-DD'),
      to_char(t0,'HH24:MI'),to_char(t1,'HH24:MI'))
    from mr_private.members m where m.active and m.userid<>p_actor and (
      (act in ('approve','reject','propose') and m.userid=b.owner_id) or
      (act in ('create','accept','decline','cancel') and exists (
        select 1 from mr_private.room_managers rm where rm.room_id=b.room_id and rm.userid=m.userid
      ))
    );
  return jsonb_build_object('id',b.id,'status',b.status,'version',b.version);
end;
$$;

revoke all on function mr_private.mr_mutate(text,text,jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
