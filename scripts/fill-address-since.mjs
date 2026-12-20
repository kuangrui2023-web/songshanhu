/**
 * 批量抓取企业「现址登记日期」（工商地址变更日期，无变更记录时按成立日期），
 * 写入 companies.address_since / address_since_source / address_since_note；
 * 回访提醒日 lease_review_on 由数据库触发器自动 = address_since + 10 个月。
 *
 * 用法（在项目根目录）：
 *   node --env-file=.env.local scripts/fill-address-since.mjs --building "光大We谷A区"
 *   node --env-file=.env.local scripts/fill-address-since.mjs --all
 * 可选项：
 *   --dry-run        只统计不查询、不写库
 *   --limit N        本次最多处理 N 家
 *   --force          已有 address_since 的企业也重新查询覆盖
 *   --delay 300      每家企业之间的间隔毫秒数（默认 300）
 *
 * 费用：每家企业查询一次快查「变更记录」，约 0.05 元。已有 address_since 的默认跳过，可重复运行。
 */
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SR = process.env.SUPABASE_SERVICE_ROLE_KEY;
const KC = process.env.KUAICHA_MCP_KEY;
const MCP_URL = 'https://bizveris.kuaicha365.com/mcp';
if (!SB || !SR || !KC) {
  console.error('缺少环境变量：NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / KUAICHA_MCP_KEY（请用 node --env-file=.env.local 运行）');
  process.exit(1);
}

const args = process.argv.slice(2);
const argValue = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const has = (name) => args.includes(name);
const building = argValue('--building');
const all = has('--all');
const dryRun = has('--dry-run');
const force = has('--force');
const limit = Number(argValue('--limit') || 0) || Infinity;
const delayMs = Number(argValue('--delay') || 300);
if (!building && !all) {
  console.error('请指定范围：--building "光大We谷A区" 或 --all');
  process.exit(1);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const sbHeaders = { apikey: SR, Authorization: `Bearer ${SR}`, 'Content-Type': 'application/json' };

async function loadCompanies() {
  const out = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    let url = `${SB}/rest/v1/companies?select=id,name,unified_code,address,established_on,address_since,building,building_id&order=name.asc,id.asc`;
    if (building) url += `&building=eq.${encodeURIComponent(building)}`;
    const res = await fetch(url, { headers: { ...sbHeaders, Range: `${from}-${from + pageSize - 1}` } });
    if (!res.ok) throw new Error(`读取企业失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

/* ---------------- 快查 MCP ---------------- */
function parseEventStream(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) { try { return JSON.parse(trimmed); } catch { /* SSE */ } }
  const data = []; let last = null;
  const flush = () => { if (data.length) { try { last = JSON.parse(data.join('\n')); } catch { /* ignore */ } data.length = 0; } };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    else if (line === '') flush();
  }
  flush();
  return last;
}
async function mcpRpc(body, sessionId, timeout = 25000) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'open-authorization': `Bearer ${KC}`, ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP_HTTP_${res.status}: ${text.slice(0, 160)}`);
  return { sessionId: res.headers.get('mcp-session-id'), payload: parseEventStream(text) };
}
let sessionId = null;
async function ensureSession() {
  if (sessionId) return sessionId;
  const init = await mcpRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'songshanhu-fill-address', version: '1.0.0' } } }, null, 15000);
  if (!init.sessionId) throw new Error('MCP_NO_SESSION');
  await mcpRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, init.sessionId, 10000);
  sessionId = init.sessionId;
  return sessionId;
}
async function callTool(toolId, params) {
  const sid = await ensureSession();
  const called = await mcpRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'call', arguments: { tool_id: toolId, params_to_tool: JSON.stringify(params) } } }, sid, 25000);
  const rpc = called.payload;
  if (rpc?.error) throw new Error(`MCP_RPC: ${rpc.error.message || 'unknown'}`);
  const text = rpc?.result?.content?.find(item => item?.type === 'text')?.text;
  if (!text) throw new Error('MCP_EMPTY');
  const outer = JSON.parse(text);
  return typeof outer.raw === 'string' ? JSON.parse(outer.raw) : outer;
}
async function fetchChangeRecords(company) {
  const code = String(company.unified_code || '').trim();
  const idParams = /^[0-9A-Z]{18}$/.test(code) ? { creditcode: code } : { corp_name: company.name };
  const rows = [];
  for (let page = 1; page <= 5; page++) {
    let inner;
    try {
      inner = await callTool('basic_get_change_record', { ...idParams, page, page_size: 50 });
    } catch (error) {
      sessionId = null; // 会话可能过期，重连一次
      inner = await callTool('basic_get_change_record', { ...idParams, page, page_size: 50 });
    }
    // 快查在 HTTP 200 里用 status_code 表示业务错误（如 418 IP非法、余额不足），不能当成「无变更记录」回退成立日期
    if (inner && inner.status_code !== undefined && ![0, 200].includes(Number(inner.status_code))) {
      throw new Error(`MCP_API_${inner.status_code}: ${String(inner.status_msg || '').slice(0, 80)}`);
    }
    const data = inner?.data ?? (inner?.status_code === undefined ? inner : null);
    const list = Array.isArray(data?.list) ? data.list : [];
    rows.push(...list);
    const total = Number(data?.total);
    if (!list.length || (Number.isFinite(total) && rows.length >= total) || list.length < 50) break;
  }
  return rows;
}

