const api = require('../../utils/api');
const fmt = require('../../utils/format');

const ONLINE = ['存续', '在业', '迁入'];

function buildCompanyView(c, scope) {
  const facts = [
    ['所属园区', [c.park, c.building, c.floor, c.room].filter(Boolean).join(' · ')],
    ['所属行业', c.industry],
    ['经营状态', c.status],
    ['成立时间', fmt.dateText(c.establishedOn)],
    ['注册资本', c.capital === null ? '未公示' : fmt.moneyWan(c.capital)],
    ['人员规模', c.size],
    ['法定代表人', c.legal],
    ['联系电话', c.phone],
    ['邮箱', c.email],
    ['统一代码', c.code],
    ['注册地址', c.address]
  ].filter(([, v]) => v);
  return {
    id: c.id,
    name: c.name,
    initial: fmt.initial(c.name),
    online: ONLINE.includes(c.status),
    industry: c.industry,
    status: c.status || '状态未知',
    yearText: fmt.yearText(c),
    size: c.size,
    facts,
    website: c.website || '',
    tags: c.tags || [],
    scope: scope || '',
    scopeLoading: scope === null
  };
}

Page({
  data: {
    loading: true,
    error: '',
    notFound: false,
    company: null
  },

  onLoad(options) {
    this.id = options && options.id ? decodeURIComponent(options.id) : '';
    this.loadData();
  },

  async loadData() {
    if (!this.id) { this.setData({ loading: false, notFound: true }); return; }
    this.setData({ loading: true, error: '', notFound: false });
    try {
      let c = null;
      try {
        const list = await api.loadCompanies();
        c = list.find(x => x.id === this.id) || null;
      } catch (e) { /* fall back to single fetch */ }
      if (!c) c = await api.getCompanyById(this.id);
      if (!c) { this.setData({ loading: false, notFound: true }); return; }
      this.company = c;
      this.setData({ loading: false, company: buildCompanyView(c, c.scope || null) });
      wx.setNavigationBarTitle({ title: '企业详情' });
      if (!c.scope) {
        const scope = await api.getCompanyScope(c.id);
        this.setData({ company: buildCompanyView(c, scope) });
      }
    } catch (error) {
      this.setData({ loading: false, error: error.message || '暂时无法读取企业资料，请稍后重试。' });
    }
  },

  consult() {
    const c = this.company;
    if (!c) return;
    getApp().globalData.consultDraft = {
      type: '其他问题',
      content: `我想了解公开工商登记企业「${c.name}」的情况，请招商顾问与我联系。`
    };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  backList() { wx.switchTab({ url: '/pages/companies/companies' }); },
  copyWebsite() {
    const w = this.data.company && this.data.company.website;
    if (w) wx.setClipboardData({ data: w });
  },
  reload() { this.loadData(); },
  onShareAppMessage() {
    const c = this.data.company;
    return {
      title: c ? c.name + ' · 企业资料' : '松山湖公开工商登记企业',
      path: '/pages/company/company?id=' + encodeURIComponent(this.id || '')
    };
  }
});
