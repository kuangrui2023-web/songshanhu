-- 公开企业名录 / 后台列表 / 留言与访问统计的查询索引（可重复执行）
create index if not exists companies_public_name_idx
  on public.companies (name, id) where published;
create index if not exists companies_public_park_name_idx
  on public.companies (park, name, id) where published;
create index if not exists companies_public_industry_name_idx
  on public.companies (industry, name, id) where published;
create index if not exists companies_public_building_name_idx
  on public.companies (building_id, name, id) where published;
create index if not exists companies_created_id_idx
  on public.companies (created_at desc, id);

create index if not exists inquiries_created_id_idx
  on public.inquiries (created_at desc, id desc);
create index if not exists site_events_listing_time_idx
  on public.site_events (listing_id, created_at desc);
create index if not exists site_events_visitor_time_idx
  on public.site_events (visitor_id, created_at desc, id desc);

analyze public.companies;
notify pgrst, 'reload schema';
