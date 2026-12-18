-- 房源 ↔ 楼栋空置单元联动
-- 作用：后台「房源」里发布一套房源时，自动在「楼栋导览」对应楼栋、对应楼层生成一条空置单元；
--       房源改价/改面积/改楼层会同步更新；房源下架、转草稿、移入回收站会自动隐藏该单元；恢复发布后重新显示；
--       删除房源（硬删）时自动删除对应单元。
-- 用法：在 Supabase 控制台 SQL Editor 整段粘贴执行；可重复执行。
-- 依赖：buildings.sql、towers.sql。

begin;
set local lock_timeout = '5s';

-- ==================== 1. 字段与索引 ====================
-- 房源关联楼栋（后台表单用；为空时触发器会按园区/楼栋名称兜底匹配）
alter table public.listings
  add column if not exists building_id uuid references public.buildings(id) on delete set null;
create index if not exists listings_building_id_idx on public.listings (building_id);

-- 楼栋单元反向关联房源（一条房源对应一条单元；手工维护的单元此列为空）
alter table public.building_units
  add column if not exists listing_id uuid references public.listings(id) on delete cascade;
create unique index if not exists building_units_listing_id_uidx on public.building_units (listing_id);

comment on column public.listings.building_id is '关联楼栋（楼栋导览用）；发布后自动在楼栋楼层导览生成空置单元';
comment on column public.building_units.listing_id is '来源房源（listings.id）；由触发器自动维护，为空表示后台手工录入的空置单元';

-- ==================== 2. 回填现有房源的 building_id ====================
-- 规则：园区或楼栋字段与某楼栋名称完全一致；或当前在租房源标题里包含楼栋名称前两个字（如「环宇」→「环宇生物科技大厦」）。
update public.listings l
set building_id = b.id
from public.buildings b
where l.building_id is null
  and (
    b.name = btrim(coalesce(l.park, ''))
    or b.name = btrim(coalesce(l.building, ''))
    or (l.deleted_at is null and l.status = 'published' and position(left(b.name, 2) in coalesce(l.title, '')) > 0)
  );

-- ==================== 3. 楼层解析辅助函数 ====================
create or replace function public.listing_floor_no(value text)
returns integer
language plpgsql
immutable
as $$
declare
  v text := upper(regexp_replace(coalesce(value, ''), '\s+', '', 'g'));
begin
  if v = '' then return null; end if;
  if v in ('首层', '地面层', '大堂层') then return 1; end if;
  if v ~ '^(B|负|地下)' then
    return -nullif(substring(regexp_replace(v, '^(B|负|地下)', '') from '\d+'), '')::int;
  end if;
  return nullif(substring(v from '-?\d+'), '')::int;
end $$;

-- ==================== 4. 同步函数 ====================
create or replace function public.sync_listing_to_building_unit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active boolean;
  v_building_id uuid;
  v_floor text;
  v_floor_no integer;
  v_room text;
  v_tower text;
  v_unit_id uuid;
