const config = require('./config');

const cache = {
  settings: null,
  listings: null,
  buildings: null,
  units: null,
  companies: null,
  scopes: {}
};
const pending = {};

/* ---------------- 基础工具 ---------------- */
function uuid() {
  let d = Date.now();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (d + Math.random() * 16) % 16 | 0;
    d = Math.floor(d / 16);
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}
function randomHex(length) {
  let out = '';
  while (out.length < length) out += Math.floor(Math.random() * 16).toString(16);
  return out.slice(0, length);
}
function getHeader(token, extra) {
  return Object.assign({
    apikey: config.supabaseKey,
    Authorization: 'Bearer ' + (token || config.supabaseKey),
    'Content-Type': 'application/json'
  }, extra || {});
}
function headerValue(header, name) {
  const lower = name.toLowerCase();
  for (const k in (header || {})) if (k.toLowerCase() === lower) return header[k];
  return '';
}

function request(path, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    wx.request({
      url: config.supabaseUrl + path,
      method: o.method || 'GET',
      data: o.data,
      header: getHeader(o.token, o.header),
      timeout: o.timeout || 25000,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) { resolve(res); return; }
        const data = res.data || {};
        const message = data.message || data.msg || data.error_description || data.error || ('请求失败（' + res.statusCode + '）');
        const err = new Error(String(message));
        err.statusCode = res.statusCode;
        err.code = data.code || data.error_code || '';
        reject(err);
      },
      fail(err) {
        const msg = String((err && err.errMsg) || '');
        reject(new Error(/timeout/i.test(msg) ? '连接超时，请检查网络后重试。' : '网络连接失败，请检查网络后重试。'));
      }
    });
  });
}

function rpc(name, body, token, timeout) {
  return request('/rest/v1/rpc/' + name, { method: 'POST', data: body || {}, token, timeout: timeout || 30000 }).then(r => r.data);
}

/* ---------------- 设置 ---------------- */
async function loadSettings(force) {
  if (cache.settings && !force) return cache.settings;
  if (pending.settings && !force) return pending.settings;
  pending.settings = request('/rest/v1/site_settings?select=*&id=eq.true', { timeout: 10000 }).then(res => {
    const row = Array.isArray(res.data) && res.data[0] ? res.data[0] : {};
    cache.settings = {
      siteName: row.platform_name || config.siteName,
      hotline: row.hotline || config.hotline,
      shareTitle: row.share_title || '',
      shareDescription: row.share_description || '',
      shareImage: row.share_image || ''
    };
    return cache.settings;
  }).catch(() => ({ siteName: config.siteName, hotline: config.hotline, shareTitle: '', shareDescription: '', shareImage: '' }))
    .finally(() => { pending.settings = null; });
  return pending.settings;
}

/* ---------------- 房源 ---------------- */
function normalizeListing(row, hotline) {
  const photos = Array.isArray(row.images) ? row.images.map(String).filter(Boolean) : [];
  const videos = Array.isArray(row.videos) ? row.videos.map(String).filter(Boolean) : [];
  return {
    id: row.id,
    listingCode: row.listing_code || '',
    title: row.title || '',
    region: row.region || '',
    parkName: row.region || '',
    building: row.building || '',
    room: row.room || '',
    floor: row.floor || '',
    area: Number(row.area) || 0,
    rent: row.price === null || row.price === undefined ? null : Number(row.price),
    propertyFee: row.fee === null || row.fee === undefined ? null : Number(row.fee),
    orientation: row.facing || '待补充',
    decoration: row.decoration || '待补充',
    layout: row.layout || '待补充',
    usage: row.category || '写字楼',
    photos,
    videos,
    desc: row.description || '',
    contact: row.contact_name || '招商顾问',
    phone: row.contact_phone || hotline || config.hotline,
    wechat: row.wechat || '',
    videoChannel: row.video_channel || '',
    agentFee: typeof row.has_agent_fee === 'boolean' ? row.has_agent_fee : null,
    paymentTerms: row.payment_terms || '',
    freeRentPeriod: row.free_rent_period || '',
    facilities: row.supporting_facilities || '',
    address: row.address || '',
    tag: row.tag || '',
    views: Number(row.views) || 0,
    firstPublishedAt: row.first_published_at || null,
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || row.created_at || '',
    additionalFields: [
      ['适配行业', row.compatible_industries], ['层高', row.factory_height], ['承重', row.factory_load],
      ['配电', row.factory_power], ['消防', row.fire_rating], ['环评', row.environmental_requirements],
      ['行车支撑（牛角）', row.has_crane_support], ['货梯载重', row.freight_elevator_load],
      ['货梯尺寸', row.freight_elevator_size], ['客梯', row.has_passenger_elevator], ['上下水', row.has_water]
    ].filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([label, value]) => [label, typeof value === 'boolean' ? (value ? '有' : '无') : value])
  };
}

