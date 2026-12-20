/* AI 找房：联系方式本地回答 + Edge Function 流式搜索 + 本地规则兜底 */
const api = require('./api');
const search = require('./search');

function normalize(value) {
  let s = String(value || '');
  try { s = s.normalize('NFKC'); } catch (e) { /* ignore */ }
  return s.replace(/\s/g, '');
}

function isContactQuestion(query) {
  const q = normalize(query);
  if (/不(?:要|用|需).{0,12}(?:联系|打电话)|别.*(?:打电话|联系)/.test(q)) return false;
  return /联系方式|联系电话|电话号码|手机号|微信号|怎么联系|如何联系|联系谁|找谁|联系招商|联系顾问|电话多少|电话是|给.{0,10}电话|要.{0,10}电话|(?:招商|顾问|你们|负责人|房东|业主|房源联系人).{0,8}(?:电话|微信|联系)/.test(q);
}

async function contactAnswer(query) {
  const result = reply => ({ intent: 'contact', reply, ids: [], matches: [], summary: [], calledModel: false });
  if (/房东|业主|内部联系人|房源联系人|园区负责人/.test(query)) {
    return result('内部房源联系人和业主联系方式不公开。请联系房源详情中的公开招商顾问，由顾问协助对接。');
  }
  const settings = await api.loadSettings();
  const listings = await api.loadListings().catch(() => []);
  const q = normalize(query);
  const code = (q.match(/(?:^|[^\d])(\d{6})(?!\d)/) || [])[1];
  let selected = code ? listings.filter(l => String(l.listingCode) === code) : listings.filter(l => normalize(l.title).length >= 4 && q.includes(normalize(l.title)));
  if (code && !selected.length) return result('没有找到编号 ' + code + ' 的在租房源，可能已下架。请核对编号，或通过「留言」咨询招商。');
  if (selected.length) {
    if (selected.length > 3) return result('当前涉及多套房源，请告诉我具体房源编号，我帮你查询对应的公开招商联系方式。');
    return result(selected.map(l => {
      const phone = l.phone || settings.hotline;
      const extra = l.wechat ? '，微信：' + l.wechat : '';
      return (l.listingCode ? '房源编号 ' + l.listingCode + '：' : '该房源：') + (phone ? '招商顾问 ' + l.contact + '，电话：' + phone + extra : '暂未填写公开招商联系方式，请在网站留言咨询。');
    }).join('\n'));
  }
  if (settings.hotline) return result('网站公开招商热线：' + settings.hotline + '（' + require('./config').serviceHours + '）。');
  return result('网站暂未填写公开招商联系方式，请通过「留言」提交需求；联系方式补充后即可在这里查询。');
}

async function searchAndRecommend(query, options) {
  const opts = options || {};
  if (isContactQuestion(query)) return contactAnswer(query);
  try {
    const result = await api.aiSearch({ query, history: opts.history || [], filters: opts.filters || {}, onStage: opts.onStage });
    // 只保留当前在租房源中存在的 id
    const listings = await api.loadListings().catch(() => []);
    const known = new Set(listings.map(l => l.id));
    const matches = (result.matches || []).filter(m => known.has(m.id));
    const ids = (result.ids || []).filter(id => known.has(id));
    return Object.assign({}, result, { matches, ids });
  } catch (aiError) {
    const criteria = search.parseListingQuery(query);
    const listings = await api.loadListings().catch(() => []);
    const local = listings.filter(l => search.matchesListingQuery(l, criteria));
    if (local.length || criteria.summary.length || criteria.terms.length) {
      return {
        intent: 'search',
        reply: local.length
          ? `AI 服务暂时较忙，已先按你的条件在本地筛出 ${local.length} 套，可继续补充面积、预算后再试。`
          : 'AI 服务暂时较忙，本地也没有完全匹配的房源。可以放宽条件，或让招商顾问帮你找。',
        ids: local.slice(0, 3).map(l => l.id),
        matches: local.slice(0, 3).map(l => ({ id: l.id, reason: '符合你描述的条件' })),
        summary: criteria.summary || [],
        calledModel: false,
        localFallback: true
      };
    }
    throw aiError;
  }
}

module.exports = { isContactQuestion, contactAnswer, searchAndRecommend };
