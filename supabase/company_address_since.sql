-- 企业现地址登记日期与回访提醒
-- 作用：记录企业「迁入现注册地址」的日期（工商地址变更日期；无变更记录时按成立日期），
--       并自动计算回访提醒日 = 现址登记日期 + 10 个月（提前约 2 个月联系续租/换址）。
-- 用法：在 Supabase 控制台 SQL Editor 整段粘贴执行；可重复执行。

begin;
set local lock_timeout = '5s';

alter table public.companies
  add column if not exists address_since date,
  add column if not exists address_since_source text,
  add column if not exists address_since_note text,
  add column if not exists lease_review_on date;

alter table public.companies drop constraint if exists companies_address_since_source_check;
alter table public.companies add constraint companies_address_since_source_check
  check (address_since_source is null or address_since_source in ('地址变更', '成立日期', '手动'));

comment on column public.companies.address_since is '现注册地址登记日期（工商地址变更日期；无变更记录时按成立日期推测）';
comment on column public.companies.address_since_source is 'address_since 来源：地址变更 / 成立日期 / 手动';
comment on column public.companies.address_since_note is '判定依据说明（快查变更记录摘要或手工备注）';
comment on column public.companies.lease_review_on is '回访提醒日期 = address_since + 10 个月（提前约 2 个月联系）';

create index if not exists companies_lease_review_on_idx on public.companies (lease_review_on);

create or replace function public.set_company_lease_review_on()
returns trigger
language plpgsql
as $$
begin
  if new.address_since is null then
    new.lease_review_on := null;
  else
    new.lease_review_on := (new.address_since + interval '10 months')::date;
  end if;
  return new;
end $$;

drop trigger if exists trg_companies_lease_review on public.companies;
create trigger trg_companies_lease_review
before insert or update of address_since on public.companies
for each row execute function public.set_company_lease_review_on();

-- 已填 address_since 的行立即补算 lease_review_on
update public.companies
set address_since = address_since
where address_since is not null;

commit;