async function loadListings(force) {
  if (cache.listings && !force) return cache.listings;
  if (pending.listings && !force) return pending.listings;
  pending.listings = (async () => {
    const settings = await loadSettings();
    const res = await request('/rest/v1/public_listings?select=*&order=created_at.desc&limit=200', { timeout: 30000 });
    const rows = Array.isArray(res.data) ? res.data : [];
    cache.listings = rows.map(row => normalizeListing(row, settings.hotline));
    return cache.listings;
  })().finally(() => { pending.listings = null; });
  return pending.listings;
}

/* ---------------- 楼栋 / 空置单元 ---------------- */
async function loadBuildings(force) {
  if (cache.buildings && !force) return cache.buildings;
  if (pending.buildings && !force) return pending.buildings;
  pending.buildings = request('/rest/v1/public_buildings?select=*&order=sort_order.asc,name.asc&limit=500', { timeout: 20000 }).then(res => {
    const rows = Array.isArray(res.data) ? res.data : [];
    cache.buildings = rows.map(row => ({
      id: row.id,
      name: String(row.name || '').trim(),
      region: row.region || '',
      address: row.address || '',
      floorsCount: row.floors_count === null || row.floors_count === undefined ? null : Number(row.floors_count),
      towers: Array.isArray(row.towers) ? row.towers.map(t => String(t).trim()).filter(Boolean) : [],
      coverUrl: row.cover_url || '',
      description: row.description || '',
      highlights: Array.isArray(row.highlights) ? row.highlights.filter(Boolean) : [],
      sortOrder: Number(row.sort_order || 0),
      updatedAt: row.updated_at || ''
    }));
    return cache.buildings;
  }).finally(() => { pending.buildings = null; });
  return pending.buildings;
}

async function loadUnits(force) {
  if (cache.units && !force) return cache.units;
  if (pending.units && !force) return pending.units;
  pending.units = request('/rest/v1/public_building_units?select=*&order=floor_no.desc.nullslast,room.asc&limit=5000', { timeout: 30000 }).then(res => {
    const rows = Array.isArray(res.data) ? res.data : [];
    cache.units = rows.map(row => ({
      id: row.id,
      buildingId: row.building_id,
      floor: String(row.floor || '').trim(),
      floorNo: row.floor_no === null || row.floor_no === undefined ? null : Number(row.floor_no),
      tower: row.tower || '',
      unit: row.unit || '',
      listingId: row.listing_id || '',
      room: row.room || '',
      area: row.area === null || row.area === undefined ? null : Number(row.area),
      rent: row.rent === null || row.rent === undefined ? null : Number(row.rent),
      fee: row.fee === null || row.fee === undefined ? null : Number(row.fee),
      orientation: row.orientation || '',
      decoration: row.decoration || '',
      status: row.status || 'vacant',
      note: row.note || ''
    }));
    return cache.units;
  }).finally(() => { pending.units = null; });
  return pending.units;
}

