-- 在 005 之后执行一次（已有工作区只需这一个文件）。把可预约时段收窄为每日 09:30–18:00，
-- 与前端 components/model.js 的 OPEN_TIME / CLOSE_TIME 保持一致。
begin;

-- 只替换函数体，签名、OUT 参数名与返回类型保持不变，避免产生新的重载。
create or replace function mr_private.parse_slot(p jsonb, out begin_at timestamp, out finish_at timestamp)
language plpgsql set search_path = pg_catalog as $$
declare
  booking_date date;
  begins time;
  ends time;
begin
  if coalesce(p->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(p->>'start','') !~ '^([01][0-9]|2[0-3]):(00|30)$'
     or coalesce(p->>'end','') !~ '^([01][0-9]|2[0-3]):(00|30)$' then
    raise sqlstate 'PT400' using message='预约须提供有效日期和整点或半点的起止时间';
  end if;
  begin
    booking_date := (p->>'date')::date;
    begins := (p->>'start')::time;
    ends := (p->>'end')::time;
  exception when datetime_field_overflow or invalid_datetime_format then
    raise sqlstate 'PT400' using message='预约日期无效';
  end;
  begin_at := booking_date + begins;
  finish_at := booking_date + ends;
  if begins < time '09:30' or ends > time '18:00' or ends <= begins then
    raise sqlstate 'PT400' using message='预约时段须在同日 09:30 至 18:00，结束时间应晚于开始时间';
  end if;
  if begin_at <= timezone('Asia/Shanghai',clock_timestamp()) then
    raise sqlstate 'PT400' using message='请选择尚未开始的时段';
  end if;
end;
$$;

notify pgrst,'reload schema';
commit;
