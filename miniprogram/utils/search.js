/* 本地找房需求解析与筛选（AI 服务不可用时的兜底 + 筛选面板共用） */
const fees = require('./fees');

function nfkc(value) {
  const s = String(value || '');
  try { return s.normalize('NFKC'); } catch (e) { return s; }
}
function searchText(value) { return nfkc(value).toLowerCase().replace(/\s+/g, ''); }
function sameFacing(value, wanted) {
  return searchText(value).replace(/朝|向|通透|正/g, '') === searchText(wanted).replace(/朝|向|通透|正/g, '');
}
function hasLayout(value, wanted) {
  return searchText(value).split(/[，,、;；/\s]+/).includes(searchText(wanted));
}
function listingHasLayout(l, wanted) {
  return hasLayout(l.layout, wanted) || (wanted === '整层' && /整层/.test(l.title || ''));
}
function hasDecoration(value, wanted) {
  const text = searchText(value), want = searchText(wanted);
  if (/带家具/.test(want)) return /家具/.test(text) && (!/精装/.test(want) || /精装/.test(text));
  if (/精装/.test(want)) return /精装/.test(text);
  return text.includes(want);
}

function parseListingQuery(query) {
  let rest = nfkc(query).toLowerCase();
  const c = {
    areaMin: null, areaMax: null, rentMin: null, rentMax: null, monthlyMax: null,
    monthlyIncludesFee: fees.feeMode(rest) === true,
    usage: '', facing: '', layout: '', decoration: '', furniture: false, excludeBare: false,
    terms: [], summary: []
  };
  const take = (regex, apply) => { rest = rest.replace(regex, (...args) => { apply(args); return ' '; }); };
  take(/(?:面积\s*)?(\d+(?:\.\d+)?)\s*(?:-|~|～|—|–|到|至)\s*(\d+(?:\.\d+)?)\s*(?:平方米|平米|平|㎡|m2|m²)/g, m => {
    c.areaMin = Math.min(+m[1], +m[2]); c.areaMax = Math.max(+m[1], +m[2]);
    c.summary.push(`面积 ${c.areaMin}–${c.areaMax}㎡`);
  });
  take(/(至少|最少|不小于|不低于|不超过|最多|不大于)?\s*(\d+(?:\.\d+)?)\s*(?:平方米|平米|平|㎡|m2|m²)\s*(以上|以下|以内|左右)?/g, m => {
    const n = +m[2];
    const low = /至少|最少|不小于|不低于/.test(m[1] || '') || m[3] === '以上';
    const high = /不超过|最多|不大于/.test(m[1] || '') || /以下|以内/.test(m[3] || '');
    c.areaMin = high ? null : low ? n : n * 0.8;
    c.areaMax = low ? null : high ? n : n * 1.2;
    c.summary.push(low ? `面积至少 ${n}㎡` : high ? `面积不超过 ${n}㎡` : `面积 ${n}㎡左右`);
  });
  take(/(?:每月预算|月租金|月预算|月租|每月|总预算)\s*(?:不超过|最多|在)?\s*(\d+(?:\.\d+)?)\s*(万|千)?\s*元?\s*(?:以内|以下|左右)?/g, m => {
    c.monthlyMax = +m[1] * (m[2] === '万' ? 10000 : m[2] === '千' ? 1000 : 1);
    c.summary.push(`每月预算 ${c.monthlyMax} 元${c.monthlyIncludesFee ? '（含物业）' : ''}`);
  });
  take(/(?:预算\s*)?(?:不超过|最多)?\s*(\d+(?:\.\d+)?)\s*(万|千)?\s*元\s*(?:\/月|每月|一个月)/g, m => {
    c.monthlyMax = +m[1] * (m[2] === '万' ? 10000 : m[2] === '千' ? 1000 : 1);
    c.summary.push(`每月预算 ${c.monthlyMax} 元`);
  });
  take(/(?:预算|租金|单价)?\s*(\d+(?:\.\d+)?)\s*(?:-|~|～|到|至)\s*(\d+(?:\.\d+)?)\s*元(?:\/(?:㎡|m2)(?:·月)?)?/g, m => {
    c.rentMin = Math.min(+m[1], +m[2]); c.rentMax = Math.max(+m[1], +m[2]);
    c.summary.push(`租金 ${c.rentMin}–${c.rentMax} 元/㎡·月`);
  });
  take(/(?:预算|租金|单价)\s*(?:不超过|最多|在)?\s*(\d+(?:\.\d+)?)\s*元?(?:\/(?:㎡|m2)(?:·月)?)?\s*(?:以内|以下|左右)?/g, m => {
    c.rentMax = +m[1]; c.summary.push(`租金不超过 ${c.rentMax} 元/㎡·月`);
  });
  take(/写字楼|办公楼|办公室|研发办公|厂房|工厂|仓库|仓储/g, m => {
    c.usage = /厂房|工厂/.test(m[0]) ? '厂房' : /仓库|仓储/.test(m[0]) ? '仓储' : m[0] === '研发办公' ? '研发办公' : '写字楼';
  });
  if (c.usage) c.summary.push(c.usage);
  take(/不要毛坯|不考虑毛坯|非毛坯/g, () => { c.excludeBare = true; c.summary.push('非毛坯'); });
  take(/带家具精装|带家具|配家具|有家具/g, m => { c.furniture = true; if (/精装/.test(m[0])) c.decoration = '精装修'; c.summary.push(m[0]); });
  take(/精装修|精装|简装修|简装|毛坯|豪装/g, m => { c.decoration = m[0].replace('简装修', '简装').replace(/^精装$/, '精装修'); c.summary.push(c.decoration); });
  take(/整层|大开间|\d+\s*\+\s*\d+/g, m => { c.layout = m[0].replace(/\s/g, ''); c.summary.push(c.layout); });
  take(/南北通透|东西通透|(?:朝|向)(?:南北|东西|东南|东北|西南|西北|正南|正北|南|北|东|西)(?:向)?|(?:南北|东西|东南|东北|西南|西北|正南|正北|南|北|东|西)向/g, m => {
    c.facing = m[0].trim().replace('正', ''); c.summary.push(c.facing);
  });
  rest = rest.replace(/不(?:包)?含(?:物业|管理)费?|(?:物业|管理)费另计|(?:包)?含(?:物业|管理)费?|房租加物业|租金加物业|合计|我想找|帮我找|我需要|我想要|我要|想找|需要|找个|找一套|找一个|的房源|房源|房子|面积|预算|租金|单价|附近|左右|带装修|带装|装修|有没有|可以吗|请问|最好|以内|以下|以上|一套|一个|有隔间|隔间|的|要|在|找|和|有|吗|吧|呀|呢|元\/㎡·月/g, ' ');
  if (/有隔间|隔间/.test(query)) { c.rooms = true; c.summary.push('有隔间'); }
  if (/带装修|带装/.test(query) && !c.decoration) { c.excludeBare = true; c.summary.push('带装修'); }
  c.terms = rest.split(/[\s，,、。.!！?？；;]+/).map(searchText).filter(Boolean);
  if (c.terms.length) c.summary.push('关键词：' + c.terms.join('、'));
  return c;
}

