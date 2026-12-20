const config = require('./config');

const HOTLINE_FALLBACK = config.hotline;
const SERVICE_HOURS = config.serviceHours;

function maskPhone(phone) {
  return String(phone || '').replace(/(\d{3})\d{4}(\d{4})/, '$1****$2');
}

function fmtDateTime(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function dateText(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return value || '';
  return `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日`;
}

function moneyWan(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '未公示';
  const v = Number(value);
  if (v >= 10000) {
    const yi = v / 10000;
    return (Number.isInteger(yi) ? yi : yi.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')) + ' 亿元';
  }
  return (Number.isInteger(v) ? v : v.toFixed(2)) + ' 万元';
}

function numberText(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

function areaText(units) {
  const total = (units || []).reduce((sum, u) => sum + (Number(u.area) || 0), 0);
  return total ? numberText(total) + '㎡' : '—';
}

function initial(name, fallback) {
  const clean = String(name || '').replace(/^(东莞市|深圳市|广东省|广东|上海|广州)/, '').replace(/[（(].*?[)）]/g, '');
  return (clean || String(name || '') || fallback || '松').slice(0, 1);
}

function shortIndustry(name) {
  return String(name || '未分类')
    .replace('科技推广和应用服务业', '科技推广')
    .replace('软件和信息技术服务业', '软件与信息')
    .replace('计算机、通信和其他电子设备制造业', '电子设备制造')
    .replace('商务服务业', '商务服务')
    .replace('研究和试验发展', '研发试验')
    .replace('专业技术服务业', '专业技术服务')
    .replace('餐饮业', '餐饮')
    .replace('通用设备制造业', '通用设备')
    .replace('专用设备制造业', '专用设备')
    .replace('电气机械和器材制造业', '电气机械')
    .replace('批发业', '批发')
    .replace('零售业', '零售');
}

function yearText(item) {
  if (!item) return '';
  if (item.establishedYear) return item.establishedYear + ' 年成立';
  if (item.establishedOn) return String(item.establishedOn).slice(0, 4) + ' 年成立';
  return '';
}

function safeImage(url) {
  const text = String(url || '').trim();
  return /^https?:\/\//i.test(text) ? text : '';
}

function normalizeText(value) {
  return String(value || '').replace(/[\s·・]/g, '').toLowerCase();
}

function sameBuilding(a, b) {
  const x = normalizeText(a), y = normalizeText(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x));
}

function hotlineOf(settings) {
  return (settings && settings.hotline) || HOTLINE_FALLBACK;
}

module.exports = {
  HOTLINE_FALLBACK, SERVICE_HOURS, maskPhone, fmtDateTime, dateText, moneyWan, numberText, areaText,
  initial, shortIndustry, yearText, safeImage, normalizeText, sameBuilding, hotlineOf
};
