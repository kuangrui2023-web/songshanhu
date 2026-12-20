/* 本机联系资料（客户编号凭据）、匿名留言回执、账号留言记录与浏览记录 */
const api = require('./api');
const auth = require('./auth');
const fmt = require('./format');

const RECEIPT_KEY = 'site_customer_receipt_v1';
const VISITOR_KEY = 'ss_mini_visitor_v1';
const MSG_KEY = 'ss_mini_messages_v1';
const VIEWED_KEY = 'ss_mini_viewed_v1';

function readStorage(key, fallback) {
  try {
    const value = wx.getStorageSync(key);
    return value === '' || value === undefined || value === null ? fallback : value;
  } catch (e) { return fallback; }
}
function writeStorage(key, value) {
  try { wx.setStorageSync(key, value); return true; } catch (e) { return false; }
}

function getReceipt() {
  let value = readStorage(RECEIPT_KEY, '');
  if (!/^[a-f0-9]{64}$/.test(String(value || ''))) {
    value = api.randomHex(64);
    writeStorage(RECEIPT_KEY, value);
  }
  return value;
}

function getVisitor() {
  const v = readStorage(VISITOR_KEY, null);
  return v && typeof v === 'object' ? v : null;
}
function saveVisitor(visitor) { writeStorage(VISITOR_KEY, visitor); return visitor; }
function clearVisitor() {
  try { wx.removeStorageSync(VISITOR_KEY); } catch (e) { /* ignore */ }
}
function hasProfile() { return Boolean(getVisitor() && getVisitor().customerCode); }

async function saveProfile(nickname, phone, consent) {
  const receipt = getReceipt();
  const result = await api.saveCustomerProfile(receipt, nickname, phone, '', consent === true);
  if (!result || !/^KH\d{8,}$/.test(result.code || '')) throw new Error('云端结果尚未确认，请重试；不会重复生成编号。');
  const prev = getVisitor() || { company: null, needs: [] };
  const visitor = Object.assign({}, prev, {
    id: prev.id || api.uuid(),
    nick: nickname,
    phone,
    customerCode: result.code,
    profileCreatedAt: result.created_at || '',
    profileUpdatedAt: result.updated_at || '',
    createdAt: prev.createdAt || fmt.fmtDateTime(new Date())
  });
  saveVisitor(visitor);
  return visitor;
}

/* ---------------- 本机留言回执 ---------------- */
function getLocalMessages() {
  const list = readStorage(MSG_KEY, []);
  return Array.isArray(list) ? list : [];
}
function saveLocalMessages(list) {
  writeStorage(MSG_KEY, (Array.isArray(list) ? list : []).slice(-80));
}
function parseContent(payload) {
  const raw = String(payload.request_text || '');
  const m = /^【([^】]{1,20})】([\s\S]*)$/.exec(raw);
  const kind = payload.kind || 'inquiry';
  const type = m ? m[1] : (kind === 'company' ? '企业资料' : kind === 'need' ? '选址需求' : '在线咨询');
  const content = m ? m[2] : raw;
  return { type, content };
}
function accountRowToMessage(row) {
  const parsed = parseContent({ request_text: row.request_text, kind: row.kind });
  return {
    id: row.id,
    receipt: row.receipt,
    details: row.details || {},
    listingId: row.listing_id || null,
    listingTitle: row.listing_title || '',
    visitorId: null,
    accountOwned: true,
    name: row.contact || '',
    phone: row.phone || '',
    type: parsed.type,
    kind: row.kind || 'inquiry',
    content: parsed.content,
    createdAt: fmt.fmtDateTime(row.created_at),
    status: row.status || 'pending',
    reply: row.reply || '',
    repliedAt: row.replied_at ? fmt.fmtDateTime(row.replied_at) : ''
  };
}

async function submitInquiry(payload) {
  let token = null;
  if (auth.isLoggedIn()) {
    token = await auth.accessToken();
    if (!token) throw new Error('登录已过期，请重新登录后再提交。填写内容已保留');
  }
  const delivered = await api.submitInquiry(payload, token);
  const parsed = parseContent(payload);
  const msg = {
    id: delivered.id,
    receipt: delivered.receipt,
    requestSignature: delivered.requestSignature,
    details: payload.details || {},
    listingId: payload.listing_id || null,
    visitorId: (getVisitor() && getVisitor().id) || '',
    name: payload.contact,
    phone: payload.phone,
    type: parsed.type,
    kind: payload.kind || 'inquiry',
    content: parsed.content,
    createdAt: fmt.fmtDateTime(new Date()),
    status: 'pending',
    reply: '',
    repliedAt: ''
  };
  const list = getLocalMessages();
  if (!list.some(m => m.id === msg.id)) list.push(msg);
  saveLocalMessages(list);
  if (!getVisitor()) {
    const visitor = {
      id: api.uuid(), nick: payload.contact, phone: payload.phone,
      company: payload.kind === 'company' ? (payload.details || null) : null,
      needs: [], createdAt: fmt.fmtDateTime(new Date())
    };
    saveVisitor(visitor);
  }
  return { delivered, message: msg };
}

async function syncLocalMessages() {
  let list = getLocalMessages();
  if (!list.length) return list;
  const results = await Promise.allSettled(list.map(m => api.readReply(m.receipt)));
  const next = [];
  let changed = false;
  list.forEach((m, i) => {
    const r = results[i];
    if (r.status !== 'fulfilled' || !r.value) { next.push(m); return; }
    const result = r.value;
    if (result.withdrawn) { changed = true; return; }
    if (result.status !== m.status || result.reply !== m.reply || result.replied_at !== m.repliedAt) {
      changed = true;
      next.push(Object.assign({}, m, {
        status: result.status || m.status,
        reply: result.reply || '',
        repliedAt: result.replied_at ? fmt.fmtDateTime(result.replied_at) : ''
      }));
    } else next.push(m);
  });
  if (changed) saveLocalMessages(next);
  return next;
}

async function withdrawMessage(message) {
  if (!message || !message.id || !message.receipt) throw new Error('缺少留言回执，无法撤回。');
  await api.withdrawInquiry(message.id, message.receipt);
  saveLocalMessages(getLocalMessages().filter(m => m.id !== message.id));
  return true;
}

/* ---------------- 浏览记录 ---------------- */
function getViewed() {
  const ids = readStorage(VIEWED_KEY, []);
  return Array.isArray(ids) ? ids : [];
}
function addViewed(id) {
  if (!id) return;
  const ids = getViewed().filter(x => x !== id);
  ids.unshift(id);
  writeStorage(VIEWED_KEY, ids.slice(0, 20));
}

module.exports = {
  getReceipt, getVisitor, saveVisitor, clearVisitor, hasProfile, saveProfile,
  getLocalMessages, saveLocalMessages, accountRowToMessage, submitInquiry,
  syncLocalMessages, withdrawMessage, getViewed, addViewed
};