function matchesListingQuery(l, c) {
  const area = Number(l.area), rent = l.rent === null || l.rent === undefined ? null : Number(l.rent);
  if (c.areaMin !== null && (!area || area < c.areaMin)) return false;
  if (c.areaMax !== null && (!area || area > c.areaMax)) return false;
  if (c.rentMin !== null && (rent === null || rent < c.rentMin)) return false;
  if (c.rentMax !== null && (rent === null || rent > c.rentMax)) return false;
  if (c.monthlyMax !== null && !fees.withinBudget(l.area, l.rent, l.propertyFee, c.monthlyMax, c.monthlyIncludesFee)) return false;
  if (c.usage && (l.usage || '写字楼') !== c.usage) return false;
  if (c.facing && !sameFacing(l.orientation, c.facing)) return false;
  if (c.layout && !listingHasLayout(l, c.layout)) return false;
  if (c.decoration && !hasDecoration(l.decoration, c.decoration)) return false;
  if (c.furniture && !/家具/.test(l.decoration || '')) return false;
  if (c.excludeBare && (!l.decoration || /毛坯|待补充/.test(l.decoration))) return false;
  if (c.rooms && !/隔间|\d+\s*\+\s*\d+/.test(l.layout || '')) return false;
  const haystack = searchText([l.title, l.region, l.building, l.address, l.layout, l.decoration, l.orientation, l.desc].join(' '));
  return c.terms.every(term => haystack.includes(term));
}

function applyFilters(list, filters, keyword) {
  const f = filters || {};
  let out = (list || []).slice();
  const kw = String(keyword || '').trim();
  if (kw) {
    const criteria = parseListingQuery(kw);
    out = out.filter(l => matchesListingQuery(l, criteria));
  }
  if (f.usage && f.usage !== '全部') out = out.filter(l => (l.usage || '写字楼') === f.usage);
  if (f.region && f.region !== '全部') out = out.filter(l => l.region === f.region);
  if (f.orientation && f.orientation !== '全部') out = out.filter(l => sameFacing(l.orientation, f.orientation));
  if (f.decoration && f.decoration !== '全部') out = out.filter(l => hasDecoration(l.decoration, f.decoration));
  if (f.layout && f.layout !== '全部') out = out.filter(l => listingHasLayout(l, f.layout));
  if (f.area && f.area !== '全部') {
    const parts = String(f.area).split('-');
    const min = Number(parts[0]);
    const max = parts[1] === '' || parts[1] === undefined ? Infinity : Number(parts[1]);
    out = out.filter(l => Number(l.area) >= min && Number(l.area) <= max);
  }
  if (f.rent && f.rent !== '全部') {
    const parts = String(f.rent).split('-');
    const min = Number(parts[0]);
    const max = parts[1] === '' || parts[1] === undefined ? Infinity : Number(parts[1]);
    out = out.filter(l => l.rent !== null && Number(l.rent) >= min && Number(l.rent) <= max);
  }
  const sort = f.sort || 'default';
  if (sort === 'rent-asc') out.sort((a, b) => (a.rent === null ? 1e9 : a.rent) - (b.rent === null ? 1e9 : b.rent));
  else if (sort === 'rent-desc') out.sort((a, b) => (b.rent === null ? -1 : b.rent) - (a.rent === null ? -1 : a.rent));
  else if (sort === 'area-desc') out.sort((a, b) => b.area - a.area);
  else if (sort === 'new') out.sort((a, b) => String(b.firstPublishedAt || b.createdAt || '').localeCompare(String(a.firstPublishedAt || a.createdAt || '')));
  return out;
}

module.exports = { parseListingQuery, matchesListingQuery, applyFilters, sameFacing, hasDecoration };