/* ---------------- 公开工商登记企业 ---------------- */
const COMPANY_LIST_FIELDS = 'id,name,park,building,building_id,room,floor,tower,unit,tenancy_status,industry,status,established_on,established_year,registered_capital,employee_band,legal_representative,phone,email,unified_code,address,website,tags,updated_at';

function normalizeCompany(row) {
  const name = String(row.name || '').trim();
  const item = {
    id: row.id,
    name,
    park: row.park || '',
    building: row.building || '',
    buildingId: row.building_id || '',
    room: row.room || '',
    floor: row.floor || '',
    tower: row.tower || '',
    unit: row.unit || '',
    tenancyStatus: row.tenancy_status || '',
    industry: row.industry || '',
    status: row.status || '',
    establishedOn: row.established_on || '',
    establishedYear: row.established_year || null,
    capital: row.registered_capital === null || row.registered_capital === undefined ? null : Number(row.registered_capital),
    size: row.employee_band || '',
    legal: row.legal_representative || '',
    phone: row.phone || '',
    email: row.email || '',
    code: row.unified_code || '',
    address: row.address || '',
    scope: row.business_scope || cache.scopes[row.id] || '',
    website: row.website || '',
    tags: Array.isArray(row.tags) ? row.tags.filter(Boolean) : [],
    updatedAt: row.updated_at || ''
  };
  item.searchKey = [item.name, item.industry, item.address, item.building, item.floor, item.room, item.park, item.legal, item.tags.join(' ')]
    .join(' ').toLowerCase();
  return item;
}

async function loadCompanies(force) {
  if (cache.companies && !force) return cache.companies;
  if (pending.companies && !force) return pending.companies;
  pending.companies = (async () => {
    const PAGE_SIZE = 1000;
    const fetchPage = async (from) => {
      const header = { Range: `${from}-${from + PAGE_SIZE - 1}` };
      if (from === 0) header.Prefer = 'count=exact';
      const res = await request('/rest/v1/public_companies?select=' + COMPANY_LIST_FIELDS + '&order=name.asc,id.asc', { header, timeout: 60000 });
      const rows = Array.isArray(res.data) ? res.data : [];
      const range = headerValue(res.header, 'content-range');
      const m = String(range).match(/\/(\d+)$/);
      return { rows, total: m ? Number(m[1]) : null };
    };
    const first = await fetchPage(0);
    let all = first.rows.slice();
    const total = first.total;
    if (total && total > PAGE_SIZE) {
      const jobs = [];
      for (let from = PAGE_SIZE; from < total; from += PAGE_SIZE) jobs.push(fetchPage(from));
      const pages = await Promise.all(jobs);
      pages.forEach(p => { all = all.concat(p.rows); });
    } else if (!total && first.rows.length === PAGE_SIZE) {
      for (let from = PAGE_SIZE; from < 50000; from += PAGE_SIZE) {
        const page = await fetchPage(from);
        all = all.concat(page.rows);
        if (page.rows.length < PAGE_SIZE) break;
      }
    }
    const seen = new Set();
    all = all.filter(row => { if (!row || seen.has(row.id)) return false; seen.add(row.id); return true; });
    cache.companies = all.map(normalizeCompany);
    return cache.companies;
  })().finally(() => { pending.companies = null; });
  return pending.companies;
}

async function getCompanyScope(id) {
  if (!id) return '';
  if (Object.prototype.hasOwnProperty.call(cache.scopes, id)) return cache.scopes[id];
  try {
    const res = await request('/rest/v1/public_companies?select=business_scope&id=eq.' + encodeURIComponent(id), { timeout: 20000 });
    const row = Array.isArray(res.data) && res.data[0];
    cache.scopes[id] = (row && row.business_scope) || '';
  } catch (e) {
    cache.scopes[id] = '';
  }
  return cache.scopes[id];
}