/* ---------------- 字段推导（与云函数保持一致） ---------------- */
function normalizeAddress(value) {
  return String(value ?? '').replace(/\s+/g, '').replace(/^广东省/, '').replace(/^东莞市/, '').replace(/[，,。.;；]/g, '').toLowerCase();
}
function addressMatches(a, b) {
  const x = normalizeAddress(a), y = normalizeAddress(b);
  if (!x || !y) return false;
  return x === y || (x.length >= 6 && y.length >= 6 && (x.includes(y) || y.includes(x)));
}
function deriveAddressSince(rows, currentAddress, establishedOn) {
  const changes = rows
    .filter(row => /地址变更/.test(String(row.chg_project ?? '')) || /地址变更|住所/.test(String(row.chg_project_commercial ?? '')))
    .filter(row => /^\d{4}-\d{2}-\d{2}$/.test(String(row.chg_date ?? '')))
    .sort((a, b) => String(b.chg_date).localeCompare(String(a.chg_date)));
  if (changes.length) {
    const matched = changes.find(row => addressMatches(row.after_chg, currentAddress));
    const pick = matched || changes[0];
    const date = String(pick.chg_date);
    const note = matched
      ? `快查变更记录：${date} 地址变更，由「${String(pick.pre_chg ?? '未知地址').slice(0, 120)}」迁入`
      : `快查变更记录：最近一次地址变更 ${date}（变更后地址与现登记地址不完全一致，建议核对）`;
    return { address_since: date, source: '地址变更', note: note.slice(0, 300) };
  }
  if (establishedOn && /^\d{4}-\d{2}-\d{2}$/.test(establishedOn)) {
    return { address_since: establishedOn, source: '成立日期', note: '无地址变更记录，按成立日期推测' };
  }
  return null;
}
async function saveCompany(company, derived) {
  const res = await fetch(`${SB}/rest/v1/companies?id=eq.${encodeURIComponent(company.id)}`, {
    method: 'PATCH',
    headers: { ...sbHeaders, Prefer: 'return=minimal' },
    body: JSON.stringify({ address_since: derived.address_since, address_since_source: derived.source, address_since_note: derived.note }),
  });
  if (!res.ok) throw new Error(`写入失败 HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
}

/* ---------------- 主流程 ---------------- */
const companies = await loadCompanies();
const pending = companies.filter(c => force || !c.address_since);
console.log(`范围：${building ? '楼栋「' + building + '」' : '全部企业'} · 共 ${companies.length} 家，已有登记日期 ${companies.length - pending.length} 家，待处理 ${pending.length} 家`);
if (dryRun) {
  console.log(`[dry-run] 预计查询 ${Math.min(pending.length, limit)} 家，约 ${(Math.min(pending.length, limit) * 0.05).toFixed(2)} 元；未发起任何请求。`);
  process.exit(0);
}
const targets = pending.slice(0, limit);
const stats = { total: targets.length, change: 0, established: 0, none: 0, failed: 0 };
let index = 0;
for (const company of targets) {
  index++;
  try {
    const rows = await fetchChangeRecords(company);
    const derived = deriveAddressSince(rows, company.address, company.established_on);
    if (!derived) {
      stats.none++;
      console.log(`[${index}/${targets.length}] 跳过（无地址变更且无成立日期）：${company.name}`);
    } else {
      await saveCompany(company, derived);
      if (derived.source === '地址变更') stats.change++; else stats.established++;
      console.log(`[${index}/${targets.length}] ${derived.address_since} (${derived.source}) · ${company.name}`);
    }
  } catch (error) {
    stats.failed++;
    console.error(`[${index}/${targets.length}] 失败：${company.name} · ${error instanceof Error ? error.message : error}`);
  }
  await sleep(delayMs);
}
console.log(`\n完成：共 ${stats.total} 家 | 地址变更 ${stats.change} 家 | 按成立日期 ${stats.established} 家 | 无日期 ${stats.none} 家 | 失败 ${stats.failed} 家`);
console.log(`约消耗快查查询 ${stats.change + stats.established + stats.none + stats.failed} 次，约 ${((stats.change + stats.established + stats.none + stats.failed) * 0.05).toFixed(2)} 元`);
