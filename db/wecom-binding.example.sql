-- 在目标分支 SQL Editor 手工办理。先在通讯录和业务成员台账中分别核对这两个编号。
-- 同一人沿用原 members.userid（通常是邮箱 Auth UUID 或原企微 UserID）。
begin;
do $$
declare
  corp constant text := 'REPLACE_CORP_ID';
  external_id constant text := 'REPLACE_WECOM_USERID';
  actor constant text := 'REPLACE_EXISTING_MEMBER_ID';
begin
  if corp='REPLACE_CORP_ID' or external_id='REPLACE_WECOM_USERID' or actor='REPLACE_EXISTING_MEMBER_ID' then
    raise exception '请填写企业 ID、准确的企微 UserID 和既有成员编号';
  end if;
  perform mr_private.member_name(actor);
  insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id)
    values (corp,external_id,actor) on conflict do nothing;
  if not exists(select 1 from mr_private.wecom_identities
    where corp_id=corp and wecom_userid=external_id and member_id=actor) then
    raise exception '成员或企微账号已绑定其他身份，请先人工核查';
  end if;
end;
$$;
commit;