async function getCompanyById(id) {
  if (!id) return null;
  const cached = cache.companies && cache.companies.find(c => c.id === id);
  if (cached) return cached;
  const res = await request('/rest/v1/public_companies?select=*&id=eq.' + encodeURIComponent(id) + '&limit=1', { timeout: 20000 });
  const row = Array.isArray(res.data) && res.data[0];
  return row ? normalizeCompany(row) : null;
}

/* ---------------- 留言 / 客户资料回执 ---------------- */
function getRequestId(signature) {
  const KEY = 'ss_mini_request_map_v1';
  let map = {};
  try { map = wx.getStorageSync(KEY) || {}; } catch (e) { map = {}; }
  if (!map[signature]) {
    map[signature] = uuid();
    if (Object.keys(map).length > 30) {
      const keep = Object.keys(map).slice(-20);
      const next = {};
      keep.forEach(k => { next[k] = map[k]; });
      map = next;
    }
    try { wx.setStorageSync(KEY, map); } catch (e) { /* ignore */ }
  }
  return map[signature];
}
function clearRequestId(signature) {
  const KEY = 'ss_mini_request_map_v1';
  try {
    const map = wx.getStorageSync(KEY) || {};
    delete map[signature];
    wx.setStorageSync(KEY, map);
  } catch (e) { /* ignore */ }
}

async function submitInquiry(payload, token) {
  const signature = JSON.stringify(payload);
  const body = Object.assign({}, payload, { client_request_id: getRequestId(signature) });
  const result = await rpc('submit_site_inquiry', { p_payload: body }, token, 30000);
  if (!result || !result.id || !result.receipt) throw new Error('未收到提交回执，请重试。');
  clearRequestId(signature);
  return Object.assign({}, result, { requestSignature: signature });
}
function readReply(receipt) {
  return rpc('read_site_reply', { p_receipt: receipt }, null, 15000);
}
function withdrawInquiry(id, receipt) {
  return rpc('withdraw_site_inquiry', { p_id: id, p_receipt: receipt }, null, 15000);
}
function saveCustomerProfile(receipt, nickname, phone, avatar, consent) {
  return rpc('save_site_customer_profile', {
    p_receipt: receipt, p_nickname: nickname, p_phone: phone, p_avatar: avatar || '', p_consent: consent === true
  }, null, 25000);
}

/* ---------------- 匿名访问统计 ---------------- */
function storageUuid(key) {
  let value = '';
  try { value = wx.getStorageSync(key) || ''; } catch (e) { value = ''; }
  if (!value) {
    value = uuid();
    try { wx.setStorageSync(key, value); } catch (e) { /* ignore */ }
  }
  return value;
}
function recordEvent(kind, listingId) {
  const visitor = storageUuid('ss_mini_visitor_id');
  const session = storageUuid('ss_mini_session_id');
  return rpc('record_site_event', { p_visitor: visitor, p_session: session, p_kind: kind, p_listing: listingId || null }, null, 10000).catch(() => null);
}

/* ---------------- AI 找房（SSE 流式） ---------------- */
function makeUtf8Decoder() {
  let pendingBytes = [];
  return function decode(buffer) {
    let bytes;
    if (typeof buffer === 'string') return buffer;
    if (buffer instanceof ArrayBuffer) bytes = Array.from(new Uint8Array(buffer));
    else if (ArrayBuffer.isView(buffer)) bytes = Array.from(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));
    else if (Array.isArray(buffer)) bytes = buffer;
    else return '';
    bytes = pendingBytes.concat(bytes);
    pendingBytes = [];
    let out = '';
    let i = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
      else if (b >= 0xC0 && b < 0xE0) {
        if (i + 1 >= bytes.length) break;
        out += String.fromCharCode(((b & 0x1F) << 6) | (bytes[i + 1] & 0x3F)); i += 2;
      } else if (b >= 0xE0 && b < 0xF0) {
        if (i + 2 >= bytes.length) break;
        out += String.fromCharCode(((b & 0x0F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F)); i += 3;
      } else if (b >= 0xF0) {
        if (i + 3 >= bytes.length) break;
        const cp = (((b & 0x07) << 18) | ((bytes[i + 1] & 0x3F) << 12) | ((bytes[i + 2] & 0x3F) << 6) | (bytes[i + 3] & 0x3F)) - 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF)); i += 4;
      } else { i += 1; }
    }
    pendingBytes = bytes.slice(i);
    return out;
  };
}

