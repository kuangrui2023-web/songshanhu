/* 费用计算（元/㎡·月 × 面积），每项四舍五入到分后相加。 */
function toNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function monthlyCharge(area, rate) {
  const a = toNumber(area), b = toNumber(rate);
  if (a === null || a <= 0 || b === null) return null;
  // 先乘后加微小偏移，再四舍五入到分（普通正数场景与网页端结果一致）
  const cents = Math.floor(a * b * 100 + 0.5 + 1e-7);
  return Number.isSafeInteger(cents) ? cents : null;
}

function calculate(area, rent, fee) {
  const rentCents = monthlyCharge(area, rent);
  const feeCents = monthlyCharge(area, fee);
  const totalCents = rentCents !== null && feeCents !== null ? rentCents + feeCents : null;
  return { rentCents, feeCents, totalCents };
}

function formatCents(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) return '待确认';
  const yuan = Math.floor(cents / 100);
  const fen = String(cents % 100).padStart(2, '0');
  return String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + fen;
}

function feeMode(query) {
  const value = String(query || '').replace(/\s/g, '');
  if (/不(?:包)?含(?:物业|管理)费?|(?:物业|管理)费另计/.test(value)) return false;
  if (/(?:包)?含(?:物业|管理)费?|(?:月租|租金|房租)加(?:物业|管理)费?|(?:物业|管理)费?.*合计|总预算|总费用/.test(value)) return true;
  if (/月租|月预算/.test(value)) return false;
  return null;
}

function withinBudget(area, rent, fee, budget, includesFee) {
  const costs = calculate(area, rent, fee);
  const b = toNumber(budget);
  if (b === null) return false;
  const limit = Math.floor(b * 100 + 1e-7);
  const amount = includesFee ? costs.totalCents : costs.rentCents;
  return amount !== null && amount <= limit;
}

module.exports = { calculate, formatCents, feeMode, withinBudget };
