-- 试点配置示例。将示例 UserID、姓名、房间和位置替换为企业真实配置，再在 SQL Editor 中执行。
-- 此文件仅供参考，不会随 init.sql 自动导入。离开试点的成员设置 active=false。
begin;
insert into mr_private.members(userid,display_name,active) values
  ('replace_employee_a','试点员工',true),
  ('replace_manager_a','A 区负责人',true),
  ('replace_manager_b','B 区负责人',true)
on conflict (userid) do update set display_name=excluded.display_name,active=excluded.active;
insert into mr_private.rooms(id,name,site,location,capacity,equipment) values
  ('a-201','201 会议室','A 区','一号楼 · 2 层',12,array['投影','白板']),
  ('b-301','301 会议室','B 区','二号楼 · 3 层',6,array['视频会议'])
on conflict (id) do update set name=excluded.name,site=excluded.site,location=excluded.location,
  capacity=excluded.capacity,equipment=excluded.equipment;
insert into mr_private.room_managers(room_id,userid) values
  ('a-201','replace_manager_a'),('b-301','replace_manager_b')
on conflict do nothing;
-- 每次为其他房间代管时，应显式加入该房间的负责人表。替换负责人需在同一事务新增新负责人并删除旧映射。
commit;