begin
  if tg_op = 'DELETE' then
    delete from public.building_units where listing_id = old.id;
    return old;
  end if;

  -- 与 public_listings 视图口径一致：已发布且不在回收站才算在租
  v_active := (new.status = 'published' and new.deleted_at is null);

  if not v_active then
    -- 下架 / 草稿 / 回收站：从楼栋导览隐藏，但保留单元记录，恢复发布后可继续使用
    update public.building_units
       set published = false, updated_at = now()
     where listing_id = new.id;
    return new;
  end if;

  v_building_id := new.building_id;
  if v_building_id is null then
    select b.id into v_building_id
      from public.buildings b
     where b.name = btrim(coalesce(new.park, ''))
        or b.name = btrim(coalesce(new.building, ''))
     limit 1;
  end if;
  if v_building_id is null then
    -- 无法识别楼栋时不阻断房源保存，只隐藏可能存在的旧单元
    update public.building_units set published = false, updated_at = now() where listing_id = new.id;
    return new;
  end if;

  v_floor := btrim(coalesce(new.floor, ''));
  if v_floor = '' then v_floor := '楼层待补充'; end if;
  if v_floor ~ '^\d+$' then v_floor := v_floor || 'F'; end if;
  v_floor := left(v_floor, 30);
  v_floor_no := public.listing_floor_no(new.floor);

  v_room := nullif(btrim(coalesce(new.room, '')), '');
  if v_room is not null then v_room := left(v_room, 60); end if;

  -- 房源的「楼栋」字段通常是栋号（如 1栋、A座），提取成楼栋内分栋的 tower 编号；
  -- 只有 1~4 位字母数字才采用，避免把完整楼栋名称误当成栋号。
  v_tower := nullif(btrim(regexp_replace(coalesce(new.building, ''), '\s*(栋|幢|号楼|座|单元)\s*', '', 'g')), '');
  if v_tower is not null and v_tower !~ '^[0-9A-Za-z]{1,4}$' then v_tower := null; end if;

  select id into v_unit_id from public.building_units where listing_id = new.id limit 1;

  -- 若同楼栋、同层、同房号已有后台手工录入且未关联房源的单元，接管它，避免重复格子
  if v_unit_id is null then
    select id into v_unit_id
      from public.building_units
     where listing_id is null
       and building_id = v_building_id
       and coalesce(btrim(room), '') = coalesce(v_room, '')
       and (floor_no is not distinct from v_floor_no or btrim(floor) = v_floor)
     order by created_at
     limit 1;
  end if;

  if v_unit_id is not null then
    update public.building_units set
      building_id = v_building_id,
      listing_id = new.id,
      floor = v_floor,
      floor_no = v_floor_no,
      room = v_room,
      area = new.area,
      rent = new.price,
      fee = new.fee,
      orientation = left(nullif(btrim(coalesce(new.facing, '')), ''), 30),
      decoration = left(nullif(btrim(coalesce(new.decoration, '')), ''), 60),
      tower = v_tower,
      status = 'vacant',
      published = true,
      updated_at = now()
    where id = v_unit_id;
  else
    insert into public.building_units
      (building_id, listing_id, floor, floor_no, room, area, rent, fee, orientation, decoration, tower, status, published)
    values
      (v_building_id, new.id, v_floor, v_floor_no, v_room, new.area, new.price, new.fee,
       left(nullif(btrim(coalesce(new.facing, '')), ''), 30),
       left(nullif(btrim(coalesce(new.decoration, '')), ''), 60),
       v_tower, 'vacant', true);
  end if;

  return new;
end $$;

revoke all on function public.sync_listing_to_building_unit() from public, anon, authenticated;

drop trigger if exists trg_listings_sync_building_unit on public.listings;
create trigger trg_listings_sync_building_unit
after insert or update or delete on public.listings
for each row execute function public.sync_listing_to_building_unit();

-- ==================== 5. 公开视图追加 listing_id 列 ====================
-- CREATE OR REPLACE VIEW 只允许在末尾追加列；前台用来在空置格子上标记「在租」并跳转房源详情。
drop view if exists public.public_building_units;
create view public.public_building_units with (security_barrier = true) as
select
  u.id,
  u.building_id,
  u.floor,
  u.floor_no,
  u.room,
  u.area,
  u.rent,
  u.fee,
  u.orientation,
  u.decoration,
  u.status,
  u.note,
  u.sort_order,
  u.updated_at,
  u.tower,
  u.unit,
  u.listing_id
from public.building_units u
join public.buildings b on b.id = u.building_id
where b.published and u.published and u.status in ('vacant', 'reserved');

revoke all on table public.public_building_units from public, anon, authenticated;
grant select on table public.public_building_units to anon, authenticated;

-- ==================== 6. 让现有在租房源立即同步一次 ====================
update public.listings l
set building_id = l.building_id
where l.building_id is not null
  and l.status = 'published'
  and l.deleted_at is null;

commit;

-- ==================== 执行后自查（可单独运行） ====================
-- select l.title, l.building_id, u.id as unit_id, u.floor, u.room, u.area, u.rent, u.published
-- from public.listings l left join public.building_units u on u.listing_id = l.id
-- where l.status = 'published' and l.deleted_at is null
-- order by u.floor_no desc nulls last;
