import { accessToken, backendReady, backendUrl, headers, parseResponse } from "./backend";

/** 入驻状态：实际办公 / 仅注册 / 待确认 / 已迁出 / 未判断（NULL 表示还没判断）。 */
export type TenancyStatus = "office" | "registered" | "pending" | "moved_out" | "unknown";

export const TENANCY_LABELS: Record<TenancyStatus, string> = {
  office: "实际办公",
  registered: "仅注册",
  pending: "待确认",
  moved_out: "已迁出",
  unknown: "未判断",
};

export type Company = {
  id: string;
  name: string;
  park: string | null;
  building: string | null;
  /** 关联楼栋 ID；有值时前台楼层导览按它匹配，不再只靠楼栋名称。 */
  building_id: string | null;
  room: string | null;
  floor: string | null;
  /** 楼栋内第几栋（只存编号，如 "3"）；为空表示未标栋。 */
  tower: string | null;
  /** 单元号（只存编号，如 "2"）；为空表示未标单元。 */
  unit: string | null;
  /** 入驻状态；为空时前台按旧逻辑兜底。 */
  tenancy_status: TenancyStatus | null;
  moved_in_on: string | null;
  moved_out_on: string | null;
  verified_on: string | null;
  /** 现注册地址登记日期（工商地址变更日期；无变更记录时按成立日期）与回访提醒日。 */
  address_since: string | null;
  address_since_source: string | null;
  address_since_note: string | null;
  lease_review_on: string | null;
  industry: string | null;
  status: string | null;
  established_on: string | null;
  registered_capital: number | null;
  employee_band: string | null;
  legal_representative: string | null;
  social_insurance_count: number | null;
  unified_code: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  business_scope: string | null;
  website: string | null;
  tags: string[];
  source: string | null;
  published: boolean;
  created_at?: string;
  updated_at?: string;
};

export type CompanyInput = Omit<Company, "id" | "created_at" | "updated_at"> & { id?: string };

export function blankCompany(park: string | null): CompanyInput {
  return {
    name: "", park, building: null, building_id: null, room: null, floor: null,
    tower: null, unit: null,
    tenancy_status: null, moved_in_on: null, moved_out_on: null, verified_on: null,
    address_since: null, address_since_source: null, address_since_note: null, lease_review_on: null,
    industry: null, status: "存续",
    established_on: null, registered_capital: null, employee_band: null,
    legal_representative: null, social_insurance_count: null, unified_code: null,
    phone: null, email: null, address: null, business_scope: null, website: null,
    tags: [], source: null, published: true,
  };
}

const text = (value: unknown, max: number) => {
  const s = String(value ?? "").trim();
  return s ? s.slice(0, max) : null;
};

const dateText = (value: unknown) => {
  const s = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

/** 把界面/导入的松散数据整理成可写入数据库的形状 */
export function normalizeCompany(input: CompanyInput): CompanyInput {
  return {
    ...input,
    name: String(input.name || "").trim().slice(0, 200),
    park: text(input.park, 120),
    building: text(input.building, 60),
    building_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(input.building_id || ""))
      ? input.building_id : null,
    room: text(input.room, 60),
    floor: text(input.floor, 30),
    tower: text(input.tower, 20),
    unit: text(input.unit, 20),
    tenancy_status: (input.tenancy_status && input.tenancy_status in TENANCY_LABELS)
      ? input.tenancy_status : null,
    moved_in_on: dateText(input.moved_in_on),
    moved_out_on: dateText(input.moved_out_on),
    verified_on: dateText(input.verified_on),
    address_since: dateText(input.address_since),
    address_since_source: ['地址变更', '成立日期', '手动'].includes(String(input.address_since_source || '')) ? input.address_since_source : null,
    address_since_note: text(input.address_since_note, 300),
    lease_review_on: dateText(input.lease_review_on),
    industry: text(input.industry, 120),
    status: text(input.status, 40),
    established_on: /^\d{4}-\d{2}-\d{2}$/.test(String(input.established_on || "")) ? input.established_on : null,
    registered_capital: Number.isFinite(Number(input.registered_capital)) && input.registered_capital !== null && String(input.registered_capital) !== ""
      ? Number(input.registered_capital) : null,
    employee_band: text(input.employee_band, 40),
    legal_representative: text(input.legal_representative, 60),
    social_insurance_count: Number.isFinite(Number(input.social_insurance_count)) && input.social_insurance_count !== null && String(input.social_insurance_count) !== ""
      ? Math.max(0, Math.round(Number(input.social_insurance_count))) : null,
    unified_code: text(input.unified_code, 32),
    phone: text(input.phone, 40),
    email: text(input.email, 120),
    address: text(input.address, 300),
    business_scope: text(input.business_scope, 4000),
    website: text(input.website, 200),
    tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20) : [],
    source: text(input.source, 200),
    published: input.published !== false,
  };
}