function aiSearch(options) {
  const opts = options || {};
  const query = String(opts.query || '').trim();
  const history = Array.isArray(opts.history) ? opts.history.slice(-3) : [];
  const filters = {};
  ['usage', 'park', 'rent', 'area', 'orientation', 'decoration', 'layout'].forEach(k => {
    const v = opts.filters && opts.filters[k];
    if (v && v !== '全部') filters[k] = String(v);
  });
  return new Promise((resolve, reject) => {
    let buffer = '', result = null, settled = false, task = null, timer = null;
    const decode = makeUtf8Decoder();
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (task && task.abort) { try { task.abort(); } catch (e) { /* ignore */ } }
      fn(value);
    };
    const handleEvent = (event, data) => {
      if (event === 'stage' && data && data.state && typeof opts.onStage === 'function') opts.onStage(data.state);
      if (event === 'error') finish(reject, new Error((data && data.message) || 'AI 暂时未能完成请求。'));
      if (event === 'result' && data) result = data;
    };
    const feed = (text) => {
      buffer += text;
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const lines = block.split('\n');
        let event = 'message';
        const dataLines = [];
        lines.forEach(line => {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        });
        if (!dataLines.length) continue;
        try { handleEvent(event, JSON.parse(dataLines.join('\n'))); } catch (e) { /* ignore malformed block */ }
      }
    };
    task = wx.request({
      url: config.supabaseUrl + '/functions/v1/ai-search',
      method: 'POST',
      enableChunked: true,
      timeout: 50000,
      header: { apikey: config.supabaseKey, Authorization: 'Bearer ' + config.supabaseKey, 'Content-Type': 'application/json' },
      data: { query, history, filters },
      success(res) {
        if (settled) return;
        if (res.statusCode >= 400) {
          const data = res.data || {};
          finish(reject, new Error(data.message || 'AI 服务暂时无法连接，请稍后重试。'));
          return;
        }
        if (!result && typeof res.data === 'string') feed(res.data);
        if (!result) { finish(reject, new Error('AI 没有返回完整结果，请重试。')); return; }
        finish(resolve, Object.assign({}, result, {
          reply: result.reply || '',
          matches: Array.isArray(result.matches) ? result.matches : [],
          summary: Array.isArray(result.summary) ? result.summary : [],
          ids: Array.isArray(result.ids) ? result.ids : []
        }));
      },
      fail(err) {
        finish(reject, new Error((err && err.errMsg && /timeout/i.test(err.errMsg)) ? 'AI 响应超时，请重试或使用筛选。' : '暂时无法连接 AI 服务，请检查网络后重试。'));
      }
    });
    if (task && task.onChunkReceived) {
      task.onChunkReceived(res => {
        if (settled) return;
        try { feed(decode(res.data)); } catch (e) { /* ignore */ }
        if (result) {
          finish(resolve, Object.assign({}, result, {
            reply: result.reply || '',
            matches: Array.isArray(result.matches) ? result.matches : [],
            summary: Array.isArray(result.summary) ? result.summary : [],
            ids: Array.isArray(result.ids) ? result.ids : []
          }));
        }
      });
    }
    timer = setTimeout(() => finish(reject, new Error('AI 响应超时，请重试或使用筛选。')), 25000);
  });
}

module.exports = {
  config, uuid, randomHex, request, rpc,
  loadSettings, loadListings, loadBuildings, loadUnits, loadCompanies, getCompanyScope, getCompanyById,
  submitInquiry, readReply, withdrawInquiry, saveCustomerProfile, recordEvent, aiSearch
};
