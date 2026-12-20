-- 企业回访数据补抓：后台任务表 + 本机小助手心跳 + 管理接口
-- 说明：快查限制服务器 IP，后台网页只负责创建任务/展示进度，实际查询由本机小助手执行。

create table if not exists public.revisit_jobs (
  id uuid primary key default gen_random_uuid(),
  building text not null,
  limit_count integer not null default 0 check (limit_count >= 0 and limit_count <= 5000),
  delay_ms integer not null default 300 check (delay_ms >= 0 and delay_ms <= 10000),
  dry_run boolean not null default false,
  force boolean not null default false,
  status text not null default 'queued' check (status in ('queued','running','done','error','stopped')),
  progress_done integer not null default 0,
  progress_total integer not null default 0,
  logs jsonb not null default '[]'::jsonb,
  stop_requested boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  exit_code integer
);

create index if not exists revisit_jobs_status_idx on public.revisit_jobs(status, created_at);
create index if not exists revisit_jobs_created_idx on public.revisit_jobs(created_at desc);

alter table public.revisit_jobs enable row level security;
revoke all on public.revisit_jobs from anon;
revoke all on public.revisit_jobs from authenticated;
grant select on public.revisit_jobs to authenticated;
grant all on public.revisit_jobs to service_role;

drop policy if exists "revisit admins read jobs" on public.revisit_jobs;
create policy "revisit admins read jobs" on public.revisit_jobs
  for select to authenticated using (public.can_manage_all_parks());

create table if not exists public.revisit_worker (
  id text primary key,
  last_seen timestamptz not null default now(),
  host text,
  version text
);

alter table public.revisit_worker enable row level security;
revoke all on public.revisit_worker from anon;
revoke all on public.revisit_worker from authenticated;
grant select on public.revisit_worker to authenticated;
grant all on public.revisit_worker to service_role;

drop policy if exists "revisit admins read worker" on public.revisit_worker;
create policy "revisit admins read worker" on public.revisit_worker
  for select to authenticated using (public.can_manage_all_parks());

-- 各楼栋企业数 / 已填回访日期数（building 为空字符串表示未填写楼栋名称的企业）
create or replace function public.revisit_building_stats()
returns table(building text, total bigint, done bigint)
language sql stable security definer set search_path = public
as $$
  select coalesce(trim(c.building), '') as building,
         count(*)::bigint as total,
         count(c.address_since)::bigint as done
  from public.companies c
  where public.can_manage_all_parks()
  group by 1
  order by (count(*) - count(c.address_since)) desc, count(*) desc, 1;
$$;
revoke all on function public.revisit_building_stats() from public;
grant execute on function public.revisit_building_stats() to authenticated;

-- 创建补抓任务（同一时间只允许一个排队/运行中的任务）
create or replace function public.revisit_create_job(
  p_building text,
  p_limit integer default 0,
  p_delay integer default 300,
  p_dry_run boolean default false,
  p_force boolean default false
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  b text := trim(coalesce(p_building, ''));
  lim integer := coalesce(p_limit, 0);
  dly integer := coalesce(p_delay, 300);
  j public.revisit_jobs;
begin
  if not public.can_manage_all_parks() then
    raise exception '只有超级管理员或全园区管理员可以补抓回访数据';
  end if;
  if b = '' or not exists (select 1 from public.companies where trim(building) = b) then
    raise exception '请选择有企业数据的楼栋';
  end if;
  if lim < 0 or lim > 5000 then
    raise exception '「本次最多查询」请填 0～5000（0 表示整个楼栋）';
  end if;
  if dly < 0 or dly > 10000 then
    raise exception '查询间隔请填 0～10000 毫秒';
  end if;
  -- 串行化创建，避免两个管理员同时点击产生两条排队任务
  perform pg_advisory_xact_lock(20261019, 4);
  -- 本机助手离线超过 30 秒的遗留 running 任务自动回收，避免永久阻塞新任务
  update public.revisit_jobs rj
     set status = 'error', ended_at = coalesce(rj.ended_at, now()), exit_code = coalesce(rj.exit_code, -2)
   where rj.status = 'running'
     and not exists (
       select 1 from public.revisit_worker w
       where w.id = 'local' and w.last_seen > now() - interval '30 seconds'
     );
  if exists (select 1 from public.revisit_jobs where status in ('queued', 'running')) then
    raise exception '已有补抓任务正在排队或运行，请等待结束或先停止。';
  end if;

  insert into public.revisit_jobs (building, limit_count, delay_ms, dry_run, force, created_by)
  values (b, lim, dly, coalesce(p_dry_run, false), coalesce(p_force, false), auth.uid())
  returning * into j;
  return to_jsonb(j);
end;
$$;
revoke all on function public.revisit_create_job(text, integer, integer, boolean, boolean) from public;
grant execute on function public.revisit_create_job(text, integer, integer, boolean, boolean) to authenticated;

-- 停止任务：排队中的直接标记停止；运行中的标记 stop_requested，由本机助手结束进程
create or replace function public.revisit_stop_job(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  j public.revisit_jobs;
  worker_online boolean;
begin
  if not public.can_manage_all_parks() then
    raise exception '只有超级管理员或全园区管理员可以停止补抓任务';
  end if;
  select exists (
    select 1 from public.revisit_worker
    where id = 'local' and last_seen > now() - interval '30 seconds'
  ) into worker_online;
  update public.revisit_jobs
     set stop_requested = true,
         status = case
           when status = 'queued' then 'stopped'
           when status = 'running' and not worker_online then 'stopped'
           else status
         end,
         ended_at = case
           when status = 'queued' or (status = 'running' and not worker_online) then now()
           else ended_at
         end
   where id = p_id and status in ('queued', 'running')
  returning * into j;
  if j.id is null then
    raise exception '任务不存在或已经结束';
  end if;
  return to_jsonb(j);
end;
$$;
revoke all on function public.revisit_stop_job(uuid) from public;
grant execute on function public.revisit_stop_job(uuid) to authenticated;