export async function loadCompanies(): Promise<Company[]> {
  if (!backendReady) return [];
  const token = await accessToken();
  // Supabase 单次最多返回 1000 行，企业已超过这个数，必须分页取完，
  // 否则「未归楼」池和导出都会漏数据。
  const pageSize = 1000;
  const all: Company[] = [];
  const seen = new Set<string>();
  for (let from = 0; ; from += pageSize) {
    // 用不可变的 created_at + id 排序，避免回访补抓批量更新 updated_at 时 Range 分页出现重复/漏行
    const response = await fetch(
      `${backendUrl}/rest/v1/companies?select=*&order=created_at.desc,id.asc`,
      { headers: { ...headers(token), Range: `${from}-${from + pageSize - 1}` }, cache: "no-store" },
    );
    const rows = await parseResponse(response) as Company[];
    for (const row of rows) { if (!seen.has(row.id)) { seen.add(row.id); all.push(row); } }
    if (rows.length < pageSize) break;
  }
  return all;
}

export async function saveCompany(input: CompanyInput): Promise<Company> {
  const token = await accessToken();
  const row = { ...normalizeCompany(input), id: input.id || crypto.randomUUID() };
  const response = await fetch(`${backendUrl}/rest/v1/companies?on_conflict=id`, {
    method: "POST",
    headers: { ...headers(token), "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
  });
  const rows = await parseResponse(response);
  return Array.isArray(rows) ? rows[0] : rows;
}

export async function deleteCompany(id: string) {
  const token = await accessToken();
  const response = await fetch(`${backendUrl}/rest/v1/companies?id=eq.${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: headers(token),
  });
  if (!response.ok) await parseResponse(response);
}

export async function saveCompanies(list: CompanyInput[]): Promise<Company[]> {
  if (!list.length) return [];
  const token = await accessToken();
  const rows = list.map((item) => ({ ...normalizeCompany(item), id: item.id || crypto.randomUUID() }));
  const response = await fetch(`${backendUrl}/rest/v1/companies?on_conflict=id`, {
    method: "POST",
    headers: { ...headers(token), "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(rows),
  });
  return parseResponse(response);
}

/** 判断两行是不是同一家企业：只比较园区 + 企业名称（去空格、忽略大小写） */
export function companyKey(name: string, park: string | null) {
  return `${String(park || "").trim().toLowerCase()}::${String(name || "").trim().toLowerCase()}`;
}

/** 快查只返回查到的字段；没查到的键不出现，避免误覆盖已有内容。 */
export type CompanyLookupFields = Partial<Pick<CompanyInput,
  "name" | "unified_code" | "legal_representative" | "registered_capital" | "established_on" |
  "status" | "address" | "industry" | "business_scope" | "social_insurance_count" |
  "address_since" | "address_since_source" | "address_since_note">>;

export type CompanyLookupResult = {
  company: CompanyLookupFields;
  matched_name: string | null;
  source: "kuaicha";
  lookup_at: string;
};

/** 后台专用：经 Supabase Edge Function 调快查，密钥不会出现在浏览器。 */
export async function lookupCompany(name: string): Promise<CompanyLookupResult> {
  const token = await accessToken();
  const response = await fetch(`${backendUrl}/functions/v1/company-lookup`, {
    method: "POST",
    headers: { ...headers(token), "Content-Type": "application/json" },
    body: JSON.stringify({ name: name.trim() }),
    signal: AbortSignal.timeout(45_000),
  });
  return parseResponse(response) as Promise<CompanyLookupResult>;
}
