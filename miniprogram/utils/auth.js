/* 客户邮箱账号：注册 / 登录 / 刷新 / 退出 / 找回密码 / 修改密码 / 我的留言 */
const config = require('./config');

const STORAGE_KEY = 'songshanhu_customer_session_v1';
let refreshPromise = null;

function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.access_token !== 'string' || !raw.access_token) return null;
  if (typeof raw.refresh_token !== 'string' || !raw.refresh_token) return null;
  return {
    access_token: raw.access_token,
    refresh_token: raw.refresh_token,
    expires_at: Number(raw.expires_at) || 0,
    user: {
      id: String(raw.user && raw.user.id || ''),
      email: String(raw.user && raw.user.email || '')
    },
    saved_at: Number(raw.saved_at) || Date.now()
  };
}

function read() {
  try { return normalize(wx.getStorageSync(STORAGE_KEY) || null); }
  catch (e) { return null; }
}
function write(session) {
  try {
    if (session) wx.setStorageSync(STORAGE_KEY, session);
    else wx.removeStorageSync(STORAGE_KEY);
  } catch (e) { /* ignore */ }
}

function messageFor(status, data) {
  const code = String(data && (data.code || data.error_code) || '');
  const raw = String(data && (data.msg || data.error_description || data.message) || '');
  if (status === 429 || code.indexOf('rate_limit') > -1) return '操作过于频繁，请稍后再试。';
  switch (code) {
    case 'invalid_credentials': return '邮箱或密码不正确。';
    case 'email_not_confirmed': return '该邮箱还没有完成验证，请查收验证邮件。';
    case 'user_already_exists':
    case 'email_exists': return '该邮箱已注册，请直接登录或使用「忘记密码」。';
    case 'weak_password': return '密码强度不足，请至少使用 8 位字符。';
    case 'same_password': return '新密码不能与当前密码相同。';
    case 'signup_disabled': return '暂未开放邮箱注册，请联系招商顾问。';
    case 'email_address_invalid': return '邮箱格式不正确。';
    case 'over_email_send_rate_limit': return '邮件发送过于频繁，请稍后再试。';
    case 'otp_expired':
    case 'token_expired': return '重置链接已失效，请重新获取。';
    case 'session_not_found': return '登录已失效，请重新登录。';
  }
  if (/invalid login credentials/i.test(raw)) return '邮箱或密码不正确。';
  if (/already registered|already exists/i.test(raw)) return '该邮箱已注册，请直接登录或使用「忘记密码」。';
  if (/password.*(short|weak|characters)/i.test(raw)) return '密码强度不足，请至少使用 8 位字符。';
  if (status === 401) return '登录已失效，请重新登录。';
  if (status === 403) return '没有权限执行此操作。';
  return raw || '操作未完成，请稍后重试。';
}

function request(path, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const header = { apikey: config.supabaseKey };
    if (o.token) header.Authorization = 'Bearer ' + o.token;
    if (o.body !== undefined) header['Content-Type'] = 'application/json';
    wx.request({
      url: config.supabaseUrl + path,
      method: o.method || 'GET',
      header,
      data: o.body,
      timeout: o.timeout || 20000,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) { resolve(res.data); return; }
        const err = new Error(messageFor(res.statusCode, res.data));
        err.statusCode = res.statusCode;
        err.code = String((res.data && (res.data.code || res.data.error_code)) || '');
        reject(err);
      },
      fail(err) {
        const msg = String((err && err.errMsg) || '');
        reject(new Error(/timeout/i.test(msg) ? '连接超时，请检查网络后重试。' : '网络连接失败，请检查网络后重试。'));
      }
    });
  });
}

function sessionFrom(data, previous) {
  const payload = data && data.session && data.session.access_token ? data.session : data;
  if (!payload || !payload.access_token || !payload.refresh_token) return null;
  return normalize({
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_at: Date.now() + (Number(payload.expires_in) || 3600) * 1000,
    user: {
      id: payload.user && payload.user.id || previous && previous.user && previous.user.id || '',
      email: payload.user && payload.user.email || previous && previous.user && previous.user.email || ''
    },
    saved_at: Date.now()
  });
}

function current() { return read(); }
function currentUser() { const s = read(); return s ? s.user : null; }
function isLoggedIn() { return Boolean(read()); }

async function signIn(email, password) {
  const data = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email: String(email).trim().toLowerCase(), password: String(password) }
  });
  const session = sessionFrom(data);
  if (!session) throw new Error('登录结果异常，请重试。');
  write(session);
  return session;
}

async function signUp(email, password) {
  const data = await request('/auth/v1/signup', {
    method: 'POST',
    body: { email: String(email).trim().toLowerCase(), password: String(password) }
  });
  const session = sessionFrom(data);
  if (session) { write(session); return { session, needsConfirm: false }; }
  return { session: null, needsConfirm: true, user: data && data.user || data || null };
}

async function refreshSession(stale) {
  const latest = read();
  if (latest && latest.expires_at - Date.now() > 60000) return latest.access_token;
  const session = latest || stale;
  if (!session) return null;
  try {
    const data = await request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: { refresh_token: session.refresh_token }
    });
    const next = sessionFrom(data, session);
    if (!next) throw new Error('登录已失效，请重新登录。');
    write(next);
    return next.access_token;
  } catch (error) {
    const now = read();
    if (now && (now.refresh_token !== session.refresh_token || now.access_token !== session.access_token)) return now.access_token;
    if (error.statusCode === 400 || error.statusCode === 401 || error.statusCode === 403) write(null);
    return null;
  }
}

async function accessToken() {
  const session = read();
  if (!session) return null;
  if (session.expires_at - Date.now() > 60000) return session.access_token;
  if (!refreshPromise) refreshPromise = refreshSession(session).finally(() => { refreshPromise = null; });
  return refreshPromise;
}

async function signOut() {
  const session = read();
  write(null);
  if (session && session.access_token) {
    try { await request('/auth/v1/logout', { method: 'POST', token: session.access_token, timeout: 8000 }); } catch (e) { /* ignore */ }
  }
  return true;
}

async function recover(email) {
  await request('/auth/v1/recover?redirect_to=' + encodeURIComponent(config.resetUrl), {
    method: 'POST',
    body: { email: String(email).trim().toLowerCase() }
  });
  return true;
}

async function updatePassword(password) {
  const token = await accessToken();
  if (!token) throw new Error('登录已失效，请重新登录后再修改密码。');
  await request('/auth/v1/user', { method: 'PUT', token, body: { password: String(password) } });
  return true;
}

async function listMyInquiries() {
  const token = await accessToken();
  if (!token) throw new Error('登录已失效，请重新登录。');
  const data = await request('/rest/v1/rpc/list_my_inquiries', { method: 'POST', token, body: {} });
  return Array.isArray(data) ? data : [];
}

module.exports = {
  STORAGE_KEY, current, currentUser, isLoggedIn, signIn, signUp, signOut, accessToken,
  recover, updatePassword, listMyInquiries
};
